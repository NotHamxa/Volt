// The PP-OCR reader's own process.
//
// ONNX Runtime and the models take several hundred megabytes while loaded,
// and not all of it comes back when they are let go: run inside the app, each
// round of snips left the main process a little larger. Here, letting go is
// the process ending, which gives back everything. It also keeps the app's
// own process free while a read is being worked out.
//
// Started and stopped by universal/ppocrEngine.js, which is the only thing
// that talks to it. Each message is { id, op, ... } and is answered with
// { id, ok, ... }. This file sits at the top of electron/ so it is found in
// the same place whether or not the app is bundled.
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { characterTable, readText } from "./universal/ppocr.js";

// A laptop's graphics adapters are listed in an order that says nothing about
// which is fastest, and the first is usually the weak one built into the
// processor. So each is timed once, on a blank image of a typical size.
const TRIAL_SHAPE = [1, 3, 736, 1280];
const MAX_ADAPTERS = 4;

let ort = null;
let loaded = null;     // { ort, detector, recogniser, characters }

const providersFor = (device) => (device === "cpu" ? ["cpu"] : [{ name: "dml", deviceId: Number(device.slice(4)) }, "cpu"]);

const open = (file, device) => ort.InferenceSession.create(file, {
    executionProviders: providersFor(device),
    graphOptimizationLevel: "all",
    // Errors only. It otherwise notes, on every load, that a few bookkeeping
    // steps run on the processor, which is how it is meant to work.
    logSeverityLevel: 3,
});

/**
 * The fastest place to run: one of the graphics adapters ("dml:0", "dml:1"…)
 * or "cpu". Timed with the detector, the heavier of the two models.
 */
async function fastestDevice(detectorFile) {
    const blank = new ort.Tensor("float32", new Float32Array(TRIAL_SHAPE.reduce((a, b) => a * b, 1)), TRIAL_SHAPE);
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

/**
 * Loads both models. `device` is the one remembered from last time, or null
 * to measure. Answers with the device in use and whether it is worth
 * remembering: a fallback to the processor after the remembered one failed
 * is not, so the next launch measures again.
 */
async function load({ runtimeDir, detector: detectorFile, recogniser: recogniserFile, characters, device }) {
    // Loaded from where it was downloaded to, not from the app's own modules.
    ort ??= createRequire(path.join(runtimeDir, "index.js"))("onnxruntime-node");

    let remember = true;
    if (!device) device = await fastestDevice(detectorFile);
    let detector;
    let recogniser;
    try {
        detector = await open(detectorFile, device);
        recogniser = await open(recogniserFile, device);
    } catch (err) {
        try { await detector?.release(); } catch { /* nothing to release */ }
        if (device === "cpu") throw err;
        remember = false;
        device = "cpu";
        detector = await open(detectorFile, device);
        recogniser = await open(recogniserFile, device);
    }
    loaded = { ort, detector, recogniser, characters: characterTable(fs.readFileSync(characters, "utf8")) };
    return { device, remember };
}

const operations = {
    load,
    // Raw pixels in ({ data: BGRA, width, height }), pieces of text out.
    read: async ({ pixels }) => {
        if (!loaded) throw new Error("The text reader isn't loaded.");
        return { pieces: await readText(loaded, pixels) };
    },
};

process.parentPort.on("message", async ({ data }) => {
    const { id, op } = data ?? {};
    try {
        const run = operations[op];
        if (!run) throw new Error(`Unknown request: ${op}`);
        process.parentPort.postMessage({ id, ok: true, ...(await run(data)) });
    } catch (err) {
        process.parentPort.postMessage({ id, ok: false, error: String(err?.message ?? err) });
    }
});
