import { BrowserWindow, clipboard, ipcMain, screen } from "electron";
import path from "path";
import { electronDir } from "../paths.js";
import { resolvedTheme } from "./notification.js";

const WIDTH = 380;
const MIN_HEIGHT = 110;
const MAX_HEIGHT = 480;
const MARGIN = 14;

let card = null;
let loaded = false;
/** What the card is showing, kept so it can be sent again once the page is up. */
let showing = null;
/** The bottom-right corner it hangs from, so a new height grows upwards. */
let anchor = null;
/** What "Recheck with AI" on the card does. Set by whoever put a snip's text there. */
let recheck = null;
// A closed card is only hidden, so the next one opens at once. Left closed
// for a while, the window (a renderer process of its own) is let go.
const IDLE_MS = 60 * 1000;
let idleTimer = null;

function releaseWhenIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        if (card && !card.isDestroyed() && !card.isVisible()) card.destroy();
    }, IDLE_MS);
}

// The page says when it has drawn what it was last sent. Whoever sent it may
// be waiting on that: see showSnippetCard.
const PAINT_WAIT_MS = 400;
let shows = 0;
let painted = null;

function settle(id) {
    if (!painted || (id !== undefined && id !== painted.id)) return;
    clearTimeout(painted.timer);
    const { resolve } = painted;
    painted = null;
    resolve();
}

function create() {
    card = new BrowserWindow({
        width: WIDTH,
        height: MIN_HEIGHT,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        // Never takes the keyboard: you can click a line here and carry on
        // typing in the app you were in, which is the whole point of it.
        focusable: false,
        hasShadow: false,
        show: false,
        webPreferences: {
            preload: path.join(electronDir, "universal/snippetCardPreload.js"),
            contextIsolation: true,
            nodeIntegration: false,
        },
    });
    loaded = false;
    card.loadFile(path.join(electronDir, "Assets/snippetCard.html"));
    card.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    card.setAlwaysOnTop(true, "screen-saver");
    card.webContents.once("did-finish-load", () => {
        loaded = true;
        if (showing) card.webContents.send("snippet-card-show", showing);
    });
    card.on("closed", () => { card = null; loaded = false; settle(); });
}

/**
 * Gets the card's window ready without showing it, for when a card is about
 * to be wanted: a new window takes a moment to load, and that moment is
 * better spent while the user is still dragging out a snip.
 */
export function prepareSnippetCard() {
    if (card && !card.isDestroyed()) return;
    create();
    releaseWhenIdle();
}

function place(height) {
    if (!card || card.isDestroyed() || !anchor) return;
    const tall = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height)));
    card.setBounds({ x: anchor.x - WIDTH, y: anchor.y - tall, width: WIDTH, height: tall });
}

const fromCard = (event) => !!card && !card.isDestroyed() && event.sender === card.webContents;

/** Wires the card's own buttons. Called once, at startup. */
export function registerSnippetCard() {
    ipcMain.on("snippet-card-copy", (event, text) => {
        if (fromCard(event) && typeof text === "string" && text) clipboard.writeText(text);
    });
    ipcMain.on("snippet-card-close", (event) => {
        if (!fromCard(event)) return;
        card.hide();
        recheck = null;
        releaseWhenIdle();
    });
    ipcMain.on("snippet-card-recheck", (event) => {
        if (fromCard(event)) recheck?.();
    });
    // The page knows how tall its text is; the window follows, within limits.
    ipcMain.on("snippet-card-size", (event, height) => {
        if (fromCard(event) && Number.isFinite(height)) place(height);
    });
    ipcMain.on("snippet-card-painted", (event, id) => {
        if (fromCard(event)) settle(id);
    });
}

/**
 * Shows a snippet in a small card in the bottom-right corner of whichever
 * screen the pointer is on. It stays until closed, over everything, so the
 * lines can be copied one at a time into another app.
 *
 * Resolves once the card has drawn it (or shortly after, if it never says
 * so). Worth waiting for before starting anything heavy: with the main
 * process busy, a window that was just made or resized can't finish drawing,
 * and sits half-drawn until the work is done.
 */
export function showSnippetCard(snippet) {
    // Three things it can show: text to copy, a spinner with a caption while
    // the text is being worked out, or a sentence saying there isn't any.
    if (!snippet?.text && !snippet?.loading && !snippet?.message) return Promise.resolve();
    clearTimeout(idleTimer);
    if (!card || card.isDestroyed()) create();
    const visible = card.isVisible();
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    anchor = { x: area.x + area.width - MARGIN, y: area.y + area.height - MARGIN };
    // `plain`: every line is just a line. Text read off the screen has colons
    // of its own, and nobody labelled them.
    showing = {
        name: String(snippet.name ?? "Snippet"),
        text: String(snippet.text ?? ""),
        plain: !!snippet.plain,
        loading: snippet.loading ? String(snippet.loading) : "",
        message: snippet.message ? String(snippet.message) : "",
        // A second opinion on text read off the screen: { label, title } for
        // the button, with `run` kept here and never sent to the page.
        recheck: snippet.recheck ? { label: String(snippet.recheck.label), title: String(snippet.recheck.title ?? "") } : null,
        // A quiet line under the text: which reader produced it.
        note: snippet.note ? String(snippet.note) : "",
        theme: resolvedTheme(),
        id: ++shows,
        // "Working on it" over a card that's already up keeps the card's
        // size: it's about to change again, and shrinking only to grow back
        // a moment later is two jumps where one will do.
        keepSize: visible && !!snippet.loading,
    };
    recheck = typeof snippet.recheck?.run === "function" ? snippet.recheck.run : null;
    settle();
    const drawn = new Promise(resolve => {
        painted = { id: showing.id, resolve, timer: setTimeout(() => settle(), PAINT_WAIT_MS) };
    });
    if (!visible) {
        // A rough height first, so it doesn't open as a sliver; the page
        // corrects it. Only for a card coming up: one already on screen is
        // sized by the page once its new contents are in, never before, or
        // the old contents are squeezed into the new shape in between.
        place(64 + 28 * Math.min(14, showing.text.split("\n").length));
    }
    if (loaded) card.webContents.send("snippet-card-show", showing);
    if (!visible) card.showInactive();
    return drawn;
}
