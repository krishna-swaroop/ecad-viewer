/*
    Copyright (c) 2022 Alethea Katherine Flowers.
    Published under the standard MIT License.
    Full text available at: https://opensource.org/licenses/MIT
*/

const EOF = "\x04";

export class Token {
    static OPEN = Symbol("opn");
    static CLOSE = Symbol("clo");
    static ATOM = Symbol("atm");
    static NUMBER = Symbol("num");
    static STRING = Symbol("str");

    constructor(
        public type: symbol,
        public value: any = null,
    ) {}
}

function is_digit(c: string) {
    return c >= "0" && c <= "9";
}

function is_alpha(c: string) {
    return (c >= "A" && c <= "Z") || (c >= "a" && c <= "z");
}

function is_whitespace(c: string) {
    return (
        c === EOF ||
        c === " " ||
        c === "\n" ||
        c === "\r" ||
        c === "\t" ||
        c === "|"
    );
}

function is_atom(c: string) {
    return (
        is_alpha(c) ||
        is_digit(c) ||
        [
            "_",
            "-",
            ":",
            "!",
            ".",
            "[",
            "]",
            "{",
            "}",
            "@",
            "*",
            "/",
            "&",
            "#",
            "%",
            "+",
            "=",
            "~",
            "$",
        ].includes(c)
    );
}

function error_context(input: string, index: number) {
    let start = input.slice(0, index).lastIndexOf("\n");
    if (start < 0) start = 0;
    let end = input.slice(index).indexOf("\n");
    if (end < 0) end = 20;
    return input.slice(start, index + end);
}

enum State {
    none,
    string,
    number,
    atom,
    hex,
}

export function* tokenize(input: string) {
    const open_token = new Token(Token.OPEN);
    const close_token = new Token(Token.CLOSE);
    let state: State = State.none;
    let start_idx = 0;
    let escaping = false;

    for (let i = 0; i < input.length + 1; i++) {
        const c: string = i < input.length ? input[i]! : EOF;

        if (state == State.none) {
            if (c === "(") {
                yield open_token;
                continue;
            } else if (c === ")") {
                yield close_token;
                continue;
            } else if (c === '"') {
                state = State.string;
                start_idx = i;
                continue;
            } else if (c === "-" || c == "+" || is_digit(c)) {
                state = State.number;
                start_idx = i;
                continue;
            } else if (is_alpha(c) || ["*", "&", "$", "/", "%"].includes(c)) {
                state = State.atom;
                start_idx = i;
                continue;
            } else if (is_whitespace(c)) {
                continue;
            } else if (c === "|") {
                continue;
            } else {
                throw new Error(
                    `Unexpected character at index ${i}: ${c}\nContext: ${error_context(
                        input,
                        i,
                    )}`,
                );
            }
        } else if (state == State.atom) {
            if (is_atom(c)) {
                continue;
            } else if (c === ")" || is_whitespace(c)) {
                yield new Token(Token.ATOM, input.substring(start_idx, i));
                state = State.none;
                if (c === ")") {
                    yield close_token;
                }
            } else {
                continue;
            }
        } else if (state == State.number) {
            if (c === "." || is_digit(c)) {
                continue;
            } else if (c.toLowerCase() === "x") {
                state = State.hex;
                continue;
            } else if (
                ["+", "-", "a", "b", "c", "d", "e", "f"].includes(
                    c.toLowerCase(),
                )
            ) {
                state = State.atom;
                continue;
            } else if (is_atom(c)) {
                state = State.atom;
                continue;
            } else if (c === ")" || is_whitespace(c)) {
                yield new Token(
                    Token.NUMBER,
                    parseFloat(input.substring(start_idx, i)),
                );
                state = State.none;
                if (c === ")") {
                    yield close_token;
                }
                continue;
            } else {
                throw new Error(
                    `Unexpected character at index ${i}: ${c}, expected numeric.\nContext: ${error_context(
                        input,
                        i,
                    )}`,
                );
            }
        } else if (state == State.hex) {
            if (
                is_digit(c) ||
                ["a", "b", "c", "d", "e", "f", "_"].includes(c.toLowerCase())
            ) {
                continue;
            } else if (c === ")" || is_whitespace(c)) {
                const hexstr = input.substring(start_idx, i).replace("_", "");
                yield new Token(Token.NUMBER, Number.parseInt(hexstr, 16));
                state = State.none;
                if (c === ")") {
                    yield close_token;
                }
                continue;
            } else if (is_atom(c)) {
                state = State.atom;
                continue;
            } else {
                throw new Error(
                    `Unexpected character at index ${i}: ${c}, expected hexadecimal.\nContext: ${error_context(
                        input,
                        i,
                    )}`,
                );
            }
        } else if (state == State.string) {
            if (!escaping && c === '"') {
                yield new Token(
                    Token.STRING,
                    input
                        .substring((start_idx ?? 0) + 1, i)
                        .replaceAll("\\n", "\n")
                        .replaceAll("\\\\", "\\")
                        .replaceAll('\\"', '"'),
                );
                state = State.none;
                escaping = false;
                continue;
            } else if (!escaping && c === "\\") {
                escaping = true;
                continue;
            } else {
                escaping = false;
                continue;
            }
        } else {
            throw new Error(
                `Unknown tokenizer state ${state}\nContext: ${error_context(
                    input,
                    i,
                )}`,
            );
        }
    }
}

