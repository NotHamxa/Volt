import { execFile } from "child_process";

// Windows' own text recognition (Windows.Media.Ocr, the same API PowerToys'
// Text Extractor uses), reached through PowerShell because it is a WinRT API. It works
// offline and answers in about half a second. The image's path travels in the
// environment, never in the script text.
const SCRIPT = [
    "$ErrorActionPreference = \"Stop\"",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
    "$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]",
    "$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]",
    "$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]",
    "$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {",
    "    $_.Name -eq \"AsTask\" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'",
    "} | Select-Object -First 1",
    "function Await($operation, $type) {",
    "    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))",
    "    $task.Wait(-1) | Out-Null",
    "    $task.Result",
    "}",
    "$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:VOLT_OCR_IMAGE)) ([Windows.Storage.StorageFile])",
    "$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])",
    "$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])",
    "$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])",
    "$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()",
    "if (-not $engine) { Write-Output \"VOLT_OCR_NO_LANGUAGE\"; exit }",
    "$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])",
    "$stream.Dispose()",
    "Write-Output (\"VOLT_OCR_LANGUAGE:\" + $engine.RecognizerLanguage.LanguageTag)",
    "foreach ($line in $result.Lines) { Write-Output (\"VOLT_OCR_LINE:\" + $line.Text) }",
].join("\r\n");

// -EncodedCommand takes the script as base64 UTF-16, so nothing in it needs
// quoting for the command line, and no file has to exist outside the app's archive.
const ENCODED = Buffer.from(SCRIPT, "utf16le").toString("base64");

/**
 * The lines of text in an image file. Resolves { lines } on success, or
 * { lines: [], error } when recognition couldn't run at all (no language
 * pack for it, or PowerShell failed).
 */
export function recognizeText(imagePath) {
    return new Promise(resolve => {
        execFile(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", ENCODED],
            { env: { ...process.env, VOLT_OCR_IMAGE: imagePath }, windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024 },
            (err, stdout) => {
                const output = String(stdout ?? "");
                if (output.includes("VOLT_OCR_NO_LANGUAGE")) {
                    resolve({ lines: [], error: "Windows has no text recognition for your display language. Add one in Settings, under Time & language, Language & region." });
                    return;
                }
                if (err && !output.includes("VOLT_OCR_LANGUAGE:")) {
                    resolve({ lines: [], error: "Windows couldn't read that image." });
                    return;
                }
                const lines = output.split(/\r?\n/)
                    .filter(line => line.startsWith("VOLT_OCR_LINE:"))
                    .map(line => line.slice("VOLT_OCR_LINE:".length).trimEnd())
                    .filter(Boolean);
                resolve({ lines });
            },
        );
    });
}
