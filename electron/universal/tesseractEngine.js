import path from "path";
import { electronDir } from "../paths.js";

// Shipped with the app, so reading text never waits on a download. Outside
// the archive: the engine reads it from a worker thread, by plain path.
const LANGUAGE_DIR = path.join(electronDir, "Assets/tessdata").replace("app.asar", "app.asar.unpacked");
// The worker holds the engine and its language data in memory, about 90 MB.
// It's kept for a second go at a snip that missed, then let go: the next snip
// starts it again while the area is still being dragged over.
const IDLE_MS = 30 * 1000;

let starting = null;
let idleTimer = null;

async function worker() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(stop, IDLE_MS);
    // Imported here, not at the top: only a snip needs the engine.
    starting ??= import("tesseract.js").then(({ createWorker }) => createWorker("eng", 1, {
        langPath: LANGUAGE_DIR,
        // Read where it lies: no copy made beside the app, nothing fetched.
        cacheMethod: "none",
        gzip: false,
    })).catch(err => {
        starting = null;
        throw err;
    });
    return starting;
}

/** Starts the engine ahead of the first read, which otherwise waits most of a second on it. */
export const tesseractWarm = () => worker().then(() => {}, () => {});

async function stop() {
    const running = starting;
    starting = null;
    try { await (await running)?.terminate(); } catch { /* already gone */ }
}

/**
 * Tesseract's reading of a PNG: pieces of text with where they sit, one per
 * line it found. { x, y, width, height, text } in the image's own pixels.
 */
export async function tesseractRead(png) {
    const engine = await worker();
    const { data } = await engine.recognize(png, {}, { blocks: true });
    const pieces = [];
    for (const block of data.blocks ?? []) {
        for (const paragraph of block.paragraphs ?? []) {
            for (const line of paragraph.lines ?? []) {
                const text = String(line.text ?? "").replace(/\n/g, "").trimEnd();
                if (!text.trim()) continue;
                const { x0, y0, x1, y1 } = line.bbox;
                pieces.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0, text });
            }
        }
    }
    return pieces;
}
