import { BrowserWindow, desktopCapturer, ipcMain, screen } from "electron";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Left open and forgotten, an overlay would cover the screen for good.
const ABANDONED_MS = 2 * 60 * 1000;

/**
 * The snip in progress, if any: one overlay window per display, the picture
 * each is showing, and who is waiting for the result.
 */
let session = null;

function end(result) {
    const finished = session;
    if (!finished) return;
    session = null;
    clearTimeout(finished.timer);
    for (const win of finished.windows) {
        if (!win.isDestroyed()) win.destroy();
    }
    finished.resolve(result);
}

const shotFor = (sender) => session?.shots.get(sender.id) ?? null;

/** Wires the overlay's messages. Called once, at startup. */
export function registerScreenSnip() {
    ipcMain.on("snip-overlay-ready", (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!shotFor(event.sender) || !win || win.isDestroyed()) return;
        win.show();
        // Whichever screen the pointer is on gets the keyboard, for Esc.
        const pointer = screen.getCursorScreenPoint();
        if (screen.getDisplayNearestPoint(pointer).id === shotFor(event.sender).display.id) win.focus();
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
    // One size is asked of every screen, so ask for the largest: a smaller
    // screen's picture comes back scaled, and the crop scales to match.
    const largest = displays.reduce((size, display) => ({
        width: Math.max(size.width, Math.round(display.bounds.width * display.scaleFactor)),
        height: Math.max(size.height, Math.round(display.bounds.height * display.scaleFactor)),
    }), { width: 0, height: 0 });
    let sources = [];
    try {
        sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: largest });
    } catch (err) {
        console.warn("Screen capture failed:", err?.message ?? err);
        return null;
    }

    return new Promise(resolve => {
        session = { windows: [], shots: new Map(), resolve, timer: setTimeout(() => end(null), ABANDONED_MS) };
        for (const display of displays) {
            const source = sources.find(s => s.display_id === String(display.id)) ?? (displays.length === 1 ? sources[0] : null);
            if (!source || source.thumbnail.isEmpty()) continue;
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
                // Without the resize frame, and with the bounds set again
                // below: Windows otherwise trims a borderless window to the
                // work area, leaving the taskbar uncovered and the picture
                // squashed to fit what's left.
                thickFrame: false,
                backgroundColor: "#000000",
                webPreferences: {
                    preload: path.join(__dirname, "snipOverlayPreload.js"),
                    contextIsolation: true,
                    nodeIntegration: false,
                },
            });
            win.setBounds(display.bounds);
            // Above the taskbar, and above anything else that's always on top.
            win.setAlwaysOnTop(true, "screen-saver");
            session.windows.push(win);
            session.shots.set(win.webContents.id, { image: source.thumbnail, display });
            win.webContents.once("did-finish-load", () => {
                // JPEG for the backdrop: it's only looked at. The crop is cut
                // from the original, untouched.
                win.webContents.send("snip-overlay-show", {
                    image: `data:image/jpeg;base64,${source.thumbnail.toJPEG(92).toString("base64")}`,
                    hint,
                });
            });
            // Clicking through to another window means it was abandoned.
            win.on("blur", () => {
                setTimeout(() => {
                    if (session?.windows.includes(win) && !session.windows.some(w => !w.isDestroyed() && w.isFocused())) end(null);
                }, 150);
            });
            win.loadFile(path.join(__dirname, "../Assets/snipOverlay.html"));
        }
        if (!session.windows.length) end(null);
    });
}
