import { ipcMain } from "electron";
import { readSnippets, removeSnippet, saveSnippet } from "../universal/snippets.js";
import { registerSnippetCard, showSnippetCard } from "../universal/snippetCard.js";

export function registerSnippetsIpc({ store, hideMainWindow }) {
    registerSnippetCard();

    ipcMain.handle("snippets-list", () => readSnippets(store));
    ipcMain.handle("snippets-save", (_, snippet) => saveSnippet(store, snippet));
    ipcMain.handle("snippets-remove", (_, id) => {
        removeSnippet(store, id);
        return readSnippets(store);
    });
    // Opens the card and gets Volt out of its way. Looked up by id, so the
    // card shows the saved text, not whatever the window says it is.
    ipcMain.handle("snippets-show", (_, id) => {
        const snippet = readSnippets(store).find(s => s.id === id);
        if (!snippet) return false;
        showSnippetCard(snippet);
        hideMainWindow();
        return true;
    });
}
