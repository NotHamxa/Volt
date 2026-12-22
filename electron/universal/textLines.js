/**
 * From pieces of recognised text and where they were found, back to lines the
 * way they were laid out: pieces on one row joined, and code's indentation
 * put back.
 *
 * A piece is { x, y, width, height, text }. Every recogniser reports those,
 * and none of them reports indentation: they return the words, not the gap
 * before them.
 */

/** Pieces whose vertical centres are within half a line of each other are one line, read left to right. */
function rows(pieces) {
    const sorted = [...pieces].sort((a, b) => (a.y + a.height / 2) - (b.y + b.height / 2));
    const found = [];
    for (const piece of sorted) {
        const centre = piece.y + piece.height / 2;
        const last = found[found.length - 1];
        if (last && Math.abs(last.centre - centre) < 0.5 * Math.max(last.height, piece.height)) last.pieces.push(piece);
        else found.push({ centre, height: piece.height, pieces: [piece] });
    }
    return found
        .map(row => {
            const parts = row.pieces.sort((a, b) => a.x - b.x).filter(p => p.text.trim());
            return parts.length
                ? { x: parts[0].x, width: parts.reduce((sum, p) => sum + p.width, 0), text: parts.map(p => p.text.trim()).join(" ") }
                : null;
        })
        .filter(Boolean);
}

/**
 * The lines of text, top to bottom, each with the leading spaces its position
 * implies. A character's width is taken from the lines themselves (width over
 * length, the middle value), which is exact for the monospace text where
 * indentation matters, and yields none for text that all starts at one edge.
 */
export function layOutLines(pieces) {
    const lines = rows(pieces);
    if (!lines.length) return [];
    const left = Math.min(...lines.map(line => line.x));
    const widths = lines.filter(line => line.text.length >= 8).map(line => line.width / line.text.length).sort((a, b) => a - b);
    const character = widths.length ? widths[Math.floor(widths.length / 2)] : 0;
    return lines.map(line => {
        const spaces = character ? Math.round((line.x - left) / character) : 0;
        return " ".repeat(Math.max(0, spaces)) + line.text;
    });
}

// What an engine trained on printed pages does to text from a screen:
// typographic quotes and dashes where plain ones were typed. Code copied with
// a curly quote in it doesn't run, so they are put back.
const PLAIN = { "\u201c": '"', "\u201d": '"', "\u201e": '"', "\u2018": "'", "\u2019": "'", "\u2014": "-", "\u2013": "-", "\u2212": "-" };

export function plainPunctuation(line) {
    return line.replace(/[\u201c\u201d\u201e\u2018\u2019\u2014\u2013\u2212]/g, mark => PLAIN[mark]);
}