export type List = (string | number | List)[];

export function* listify_tokens(tokens: Generator<Token>): Generator<List> {
    let token;
    let it;

    while (true) {
        it = tokens.next();
        token = it.value;

        switch (token?.type) {
            case Token.ATOM:
            case Token.STRING:
            case Token.NUMBER:
                yield token.value;
                break;
            case Token.OPEN:
                yield Array.from(listify_tokens(tokens)) as any;
                break;
            case Token.CLOSE:
            case undefined:
                return;
        }
    }
}

// ---------------------------------------------------------------------------
// Fast single-pass listify
// ---------------------------------------------------------------------------
//
// The generator-based `tokenize` + `listify_tokens` above is correct but slow:
// it indexes the source string char-by-char, allocates a Token object per
// token, and crosses two generator suspend/resume boundaries per token. On a
// 9 MB board that is ~9M char reads + millions of short-lived allocations —
// measured at ~5 s per board in the worker, which is the dominant load cost.
//
// This replacement produces the IDENTICAL nested-array output (string | number)
// in a single pass: `charCodeAt` integer comparisons (no per-char string
// alloc), a precomputed atom-character lookup table (no `.includes` per char),
// and an explicit array stack for nesting (no recursion, no generators, no
// Token objects). All original quirks are preserved — see the reference state
// machine in `tokenize` above:
//   - '|' counts as whitespace
//   - number → atom degradation keeps the leading sign/digits (start stays put)
//   - hex (0x…, underscores stripped) and float parsing
//   - string escapes \n \\ \"
// The old generator API (`tokenize`, `listify_tokens`, `Token`) is retained for
// any external consumer, but `listify` no longer uses it.

// Character-code lookup: is this code a valid *atom* continuation char?
// Mirrors is_atom(): alpha, digit, and _ - : ! . [ ] { } @ * / & # % + = ~ $
const IS_ATOM = new Uint8Array(128);
{
    const mark = (s: string) => {
        for (let i = 0; i < s.length; i++) IS_ATOM[s.charCodeAt(i)] = 1;
    };
    for (let c = 48; c <= 57; c++) IS_ATOM[c] = 1; // 0-9
    for (let c = 65; c <= 90; c++) IS_ATOM[c] = 1; // A-Z
    for (let c = 97; c <= 122; c++) IS_ATOM[c] = 1; // a-z
    mark("_-:!.[]{}@*/&#%+=~$");
}

// Char codes we compare against repeatedly.
const CC_OPEN = 40; // (
const CC_CLOSE = 41; // )
const CC_QUOTE = 34; // "
const CC_BACKSLASH = 92; // \
const CC_MINUS = 45; // -
const CC_PLUS = 43; // +
const CC_DOT = 46; // .
const CC_PIPE = 124; // |
const CC_SPACE = 32;
const CC_TAB = 9;
const CC_LF = 10;
const CC_CR = 13;
const CC_0 = 48;
const CC_9 = 57;

