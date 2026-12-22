import fsp from "fs/promises";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

// A drive that has gone to sleep or a share that isn't answering must not
// hold up the search box: every query waits its turn behind the one before.
const LOOKUP_TIMEOUT_MS = 300;

const DRIVE_PATH = /^[a-z]:[\\/]/i;
const UNC_PATH = /^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/;

/**
 * The absolute path a query spells out, or null when it's an ordinary search.
 * Takes what people actually paste: Explorer's "Copy as path" (quoted),
 * forward slashes, file:// links, %USERPROFILE% and ~.
 *
 * `browse` is true when the text ends in a separator, "show me what's inside".
 */
export function typedPath(query) {
    let text = String(query ?? "").trim().replace(/^["']|["']$/g, "").trim();
    if (!text) return null;

    if (/^file:\/\//i.test(text)) {
        try { text = fileURLToPath(text); } catch { return null; }
    }
    if (text.startsWith("%")) {
        text = text.replace(/%([^%\\/]+)%/g, (whole, name) => process.env[name] ?? whole);
    }
    if (text === "~" || /^~[\\/]/.test(text)) {
        text = os.homedir() + text.slice(1);
    }
    if (!DRIVE_PATH.test(text) && !UNC_PATH.test(text)) return null;

    // resolve() also drops a trailing separator, except on a drive root.
    return { full: path.resolve(text), browse: /[\\/]$/.test(text) };
}

async function entryFor(fullPath) {
    try {
        const stat = await fsp.stat(fullPath);
        // A drive root has no last segment to call it by.
        const name = path.basename(fullPath) || fullPath;
        return { name, type: stat.isDirectory() ? "folder" : "file", path: fullPath };
    } catch {
        return null;
    }
}

const compareNames = new Intl.Collator(undefined, { numeric: true }).compare;
// $Recycle.Bin, .git and friends: real, but rarely what a path is headed for.
const isTuckedAway = (name) => name.startsWith(".") || name.startsWith("$");

/**
 * What's in `dir`, folders first. With `partial`, only the names that carry
 * it, the ones that start with it ahead of the ones that merely contain it.
 */
async function children(dir, partial, limit) {
    let dirents;
    try {
        dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
        return [];
    }
    const wanted = partial.toLowerCase();
    const found = [];
    for (const dirent of dirents) {
        const lower = dirent.name.toLowerCase();
        const at = wanted ? lower.indexOf(wanted) : 0;
        if (at === -1) continue;
        found.push({
            name: dirent.name,
            // A link is listed as a file; opening it still follows it.
            type: dirent.isDirectory() ? "folder" : "file",
            path: path.join(dir, dirent.name),
            starts: at === 0,
            tucked: !wanted && isTuckedAway(dirent.name),
        });
    }
    found.sort((a, b) =>
        Number(b.starts) - Number(a.starts) ||
        Number(a.tucked) - Number(b.tucked) ||
        Number(b.type === "folder") - Number(a.type === "folder") ||
        compareNames(a.name, b.name));
    return found.slice(0, limit).map(({ name, type, path: full }) => ({ name, type, path: full }));
}

const samePath = (a, b) => a.toLowerCase() === b.toLowerCase();

async function lookup({ full, browse }, limit) {
    const exact = await entryFor(full);
    const results = exact ? [exact] : [];
    const room = () => Math.max(0, limit - results.length);

    // Still typing the last name: offer what it could become. Skipped after a
    // trailing separator, which says the name is finished.
    const parent = path.dirname(full);
    if (!browse && parent !== full) {
        const siblings = await children(parent, path.basename(full), room() + 1);
        results.push(...siblings.filter(s => !samePath(s.path, full)).slice(0, room()));
    }
    // A folder is followed by what's inside it, so a path can be walked
    // one level at a time without leaving the search box.
    if (exact?.type === "folder") results.push(...await children(full, "", room()));
    return results;
}

/**
 * Results for a query that is a path: the file or folder itself when it
 * exists, then completions of a half-typed name and a folder's contents.
 * Null when the query isn't a path at all; empty when it is one that leads
 * nowhere (or took too long to answer).
 */
export async function typedPathResults(query, limit) {
    const typed = typedPath(query);
    if (!typed) return null;
    let timer;
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve([]), LOOKUP_TIMEOUT_MS); });
    try {
        return await Promise.race([lookup(typed, limit), timeout]);
    } catch {
        return [];
    } finally {
        clearTimeout(timer);
    }
}

