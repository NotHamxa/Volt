import { randomUUID } from "node:crypto";

const STORE_KEY = "snippets";
const MAX_SNIPPETS = 500;
const MAX_NAME_LENGTH = 80;
const MAX_TEXT_LENGTH = 20_000;

/**
 * Saved pieces of text: an address, bank details, a reply you send often.
 * Kept in the store as [{ id, name, text }], in the order they were made.
 */
export function readSnippets(store) {
    const saved = store.get(STORE_KEY);
    if (!Array.isArray(saved)) return [];
    return saved.filter(s => s && typeof s.id === "string" && typeof s.name === "string" && typeof s.text === "string");
}

/** Adds a snippet, or replaces the one with the same id. Null if it has no name or no text. */
export function saveSnippet(store, raw) {
    const name = String(raw?.name ?? "").trim().slice(0, MAX_NAME_LENGTH);
    const text = String(raw?.text ?? "").replace(/\r\n/g, "\n").slice(0, MAX_TEXT_LENGTH);
    if (!name || !text.trim()) return null;
    const snippets = readSnippets(store);
    const existing = typeof raw?.id === "string" ? snippets.findIndex(s => s.id === raw.id) : -1;
    const snippet = { id: existing === -1 ? randomUUID() : raw.id, name, text };
    if (existing === -1) {
        if (snippets.length >= MAX_SNIPPETS) return null;
        snippets.push(snippet);
    } else {
        snippets[existing] = snippet;
    }
    store.set(STORE_KEY, snippets);
    return snippet;
}

export function removeSnippet(store, id) {
    store.set(STORE_KEY, readSnippets(store).filter(s => s.id !== id));
}