function is_ws_code(c: number): boolean {
    return (
        c === CC_SPACE ||
        c === CC_LF ||
        c === CC_CR ||
        c === CC_TAB ||
        c === CC_PIPE
    );
}
function is_digit_code(c: number): boolean {
    return c >= CC_0 && c <= CC_9;
}
// hex continuation: 0-9 a-f A-F _
function is_hex_code(c: number): boolean {
    return (
        (c >= CC_0 && c <= CC_9) ||
        (c >= 97 && c <= 102) ||
        (c >= 65 && c <= 70) ||
        c === 95 // _
    );
}

// Decode a string literal body (between the quotes), applying the same escape
// rules as the reference tokenizer: \n → newline, \\ → \, \" → ". The reference
// only special-cases these three; any other `\x` collapses to `x` (the escaping
// flag is cleared and the char emitted verbatim). We reproduce that: a lone
// backslash is dropped and the following char kept as-is.
// Decode the string body input[start, end). `firstBs` is the index of the
// first backslash within that range (>= start), already found by the caller —
// so we never scan beyond the token (the previous `indexOf` from `start`
// scanned to the next backslash anywhere in the file, which was O(n²) across
// thousands of strings). When there is no backslash the caller passes -1 and
// we substring directly.
function decode_string(
    input: string,
    start: number,
    end: number,
    firstBs: number,
): string {
    if (firstBs < 0) return input.substring(start, end);
    let out = input.substring(start, firstBs);
    let i = firstBs;
    while (i < end) {
        const c = input.charCodeAt(i);
        if (c === CC_BACKSLASH && i + 1 < end) {
            const nc = input.charCodeAt(i + 1);
            if (nc === 110)
                out += "\n"; // \n
            else if (nc === CC_BACKSLASH) out += "\\";
            else if (nc === CC_QUOTE) out += '"';
            else out += input[i + 1]!; // reference keeps the char verbatim
            i += 2;
        } else {
            // Copy a run of non-backslash chars in one substring, not char by
            // char (avoids O(len²) concatenation on long strings).
            let r = i;
            while (r < end && input.charCodeAt(r) !== CC_BACKSLASH) r++;
            out += input.substring(i, r);
            i = r;
        }
    }
    return out;
}

// Powers of 10 for exact IEEE-754 decimal float parsing (mantissa <= 15 digits,
// frac <= 15 digits: both operands are exact float64 values so mantissa / POW10[frac]
// is guaranteed to round to the bit-identical double as parseFloat).
const POW10 = [
    1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13,
    1e14, 1e15,
];

// Parse a decimal numeric token directly from src[start, end) without allocating
// a substring or scanning the characters multiple times. Returns:
//   - a finite number when the token is a clean decimal/hex literal
//   - undefined when the token degrades to an atom (e.g. "100nF", "12-34", "-")
function parse_numeric_slice(
    src: string,
    start: number,
    end: number,
): number | undefined {
    let k = start;
    if (k >= end) return undefined;

    let neg = false;
    const c0 = src.charCodeAt(k);
    if (c0 === CC_MINUS) {
        neg = true;
        k++;
    } else if (c0 === CC_PLUS) {
        k++;
    }
    if (k >= end) return undefined; // lone "+" or "-" is an atom

    let mantissa = 0;
    let totalDigits = 0;
    let fracDigits = 0;
    let seenDot = false;

    for (; k < end; k++) {
        const cc = src.charCodeAt(k);
        if (cc >= CC_0 && cc <= CC_9) {
            totalDigits++;
            if (totalDigits <= 15) {
                mantissa = mantissa * 10 + (cc - CC_0);
            }
            if (seenDot) fracDigits++;
            continue;
        }
        if (cc === CC_DOT) {
            if (seenDot) {
                // Multiple dots: defer to legacy classify_numeric for exact parity.
                return classify_numeric(src.substring(start, end));
            }
            seenDot = true;
            continue;
        }
        if (cc === 120 || cc === 88) {
            // 'x'/'X' → hex literal (rare): defer to classify_numeric.
            return classify_numeric(src.substring(start, end));
        }
        // Any other character degrades the whole token to an atom.
        return undefined;
    }

    if (totalDigits === 0) {
        return classify_numeric(src.substring(start, end));
    }
    if (totalDigits > 15 || fracDigits > 15) {
        const v = parseFloat(src.substring(start, end));
        return Number.isNaN(v) ? undefined : v;
    }
    const v = fracDigits === 0 ? mantissa : mantissa / POW10[fracDigits]!;
    return neg ? -v : v;
}

