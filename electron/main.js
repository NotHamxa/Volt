import {app, BrowserWindow, clipboard, globalShortcut, ipcMain, Menu, shell, Tray} from "electron";
import Store from "./universal/store.js";
import fs from "fs";
import path from "path";
import {pathToFileURL} from "url";
import {electronDir} from "./paths.js";
import {deleteFolder, indexPath} from "./universal/folderCache.js";
import {FolderWatcher, watchTree} from "./universal/folderWatcher.js";
import {initStoreState, loadFolderCache, loadCommandsData} from "./universal/startup.js";
import {sendInstallTelemetryIfNeeded} from "./universal/telemetry.js";
import {createLaunchHotkeys} from "./universal/launchHotkeys.js";
import { registerIpc } from "./ipc/index.js";
import { ClipboardHistory } from "./universal/clipboardHistory.js";
import { clipboardHistoryEnabled } from "./ipc/clipboard.ipc.js";
import { createGlobalActions } from "./universal/globalActions.js";
import { createAiCapture } from "./universal/aiCapture.js";
import { registerScreenSnip } from "./universal/screenSnip.js";
import { removeUnusedRuntime } from "./universal/ocrDownloads.js";
import {showNotification} from "./universal/notification.js";
import {
    setOwnWindowHandle,
    captureForegroundWindow,
    restoreForegroundWindow,
    pasteIntoForeground,
    setExplorerMenu,
    loadAppData,
    revalidateAppIcons,
    appWatchPaths,
    packageWatchPath,
    registerIconScheme,
    handleIconProtocol,
    appLogoUrls,
} from "./platform.js";
registerIconScheme();
if (!app.requestSingleInstanceLock()) {
    app.quit();
    process.exit(0);
}
// Launching Volt again (Start menu, desktop shortcut) while it's already
// running in the background should bring it up, not silently do nothing.
// Explorer's "Ask AI" starts Volt with the clicked path in one argument.
// A multi-selection starts it once per file, so they're gathered for a moment
// and asked about together.
const askPathsIn = (argv) => (argv ?? [])
    .filter(arg => typeof arg === "string" && arg.startsWith("--ask-ai="))
    .map(arg => arg.slice("--ask-ai=".length))
    .filter(Boolean);
let waitingAskPaths = [];
let askTimer = null;
let aiCapture = null;
const flushAskPaths = async () => {
    // Launched cold by the menu: the window and its page aren't up yet.
    if (!aiCapture || cache.loadingAppCache) {
        askTimer = setTimeout(flushAskPaths, 400);
        return;
    }
    const paths = [...new Set(waitingAskPaths)];
    waitingAskPaths = [];
    if (!await aiCapture.askAboutFiles(paths)) showMainWindow();
};
const queueAskPaths = (paths) => {
    if (!paths.length) return false;
    waitingAskPaths.push(...paths);
    clearTimeout(askTimer);
    askTimer = setTimeout(flushAskPaths, 350);
    return true;
};
// Launching Volt again (Start menu, desktop shortcut) while it's already
// running should bring it up; the Explorer menu arrives the same way.
app.on("second-instance", (_event, argv) => {
    if (!queueAskPaths(askPathsIn(argv))) showMainWindow();
});
const store = new Store();
const __dirname = electronDir;
let openShortcut = store.get("openWindowBind");
if (!openShortcut) {
    store.set("openWindowBind", "Ctrl+Space");
    openShortcut = "Ctrl+Space";
}
let mainWindow = null;
let tray = null;
const LOADER_MAX_MS = 30000;
const cache = {
    appCache:[],
    appIconsCache:{},
    commandsCache:[],
    cachedFolders:[],
    cachedFoldersData:{},
    loadingAppCache:true,
    firstTimeExperience:false,
    cacheProgress: { current: 0, total: 0 },
}
const appStates = {
    fixWindowOpen:false,
    windowLocked:false,
    // AI mode keeps the window open like fixWindowOpen, but without stealing
    // focus back on blur, you should be able to click away and read something
    // while an answer streams.
    aiMode:false,
    // Whether the AI view holds the window open on blur. On unless the pin
    // in the AI view is switched off.
    aiKeepOpen:true,
    dialogOpen:false,
}

