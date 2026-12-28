import { clipboard, net } from "electron";
import fsp from "fs/promises";
import { isIP } from "net";
import os from "os";
import path from "path";
import { showNotification } from "./notification.js";
import { systemActions, systemCommandWording, platformSystemCommands, scriptCommands } from "../platform.js";

/**
 * The built-in commands that are things the system does, rather than scripts:
 * shut down, lock, empty the bin. Each is named here once, for every
 * platform, and carried out by an action the platform supplies (for Windows,
 * win/systemCommands.js). A platform that has no way of doing one simply
 * doesn't list it, and the command isn't offered there.
 *
 * They used to be lines of cmd and PowerShell in a JSON file, written to a
 * temporary script and run in a hidden shell. That tied every one of them to
 * Windows, cost a shell start each time, and reported whatever the shell
 * happened to print.
 *
 *   action        the id the platform's action is looked up by
 *   name          what it's called in search
 *   confirm       asks before running
 *   also          other things people type for it
 *   description   one line for the preview pane and the built-in list
 *   done          the toast shown once it has worked: { icon, title, message }
 *
 * A platform with its own word for something (Windows' Recycle Bin) gives it
 * in systemCommandWording, which overrides name, description and done.
 */
const SHARED = [
    { action: "shutdown", name: "Shutdown", confirm: true, also: ["shut down", "power off", "turn off"], description: "Turns this computer off.", done: { icon: "⏻", title: "Shutting down...", message: "Your PC will shut down shortly" } },
    { action: "restart", name: "Restart", confirm: true, also: ["reboot"], description: "Restarts this computer.", done: { icon: "↺", title: "Restarting...", message: "Your PC will restart shortly" } },
    { action: "sleep", name: "Sleep", confirm: true, also: ["suspend", "standby"], description: "Puts this computer to sleep.", done: { icon: "🌙", title: "Going to sleep...", message: "Your PC will sleep shortly" } },
    { action: "hibernate", name: "Hibernate", confirm: true, description: "Saves the session to disk and powers off.", done: { icon: "💤", title: "Hibernating...", message: "Your session will be saved" } },
    { action: "lock", name: "Lock Screen", also: ["lock computer", "lock pc"], description: "Locks this computer. Sign in to carry on.", done: { icon: "🔒", title: "Screen locked", message: "Sign in to continue" } },
    { action: "signOut", name: "Sign Out", confirm: true, also: ["log out", "log off", "logout", "logoff"], description: "Signs you out and closes everything you have open.", done: { icon: "🚪", title: "Signing out...", message: "Your session is ending" } },
    { action: "openTrash", name: "Open Trash", also: ["trash", "bin", "recycle bin", "deleted files"], description: "Opens the folder of deleted files.", done: { icon: "🗑️", title: "Trash opened", message: "" } },
    { action: "emptyTrash", name: "Empty Trash", confirm: true, also: ["empty bin", "empty recycle bin", "delete trash"], description: "Deletes everything in the trash for good.", done: { icon: "🗑️", title: "Trash emptied", message: "All deleted files removed" } },
    { action: "showDesktop", name: "Show Desktop", also: ["show desktop", "minimise all windows", "hide all windows"], description: "Minimises every open window.", done: { icon: "⬇️", title: "All windows minimized", message: "" } },
    { action: "flushDns", name: "Flush DNS Cache", also: ["clear dns", "reset dns"], description: "Forgets the addresses this computer has looked up, so they are looked up afresh.", done: { icon: "🌐", title: "DNS cache flushed", message: "DNS resolver cache cleared" } },
    { action: "copyPublicIp", name: "Copy Public IP to Clipboard", also: ["what is my ip", "my ip address", "external ip"], description: "Looks up the address the internet sees you at (through api.ipify.org) and copies it.", done: { icon: "🌐", title: "Public IP copied", message: "" } },
    { action: "openTerminal", name: "Open Terminal", also: ["terminal", "command line", "console"], description: "Opens a terminal window.", done: { icon: "⌨️", title: "Terminal opened", message: "" } },
    { action: "openHostsFile", name: "Open Hosts File", also: ["edit hosts", "etc hosts"], description: "Opens the hosts file in a text editor.", done: { icon: "📄", title: "Hosts file opened", message: "" } },
    { action: "screenshot", name: "Take Screenshot", also: ["screen capture", "snipping tool", "capture screen"], description: "Starts the system's own screenshot tool.", done: { icon: "✂️", title: "Screenshot", message: "Drag over what you want to capture" } },
    { action: "clearTempFiles", name: "Clear Temp Files", confirm: true, also: ["delete temporary files", "clean temp"], description: "Deletes what's in the temporary files folder. Anything still in use is left.", done: { icon: "🧹", title: "Temp files cleared", message: "" } },
];

