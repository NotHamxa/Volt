import { BrowserWindow, desktopCapturer, globalShortcut, ipcMain, nativeImage, screen } from "electron";
import path from "path";
import { electronDir } from "../paths.js";
import { captureScreen, bringToFront, foreignForegroundWindow } from "../platform.js";

const PRELOAD = path.join(electronDir, "universal/snipOverlayPreload.js");
const PAGE = path.join(electronDir, "Assets/snipOverlay.html");

// Left open and forgotten, an overlay would cover the screen for good.
const ABANDONED_MS = 2 * 60 * 1000;
// A finished overlay is hidden, not closed, so the next snip opens at once.
// Left unused this long, its window (a renderer process of its own) is let go.
const KEEP_WARM_MS = 5 * 60 * 1000;
// The page says when the picture is drawn. If it never does, the overlay is
// shown anyway: an overlay nobody can see blocks every snip after it.
const REVEAL_MAX_MS = 400;

/**
 * The snip in progress, if any: one overlay window per display, the picture
 * each is showing, and who is waiting for the result.
 */
let session = null;

/** Overlay windows kept from earlier snips, by display id. */
const warm = new Map();
let coolTimer = null;

function closeWarmWindows() {
    clearTimeout(coolTimer);
    coolTimer = null;
    for (const { win } of warm.values()) {
        if (!win.isDestroyed()) win.destroy();
    }
    warm.clear();
}

function end(result) {
    const finished = session;
    if (!finished) return;
    session = null;
    clearTimeout(finished.timer);
    try { globalShortcut.unregister("Escape"); } catch { /* never taken */ }
    for (const win of finished.windows) {
        if (win.isDestroyed()) continue;
        clearTimeout(finished.reveals.get(win));
        win.hide();
        // Transparent again and without its picture, so the next snip can't
        // open on this one's.
        win.setOpacity(0);
        win.webContents.send("snip-overlay-reset");
    }
    // Back to the app that was in front. Left to Windows, the keyboard goes
    // to another of Volt's windows, hidden or not, and nothing typed lands.
    if (finished.previous) bringToFront(finished.previous);
    clearTimeout(coolTimer);
    coolTimer = setTimeout(closeWarmWindows, KEEP_WARM_MS);
    finished.resolve(result);
}

const shotFor = (sender) => session?.shots.get(sender.id) ?? null;

function reveal(win) {
    if (!session?.windows.includes(win) || win.isDestroyed()) return;
    clearTimeout(session.reveals.get(win));
    win.setOpacity(1);
}

/** Wires the overlay's messages. Called once, at startup. */
export function registerScreenSnip() {
    // The page has drawn the picture: it can be seen now.
    ipcMain.on("snip-overlay-ready", (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (shotFor(event.sender) && win) reveal(win);
    });

    ipcMain.on("snip-overlay-done", (event, rect) => {
        const shot = shotFor(event.sender);
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!shot || !win) return;
        // The window is in screen points, the picture in real pixels.
        const [width, height] = win.getContentSize();
        const image = shot.image.getSize();
        const scaleX = image.width / width;
        const scaleY = image.height / height;
        const x = Math.max(0, Math.min(image.width - 1, Math.round(Number(rect?.x) * scaleX)));
        const y = Math.max(0, Math.min(image.height - 1, Math.round(Number(rect?.y) * scaleY)));
        const crop = {
            x,
            y,
            width: Math.max(1, Math.min(image.width - x, Math.round(Number(rect?.width) * scaleX))),
            height: Math.max(1, Math.min(image.height - y, Math.round(Number(rect?.height) * scaleY))),
        };
        if (![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite)) { end(null); return; }
        end(shot.image.crop(crop).toPNG());
    });

    ipcMain.on("snip-overlay-cancel", (event) => {
        if (shotFor(event.sender)) end(null);
    });
}

/** True while an overlay is up, waiting for a selection. */
export function snipInProgress() {
    return !!session;
}

/** Puts away an overlay that is up, as Esc does. */
export function cancelScreenSnip() {
    end(null);
}

/**
 * A picture of every display, by display id, taken straight from the desktop.
 * Null if that isn't possible here, and the slower capture has to be used.
 */
function grabDisplays(displays) {
    const shots = new Map();
    try {
        for (const display of displays) {
            // Displays are laid out in points; the desktop is in real pixels.
            const area = screen.dipToScreenRect(null, display.bounds);
            const pixels = captureScreen(area);
            if (!pixels) return null;
            shots.set(display.id, nativeImage.createFromBitmap(pixels, { width: area.width, height: area.height }));
        }
    } catch (err) {
        console.warn("Screen grab failed:", err?.message ?? err);
        return null;
    }
    return shots;
}

