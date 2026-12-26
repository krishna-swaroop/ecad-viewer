/**
 * Split one large `.kicad_pcb` into pieces that can be parsed in parallel.
 *
 * KiCad writes every top-level item on a line of its own, one level in, so
 * the text can be cut before such a line without reading what is between the
 * cuts. That a line only looks like one (it could be inside a string, or
 * nested in a file indented some other way) shows when the pieces are parsed:
 * BoardParser.parseChunk() refuses a piece that is not a whole number of
 * items, and the board is then parsed in one go.
 */

/** Closes every piece. Not reached when the piece ends inside an item. */
export const CHUNK_END = "prism_chunk_end";

/** Where the mark that closes a piece starts. */
export const chunk_end_at = (piece: string) =>
    piece.length - `(${CHUNK_END}))`.length;

/** The start of a line that holds a top-level item every board has. */
const ITEM_LINE =
    /\n(\t| {1,8})\((?:general|paper|layers|setup|net|footprint|module|segment)\b/;

/** How much of a file to read for that line. */
const HEAD_LENGTH = 65_536;

/**
 * Cut a board's text into at most `k` pieces of about the same size, each a
 * `(kicad_pcb ...)` of its own. Returns an empty list for a text that is not
 * laid out as described above.
 */
export function split_board_text(text: string, k: number): string[] {
    const open = text.indexOf("(kicad_pcb");
    const close = text.lastIndexOf(")");
    if (k < 2 || open < 0 || text.slice(0, open).trim()) return [];
    if (close < open || text.slice(close + 1).trim()) return [];
    const indent = ITEM_LINE.exec(text.slice(open, open + HEAD_LENGTH))?.[1];
    if (!indent) return [];

    const line = `\n${indent}(`;
    const cuts = [open];
    for (let i = 1; i < k; i++) {
        const near = open + Math.floor(((close - open) * i) / k);
        const cut = text.indexOf(line, Math.max(near, cuts.at(-1)! + 1));
        if (cut < 0) break;
        cuts.push(cut);
    }
    if (cuts.length < 2) return [];
    return cuts.map(
        (cut, i) =>
            (i ? "(kicad_pcb" : "") +
            text.slice(cut, cuts[i + 1] ?? close) +
            `\n(${CHUNK_END}))`,
    );
}
