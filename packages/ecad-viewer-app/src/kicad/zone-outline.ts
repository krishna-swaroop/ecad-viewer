/**
 * The outline of a filled zone polygon, for drawing.
 *
 * KiCad stores a fill "fractured": every hole is joined to the outer edge by a
 * zero-width slit, so that outline and holes are one ring. A slit is a pair of
 * coincident segments walked in opposite directions; there is copper on both
 * of its sides, so it is no edge of the fill and must not be drawn as one.
 *
 * A plane carries its clearance holes at KiCad's full arc resolution, which is
 * far below a pixel until the view is zoomed well in. Coarser versions of a
 * large outline are therefore made up front, each within a known distance of
 * the exact one, and the renderer picks by zoom.
 */

/** One version of an outline. */
export interface OutlineLevel {
    /** Largest distance from the exact outline, in board units. */
    tolerance: number;
    /** Segments as x1, y1, x2, y2. */
    segments: Float32Array;
}

/** Finest first; the first level is exact. */
export type ZoneOutline = OutlineLevel[];

/** Steps between the levels, in millimetres; each level adds its own. */
const LEVEL_STEPS = [0.008, 0.012, 0.03, 0.05] as const;

/** An outline with fewer segments than this is only kept exact. */
const MIN_LEVEL_SEGMENTS = 256;

/** A coarser level must drop at least this share of the segments. */
const MIN_LEVEL_SAVING = 0.25;

/**
 * Longest run simplified in one go. Douglas-Peucker is quadratic at worst,
 * which this bounds; a run's cut points are merely kept.
 */
const MAX_RUN_POINTS = 1024;

/** KiCad's internal unit is a nanometre: coordinates are whole ones. */
const UNITS_PER_MM = 1e6;

/** Numbers distinct pairs of integers 0, 1, 2... in order of appearance. */
class PairIndex {
    size = 0;
    #a: Float64Array;
    #b: Float64Array;
    #slots: Int32Array;
    #mask: number;

    constructor(capacity: number) {
        let slots = 16;
        while (slots < capacity * 2) slots *= 2;
        this.#slots = new Int32Array(slots).fill(-1);
        this.#mask = slots - 1;
        this.#a = new Float64Array(capacity);
        this.#b = new Float64Array(capacity);
    }

    id(a: number, b: number): number {
        let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35);
        let slot = (h ^ (h >>> 13)) & this.#mask;
        for (;;) {
            const found = this.#slots[slot]!;
            if (found < 0) {
                this.#a[this.size] = a;
                this.#b[this.size] = b;
                return (this.#slots[slot] = this.size++);
            }
            if (this.#a[found] === a && this.#b[found] === b) return found;
            slot = (slot + 1) & this.#mask;
        }
    }
}

/**
 * The outline of a fractured ring (interleaved xy), without its slits.
 */
export function zone_outline(coords: Float64Array): ZoneOutline {
    let runs = edge_runs(coords);
    const exact = to_segments(runs);
    const levels: ZoneOutline = [{ tolerance: 0, segments: exact }];
    if (exact.length / 4 < MIN_LEVEL_SEGMENTS) return levels;

    // Each level simplifies the one before it, so their errors add up.
    let tolerance = 0;
    for (const step of LEVEL_STEPS) {
        tolerance += step;
        runs = runs.map((run) => simplify(run, step));
        const segments = to_segments(runs);
        const last = levels.at(-1)!.segments.length;
        if (segments.length <= last * (1 - MIN_LEVEL_SAVING)) {
            levels.push({ tolerance, segments });
        }
    }
    return levels;
}

/** Bounded runs of consecutive points joined by real edges. */
function edge_runs(coords: Float64Array): Float64Array[] {
    const n = coords.length / 2;
    const points = new PairIndex(n);
    const ids = new Int32Array(n);
    for (let i = 0; i < n; i++) {
        ids[i] = points.id(
            Math.round(coords[i * 2]! * UNITS_PER_MM),
            Math.round(coords[i * 2 + 1]! * UNITS_PER_MM),
        );
    }

    // Walks along each undirected edge, one way minus the other: a slit's two
    // sides cancel out.
    const edges = new PairIndex(n);
    const edge_of = new Int32Array(n);
    const balance = new Int32Array(n);
    for (let i = 0; i < n; i++) {
        const a = ids[i]!;
        const b = ids[i + 1 === n ? 0 : i + 1]!;
        if (a === b) {
            edge_of[i] = -1;
            continue;
        }
        const e = edges.id(Math.min(a, b), Math.max(a, b));
        edge_of[i] = e;
        balance[e]! += a < b ? 1 : -1;
    }

    const runs: Float64Array[] = [];
    let run: number[] = [];
    const flush = () => {
        if (run.length >= 4) runs.push(Float64Array.from(run));
        run = [];
    };
    for (let i = 0; i < n; i++) {
        const e = edge_of[i]!;
        // A repeated point: neither an edge nor a break.
        if (e < 0) continue;
        if (balance[e] === 0) {
            flush();
            continue;
        }
        const j = i + 1 === n ? 0 : i + 1;
        if (!run.length) run.push(coords[i * 2]!, coords[i * 2 + 1]!);
        run.push(coords[j * 2]!, coords[j * 2 + 1]!);
        if (run.length >= MAX_RUN_POINTS * 2) flush();
    }
    flush();
    return runs;
}

function to_segments(runs: Float64Array[]): Float32Array {
    let count = 0;
    for (const run of runs) count += Math.max(0, run.length / 2 - 1);
    const out = new Float32Array(count * 4);
    let o = 0;
    for (const run of runs) {
        for (let i = 0; i + 3 < run.length; i += 2) {
            out[o++] = run[i]!;
            out[o++] = run[i + 1]!;
            out[o++] = run[i + 2]!;
            out[o++] = run[i + 3]!;
        }
    }
    return out;
}

/** Douglas-Peucker. A closed run smaller than the tolerance vanishes. */
function simplify(run: Float64Array, tolerance: number): Float64Array {
    const n = run.length / 2;
    if (n < 3) return run;
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const limit = tolerance * tolerance;
    const stack = [0, n - 1];
    while (stack.length) {
        const last = stack.pop()!;
        const first = stack.pop()!;
        const ax = run[first * 2]!;
        const ay = run[first * 2 + 1]!;
        const dx = run[last * 2]! - ax;
        const dy = run[last * 2 + 1]! - ay;
        const length2 = dx * dx + dy * dy;
        let worst = limit;
        let split = -1;
        for (let i = first + 1; i < last; i++) {
            const px = run[i * 2]! - ax;
            const py = run[i * 2 + 1]! - ay;
            // Distance to the segment; to its start when the run is closed.
            const t = length2
                ? Math.max(0, Math.min(1, (px * dx + py * dy) / length2))
                : 0;
            const ex = px - t * dx;
            const ey = py - t * dy;
            const d = ex * ex + ey * ey;
            if (d > worst) {
                worst = d;
                split = i;
            }
        }
        if (split > 0) {
            keep[split] = 1;
            stack.push(first, split, split, last);
        }
    }

    const out: number[] = [];
    for (let i = 0; i < n; i++) {
        if (keep[i]) out.push(run[i * 2]!, run[i * 2 + 1]!);
    }
    if (out.length === 4 && out[0] === out[2] && out[1] === out[3]) {
        return new Float64Array(0);
    }
    return Float64Array.from(out);
}
