import { app, ipcMain, shell } from "electron";
import { getGoogleSuggestions } from "../universal/autoSuggestion.js";
import { processSearchQuery, normaliseString, controlCommand, RESULT_LIMIT } from "../universal/search.js";
import { typedPathResults } from "../universal/typedPath.js";
import { quickAnswer } from "../universal/quickAnswer.js";
import { readSnippets } from "../universal/snippets.js";
import { clearUsage, loadUsage, recordChoice, recordUse } from "../universal/usage.js";
import { showNotification } from "../universal/notification.js";
import { executeUserCommand } from "../platform.js";

// shell.openExternal hands the string to the OS, which on Windows will launch
// any registered protocol handler, not just a browser. Everything the renderer
// legitimately opens is a web link, so anything else is rejected.
const EXTERNAL_SCHEMES = new Set(["http:", "https:", "mailto:"]);

function openExternalSafely(rawUrl, allowedSchemes) {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch {
        console.warn("Blocked openExternal for unparseable URL:", rawUrl);
        return false;
    }
    if (!allowedSchemes.has(parsed.protocol)) {
        console.warn("Blocked openExternal for disallowed scheme:", parsed.protocol);
        return false;
    }
    shell.openExternal(parsed.href).catch(err =>
        console.error("openExternal failed:", err?.message ?? err)
    );
    return true;
}

export { openExternalSafely };

/** The pinned links, as the home screen stores them. Unreadable means none. */
function readLinks(store) {
    try {
        const parsed = JSON.parse(store.get("linkShortcuts") ?? "[]");
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export function registerElectronIpc({ hideMainWindow, cache, store }) {
    ipcMain.on("log", (_, data) => console.log(data));

    ipcMain.on("notify", (_, title, message) => {
        showNotification({ title, message });
    });

    ipcMain.handle("search-query", async (_, query) => {
        // A typed or pasted path is answered from the disk itself: it needn't
        // be in an indexed folder, and nothing in the index is named like it.
        const fromPath = await typedPathResults(query, RESULT_LIMIT);
        if (fromPath?.length) return { results: fromPath };
        const ranked = processSearchQuery(
            cache.appCache,
            cache.commandsCache,
            cache.cachedFoldersData,
            loadUsage(),
            query,
            Date.now(),
            readLinks(store),
            readSnippets(store),
        );
        // A sum, a conversion, a time or a date: worked out rather than
        // found, so it sits above everything that was.
        const worked = controlCommand(query) ?? await quickAnswer(query);
        return worked ? { results: [worked, ...ranked.results] } : ranked;
    });

    // A search result was opened. Teaches ranking which item this query meant;
    // apps count their use at launch (from anywhere), everything else here.
    ipcMain.on("record-choice", (_, query, item) => {
        recordChoice(normaliseString(query), item);
        if (item?.type !== "app") recordUse(item);
    });

    // Clear History: what ranking has learned from use, alongside the query
    // list the renderer clears itself.
    ipcMain.handle("clear-usage", () => {
        clearUsage();
        return true;
    });

    ipcMain.handle("get-google-suggestions", (_, query) => {
        return getGoogleSuggestions(query);
    });

    ipcMain.on("open-external", (_, url) => {
        if (openExternalSafely(url, EXTERNAL_SCHEMES)) hideMainWindow("soft");
    });

    ipcMain.handle("get-loading-cache-status", () => {
        return {
            loading: cache.loadingAppCache,
            current: cache.cacheProgress?.current ?? 0,
            total: cache.cacheProgress?.total ?? 0,
        };
    });

    ipcMain.on("execute-cmd", (_, cmd) => {
        if (executeUserCommand(cmd)) hideMainWindow("soft");
    });

    ipcMain.on("open-uninstall", async () => {
        try {
            await shell.openExternal("ms-settings:appsfeatures");
            return true;
        } catch {
            return false;
        }
    });

    ipcMain.handle("get-app-version", () => {
        return app.getVersion();
    });

    ipcMain.handle("get-open-on-startup", () => {
        return app.getLoginItemSettings().openAtLogin;
    });

    ipcMain.handle("set-open-on-startup", (_, enabled) => {
        app.setLoginItemSettings({ openAtLogin: enabled });
        store.set("openOnStartup", enabled);
        return true;
    });

    // Resolves { ok, message? }, ok false means no check is running, so the
    // renderer mustn't wait for an event that isn't coming.
    // Imported when asked for: the updater is a large module graph, and a
    // static import here loaded it on every start, before the window.
    ipcMain.handle("check-for-updates", async () => (await import("../universal/updater.js")).checkForUpdates());

    // Asked on every load until it's been closed: clearing it on the first
    // ask lost it whenever the page reloaded before it showed, every time
    // in development, which reloads the window once just after launch.
    ipcMain.handle("get-update-modal-info", () => {
        if (cache.showUpdateModal) {
            return { show: true, previousVersion: cache.previousVersion, currentVersion: app.getVersion() };
        }
        return { show: false };
    });
    ipcMain.on("update-modal-seen", () => {
        cache.showUpdateModal = false;
    });
}
