import { getRates } from "./currencyRates.js";

/**
 * Answers worked out from the query itself: sums, unit and currency
 * conversions, times in other places, and date arithmetic. Each one becomes a
 * single row at the top of the results, and Enter copies it.
 *
 * Every reader here is strict: it either understands the whole query or says
 * nothing, so an ordinary search ("7-zip", "office 365") never grows a
 * surprise row.
 */

const MAX_QUERY_LENGTH = 80;

/**
 * `name` is what's shown, `detail` how the query was read, `source` the label
 * on the right, and `copy` what Enter puts on the clipboard.
 */
const answer = (kind, name, detail, source, copy = name) => ({ type: "answer", kind, name, path: copy, source, detail });

// ─── numbers ─────────────────────────────────────────────────────────────────

// Twelve significant digits hides floating-point noise (0.1 + 0.2) without
// rounding anything a person would notice.
const tidy = (n) => Number(n.toPrecision(12));

function formatNumber(n, options = { maximumFractionDigits: 10 }) {
    const v = tidy(n);
    if (v !== 0 && (Math.abs(v) >= 1e15 || Math.abs(v) < 1e-7)) return v.toExponential(6).replace(/\.?0+e/, "e");
    return v.toLocaleString("en-US", options);
}

const formatMeasure = (n) => formatNumber(n, { maximumSignificantDigits: 6 });

/** "1,250.5" → 1250.5, or NaN for anything that isn't one plain number. */
function parseAmount(text) {
    const cleaned = String(text).replace(/,/g, "");
    return /^-?(\d+\.?\d*|\.\d+)$/.test(cleaned) ? Number(cleaned) : NaN;
}

// ─── calculator ──────────────────────────────────────────────────────────────

const FUNCTIONS = {
    sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs,
    sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
    ln: Math.log, log: Math.log10, log2: Math.log2, exp: Math.exp,
    round: Math.round, floor: Math.floor, ceil: Math.ceil,
    min: Math.min, max: Math.max, pow: Math.pow,
};
const CONSTANTS = { pi: Math.PI, "π": Math.PI, e: Math.E, tau: 2 * Math.PI };

const NUMBER = /^(?:\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)/i;
// Outside a function call a comma can only be a thousands separator.
const GROUPED_NUMBER = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?/;
const WORD = /^[a-zπ][a-z0-9]*/i;
const SYMBOLS = { "×": "*", "÷": "/", "−": "-", "–": "-" };

function tokenise(text) {
    const tokens = [];
    const inCall = [];   // one entry per open bracket: true when it belongs to a function
    let rest = text;
    while ((rest = rest.trimStart())) {
        const previous = tokens[tokens.length - 1];
        const grouped = !inCall[inCall.length - 1] && rest.match(GROUPED_NUMBER);
        const number = grouped || rest.match(NUMBER);
        if (number) {
            // 0300 is a phone number or a code, never a quantity.
            if (/^0\d/.test(number[0])) return null;
            tokens.push({ type: "num", value: Number(number[0].replace(/,/g, "")) });
            rest = rest.slice(number[0].length);
            continue;
        }
        const word = rest.match(WORD);
        if (word) {
            tokens.push({ type: "word", value: word[0].toLowerCase() });
            rest = rest.slice(word[0].length);
            continue;
        }
        const two = rest.slice(0, 2);
        const symbol = two === "**" ? "^" : SYMBOLS[rest[0]] ?? rest[0];
        if (!"+-*/^%(),".includes(symbol)) return null;
        if (symbol === "(") inCall.push(previous?.type === "word");
        if (symbol === ")") inCall.pop();
        tokens.push({ type: "op", value: symbol });
        rest = rest.slice(two === "**" ? 2 : 1);
    }
    return tokens;
}

/**
 * Recursive descent over the usual precedence. A trailing % is a percentage,
 * and one added or subtracted is taken of the left side ("200 + 15%" is 230,
 * as on a pocket calculator); between two values it is the remainder.
 */
