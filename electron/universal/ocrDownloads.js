import { app, net } from "electron";
import crypto from "crypto";
import { execFile } from "child_process";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";

/**
 * The parts of the better text readers that don't ship with Volt: the ONNX
 * runtime and the PP-OCR models. They are fetched once, from a release on
 * Volt's own repository, and each file is checked against the SHA-256 written
 * here before anything uses it. The runtime is code the app then loads, so a
 * file that doesn't match is deleted, not trusted.
 *
 * The models are PP-OCRv6 (PaddleOCR, Apache 2.0) in the ONNX form published
 * by the RapidOCR project; the runtime is Microsoft's ONNX Runtime (MIT).
 */
const BASE_URL = "https://github.com/NotHamxa/Volt/releases/download/ocr-assets-1/";

const ASSETS = {
    runtime: { file: "volt-ocr-runtime-win-x64-1.31.1.tgz", sha256: "84b89fdb97e3cc6c4e5134f09e4cde887b9cb0d553fa032af4befa2f614f9cad", bytes: 21105642 },
    characters: { file: "PP-OCRv6_characters.txt", sha256: "b8b5cba807b350e112ac056c44177c87fc8c394d244f69660cda4d8102c85ae3", bytes: 93653 },
    "det-small": { file: "PP-OCRv6_det_small.onnx", sha256: "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f", bytes: 9929594 },
    "rec-small": { file: "PP-OCRv6_rec_small.onnx", sha256: "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884", bytes: 21234383 },
    "det-medium": { file: "PP-OCRv6_det_medium.onnx", sha256: "92078b7355007ccfffcd4c8cd441a3afd4538904d06881b29a155e1e679907c2", bytes: 62119454 },
    "rec-medium": { file: "PP-OCRv6_rec_medium.onnx", sha256: "eef444829dbbe18d7fea59a3f6eb75647518d2b3a9568d27c92e42940204894b", bytes: 76629984 },
};

/** What each choice in Settings needs on disk. The runtime and character list are shared. */
export const PACKS = {
    "ppocr-small": ["runtime", "characters", "det-small", "rec-small"],
    "ppocr-medium": ["runtime", "characters", "det-medium", "rec-medium"],
};

const root = () => path.join(app.getPath("userData"), "ocr");
export const runtimeDir = () => path.join(root(), "runtime");
export const assetPath = (name) => path.join(root(), ASSETS[name].file);
const recordPath = () => path.join(root(), "installed.json");

/** Which assets have been downloaded and verified: { name: sha256 }. */
function record() {
    try {
        const saved = JSON.parse(fs.readFileSync(recordPath(), "utf8"));
        return saved && typeof saved === "object" ? saved : {};
    } catch {
        return {};
    }
}

function remember(name, sha256) {
    const next = { ...record() };
    if (sha256) next[name] = sha256;
    else delete next[name];
    fs.mkdirSync(root(), { recursive: true });
    fs.writeFileSync(recordPath(), JSON.stringify(next, null, 2));
}

/** Present, and the copy that was verified: a newer app wanting a different file sees it as missing. */
function has(name) {
    if (record()[name] !== ASSETS[name].sha256) return false;
    return fs.existsSync(name === "runtime" ? path.join(runtimeDir(), "node_modules", "onnxruntime-node", "package.json") : assetPath(name));
}

export function packState(pack) {
    const names = PACKS[pack] ?? [];
    const missing = names.filter(name => !has(name));
    return {
        installed: names.length > 0 && missing.length === 0,
        // What picking it now would fetch, and what it would take up in all.
        downloadBytes: missing.reduce((sum, name) => sum + ASSETS[name].bytes, 0),
        totalBytes: names.reduce((sum, name) => sum + ASSETS[name].bytes, 0),
    };
}

