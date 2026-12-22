import { ipcMain } from "electron";
import { getBrightness, getVolume, pressMediaKey, setBrightness, setVolume, toggleMute } from "../platform.js";

/**
 * Volume, brightness and the media keys, for the control rows in search.
 * A level always comes back as { level, muted?, supported }: `supported` is
 * false where Windows can't do it (no sound device, an external monitor).
 */
export function registerControlsIpc({ hideMainWindow }) {
    const volumeState = (state) => (state ? { ...state, supported: true } : { level: 0, muted: false, supported: false });
    const brightnessState = (level) => (level === null ? { level: 0, supported: false } : { level, supported: true });

    ipcMain.handle("controls-get", async (_, kind) => (kind === "brightness"
        ? brightnessState(await getBrightness())
        : volumeState(await getVolume())));

    ipcMain.handle("controls-set", async (_, kind, level) => (kind === "brightness"
        ? brightnessState(await setBrightness(level))
        : volumeState(await setVolume(level))));

    ipcMain.handle("controls-toggle-mute", async () => volumeState(await toggleMute()));

    // A key press for whatever is playing; Volt has nothing more to show for it.
    ipcMain.handle("controls-media", (_, key) => {
        const pressed = pressMediaKey(key);
        if (pressed) hideMainWindow();
        return pressed;
    });
}