function evaluate(tokens) {
    let at = 0;
    let operations = 0;
    const peek = () => tokens[at];
    const isOp = (value) => peek()?.type === "op" && peek().value === value;
    const isWord = (value) => peek()?.type === "word" && peek().value === value;
    const startsOperand = (token) =>
        !!token && (token.type === "num" || (token.type === "op" && token.value === "(") ||
            (token.type === "word" && (token.value in FUNCTIONS || token.value in CONSTANTS)));
    const fail = () => { throw new Error("not an expression"); };

    function primary() {
        const token = tokens[at++];
        if (!token) fail();
        if (token.type === "num") return { value: token.value };
        if (token.type === "op" && token.value === "(") {
            const inner = sum();
            if (!isOp(")")) fail();
            at++;
            return { value: inner.value };
        }
        if (token.type === "word") {
            if (token.value in FUNCTIONS && isOp("(")) {
                at++;
                const args = [sum().value];
                while (isOp(",")) { at++; args.push(sum().value); }
                if (!isOp(")")) fail();
                at++;
                operations++;
                return { value: FUNCTIONS[token.value](...args) };
            }
            if (token.value in CONSTANTS) return { value: CONSTANTS[token.value] };
        }
        return fail();
    }

    function postfix() {
        const operand = primary();
        if (isOp("%") && !startsOperand(tokens[at + 1])) {
            at++;
            return { value: operand.value / 100, percent: true };
        }
        return operand;
    }

    function unary() {
        if (isOp("-")) { at++; return { value: -unary().value }; }
        if (isOp("+")) { at++; return { value: unary().value }; }
        return power();
    }

    function power() {
        const base = postfix();
        if (!isOp("^")) return base;
        at++;
        operations++;
        return { value: Math.pow(base.value, unary().value) };   // right-associative
    }

    function product() {
        let left = unary();
        for (;;) {
            if (isOp("*") || isWord("of")) { at++; left = { value: left.value * unary().value }; }
            else if (isOp("/")) { at++; left = { value: left.value / unary().value }; }
            else if (isOp("%") || isWord("mod")) { at++; left = { value: left.value % unary().value }; }
            // 2(3 + 4), 2pi
            else if (startsOperand(peek()) && peek().type !== "num") left = { value: left.value * unary().value };
            else return left;
            operations++;
        }
    }

    function sum() {
        let left = product();
        while (isOp("+") || isOp("-")) {
            const sign = tokens[at++].value === "+" ? 1 : -1;
            const right = product();
            left = { value: left.value + sign * (right.percent ? left.value * right.value : right.value) };
            operations++;
        }
        return left;
    }

    const result = sum();
    if (at !== tokens.length) fail();
    return operations ? result.value : null;   // a bare number isn't a sum
}

function calculate(query) {
    // Dates written with separators would otherwise be divided or subtracted.
    if (/^\d{1,4}\s*\/\s*\d{1,2}\s*\/\s*\d{1,4}$/.test(query) || /^\d{4}-\d{1,2}-\d{1,2}$/.test(query)) return null;
    // An x between two values is a multiplication sign: 3x4, 2 x (5 + 1).
    const text = query.replace(/=\s*$/, "").replace(/(?<=[\d)]\s*)x(?=\s*[\d.(])/gi, "*");
    const tokens = tokenise(text);
    if (!tokens?.length) return null;
    const value = evaluate(tokens);
    if (value === null || !Number.isFinite(value)) return null;
    const shown = text.trim().replace(/\*\*/g, "^").replace(/\s*\*\s*/g, " × ").replace(/\s*\/\s*/g, " ÷ ");
    return answer("calc", formatNumber(value), shown, "Calculator", String(tidy(value)));
}

// ─── units ───────────────────────────────────────────────────────────────────

