const { contextBridge, ipcRenderer, webUtils } = require("electron");

// Subscribes `callback` to a main-process event (without the IPC event object)
// and returns the unsubscribe, so a component can detach on unmount.
const listen = (channel, callback) => {
    const listener = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld("electron", {
    log:(data)=>{ipcRenderer.send("log",data)},
    notify:(title,message)=>ipcRenderer.send("notify",title,message),
    setOpenBind:(binding)=>ipcRenderer.invoke("set-open-bind", binding),
    getGlobalBinds:()=>ipcRenderer.invoke("get-global-binds"),
    setGlobalBind:(id, binding)=>ipcRenderer.invoke("set-global-bind", id, binding),
    runGlobalAction:(id)=>ipcRenderer.send("run-global-action", id),
    pasteText:(text)=>ipcRenderer.invoke("paste-text", text),
    getExplorerMenu:()=>ipcRenderer.invoke("get-explorer-menu"),
    setExplorerMenu:(enabled)=>ipcRenderer.invoke("set-explorer-menu", enabled),
    onAiSelection:(callback)=>listen("ai-selection", callback),
    onAiScreenshot:(callback)=>listen("ai-screenshot", callback),
    openExternal: (url) => ipcRenderer.send('open-external', url),
    onWindowBlurred: (callback) => listen('window-blurred', callback),
    onWindowLocked: (callback) => listen('window-locked', callback),
    onWindowUnlocked: (callback) => listen('window-unlocked', callback),
    getGoogleSuggestions:(query)=>ipcRenderer.invoke('get-google-suggestions',query),
    openUninstall:()=>ipcRenderer.send('open-uninstall'),
    getCacheLoadingStatus:()=>ipcRenderer.invoke('get-loading-cache-status'),
    // These return an unsubscribe: the components using them remount (the
    // loader swaps the whole tree out), and stale listeners would pile up.
    setCacheLoadingBar: (callback) => {
        const listener = (_event, currentNum, totalNum) => callback(currentNum, totalNum);
        ipcRenderer.on('set-cache-loading-bar', listener);
        return () => ipcRenderer.removeListener('set-cache-loading-bar', listener);
    },
    onCacheLoaded: (callback) => {
        const listener = () => callback();
        ipcRenderer.on('cache-loaded', listener);
        return () => ipcRenderer.removeListener('cache-loaded', listener);
    },
    onCacheReload: (callback) => {
        const listener = () => callback();
        ipcRenderer.on('reloaded-app-cache', listener);
        return () => ipcRenderer.removeListener('reloaded-app-cache', listener);
    },
    executeCmd:(cmd)=>ipcRenderer.send('execute-cmd', cmd),
    setFolderDialogOpen:(isOpen)=>ipcRenderer.invoke('set-folder-dialog-open', isOpen),
    showFolderDialog:()=>ipcRenderer.invoke('show-folder-dialog'),
    deleteFolder:(path)=>ipcRenderer.invoke('delete-folder',path),
    searchQuery:(query)=>ipcRenderer.invoke('search-query',query),
    recordChoice:(query,item)=>ipcRenderer.send('record-choice',query,item),
    clearUsage:()=>ipcRenderer.invoke('clear-usage'),
    hideWindow:()=>ipcRenderer.send("hide-window"),
    getAppVersion:()=>ipcRenderer.invoke("get-app-version"),
    onUpdateProgress:(cb)=>listen("update-progress",cb),
    onUpdateDownloaded:(cb)=>listen("update-downloaded",cb),
    onUpdateError:(cb)=>listen("update-error",cb),
    quitAndInstall:()=>ipcRenderer.send("quit-and-install"),
    getOpenOnStartup:()=>ipcRenderer.invoke("get-open-on-startup"),
    setOpenOnStartup:(enabled)=>ipcRenderer.invoke("set-open-on-startup",enabled),
    checkForUpdates:()=>ipcRenderer.invoke("check-for-updates"),
    onUpdateNotAvailable:(cb)=>listen("update-not-available",cb),
    getFolderFileCounts:()=>ipcRenderer.invoke("get-folder-file-counts"),
    getUpdateModalInfo:()=>ipcRenderer.invoke("get-update-modal-info"),
    updateModalSeen: () => ipcRenderer.send("update-modal-seen"),
});
contextBridge.exposeInMainWorld("ocr", {
    state: () => ipcRenderer.invoke("ocr-state"),
    setEngine: (engine) => ipcRenderer.invoke("ocr-set-engine", engine),
    install: (pack) => ipcRenderer.invoke("ocr-install", pack),
    cancelInstall: () => ipcRenderer.invoke("ocr-cancel-install"),
    remove: (pack) => ipcRenderer.invoke("ocr-remove", pack),
    onDownloadProgress: (callback) => listen("ocr-download-progress", callback),
    onDownloadFinished: (callback) => listen("ocr-download-finished", callback),
});
contextBridge.exposeInMainWorld("controls", {
    get: (kind) => ipcRenderer.invoke("controls-get", kind),
    set: (kind, level) => ipcRenderer.invoke("controls-set", kind, level),
    toggleMute: () => ipcRenderer.invoke("controls-toggle-mute"),
    media: (key) => ipcRenderer.invoke("controls-media", key),
});
contextBridge.exposeInMainWorld("snippets", {
    list: () => ipcRenderer.invoke("snippets-list"),
    save: (snippet) => ipcRenderer.invoke("snippets-save", snippet),
    remove: (id) => ipcRenderer.invoke("snippets-remove", id),
    show: (id) => ipcRenderer.invoke("snippets-show", id),
});
contextBridge.exposeInMainWorld("clips", {
    list: (query) => ipcRenderer.invoke("clipboard-history-list", query),
    detail: (id) => ipcRenderer.invoke("clipboard-history-detail", id),
    use: (id, paste) => ipcRenderer.invoke("clipboard-history-use", id, paste),
    remove: (id) => ipcRenderer.invoke("clipboard-history-remove", id),
    setPinned: (id, pinned) => ipcRenderer.invoke("clipboard-history-pin", id, pinned),
    clear: (everything) => ipcRenderer.invoke("clipboard-history-clear", everything),
    setEnabled: (enabled) => ipcRenderer.invoke("clipboard-history-set-enabled", enabled),
    onChanged: (callback) => listen("clipboard-history-changed", callback),
});
contextBridge.exposeInMainWorld("file",{
    searchFilesAndFolders: (baseDir, query) => ipcRenderer.invoke('search-files', baseDir, query),
    openPath:(path) => ipcRenderer.send('open-path', path),
    openInExplorer:(path)=>ipcRenderer.send('open-in-explorer', path),
    openFileWith:(path)=>ipcRenderer.send('open-file-with', path),
    copyFileToClipboard:(path)=>ipcRenderer.send('copy-file-clipboard', path),
    cacheFolder:(path)=>ipcRenderer.invoke('cache-folder', path),
    getPreview:(item)=>ipcRenderer.invoke('get-preview', item),
    listFolder:(path)=>ipcRenderer.invoke('list-folder', path),
    getFileIcons:(items)=>ipcRenderer.invoke('get-file-icons', items),
    readPdf:(path)=>ipcRenderer.invoke('read-pdf', path),
})

contextBridge.exposeInMainWorld("apps",{
    searchApps: (query) => ipcRenderer.invoke('search-apps', query),
    searchSettings: (query) => ipcRenderer.invoke('search-settings', query),
    searchCommands: (query) => ipcRenderer.invoke('search-commands', query),
    getCustomCommands: () => ipcRenderer.invoke('get-custom-commands'),
    getPresetCommands: () => ipcRenderer.invoke('get-preset-commands'),
    addCustomCommand: (command) => ipcRenderer.invoke('add-custom-command', command),
    removeCustomCommand: (name) => ipcRenderer.invoke('remove-custom-command', name),
    importScriptFile: () => ipcRenderer.invoke('import-script-file'),
    importCommandsFile: () => ipcRenderer.invoke('import-commands-file'),
    exportCommandsFile: () => ipcRenderer.invoke('export-commands-file'),
    updateCustomCommand: (originalName, command) => ipcRenderer.invoke('update-custom-command', originalName, command),

    openApp:(app,admin=false) => ipcRenderer.invoke('launch-app', app,admin),
    openSetting:(setting)=>ipcRenderer.invoke('open-setting', setting),
    executeCommand:(command, argValues)=>ipcRenderer.invoke('execute-command', command, argValues),
    getAppLogo: (app) => ipcRenderer.invoke('get-app-logo', app),
    getUwpAppLogo: (appName)=>ipcRenderer.invoke('get-uwp-app-logo', appName),
    getSteamGameLogo: (appId)=>ipcRenderer.invoke('get-steam-game-logo', appId),
    // volt-icon:// URLs for many apps in one call (null where none is cached).
    getAppLogoUrls: (apps)=>ipcRenderer.invoke('get-app-logo-urls', apps),
    getLinkFavicon:(link)=>ipcRenderer.invoke('get-link-favicon', link),
    getLaunchHotkeys:()=>ipcRenderer.invoke('get-launch-hotkeys'),
    setLaunchHotkey:(target, combo)=>ipcRenderer.invoke('set-launch-hotkey', target, combo),
})


contextBridge.exposeInMainWorld('electronStore', {
    set: (key, value) => ipcRenderer.send('set-store', { key, value }),
    get: (key) => ipcRenderer.invoke('get-store', key),
    clear:()=>ipcRenderer.send("clear-store")
});

contextBridge.exposeInMainWorld('ai', {
    listProviders: () => ipcRenderer.invoke('ai-list-providers'),
    providerModels: (id) => ipcRenderer.invoke('ai-provider-models', id),
    send: (request) => ipcRenderer.invoke('ai-send', request),
    cancel: (requestId) => ipcRenderer.invoke('ai-cancel', requestId),
    setMode: (active) => ipcRenderer.send('ai-set-mode', active),
    setKeepOpen: (keepOpen) => ipcRenderer.send('ai-set-keep-open', keepOpen),
    getPrefs: () => ipcRenderer.invoke('ai-get-prefs'),
    setPrefs: (patch) => ipcRenderer.invoke('ai-set-prefs', patch),
    workspace: () => ipcRenderer.invoke('ai-workspace'),
    // Opens a PowerShell window running one of the setup guide's steps.
    runSetup: (stepId) => ipcRenderer.invoke('ai-run-setup', stepId),
    draftCommand: (request) => ipcRenderer.invoke('ai-draft-command', request),
    listChats: () => ipcRenderer.invoke('ai-list-chats'),
    getChat: (id) => ipcRenderer.invoke('ai-get-chat', id),
    createChat: (opts) => ipcRenderer.invoke('ai-create-chat', opts),
    deleteChat: (id) => ipcRenderer.invoke('ai-delete-chat', id),
    appendMessage: (id, message) => ipcRenderer.invoke('ai-append-message', id, message),
    finishMessage: (id, payload) => ipcRenderer.invoke('ai-finish-message', id, payload),
    updateChatConfig: (id, config) => ipcRenderer.invoke('ai-update-chat-config', id, config),
    trimForRerun: (id) => ipcRenderer.invoke('ai-trim-for-rerun', id),
    deleteAllChats: () => ipcRenderer.invoke('ai-delete-all-chats'),
    renameChat: (id, title) => ipcRenderer.invoke('ai-rename-chat', id, title),
    // A turn keeps running in the main process; this reattaches to one.
    activeTurn: (chatId) => ipcRenderer.invoke('ai-active-turn', chatId),
    activeTurns: () => ipcRenderer.invoke('ai-active-turns'),
    openTrace: (traceId) => ipcRenderer.invoke('ai-open-trace', traceId),
    // Where a pasted or dropped file lives on disk; "" for data with no file
    // behind it, like a screenshot on the clipboard.
    pathForFile: (file) => {
        try { return webUtils.getPathForFile(file); } catch { return ""; }
    },
    saveAttachments: (chatId, items) => ipcRenderer.invoke('ai-save-attachments', chatId, items),
    openAttachment: (chatId, path) => ipcRenderer.invoke('ai-open-attachment', chatId, path),
    attachmentImage: (chatId, path, maxSize) => ipcRenderer.invoke('ai-attachment-image', chatId, path, maxSize),
    // The user's answer to a tool-approval prompt: "allow", "allow-chat" or "deny".
    respondPermission: (requestId, permissionId, decision) =>
        ipcRenderer.invoke('ai-permission-respond', requestId, permissionId, decision),
    onChunk: (cb) => {
        const handler = (_e, chunk) => cb(chunk);
        ipcRenderer.on('ai-chunk', handler);
        // Returned so the renderer can detach on unmount rather than leaking a
        // listener per mounted chat view.
        return () => ipcRenderer.removeListener('ai-chunk', handler);
    },
});

contextBridge.exposeInMainWorld('notifAPI', {
    onNotify: (cb) => ipcRenderer.on('notify', (_, data) => cb(data)),
    onHide:   (cb) => ipcRenderer.on('notify-hide', () => cb()),
})