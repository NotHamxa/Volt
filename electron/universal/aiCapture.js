import { clipboard, ClipboardItem } from "electron";
import fsp from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import {
    clipboardSequence,
    copyFilesToClipboard,
    copySelectionInForeground,
} from "../platform.js";
import { readSnip, warmReader } from "./textRecognition.js";
import { aiReaderInfo } from "./aiTextReader.js";
import { showSnippetCard, prepareSnippetCard } from "./snippetCard.js";
import { takeScreenSnip, snipInProgress, cancelScreenSnip } from "./screenSnip.js";

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// How long an app gets to answer Ctrl+C. Most do within a frame or two;
// browsers and Office with a large selection can take a few hundred ms.
const SELECTION_WAIT_MS = 700;
// Enough for a long email or a page of code, and still a sensible prompt.
const MAX_SELECTION_LENGTH = 20_000;
// What one chat message can carry; a bigger selection is cut to its first few.
const MAX_SELECTED_FILES = 10;

/** Local paths from a clipboard file list ("file:///C:/a.txt" lines). */
function pathsFromUriList(list) {
    const paths = [];
    for (const line of String(list).split(/\r?\n/)) {
        try { if (/^file:/i.test(line.trim())) paths.push(fileURLToPath(line.trim())); } catch { /* not local */ }
    }
    return paths;
}

/** Each path as the selection view wants it, dropping any that no longer exist. */
async function describeFiles(paths) {
    const files = [];
    for (const filePath of paths.slice(0, MAX_SELECTED_FILES)) {
        try {
            const full = path.resolve(filePath);
            const stat = await fsp.stat(full);
            files.push({ path: full, name: path.basename(full) || full, isFolder: stat.isDirectory() });
        } catch { /* gone, or not readable */ }
    }
    return files;
}

/**
 * What's on the clipboard now, as something that can put it back. Covers
 * what people actually have there (text, a picture, files); anything else
 * returns null and is left alone.
 */
async function snapshotClipboard() {
    const [item] = await clipboard.read();
    const types = item?.types ?? [];
    if (!types.length) return () => clipboard.clear();
    if (types.includes("image/png")) {
        const png = Buffer.from(await (await item.getType("image/png")).arrayBuffer());
        return () => clipboard.write([new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) })]);
    }
    if (types.includes("text/uri-list")) {
        const paths = pathsFromUriList(Buffer.from(await (await item.getType("text/uri-list")).arrayBuffer()).toString("utf8"));
        return paths.length ? () => copyFilesToClipboard(paths) : null;
    }
    if (types.includes("text/plain")) {
        const text = await clipboard.readText();
        return () => clipboard.writeText(text);
    }
    return null;
}

/**
 * The two ways into the AI chat from outside Volt: with the text selected in
 * another app, and with a picture of part of the screen.
 */
// How each reader is named under the text it produced.
const READ_BY = {
    tesseract: "Read by Tesseract",
    "ppocr-small": "Read by PP-OCR (small)",
    "ppocr-medium": "Read by PP-OCR (medium)",
    ai: "Read by AI",
    windows: "Read by Windows",
};