// [symbol shown, size in the group's base unit, other spellings]
const UNIT_GROUPS = [
    { kind: "Length", units: [
        ["mm", 0.001, "millimeter millimetre"], ["cm", 0.01, "centimeter centimetre"],
        ["m", 1, "meter metre"], ["km", 1000, "kilometer kilometre"],
        ["in", 0.0254, "inch inches \""], ["ft", 0.3048, "foot feet '"], ["yd", 0.9144, "yard"],
        ["mi", 1609.344, "mile"], ["nmi", 1852, "nauticalmile"],
    ] },
    { kind: "Weight", units: [
        ["mg", 1e-6, "milligram"], ["g", 0.001, "gram gramme"], ["kg", 1, "kilo kilogram"],
        ["t", 1000, "tonne metricton"], ["oz", 0.028349523125, "ounce"], ["lb", 0.45359237, "lbs pound"],
        ["st", 6.35029318, "stone"], ["ton", 907.18474, "shortton"],
    ] },
    { kind: "Volume", units: [
        ["ml", 0.001, "milliliter millilitre"], ["l", 1, "liter litre"],
        ["tsp", 0.00492892159375, "teaspoon"], ["tbsp", 0.01478676478125, "tablespoon"],
        ["fl oz", 0.0295735295625, "floz fluidounce"], ["cup", 0.2365882365, ""],
        ["pt", 0.473176473, "pint"], ["qt", 0.946352946, "quart"], ["gal", 3.785411784, "gallon"],
        ["m³", 1000, "m3 cubicmeter cubicmetre"],
    ] },
    { kind: "Area", units: [
        ["cm²", 0.0001, "cm2 sqcm squarecentimeter squarecentimetre"], ["m²", 1, "m2 sqm squaremeter squaremetre"],
        ["km²", 1e6, "km2 sqkm squarekilometer squarekilometre"], ["in²", 0.00064516, "in2 sqin squareinch squareinches"],
        ["ft²", 0.09290304, "ft2 sqft squarefoot squarefeet"], ["yd²", 0.83612736, "yd2 sqyd squareyard"],
        ["mi²", 2589988.110336, "mi2 sqmi squaremile"], ["acre", 4046.8564224, "ac"], ["ha", 10000, "hectare"],
    ] },
    { kind: "Speed", units: [
        ["m/s", 1, "mps meterspersecond metrespersecond"], ["km/h", 1 / 3.6, "kmh kph kmph kilometersperhour kilometresperhour"],
        ["mph", 0.44704, "mi/h milesperhour"], ["kn", 1852 / 3600, "knot kt"], ["ft/s", 0.3048, "fps feetpersecond"],
    ] },
    { kind: "Time", units: [
        ["ms", 0.001, "millisecond"], ["s", 1, "sec second"], ["min", 60, "minute"], ["h", 3600, "hr hour"],
        ["days", 86400, "d day"], ["weeks", 604800, "wk week"], ["months", 2629800, "mo month"],
        ["years", 31557600, "y yr year"],
    ] },
    // Sized the way Windows reports them: 1 KB is 1024 bytes.
    { kind: "Data", units: [
        ["bit", 1 / 8, ""], ["B", 1, "byte"], ["KB", 1024, "kilobyte kib"], ["MB", 1024 ** 2, "megabyte mib"],
        ["GB", 1024 ** 3, "gigabyte gib"], ["TB", 1024 ** 4, "terabyte tib"], ["PB", 1024 ** 5, "petabyte pib"],
    ] },
    // Temperatures have offsets as well as sizes, so they convert through kelvin.
    { kind: "Temperature", units: [
        ["°C", { to: c => c + 273.15, from: k => k - 273.15 }, "c celsius centigrade degc"],
        ["°F", { to: f => (f - 32) * 5 / 9 + 273.15, from: k => (k - 273.15) * 9 / 5 + 32 }, "f fahrenheit degf"],
        ["K", { to: k => k, from: k => k }, "kelvin"],
    ] },
];

const unitKey = (text) => String(text).toLowerCase().replace(/[\s.]+/g, "");

/** Spelling → every unit it could mean; the pair being converted picks the group. */
const UNIT_INDEX = (() => {
    const index = new Map();
    for (const group of UNIT_GROUPS) {
        for (const [symbol, size, spellings] of group.units) {
            const unit = { symbol, size, group };
            for (const spelling of [symbol, ...spellings.split(" ").filter(Boolean)]) {
                const key = unitKey(spelling);
                if (!index.has(key)) index.set(key, []);
                index.get(key).push(unit);
            }
        }
    }
    return index;
})();

function unitsNamed(text) {
    const key = unitKey(text);
    // Plurals: "miles", "inches". The exact spelling wins, so "s" stays seconds.
    return UNIT_INDEX.get(key) ?? UNIT_INDEX.get(key.replace(/s$/, "")) ?? UNIT_INDEX.get(key.replace(/es$/, "")) ?? [];
}

const CONVERSION = /^(-?[\d.,]+)\s*(.+?)\s*(?:\s(?:in|to|as|into)\s|=)\s*(.+)$/i;

function convertUnits(query) {
    const match = query.match(CONVERSION);
    if (!match) return null;
    const amount = parseAmount(match[1]);
    if (Number.isNaN(amount)) return null;
    const targets = unitsNamed(match[3]);
    for (const from of unitsNamed(match[2])) {
        const to = targets.find(unit => unit.group === from.group);
        if (!to || to === from) continue;
        const base = typeof from.size === "number" ? amount * from.size : from.size.to(amount);
        const value = typeof to.size === "number" ? base / to.size : to.size.from(base);
        if (!Number.isFinite(value)) return null;
        const shown = `${formatMeasure(value)} ${to.symbol}`;
        return answer("unit", shown, `${formatMeasure(amount)} ${from.symbol}`, from.group.kind);
    }
    return null;
}

