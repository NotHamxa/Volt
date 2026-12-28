import path from "path";
import os from "os";
import settings from "../data/settings.json" with { type: 'json' };
import { usageSignals, usageKey } from "./usage.js";

const SEPARATORS = /[\s\-_.()[\]{}'"!?,:;/\\|]+/;

// Folds accents so "resume" finds Résumé.pdf. Most names are plain ASCII, so
// they skip the decomposition.
const foldAccents = (str) => (/[\u0080-￿]/.test(str) ? str.normalize("NFD").replace(/\p{M}/gu, "") : str);

export const normaliseString = (str) => foldAccents(String(str ?? "").toLowerCase()).replace(/[\s\-_.()[\]{}'"!?,:;/\\|]+/g, "");

/** Word pieces of a name, used for word-boundary and acronym matching. */
export const tokenise = (str) =>
    String(str ?? "").split(SEPARATORS).filter(Boolean).map(t => foldAccents(t.toLowerCase()));

// ─── match tiers ─────────────────────────────────────────────────────────────
// Ordered so a better kind of match always outranks a worse one, whatever the
// frecency or type weighting does on top.
const TIER = {
    EXACT: 1000,
    PREFIX: 800,
    WORD_PREFIX: 600,
    ACRONYM: 450,
    SUBSTRING: 250,
    SUBSEQUENCE: 120,
};

// Nudges results of the same quality towards the thing people usually mean.
const TYPE_WEIGHT = {
    app: 1,
    command: 0.97,
    commandOpen: 0.97,
    commandConfirm: 0.97,
    commandConfirmOpen: 0.97,
    setting: 0.94,
    view: 0.98,
    snippet: 0.97,
    control: 0.96,
    // A pinned link was put there on purpose, like an app.
    link: 0.96,
    folder: 0.9,
    file: 0.86,
};

const FRECENCY_BOOST = 0.6;        // ceiling on the general-use bonus (+60%)
const FRECENCY_SATURATION = 3;     // ~3 recent uses earns half of it
const CHOICE_BOOST = 1;            // ceiling on the picked-for-this-query bonus (+100%)

const usageBoost = (frecency, share) =>
    1 + FRECENCY_BOOST * (frecency / (frecency + FRECENCY_SATURATION)) + CHOICE_BOOST * share;
// Rows handed to the renderer. One list for every kind of result, so a search
// that only matches files can fill it with files.
export const RESULT_LIMIT = 50;
// Scattered-letter matches ("vsc" inside "Privacy & Security") are guesses.
// A few are worth having under the real matches; a screenful of them buries
// the web and AI rows that follow the list.
const LOOSE_LIMIT = 8;

/**
 * Attaches the derived match fields once per item. The caches are long-lived,
 * so this is computed on first sight and reused for every later keystroke.
 */
function index(item) {
    if (item._normalized === undefined) {
        // Folder-scan entries already carry the same normalisation.
        item._normalized = item.normalisedName ?? normaliseString(item.name);
        item._tokens = tokenise(item.name);
        item._acronym = item._tokens.map(t => t[0]).join("");
        // Filled lazily for the few items that reach ranking, but declared
        // here so every item keeps one object shape, adding it later to only
        // some of them slows property access across the whole index.
        item._usageKey = null;
    }
    return item;
}

/**
 * Derives the match fields for a batch ahead of its first search, a slice at
 * a time so nothing else waits on it. Left to the first keystroke, a large
 * folder index made that one search several times slower than the rest.
 */
export function warmIndex(items) {
    const SLICE = 2000;
    let at = 0;
    const next = () => {
        const end = Math.min(items.length, at + SLICE);
        for (; at < end; at++) index(items[at]);
        if (at < items.length) setImmediate(next);
    };
    setImmediate(next);
}

/** True when every character of `needle` appears in order within `haystack`. */
function subsequenceRatio(haystack, needle) {
    let hi = 0;
    let matched = 0;
    let firstHit = -1;
    let lastHit = 0;
    for (let ni = 0; ni < needle.length; ni++) {
        const ch = needle[ni];
        while (hi < haystack.length && haystack[hi] !== ch) hi++;
        if (hi >= haystack.length) return 0;
        if (firstHit === -1) firstHit = hi;
        lastHit = hi;
        matched++;
        hi++;
    }
    if (matched !== needle.length) return 0;
    // Tighter runs score higher than characters scattered across the name.
    const span = Math.max(1, lastHit - firstHit + 1);
    return needle.length / span;
}

/**
 * How well `item` matches the normalised query. 0 means no match at all.
 * Shorter names win ties, so "Photos" beats "Photoshop" for "phot".
 */
function scoreItem(item, nq) {
    index(item);
    const norm = item._normalized;
    if (!norm || !nq) return 0;

    const concision = nq.length / norm.length;   // 0..1, higher is tighter

    if (norm === nq) return TIER.EXACT;
    if (norm.startsWith(nq)) return TIER.PREFIX + 100 * concision;

    for (const token of item._tokens) {
        if (token.startsWith(nq)) return TIER.WORD_PREFIX + 100 * concision;
    }

    if (item._acronym.length > 1 && item._acronym.startsWith(nq)) {
        return TIER.ACRONYM + 100 * concision;
    }

    const at = norm.indexOf(nq);
    if (at !== -1) {
        // Earlier occurrences are more likely to be what was meant.
        return TIER.SUBSTRING + 60 * concision - Math.min(50, at);
    }

    const ratio = subsequenceRatio(norm, nq);
    if (ratio > 0) return TIER.SUBSEQUENCE * ratio;

    return 0;
}

// OneDrive backup (and a user moving them) relocates these folders, so the
// main process supplies the real known-folder paths via setKnownFolders. The
// home-folder guess is only a fallback, which also keeps this module
// importable from plain node.
const SUGGESTED_NAMES = { downloads: "Downloads", documents: "Documents", desktop: "Desktop" };
let resolveKnownFolder = (key) => path.join(os.homedir(), SUGGESTED_NAMES[key]);
let suggestedFolders = null;

/** `resolve(key)` returns the path of "downloads", "documents" or "desktop"; it's called on first search. */
export function setKnownFolders(resolve) {
    resolveKnownFolder = resolve;
    suggestedFolders = null;
}

function getSuggestedFolders() {
    return (suggestedFolders ??= Object.entries(SUGGESTED_NAMES).map(([key, name]) => {
        let folderPath;
        try { folderPath = resolveKnownFolder(key); } catch { /* fall back below */ }
        return { name, type: "folder", path: folderPath || path.join(os.homedir(), name), source: "PreDefined" };
    }));
}

const settingsIndex = settings.map(s => index({ ...s }));

// Volt's own views, reachable by name like anything else. `path` is the route.
const viewsIndex = [
    { name: "Clipboard History", type: "view", path: "/clipboard" },
    // "action:" runs one of the global actions instead of opening a page.
    { name: "Screenshot to AI", type: "view", path: "action:ai-screenshot" },
    { name: "Copy Text from Screen", type: "view", path: "action:screen-text" },
    { name: "Manage Snippets", type: "view", path: "/settings?section=snippets" },
].map(index);

// The system's own dials and buttons. `path` says which; the two with a level
// are drawn as sliders. `also` is what else people call them.
const controlsIndex = [
    { name: "Volume", type: "control", path: "volume", also: ["sound", "audio", "speaker", "louder", "quieter"] },
    { name: "Brightness", type: "control", path: "brightness", also: ["screen brightness", "display brightness", "dim", "brighter"] },
    { name: "Mute / Unmute", type: "control", path: "mute", also: ["silence", "unmute"] },
    { name: "Play / Pause", type: "control", path: "media:playpause", also: ["music", "resume", "media"] },
    { name: "Next Track", type: "control", path: "media:next", also: ["skip", "next song"] },
    { name: "Previous Track", type: "control", path: "media:previous", also: ["back", "last song", "previous song"] },
].map(control => ({ ...index(control), alsoIndexed: control.also.map(name => index({ name })) }));

const CONTROL_LEVEL = /^(vol(?:ume)?|sound|audio|bright(?:ness)?|screen brightness)\s*(?:to\s+|at\s+|=\s*)?(\d{1,3})\s*%?$/i;

/**
 * "volume 40", "brightness 75%": a control with the level it should go to,
 * or null. Kept apart from ranking, since no name contains the number.
 */
export function controlCommand(query) {
    const match = CONTROL_LEVEL.exec(String(query ?? "").trim());
    if (!match) return null;
    const level = Math.min(100, Number(match[2]));
    const brightness = /bright/i.test(match[1]);
    return { name: brightness ? "Brightness" : "Volume", type: "control", path: brightness ? "brightness" : "volume", detail: String(level) };
}

// ─── simple lookups kept for direct IPC callers ──────────────────────────────

export function searchApps(appCache, query) {
    if (!appCache?.length) return [];
    // An empty query means "give me everything", the renderer uses this to
    // build its full app list and logo map.
    if (!query) return appCache;
    const nq = normaliseString(query);
    return appCache.filter(app => scoreItem(app, nq) > 0);
}

export function searchSettings(query) {
    const nq = normaliseString(query);
    if (!nq) return [];
    return settingsIndex.filter(item => scoreItem(item, nq) > 0);
}

export function searchCommands(commandsCache, query) {
    if (!commandsCache?.length) return [];
    const nq = normaliseString(query);
    if (!nq) return [];
    return commandsCache.filter(cmd => scoreItem(cmd, nq) > 0);
}

export function searchFilesAndFolders(query, cachedFolderData) {
    const nq = normaliseString(query);
    if (!nq) return [];
    const results = [];
    for (const folder of getSuggestedFolders()) {
        if (scoreItem(folder, nq) > 0) results.push(folder);
    }
    for (const list of Object.values(cachedFolderData ?? {})) {
        for (const item of list ?? []) {
            if (scoreItem(item, nq) > 0) results.push(item);
        }
    }
    return results;
}

// ─── ranked search ───────────────────────────────────────────────────────────

const clean = ({ _normalized, _tokens, _acronym, _usageKey, also, alsoIndexed, ...rest }) => rest;

// Same ordering as String#localeCompare, without its per-call collator lookup.
const compareNames = new Intl.Collator().compare;

// Arrival order breaks the last tie, matching a stable sort over all matches.
const rank = (a, b) =>
    b.score - a.score ||
    a.item._normalized.length - b.item._normalized.length ||
    compareNames(String(a.item.name), String(b.item.name)) ||
    a.seq - b.seq;

// Windows paths are case-insensitive.
const samePath = (a, b) => !!a && a.length === b?.length && (a === b || a.toLowerCase() === b.toLowerCase());

/**
 * Keeps only the best RESULT_LIMIT entries while scoring. Nothing below that
 * could ever be shown, so a one-letter query over a large folder index never
 * materialises and sorts every match.
 */
class TopResults {
    top = [];
    seq = 0;

    constructor(signals) {
        this.signals = signals;
        this.maxBoost = usageBoost(signals.maxFrecency, signals.maxShare);
    }

    offer(item, base, dedupe = false) {
        const typeWeight = TYPE_WEIGHT[item.type] ?? 0.85;
        const top = this.top;
        const full = top.length === RESULT_LIMIT;
        // Most matches can't reach the list even with the strongest usage on
        // record, so skip the lookup for them.
        if (full && base * typeWeight * this.maxBoost < top[RESULT_LIMIT - 1].score) return;

        const { frecency, share } = this.signals(item, (item._usageKey ??= usageKey(item)));
        // Both bonuses saturate against an absolute scale rather than the
        // strongest candidate, otherwise the most-used item collects the full
        // boost even when its own score has decayed away to nothing. The share
        // is what the user picked for this very query, so it counts for more.
        const entry = {
            item,
            dedupe,
            // One you've picked for this query before is no longer a guess.
            loose: base <= TIER.SUBSEQUENCE && share === 0,
            score: base * typeWeight * usageBoost(frecency, share),
            seq: this.seq++,
        };

        if (full && rank(entry, top[RESULT_LIMIT - 1]) >= 0) return;
        // Overlapping indexed folders (or a suggested folder that is also
        // indexed) list the same path twice. Copies score identically, so the
        // first one is already here if either could be shown.
        if (dedupe && top.some(e => e.dedupe && samePath(e.item.path, item.path))) return;
        let at = top.length;
        while (at > 0 && rank(entry, top[at - 1]) < 0) at--;
        top.splice(at, 0, entry);
        if (top.length > RESULT_LIMIT) top.pop();
    }

    // Already in score order: the strongest match first, whatever its type.
    results() {
        let loose = 0;
        return this.top.filter(e => !e.loose || ++loose <= LOOSE_LIMIT).map(e => clean(e.item));
    }
}

function collect(top, items, nq) {
    for (const item of items ?? []) {
        const base = scoreItem(item, nq);
        if (base > 0) top.offer(item, base);
    }
}

/**
 * Scores every candidate, apps, links, settings, commands, files and folders,
 * in one pool and returns the best of them in one list. Nothing is rationed by
 * kind: where a result lands depends only on how well it matches and how much
 * it gets used.
 */
export function processSearchQuery(appCache, commandsCache, cachedFolderData, usage, query, now = Date.now(), links = [], snippets = []) {
    const q = normaliseString(query).trim();
    if (!q) return { results: [] };

    const top = new TopResults(usageSignals(usage, q, now));
    collect(top, appCache, q);
    // Links ride with apps: both are things you pinned to launch.
    collectLinks(top, links, q);
    collectSnippets(top, snippets, q);
    collect(top, settingsIndex, q);
    collect(top, viewsIndex, q);
    collectControls(top, q);
    collectCommands(top, commandsCache, q, query);
    for (const list of [getSuggestedFolders(), ...Object.values(cachedFolderData ?? {})]) {
        collectFiles(top, list, q);
    }

    return { results: top.results() };
}

/** A link's address without the scheme and "www.", what people type for it. */
function linkHost(url) {
    try {
        return new URL(url).hostname.replace(/^www\./, "");
    } catch {
        return "";
    }
}

/**
 * Pinned links, matched on their name or their address, whichever fits
 * better, "gh" finds a link named GitHub, and so does "github.com".
 */
function collectLinks(top, links, q) {
    for (const link of links ?? []) {
        if (typeof link?.shortcut !== "string" || !link.shortcut) continue;
        const item = { name: String(link.name || linkHost(link.shortcut) || link.shortcut), type: "link", path: link.shortcut };
        const host = linkHost(link.shortcut);
        const base = Math.max(scoreItem(item, q), host ? scoreItem({ name: host }, q) : 0);
        if (base > 0) top.offer(item, base);
    }
}

/** The system controls, by their name or anything else they go by. */
function collectControls(top, q) {
    for (const control of controlsIndex) {
        let base = scoreItem(control, q);
        // A nickname finds it, but never as surely as its own name.
        for (const other of control.alsoIndexed) base = Math.max(base, scoreItem(other, q) * 0.9);
        if (base > 0) top.offer(control, base);
    }
}

/**
 * Saved snippets, found by name. `path` carries the text, the way a command's
 * carries its script, and `appId` the id the card is opened by.
 */
function collectSnippets(top, snippets, q) {
    for (const snippet of snippets ?? []) {
        if (!snippet?.name || !snippet.id) continue;
        const item = { name: String(snippet.name), type: "snippet", path: String(snippet.text ?? ""), appId: snippet.id };
        const base = scoreItem(item, q);
        if (base > 0) top.offer(item, base);
    }
}

/** "kill port 3000" → ["killport", "kill"]: the query with trailing words dropped. */
function leadingWordForms(query) {
    const words = String(query).trim().split(/\s+/);
    const forms = [];
    for (let n = words.length - 1; n >= 1; n--) {
        const form = normaliseString(words.slice(0, n).join(" "));
        if (form) forms.push(form);
    }
    return forms;
}

/**
 * Commands are scored on the whole query, so "restart windows explorer" can't
 * land on "Restart" through its first word. Only a command that takes
 * arguments may be followed by them, so those also match on the leading
 * words, "kill 3000" still finds "Kill Port {port}". A system command also
 * answers to what else people call it: "reboot" finds Restart.
 */
function collectCommands(top, commands, q, query) {
    let heads = null;
    for (const cmd of commands ?? []) {
        let base = scoreItem(cmd, q);
        if (cmd.also) {
            cmd.alsoIndexed ??= cmd.also.map(name => ({ name }));
            // A nickname finds it, but never as surely as its own name.
            for (const other of cmd.alsoIndexed) base = Math.max(base, scoreItem(other, q) * 0.9);
        }
        if (cmd.args?.length) {
            heads ??= leadingWordForms(query);
            for (const head of heads) base = Math.max(base, scoreItem(cmd, head));
        }
        if (base > 0) top.offer(cmd, base);
    }
}

// The hot loop: runs over the whole folder index on every keystroke.
function collectFiles(top, items, nq) {
    for (const item of items ?? []) {
        const base = scoreItem(item, nq);
        if (base > 0) top.offer(item, base, true);
    }
}
