import { app, clipboard, ClipboardItem, nativeImage, safeStorage } from "electron";
import crypto from "crypto";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { EventEmitter } from "events";
import { fileURLToPath } from "url";
import { clipboardSequence, copyFilesToClipboard } from "../platform.js";

const POLL_MS = 500;
const MAX_ENTRIES = 200;            // unpinned; pinned ones are kept on top of this
const MAX_IMAGES = 30;              // unpinned images, the heavy ones
const MAX_TEXT_LENGTH = 200_000;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_FILES = 200;              // paths remembered from one copy
// A copy isn't always finished when Windows first reports it: the app may
// still be adding formats, or holding the clipboard open. Look again a few
// times before deciding there was nothing to keep.
const EMPTY_RETRIES = 4;
// Shown as pictures in the list and preview when a copied file is one.
const IMAGE_FILE = /\.(png|jpe?g|gif|bmp|webp|ico)$/i;
const MAX_PREVIEW_FILE_BYTES = 20 * 1024 * 1024;
const PREVIEW_LENGTH = 400;
const SAVE_DELAY_MS = 800;
// After Volt itself writes to the clipboard, the change it causes isn't news.
const OWN_WRITE_MS = 1500;

// How apps mark what they copy as not for clipboard managers. Password
// managers set these beside every secret; Windows' own history honours them.
const rawFormat = (name) => `electron application/osclipboard;format="${name}"`;
const PRIVATE_MARKERS = ["ExcludeClipboardContentFromMonitorProcessing", "Clipboard Viewer Ignore"].map(rawFormat);
const HISTORY_OPT_OUT = rawFormat("CanIncludeInClipboardHistory");   // present with a zero means "leave me out"

const sha1 = (data) => crypto.createHash("sha1").update(data).digest("hex");

/**
 * Remembers what gets copied: text, images and files, newest first.
 *
 * Text is kept encrypted on disk (Windows DPAPI, through safeStorage), since a
 * clipboard sees passwords and tokens that were never meant to be written
 * down. Images are saved as ordinary PNG files beside it. If encryption isn't
 * available, the history simply lives in memory until Volt closes.
 *
 * Emits "change" whenever the list changes.
 */
export class ClipboardHistory extends EventEmitter {
    entries = [];
    timer = null;
    busy = false;
    lastSequence = null;
    retriesLeft = 0;
    retry = false;
    lastText = "";
    ownWriteUntil = 0;
    saveTimer = null;
    thumbnails = new Map();

    constructor() {
        super();
        this.dir = path.join(app.getPath("userData"), "clipboard");
        this.file = path.join(this.dir, "history.bin");
    }

    // ── lifecycle ────────────────────────────────────────────────────────────

