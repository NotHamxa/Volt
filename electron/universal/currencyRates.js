import Store from "electron-store";

// A free daily feed with no key and no account. The request carries nothing
// about the user or the query: it is the same URL for everyone, and the
// conversion itself happens here. The second address is the feed's own
// fallback for when the CDN is unreachable.
const SOURCES = [
    "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json",
    "https://latest.currency-api.pages.dev/v1/currencies/usd.min.json",
];
const STORE_KEY = "currencyRates";
const FRESH_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

// Constructed on first use, like usage.js, so this stays importable from plain node.
let _store = null;
const store = () => (_store ??= new Store());

/** { date, fetchedAt, rates: { usd: 1, eur: 0.93, … } }, units of each per US dollar. */
let memory = null;
let pending = null;

const isRates = (value) =>
    !!value && typeof value === "object" && typeof value.usd === "number" && Object.keys(value).length > 20;

function readStored() {
    try {
        const saved = store().get(STORE_KEY);
        return isRates(saved?.rates) ? saved : null;
    } catch {
        return null;
    }
}

async function refresh() {
    for (const url of SOURCES) {
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
            if (!response.ok) continue;
            const body = await response.json();
            if (!isRates(body?.usd)) continue;
            const rates = {};
            for (const [code, rate] of Object.entries(body.usd)) {
                if (typeof rate === "number" && rate > 0) rates[code.toLowerCase()] = rate;
            }
            memory = { date: String(body.date ?? ""), fetchedAt: Date.now(), rates };
            try { store().set(STORE_KEY, memory); } catch { /* still usable for this run */ }
            return memory;
        } catch { /* try the next address */ }
    }
    return null;
}

/**
 * Exchange rates, or null when there are none to be had. Rates from an
 * earlier day are returned straight away while newer ones are fetched for
 * next time; only a machine that has never had any waits, and then only
 * `waitMs`, since the search box is waiting too.
 */
export async function getRates(waitMs = 1500) {
    memory ??= readStored();
    if (memory && Date.now() - memory.fetchedAt < FRESH_MS) return memory;
    pending ??= refresh().finally(() => { pending = null; });
    if (memory) return memory;
    return Promise.race([pending, new Promise(resolve => setTimeout(() => resolve(null), waitMs))]);
}
