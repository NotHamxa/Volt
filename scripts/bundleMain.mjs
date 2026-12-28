// Bundles the main process (electron/) for a packaged build.
//
// Run unbundled, the app loads a few hundred small files out of the archive
// one by one, and electron-builder ships every dependency's whole folder:
// tests, docs, source maps and all. Bundled, it's a handful of minified files
// holding only the code that is actually reached.
//
// Development (`npm start`) still runs electron/ as it is.
import { build } from "esbuild";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outdir = path.join(root, "dist-electron");

fs.rmSync(outdir, { recursive: true, force: true });

export const result = await build({
    absWorkingDir: root,
    // The text reader's worker is started as a process of its own, so it has
    // to be a file of its own.
    entryPoints: { main: "electron/main.js", ocrWorker: "electron/ocrWorker.js" },
    outdir,
    bundle: true,
    // Dynamic imports (the updater, the Claude SDK) stay separate files,
    // loaded when first needed, as they are in development.
    splitting: true,
    chunkNames: "[name]-[hash]",
    format: "esm",
    platform: "node",
    // Electron 45's Node.
    target: "node24",
    minify: true,
    legalComments: "none",
    metafile: true,
    external: [
        "electron",
        // Native addons, loaded from node_modules beside the archive.
        "@parcel/watcher",
        "extract-file-icon",
        "koffi",
        // Starts a worker thread from a script inside its own folder.
        "tesseract.js",
    ],
    // CommonJS dependencies call require() for Node's own modules, which an
    // ES module doesn't have until it's made.
    banner: {
        js: 'import { createRequire as voltCreateRequire } from "node:module"; const require = voltCreateRequire(import.meta.url);',
    },
});

const outputs = Object.entries(result.metafile.outputs)
    .map(([file, info]) => `${(info.bytes / 1024).toFixed(0).padStart(7)} KB  ${file}`);
console.log(`Main process bundled into dist-electron:\n${outputs.join("\n")}`);
