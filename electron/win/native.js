import koffi from "koffi";

// The handful of Win32 calls Volt needs, made in-process. They used to go
// through a PowerShell helper kept running for the purpose: 70 MB that sat
// there all day, and a trip down a pipe for every answer.
//
// Window and process handles are passed around as plain numbers.

const user32 = koffi.load("user32.dll");
const kernel32 = koffi.load("kernel32.dll");
const ole32 = koffi.load("ole32.dll");

export const GetForegroundWindow = user32.func("uintptr_t __stdcall GetForegroundWindow()");
export const SetForegroundWindow = user32.func("bool __stdcall SetForegroundWindow(uintptr_t window)");
export const AllowSetForegroundWindow = user32.func("bool __stdcall AllowSetForegroundWindow(uint32 processId)");
export const GetClipboardSequenceNumber = user32.func("uint32 __stdcall GetClipboardSequenceNumber()");
export const GetAsyncKeyState = user32.func("int16 __stdcall GetAsyncKeyState(int key)");
export const MapVirtualKey = user32.func("uint32 __stdcall MapVirtualKeyW(uint32 code, uint32 mapType)");
const keybd_event = user32.func("void __stdcall keybd_event(uint8 key, uint8 scan, uint32 flags, uintptr_t extra)");
const GetWindowThreadProcessId = user32.func("uint32 __stdcall GetWindowThreadProcessId(uintptr_t window, _Out_ uint32 *processId)");

const OpenProcess = kernel32.func("uintptr_t __stdcall OpenProcess(uint32 access, bool inherit, uint32 processId)");
const CloseHandle = kernel32.func("bool __stdcall CloseHandle(uintptr_t handle)");
const QueryFullProcessImageName = kernel32.func("bool __stdcall QueryFullProcessImageNameW(uintptr_t process, uint32 flags, _Out_ uint16 *path, _Inout_ uint32 *size)");

const KEY_UP = 2;
export const keyDown = (key, scan = 0) => keybd_event(key, scan, 0, 0);
export const keyUp = (key, scan = 0) => keybd_event(key, scan, KEY_UP, 0);

/** The process that owns a window, or 0. */
export function windowProcessId(window) {
    if (!window) return 0;
    const out = [0];
    GetWindowThreadProcessId(window, out);
    return out[0] >>> 0;
}

/** A running process's program name without its extension ("chrome"), or "". */
export function processName(processId) {
    if (!processId) return "";
    const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
    if (!handle) return "";
    try {
        const MAX = 1024;
        const buffer = new Uint16Array(MAX);
        const size = [MAX];
        if (!QueryFullProcessImageName(handle, 0, buffer, size)) return "";
        const fullPath = String.fromCharCode(...buffer.subarray(0, size[0]));
        return fullPath.slice(fullPath.lastIndexOf("\\") + 1).replace(/\.exe$/i, "");
    } finally {
        CloseHandle(handle);
    }
}

// ─── focus ───────────────────────────────────────────────────────────────────

const GetCurrentThreadId = kernel32.func("uint32 __stdcall GetCurrentThreadId()");
const AttachThreadInput = user32.func("bool __stdcall AttachThreadInput(uint32 from, uint32 to, bool attach)");
const BringWindowToTop = user32.func("bool __stdcall BringWindowToTop(uintptr_t window)");
const GetWindowThread = user32.func("uint32 __stdcall GetWindowThreadProcessId(uintptr_t window, void *processId)");

/**
 * Puts one of Volt's own windows in front and gives it the keyboard, when
 * Windows would refuse the plain request: it only honours one from the app
 * that had the last key press, and by the time a window is ready that may be
 * someone else. Joining the foreground window's input queue for the moment
 * of the call is the accepted way round it. True if the window ended up in front.
 */
export function forceForeground(window) {
    if (!window) return false;
    if (Number(GetForegroundWindow()) === window) return true;
    const mine = GetCurrentThreadId();
    const theirs = GetWindowThread(Number(GetForegroundWindow()), null);
    const joined = !!theirs && theirs !== mine && AttachThreadInput(mine, theirs, true);
    try {
        BringWindowToTop(window);
        SetForegroundWindow(window);
    } finally {
        if (joined) AttachThreadInput(mine, theirs, false);
    }
    return Number(GetForegroundWindow()) === window;
}

// ─── screen capture ──────────────────────────────────────────────────────────

const gdi32 = koffi.load("gdi32.dll");

koffi.struct("BITMAPINFOHEADER", {
    biSize: "uint32", biWidth: "int32", biHeight: "int32", biPlanes: "uint16", biBitCount: "uint16",
    biCompression: "uint32", biSizeImage: "uint32", biXPelsPerMeter: "int32", biYPelsPerMeter: "int32",
    biClrUsed: "uint32", biClrImportant: "uint32",
});