// ─── actions that need nothing from the platform ─────────────────────────────

async function publicIp() {
    const response = await net.fetch("https://api.ipify.org", { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`The lookup service answered ${response.status}.`);
    const ip = (await response.text()).trim();
    if (!isIP(ip)) throw new Error("The lookup service didn't send back an address.");
    return ip;
}

// Scripts for commands that open a terminal sit here until the terminal has
// read them (see runCommand.js on Windows), so they are left alone.
const TEMP_KEPT = new Set(["volt-commands"]);

/**
 * Deletes everything in `folder` that will go. A file something still has
 * open can't be deleted, and that isn't a failure: it is counted and left.
 */
export async function clearFolder(folder, kept = TEMP_KEPT) {
    const names = (await fsp.readdir(folder)).filter(name => !kept.has(name));
    let removed = 0;
    let left = 0;
    // A few at a time: thousands of deletes at once would starve everything else.
    const queue = [...names];
    const worker = async () => {
        for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
            try {
                await fsp.rm(path.join(folder, name), { recursive: true, force: true });
                removed++;
            } catch {
                left++;
            }
        }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return { removed, left };
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

const sharedActions = {
    copyPublicIp: async () => {
        const ip = await publicIp();
        clipboard.writeText(ip);
        return { message: ip };
    },
    clearTempFiles: async () => {
        const { removed, left } = await clearFolder(os.tmpdir());
        return { message: left ? `${plural(removed, "item")} removed, ${left} in use and left` : `${plural(removed, "item")} removed` };
    },
};

// The platform's own way wins where it has one.
const actions = { ...sharedActions, ...systemActions };

/** The shared list in this platform's words, then the commands only it has. */
const catalogue = [
    ...SHARED.map(command => {
        const own = systemCommandWording[command.action];
        return own ? { ...command, ...own, done: { ...command.done, ...own.done } } : command;
    }),
    ...platformSystemCommands,
].filter(command => typeof actions[command.action] === "function");

const toasts = new Map(catalogue.map(command => [command.action, command.done]));

const asCommand = ({ action, name, confirm, also, description }) => ({
    name,
    type: confirm ? "commandConfirm" : "command",
    appId: null,
    source: "system",
    action,
    description,
    also,
});

/**
 * Every built-in command this platform can run: the system commands it has
 * an action for, then its scripts. Custom commands are added to these in
 * startup.js. Plain data, no functions, since the list crosses to the page.
 */
export function builtInCommands() {
    return [...catalogue.map(asCommand), ...scriptCommands];
}

function summarise(detail) {
    const text = String(detail ?? "").trim().replace(/\s+/g, " ");
    if (!text) return "It did not complete successfully";
    return text.length > 140 ? `${text.slice(0, 139)}…` : text;
}

/**
 * Runs a system command and resolves { ok } or { ok: false, detail }. A
 * failure is the caller's to show, as with a script (see runCommand.js).
 */
export async function runSystemCommand(command) {
    const run = actions[command?.action];
    if (typeof run !== "function") {
        return { ok: false, detail: `${command?.name ?? "This command"} isn't available on this system.` };
    }
    try {
        const outcome = await run();
        const done = toasts.get(command.action) ?? {};
        showNotification({
            icon: done.icon ?? "⚡",
            title: done.title ?? command.name,
            message: outcome?.message ?? done.message ?? "",
        });
        return { ok: true };
    } catch (err) {
        console.error(`System command failed: ${command.name}`, err?.message ?? err);
        return { ok: false, detail: summarise(err?.message ?? err) };
    }
}
