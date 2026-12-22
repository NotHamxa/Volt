import { ipcMain } from "electron";
import { chosenEngine, ENGINES } from "../universal/textRecognition.js";
import { cancelInstall, installPack, packState, PACKS, removePack } from "../universal/ocrDownloads.js";
import { ppocrUnload } from "../universal/ppocrEngine.js";
import { aiReaderInfo } from "../universal/aiTextReader.js";

/** The text reader chosen for "Copy text from screen", and the downloads two of the choices need. */
export function registerOcrIpc({ mainWindow, store }) {
    const state = async () => ({
        engine: chosenEngine(store),
        packs: Object.fromEntries(Object.keys(PACKS).map(pack => [pack, packState(pack)])),
        ai: await aiReaderInfo().catch(() => ({ available: false, label: "", paid: false })),
    });

    ipcMain.handle("ocr-state", state);

    ipcMain.handle("ocr-set-engine", async (_, engine) => {
        // A reader whose files aren't here can't be the choice; the window
        // offers the download first.
        if (ENGINES.includes(engine) && (!PACKS[engine] || packState(engine).installed)) store.set("ocrEngine", engine);
        return state();
    });

    ipcMain.handle("ocr-install", async (_, pack) => {
        let last = 0;
        try {
            await installPack(pack, (done, total) => {
                // A few times a second is plenty for a progress bar.
                const now = Date.now();
                if (now - last < 150 && done < total) return;
                last = now;
                if (!mainWindow.isDestroyed()) mainWindow.webContents.send("ocr-download-progress", { pack, done, total });
            });
            // Downloading a reader is asking for it.
            store.set("ocrEngine", pack);
            return { ok: true, state: await state() };
        } catch (err) {
            return { ok: false, detail: err?.message ?? "The download failed.", state: await state() };
        }
    });

    ipcMain.handle("ocr-cancel-install", () => cancelInstall());

    ipcMain.handle("ocr-remove", async (_, pack) => {
        // Its files can't be deleted while the models are loaded from them.
        await ppocrUnload();
        await removePack(pack);
        if (chosenEngine(store) === pack) store.set("ocrEngine", "tesseract");
        return state();
    });
}
