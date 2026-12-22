// electron-builder hook: trims parts of Electron that Volt never uses from
// the packed app, before it goes into the installer.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

// WebGPU's shader compiler, and the software Vulkan renderer WebGL falls back
// to on a machine with no usable graphics card. Volt draws with neither, and
// Chromium looks for each only when one is asked for.
const UNUSED = [
    "dxcompiler.dll",
    "dxil.dll",
    "vk_swiftshader.dll",
    "vk_swiftshader_icd.json",
    "vulkan-1.dll",
];

exports.default = async function afterPack(context) {
    if (context.electronPlatformName !== "win32") return;
    const dir = context.appOutDir;
    let saved = 0;
    for (const name of UNUSED) {
        const file = path.join(dir, name);
        if (!fs.existsSync(file)) continue;
        saved += fs.statSync(file).size;
        fs.rmSync(file);
    }
    // Chromium's licence notices have to ship, but nothing reads them in
    // place: 19 MB of HTML, kept as a 2 MB archive.
    const licences = path.join(dir, "LICENSES.chromium.html");
    if (fs.existsSync(licences)) {
        const packed = zlib.gzipSync(fs.readFileSync(licences), { level: 9 });
        fs.writeFileSync(`${licences}.gz`, packed);
        saved += fs.statSync(licences).size - packed.length;
        fs.rmSync(licences);
    }
    // Electron 45 finds its crash helper by the program's own name
    // (Volt.exe looks for Volt_wer.dll), and the packager copies it across
    // under the name it had beside electron.exe.
    const crashHelper = path.join(dir, "electron_wer.dll");
    if (fs.existsSync(crashHelper)) {
        fs.renameSync(crashHelper, path.join(dir, `${context.packager.appInfo.productFilename}_wer.dll`));
    }
    console.log(`  • trimmed unused Electron files  saved=${(saved / 1048576).toFixed(1)} MB`);
};
