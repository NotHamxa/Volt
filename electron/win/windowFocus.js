import { spawn } from 'child_process';

let ps = null;
let psReady = false;
let outputBuffer = '';
let pendingHwndResolve = null;
// Callers waiting on tagged answers ("SEQ:12", "SEL:True", "FG:chrome"), a
// queue per tag: the helper answers in the order it was asked.
const pendingTagged = new Map();
let lastForeignHwnd = null;
let ownHwnd = null;
// Goes up each time a helper is started, so code that taught the last one
// something (extra types) knows to teach the new one.
let generation = 0;

export function initWindowFocusTracker() {
    generation++;
    ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-NoExit', '-Command', '-'], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
    });

    ps.stdout.on('data', (data) => {
        outputBuffer += data.toString();
        const lines = outputBuffer.split('\n');
        outputBuffer = lines.pop();

        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;

            if (!psReady) {
                if (trimmed === 'READY') psReady = true;
                continue;
            }

            // Tagged, so a clipboard counter is never mistaken for a window handle.
            const tagged = /^([A-Z]{2,3}):(.*)$/.exec(trimmed);
            if (tagged) {
                pendingTagged.get(tagged[1])?.shift()?.resolve(tagged[2]);
                continue;
            }

            if (pendingHwndResolve) {
                const hwnd = parseInt(trimmed, 10);
                if (!isNaN(hwnd) && hwnd > 0) {
                    pendingHwndResolve(hwnd);
                    pendingHwndResolve = null;
                }
            }
        }
    });

    ps.on('exit', () => {
        psReady = false;
        ps = null;
        for (const queue of pendingTagged.values()) for (const waiting of queue) waiting.resolve(null);
        pendingTagged.clear();
    });

    // The blank line after the closing "@ is load-bearing: PowerShell reading
    // commands from stdin holds a multi-line statement until an empty line
    // ends it. Without one it never ran, READY never arrived, and every call
    // into this helper was silently a no-op.
    ps.stdin.write(`Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class VoltWin32 {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int dwProcessId);
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    // Injected keys mix with whatever is physically held. Sending Ctrl+C while
    // a hotkey's Alt is still down makes Ctrl+Alt+C, and letting go of Alt for
    // the user would leave their held Space typing over the selection. So:
    // wait until nothing at all is held, and give up rather than guess.
    public static bool WaitForKeysUp(int timeoutMs) {
        for (int waited = 0; waited <= timeoutMs; waited += 15) {
            bool held = false;
            for (int key = 0x08; key <= 0xFE && !held; key++) {
                if ((GetAsyncKeyState(key) & 0x8000) != 0) held = true;
            }
            if (!held) return true;
            System.Threading.Thread.Sleep(15);
        }
        return false;
    }
    [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint mapType);
    // Typed the way a keyboard would: each key with its hardware scan code,
    // and a breath between them. All four events in one instant with no scan
    // code are ignored by File Explorer (and so, presumably, by others),
    // which is how a Ctrl+C that "was sent" copied nothing.
    static void Chord(byte key) {
        byte ctrlScan = (byte)MapVirtualKey(0x11, 0);
        byte keyScan = (byte)MapVirtualKey(key, 0);
        keybd_event(0x11, ctrlScan, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(25);
        keybd_event(key, keyScan, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(25);
        keybd_event(key, keyScan, 2, UIntPtr.Zero);
        System.Threading.Thread.Sleep(25);
        keybd_event(0x11, ctrlScan, 2, UIntPtr.Zero);
    }
    // One key, pressed and let go: the media and volume keys.
    public static void Tap(byte key) {
        keybd_event(key, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(20);
        keybd_event(key, 0, 2, UIntPtr.Zero);
    }
    public static bool Paste() {
        if (!WaitForKeysUp(1500)) return false;
        Chord(0x56);
        return true;
    }
    public static bool CopySelection() {
        if (!WaitForKeysUp(1500)) return false;
        Chord(0x43);
        return true;
    }
    public static string ForegroundProcess() {
        try {
            uint processId;
            GetWindowThreadProcessId(GetForegroundWindow(), out processId);
            return System.Diagnostics.Process.GetProcessById((int)processId).ProcessName;
        } catch { return ""; }
    }
}
"@

Write-Output "READY"
`);
}