export function createAiCapture({ getWindow, showMainWindow, showMainWindowInactive, hideMainWindow, clipboardHistory, store }) {
    let busy = false;

    /** Opens the selection view on a set of files, however they were picked. */
    async function askAboutFiles(paths) {
        const win = getWindow();
        if (!win || win.isDestroyed()) return false;
        const files = await describeFiles(paths);
        if (!files.length) return false;
        showMainWindow();
        win.webContents.send("ai-selection", { text: "", truncated: false, files });
        return true;
    }

    /**
     * Copies whatever is selected in the foreground app, text or files, puts
     * the clipboard back the way it was, and opens Volt's selection view on it.
     */
    async function askAboutSelection() {
        const win = getWindow();
        if (busy || !win || win.isDestroyed()) return;
        busy = true;
        try {
            let text = "";
            let paths = [];
            const before = await clipboardSequence();
            if (before !== null) {
                // Up straight away with a "working" screen, so a slow machine
                // (or a held key: the copy waits for it to be let go) doesn't
                // look like nothing happened. Without the keyboard, though:
                // the app behind has to be the one that hears Ctrl+C.
                showMainWindowInactive();
                win.webContents.send("ai-selection", { text: "", truncated: false, loading: true });
                // This copy is Volt's doing, not something to remember.
                clipboardHistory.ignoreFor(3000);
                let restore = null;
                try { restore = await snapshotClipboard(); } catch { /* leave it be */ }
                if (await copySelectionInForeground()) {
                    const deadline = Date.now() + SELECTION_WAIT_MS;
                    let changed = false;
                    while (!changed && Date.now() < deadline) {
                        await sleep(40);
                        const now = await clipboardSequence();
                        changed = now !== null && now !== before;
                    }
                    if (changed) {
                        try { text = await clipboard.readText(); } catch { /* nothing readable */ }
                        // Files selected in Explorer copy as a list of addresses, with no text.
                        if (!text) {
                            try {
                                const [item] = await clipboard.read();
                                if (item?.types.includes("text/uri-list")) {
                                    paths = pathsFromUriList(Buffer.from(await (await item.getType("text/uri-list")).arrayBuffer()).toString("utf8"));
                                }
                            } catch { /* nothing readable */ }
                        }
                        try { await restore?.(); } catch { /* the selection stays on the clipboard */ }
                    }
                }
            }
            if (paths.length && await askAboutFiles(paths)) return;
            const truncated = text.length > MAX_SELECTION_LENGTH;
            showMainWindow();
            win.webContents.send("ai-selection", { text: text.slice(0, MAX_SELECTION_LENGTH), truncated });
        } finally {
            busy = false;
        }
    }

    /**
     * Lets the user drag out part of the screen. Resolves with it as PNG
     * bytes, or null if they backed out.
     */
    async function takeSnip(hint) {
        // Out of the way first, or Volt is what gets photographed.
        const win = getWindow();
        if (win?.isVisible()) {
            hideMainWindow(false);
            // A few frames for it to leave the screen.
            await sleep(80);
        }
        return takeScreenSnip(hint);
    }

    /** A snip of the screen, handed to a new AI chat. */
    async function screenshotToAi() {
        const win = getWindow();
        // Pressed again with the overlay up: put it away, as Esc would.
        if (snipInProgress()) { cancelScreenSnip(); return; }
        if (busy || !win || win.isDestroyed()) return;
        busy = true;
        try {
            const png = await takeSnip("Drag over what you want to show the AI");
            if (!png) return;
            showMainWindow();
            win.webContents.send("ai-screenshot", png);
        } finally {
            busy = false;
        }
    }

    const TITLE = "Text from screen";
    // Long enough for the overlay to be on screen first.
    const WARM_UP_AFTER_MS = 400;

    /**
     * Shows what a reader made of `png` in the corner card. Unless AI was the
     * reader, the card offers a second reading by AI of the same snip, kept
     * here for as long as that offer stands.
     */
    async function showReading(png, engine) {
        let recheck = null;
        if (engine !== "ai") {
            const ai = await aiReaderInfo().catch(() => ({ available: false }));
            if (ai.available) {
                recheck = {
                    label: "Recheck with AI",
                    title: ai.paid
                        ? `Reads this snip again with ${ai.label}. Each read is charged to your API key.`
                        : `Reads this snip again with ${ai.label}. Takes a few seconds, and sends the snip to it.`,
                    run: () => { showReading(png, "ai").catch(() => {}); },
                };
            }
        }
        // The card first, saying it's working: a large snip on a slow machine,
        // or any snip sent to AI, takes long enough to wonder whether it took.
        // And drawn before the reading starts. Reading keeps this process
        // busy, and a card made or changed just before that can't finish
        // drawing until it's over: it came up late, or sat squeezed into the
        // wrong shape for as long as the read took.
        await showSnippetCard({ name: TITLE, loading: engine === "ai" ? "Reading with AI\u2026" : "Reading the text\u2026" });
        try {
            const { lines, engine: reader } = await readSnip(png, store, engine);
            const text = lines.join("\n");
            if (!text.trim()) showSnippetCard({ name: TITLE, message: "No text was found in that part of the screen.", recheck });
            else showSnippetCard({ name: TITLE, text, plain: true, note: READ_BY[reader] ?? "", recheck: reader === "ai" ? null : recheck });
        } catch (err) {
            showSnippetCard({ name: TITLE, message: err?.message || "That snip couldn't be read.", recheck: engine === "ai" ? null : recheck });
        }
    }

    /**
     * A snip of the screen, read by the text reader chosen in Settings, with
     * the lines it found shown in the corner card to be copied one at a time.
     * Nothing is put on the clipboard, and nothing is saved.
     */
    async function textFromScreen() {
        if (snipInProgress()) { cancelScreenSnip(); return; }
        if (busy) return;
        busy = true;
        let png = null;
        // Once the overlay is up, and while it's being dragged over: the
        // card's window and the reader are got ready, so neither is waited
        // for when the selection is made.
        const warmUp = setTimeout(() => {
            if (!snipInProgress()) return;
            prepareSnippetCard();
            warmReader(store);
        }, WARM_UP_AFTER_MS);
        try {
            png = await takeSnip("Drag over the text you want");
        } finally {
            clearTimeout(warmUp);
            busy = false;
        }
        // Outside the busy flag: reading can take seconds, and another snip
        // can be started meanwhile.
        if (png) await showReading(png);
    }

    return { askAboutSelection, askAboutFiles, screenshotToAi, textFromScreen };
}
