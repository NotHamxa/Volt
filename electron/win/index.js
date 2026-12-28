// ─────────────────────────────────────────────────────────────────────────────
// Windows platform implementation.
//
// This barrel is the full contract of platform-specific operations that the
// universal code (electron/universal, electron/ipc, electron/main.js) depends
// on. Everything is reached through electron/platform.js, never imported from
// here directly. To port Volt to another OS, create a sibling folder (e.g.
// electron/linux) that exports this exact same set of names, then point
// electron/platform.js at it.
// ─────────────────────────────────────────────────────────────────────────────

// App catalog: enumerate installed apps + cache their icons.
export { appWatchPaths, packageWatchPath } from "./apps/enumerate.js";
export { loadAppData, revalidateAppIcons } from "./appCatalog.js";

// Launching apps and fetching their icons on demand.
export { launchApp } from "./apps/launchApp.js";
export { getAppLogo } from "./apps/appLogo.js";
export { getUwpAppIcon } from "./apps/uwpAppLogo.js";
export { getSteamGameIcon } from "./apps/steam.js";
export { registerIconScheme, handleIconProtocol, appLogoUrls, ICON_SCHEME } from "./apps/iconProtocol.js";

// Running scripts: a saved command's, and a line typed with !cmd.
export { executeCommand } from "./runCommand.js";
export { executeUserCommand } from "./cmd.js";

// The built-in system commands (shut down, lock, empty the bin…). The list of
// them is universal/systemCommands.js; a platform supplies:
//   systemActions            action id → function that does it. Leave one
//                            out and that command isn't offered here.
//   systemCommandWording     its own name, description or toast for any of them
//   platformSystemCommands   commands only this platform has, in the same shape
//   scriptCommands           built-ins that are scripts, run by executeCommand
export { systemActions, systemCommandWording, platformSystemCommands, scriptCommands } from "./systemCommands.js";

// File-level OS integrations.
export { openFileWith } from "./openFileWith.js";
export { copyFileToClipboard, copyFilesToClipboard } from "./clipboard.js";
export { setExplorerMenu } from "./explorerMenu.js";
export { recognizeText } from "./ocr.js";

// A picture of part of the screen, and putting one of Volt's windows in front.
export { captureScreenRect as captureScreen, forceForeground as bringToFront } from "./native.js";

// Volume, screen brightness and the media keys.
export { getVolume, setVolume, toggleMute, getBrightness, setBrightness, pressMediaKey } from "./systemControls.js";

// Foreground-window tracking (restore focus to the previous app when Volt hides).
export {
    setOwnWindowHandle,
    captureForegroundWindow,
    foreignForegroundWindow,
    restoreForegroundWindow,
    clipboardSequence,
    pasteIntoForeground,
    copySelectionInForeground,
    foregroundProcess,
} from "./windowFocus.js";