    load() {
        try {
            if (!safeStorage.isEncryptionAvailable()) return;
            const saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(this.file)));
            if (Array.isArray(saved)) {
                this.entries = saved.filter(e => e?.id && (
                    e.kind === "text" ? typeof e.text === "string"
                        : e.kind === "files" ? Array.isArray(e.paths) && e.paths.length > 0
                            : e.kind === "image"));
            }
        } catch { /* no history yet, or one that can't be read: start empty */ }
    }

    async start() {
        if (this.timer) return;
        // Whatever is on the clipboard now was copied before anyone asked for
        // a history, so it's the starting point rather than the first entry.
        this.lastSequence = await clipboardSequence();
        try { this.lastText = await clipboard.readText(); } catch { /* clipboard busy */ }
        this.timer = setInterval(() => this.tick(), POLL_MS);
    }

    stop() {
        clearInterval(this.timer);
        this.timer = null;
    }

    get running() {
        return !!this.timer;
    }

    /** Lets the next `ms` of clipboard changes pass unrecorded: they're Volt's own. */
    ignoreFor(ms) {
        this.ownWriteUntil = Math.max(this.ownWriteUntil, Date.now() + ms);
    }

    // ── watching ─────────────────────────────────────────────────────────────

    async tick() {
        if (this.busy) return;
        this.busy = true;
        try {
            const sequence = await clipboardSequence();
            if (sequence !== null) {
                if (sequence === this.lastSequence && !this.retry) return;
                // The helper only just came up: this is where counting starts,
                // not a copy that happened.
                const first = this.lastSequence === null;
                if (sequence !== this.lastSequence) this.retriesLeft = EMPTY_RETRIES;
                this.lastSequence = sequence;
                this.retry = false;
                if (first) {
                    this.lastText = await clipboard.readText();
                    return;
                }
            }
            // No counter (the helper isn't running): fall back to comparing
            // text, which is cheap. Images need the counter to be affordable.
            const found = await this.capture(sequence === null);
            if (!found && sequence !== null && this.retriesLeft-- > 0) this.retry = true;
        } catch (err) {
            // Another app holding the clipboard open; the next tick tries again.
            console.warn("Clipboard read failed:", err?.message ?? err);
        } finally {
            this.busy = false;
        }
    }

    async isPrivate() {
        for (const marker of PRIVATE_MARKERS) {
            if (await clipboard.has(marker)) return true;
        }
        if (await clipboard.has(HISTORY_OPT_OUT)) {
            const [item] = await clipboard.read();
            const value = Buffer.from(await (await item.getType(HISTORY_OPT_OUT)).arrayBuffer());
            if (value.length >= 4 && value.readUInt32LE(0) === 0) return true;
        }
        return false;
    }

    /** True once the clipboard's contents were recognised, kept or not. */
    async capture(textOnly) {
        const ours = Date.now() < this.ownWriteUntil;
        const text = await clipboard.readText();
        if (text) {
            const same = text === this.lastText;
            this.lastText = text;
            // Without the counter there's no telling a second copy of the
            // same text from no copy at all.
            if (ours || (textOnly && same)) return true;
            if (!text.trim() || text.length > MAX_TEXT_LENGTH) return true;
            if (await this.isPrivate()) return true;
            this.addText(text);
            return true;
        }
        this.lastText = "";
        if (ours || textOnly) return true;

        const [item] = await clipboard.read();
        const types = item?.types ?? [];
        // A picture copied from a viewer comes as both the picture and its
        // file; the picture is what was looked at.
        if (types.includes("image/png")) {
            if (await this.isPrivate()) return true;
            const blob = await item.getType("image/png");
            if (!blob.size || blob.size > MAX_IMAGE_BYTES) return true;
            await this.addImage(Buffer.from(await blob.arrayBuffer()));
            return true;
        }
        // Files copied in Explorer arrive as a list of file:// addresses.
        if (types.includes("text/uri-list")) {
            const list = Buffer.from(await (await item.getType("text/uri-list")).arrayBuffer()).toString("utf8");
            const paths = [];
            for (const line of list.split(/\r?\n/)) {
                if (!/^file:/i.test(line.trim())) continue;
                try { paths.push(fileURLToPath(line.trim())); } catch { /* not a local file */ }
            }
            if (paths.length) this.addFiles(paths.slice(0, MAX_FILES));
            return true;
        }
        return false;
    }

    // ── the list ─────────────────────────────────────────────────────────────

    /** Puts `entry` first; a copy of something already here just moves it up. */
    promote(entry) {
        this.entries = [entry, ...this.entries.filter(e => e !== entry)];
        this.trim();
        this.changed();
    }

    addText(text) {
        const existing = this.entries.find(e => e.kind === "text" && e.text === text);
        if (existing) existing.at = Date.now();
        this.promote(existing ?? { id: crypto.randomUUID(), kind: "text", text, at: Date.now(), pinned: false });
    }

    addFiles(paths) {
        const key = paths.join("\n").toLowerCase();
        const existing = this.entries.find(e => e.kind === "files" && e.paths.join("\n").toLowerCase() === key);
        if (existing) existing.at = Date.now();
        this.promote(existing ?? { id: crypto.randomUUID(), kind: "files", paths, at: Date.now(), pinned: false });
    }

    async addImage(png) {
        const hash = sha1(png);
        const existing = this.entries.find(e => e.kind === "image" && e.hash === hash);
        if (existing) {
            existing.at = Date.now();
            this.promote(existing);
            return;
        }
        const image = nativeImage.createFromBuffer(png);
        if (image.isEmpty()) return;
        const { width, height } = image.getSize();
        const entry = { id: crypto.randomUUID(), kind: "image", hash, width, height, bytes: png.length, at: Date.now(), pinned: false };
        await fsp.mkdir(this.dir, { recursive: true });
        await fsp.writeFile(this.imagePath(entry.id), png);
        this.thumbnails.set(entry.id, thumbnailOf(image));
        this.promote(entry);
    }

    imagePath(id) {
        return path.join(this.dir, `${id}.png`);
    }

    /** Drops the oldest unpinned entries past the limits, and their image files. */
    trim() {
        let unpinned = 0;
        let images = 0;
        const kept = [];
        for (const entry of this.entries) {
            if (!entry.pinned) {
                unpinned++;
                if (entry.kind === "image") images++;
                if (unpinned > MAX_ENTRIES || (entry.kind === "image" && images > MAX_IMAGES)) {
                    this.forget(entry);
                    continue;
                }
            }
            kept.push(entry);
        }
        this.entries = kept;
    }

    forget(entry) {
        this.thumbnails.delete(entry.id);
        if (entry.kind === "image") fsp.unlink(this.imagePath(entry.id)).catch(() => {});
    }

    changed() {
        this.emit("change");
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => this.save(), SAVE_DELAY_MS);
    }

    /** Writes a pending change now, for when the app is about to close. */
    flush() {
        if (this.saveTimer) this.save();
    }

    save() {
        clearTimeout(this.saveTimer);
        this.saveTimer = null;
        try {
            if (!safeStorage.isEncryptionAvailable()) return;
            fs.mkdirSync(this.dir, { recursive: true });
            const sealed = safeStorage.encryptString(JSON.stringify(this.entries));
            // Written beside and swapped in, so quitting mid-write can't leave half a file.
            fs.writeFileSync(`${this.file}.tmp`, sealed);
            fs.renameSync(`${this.file}.tmp`, this.file);
        } catch (err) {
            console.warn("Could not save clipboard history:", err?.message ?? err);
        }
    }

    // ── what the window asks for ─────────────────────────────────────────────

    /** The list for the view, pinned first. Text is cut to a preview; `detail` has the rest. */
    list(query = "") {
        const wanted = String(query ?? "").trim().toLowerCase();
        const matches = (entry) => {
            if (!wanted) return true;
            if (entry.kind === "text") return entry.text.toLowerCase().includes(wanted);
            if (entry.kind === "files") return entry.paths.some(p => p.toLowerCase().includes(wanted));
            return "image picture screenshot".includes(wanted);
        };
        const rows = [];
        for (const entry of this.entries) {
            if (!matches(entry)) continue;
            const base = { id: entry.id, kind: entry.kind, at: entry.at, pinned: entry.pinned };
            if (entry.kind === "text") rows.push({ ...base, preview: entry.text.slice(0, PREVIEW_LENGTH), length: entry.text.length });
            else if (entry.kind === "files") rows.push({ ...base, paths: entry.paths, thumbnail: this.thumbnail(entry) });
            else rows.push({ ...base, width: entry.width, height: entry.height, bytes: entry.bytes, thumbnail: this.thumbnail(entry) });
        }
        // Stable: pinned entries keep their own newest-first order.
        return rows.sort((a, b) => Number(b.pinned) - Number(a.pinned));
    }

    /** The picture a copied file is, when it is one, and the only one copied. */
    pictureFile(entry) {
        return entry.kind === "files" && entry.paths.length === 1 && IMAGE_FILE.test(entry.paths[0]) ? entry.paths[0] : null;
    }

    thumbnail(entry) {
        if (!this.thumbnails.has(entry.id)) {
            const source = entry.kind === "image" ? this.imagePath(entry.id) : this.pictureFile(entry);
            let url = null;
            try { if (source) url = thumbnailOf(nativeImage.createFromPath(source)); } catch { /* file gone */ }
            this.thumbnails.set(entry.id, url);
        }
        return this.thumbnails.get(entry.id);
    }

    /** The whole of one entry: all of its text, or its image as a data URL. */
    async detail(id) {
        const entry = this.entries.find(e => e.id === id);
        if (!entry) return null;
        if (entry.kind === "text") return { id, kind: "text", text: entry.text };
        if (entry.kind === "files") {
            let image = null;
            const picture = this.pictureFile(entry);
            try {
                if (picture && (await fsp.stat(picture)).size <= MAX_PREVIEW_FILE_BYTES) {
                    // Through nativeImage, so every format it reads becomes a PNG the window can show.
                    const decoded = nativeImage.createFromPath(picture);
                    if (!decoded.isEmpty()) image = decoded.toDataURL();
                }
            } catch { /* moved or deleted since it was copied */ }
            return { id, kind: "files", paths: entry.paths, image };
        }
        try {
            const png = await fsp.readFile(this.imagePath(id));
            return { id, kind: "image", image: `data:image/png;base64,${png.toString("base64")}` };
        } catch {
            return { id, kind: "image", image: null };
        }
    }

    /** Puts an entry back on the clipboard. False if it no longer exists. */
    async copy(id) {
        const entry = this.entries.find(e => e.id === id);
        if (!entry) return false;
        this.ownWriteUntil = Date.now() + OWN_WRITE_MS;
        if (entry.kind === "text") {
            await clipboard.writeText(entry.text);
        } else if (entry.kind === "files") {
            if (!await copyFilesToClipboard(entry.paths)) return false;
        } else {
            const png = await fsp.readFile(this.imagePath(id));
            await clipboard.write([new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) })]);
        }
        entry.at = Date.now();
        this.promote(entry);
        return true;
    }

    remove(id) {
        const entry = this.entries.find(e => e.id === id);
        if (!entry) return;
        this.forget(entry);
        this.entries = this.entries.filter(e => e !== entry);
        this.changed();
    }

    setPinned(id, pinned) {
        const entry = this.entries.find(e => e.id === id);
        if (!entry) return;
        entry.pinned = !!pinned;
        this.trim();
        this.changed();
    }

    /** Forgets everything that isn't pinned; with `everything`, those too. */
    clear(everything = false) {
        const kept = everything ? [] : this.entries.filter(e => e.pinned);
        for (const entry of this.entries) if (!kept.includes(entry)) this.forget(entry);
        this.entries = kept;
        this.changed();
    }
}

function thumbnailOf(image) {
    if (image.isEmpty()) return null;
    const { width, height } = image.getSize();
    // Small enough to send with every list, sharp enough for a row at 2x.
    const scale = Math.min(1, 96 / height, 320 / width);
    const small = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: "good" }) : image;
    return small.toDataURL();
}