const GetDC = user32.func("uintptr_t __stdcall GetDC(uintptr_t window)");
const ReleaseDC = user32.func("int __stdcall ReleaseDC(uintptr_t window, uintptr_t dc)");
const CreateCompatibleDC = gdi32.func("uintptr_t __stdcall CreateCompatibleDC(uintptr_t dc)");
const CreateCompatibleBitmap = gdi32.func("uintptr_t __stdcall CreateCompatibleBitmap(uintptr_t dc, int width, int height)");
const SelectObject = gdi32.func("uintptr_t __stdcall SelectObject(uintptr_t dc, uintptr_t object)");
const DeleteObject = gdi32.func("bool __stdcall DeleteObject(uintptr_t object)");
const DeleteDC = gdi32.func("bool __stdcall DeleteDC(uintptr_t dc)");
const BitBlt = gdi32.func("bool __stdcall BitBlt(uintptr_t to, int x, int y, int width, int height, uintptr_t from, int fromX, int fromY, uint32 operation)");
const GetDIBits = gdi32.func("int __stdcall GetDIBits(uintptr_t dc, uintptr_t bitmap, uint32 firstLine, uint32 lines, void *bits, _Inout_ BITMAPINFOHEADER *info, uint32 usage)");

const SRCCOPY = 0x00CC0020;
// Includes windows drawn as layers (tooltips, menus, anything translucent).
const CAPTUREBLT = 0x40000000;

/**
 * What is on screen in a rectangle, as raw pixels: four bytes each, blue
 * first, rows top to bottom, which is the layout Electron's nativeImage takes.
 * The rectangle is in real screen pixels, across all displays. Null if
 * Windows wouldn't hand the picture over.
 *
 * Copied straight from the desktop, which takes a few milliseconds. Electron's
 * own screen capture took most of a second to do the same.
 */
export function captureScreenRect({ x, y, width, height }) {
    if (!(width > 0 && height > 0)) return null;
    const screenDc = GetDC(0);
    if (!screenDc) return null;
    let memoryDc = 0;
    let bitmap = 0;
    try {
        memoryDc = CreateCompatibleDC(screenDc);
        bitmap = CreateCompatibleBitmap(screenDc, width, height);
        if (!memoryDc || !bitmap) return null;
        const previous = SelectObject(memoryDc, bitmap);
        const copied = BitBlt(memoryDc, 0, 0, width, height, screenDc, x, y, SRCCOPY | CAPTUREBLT);
        // A bitmap can't be read while a device context still holds it.
        SelectObject(memoryDc, previous);
        if (!copied) return null;

        const pixels = Buffer.allocUnsafe(width * height * 4);
        const info = {
            biSize: 40, biWidth: width, biHeight: -height, biPlanes: 1, biBitCount: 32,
            biCompression: 0, biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0,
        };
        if (GetDIBits(screenDc, bitmap, 0, height, pixels, info, 0) !== height) return null;

        // The desktop has no transparency, but the fourth byte comes back as
        // whatever was lying there, often zero, which would read as invisible.
        const words = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
        for (let i = 0; i < words.length; i++) words[i] |= 0xFF000000;
        return pixels;
    } finally {
        if (bitmap) DeleteObject(bitmap);
        if (memoryDc) DeleteDC(memoryDc);
        ReleaseDC(0, screenDc);
    }
}

// ─── sound ───────────────────────────────────────────────────────────────────
// Windows has no command for "set the volume to 40%": the level lives behind
// the Core Audio COM interfaces. This is the smallest slice of them that can
// read and set the default output's level and mute. Each interface is a
// pointer to a table of functions, called by its place in that table.

koffi.struct("GUID", { Data1: "uint32", Data2: "uint16", Data3: "uint16", Data4: koffi.array("uint8", 8) });

function guid(text) {
    const hex = text.replace(/-/g, "");
    return {
        Data1: parseInt(hex.slice(0, 8), 16),
        Data2: parseInt(hex.slice(8, 12), 16),
        Data3: parseInt(hex.slice(12, 16), 16),
        Data4: Array.from({ length: 8 }, (_, i) => parseInt(hex.slice(16 + i * 2, 18 + i * 2), 16)),
    };
}

const CLSID_MMDeviceEnumerator = guid("BCDE0395-E52F-467C-8E3D-C4579291692E");
const IID_IMMDeviceEnumerator = guid("A95664D2-9614-4F35-A746-DE8DB63617E6");
const IID_IAudioEndpointVolume = guid("5CDF2C82-841E-4546-9722-0CF74078229A");
const CLSCTX_ALL = 23;