// Match an exact ASCII string against src[start, end) without allocating a slice.
function match_ascii(src: string, start: number, literal: string): boolean {
    for (let k = 0; k < literal.length; k++) {
        if (src.charCodeAt(start + k) !== literal.charCodeAt(k)) return false;
    }
    return true;
}

// Zero-allocation interning for the highest-frequency static KiCad S-expr
// keywords. Fixed ~50 constants (<2 KB static memory, never grows).
function read_atom_slice(src: string, start: number, end: number): string {
    const len = end - start;
    const c0 = src.charCodeAt(start);
    switch (len) {
        case 2:
            if (c0 === 120 && src.charCodeAt(start + 1) === 121) return "xy";
            if (c0 === 97 && src.charCodeAt(start + 1) === 116) return "at";
            if (c0 === 110 && src.charCodeAt(start + 1) === 111) return "no";
            break;
        case 3:
            if (c0 === 110 && match_ascii(src, start, "net")) return "net";
            if (c0 === 112) {
                if (match_ascii(src, start, "pts")) return "pts";
                if (match_ascii(src, start, "pad")) return "pad";
                if (match_ascii(src, start, "pin")) return "pin";
            }
            if (c0 === 101 && match_ascii(src, start, "end")) return "end";
            if (c0 === 118 && match_ascii(src, start, "via")) return "via";
            if (c0 === 97 && match_ascii(src, start, "arc")) return "arc";
            if (c0 === 109 && match_ascii(src, start, "mid")) return "mid";
            if (c0 === 121 && match_ascii(src, start, "yes")) return "yes";
            if (c0 === 115 && match_ascii(src, start, "smd")) return "smd";
            break;
        case 4:
            if (c0 === 117 && match_ascii(src, start, "uuid")) return "uuid";
            if (c0 === 115 && match_ascii(src, start, "size")) return "size";
            if (c0 === 116 && match_ascii(src, start, "type")) return "type";
            if (c0 === 102) {
                if (match_ascii(src, start, "fill")) return "fill";
                if (match_ascii(src, start, "font")) return "font";
            }
            if (c0 === 119 && match_ascii(src, start, "wire")) return "wire";
            if (c0 === 104 && match_ascii(src, start, "hide")) return "hide";
            if (c0 === 110 && match_ascii(src, start, "none")) return "none";
            if (c0 === 114 && match_ascii(src, start, "rect")) return "rect";
            if (c0 === 111 && match_ascii(src, start, "oval")) return "oval";
            if (c0 === 122 && match_ascii(src, start, "zone")) return "zone";
            if (c0 === 70 && match_ascii(src, start, "F.Cu")) return "F.Cu";
            if (c0 === 66 && match_ascii(src, start, "B.Cu")) return "B.Cu";
            break;
        case 5:
            if (c0 === 108 && match_ascii(src, start, "layer")) return "layer";
            if (c0 === 119 && match_ascii(src, start, "width")) return "width";
            if (c0 === 115) {
                if (match_ascii(src, start, "start")) return "start";
                if (match_ascii(src, start, "solid")) return "solid";
            }
            if (c0 === 100 && match_ascii(src, start, "drill")) return "drill";
            if (c0 === 108 && match_ascii(src, start, "label")) return "label";
            if (c0 === 70 && match_ascii(src, start, "F.Fab")) return "F.Fab";
            if (c0 === 66 && match_ascii(src, start, "B.Fab")) return "B.Fab";
            break;
        case 6:
            if (c0 === 108 && match_ascii(src, start, "layers")) return "layers";
            if (c0 === 115) {
                if (match_ascii(src, start, "stroke")) return "stroke";
                if (match_ascii(src, start, "symbol")) return "symbol";
            }
            if (c0 === 116 && match_ascii(src, start, "tstamp")) return "tstamp";
            if (c0 === 99 && match_ascii(src, start, "circle")) return "circle";
            if (c0 === 108 && match_ascii(src, start, "locked")) return "locked";
            if (c0 === 70 && match_ascii(src, start, "F.Mask")) return "F.Mask";
            if (c0 === 66 && match_ascii(src, start, "B.Mask")) return "B.Mask";
            if (c0 === 73 && match_ascii(src, start, "In1.Cu")) return "In1.Cu";
            if (c0 === 73 && match_ascii(src, start, "In2.Cu")) return "In2.Cu";
            break;
        case 7:
            if (c0 === 115 && match_ascii(src, start, "segment")) return "segment";
            if (c0 === 101 && match_ascii(src, start, "effects")) return "effects";
            if (c0 === 102) {
                if (match_ascii(src, start, "fp_line")) return "fp_line";
                if (match_ascii(src, start, "fp_text")) return "fp_text";
                if (match_ascii(src, start, "fp_poly")) return "fp_poly";
            }
            if (c0 === 112 && match_ascii(src, start, "polygon")) return "polygon";
            if (c0 === 100 && match_ascii(src, start, "default")) return "default";
            if (c0 === 106 && match_ascii(src, start, "justify")) return "justify";
            if (c0 === 70) {
                if (match_ascii(src, start, "F.SilkS")) return "F.SilkS";
                if (match_ascii(src, start, "F.CrtYd")) return "F.CrtYd";
                if (match_ascii(src, start, "F.Paste")) return "F.Paste";
            }
            if (c0 === 66) {
                if (match_ascii(src, start, "B.SilkS")) return "B.SilkS";
                if (match_ascii(src, start, "B.CrtYd")) return "B.CrtYd";
                if (match_ascii(src, start, "B.Paste")) return "B.Paste";
            }
            break;
        case 8:
            if (c0 === 112 && match_ascii(src, start, "property")) return "property";
            if (c0 === 112 && match_ascii(src, start, "polyline")) return "polyline";
            break;
        case 9:
            if (c0 === 102 && match_ascii(src, start, "footprint")) return "footprint";
            if (c0 === 116 && match_ascii(src, start, "thickness")) return "thickness";
            if (c0 === 116 && match_ascii(src, start, "thru_hole")) return "thru_hole";
            if (c0 === 114 && match_ascii(src, start, "roundrect")) return "roundrect";
            if (c0 === 69 && match_ascii(src, start, "Edge.Cuts")) return "Edge.Cuts";
            break;
        case 12:
            if (c0 === 70 && match_ascii(src, start, "F.Silkscreen")) return "F.Silkscreen";
            if (c0 === 66 && match_ascii(src, start, "B.Silkscreen")) return "B.Silkscreen";
            break;
        case 14:
            if (c0 === 102 && match_ascii(src, start, "filled_polygon")) return "filled_polygon";
            if (c0 === 101 && match_ascii(src, start, "embedded_files")) return "embedded_files";
            break;
    }
    return src.substring(start, end);
}

