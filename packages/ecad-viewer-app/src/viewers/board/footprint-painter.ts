/*
    Copyright (c) 2023 Alethea Katherine Flowers.
    Published under the standard MIT License.
    Full text available at: https://opensource.org/licenses/MIT
*/

/**
 * Painters for drawing board items.
 *
 * Each item class has a corresponding Painter implementation.
 */

import { Angle, BBox, Matrix3, Vec2 } from "../../base/math";
import { Color, Polygon, Polyline } from "../../graphics";
import * as board_items from "../../kicad/board";
import { ViewLayerNames } from "../base/view-layers";
import { LayerNames, ViewLayer } from "./layers";
import { BoardItemPainter } from "./painter-base";

export class FootprintPainter extends BoardItemPainter {
    classes = [board_items.Footprint];

    #items_by_layer = new WeakMap<
        board_items.Footprint,
        Map<string, unknown[]>
    >();

    /** Where each footprint is: it is painted once per layer it is on. */
    #matrices = new WeakMap<board_items.Footprint, Matrix3>();

    #bucket_items(fp: board_items.Footprint): Map<string, unknown[]> {
        let buckets = this.#items_by_layer.get(fp);
        if (buckets) return buckets;
        buckets = new Map();
        for (const item of fp.drawn_items()) {
            const item_layers = this.view_painter.layers_for(item);
            for (const layer_name of item_layers) {
                let list = buckets.get(layer_name);
                if (!list) {
                    list = [];
                    buckets.set(layer_name, list);
                }
                list.push(item);
            }
        }
        this.#items_by_layer.set(fp, buckets);
        return buckets;
    }

    layers_for(fp: board_items.Footprint): string[] {
        const buckets = this.#bucket_items(fp);
        const layers = Array.from(buckets.keys());
        // Footprint-effective DNP adds the isolated hatch layer (VAR-06).
        // Resolution is by UUID and never by reference, and an unknown
        // variant name resolves the base flags (packet 2.4).
        if (fp.effective_dnp(this.active_variant)) {
            layers.push(LayerNames.dnp);
        }
        return layers;
    }

    paint(layer: ViewLayer, fp: board_items.Footprint) {
        if (layer.name === ViewLayerNames.selection_mask) {
            this.paint_hatch(fp.bbox, layer.color, true);
            return;
        }

        if (layer.name === LayerNames.dnp) {
            this.paint_hatch(fp.bbox, layer.color, false);
            return;
        }

        const items = BoardItemPainter.is_interactive_layer(layer.name)
            ? fp.drawn_items()
            : this.#bucket_items(fp).get(layer.name);
        if (!items) return;

        let matrix = this.#matrices.get(fp);
        if (!matrix) {
            matrix = Matrix3.translation(
                fp.at.position.x,
                fp.at.position.y,
            ).rotate_self(Angle.deg_to_rad(fp.at.rotation));
            this.#matrices.set(fp, matrix);
        }

        this.gfx.state.push();
        this.gfx.state.multiply(matrix);

        for (const item of items) {
            this.view_painter.paint_item(layer, item);
        }

        this.gfx.state.pop();
    }

    /**
     * 45° diagonals clipped to `bbox` (offset = x-relative − y-relative).
     * The selection mask also fills the box; the DNP hatch stays lines-only
     * so pads, copper and silkscreen below remain readable.
     */
    paint_hatch(bbox: BBox, color: Color, fill: boolean) {
        if (fill) {
            this.gfx.polygon(Polygon.from_BBox(bbox, color));
        }
        const step = Math.max(0.4, Math.min(bbox.w, bbox.h) / 12);
        for (let offset = -bbox.h; offset <= bbox.w; offset += step) {
            const t0 = Math.max(0, offset);
            const t1 = Math.min(bbox.w, offset + bbox.h);
            if (t1 <= t0) continue;
            this.gfx.line(
                new Polyline(
                    [
                        new Vec2(bbox.x + t0, bbox.y + t0 - offset),
                        new Vec2(bbox.x + t1, bbox.y + t1 - offset),
                    ],
                    0.1,
                    color,
                ),
            );
        }
    }
}
