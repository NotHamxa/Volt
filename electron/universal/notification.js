import { BrowserWindow, screen, nativeTheme } from 'electron'
import Store from "./store.js"
import path from 'path'
import { electronDir } from '../paths.js'

const store = new Store()

/**
 * The toast is a separate window with its own stylesheet, so it has to be
 * told which theme to draw. Mirrors src/theme.tsx: an explicit choice wins,
 * "system" follows the OS, and an unset preference means dark.
 */
export function resolvedTheme() {
    const choice = store.get('theme')
    if (choice === 'light' || choice === 'dark') return choice
    if (choice === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    return 'dark'
}

let notifWin = null
let hideTimer = null
// The page takes a moment to load; a toast asked for meanwhile waits here.
let loaded = false
let pending = null
let idleTimer = null
let watchingScreens = false

// The toast is its own window, and a window is a whole renderer process.
// It's made when there is something to say and let go a while after, so
// nothing sits in memory for a message that may not come all day.
const IDLE_MS = 30 * 1000

const NOTIFICATION_DURATION = 3500
const WINDOW_WIDTH = 380
const WINDOW_HEIGHT = 72

function createNotificationWindow() {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize
    loaded = false

    notifWin = new BrowserWindow({
        width: WINDOW_WIDTH,
        height: WINDOW_HEIGHT,
        x: Math.round((width - WINDOW_WIDTH) / 2),
        y: height - WINDOW_HEIGHT - 32,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        movable: false,
        focusable: false,
        hasShadow: false,
        show: false,
        webPreferences: {
            preload: path.join(electronDir, 'universal/notificationPreload.js'),
            contextIsolation: true,
            nodeIntegration: false,
        },
    })

    notifWin.loadFile(path.join(electronDir, 'Assets/notification.html'))

    notifWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    notifWin.setAlwaysOnTop(true, 'screen-saver')

    const win = notifWin
    win.webContents.once('did-finish-load', () => {
        if (notifWin !== win) return
        loaded = true
        if (pending) _sendNotification(pending)
        pending = null
    })
    win.on('closed', () => {
        if (notifWin !== win) return
        notifWin = null
        loaded = false
    })

    if (!watchingScreens) {
        watchingScreens = true
        screen.on('display-metrics-changed', repositionWindow)
        screen.on('display-added', repositionWindow)
        screen.on('display-removed', repositionWindow)
    }
}

function repositionWindow() {
    if (!notifWin || notifWin.isDestroyed()) return
    const { width, height } = screen.getPrimaryDisplay().workAreaSize
    notifWin.setPosition(
        Math.round((width - WINDOW_WIDTH) / 2),
        height - WINDOW_HEIGHT - 32
    )
}

export function showNotification({ title, message = '', icon = '✦', duration = NOTIFICATION_DURATION }) {
    clearTimeout(idleTimer)
    idleTimer = null
    if (!notifWin || notifWin.isDestroyed()) createNotificationWindow()
    // Still loading: the newest message is the one shown when it's up.
    if (!loaded) {
        pending = { title, message, icon, duration }
        return
    }

    _sendNotification({ title, message, icon, duration })
}

function _sendNotification({ title, message, icon, duration }) {
    if (hideTimer) {
        clearTimeout(hideTimer)
        hideTimer = null
    }

    notifWin.webContents.send('notify', {
        title, message, icon, duration,
        isReset: notifWin.isVisible(),
        theme: resolvedTheme(),
    })
    notifWin.showInactive()

    hideTimer = setTimeout(() => {
        if (!notifWin || notifWin.isDestroyed()) return
        notifWin.webContents.send('notify-hide')

        setTimeout(() => {
            if (!notifWin || notifWin.isDestroyed()) return
            // Another toast arrived while this one was fading out.
            if (hideTimer) return
            notifWin.hide()
            clearTimeout(idleTimer)
            idleTimer = setTimeout(destroyNotificationWindow, IDLE_MS)
        }, 400)

        hideTimer = null
    }, duration)
}

export function destroyNotificationWindow() {
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = null
    clearTimeout(idleTimer)
    idleTimer = null
    pending = null
    if (notifWin && !notifWin.isDestroyed()) notifWin.destroy()
    notifWin = null
}