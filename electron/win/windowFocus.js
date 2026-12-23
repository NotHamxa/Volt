import {
    GetForegroundWindow,
    SetForegroundWindow,
    AllowSetForegroundWindow,
    GetClipboardSequenceNumber,
    GetAsyncKeyState,
    MapVirtualKey,
    keyDown,
    keyUp,
    windowProcessId,
    processName,
} from "./native.js";

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

let lastForeignHwnd = null;
let ownHwnd = null;

// Volt's own hwnd, so a capture made while the window already has the
// foreground doesn't record Volt as the app to go back to.
export function setOwnWindowHandle(hwnd) {
    ownHwnd = hwnd;
}

/** Remembers which window is in front, to hand the foreground back to later. */
export function captureForegroundWindow() {
    const hwnd = Number(GetForegroundWindow());
    if (!hwnd || hwnd === ownHwnd) return;
    // Another of Volt's windows (the snip overlay is one that takes focus)
    // isn't somewhere to go back to, and is gone by the time it would be.
    // Nothing is remembered then, and Windows picks what comes forward.
    lastForeignHwnd = windowProcessId(hwnd) === process.pid ? null : hwnd;
}

/** The window in front, as a handle, unless it is one of Volt's own: then 0. */
export function foreignForegroundWindow() {
    const hwnd = Number(GetForegroundWindow());
    return hwnd && windowProcessId(hwnd) !== process.pid ? hwnd : 0;
}

export function restoreForegroundWindow() {
    if (!lastForeignHwnd) return;
    const hwnd = lastForeignHwnd;
    lastForeignHwnd = null;
    AllowSetForegroundWindow(0xFFFFFFFF);
    SetForegroundWindow(hwnd);
}

/**
 * A counter Windows bumps every time the clipboard's contents change. Lets
 * clipboard history notice a copy without reading (and decoding) whatever is
 * on the clipboard twice a second.
 */
export function clipboardSequence() {
    return GetClipboardSequenceNumber();
}

// Injected keys mix with whatever is physically held. Sending Ctrl+C while a
// hotkey's Alt is still down makes Ctrl+Alt+C, and letting go of Alt for the
// user would leave their held Space typing over the selection. So: wait until
// nothing at all is held, and give up rather than guess.
async function waitForKeysUp(timeoutMs) {
    for (let waited = 0; waited <= timeoutMs; waited += 15) {
        let held = false;
        for (let key = 0x08; key <= 0xFE && !held; key++) {
            if (GetAsyncKeyState(key) & 0x8000) held = true;
        }
        if (!held) return true;
        await sleep(15);
    }
    return false;
}

const CTRL = 0x11;

// Typed the way a keyboard would: each key with its hardware scan code, and a
// breath between them. All four events in one instant with no scan code are
// ignored by File Explorer (and so, presumably, by others), which is how a
// Ctrl+C that "was sent" copied nothing.
async function chord(key) {
    const ctrlScan = MapVirtualKey(CTRL, 0) & 0xFF;
    const keyScan = MapVirtualKey(key, 0) & 0xFF;
    keyDown(CTRL, ctrlScan);
    await sleep(25);
    keyDown(key, keyScan);
    await sleep(25);
    keyUp(key, keyScan);
    await sleep(25);
    keyUp(CTRL, ctrlScan);
}

// One chord at a time: two overlapping would interleave their key events.
let typing = Promise.resolve();
const inTurn = (work) => {
    const result = typing.then(work);
    typing = result.catch(() => {});
    return result;
};

/**
 * Presses Ctrl+V in whichever window has the foreground. After a pause for
 * that window to actually come forward, so the keys can't land in Volt on its
 * way out. It also waits for the Enter that asked for the paste to be let go,
 * or that Enter would start repeating into the other app.
 */
export function pasteIntoForeground() {
    inTurn(async () => {
        await sleep(120);
        if (await waitForKeysUp(1500)) await chord(0x56);
    }).catch(err => console.warn("Paste failed:", err?.message ?? err));
    return true;
}

/**
 * Presses Ctrl+C in the foreground window, once the hotkey that asked for it
 * has been released. True if the keys were sent, which says nothing about
 * whether anything was selected: watch the clipboard counter for that.
 */
export function copySelectionInForeground() {
    return inTurn(async () => {
        if (!await waitForKeysUp(1500)) return false;
        await chord(0x43);
        return true;
    }).catch(() => false);
}

/** One key, pressed and let go: the media and volume keys. */
export function tapKey(key) {
    inTurn(async () => {
        keyDown(key);
        await sleep(20);
        keyUp(key);
    }).catch(() => {});
    return true;
}

/** The process name behind the foreground window ("chrome"), "" if unknown. */
export function foregroundProcess() {
    try {
        return processName(windowProcessId(Number(GetForegroundWindow())));
    } catch {
        return "";
    }
}