/** The same, through Electron's own capture: correct everywhere, but it takes most of a second. */
async function captureDisplays(displays) {
    // One size is asked of every screen, so ask for the largest: a smaller
    // screen's picture comes back scaled, and the crop scales to match.
    const largest = displays.reduce((size, display) => ({
        width: Math.max(size.width, Math.round(display.bounds.width * display.scaleFactor)),
        height: Math.max(size.height, Math.round(display.bounds.height * display.scaleFactor)),
    }), { width: 0, height: 0 });
    const shots = new Map();
    try {
        const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: largest });
        for (const display of displays) {
            const source = sources.find(s => s.display_id === String(display.id)) ?? (displays.length === 1 ? sources[0] : null);
            if (source && !source.thumbnail.isEmpty()) shots.set(display.id, source.thumbnail);
        }
    } catch (err) {
        console.warn("Screen capture failed:", err?.message ?? err);
    }
    return shots;
}

/** An overlay window for a display: the one kept from last time, or a new one. */
function overlayFor(display) {
    const kept = warm.get(display.id);
    if (kept && !kept.win.isDestroyed()) return kept;
    const win = new BrowserWindow({
        ...display.bounds,
        frame: false,
        show: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        // Without the resize frame, and with the bounds set again before it
        // is shown: Windows otherwise trims a borderless window to the work
        // area, leaving the taskbar uncovered and the picture squashed to fit
        // what's left.
        thickFrame: false,
        backgroundColor: "#000000",
        webPreferences: {
            preload: PRELOAD,
            contextIsolation: true,
            nodeIntegration: false,
        },
    });
    const entry = { win, loaded: false, pending: null };
    win.webContents.once("did-finish-load", () => {
        entry.loaded = true;
        if (entry.pending) win.webContents.send("snip-overlay-show", entry.pending);
        entry.pending = null;
    });
    // Clicking through to another window means it was abandoned.
    win.on("blur", () => {
        setTimeout(() => {
            if (session?.windows.includes(win) && !session.windows.some(w => !w.isDestroyed() && w.isFocused())) end(null);
        }, 150);
    });
    win.on("closed", () => {
        if (warm.get(display.id) === entry) warm.delete(display.id);
        if (session?.windows.includes(win)) end(null);
    });
    win.loadFile(PAGE);
    warm.set(display.id, entry);
    return entry;
}

/**
 * Lets the user drag out part of the screen, and resolves with that part as
 * PNG bytes, or null if they backed out (Esc, a right-click, clicking away).
 *
 * Volt's own overlay rather than Windows' Snipping Tool: that one saves every
 * snip to Pictures, announces it with a notification and leaves it on the
 * clipboard, none of which was asked for.
 *
 * `hint` is the instruction shown at the top of the screen.
 */
export async function takeScreenSnip(hint) {
    if (session) return null;
    const displays = screen.getAllDisplays();
    // The picture first, before anything of Volt's is on screen to be in it.
    const shots = grabDisplays(displays) ?? await captureDisplays(displays);
    if (session) return null;
    // The app being worked in, to hand the keyboard back to afterwards.
    const previous = foreignForegroundWindow();

    return new Promise(resolve => {
        session = { windows: [], shots: new Map(), reveals: new Map(), previous, resolve, timer: setTimeout(() => end(null), ABANDONED_MS) };
        clearTimeout(coolTimer);
        const pointerDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;

        const showing = [];
        for (const display of displays) {
            const image = shots.get(display.id);
            if (!image || image.isEmpty()) continue;
            const entry = overlayFor(display);
            const { win } = entry;
            session.windows.push(win);
            session.shots.set(win.webContents.id, { image, display });
            // Up straight away, but see-through until its picture is drawn.
            // Straight away matters: Windows only lets a window take the
            // keyboard in the moment after the key press that asked for it.
            win.setOpacity(0);
            win.setBounds(display.bounds);
            // Above the taskbar, and above anything else that's always on top.
            win.setAlwaysOnTop(true, "screen-saver");
            win.show();
            session.reveals.set(win, setTimeout(() => reveal(win), REVEAL_MAX_MS));
            showing.push({ entry, image, display });
        }
        if (!session.windows.length) { end(null); return; }

        // Whichever screen the pointer is on gets the keyboard, for Esc.
        const front = (showing.find(s => s.display.id === pointerDisplay) ?? showing[0]).entry.win;
        front.focus();
        if (!front.isFocused()) {
            const handle = front.getNativeWindowHandle();
            bringToFront(handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.readUInt32LE(0));
        }
        // And Esc cancels whether or not the overlay got the keyboard.
        try { globalShortcut.register("Escape", () => end(null)); } catch { /* another app holds it */ }

        for (const { entry, image } of showing) {
            // JPEG for the backdrop: it's only looked at. The crop is cut
            // from the original, untouched.
            const message = { image: `data:image/jpeg;base64,${image.toJPEG(92).toString("base64")}`, hint };
            if (entry.loaded) entry.win.webContents.send("snip-overlay-show", message);
            else entry.pending = message;
        }
    });
}