// ─── browsing ────────────────────────────────────────────────────────────────

// A folder with more entries than this is cut off, and says so: the list is
// for looking around, and nobody scrolls past the first few thousand.
const MAX_LISTED = 5000;
const DRIVE_TIMEOUT_MS = 400;

/** Every drive that answers, as folders. An empty card reader or a dead mapping is skipped. */
async function drives() {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
    const found = await Promise.all(letters.map(letter => {
        const root = `${letter}:\\`;
        return Promise.race([
            fsp.access(root).then(() => ({ name: `${letter}:`, type: "folder", path: root }), () => null),
            new Promise(resolve => setTimeout(() => resolve(null), DRIVE_TIMEOUT_MS)),
        ]);
    }));
    return found.filter(Boolean);
}

/** The way down to `full`, one step per folder, starting from the list of drives. */
function crumbsTo(full) {
    const { root } = path.parse(full);
    const crumbs = [{ name: "This PC", path: "" }];
    if (!root) return crumbs;
    crumbs.push({ name: root.replace(/[\\/]+$/, "") || root, path: root });
    let walked = root;
    for (const segment of full.slice(root.length).split(/[\\/]+/).filter(Boolean)) {
        walked = path.join(walked, segment);
        crumbs.push({ name: segment, path: walked });
    }
    return crumbs;
}

const LISTING_ERRORS = {
    ENOENT: "This folder no longer exists.",
    ENOTDIR: "That's a file, not a folder.",
    EPERM: "Windows won't let this folder be opened.",
    EACCES: "Windows won't let this folder be opened.",
};

/**
 * What's in a folder, for the built-in browser: folders first, then files, by
 * name. An empty path lists the drives. Failures come back as a listing with
 * an `error` and no entries, so the view still has somewhere to go up from.
 */
export async function listFolder(folderPath) {
    const asked = String(folderPath ?? "").trim();
    if (!asked) {
        const found = await drives();
        return { path: "", name: "This PC", parent: null, crumbs: crumbsTo(""), entries: found, total: found.length, error: null };
    }

    const full = path.resolve(asked);
    const above = path.dirname(full);
    const base = {
        path: full,
        name: path.basename(full) || full,
        // A drive's parent is the list of drives.
        parent: above === full ? "" : above,
        crumbs: crumbsTo(full),
    };
    let dirents;
    try {
        dirents = await fsp.readdir(full, { withFileTypes: true });
    } catch (err) {
        return { ...base, entries: [], total: 0, error: LISTING_ERRORS[err?.code] ?? "This folder couldn't be opened." };
    }

    const entries = await Promise.all(dirents.map(async dirent => {
        const entryPath = path.join(full, dirent.name);
        let isFolder = dirent.isDirectory();
        // A link or junction says nothing about what it points at.
        if (dirent.isSymbolicLink()) {
            try { isFolder = (await fsp.stat(entryPath)).isDirectory(); } catch { /* broken link: listed as a file */ }
        }
        return { name: dirent.name, type: isFolder ? "folder" : "file", path: entryPath };
    }));
    entries.sort((a, b) =>
        Number(isTuckedAway(a.name)) - Number(isTuckedAway(b.name)) ||
        Number(b.type === "folder") - Number(a.type === "folder") ||
        compareNames(a.name, b.name));
    return { ...base, entries: entries.slice(0, MAX_LISTED), total: entries.length, error: null };
}
