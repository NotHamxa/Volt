const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('snippetCard', {
    onShow: (cb) => ipcRenderer.on('snippet-card-show', (_, data) => cb(data)),
    copy: (text) => ipcRenderer.send('snippet-card-copy', text),
    close: () => ipcRenderer.send('snippet-card-close'),
    recheck: () => ipcRenderer.send('snippet-card-recheck'),
    resize: (height) => ipcRenderer.send('snippet-card-size', height),
    painted: (id) => ipcRenderer.send('snippet-card-painted', id),
})