// cachedFoldersData is derived state, rebuilt from disk on every launch by
// loadFolderCache, so the watcher only patches it in memory.
const folderWatcher = new FolderWatcher();
folderWatcher.on("add", async (root, addedPaths) => {
    const found = [];
    for (const addedPath of addedPaths) found.push(...await indexPath(addedPath));
    const entries = cache.cachedFoldersData[root];
    if (!entries) return;
    // Saves often arrive as a re-create of an existing file, so skip known paths.
    const known = new Set(entries.map(entry => entry.path));
    for (const entry of found) {
        if (known.has(entry.path)) continue;
        known.add(entry.path);
        entries.push(entry);
    }
})
folderWatcher.on("remove", async (root, removedPaths) => {
    if (removedPaths.includes(root)) {
        folderWatcher.unwatch(root);
        await deleteFolder(root,cache);
        return;
    }
    const entries = cache.cachedFoldersData[root];
    if (!entries) return;
    // A removed folder takes everything under it, so check each entry's ancestors.
    const gone = new Set(removedPaths);
    const isGone = entryPath => {
        for (let p = entryPath; p.length > root.length; p = path.dirname(p)) {
            if (gone.has(p)) return true;
        }
        return false;
    };
    cache.cachedFoldersData[root] = entries.filter(entry => !isGone(entry.path));
})
const showMainWindow = () => {
    if (!mainWindow) return;
    // Already up, as it is after showMainWindowInactive: only the keyboard is
    // still owed. Running the fade again would blink it off for a moment.
    if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
        mainWindow.focus();
        return;
    }
    captureForegroundWindow();

    mainWindow.setOpacity(0);
    // Dismissing minimises before hiding, so the window can come back from a
    // minimised state, show() alone doesn't always undo that on Windows.
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();

    setTimeout(() => {
        mainWindow.setOpacity(1);
    }, 50);
};
/**
 * On screen, but without taking the keyboard: the app underneath stays the
 * one being typed into. For when Volt has something to show while it still
 * needs that app to answer a key press, the copy that reads a selection.
 */
const showMainWindowInactive = () => {
    if (!mainWindow || mainWindow.isVisible()) return;
    captureForegroundWindow();
    mainWindow.setOpacity(1);
    mainWindow.showInactive();
};
let hidingWindow = false;
/**
 * `restoreFocus` says what should have the foreground afterwards:
 *   true    the app Volt was opened over, handed back explicitly (Esc, the
 *           hotkey, a paste into it);
 *   "soft"  whatever Windows promotes next. For when Volt has just opened
 *           something: that window should end up in front, and explicitly
 *           re-raising the old one could land on top of it;
 *   false   nothing: something else is about to take the front by itself.
 */
const hideMainWindow = (restoreFocus = true) => {
    // aiMode is deliberately not checked here: it only suppresses the *blur*
    // auto-hide (handled in the blur listener). An explicit hide, the hotkey,
    // Escape, tray, must still work while the AI view is open.
    if (!mainWindow || appStates.fixWindowOpen || appStates.windowLocked) return;
    if (hidingWindow) return;
    hidingWindow = true;
    // hide() on its own just drops Volt off the screen: Windows is free to hand
    // the foreground to the desktop instead of whatever the window was covering.
    // Minimising first makes it promote the next window in the z-order, the app
    // you were using before you opened Volt. SetForegroundWindow on the captured
    // hwnd is the belt-and-braces pass for the cases where that isn't enough.
    if (restoreFocus && mainWindow.isVisible()) mainWindow.minimize();
    mainWindow.hide();
    mainWindow.webContents.send('window-blurred');
    if (restoreFocus === true) restoreForegroundWindow();
    hidingWindow = false;
};
const handleWindowLock = ()=>{
    appStates.windowLocked = !appStates.windowLocked;
    if (appStates.windowLocked) mainWindow.webContents.send('window-locked')
    else mainWindow.webContents.send('window-unlocked');
    console.log(process.memoryUsage().heapUsed/8/1024/1024)
}
const toggleMainWindow = () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
        hideMainWindow();
    } else {
        showMainWindow();
    }
};
const launchHotkeys = createLaunchHotkeys({
    store,
    cache,
    getOpenShortcut: () => openShortcut,
    // No focus restore: whatever the hotkey opens is about to take the front.
    hideIfShown: () => { if (mainWindow?.isVisible()) hideMainWindow(false); },
});
// Set once the window exists; the hotkeys for asking AI about a selection or
// a screenshot.
let globalActions = null;
// The hotkey is the only way into Volt, so a new one must be registered
// before the old one is let go. Windows refuses combos another app owns, and
// Electron throws on names it can't parse, either way the old key stays.
const changeOpenBind = async (binding)=>{
    if (binding === openShortcut) return true;
    // Already Volt's own, as an app or link hotkey, or one of the AI ones.
    if (launchHotkeys.owner(binding) || globalActions?.owner(binding)) return false;
    let registered = false;
    try {
        registered = globalShortcut.register(binding, toggleMainWindow);
    } catch (err) {
        console.warn("Could not register hotkey:", binding, err?.message);
    }
    if (!registered) return false;
    globalShortcut.unregister(openShortcut);
    openShortcut = binding;
    store.set("openWindowBind", binding);
    return true;
}
ipcMain.handle("set-open-bind", (_, binding) => {
    return changeOpenBind(binding);
});
ipcMain.handle("get-app-logo-urls", (_, apps) => appLogoUrls(apps, cache));
ipcMain.on("hide-window", () => {
    hideMainWindow();
});


