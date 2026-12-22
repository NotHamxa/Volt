import { ipcMain, shell, dialog } from "electron";
import path from "path";
import {searchFilesAndFolders} from "../universal/search.js";
import {cacheFolder, deleteFolder} from "../universal/folderCache.js";
import {openFileWith, copyFileToClipboard} from "../platform.js";
import {getPreview, readPdf} from "../universal/preview.js";
import {fileIcons} from "../universal/fileIcons.js";
import {listFolder} from "../universal/typedPath.js";

export function registerFilesIpc({
                                     mainWindow,
                                     cache,
                                     appStates,
                                     folderWatcher,
                                     hideMainWindow,
                                 }) {
    // baseDir is accepted for call-site compatibility but unused: the cache is
    // already keyed by indexed root, and every caller passes the full set.
    ipcMain.handle("search-files", (_, _baseDir, query) => {
        return searchFilesAndFolders(query, cache.cachedFoldersData);
    });

    ipcMain.handle("get-folder-file-counts", () => {
        const counts = {};
        for (const [folder, files] of Object.entries(cache.cachedFoldersData)) {
            counts[folder] = Array.isArray(files) ? files.length : 0;
        }
        return counts;
    });

    ipcMain.handle("get-preview", (_, item) => getPreview(item));
    // The built-in folder browser. Read-only: it lists, it doesn't touch.
    ipcMain.handle("list-folder", (_, folderPath) => listFolder(folderPath));
    ipcMain.handle("get-file-icons", (_, items) => fileIcons(items));
    ipcMain.handle("read-pdf", (_, filePath) => readPdf(filePath));

    ipcMain.on("open-path", async (_, filePath) => {
        await shell.openPath(filePath);
        hideMainWindow("soft");
    });

    ipcMain.on("open-in-explorer", (_, filePath) => {
        shell.showItemInFolder(filePath);
        hideMainWindow("soft");
    });

    ipcMain.on("open-file-with", async (_, filePath) => {
        openFileWith(filePath);
    });

    // Puts the actual file (not its path) on the clipboard so it can be pasted
    // into a file manager, an upload dialog, or apps like Claude.
    ipcMain.on("copy-file-clipboard", (_, filePath) => {
        copyFileToClipboard(filePath);
    });

    ipcMain.handle("set-folder-dialog-open", (_, isOpen) => {
        appStates.fixWindowOpen = isOpen;
        mainWindow.setAlwaysOnTop(!isOpen);
    });

    ipcMain.handle("show-folder-dialog", async () => {
        appStates.fixWindowOpen = true;
        appStates.dialogOpen = true;
        mainWindow.setAlwaysOnTop(false);
        try {
            const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
            return result.canceled ? null : result.filePaths[0];
        } finally {
            // Always undone: left set, the window could never hide again.
            mainWindow.setAlwaysOnTop(true);
            mainWindow.focus();
            appStates.dialogOpen = false;
            appStates.fixWindowOpen = false;
        }
    });

    ipcMain.handle("cache-folder", async (_, folderPath) => {
        // A folder inside (or around) an indexed one would list every file
        // twice. The settings UI checks too; this is the backstop.
        const norm = p => path.resolve(String(p)).toLowerCase().replace(/[\\/]+$/, "") + path.sep;
        const target = norm(folderPath);
        if (cache.cachedFolders.some(root => target.startsWith(norm(root)) || norm(root).startsWith(target))) return false;
        try {
            const ok = await cacheFolder(folderPath, cache);
            if (ok) folderWatcher.add(folderPath);
            return ok;
        } catch (err) {
            console.warn("Could not index folder:", folderPath, err?.message);
            return false;
        }
    });

    ipcMain.handle("delete-folder", (_, folderPath) => {
        folderWatcher.unwatch(folderPath);
        return deleteFolder(folderPath, cache);
    });

}