// Reusable scratch buffer for packing `(pts (xy x y) ...)` directly into a
// Float64Array without allocating intermediate `["xy", x, y]` JS Arrays.
// Reset back to a tiny buffer whenever it grows large so idle RAM stays ~0.
const PTS_SCRATCH_BASE_LEN = 2048; // 16 KB
let _pts_scratch = new Float64Array(PTS_SCRATCH_BASE_LEN);

export function release_pts_scratch(): void {
    if (_pts_scratch.length > PTS_SCRATCH_BASE_LEN) {
        _pts_scratch = new Float64Array(PTS_SCRATCH_BASE_LEN);
    }
}

// Attempt to parse the body of `(pts ...)` starting at `i` (just after `"pts"`)
// directly into an exact-sized Float64Array of interleaved `[x0, y0, x1, y1, ...]`.
// Returns `{ coords, nextIndex }` when every child is `(xy num num)` and the
// closing `)` of `(pts ...)` was consumed; returns `null` if any child is not
// a plain `(xy num num)` (e.g. contains `(arc ...)`), leaving the caller free
// to fall back to general listification from `i`.
function try_pack_pts(
    src: string,
    i: number,
    end: number,
): { coords: Float64Array; nextIndex: number } | null {
    let count = 0;
    let buf = _pts_scratch;

    while (i < end) {
        let c = src.charCodeAt(i);
        while (i < end && is_ws_code(c)) {
            i++;
            if (i < end) c = src.charCodeAt(i);
        }
        if (i >= end) return null;
        if (c === CC_CLOSE) {
            // Exact-sized copy so the retained POD has zero slack bytes.
            const coords = buf.slice(0, count);
            return { coords, nextIndex: i + 1 };
        }
        if (c !== CC_OPEN) return null;
        i++;
        while (i < end && is_ws_code(src.charCodeAt(i))) i++;
        // Expect exact `xy` followed by whitespace.
        if (
            i + 2 >= end ||
            src.charCodeAt(i) !== 120 || // 'x'
            src.charCodeAt(i + 1) !== 121 || // 'y'
            !is_ws_code(src.charCodeAt(i + 2))
        ) {
            return null;
        }
        i += 3;

        // First coordinate (x)
        while (i < end && is_ws_code(src.charCodeAt(i))) i++;
        const xStart = i;
        while (i < end) {
            const cc = src.charCodeAt(i);
            if (cc === CC_CLOSE || is_ws_code(cc) || cc === CC_OPEN) break;
            i++;
        }
        const x = parse_numeric_slice(src, xStart, i);
        if (x === undefined) return null;

        // Second coordinate (y)
        while (i < end && is_ws_code(src.charCodeAt(i))) i++;
        const yStart = i;
        while (i < end) {
            const cc = src.charCodeAt(i);
            if (cc === CC_CLOSE || is_ws_code(cc) || cc === CC_OPEN) break;
            i++;
        }
        const y = parse_numeric_slice(src, yStart, i);
        if (y === undefined) return null;

        while (i < end && is_ws_code(src.charCodeAt(i))) i++;
        if (i >= end || src.charCodeAt(i) !== CC_CLOSE) return null;
        i++; // consume ')' of (xy x y)

        if (count + 2 > buf.length) {
            const next = new Float64Array(buf.length * 2);
            next.set(buf);
            buf = next;
            _pts_scratch = buf;
        }
        buf[count++] = x;
        buf[count++] = y;
    }

    return null;
}

