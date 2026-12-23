import { ipcMain } from "electron";
import { chosenEngine, ENGINES } from "../universal/textRecognition.js";
import { cancelInstall, installPack, packState, PACKS, removePack } from "../universal/ocrDownloads.js";
import { ppocrUnload } from "../universal/ppocrEngine.js";
import { aiReaderInfo } from "../universal/aiTextReader.js";

/** The text reader chosen for "Copy text from screen", and the downloads two of the choices need. */
export function registerOcrIpc({ mainWindow, store }) {
    // The download in progress, if any: { pack, done, total }. Kept here, and
    // told to the page whenever it asks. The Settings page is thrown away each
    // time Volt hides, and a long download outlives several of them.
    let installing = null;

    const state = async () => ({
        engine: chosenEngine(store),
        packs: Object.fromEntries(Object.keys(PACKS).map(pack => [pack, packState(pack)])),
        ai: await aiReaderInfo().catch(() => ({ available: false, label: "", paid: false })),
        installing,
    });

    const tell = (channel, payload) => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
    };

    ipcMain.handle("ocr-state", state);

    ipcMain.handle("ocr-set-engine", async (_, engine) => {
        // A reader whose files aren't here can't be the choice; the window
        // offers the download first.
        if (ENGINES.includes(engine) && (!PACKS[engine] || packState(engine).installed)) store.set("ocrEngine", engine);
        return state();
    });

    ipcMain.handle("ocr-install", async (_, pack) => {
        // One at a time. Said here, without the "finished" below: that would
        // tell the page the download already running had ended.
        if (installing) return { ok: false, detail: "Another download is already running.", state: await state() };
        installing = { pack, done: 0, total: 0 };
        let last = 0;
        let result;
        try {
            await installPack(pack, (done, total) => {
                installing = { pack, done, total };
                // A few times a second is plenty for a progress bar.
                const now = Date.now();
                if (now - last < 150 && done < total) return;
                last = now;
                tell("ocr-download-progress", installing);
            });
            // Downloading a reader is asking for it.
            store.set("ocrEngine", pack);
            installing = null;
            result = { ok: true, state: await state() };
        } catch (err) {
            installing = null;
            result = { ok: false, detail: err?.message ?? "The download failed.", state: await state() };
        }
        // Sent to the page as well as answered: the page that asked for the
        // download may be long gone, and the one open now only hears this.
        tell("ocr-download-finished", { pack, ...result });
        return result;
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