// Volt's own hwnd, so a capture that lands a beat too late, after the window
// has already taken the foreground, doesn't record Volt as the app to go back
// to. The query runs in the PowerShell helper, so it's inherently racy against
// our own show().
export function setOwnWindowHandle(hwnd) {
    ownHwnd = hwnd;
}

export function captureForegroundWindow() {
    if (!psReady || !ps) return;
    pendingHwndResolve = (hwnd) => {
        if (hwnd !== ownHwnd) lastForeignHwnd = hwnd;
    };
    ps.stdin.write('[VoltWin32]::GetForegroundWindow()\n');
}

export function restoreForegroundWindow() {
    if (!psReady || !ps || !lastForeignHwnd) return;
    const hwnd = lastForeignHwnd;
    lastForeignHwnd = null;
    ps.stdin.write(`[VoltWin32]::AllowSetForegroundWindow(-1)\n`);
    ps.stdin.write(`[VoltWin32]::SetForegroundWindow([System.IntPtr]::new(${hwnd}))\n`);
}

/**
 * Runs one expression in the helper and resolves with what it printed after
 * `tag:`, or null if the helper isn't running or doesn't answer in time. The
 * helper works through its input in order, so a slow call ahead delays this.
 */
export function askHelper(tag, expression, timeoutMs = 1000) {
    if (!psReady || !ps) return Promise.resolve(null);
    return new Promise(resolve => {
        if (!pendingTagged.has(tag)) pendingTagged.set(tag, []);
        // A caller that gives up keeps its place in the queue: its answer
        // still arrives, and must not be handed to whoever asked next.
        const waiting = { resolve: (value) => { waiting.resolve = () => {}; resolve(value); } };
        pendingTagged.get(tag).push(waiting);
        ps.stdin.write(`"${tag}:" + ${expression}\n`);
        setTimeout(() => waiting.resolve(null), timeoutMs);
    });
}

/**
 * A counter Windows bumps every time the clipboard's contents change, or null
 * while the helper isn't running. Lets clipboard history notice a copy without
 * reading (and decoding) whatever is on the clipboard twice a second.
 */
export async function clipboardSequence() {
    const answer = await askHelper("SEQ", "[VoltWin32]::GetClipboardSequenceNumber()");
    const sequence = parseInt(answer ?? "", 10);
    return Number.isNaN(sequence) ? null : sequence;
}

/**
 * Presses Ctrl+V in whichever window has the foreground. Queued behind the
 * focus restore in the same helper, with a pause for that window to actually
 * come forward, so the keys can't land in Volt on its way out. It also waits
 * for the Enter that asked for the paste to be let go, or that Enter would
 * start repeating into the other app.
 */
export function pasteIntoForeground() {
    if (!psReady || !ps) return false;
    ps.stdin.write('Start-Sleep -Milliseconds 120; [void][VoltWin32]::Paste()\n');
    return true;
}

/**
 * Presses Ctrl+C in the foreground window, once the hotkey that asked for it
 * has been released. True if the keys were sent, which says nothing about
 * whether anything was selected: watch the clipboard counter for that.
 */
export async function copySelectionInForeground() {
    return (await askHelper("SEL", "[VoltWin32]::CopySelection()", 2500)) === "True";
}

/** The process name behind the foreground window ("chrome"), "" if unknown, null without the helper. */
export function foregroundProcess() {
    return askHelper("FG", "[VoltWin32]::ForegroundProcess()");
}

/**
 * Sends the helper a script to run, with nothing expected back. False when
 * the helper isn't running. A script spanning several lines must end in a
 * blank one, or PowerShell holds it waiting for more.
 */
export function runInHelper(script) {
    if (!psReady || !ps) return false;
    ps.stdin.write(script.endsWith("\n") ? script : `${script}\n`);
    return true;
}

/** Which helper process is running, counting from 1. See `generation`. */
export function helperGeneration() {
    return generation;
}