/** Streams a URL to `target`, hashing as it goes. Resolves with the hex SHA-256 of what was written. */
async function fetchTo(url, target, { signal, onBytes }) {
    const response = await net.fetch(url, { signal, redirect: "follow" });
    if (!response.ok || !response.body) throw new Error(`The download server answered ${response.status}.`);
    const hash = crypto.createHash("sha256");
    const file = fs.createWriteStream(target);
    try {
        const reader = response.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            hash.update(value);
            onBytes(value.length);
            if (!file.write(value)) await new Promise(resolve => file.once("drain", resolve));
        }
    } finally {
        await new Promise(resolve => file.end(resolve));
    }
    return hash.digest("hex");
}

// Windows has shipped tar since 2018. Named by full path, so it's the
// system's and not whatever a PATH entry offers under that name.
const TAR = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");

function unpack(archive, into) {
    return new Promise((resolve, reject) => {
        execFile(TAR, ["-xzf", archive, "-C", into], { windowsHide: true }, err => (err ? reject(new Error("The runtime couldn't be unpacked.")) : resolve()));
    });
}

let installing = null;

/**
 * Downloads whatever `pack` still lacks. `onProgress(done, total)` in bytes.
 * One install at a time; a second call while one runs is refused.
 */
export async function installPack(pack, onProgress = () => {}) {
    if (installing) throw new Error("Another download is already running.");
    const names = (PACKS[pack] ?? []).filter(name => !has(name));
    if (!PACKS[pack]) throw new Error("Unknown text reader.");
    const controller = new AbortController();
    installing = controller;
    try {
        await fsp.mkdir(root(), { recursive: true });
        const total = names.reduce((sum, name) => sum + ASSETS[name].bytes, 0);
        let done = 0;
        onProgress(0, total);
        for (const name of names) {
            const asset = ASSETS[name];
            const partial = `${assetPath(name)}.part`;
            const sha256 = await fetchTo(BASE_URL + asset.file, partial, {
                signal: controller.signal,
                onBytes: (count) => { done += count; onProgress(Math.min(done, total), total); },
            });
            if (sha256 !== asset.sha256) {
                await fsp.rm(partial, { force: true });
                throw new Error("A downloaded file didn't match what was expected, so it was thrown away. Try again.");
            }
            if (name === "runtime") {
                // Replaced whole: half of an old runtime beside half of a new one loads as neither.
                await fsp.rm(runtimeDir(), { recursive: true, force: true });
                await fsp.mkdir(runtimeDir(), { recursive: true });
                await unpack(partial, runtimeDir());
                await fsp.rm(partial, { force: true });
            } else {
                await fsp.rm(assetPath(name), { force: true });
                await fsp.rename(partial, assetPath(name));
            }
            remember(name, sha256);
        }
        return packState(pack);
    } catch (err) {
        for (const name of names) await fsp.rm(`${assetPath(name)}.part`, { force: true }).catch(() => {});
        if (controller.signal.aborted) throw new Error("Download cancelled.");
        throw err;
    } finally {
        installing = null;
    }
}

export function cancelInstall() {
    installing?.abort();
}

/**
 * Deletes a pack's models. The character list goes when no pack needs it.
 *
 * The runtime is left where it is, even when nothing needs it any more: once
 * loaded, Windows holds its files open until Volt exits, and deleting around
 * them would leave half a runtime that neither works nor reinstalls. It is
 * cleared at the next launch instead, by removeUnusedRuntime.
 */
export async function removePack(pack) {
    const others = Object.keys(PACKS).filter(other => other !== pack && packState(other).installed);
    const stillNeeded = new Set(others.flatMap(other => PACKS[other]));
    for (const name of PACKS[pack] ?? []) {
        if (name === "runtime" || stillNeeded.has(name)) continue;
        await fsp.rm(assetPath(name), { force: true }).catch(() => {});
        remember(name, null);
    }
    return packState(pack);
}

/** At startup, before anything has loaded it: a runtime no reader needs is deleted. */
export async function removeUnusedRuntime() {
    if (Object.keys(PACKS).some(pack => packState(pack).installed)) return;
    if (!fs.existsSync(runtimeDir())) return;
    try {
        await fsp.rm(runtimeDir(), { recursive: true, force: true });
        remember("runtime", null);
    } catch { /* still held by something; the next launch tries again */ }
}
