import { spawn } from "child_process";
import path from "path";
import { emptyRecycleBin, flushDnsCache, lockWorkStation, minimizeAllWindows, shellOpen, suspendSystem } from "./native.js";
import scripts from "./commands.json" with { type: "json" };

// How Windows carries out the built-in system commands. The list of commands
// itself, their names and whether they ask first, lives in
// universal/systemCommands.js; this is only the doing. Each action resolves
// when the thing has been done (or started, for something that opens), and
// throws with a message for the user when it couldn't be.
//
// Nothing here goes through a shell. The handful of programs that are run are
// started directly, by their full path in System32.

const windowsDir = () => process.env.SystemRoot || process.env.windir || "C:\\Windows";
const system32 = (...parts) => path.join(windowsDir(), "System32", ...parts);

const RUN_TIMEOUT_MS = 30 * 1000;
const OUTPUT_TAIL = 2048;

/** Runs a program to its end with no window. Rejects with what it printed if it failed. */
export function run(file, args, timeoutMs = RUN_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        const child = spawn(file, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        const collect = chunk => { output = (output + chunk).slice(-OUTPUT_TAIL); };
        child.stdout.on("data", collect);
        child.stderr.on("data", collect);
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error(`${path.basename(file)} didn't finish in time.`));
        }, timeoutMs);
        child.on("error", err => { clearTimeout(timer); reject(err); });
        child.on("close", code => {
            clearTimeout(timer);
            if (code === 0) resolve();
            else reject(new Error(output.trim() || `${path.basename(file)} exited with code ${code}.`));
        });
    });
}

// shutdown.exe handles the privilege a shutdown needs, and says why when it
// can't do what was asked (hibernation switched off, say).
const shutdown = (...flags) => () => run(system32("shutdown.exe"), flags);
// DisplaySwitch is the Win + P panel's own program; a flag picks for it.
const display = (mode) => () => shellOpen(system32("DisplaySwitch.exe"), mode);

/** Action id → what does it. The ids without a dot are the ones every platform is asked for. */
export const systemActions = {
    shutdown: shutdown("/s", "/t", "0"),
    restart: shutdown("/r", "/t", "0"),
    hibernate: shutdown("/h"),
    signOut: shutdown("/l"),
    sleep: suspendSystem,
    lock: () => {
        if (!lockWorkStation()) throw new Error("Windows wouldn't lock the screen.");
    },
    openTrash: () => shellOpen("shell:RecycleBinFolder"),
    emptyTrash: emptyRecycleBin,
    showDesktop: () => {
        if (!minimizeAllWindows()) throw new Error("The taskbar didn't answer.");
    },
    flushDns: () => {
        if (!flushDnsCache()) throw new Error("Windows wouldn't clear the DNS cache.");
    },
    openTerminal: () => {
        try {
            shellOpen("wt.exe");
        } catch {
            // Windows Terminal isn't on every PC. PowerShell is.
            shellOpen(system32("WindowsPowerShell", "v1.0", "powershell.exe"));
        }
    },
    openHostsFile: () => shellOpen(system32("notepad.exe"), `"${system32("drivers", "etc", "hosts")}"`),
    screenshot: () => shellOpen("ms-screenclip:"),

    "win.displayInternal": display("/internal"),
    "win.displayClone": display("/clone"),
    "win.displayExtend": display("/extend"),
    "win.displayExternal": display("/external"),
    "win.systemProperties": () => shellOpen(system32("sysdm.cpl")),
    "win.systemRestore": () => shellOpen(system32("rstrui.exe")),
    "win.startupFolder": () => shellOpen("shell:startup"),
    "win.godMode": () => shellOpen("shell:::{ED7BA470-8E54-465E-825C-99712043E01C}"),
};

/** Where Windows has its own word for a shared command: name, description and toast, any of them. */
export const systemCommandWording = {
    openTrash: { name: "Open Recycle Bin", description: "Opens the Recycle Bin.", done: { title: "Recycle Bin opened" } },
    emptyTrash: { name: "Empty Recycle Bin", description: "Deletes everything in the Recycle Bin for good.", done: { title: "Recycle Bin emptied" } },
    showDesktop: { name: "Minimize All Windows" },
    openTerminal: { name: "Open Windows Terminal", description: "Opens Windows Terminal, or PowerShell where it isn't installed." },
    openHostsFile: { description: "Opens the hosts file in Notepad. Saving it needs Notepad run as administrator." },
    screenshot: { name: "Take Screenshot (Snip)", description: "Starts Windows' own snipping overlay." },
};

/** Commands only Windows has. Same shape as the shared list in universal/systemCommands.js. */
export const platformSystemCommands = [
    { action: "win.displayInternal", name: "Display - PC Screen Only", also: ["project pc screen only", "internal display"], description: "Shows the desktop on this PC's own screen only, as Win + P does.", done: { icon: "🖥️", title: "Display: PC screen only", message: "External displays disconnected" } },
    { action: "win.displayClone", name: "Display - Duplicate", also: ["mirror display", "project duplicate"], description: "Shows the same picture on every screen, as Win + P does.", done: { icon: "🖥️", title: "Display: Duplicating", message: "Mirroring to all screens" } },
    { action: "win.displayExtend", name: "Display - Extend", also: ["extend display", "project extend"], description: "Spreads the desktop across every screen, as Win + P does.", done: { icon: "🖥️", title: "Display: Extended", message: "Desktop extended across screens" } },
    { action: "win.displayExternal", name: "Display - Second Screen Only", also: ["external display", "project second screen only"], description: "Shows the desktop on the second screen only, as Win + P does.", done: { icon: "🖥️", title: "Display: Second screen only", message: "Main display disconnected" } },
    { action: "win.systemProperties", name: "Open System Properties", also: ["environment variables", "computer name"], description: "Opens the System Properties window.", done: { icon: "⚙️", title: "System Properties", message: "Opening system properties..." } },
    { action: "win.systemRestore", name: "Open System Restore", also: ["restore point"], description: "Opens System Restore. Windows asks for administrator rights.", done: { icon: "⚙️", title: "System Restore", message: "Opening system restore..." } },
    { action: "win.startupFolder", name: "Open Startup Folder", also: ["startup apps folder"], description: "Opens the folder of shortcuts that start when you sign in.", done: { icon: "📁", title: "Startup folder opened", message: "" } },
    { action: "win.godMode", name: "GodMode (All Settings)", also: ["all tasks", "control panel all"], description: "Opens every Control Panel task in one list.", done: { icon: "⚙️", title: "All settings opened", message: "" } },
];

/**
 * Built-ins that really are scripts: they print into a terminal, or are a
 * few lines of PowerShell with nothing native behind them. Run by
 * runCommand.js like a custom command.
 */
export const scriptCommands = scripts;
