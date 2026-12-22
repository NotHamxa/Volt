import { SearchQueryT } from "@/interfaces/searchQuery.ts";

/** Results in score order, strongest match first, regardless of type. */
export interface ProcessedQueryResult {
    results: SearchQueryT[];
}

type Search = { key: string; promise: Promise<ProcessedQueryResult | null> };

// One search in flight and at most one waiting; a newer query replaces the
// waiting one, whose caller gets null.
let inFlight: Search | null = null;
let queued: (Search & { run: () => void; cancel: () => void }) | null = null;

function send(query: string): Promise<ProcessedQueryResult | null> {
    const promise: Promise<ProcessedQueryResult | null> = Promise.resolve()
        .then(() => window.electron.searchQuery(query))
        .catch(() => null)
        .finally(() => {
            if (inFlight?.promise === promise) inFlight = null;
            const next = queued;
            queued = null;
            next?.run();
        });
    inFlight = { key: query, promise };
    return promise;
}

/**
 * Results for `query`, or null if the search failed or a newer one replaced
 * it before it was sent. Asking for a search that's already in flight or
 * waiting shares it rather than replacing it, Enter on a stale list asks
 * for exactly what the debounce is about to.
 */
export function getQueryData(query: string): Promise<ProcessedQueryResult | null> {
    if (inFlight?.key === query) return inFlight.promise;
    if (queued?.key === query) return queued.promise;
    if (!inFlight) return send(query);

    queued?.cancel();
    let resolve!: (result: ProcessedQueryResult | null) => void;
    const promise = new Promise<ProcessedQueryResult | null>(r => { resolve = r; });
    queued = {
        key: query,
        promise,
        run: () => { send(query).then(resolve); },
        cancel: () => resolve(null),
    };
    return promise;
}

export function getNameFromPath(path: string): string {
    const lastSlashIndex = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return lastSlashIndex === -1 ? path : path.substring(lastSlashIndex + 1);
}