const CoInitializeEx = ole32.func("int32 __stdcall CoInitializeEx(void *reserved, uint32 model)");
const CoCreateInstance = ole32.func("int32 __stdcall CoCreateInstance(const GUID *classId, void *outer, uint32 context, const GUID *interfaceId, _Out_ void **instance)");

// Where each method sits in its interface's table, after IUnknown's three.
const RELEASE = 2;
const ENUMERATOR_GET_DEFAULT_ENDPOINT = 4;
const DEVICE_ACTIVATE = 3;
const VOLUME_SET_SCALAR = 7;
const VOLUME_GET_SCALAR = 9;
const VOLUME_SET_MUTE = 14;
const VOLUME_GET_MUTE = 15;

const Release = koffi.proto("uint32 __stdcall VoltRelease(void *self)");
const GetDefaultAudioEndpoint = koffi.proto("int32 __stdcall VoltGetDefaultAudioEndpoint(void *self, int flow, int role, _Out_ void **device)");
const Activate = koffi.proto("int32 __stdcall VoltActivate(void *self, const GUID *interfaceId, uint32 context, void *params, _Out_ void **instance)");
const SetScalar = koffi.proto("int32 __stdcall VoltSetScalar(void *self, float level, void *context)");
const GetScalar = koffi.proto("int32 __stdcall VoltGetScalar(void *self, _Out_ float *level)");
const SetMute = koffi.proto("int32 __stdcall VoltSetMute(void *self, int muted, void *context)");
const GetMute = koffi.proto("int32 __stdcall VoltGetMute(void *self, _Out_ int *muted)");

const POINTER_SIZE = BigInt(koffi.sizeof("void *"));

function method(self, index, proto, ...args) {
    const table = koffi.decode(self, "void *");
    const entry = koffi.decode(table + BigInt(index) * POINTER_SIZE, "void *");
    return koffi.call(entry, proto, self, ...args);
}

/** Throws on a failed HRESULT. S_FALSE and the other successes are positive. */
function check(result, what) {
    if (result < 0) throw new Error(`${what} failed (0x${(result >>> 0).toString(16)})`);
}

let comReady = false;

/**
 * Runs `use` with the default output's volume interface, and lets go of every
 * interface on the way out. Throws when there is no output device.
 */
function withEndpointVolume(use) {
    if (!comReady) {
        // Already done on Electron's main thread, where this only counts up.
        CoInitializeEx(null, 2);
        comReady = true;
    }
    const held = [];
    const out = [null];
    try {
        check(CoCreateInstance(CLSID_MMDeviceEnumerator, null, CLSCTX_ALL, IID_IMMDeviceEnumerator, out), "Creating the device list");
        const enumerator = out[0];
        held.push(enumerator);
        // The speakers (render), as used for music and video (multimedia).
        check(method(enumerator, ENUMERATOR_GET_DEFAULT_ENDPOINT, GetDefaultAudioEndpoint, 0, 1, out), "Finding the output device");
        const device = out[0];
        held.push(device);
        check(method(device, DEVICE_ACTIVATE, Activate, IID_IAudioEndpointVolume, CLSCTX_ALL, null, out), "Opening the volume control");
        const volume = out[0];
        held.push(volume);
        return use(volume);
    } finally {
        for (const pointer of held.reverse()) method(pointer, RELEASE, Release);
    }
}

function readVolume(volume) {
    const level = [0];
    const muted = [0];
    check(method(volume, VOLUME_GET_SCALAR, GetScalar, level), "Reading the volume");
    check(method(volume, VOLUME_GET_MUTE, GetMute, muted), "Reading mute");
    return { level: Math.round(level[0] * 100), muted: !!muted[0] };
}

/** { level: 0-100, muted }, or null when there is no output device. */
export function audioState() {
    try {
        return withEndpointVolume(readVolume);
    } catch {
        return null;
    }
}

/** Sets the level (0-100) and answers with where that leaves things. */
export function setAudioLevel(percent) {
    try {
        return withEndpointVolume(volume => {
            check(method(volume, VOLUME_SET_SCALAR, SetScalar, Math.max(0, Math.min(100, percent)) / 100, null), "Setting the volume");
            return readVolume(volume);
        });
    } catch {
        return audioState();
    }
}

/** `muted`: true, false, or "toggle". Answers with where that leaves things. */
export function setAudioMuted(muted) {
    try {
        return withEndpointVolume(volume => {
            const now = readVolume(volume).muted;
            check(method(volume, VOLUME_SET_MUTE, SetMute, (muted === "toggle" ? !now : !!muted) ? 1 : 0, null), "Setting mute");
            return readVolume(volume);
        });
    } catch {
        return audioState();
    }
}
