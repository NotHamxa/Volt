import { execFile } from "child_process";

// Puts the actual file (not its path) on the Windows clipboard so it can be
// pasted into Explorer, an upload dialog, or apps like Claude. Uses PowerShell's
// Set-Clipboard -LiteralPath, which places a real file drop on the clipboard.
export function copyFileToClipboard(filePath) {
    if (!filePath) return;
    copyFilesToClipboard([filePath]);
}

/**
 * The same for several files at once. Resolves true once they are on the
 * clipboard, so a paste can be held back until then; false if Windows refused
 * (a file that no longer exists, usually).
 */
export function copyFilesToClipboard(filePaths) {
    const paths = (filePaths ?? []).filter(p => typeof p === "string" && p);
    if (!paths.length) return Promise.resolve(false);
    return new Promise(resolve => {
        execFile(
            "powershell.exe",
            [
                "-NoProfile",
                "-WindowStyle", "Hidden",
                "-Command",
                // The paths travel in an environment variable, never inside the
                // script text: PowerShell ends a quoted string at curly quotes
                // too, so escaping only ' let a file named a’;calc;’.pdf run code.
                // Cast, because Windows PowerShell hands a JSON array back as one
                // object rather than a list of strings.
                "Set-Clipboard -LiteralPath ([string[]](ConvertFrom-Json -InputObject $env:VOLT_CLIPBOARD_PATHS))",
            ],
            { env: { ...process.env, VOLT_CLIPBOARD_PATHS: JSON.stringify(paths) }, windowsHide: true },
            (err) => {
                if (err) console.error("copy-file-clipboard failed:", err);
                resolve(!err);
            }
        );
    });
}
