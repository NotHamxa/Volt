/**
 * PP-OCR, the two-model text reader (find the text, then read each piece),
 * run through ONNX Runtime. A port of the pipeline in the RapidOCR project,
 * which is where the ONNX files come from: the numbers below are its
 * defaults, and matching them is what makes these models read as well here
 * as they did when they were measured.
 *
 * Nothing here knows about Electron or where the runtime came from: it is
 * handed the `onnxruntime-node` module, two sessions and the character list,
 * and works on raw pixels.
 *
 * Pixels are { data: Uint8Array of BGRA, width, height }, which is what
 * Electron's nativeImage.toBitmap() produces on Windows.
 */

// ─── detection ───────────────────────────────────────────────────────────────
const MAX_SIDE = 2000;          // larger images are scaled down first
const DET_MIN_SIDE = 736;       // the shorter side the detector is fed
const DET_THRESHOLD = 0.3;      // a pixel is "text" above this
const BOX_THRESHOLD = 0.5;      // a region counts if it averages above this
const UNCLIP_RATIO = 1.6;       // how far a found region is grown back out
const MIN_REGION_SIDE = 3;
// A strip of text much wider than it is tall confuses the detector, so it is
// given black bands above and below, as upstream does.
const STRIP_RATIO = 8;
const STRIP_MIN_HEIGHT = 30;

// ─── recognition ─────────────────────────────────────────────────────────────
const REC_HEIGHT = 48;
const REC_BASE_WIDTH = 320;
const REC_BATCH = 6;
const TEXT_SCORE = 0.5;         // lines read with less confidence are dropped

/** Bilinear resize with pixel-centre alignment, the same sampling as cv2.resize. */
export function resize(image, width, height) {
    if (image.width === width && image.height === height) return image;
    const out = new Uint8Array(width * height * 4);
    const scaleX = image.width / width;
    const scaleY = image.height / height;
    const src = image.data;
    for (let y = 0; y < height; y++) {
        const fy = Math.max(0, (y + 0.5) * scaleY - 0.5);
        const y0 = Math.min(image.height - 1, Math.floor(fy));
        const y1 = Math.min(image.height - 1, y0 + 1);
        const wy = fy - y0;
        for (let x = 0; x < width; x++) {
            const fx = Math.max(0, (x + 0.5) * scaleX - 0.5);
            const x0 = Math.min(image.width - 1, Math.floor(fx));
            const x1 = Math.min(image.width - 1, x0 + 1);
            const wx = fx - x0;
            const a = (y0 * image.width + x0) * 4;
            const b = (y0 * image.width + x1) * 4;
            const c = (y1 * image.width + x0) * 4;
            const d = (y1 * image.width + x1) * 4;
            const o = (y * width + x) * 4;
            for (let k = 0; k < 3; k++) {
                const top = src[a + k] + (src[b + k] - src[a + k]) * wx;
                const bottom = src[c + k] + (src[d + k] - src[c + k]) * wx;
                out[o + k] = Math.round(top + (bottom - top) * wy);
            }
            out[o + 3] = 255;
        }
    }
    return { data: out, width, height };
}

function crop(image, x, y, width, height) {
    const out = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row++) {
        const from = ((y + row) * image.width + x) * 4;
        out.set(image.data.subarray(from, from + width * 4), row * width * 4);
    }
    return { data: out, width, height };
}

/** Black bands above and below a thin strip. Returns the image and how far everything moved down. */
function padStrip(image) {
    const { width, height } = image;
    if (height > STRIP_MIN_HEIGHT && width / height <= STRIP_RATIO) return { image, top: 0 };
    const target = Math.max(Math.trunc(width / STRIP_RATIO), STRIP_MIN_HEIGHT) * 2;
    const band = Math.trunc(Math.abs(target - height) / 2);
    const out = new Uint8Array(width * (height + band * 2) * 4);
    for (let i = 3; i < out.length; i += 4) out[i] = 255;
    out.set(image.data, band * width * 4);
    return { image: { data: out, width, height: height + band * 2 }, top: band };
}

