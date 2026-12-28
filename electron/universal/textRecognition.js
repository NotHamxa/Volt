import { app, nativeImage } from "electron";
import { randomUUID } from "node:crypto";
import fsp from "fs/promises";
import path from "path";
import { recognizeText as windowsRead } from "../platform.js";
import { layOutLines, plainPunctuation } from "./textLines.js";
import { tesseractRead, tesseractWarm } from "./tesseractEngine.js";
import { ppocrRead, ppocrReady, ppocrWarm } from "./ppocrEngine.js";
import { aiRead } from "./aiTextReader.js";

/**
 * Reading the text out of a snip of the screen, with whichever reader is
 * chosen in Settings.
 *
 *   tesseract      ships with Volt. The default: small, runs anywhere.
 *   ppocr-small    downloaded on request. Better on code and symbols.
 *   ppocr-medium   downloaded on request. The best local reader; wants a
 *                  graphics card to be quick.
 *   ai             the configured AI. The most accurate, a few seconds a
 *                  snip, and the only one that leaves the computer.
 *
 * Measured on 156 lines of code, terminal output, prose and tables:
 * Tesseract read 119 exactly, the PP-OCR pair 128 and 141, AI 154. Windows'
 * own recogniser, which this replaced, read 58.
 */
export const ENGINES = ["tesseract", "ppocr-small", "ppocr-medium", "ai"];

// Text on a screen is small for readers trained on scanned pages. Each was
// tried from 1x to 4x on the same snips; these were the best for each.
const SCALE = { tesseract: 2, "ppocr-small": 2, "ppocr-medium": 1.5 };
const MAX_SIDE = 6000;

export function chosenEngine(store) {
    const saved = store.get("ocrEngine");
    return ENGINES.includes(saved) ? saved : "tesseract";
}

function enlarged(png, factor) {
    const image = nativeImage.createFromBuffer(png);
    const { width, height } = image.getSize();
    const scale = Math.min(factor, MAX_SIDE / Math.max(width, height, 1));
    return scale > 1.01
        ? image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: "best" })
        : image;
}

async function withTesseract(png) {
    const pieces = await tesseractRead(enlarged(png, SCALE.tesseract).toPNG());
    return layOutLines(pieces).map(plainPunctuation);
}

async function withPpocr(engine, png, store) {
    const image = enlarged(png, SCALE[engine]);
    const { width, height } = image.getSize();
    const pieces = await ppocrRead(engine === "ppocr-medium" ? "medium" : "small", { data: image.toBitmap(), width, height }, store);
    return layOutLines(pieces);
}

/** The last resort: Windows' own recogniser, which needs nothing of ours to be working. */
async function withWindows(png) {
    const file = path.join(app.getPath("temp"), `volt-ocr-${randomUUID()}.png`);
    try {
        await fsp.writeFile(file, enlarged(png, 3).toPNG());
        const { lines, error } = await windowsRead(file);
        if (error) throw new Error(error);
        return lines;
    } finally {
        fsp.unlink(file).catch(() => {});
    }
}

/**
 * Gets the chosen reader loaded before there is anything to read. Called as a
 * snip begins, so the engine starts up while the user is still dragging and
 * the read that follows doesn't wait on it.
 */
export function warmReader(store) {
    const engine = chosenEngine(store);
    if (engine === "ai") return;
    const size = engine === "ppocr-medium" ? "medium" : "small";
    if (engine !== "tesseract" && ppocrReady(size)) ppocrWarm(size, store);
    else tesseractWarm();
}

/**
 * The lines of text in a PNG. `engine` overrides the setting, for a one-off
 * re-read. Resolves { lines, engine } with the reader that actually did it,
 * which is not always the one asked for: a reader that fails falls back to
 * the one beneath it, so a snip is never met with an error while anything
 * can still read it. AI is the exception: asked for by name, its failure is
 * reported, since quietly substituting a weaker reader would mislead.
 */
export async function readSnip(png, store, engine = chosenEngine(store)) {
    if (engine === "ai") return { lines: await aiRead(png), engine };

    const order = [];
    if ((engine === "ppocr-small" || engine === "ppocr-medium") && ppocrReady(engine === "ppocr-medium" ? "medium" : "small")) {
        order.push([engine, () => withPpocr(engine, png, store)]);
    }
    order.push(["tesseract", () => withTesseract(png)], ["windows", () => withWindows(png)]);

    let failure = null;
    for (const [name, read] of order) {
        try {
            return { lines: await read(), engine: name };
        } catch (err) {
            failure = err;
            console.warn(`Text reader "${name}" failed:`, err?.message ?? err);
        }
    }
    throw failure ?? new Error("The text couldn't be read.");
}