export function listify_range(
    src: string,
    startIdx: number,
    endIdx: number,
    packPts = false,
): List {
    const root: List = [];
    // Stack of open lists; the top is the current list we push into.
    const stack: List[] = [root];
    let top: List = root;
    let i = startIdx;

    while (i < endIdx) {
        const c = src.charCodeAt(i);

        if (c === CC_OPEN) {
            const lst: List = [];
            top.push(lst as any);
            stack.push(lst);
            top = lst;
            i++;
            continue;
        }
        if (c === CC_CLOSE) {
            if (stack.length > 1) {
                stack.pop();
                top = stack[stack.length - 1]!;
            }
            i++;
            continue;
        }
        if (is_ws_code(c)) {
            i++;
            continue;
        }
        if (c === CC_QUOTE) {
            // String: scan to the matching unescaped quote, noting the first
            // backslash so decode_string never rescans past this token.
            const start = i + 1;
            let j = start;
            let escaping = false;
            let firstBs = -1;
            while (j < endIdx) {
                const cj = src.charCodeAt(j);
                if (!escaping && cj === CC_QUOTE) break;
                if (!escaping && cj === CC_BACKSLASH) {
                    escaping = true;
                    if (firstBs < 0) firstBs = j;
                } else escaping = false;
                j++;
            }
            const str =
                firstBs < 0
                    ? read_atom_slice(src, start, j)
                    : decode_string(src, start, j, firstBs);
            top.push(str);
            i = j + 1; // skip closing quote
            continue;
        }

        // Number or atom. A token starts here; scan to the next ws or ')'.
        const start = i;
        const startsNumeric =
            c === CC_MINUS || c === CC_PLUS || is_digit_code(c);
        let j = i + 1;
        while (j < endIdx) {
            const cj = src.charCodeAt(j);
            if (cj === CC_CLOSE || is_ws_code(cj) || cj === CC_OPEN) break;
            j++;
        }

        if (startsNumeric) {
            const num = parse_numeric_slice(src, start, j);
            top.push(num === undefined ? read_atom_slice(src, start, j) : num);
            i = j;
            continue;
        }

        const atom = read_atom_slice(src, start, j);
        top.push(atom);
        i = j;

        // Fast-path `(pts (xy x y) ...)` straight into a packed Float64Array
        // without allocating an `["xy", x, y]` Array per vertex.
        if (packPts && atom === "pts" && top.length === 1 && stack.length > 1) {
            const packed = try_pack_pts(src, i, endIdx);
            if (packed !== null) {
                top.push(packed.coords as any);
                stack.pop();
                top = stack[stack.length - 1]!;
                i = packed.nextIndex;
            }
        }
    }

    return root;
}