const createWindow = async () => {
    if (mainWindow) {
        if (process.env.NODE_ENV === "development") {
            mainWindow.loadURL("http://localhost:5173");
        } else {
            mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
        }
        return;
    }
    mainWindow = new BrowserWindow({
        // Hidden until startup decides: at login it would otherwise flash up
        // and take focus from whatever the user had open.
        show: false,
        width: 800,
        height: 550,
        transparent: true,
        frame: false,
        resizable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        backgroundMaterial: 'none',
        // icon:path.join(__dirname, "assets/appLogo2CroppedNoBg.png"),
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, "preload.js"),
            // Keeps the compiled bundle from the first load on, so every
            // later start skips parsing and compiling it again.
            v8CacheOptions: "bypassHeatCheck",
            // Production builds: DevTools and its keyboard shortcuts
            // (F12 / Ctrl+Shift+I) are unavailable. Stays on in dev.
            devTools: process.env.NODE_ENV === "development",
        },
        titleBarStyle: "hidden",
        titleBarOverlay: false,
    });

    const nativeHandle = mainWindow.getNativeWindowHandle();
    setOwnWindowHandle(
        nativeHandle.length >= 8
            ? Number(nativeHandle.readBigUInt64LE(0))
            : nativeHandle.readUInt32LE(0)
    );

    // Module-level: a Tray only referenced from here can be garbage-collected
    // and vanish from the notification area.
    tray = new Tray(path.join(__dirname, "Assets/appLogo2CroppedNoBg.png"));
    tray.setToolTip("Volt")
    const contextMenu = Menu.buildFromTemplate([
        { label: 'Open Volt', click: () => showMainWindow() },
        { type: 'separator' },
        {
            label: 'Quit',
            // No process.exit: electron-updater installs a downloaded update
            // on the 'quit' event, which exiting outright would skip.
            click: () => app.quit(),
        },
    ]);
    tray.setContextMenu(contextMenu);
    tray.on('click', () => showMainWindow());

    const devServerURL = "http://localhost:5173";

    mainWindow.on('blur', () => {
        // AI mode keeps the window open but must not grab focus back, you
        // should be able to click away and read while an answer streams.
        if (appStates.aiMode && appStates.aiKeepOpen) return;
        if (appStates.fixWindowOpen && !appStates.dialogOpen) mainWindow.focus();
        // No focus restore here: blur means the user has already put something
        // else in front, and pulling the *previous* window forward would steal
        // focus from whatever they just clicked.
        else if (mainWindow?.isVisible()) hideMainWindow(false);
    });

    // Volt is a fixed-size launcher, so zooming only breaks the layout. Covers
    // Ctrl +/-/0 (with or without Shift, and the numpad variants).
    const ZOOM_KEYS = new Set(['+', '=', '-', '_', '0', 'Add', 'Subtract']);

    mainWindow.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && input.key === 'F4' && input.alt) {
            app.quit();
            return;
        }
        // Lock is a Volt-only shortcut. Registered globally it stole Ctrl+L
        // from every other app (a browser's address bar) and silently locked
        // Volt open behind the user's back.
        if (input.type === 'keyDown' && input.control && !input.alt && !input.shift && input.key.toLowerCase() === 'l') {
            event.preventDefault();
            handleWindowLock();
            return;
        }
        if ((input.control || input.meta) && ZOOM_KEYS.has(input.key)) {
            event.preventDefault();
        }
    });

    // Ctrl+wheel and pinch bypass the keyboard entirely.
    mainWindow.webContents.on('zoom-changed', () => {
        mainWindow.webContents.setZoomFactor(1);
    });

    mainWindow.webContents.on('did-finish-load', () => {
        mainWindow.webContents.setZoomFactor(1);
        mainWindow.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
    });

    // The renderer only ever loads the local bundle (or the dev server). Any
    // other navigation would inherit the preload bridge, so refuse it and hand
    // the URL to the OS browser instead. Same for window.open. Only the app's
    // own index.html counts: any file:// page, say an .html dropped onto the
    // window, would otherwise load with the bridge attached.
    const indexURL = pathToFileURL(path.join(__dirname, "../dist/index.html")).href;
    const isInternalURL = (url) =>
        url.split("#")[0].split("?")[0] === indexURL ||
        (process.env.NODE_ENV === "development" && url.startsWith(devServerURL));

    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (isInternalURL(url)) return;
        event.preventDefault();
        console.warn("Blocked in-window navigation to:", url);
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//.test(url)) shell.openExternal(url).catch(() => {});
        return { action: "deny" };
    });

    if (process.env.NODE_ENV === "development") {
        mainWindow.loadURL(devServerURL);
    } else {
        mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
    }

    mainWindow.on("closed", () => {
        mainWindow = null;
    });
};