// ─── currency ────────────────────────────────────────────────────────────────

const CURRENCY_NAMES = {
    "$": "usd", dollar: "usd", usdollar: "usd", buck: "usd",
    "€": "eur", euro: "eur",
    "£": "gbp", pound: "gbp", sterling: "gbp", poundsterling: "gbp", quid: "gbp",
    "¥": "jpy", yen: "jpy", yuan: "cny", rmb: "cny", renminbi: "cny",
    "₹": "inr", "₨": "pkr", "₿": "btc", bitcoin: "btc", ethereum: "eth", ether: "eth",
    dirham: "aed", riyal: "sar", franc: "chf", swissfranc: "chf", won: "krw", lira: "try",
    ruble: "rub", rouble: "rub", peso: "mxn", rand: "zar", taka: "bdt", ringgit: "myr", baht: "thb",
    canadiandollar: "cad", australiandollar: "aud", nzdollar: "nzd", singaporedollar: "sgd", hongkongdollar: "hkd",
};
// "Rupee" belongs to several countries. The clock says which one is meant
// more reliably than the display language, which is en-US on most PCs.
const RUPEE_ZONES = {
    "Asia/Karachi": "pkr", "Asia/Kolkata": "inr", "Asia/Calcutta": "inr", "Asia/Colombo": "lkr",
    "Asia/Kathmandu": "npr", "Asia/Katmandu": "npr", "Asia/Jakarta": "idr", "Indian/Mauritius": "mur",
};
const localRupee = () => RUPEE_ZONES[localZone()] ?? "inr";

const currencyKey = (text) => String(text ?? "").toLowerCase().replace(/[\s.]+/g, "");

/** A named currency ("dollars", "€", "rs"), or null for anything that would have to be a code. */
function currencyAlias(text) {
    const key = currencyKey(text);
    for (const candidate of [key, key.replace(/s$/, "")]) {
        if (candidate === "rupee" || candidate === "rs") return localRupee();
        if (CURRENCY_NAMES[candidate]) return CURRENCY_NAMES[candidate];
    }
    return null;
}

const couldBeCurrency = (text) => !!currencyAlias(text) || /^[a-z]{3,5}$/.test(currencyKey(text));

function currencyNamed(text, rates) {
    const key = currencyKey(text);
    return currencyAlias(text) ?? (/^[a-z]{3,5}$/.test(key) && rates[key] ? key : null);
}

const MONEY = /^([$€£¥₹₨₿])?\s*(-?[\d.,]+)\s*([^\d\s=].*?)?\s*(?:\s(?:in|to|as|into)\s|=)\s*(.+)$/i;

function formatMoney(value) {
    const size = Math.abs(value);
    if (size >= 1) return formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return formatNumber(value, { maximumSignificantDigits: 4 });
}