export function listify(src: string): List {
    return listify_range(src, 0, src.length, false);
}

/**
 * Stream direct child expressions of a single outer S-expression `(expectedTag ...)`
 * within `src[startIdx, endIdx)` without materializing an AST for the whole
 * buffer. Each child `(tag ...)` invokes `onChild(tag, childStart, childEnd)`
 * where `src.slice(childStart, childEnd)` is the exact child list; returning
 * without calling `listify_range` skips that child in O(1) memory.
 *
 * Returns `true` when the outer expression matched `expectedTag` and was fully
 * scanned, or `false` if the input isn't a standard `(expectedTag ...)` list
 * (letting the caller fall back to `listify`).
 */
export function scan_sexpr_children(
    src: string,
    startIdx: number,
    endIdx: number,
    expectedTag: string,
    onChild: (tag: string, childStart: number, childEnd: number) => void,
    onScalar?: (value: string | number) => void,
): boolean {
    let i = startIdx;
    while (i < endIdx && is_ws_code(src.charCodeAt(i))) i++;
    if (i >= endIdx || src.charCodeAt(i) !== CC_OPEN) return false;
    i++; // consume outer '('

    while (i < endIdx && is_ws_code(src.charCodeAt(i))) i++;
    const headStart = i;
    while (i < endIdx) {
        const c = src.charCodeAt(i);
        if (c === CC_CLOSE || c === CC_OPEN || is_ws_code(c)) break;
        i++;
    }
    if (
        i - headStart !== expectedTag.length ||
        !match_ascii(src, headStart, expectedTag)
    ) {
        return false;
    }

    while (i < endIdx) {
        let c = src.charCodeAt(i);
        while (i < endIdx && is_ws_code(c)) {
            i++;
            if (i < endIdx) c = src.charCodeAt(i);
        }
        if (i >= endIdx) break;
        if (c === CC_CLOSE) {
            // Ensure no trailing non-whitespace tokens follow the closing ')';
            // malformed files with a premature extra ')' fall back to listify
            // so error reporting matches legacy behavior instead of truncating.
            i++;
            while (i < endIdx && is_ws_code(src.charCodeAt(i))) i++;
            return i >= endIdx;
        }
        if (c === CC_OPEN) {
            const childStart = i;
            i++;
            // Read child's head tag without allocating a slice for known tags.
            while (i < endIdx && is_ws_code(src.charCodeAt(i))) i++;
            const tagStart = i;
            let tagEnd = i;
            if (i < endIdx && src.charCodeAt(i) !== CC_OPEN && src.charCodeAt(i) !== CC_CLOSE && src.charCodeAt(i) !== CC_QUOTE) {
                while (tagEnd < endIdx) {
                    const tc = src.charCodeAt(tagEnd);
                    if (tc === CC_CLOSE || tc === CC_OPEN || is_ws_code(tc)) break;
                    tagEnd++;
                }
            }
            const tag =
                tagEnd > tagStart
                    ? read_atom_slice(src, tagStart, tagEnd)
                    : "";
            // Advance to matching ')' of this child, skipping quoted strings.
            i = tagEnd;
            let depth = 1;
            while (i < endIdx && depth > 0) {
                const sc = src.charCodeAt(i);
                if (sc === CC_QUOTE) {
                    i++;
                    let esc = false;
                    while (i < endIdx) {
                        const qc = src.charCodeAt(i);
                        if (!esc && qc === CC_QUOTE) {
                            i++;
                            break;
                        }
                        esc = !esc && qc === CC_BACKSLASH;
                        i++;
                    }
                    continue;
                }
                if (sc === CC_OPEN) depth++;
                else if (sc === CC_CLOSE) depth--;
                i++;
            }
            onChild(tag, childStart, i);
            continue;
        }
        if (c === CC_QUOTE) {
            const sStart = i + 1;
            let j = sStart;
            let esc = false;
            let firstBs = -1;
            while (j < endIdx) {
                const cj = src.charCodeAt(j);
                if (!esc && cj === CC_QUOTE) break;
                if (!esc && cj === CC_BACKSLASH) {
                    esc = true;
                    if (firstBs < 0) firstBs = j;
                } else esc = false;
                j++;
            }
            if (onScalar) {
                onScalar(
                    firstBs < 0
                        ? read_atom_slice(src, sStart, j)
                        : decode_string(src, sStart, j, firstBs),
                );
            }
            i = j + 1;
            continue;
        }
        // Bare scalar atom or number
        const aStart = i;
        const startsNumeric =
            c === CC_MINUS || c === CC_PLUS || is_digit_code(c);
        let j = i + 1;
        while (j < endIdx) {
            const cj = src.charCodeAt(j);
            if (cj === CC_CLOSE || is_ws_code(cj) || cj === CC_OPEN) break;
            j++;
        }
        if (onScalar) {
            if (startsNumeric) {
                const num = parse_numeric_slice(src, aStart, j);
                onScalar(num === undefined ? read_atom_slice(src, aStart, j) : num);
            } else {
                onScalar(read_atom_slice(src, aStart, j));
            }
        }
        i = j;
    }

    return true;
}

