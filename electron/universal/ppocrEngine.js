import { utilityProcess } from "electron";
import path from "path";
import { electronDir } from "../paths.js";
import { assetPath, packState, runtimeDir } from "./ocrDownloads.js";

// The reader runs in a process of its own (electron/ocrWorker.js), started
// for a snip and ended a little after the last one. Loaded, it holds several
// hundred megabytes; it used to be kept inside the app for five minutes after
// every snip, and what it handed back afterwards was never quite all of it.
//
// Long enough for a second go at a snip that missed. A later one doesn't wait
// on the load either: it starts as the overlay comes up, while the area is
// still being dragged over.
const IDLE_MS = 30 * 1000;

// The one worker, if any: { child, size, waiting: Map(id → { resolve, reject }), loading, exited }.
let worker = null;
let idleTimer = null;
let nextId = 0;

/** An error for whoever was waiting on a worker that Volt itself ended. */
function stopped() {
    const err = new Error("The text reader was stopped.");
    err.stopped = true;
    return err;
}

/** Ends the worker, and with it everything it had loaded. Resolves once the process is gone. */
function stop(target = worker) {
    if (!target) return Promise.resolve();
    if (target === worker) {
        worker = null;
        clearTimeout(idleTimer);
    }
    for (const { reject } of target.waiting.values()) reject(stopped());
    target.waiting.clear();
    return new Promise(resolve => {
        if (target.exited) return resolve();
        target.child.once("exit", resolve);
        // Not waited on for ever: nothing here is worth holding a caller up for.
        setTimeout(resolve, 3000);
        try { target.child.kill(); } catch { resolve(); }
    });
}

/** Puts the end off: called whenever the worker is used, and again when it answers. */
function keepFor(target) {
    if (target !== worker) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        // Still working something out: look again when the time is next up.
        if (worker === target && target.waiting.size) keepFor(target);
        else stop(target);
    }, IDLE_MS);
}

function ask(target, message) {
    return new Promise((resolve, reject) => {
        const id = ++nextId;
        target.waiting.set(id, { resolve, reject });
        keepFor(target);
        try {
            target.child.postMessage({ id, ...message });
        } catch (err) {
            target.waiting.delete(id);
            reject(err);
        }
    });
}

function start(size, store) {
    const child = utilityProcess.fork(path.join(electronDir, "ocrWorker.js"), [], { serviceName: "Volt text reader" });
    const target = { child, size, waiting: new Map(), loading: null, exited: false };
    child.on("message", ({ id, ok, error, ...answer }) => {
        const asked = target.waiting.get(id);
        if (!asked) return;
        target.waiting.delete(id);
        keepFor(target);
        if (ok) asked.resolve(answer);
        else asked.reject(new Error(error || "The text reader failed."));
    });
    // Gone by itself (a graphics driver can take the process with it): whoever
    // is waiting hears about it, and the next snip starts a fresh one.
    child.on("exit", () => {
        target.exited = true;
        if (worker === target) {
            worker = null;
            clearTimeout(idleTimer);
        }
        for (const { reject } of target.waiting.values()) reject(new Error("The text reader stopped unexpectedly."));
        target.waiting.clear();
    });

    // Remembered between launches. Measured again if the fast choice stops
    // working: a graphics card removed, a driver changed.
    const saved = store.get("ocrDevice");
    const device = typeof saved === "string" && /^(cpu|dml:\d)$/.test(saved) ? saved : null;
    target.loading = ask(target, {
        op: "load",
        runtimeDir: runtimeDir(),
        detector: assetPath(`det-${size}`),
        recogniser: assetPath(`rec-${size}`),
        characters: assetPath("characters"),
        device,
    }).then(({ device: used, remember }) => {
        if (remember) {
            if (used !== saved) store.set("ocrDevice", used);
        } else {
            store.delete("ocrDevice");
        }
        return target;
    }).catch(err => {
        stop(target);
        throw err;
    });
    return target;
}

/**
 * The worker with this size of model loaded. A read that arrives while the
 * models are being warmed waits for that load, not for a second one.
 */
function engine(size, store) {
    if (worker && worker.size !== size) stop();
    worker ??= start(size, store);
    keepFor(worker);
    return worker.loading;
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
        const { pieces } = await ask(ready, { op: "read", pixels });
        return pieces;
    } catch (err) {
        // A graphics driver that fails mid-run: forget the device and the
        // worker, so the next snip measures afresh rather than failing again.
        if (!err?.stopped) store.delete("ocrDevice");
        stop(ready);
        throw err;
    }
}

/** Loads the models ahead of the first read, which otherwise waits on them. */
export const ppocrWarm = (size, store) => engine(size, store).then(() => {}, () => {});

/** Lets go of the loaded models now, for when their files are about to be deleted. */
export const ppocrUnload = () => stop();