async function convertCurrency(query, loadRates) {
    const match = query.match(MONEY);
    if (!match || (!match[1] && !match[3])) return null;
    const amount = parseAmount(match[2]);
    if (Number.isNaN(amount)) return null;
    if (!couldBeCurrency(match[1] || match[3]) || !couldBeCurrency(match[4])) return null;
    // Looked up only once both sides could name a currency, so nothing is
    // fetched for ordinary searches.
    const table = await loadRates();
    if (!table?.rates) return null;
    const from = currencyNamed(match[1] || match[3], table.rates);
    const to = currencyNamed(match[4], table.rates);
    if (!from || !to || from === to || !table.rates[from] || !table.rates[to]) return null;
    const value = amount / table.rates[from] * table.rates[to];
    const day = /^\d{4}-\d{2}-\d{2}$/.test(table.date)
        ? new Date(`${table.date}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
        : "";
    return answer(
        "currency",
        `${formatMoney(value)} ${to.toUpperCase()}`,
        `${formatMoney(amount)} ${from.toUpperCase()}`,
        day ? `Currency · ${day} rates` : "Currency",
    );
}

// ─── time in other places ────────────────────────────────────────────────────

// Cities that aren't the name of their own zone, countries with one zone
// (or one that people mean), and the abbreviations people type.
const PLACE_ALIASES = {
    utc: "UTC", gmt: "UTC", zulu: "UTC",
    est: "America/New_York", edt: "America/New_York", et: "America/New_York", eastern: "America/New_York",
    cst: "America/Chicago", cdt: "America/Chicago", ct: "America/Chicago", central: "America/Chicago",
    mst: "America/Denver", mdt: "America/Denver", mt: "America/Denver", mountain: "America/Denver",
    pst: "America/Los_Angeles", pdt: "America/Los_Angeles", pt: "America/Los_Angeles", pacific: "America/Los_Angeles",
    bst: "Europe/London", uk: "Europe/London", england: "Europe/London", britain: "Europe/London",
    cet: "Europe/Paris", cest: "Europe/Paris", eet: "Europe/Athens",
    ist: "Asia/Kolkata", india: "Asia/Kolkata", delhi: "Asia/Kolkata", "new delhi": "Asia/Kolkata",
    mumbai: "Asia/Kolkata", bangalore: "Asia/Kolkata", bengaluru: "Asia/Kolkata", hyderabad: "Asia/Kolkata",
    chennai: "Asia/Kolkata",
    pkt: "Asia/Karachi", pakistan: "Asia/Karachi", islamabad: "Asia/Karachi", lahore: "Asia/Karachi",
    rawalpindi: "Asia/Karachi", peshawar: "Asia/Karachi", faisalabad: "Asia/Karachi", multan: "Asia/Karachi",
    jst: "Asia/Tokyo", japan: "Asia/Tokyo", kst: "Asia/Seoul", korea: "Asia/Seoul",
    china: "Asia/Shanghai", beijing: "Asia/Shanghai", shenzhen: "Asia/Shanghai",
    sgt: "Asia/Singapore", hkt: "Asia/Hong_Kong", gst: "Asia/Dubai", uae: "Asia/Dubai", "abu dhabi": "Asia/Dubai",
    "saudi arabia": "Asia/Riyadh", mecca: "Asia/Riyadh", makkah: "Asia/Riyadh", medina: "Asia/Riyadh", jeddah: "Asia/Riyadh",
    turkey: "Europe/Istanbul", germany: "Europe/Berlin", munich: "Europe/Berlin", frankfurt: "Europe/Berlin",
    france: "Europe/Paris", spain: "Europe/Madrid", barcelona: "Europe/Madrid", italy: "Europe/Rome", milan: "Europe/Rome",
    netherlands: "Europe/Amsterdam", switzerland: "Europe/Zurich", geneva: "Europe/Zurich", sweden: "Europe/Stockholm",
    ireland: "Europe/Dublin", scotland: "Europe/London", edinburgh: "Europe/London", manchester: "Europe/London",
    aest: "Australia/Sydney", aedt: "Australia/Sydney", canberra: "Australia/Sydney",
    nzst: "Pacific/Auckland", "new zealand": "Pacific/Auckland", wellington: "Pacific/Auckland",
    nyc: "America/New_York", "new york city": "America/New_York", washington: "America/New_York",
    "washington dc": "America/New_York", boston: "America/New_York", miami: "America/New_York",
    atlanta: "America/New_York", philadelphia: "America/New_York",
    la: "America/Los_Angeles", "san francisco": "America/Los_Angeles", sf: "America/Los_Angeles",
    seattle: "America/Los_Angeles", "silicon valley": "America/Los_Angeles", "san diego": "America/Los_Angeles",
    "las vegas": "America/Los_Angeles", california: "America/Los_Angeles",
    texas: "America/Chicago", dallas: "America/Chicago", houston: "America/Chicago", austin: "America/Chicago",
    montreal: "America/Toronto", ottawa: "America/Toronto", egypt: "Africa/Cairo", "cape town": "Africa/Johannesburg",
    "south africa": "Africa/Johannesburg", nigeria: "Africa/Lagos", kenya: "Africa/Nairobi",
    bangladesh: "Asia/Dhaka", "sri lanka": "Asia/Colombo", nepal: "Asia/Kathmandu", afghanistan: "Asia/Kabul",
    iran: "Asia/Tehran", iraq: "Asia/Baghdad", qatar: "Asia/Qatar", doha: "Asia/Qatar", kuwait: "Asia/Kuwait",
    thailand: "Asia/Bangkok", vietnam: "Asia/Ho_Chi_Minh", hanoi: "Asia/Ho_Chi_Minh", malaysia: "Asia/Kuala_Lumpur",
    philippines: "Asia/Manila",
};

let placeIndex = null;

/** Place name → IANA zone: every zone's own city, plus the aliases above. */
function places() {
    if (placeIndex) return placeIndex;
    placeIndex = new Map();
    let zones = [];
    try { zones = Intl.supportedValuesOf("timeZone"); } catch { /* aliases only */ }
    for (const zone of zones) {
        placeIndex.set(zone.split("/").pop().replace(/_/g, " ").toLowerCase(), zone);
    }
    for (const [name, zone] of Object.entries(PLACE_ALIASES)) placeIndex.set(name, zone);
    return placeIndex;
}

function placeNamed(text) {
    const typed = String(text ?? "").trim().replace(/\s+/g, " ");
    const zone = places().get(typed.toLowerCase());
    if (!zone) return null;
    // Shown the way it was asked for: "EST" stays EST, "new york" is tidied.
    const label = typed.length <= 4 && typed.toLowerCase() in PLACE_ALIASES
        ? typed.toUpperCase()
        : typed.replace(/\b[a-z]/g, letter => letter.toUpperCase());
    return { zone, label };
}

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function wallClock(date, timeZone) {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    }).formatToParts(date);
    const read = (type) => Number(parts.find(part => part.type === type).value);
    return { year: read("year"), month: read("month"), day: read("day"), hour: read("hour"), minute: read("minute") };
}

/** How far the zone's clock is ahead of UTC at that moment, in ms. */
function zoneOffset(date, timeZone) {
    const wall = wallClock(date, timeZone);
    const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
    return asUtc - Math.floor(date.getTime() / 60000) * 60000;
}

/** The moment a clock in `timeZone` reads hour:minute today (that zone's today). */
function momentAt(hour, minute, timeZone, now) {
    const today = wallClock(now, timeZone);
    const asUtc = Date.UTC(today.year, today.month - 1, today.day, hour, minute);
    // Twice: the first guess can sit on the wrong side of a clock change.
    let moment = asUtc - zoneOffset(new Date(asUtc), timeZone);
    moment = asUtc - zoneOffset(new Date(moment), timeZone);
    return new Date(moment);
}

const clockTime = (date, timeZone) =>
    new Intl.DateTimeFormat(undefined, { timeZone, hour: "numeric", minute: "2-digit" }).format(date);

const dayNumber = (date, timeZone) => {
    const wall = wallClock(date, timeZone);
    return Date.UTC(wall.year, wall.month - 1, wall.day) / 86400000;
};

function offsetLabel(date, timeZone) {
    try {
        return new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "shortOffset" })
            .formatToParts(date).find(part => part.type === "timeZoneName")?.value ?? "";
    } catch {
        return "";
    }
}

const CLOCK = "(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?|noon|midday|midnight";

/** { hour, minute } from "3pm", "15:30", "noon"; a bare "3" is too vague to be a time. */
function parseClock(text) {
    const typed = text.trim().toLowerCase();
    if (typed === "noon" || typed === "midday") return { hour: 12, minute: 0 };
    if (typed === "midnight") return { hour: 0, minute: 0 };
    const match = typed.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/);
    if (!match || (!match[2] && !match[3])) return null;
    let hour = Number(match[1]);
    const minute = Number(match[2] ?? 0);
    const half = match[3]?.[0];
    if (half && (hour < 1 || hour > 12)) return null;
    if (half === "p" && hour < 12) hour += 12;
    if (half === "a" && hour === 12) hour = 0;
    return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

const NOW_IN = /^(?:what(?:'s| is)? (?:the )?)?(?:current )?(?:time|now)(?: is it)?(?: right now)? (?:in|at) (.+)$/i;
const PLACE_TIME = /^(?:current )?(.+?) time(?: now)?$/i;
const CLOCK_TO = new RegExp(`^(${CLOCK})(?:\\s+(.+?))?\\s+(?:in|to)\\s+(.+)$`, "i");
const CLOCK_AT = new RegExp(`^(${CLOCK})\\s+(.+)$`, "i");

function timeAnswer(query, now) {
    const current = query.match(NOW_IN) ?? query.match(PLACE_TIME);
    if (current) {
        const place = placeNamed(current[1]);
        if (!place) return null;
        const day = new Intl.DateTimeFormat("en-GB", { timeZone: place.zone, weekday: "short", day: "numeric", month: "short" }).format(now);
        return answer("time", clockTime(now, place.zone), `${place.label} · ${day}`, `Time · ${offsetLabel(now, place.zone)}`);
    }

    const here = { zone: localZone(), label: "your time" };
    let clock, from, to;
    const converted = query.match(CLOCK_TO);
    if (converted) {
        // The groups inside CLOCK sit between the whole time and the places.
        clock = parseClock(converted[1]);
        from = converted[5] ? placeNamed(converted[5]) : here;
        to = placeNamed(converted[6]);
    } else {
        // "3pm est": a time somewhere else, wanted here.
        const elsewhere = query.match(CLOCK_AT);
        if (!elsewhere) return null;
        clock = parseClock(elsewhere[1]);
        from = placeNamed(elsewhere[5]);
        to = here;
    }
    if (!clock || !from || !to) return null;

    const moment = momentAt(clock.hour, clock.minute, from.zone, now);
    const shift = dayNumber(moment, to.zone) - dayNumber(moment, from.zone);
    const dayNote = shift > 0 ? ", next day" : shift < 0 ? ", previous day" : "";
    return answer(
        "time",
        `${clockTime(moment, to.zone)} ${to.label}${dayNote}`,
        `${clockTime(moment, from.zone)} ${from.label}`,
        "Time",
        clockTime(moment, to.zone),
    );
}

// ─── dates ───────────────────────────────────────────────────────────────────

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const NAMED_DAYS = {
    christmas: [12, 25], "christmas day": [12, 25], xmas: [12, 25], "christmas eve": [12, 24],
    "new year": [1, 1], "new years": [1, 1], "new year's": [1, 1], "new years day": [1, 1], "new year's day": [1, 1],
    "new years eve": [12, 31], "new year's eve": [12, 31],
    halloween: [10, 31], "valentines day": [2, 14], "valentine's day": [2, 14], valentines: [2, 14],
};

const monthNamed = (text) => {
    const typed = text.toLowerCase().replace(/\.$/, "");
    if (typed.length < 3) return -1;
    return MONTHS.findIndex(month => month === typed || (typed.length <= 4 && month.startsWith(typed)));
};

const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

/**
 * A calendar day from what was typed. A date with no year means the next one
 * when looking ahead (`direction` 1) and the last one when looking back (-1).
 */
function parseDate(text, now, direction) {
    const typed = text.trim().toLowerCase().replace(/^(?:the|on) /, "").replace(/\s+/g, " ");
    const today = startOfDay(now);
    if (typed === "today") return today;
    if (typed === "tomorrow") return addDays(today, 1);
    if (typed === "yesterday") return addDays(today, -1);

    const weekday = WEEKDAYS.indexOf(typed.replace(/^(?:next|last|this) /, ""));
    if (weekday !== -1) {
        const back = direction < 0 || typed.startsWith("last ");
        const gap = back ? -(((today.getDay() - weekday + 7) % 7) || 7) : (((weekday - today.getDay() + 7) % 7) || 7);
        return addDays(today, gap);
    }

    const iso = typed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    let year, month, day;
    if (iso) {
        [year, month, day] = [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])];
    } else if (NAMED_DAYS[typed]) {
        [month, day] = [NAMED_DAYS[typed][0] - 1, NAMED_DAYS[typed][1]];
    } else {
        const dayFirst = typed.match(/^(\d{1,2})(?:st|nd|rd|th)?(?: of)? ([a-z]+\.?),?(?: (\d{4}))?$/);
        const monthFirst = typed.match(/^([a-z]+\.?) (\d{1,2})(?:st|nd|rd|th)?,?(?: (\d{4}))?$/);
        if (dayFirst) [day, month, year] = [Number(dayFirst[1]), monthNamed(dayFirst[2]), dayFirst[3]];
        else if (monthFirst) [month, day, year] = [monthNamed(monthFirst[1]), Number(monthFirst[2]), monthFirst[3]];
        else return null;
        if (month === -1) return null;
        year = year ? Number(year) : undefined;
    }

    const build = (y) => {
        const date = new Date(y, month, day);
        // 31 Feb rolls over into March; that isn't the day that was asked for.
        return date.getMonth() === month && date.getDate() === day ? date : null;
    };
    if (year !== undefined) return build(year);
    let date = build(today.getFullYear());
    if (date && direction > 0 && date < today) date = build(today.getFullYear() + 1);
    if (date && direction < 0 && date > today) date = build(today.getFullYear() - 1);
    return date;
}

const longDate = (date) =>
    date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

const count = (n, unit) => `${n.toLocaleString("en-US")} ${unit}${n === 1 ? "" : "s"}`;
const daysBetween = (from, to) => Math.round((startOfDay(to) - startOfDay(from)) / 86400000);

/** Whole months from `from` to `to` (in that order), and the days left over. */
function monthsBetween(from, to) {
    let months = (to.getFullYear() - from.getFullYear()) * 12 + to.getMonth() - from.getMonth();
    if (new Date(from.getFullYear(), from.getMonth() + months, from.getDate()) > to) months--;
    const days = daysBetween(new Date(from.getFullYear(), from.getMonth() + months, from.getDate()), to);
    return { months, days };
}

/** The gap between two days in the unit that was asked for. */
function span(from, to, unit) {
    const days = daysBetween(from, to);
    if (unit === "week") {
        const rest = days % 7;
        return count(Math.floor(days / 7), "week") + (rest ? `, ${count(rest, "day")}` : "");
    }
    if (unit === "month" || unit === "year") {
        const { months, days: rest } = monthsBetween(from, to);
        const whole = unit === "year"
            ? [Math.floor(months / 12) && count(Math.floor(months / 12), "year"), months % 12 && count(months % 12, "month")]
            : [months && count(months, "month")];
        return [...whole, rest && count(rest, "day")].filter(Boolean).join(", ") || "0 days";
    }
    return count(days, "day");
}

const UNTIL = /^(?:how (?:many|long) )?(?:(day|week|month)s? )?(?:left )?(until|till|til|to|before) (.+)$/i;
const SINCE = /^(?:how (?:many|long) )?(?:(day|week|month|year)s? )?(since|after|from) (.+)$/i;
const OFFSET = /^(in )?(\d{1,5}) (day|week|month|year)s?(?: (from now|from today|later|ago|before today))?$/i;
const WEEKDAY_OF = /^(?:what |which )?day (?:of the week )?(?:is|was|will) (?:it )?(?:be )?(?:on )?(.+)$/i;

function dateAnswer(query, now) {
    const today = startOfDay(now);

    const until = query.match(UNTIL);
    // "to" and "before" are ordinary words; they only count after a unit.
    if (until && (until[1] || /^(un)?til/i.test(until[2]))) {
        const target = parseDate(until[3], now, 1);
        if (!target) return null;
        const days = daysBetween(today, target);
        if (days === 0) return answer("date", "Today", longDate(target), "Date");
        if (days < 0) return answer("date", `${span(target, today, until[1])} ago`, `since ${longDate(target)}`, "Date");
        return answer("date", span(today, target, until[1]), `until ${longDate(target)}`, "Date");
    }

    const since = query.match(SINCE);
    if (since && (since[1] || /^since$/i.test(since[2]))) {
        const target = parseDate(since[3], now, -1);
        if (!target) return null;
        const days = daysBetween(target, today);
        if (days === 0) return answer("date", "Today", longDate(target), "Date");
        if (days < 0) return answer("date", `in ${span(today, target, since[1])}`, `until ${longDate(target)}`, "Date");
        return answer("date", span(target, today, since[1]), `since ${longDate(target)}`, "Date");
    }

    const offset = query.match(OFFSET);
    if (offset && (offset[1] || offset[4])) {
        const back = /ago|before/i.test(offset[4] ?? "");
        const amount = Number(offset[2]) * (back ? -1 : 1);
        const unit = offset[3].toLowerCase();
        const target = unit === "day" ? addDays(today, amount)
            : unit === "week" ? addDays(today, amount * 7)
            : unit === "month" ? new Date(today.getFullYear(), today.getMonth() + amount, today.getDate())
            : new Date(today.getFullYear() + amount, today.getMonth(), today.getDate());
        if (Number.isNaN(target.getTime())) return null;
        const label = `${count(Number(offset[2]), unit)} ${back ? "ago" : "from today"}`;
        return answer("date", longDate(target), label, "Date");
    }

    const weekdayOf = query.match(WEEKDAY_OF);
    if (weekdayOf) {
        const target = parseDate(weekdayOf[1], now, 1);
        if (!target) return null;
        return answer("date", target.toLocaleDateString("en-GB", { weekday: "long" }), longDate(target), "Date");
    }
    return null;
}

// ─── entry point ─────────────────────────────────────────────────────────────

/**
 * The answer row for `query`, or null. `loadRates` is only called for a query
 * shaped like a currency conversion, and is the only part that can wait on
 * the network.
 */
export async function quickAnswer(query, now = new Date(), loadRates = getRates) {
    const text = String(query ?? "").trim().replace(/\?+$/, "").trim();
    if (!text || text.length > MAX_QUERY_LENGTH) return null;
    const lower = text.toLowerCase();
    const readers = [
        () => timeAnswer(lower, now),
        () => dateAnswer(lower, now),
        // Units before money: "cup", "ton" and "all" are currency codes too.
        () => convertUnits(text),
        () => convertCurrency(text, loadRates),
        () => calculate(text),
    ];
    for (const read of readers) {
        try {
            const found = await read();
            if (found) return found;
        } catch { /* not this kind of query */ }
    }
    return null;
}
