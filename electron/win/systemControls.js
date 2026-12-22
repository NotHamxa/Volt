import { spawn } from "child_process";
import { audioState, setAudioLevel, setAudioMuted } from "./native.js";
import { tapKey } from "./windowFocus.js";

const percent = (value) => Math.max(0, Math.min(100, Math.round(Number(value) || 0)));

// The default output's level and mute, { level, muted }. Null when there is
// no output device.
export const getVolume = async () => audioState();
export const setVolume = async (level) => setAudioLevel(percent(level));
/** Flips mute, and answers with where that leaves things. */
export const toggleMute = async () => setAudioMuted("toggle");

// ─── brightness ──────────────────────────────────────────────────────────────
// Windows only exposes the built-in screen's brightness through WMI, which is
// reached through PowerShell. It is started when a brightness row is first
// used, kept while the slider is being worked, and let go a minute later.
const HELPER_IDLE_MS = 60 * 1000;
let ps = null;
let outputBuffer = "";
let idleTimer = null;
// Callers waiting on tagged answers ("BRG:40"), a queue per tag: the helper
// answers in the order it was asked.
const pendingTagged = new Map();

function stopHelper() {
    clearTimeout(idleTimer);
    idleTimer = null;
    try { ps?.stdin.end(); } catch { /* already gone */ }
    try { ps?.kill(); } catch { /* already gone */ }
}

function helper() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(stopHelper, HELPER_IDLE_MS);
    if (ps) return ps;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-NoExit", "-Command", "-"], {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
    });
    ps = child;
    outputBuffer = "";
    child.stdout.on("data", (data) => {
        outputBuffer += data.toString();
        const lines = outputBuffer.split("\n");
        outputBuffer = lines.pop();
        for (const line of lines) {
            const tagged = /^([A-Z]{2,3}):(.*)$/.exec(line.trim());
            if (tagged) pendingTagged.get(tagged[1])?.shift()?.resolve(tagged[2]);
        }
    });
    const gone = () => {
        if (ps !== child) return;
        ps = null;
        for (const queue of pendingTagged.values()) for (const waiting of queue) waiting.resolve(null);
        pendingTagged.clear();
    };
    child.on("exit", gone);
    child.on("error", gone);
    child.stdin.on("error", () => { /* closed under us; "exit" follows */ });
    return child;
}

/**
 * Runs one expression in the helper and resolves with what it printed after
 * `tag:`, or null if it doesn't answer in time. The helper works through its
 * input in order, so a slow call ahead delays this.
 */
function askHelper(tag, expression, timeoutMs) {
    return new Promise(resolve => {
        const child = helper();
        if (!pendingTagged.has(tag)) pendingTagged.set(tag, []);
        // A caller that gives up keeps its place in the queue: its answer
        // still arrives, and must not be handed to whoever asked next.
        const waiting = { resolve: (value) => { waiting.resolve = () => {}; resolve(value); } };
        pendingTagged.get(tag).push(waiting);
        child.stdin.write(`"${tag}:" + ${expression}\n`);
        setTimeout(() => waiting.resolve(null), timeoutMs);
    });
}

const BRIGHTNESS = "Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1";
const BRIGHTNESS_METHODS = "Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1";

const parseLevel = (answer) => (/^\d{1,3}$/.test(String(answer ?? "").trim()) ? Number(answer) : null);

/**
 * The built-in screen's brightness as a percentage. Null where Windows can't
 * set it: a desktop's monitor is dimmed by its own buttons, not by Windows.
 */
export async function getBrightness() {
    return parseLevel(await askHelper("BRG", `(${BRIGHTNESS}).CurrentBrightness`, 6000));
}

/** The level it was set to, or null if this screen can't be set. */
export async function setBrightness(level) {
    const wanted = percent(level);
    const script = `$(try { Invoke-CimMethod -InputObject (${BRIGHTNESS_METHODS}) -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]${wanted} } -ErrorAction Stop | Out-Null; ${wanted} } catch { "" })`;
    return parseLevel(await askHelper("BRS", script, 6000));
}

// The keys a media keyboard has. Whatever is playing answers them, the same
// as it would the real thing.
const MEDIA_KEYS = { playpause: 0xB3, next: 0xB0, previous: 0xB1, stop: 0xB2 };

export function pressMediaKey(name) {
    const key = MEDIA_KEYS[name];
    return key ? tapKey(key) : false;
}