// "--volt-ocr-test=<png>" reads the text in an image with a packaged build's
// own readers and prints what it found, then exits. It's how a build is
// checked before it ships: the readers load very differently once packed.
// "--volt-ocr-engine=<name>" picks the reader; the default is the bundled one.
const ocrTestImage = process.argv.find(arg => arg.startsWith("--volt-ocr-test="))?.slice("--volt-ocr-test=".length);

app.whenReady().then(async () => {
    if (ocrTestImage) {
        const result = { image: ocrTestImage };
        try {
            const { readSnip } = await import("./universal/textRecognition.js");
            const engine = process.argv.find(arg => arg.startsWith("--volt-ocr-engine="))?.slice("--volt-ocr-engine=".length) ?? "tesseract";
            const started = Date.now();
            Object.assign(result, await readSnip(fs.readFileSync(ocrTestImage), store, engine), { ms: Date.now() - started });
        } catch (err) {
            result.error = String(err?.stack ?? err);
        }
        console.log("VOLT_OCR_TEST " + JSON.stringify(result));
        app.exit(result.error ? 1 : 0);
        return;
    }

    handleIconProtocol(cache);
    await createWindow();
    const clipboardHistory = new ClipboardHistory();
    clipboardHistory.load();
    if (clipboardHistoryEnabled(store)) clipboardHistory.start();
    // Changes are saved a moment after they happen; don't lose the last one.
    app.on("before-quit", () => clipboardHistory.flush());
    registerIpc({
        mainWindow,
        hideMainWindow,
        cache,
        appStates,
        folderWatcher,
        store,
        launchHotkeys,
        clipboardHistory,
    });

    // Lightweight sync setup so we can hide the window + register the
    // re-open hotkey before the slow disk/PowerShell work runs.
    initStoreState(cache);
    loadCommandsData(cache, store);

    if (!cache.firstTimeExperience)
        hideMainWindow(false)
    else
        showMainWindow()

    let hotkeyRegistered = false;
    try {
        hotkeyRegistered = globalShortcut.register(openShortcut, toggleMainWindow);
    } catch (err) {
        console.warn("Invalid stored hotkey:", openShortcut, err?.message);
    }
    if (!hotkeyRegistered) {
        // Another app holds the combo (or it's unparseable). The tray and a
        // second launch still open Volt; tell the user how to get back in.
        console.warn("Could not register hotkey:", openShortcut);
        setTimeout(() => showNotification({
            title: "Volt's shortcut is unavailable",
            message: `${openShortcut} is in use by another app. Open Volt from the tray icon to pick a new one.`,
        }), 2000);
    }
    launchHotkeys.sync();

    registerScreenSnip();
    removeUnusedRuntime().catch(() => {});
    aiCapture = createAiCapture({
        getWindow: () => mainWindow,
        showMainWindow,
        showMainWindowInactive,
        hideMainWindow,
        clipboardHistory,
        store,
    });
    globalActions = createGlobalActions({
        store,
        isTaken: (combo) => combo === openShortcut || !!launchHotkeys.owner(combo),
        actions: {
            "ai-selection": { label: "Ask AI about selection", storeKey: "aiSelectionBind", fallback: "Ctrl+Alt+Space", run: aiCapture.askAboutSelection },
            "ai-screenshot": { label: "Screenshot to AI", storeKey: "aiScreenshotBind", fallback: "Ctrl+Alt+S", run: aiCapture.screenshotToAi },
            "screen-text": { label: "Copy text from screen", storeKey: "screenTextBind", fallback: "Ctrl+Alt+T", run: aiCapture.textFromScreen },
        },
    });
    globalActions.sync();
    ipcMain.handle("get-global-binds", () => globalActions.all());
    ipcMain.handle("set-global-bind", (_, id, binding) => globalActions.set(id, binding));
    ipcMain.on("run-global-action", (_, id) => globalActions.run(id));
    // "Ask AI" in Explorer's right-click menu. Kept in step with the
    // setting on every launch, since an update can move the program. Only an
    // installed Volt registers itself: a development run would leave the
    // menu pointing at a build that isn't there tomorrow.
    const explorerMenuWanted = () => store.get("explorerAskAi") !== false;
    const syncExplorerMenu = () => (app.isPackaged
        ? setExplorerMenu(explorerMenuWanted(), [process.execPath])
        : Promise.resolve(false));
    syncExplorerMenu().catch(() => {});
    ipcMain.handle("get-explorer-menu", () => explorerMenuWanted());
    ipcMain.handle("set-explorer-menu", async (_, enabled) => {
        store.set("explorerAskAi", !!enabled);
        await syncExplorerMenu();
        return !!enabled;
    });
    // Started by that menu while Volt wasn't running.
    queueAskPaths(askPathsIn(process.argv));

    // An AI answer, put where the selection it was asked about still is.
    ipcMain.handle("paste-text", async (_, text) => {
        if (typeof text !== "string" || !text) return false;
        await clipboard.writeText(text);
        hideMainWindow();
        // A pinned-open window stays put, and the keys would land in it.
        if (mainWindow.isVisible()) return false;
        return pasteIntoForeground();
    });

    if (process.env.NODE_ENV !== "development") {
        // Loaded on demand: electron-updater is a large module graph, and
        // importing it up front added ~80ms to every startup. A few seconds
        // in, so it doesn't compete with the app list and file index either.
        setTimeout(() => {
            import("./universal/updater.js")
                .then(({ setupAutoUpdater }) => setupAutoUpdater(mainWindow))
                .catch(err => console.warn("Auto-updater unavailable:", err?.message));
        }, 3000);
    }

    // One-time install ping. Retries on every launch until the server
    // acknowledges, only then is the "sent" flag flipped in the store.
    sendInstallTelemetryIfNeeded(store).catch(() => { /* swallowed */ });

    // Heavy caching in the background: the window is already dismissible.
    // The file index doesn't gate the loader, a large indexed folder used to
    // hold it on an unmoving "Loading" for as long as the walk took.
    loadFolderCache(cache)
        .then(() => folderWatcher.add(cache.cachedFolders))
        .catch(err => console.warn("Folder indexing failed:", err?.message ?? err));

    (async () => {
        try {
            // A first run extracts every icon; past this cap the loader lets go
            // and the icons land when the pass finishes ('reloaded-app-cache').
            await Promise.race([
                loadAppData(mainWindow.webContents, cache),
                new Promise(resolve => setTimeout(resolve, LOADER_MAX_MS)),
            ]);
        } catch (err) {
            console.warn("loadAppData failed:", err?.message ?? err);
        } finally {
            // Always release the loader, whatever happened above.
            cache.loadingAppCache = false;
            mainWindow?.webContents.send('cache-loaded');
        }

        // Freshness pass: prune dead entries and re-extract icons whose
        // source file has changed since the cached PNG was written.
        revalidateAppIcons(mainWindow.webContents, cache).catch(err =>
            console.warn("revalidateAppIcons failed:", err?.message ?? err)
        );
    })();

    // Installers touch several shortcuts at once, so let a burst settle into a
    // single rescan. Removals keep their longer grace period.
    let appReloadTimer = null;
    const reloadAppsSoon = (delayMs) => {
        clearTimeout(appReloadTimer);
        appReloadTimer = setTimeout(() => {
            if (mainWindow && !mainWindow.isDestroyed()) loadAppData(mainWindow.webContents, cache).catch(() => {});
        }, delayMs);
    };
    for (const dir of appWatchPaths) {
        watchTree(dir, events => {
            if (events.some(e => e.type === "delete")) reloadAppsSoon(5000);
            else if (events.some(e => e.type === "create")) reloadAppsSoon(1000);
        });
    }

    // Store installs and uninstalls add or remove a package folder. Top level
    // only, and only "rename" (added/removed): "change" fires whenever an app
    // is merely opened. A package install brings its frameworks along a second
    // earlier, which the debounce folds into the same rescan.
    try {
        fs.watch(packageWatchPath, { recursive: false }, (type) => {
            if (type === "rename") reloadAppsSoon(2000);
        }).on("error", err => console.warn("Package watcher stopped:", err?.message));
    } catch (err) {
        console.warn("Could not watch installed packages:", err?.message);
    }

    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });

    if (process.env.NODE_ENV === "development") {
        setTimeout(() => {
            mainWindow?.webContents.reload();
        }, 500);
    }

});

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
});
