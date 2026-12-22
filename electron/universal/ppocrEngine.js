import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { characterTable, readText } from "./ppocr.js";
import { assetPath, packState, runtimeDir } from "./ocrDownloads.js";

// Held for a run of snips, then released: the larger model keeps a few
// hundred megabytes of graphics memory while loaded.
const IDLE_MS = 5 * 60 * 1000;
// A laptop's graphics adapters are listed in an order that says nothing about
// which is fastest, and the first is usually the weak one built into the
// processor. So each is timed once, on a blank image of a typical size.
const TRIAL_SHAPE = [1, 3, 736, 1280];
const MAX_ADAPTERS = 4;

let ort = null;
let loaded = null;     // { size, device, detector, recogniser, characters }
let idleTimer = null;

function runtime() {
    // Loaded from where it was downloaded to, not from the app's own modules.
    ort ??= createRequire(path.join(runtimeDir(), "index.js"))("onnxruntime-node");
    return ort;
}

const providersFor = (device) => (device === "cpu" ? ["cpu"] : [{ name: "dml", deviceId: Number(device.slice(4)) }, "cpu"]);

const open = (file, device) => runtime().InferenceSession.create(file, {
    executionProviders: providersFor(device),
    graphOptimizationLevel: "all",
    // Errors only. It otherwise notes, on every load, that a few bookkeeping
    // steps run on the processor, which is how it is meant to work.
    logSeverityLevel: 3,
});

async function release() {
    clearTimeout(idleTimer);
    const old = loaded;
    loaded = null;
    try { await old?.detector.release(); } catch { /* already released */ }
    try { await old?.recogniser.release(); } catch { /* already released */ }
}

/**
 * The fastest place to run: one of the graphics adapters ("dml:0", "dml:1"…)
 * or "cpu". Timed with the detector, the heavier of the two models.
 */
async function fastestDevice(detectorFile) {
    const api = runtime();
    const blank = new api.Tensor("float32", new Float32Array(TRIAL_SHAPE.reduce((a, b) => a * b, 1)), TRIAL_SHAPE);
    let best = { device: "cpu", ms: Infinity };
    for (const device of [...Array.from({ length: MAX_ADAPTERS }, (_, i) => `dml:${i}`), "cpu"]) {
        let session = null;
        try {
            session = await open(detectorFile, device);
            const feeds = { [session.inputNames[0]]: blank };
            await session.run(feeds);                 // the first run pays for setup
            const start = performance.now();
            await session.run(feeds);
            const ms = performance.now() - start;
            if (ms < best.ms) best = { device, ms };
        } catch {
            // No such adapter (the numbers run past the real ones), or one
            // that can't run this model. Either way it isn't a candidate.
        } finally {
            try { await session?.release(); } catch { /* nothing to release */ }
        }
    }
    return best.device;
}

async function engine(size, store) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(release, IDLE_MS);
    if (loaded?.size === size) return loaded;
    await release();
    idleTimer = setTimeout(release, IDLE_MS);

    const detectorFile = assetPath(`det-${size}`);
    const recogniserFile = assetPath(`rec-${size}`);
    // Remembered between launches. Measured again if the fast choice stops
    // working: a graphics card removed, a driver changed.
    let device = store.get("ocrDevice");
    if (typeof device !== "string" || !/^(cpu|dml:\d)$/.test(device)) {
        device = await fastestDevice(detectorFile);
        store.set("ocrDevice", device);
    }
    let detector;
    let recogniser;
    try {
        detector = await open(detectorFile, device);
        recogniser = await open(recogniserFile, device);
    } catch (err) {
        try { await detector?.release(); } catch { /* nothing to release */ }
        if (device === "cpu") throw err;
        store.delete("ocrDevice");
        device = "cpu";
        detector = await open(detectorFile, device);
        recogniser = await open(recogniserFile, device);
    }
    loaded = {
        size,
        device,
        ort: runtime(),
        detector,
        recogniser,
        characters: characterTable(fs.readFileSync(assetPath("characters"), "utf8")),
    };
    return loaded;
}

/** Whether this reader's files are all here. */
export const ppocrReady = (size) => packState(`ppocr-${size}`).installed;

/**
 * PP-OCR's reading of raw pixels ({ data: BGRA, width, height }): pieces of
 * text with where they sit. `size` is "small" or "medium".
 */
export async function ppocrRead(size, pixels, store) {
    const ready = await engine(size, store);
    try {
        return await readText(ready, pixels);
    } catch (err) {
        // A graphics driver that fails mid-run: forget the device and the
        // sessions, so the next snip measures afresh rather than failing again.
        store.delete("ocrDevice");
        await release();
        throw err;
    }
}

/** Lets go of the loaded models now, for when their files are about to be deleted. */
export const ppocrUnload = () => release();
