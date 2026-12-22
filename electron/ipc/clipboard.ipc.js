import { ipcMain } from "electron";
import { pasteIntoForeground } from "../platform.js";

/** Whether copies are being recorded. On unless switched off in Settings. */
export const clipboardHistoryEnabled = (store) => store.get("clipboardHistory") !== false;

export function registerClipboardIpc({ mainWindow, hideMainWindow, store, clipboardHistory }) {
    clipboardHistory.on("change", () => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send("clipboard-history-changed");
    });

    ipcMain.handle("clipboard-history-list", (_, query) => ({
        enabled: clipboardHistoryEnabled(store),
        items: clipboardHistory.list(query),
    }));

    ipcMain.handle("clipboard-history-detail", (_, id) => clipboardHistory.detail(id));

    // Back onto the clipboard, and with `paste`, straight into the window Volt
    // was opened over.
    ipcMain.handle("clipboard-history-use", async (_, id, paste) => {
        if (!await clipboardHistory.copy(id)) return false;
        if (paste) {
            hideMainWindow();
            // A pinned-open window stays where it is, and the keys would land in it.
            if (!mainWindow.isVisible()) pasteIntoForeground();
        }
        return true;
    });

    ipcMain.handle("clipboard-history-remove", (_, id) => clipboardHistory.remove(id));
    ipcMain.handle("clipboard-history-pin", (_, id, pinned) => clipboardHistory.setPinned(id, pinned));
    ipcMain.handle("clipboard-history-clear", (_, everything) => clipboardHistory.clear(!!everything));

    ipcMain.handle("clipboard-history-set-enabled", async (_, enabled) => {
        store.set("clipboardHistory", !!enabled);
        if (enabled) await clipboardHistory.start();
        else clipboardHistory.stop();
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send("clipboard-history-changed");
        return !!enabled;
    });
}
