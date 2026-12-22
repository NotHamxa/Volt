import { useSyncExternalStore } from "react";

/**
 * What arrives for the AI chat from outside the window: the text selected in
 * another app, and pictures of the screen. Held at module scope because the
 * views that produce and consume them are different routes, mounted at
 * different times.
 */

export type SelectedFile = { path: string; name: string; isFolder: boolean };

/**
 * Text, or files: whichever was selected. `files` is absent for text.
 * `loading` is the moment before either is known: Volt is up, and still
 * reading the selection out of the app behind it.
 */
export type CapturedSelection = { text: string; truncated: boolean; files?: SelectedFile[]; loading?: boolean };

let selection: CapturedSelection | null = null;
const selectionListeners = new Set<() => void>();

/** The selection Volt was opened over, or null once the window has been dismissed. */
export function setCapturedSelection(next: CapturedSelection | null) {
    if (selection === next) return;
    selection = next;
    for (const listener of selectionListeners) listener();
}

const subscribeSelection = (listener: () => void) => {
    selectionListeners.add(listener);
    return () => { selectionListeners.delete(listener); };
};

export function useCapturedSelection(): CapturedSelection | null {
    return useSyncExternalStore(subscribeSelection, () => selection);
}

let waitingFiles: File[] = [];
const fileListeners = new Set<() => void>();

/** Queues files for the chat's prompt box. The AI view collects them when it's up. */
export function handFilesToAi(files: File[]) {
    waitingFiles = [...waitingFiles, ...files];
    for (const listener of fileListeners) listener();
}

export function takeAiFiles(): File[] {
    const taken = waitingFiles;
    waitingFiles = [];
    return taken;
}

export function onAiFiles(listener: () => void): () => void {
    fileListeners.add(listener);
    return () => { fileListeners.delete(listener); };
}

/** A question to put to a new chat straight away, with files attached by path. */
export type AiAsk = { prompt: string; files: { path: string; name?: string }[] };

let waitingAsk: AiAsk | null = null;
const askListeners = new Set<() => void>();

export function handAskToAi(ask: AiAsk) {
    waitingAsk = ask;
    for (const listener of askListeners) listener();
}

export function takeAiAsk(): AiAsk | null {
    const taken = waitingAsk;
    waitingAsk = null;
    return taken;
}

export function onAiAsk(listener: () => void): () => void {
    askListeners.add(listener);
    return () => { askListeners.delete(listener); };
}