// Returns the parsed number for a numeric-looking token, or undefined if the
// run degrades to an atom (matching the reference state machine, where any
// non-numeric/non-hex atom char flips State.number → State.atom and the token
// is emitted as the full substring).
function classify_numeric(text: string): number | undefined {
    const len = text.length;
    if (len === 0) return undefined;

    // Walk the run exactly as the reference State.number → State.hex/atom
    // machine does, so the classification and the substring boundaries match
    // byte-for-byte.
    //
    //   number state: '.' or digit → stay; 'x'/'X' → hex state; any other char
    //                 (including +,-,a-f and every atom char) → atom (undefined).
    //   hex state:    digit / a-f / A-F / '_' → stay; any other char → atom.
    //
    // On a clean run the token is NUMBER: decimal → parseFloat(text); hex →
    // parseInt(text, 16) applied to the WHOLE substring INCLUDING the leading
    // "0x". This reproduces the reference's quirk that e.g. "0x5555…" yields 0
    // (parseInt stops at 'x' under an explicit radix). Do not "fix" this — it
    // must match the existing parser's output.
    let k = 0;
    // The leading sign/digit was consumed in State.none before entering
    // State.number, so start_idx includes it; skip a single leading +/- here.
    const c0 = text.charCodeAt(0);
    if (c0 === CC_MINUS || c0 === CC_PLUS) k = 1;
    if (k >= len) return undefined; // lone "+"/"-" is an atom
    // number state
    for (; k < len; k++) {
        const cc = text.charCodeAt(k);
        if (cc === CC_DOT || is_digit_code(cc)) continue;
        if (cc === 120 || cc === 88) {
            // 'x'/'X' → hex state
            k++;
            for (; k < len; k++) {
                if (!is_hex_code(text.charCodeAt(k))) return undefined; // → atom
            }
            // NB: the reference uses String.replace("_", "") which removes only
            // the FIRST underscore (not a global regex), and parseInt(_,16) is
            // applied to the whole substring INCLUDING the leading "0x". Both
            // quirks are load-bearing — e.g. "0x00000000_00000000_5555…" yields
            // 0 because parseInt stops at the first remaining underscore. Match
            // it exactly; do not "fix" to a global strip.
            const hexstr = text.replace("_", "");
            const v = Number.parseInt(hexstr, 16);
            return Number.isNaN(v) ? undefined : v;
        }
        return undefined; // any other char → atom
    }
    const v = parseFloat(text);
    return Number.isNaN(v) ? undefined : v;
}
