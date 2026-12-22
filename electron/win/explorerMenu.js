import { execFile } from "child_process";

// One verb on every file and one on every folder, for the signed-in user only
// (HKCU), so no administrator rights are needed and nothing is left behind for
// other accounts. On Windows 11 these sit under "Show more options".
const KEYS = [
    "HKCU\\Software\\Classes\\*\\shell\\AskVoltAI",
    "HKCU\\Software\\Classes\\Directory\\shell\\AskVoltAI",
];
const LABEL = "Ask AI";

const reg = (args) => new Promise(resolve => {
    execFile("reg.exe", args, { windowsHide: true }, err => resolve(!err));
});

/**
 * Adds or removes "Ask AI" in Explorer's right-click menu. `command` is
 * the program and any fixed arguments that start Volt; the clicked path is
 * appended as one `--ask-ai=<path>` argument. One token, because Chromium
 * moves switches ahead of plain arguments, which would part a flag from a
 * path that followed it.
 */
export async function setExplorerMenu(enabled, command = []) {
    if (!enabled) {
        // Deleting a key that isn't there fails, which is the outcome wanted.
        await Promise.all(KEYS.map(key => reg(["delete", key, "/f"])));
        return true;
    }
    const [program, ...fixed] = command;
    if (!program) return false;
    const line = [program, ...fixed, "--ask-ai=%1"].map(part => `"${part}"`).join(" ");
    let ok = true;
    for (const key of KEYS) {
        ok = await reg(["add", key, "/ve", "/d", LABEL, "/f"]) && ok;
        ok = await reg(["add", key, "/v", "Icon", "/d", `"${program}",0`, "/f"]) && ok;
        ok = await reg(["add", `${key}\\command`, "/ve", "/d", line, "/f"]) && ok;
    }
    return ok;
}