/** Pixels as the planes a model takes: blue, green, red, each scaled to -1..1. */
function planes(image, width = image.width) {
    const { data, height } = image;
    const size = width * height;
    // A narrower image in a wider tensor is left-aligned on zeros, as upstream pads a batch.
    const out = new Float32Array(3 * size);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < image.width; x++) {
            const from = (y * image.width + x) * 4;
            const to = y * width + x;
            out[to] = data[from] / 127.5 - 1;
            out[size + to] = data[from + 1] / 127.5 - 1;
            out[2 * size + to] = data[from + 2] / 127.5 - 1;
        }
    }
    return out;
}

/**
 * Where the text is: boxes as { x, y, width, height } in `image`'s own pixels,
 * in reading order.
 */
async function detect(ort, session, image) {
    // The detector wants a shorter side of at least 736 and both sides in 32s.
    const short = Math.min(image.width, image.height);
    const ratio = short < DET_MIN_SIDE ? DET_MIN_SIDE / short : 1;
    const width = Math.max(32, Math.round(Math.trunc(image.width * ratio) / 32) * 32);
    const height = Math.max(32, Math.round(Math.trunc(image.height * ratio) / 32) * 32);
    const input = new ort.Tensor("float32", planes(resize(image, width, height)), [1, 3, height, width]);
    const output = (await session.run({ [session.inputNames[0]]: input }))[session.outputNames[0]];
    const map = output.data;

    // Text pixels, grown by one to the left and up (a 2x2 dilation), so
    // letters that nearly touch count as one region.
    const mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const on = map[y * width + x] > DET_THRESHOLD
                || (x + 1 < width && map[y * width + x + 1] > DET_THRESHOLD)
                || (y + 1 < height && map[(y + 1) * width + x] > DET_THRESHOLD)
                || (x + 1 < width && y + 1 < height && map[(y + 1) * width + x + 1] > DET_THRESHOLD);
            if (on) mask[y * width + x] = 1;
        }
    }

    // Each connected patch of text pixels is one piece of text. On a screen
    // text runs level, so a patch's upright bounding box stands in for the
    // tilted one upstream fits.
    const boxes = [];
    const stack = new Int32Array(width * height);
    for (let start = 0; start < mask.length; start++) {
        if (mask[start] !== 1) continue;
        let top = 0;
        stack[top++] = start;
        mask[start] = 2;
        let minX = width, maxX = 0, minY = height, maxY = 0;
        while (top) {
            const at = stack[--top];
            const x = at % width;
            const y = (at - x) / width;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            for (let dy = -1; dy <= 1; dy++) {
                const ny = y + dy;
                if (ny < 0 || ny >= height) continue;
                for (let dx = -1; dx <= 1; dx++) {
                    const nx = x + dx;
                    if (nx < 0 || nx >= width) continue;
                    const next = ny * width + nx;
                    if (mask[next] === 1) { mask[next] = 2; stack[top++] = next; }
                }
            }
        }
        const boxWidth = maxX - minX;
        const boxHeight = maxY - minY;
        if (Math.min(boxWidth, boxHeight) < MIN_REGION_SIDE) continue;

        let sum = 0;
        for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) sum += map[y * width + x];
        if (sum / ((boxWidth + 1) * (boxHeight + 1)) < BOX_THRESHOLD) continue;

        // The model marks the core of each line; the edges of the letters
        // are back out by this much.
        const grow = (boxWidth * boxHeight * UNCLIP_RATIO) / (2 * (boxWidth + boxHeight));
        if (Math.min(boxWidth, boxHeight) + 2 * grow < MIN_REGION_SIDE + 2) continue;
        const left = Math.min(image.width, Math.max(0, Math.round(((minX - grow) / width) * image.width)));
        const right = Math.min(image.width, Math.max(0, Math.round(((maxX + grow) / width) * image.width)));
        const upper = Math.min(image.height, Math.max(0, Math.round(((minY - grow) / height) * image.height)));
        const lower = Math.min(image.height, Math.max(0, Math.round(((maxY + grow) / height) * image.height)));
        if (right - left <= 3 || lower - upper <= 3) continue;
        boxes.push({ x: left, y: upper, width: right - left, height: lower - upper });
    }

    // Top to bottom; boxes whose tops are within ten pixels are one row, read left to right.
    boxes.sort((a, b) => a.y - b.y);
    let row = 0;
    for (let i = 0; i < boxes.length; i++) {
        if (i > 0 && boxes[i].y - boxes[i - 1].y >= 10) row++;
        boxes[i].row = row;
    }
    boxes.sort((a, b) => a.row - b.row || a.x - b.x);
    return boxes;
}

