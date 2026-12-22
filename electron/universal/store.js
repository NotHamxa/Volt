import { app } from "electron";
import fs from "fs";
import path from "path";

// Settings live in one JSON file, config.json in the profile folder, in the
// layout electron-store wrote, so an existing profile reads as it always did.
//
// The file is read once and kept in memory: a get() costs nothing, where it
// used to re-read and re-parse the whole file, and a burst of set() calls is
// written out together a moment later instead of once each.
const WRITE_DELAY_MS = 150;
const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/** "a.b" is b inside a; "a\.b" is one key with a dot in it. */
function segments(key) {
    const parts = String(key).split(/(?<!\\)\./).map(part => part.replace(/\\\./g, "."));
    if (parts.some(part => UNSAFE_KEYS.has(part))) throw new TypeError(`Unsafe settings key: ${key}`);
    return parts;
}

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

// What a value would be after a round trip through the file, so nothing a
// caller keeps hold of can change what is stored, or the other way round.
const detached = (value) => (typeof value === "object" && value !== null ? JSON.parse(JSON.stringify(value)) : value);

let shared = null;

export default class Store {
    constructor() {
        // Every `new Store()` is the same store: one copy in memory, one writer.
        if (shared) return shared;
        shared = this;
        this.path = path.join(app.getPath("userData"), "config.json");
        this.data = this.read();
        this.timer = null;
        this.dirty = false;
        const flush = () => this.flush();
        app.on("will-quit", flush);
        // app.exit() skips will-quit.
        process.on("exit", flush);
    }

    read() {
        let text;
        try {
            text = fs.readFileSync(this.path, "utf8");
        } catch {
            return {};   // a first run
        }
        try {
            const parsed = JSON.parse(text);
            if (isPlainObject(parsed)) return parsed;
        } catch { /* handled below */ }
        // Unreadable: start clean rather than refuse to open, but keep what
        // was there in case it can be rescued by hand.
        try { fs.renameSync(this.path, `${this.path}.corrupt`); } catch { /* leave it */ }
        return {};
    }

    get(key, fallback) {
        let value = this.data;
        for (const part of segments(key)) {
            if (!isPlainObject(value) || !Object.hasOwn(value, part)) return fallback;
            value = value[part];
        }
        return value === undefined ? fallback : detached(value);
    }

    has(key) {
        let value = this.data;
        for (const part of segments(key)) {
            if (!isPlainObject(value) || !Object.hasOwn(value, part)) return false;
            value = value[part];
        }
        return true;
    }

    /** set("key", value), or set({ key: value, ... }) for several at once. */
    set(key, value) {
        if (isPlainObject(key)) {
            for (const [each, eachValue] of Object.entries(key)) this.assign(each, eachValue);
        } else {
            this.assign(key, value);
        }
        this.changed();
    }

    assign(key, value) {
        if (typeof key !== "string" || !key) throw new TypeError("A settings key must be a non-empty string.");
        if (value === undefined) throw new TypeError("Use delete() to clear a setting.");
        const parts = segments(key);
        let at = this.data;
        for (const part of parts.slice(0, -1)) {
            if (!isPlainObject(at[part]) || !Object.hasOwn(at, part)) at[part] = {};
            at = at[part];
        }
        at[parts.at(-1)] = detached(value);
    }

    delete(key) {
        const parts = segments(key);
        let at = this.data;
        for (const part of parts.slice(0, -1)) {
            if (!isPlainObject(at) || !Object.hasOwn(at, part)) return;
            at = at[part];
        }
        if (!isPlainObject(at) || !Object.hasOwn(at, parts.at(-1))) return;
        delete at[parts.at(-1)];
        this.changed();
    }

    /** Everything, written at once: what follows a clear is usually an exit. */
    clear() {
        this.data = {};
        this.dirty = true;
        this.flush();
    }

    get store() {
        return detached(this.data);
    }

    get size() {
        return Object.keys(this.data).length;
    }

    changed() {
        this.dirty = true;
        this.timer ??= setTimeout(() => this.flush(), WRITE_DELAY_MS);
    }

    /** Writes pending changes now. Safe to call at any time, including on the way out. */
    flush() {
        clearTimeout(this.timer);
        this.timer = null;
        if (!this.dirty) return;
        this.dirty = false;
        const text = JSON.stringify(this.data, null, "\t");
        // Written beside the file and moved over it, so a crash halfway
        // leaves the old settings, not half of the new ones.
        const temp = `${this.path}.${process.pid}.tmp`;
        try {
            fs.mkdirSync(path.dirname(this.path), { recursive: true });
            fs.writeFileSync(temp, text);
            fs.renameSync(temp, this.path);
        } catch {
            // Something holds the file open (a scanner, a backup tool):
            // write it in place instead.
            try { fs.writeFileSync(this.path, text); } catch (err) { console.warn("Could not save settings:", err?.message); }
            try { fs.rmSync(temp, { force: true }); } catch { /* nothing to clean */ }
        }
    }
}
