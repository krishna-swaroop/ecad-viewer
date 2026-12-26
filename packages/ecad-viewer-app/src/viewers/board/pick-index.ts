import { Logger } from "../../base/log";
import type { BBox, Vec2 } from "../../base/math";
import type { KicadPCB } from "../../kicad/board";
import {
    BoardBBoxVisitor,
    Depth,
    type BoardInteractiveItem,
    type NetProperty,
} from "../../kicad/board_bbox_visitor";

const log = new Logger("kicanvas:pick-index");

/** Cells along the longer side of the board. */
const GRID_CELLS = 64;
/** An item over more cells than this is kept in a list of its own. */
const MAX_ITEM_CELLS = 64;

/** A grid over the items, to look only at those near a point. */
interface Grid {
    x: number;
    y: number;
    cell: number;
    cols: number;
    rows: number;
    buckets: Map<number, BoardInteractiveItem[]>;
}

/** What can be picked on a board, and where. Made from the board alone. */
export class PickIndex {
    /** Items by depth, nearest first, in file order within each. */
    readonly by_depth = new Map<Depth, BoardInteractiveItem[]>();
    readonly by_item = new WeakMap<object, BoardInteractiveItem>();
    /** Item bounds by uuid. */
    readonly bounds = new Map<string, BBox>();
    net_info: Map<number, NetProperty> = new Map();

    #grid: Grid | null = null;
    /** Items not in the grid, in picking order. */
    #overflow: BoardInteractiveItem[] = [];
    /** Each item's place in picking order, over grid and overflow. */
    #order = new Map<BoardInteractiveItem, number>();

    constructor(readonly board: KicadPCB) {
        for (let k = Depth.START; k < Depth.END; k++) this.by_depth.set(k, []);
        try {
            this.#build();
        } catch (e) {
            log.warn(`Could not index the board for picking: ${e}`);
        }
    }

    #build() {
        const visitor = new BoardBBoxVisitor();
        visitor.visit(this.board);

        let min_x = Infinity;
        let min_y = Infinity;
        let max_x = -Infinity;
        let max_y = -Infinity;
        for (const e of visitor.interactive_items) {
            this.by_depth.get(e.depth)?.push(e);
            if (e.item) this.by_item.set(e.item, e);
            const bb = e.bbox;
            if (bb && bb.valid) {
                if (bb.x < min_x) min_x = bb.x;
                if (bb.y < min_y) min_y = bb.y;
                if (bb.x2 > max_x) max_x = bb.x2;
                if (bb.y2 > max_y) max_y = bb.y2;
            }
            const uuid =
                e.item && "uuid" in e.item
                    ? e.item.uuid
                    : e.item && "tstamp" in e.item
                      ? e.item.tstamp
                      : undefined;
            if (uuid) this.bounds.set(uuid, e.item!.bbox);
        }
        this.#build_grid(min_x, min_y, max_x - min_x, max_y - min_y);
        this.net_info = visitor.net_info;
    }

    #build_grid(x: number, y: number, width: number, height: number) {
        if (!(width > 0 && height > 0 && width + height < Infinity)) return;
        const cell = Math.max(width, height) / GRID_CELLS;
        const cols = Math.max(1, Math.ceil(width / cell));
        const rows = Math.max(1, Math.ceil(height / cell));
        const buckets = new Map<number, BoardInteractiveItem[]>();
        const col = (at: number) =>
            Math.max(0, Math.min(cols - 1, Math.floor((at - x) / cell)));
        const row = (at: number) =>
            Math.max(0, Math.min(rows - 1, Math.floor((at - y) / cell)));

        for (const items of this.by_depth.values()) {
            for (const e of items) {
                this.#order.set(e, this.#order.size);
                const bb = e.bbox;
                if (!bb || !bb.valid) {
                    this.#overflow.push(e);
                    continue;
                }
                const [c0, c1] = [col(bb.x), col(bb.x2)];
                const [r0, r1] = [row(bb.y), row(bb.y2)];
                // Large copper zones span most of the board.
                if ((c1 - c0 + 1) * (r1 - r0 + 1) > MAX_ITEM_CELLS) {
                    this.#overflow.push(e);
                    continue;
                }
                for (let r = r0; r <= r1; r++) {
                    for (let c = c0; c <= c1; c++) {
                        const bucket = buckets.get(r * cols + c);
                        if (bucket) bucket.push(e);
                        else buckets.set(r * cols + c, [e]);
                    }
                }
            }
        }
        this.#grid = { x, y, cell, cols, rows, buckets };
    }

    /** The first item in picking order at `pos` on any of `layers`. */
    find(pos: Vec2, layers: ReadonlySet<string>): BoardInteractiveItem | null {
        const hit = (e: BoardInteractiveItem) => {
            if (!e.contains(pos)) return false;
            for (const layer of layers) if (e.is_on_layer(layer)) return true;
            return false;
        };
        if (!this.#grid) {
            for (const items of this.by_depth.values()) {
                const found = items.find(hit);
                if (found) return found;
            }
            return null;
        }

        const { x, y, cell, cols, rows, buckets } = this.#grid;
        const c = Math.floor((pos.x - x) / cell);
        const r = Math.floor((pos.y - y) / cell);
        const near =
            c >= 0 && c < cols && r >= 0 && r < rows
                ? buckets.get(r * cols + c)?.find(hit)
                : undefined;
        const limit = near ? this.#order.get(near)! : Infinity;
        for (const e of this.#overflow) {
            if (this.#order.get(e)! >= limit) break;
            if (hit(e)) return e;
        }
        return near ?? null;
    }
}
