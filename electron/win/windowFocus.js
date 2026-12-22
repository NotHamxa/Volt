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
