import { askHelper, helperGeneration, runInHelper } from "./windowFocus.js";

// Windows has no command for "set the volume to 40%": the level lives behind
// the Core Audio COM interfaces. This is the smallest slice of them that can
// read and set the default output's level and mute, compiled into the
// PowerShell helper the first time it's needed.
const AUDIO_TYPES = String.raw`using System;
using System.Runtime.InteropServices;
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class VoltMMDeviceEnumerator { }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IVoltMMDeviceEnumerator {
    int NotImpl1();
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IVoltMMDevice device);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IVoltMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
}
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IVoltAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr notify);
    int UnregisterControlChangeNotify(IntPtr notify);
    int GetChannelCount(out int count);
    int SetMasterVolumeLevel(float levelDb, ref Guid context);
    int SetMasterVolumeLevelScalar(float level, ref Guid context);
    int GetMasterVolumeLevel(out float levelDb);
    int GetMasterVolumeLevelScalar(out float level);
    int SetChannelVolumeLevel(uint channel, float levelDb, ref Guid context);
    int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
    int GetChannelVolumeLevel(uint channel, out float levelDb);
    int GetChannelVolumeLevelScalar(uint channel, out float level);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}
public static class VoltAudio {
    static IVoltAudioEndpointVolume Endpoint() {
        var enumerator = (IVoltMMDeviceEnumerator)(new VoltMMDeviceEnumerator());
        IVoltMMDevice device;
        Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out device));
        Guid iid = typeof(IVoltAudioEndpointVolume).GUID;
        object endpoint;
        Marshal.ThrowExceptionForHR(device.Activate(ref iid, 23, IntPtr.Zero, out endpoint));
        return (IVoltAudioEndpointVolume)endpoint;
    }
    // "40|0": the level as a percentage, then 1 when muted. Empty when there is no output device.
    public static string State() {
        try {
            var endpoint = Endpoint();
            float level; bool muted;
            Marshal.ThrowExceptionForHR(endpoint.GetMasterVolumeLevelScalar(out level));
            Marshal.ThrowExceptionForHR(endpoint.GetMute(out muted));
            return ((int)Math.Round(level * 100)) + "|" + (muted ? 1 : 0);
        } catch { return ""; }
    }
    public static string SetLevel(int percent) {
        try {
            Guid none = Guid.Empty;
            Marshal.ThrowExceptionForHR(Endpoint().SetMasterVolumeLevelScalar(Math.Max(0, Math.Min(100, percent)) / 100f, ref none));
        } catch { }
        return State();
    }
    public static string SetMuted(int muted) {
        try {
            Guid none = Guid.Empty;
            var endpoint = Endpoint();
            bool now;
            Marshal.ThrowExceptionForHR(endpoint.GetMute(out now));
            // 2 flips it; 0 and 1 set it.
            Marshal.ThrowExceptionForHR(endpoint.SetMute(muted == 2 ? !now : muted == 1, ref none));
        } catch { }
        return State();
    }
}`;

let audioLoadedFor = 0;

/** Teaches the running helper the audio types, once per helper. False if there is no helper. */
function ensureAudio() {
    const running = helperGeneration();
    if (audioLoadedFor === running) return true;
    // Single-quoted here-string: nothing in it is expanded. The blank line
    // after it is what tells PowerShell the statement is complete.
    if (!runInHelper("Add-Type -TypeDefinition @'\n" + AUDIO_TYPES + "\n'@\n\n")) return false;
    audioLoadedFor = running;
    return true;
}

const percent = (value) => Math.max(0, Math.min(100, Math.round(Number(value) || 0)));

/** "40|0" from the helper, as { level, muted }. Null when there's no output device, or no helper. */
function parseVolume(answer) {
    const match = /^(\d{1,3})\|([01])$/.exec(String(answer ?? "").trim());
    return match ? { level: Number(match[1]), muted: match[2] === "1" } : null;
}

const askVolume = async (expression) => (ensureAudio() ? parseVolume(await askHelper("VOL", expression, 2500)) : null);

export const getVolume = () => askVolume("[VoltAudio]::State()");
export const setVolume = (level) => askVolume(`[VoltAudio]::SetLevel(${percent(level)})`);
/** Flips mute, and answers with where that leaves things. */
export const toggleMute = () => askVolume("[VoltAudio]::SetMuted(2)");

const BRIGHTNESS = "Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1";
const BRIGHTNESS_METHODS = "Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1";

const parseLevel = (answer) => (/^\d{1,3}$/.test(String(answer ?? "").trim()) ? Number(answer) : null);

/**
 * The built-in screen's brightness as a percentage. Null where Windows can't
 * set it: a desktop's monitor is dimmed by its own buttons, not by Windows.
 */
export async function getBrightness() {
    return parseLevel(await askHelper("BRG", `(${BRIGHTNESS}).CurrentBrightness`, 4000));
}

/** The level it was set to, or null if this screen can't be set. */
export async function setBrightness(level) {
    const wanted = percent(level);
    const script = `$(try { Invoke-CimMethod -InputObject (${BRIGHTNESS_METHODS}) -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]${wanted} } -ErrorAction Stop | Out-Null; ${wanted} } catch { "" })`;
    return parseLevel(await askHelper("BRS", script, 4000));
}

// The keys a media keyboard has. Whatever is playing answers them, the same
// as it would the real thing.
const MEDIA_KEYS = { playpause: 0xB3, next: 0xB0, previous: 0xB1, stop: 0xB2 };

export function pressMediaKey(name) {
    const key = MEDIA_KEYS[name];
    return key ? runInHelper(`[VoltWin32]::Tap(${key})`) : false;
}
