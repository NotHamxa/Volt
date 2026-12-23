const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('snipOverlay', {
    onShow: (cb) => ipcRenderer.on('snip-overlay-show', (_, data) => cb(data)),
    onReset: (cb) => ipcRenderer.on('snip-overlay-reset', () => cb()),
    ready: () => ipcRenderer.send('snip-overlay-ready'),
    done: (rect) => ipcRenderer.send('snip-overlay-done', rect),
    cancel: () => ipcRenderer.send('snip-overlay-cancel'),
})
