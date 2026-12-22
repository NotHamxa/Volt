import { registerElectronIpc } from "./electron.ipc.js";
import { registerFilesIpc } from "./files.ipc.js";
import { registerAppsIpc } from "./apps.ipc.js";
import { registerStoreIpc } from "./store.ipc.js";
import { registerAiIpc } from "./ai.ipc.js";
import { registerClipboardIpc } from "./clipboard.ipc.js";
import { registerSnippetsIpc } from "./snippets.ipc.js";
import { registerControlsIpc } from "./controls.ipc.js";
import { registerOcrIpc } from "./ocr.ipc.js";

export function registerIpc(deps) {
    registerElectronIpc(deps);
    registerFilesIpc(deps);
    registerAppsIpc(deps);
    registerStoreIpc(deps);
    registerAiIpc(deps);
    registerClipboardIpc(deps);
    registerSnippetsIpc(deps);
    registerControlsIpc(deps);
    registerOcrIpc(deps);
}
