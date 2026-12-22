// electron-builder hook: bundle the main process before anything is packed,
// so a build can never ship a stale bundle, or none.
const path = require("path");
const { pathToFileURL } = require("url");

exports.default = async function beforePack() {
    await import(pathToFileURL(path.join(__dirname, "bundleMain.mjs")).href);
};