/** Reads each crop. Returns [{ text, score }] in the order given. */
async function recognise(ort, session, characters, crops) {
    const results = new Array(crops.length);
    // Similar widths together: a batch is padded to its widest member.
    const order = crops.map((_, index) => index).sort((a, b) => crops[a].width / crops[a].height - crops[b].width / crops[b].height);
    for (let start = 0; start < order.length; start += REC_BATCH) {
        const batch = order.slice(start, start + REC_BATCH);
        let widest = REC_BASE_WIDTH / REC_HEIGHT;
        for (const index of batch) widest = Math.max(widest, crops[index].width / crops[index].height);
        const batchWidth = Math.trunc(REC_HEIGHT * widest);
        const size = REC_HEIGHT * batchWidth;
        const input = new Float32Array(batch.length * 3 * size);
        batch.forEach((index, slot) => {
            const image = crops[index];
            const fitted = Math.min(batchWidth, Math.ceil(REC_HEIGHT * (image.width / image.height)));
            input.set(planes(resize(image, Math.max(1, fitted), REC_HEIGHT), batchWidth), slot * 3 * size);
        });
        const output = (await session.run({
            [session.inputNames[0]]: new ort.Tensor("float32", input, [batch.length, 3, REC_HEIGHT, batchWidth]),
        }))[session.outputNames[0]];
        const [, steps, classes] = output.dims;
        const scores = output.data;

        batch.forEach((index, slot) => {
            // The best character at each step, with repeats and blanks dropped.
            let text = "";
            let confidence = 0;
            let kept = 0;
            let previous = -1;
            for (let step = 0; step < steps; step++) {
                const from = (slot * steps + step) * classes;
                let best = 0;
                let bestScore = scores[from];
                for (let c = 1; c < classes; c++) {
                    if (scores[from + c] > bestScore) { bestScore = scores[from + c]; best = c; }
                }
                if (best !== 0 && best !== previous) {
                    text += characters[best] ?? "";
                    confidence += bestScore;
                    kept++;
                }
                previous = best;
            }
            results[index] = { text, score: kept ? confidence / kept : 0 };
        });
    }
    return results;
}

/**
 * The character list as the recogniser numbers it: a blank first, then the
 * model's own characters, then a space.
 */
export function characterTable(listText) {
    return ["", ...String(listText).split(/\r?\n/), " "];
}

/**
 * Reads the text in an image. Returns [{ x, y, width, height, text }] in the
 * image's own pixels, one entry per piece of text found, in reading order.
 */
export async function readText({ ort, detector, recogniser, characters }, source) {
    let image = source;
    // Scale applied before detection, so boxes can be reported in the source's pixels.
    let scale = 1;
    const longest = Math.max(image.width, image.height);
    if (longest > MAX_SIDE) {
        scale = MAX_SIDE / longest;
        image = resize(image, Math.max(1, Math.trunc(image.width * scale)), Math.max(1, Math.trunc(image.height * scale)));
    }
    const padded = padStrip(image);
    const boxes = await detect(ort, detector, padded.image);
    if (!boxes.length) return [];
    const crops = boxes.map(box => crop(padded.image, box.x, box.y, box.width, box.height));
    const read = await recognise(ort, recogniser, characters, crops);
    const found = [];
    boxes.forEach((box, index) => {
        const { text, score } = read[index];
        if (!text.trim() || score < TEXT_SCORE) return;
        found.push({
            x: box.x / scale,
            y: (box.y - padded.top) / scale,
            width: box.width / scale,
            height: box.height / scale,
            text,
        });
    });
    return found;
}
