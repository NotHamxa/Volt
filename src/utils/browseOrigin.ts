/**
 * The search that was on screen when a folder was opened in the browser, so
 * Escape can put it back rather than dropping you at an empty home screen.
 * Module scope: it's written by the results list and read by the app shell's
 * key handler, which is installed once and can't see either one's state.
 */
let origin = "";

export function setBrowseOrigin(query: string) {
    origin = query;
}

/** The remembered search, forgotten once read: it belongs to one visit. */
export function takeBrowseOrigin(): string {
    const taken = origin;
    origin = "";
    return taken;
}
