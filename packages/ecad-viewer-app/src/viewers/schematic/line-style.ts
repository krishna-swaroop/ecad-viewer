/*
    Dashed and dotted schematic lines, cut the way STROKE_PARAMS::Stroke cuts
    them: every segment starts its own pattern, and dash, dot and gap lengths
    are multiples of the line width (RENDER_SETTINGS::GetDashLength and co.).
*/

import { Vec2 } from "../../base/math";
import type { LineStyle } from "../../kicad/netclass";

/** `.kicad_pro` `schematic.drawing` ratios; KiCad's defaults are ISO 128-2. */
export interface DashRatios {
    dash: number;
    gap: number;
}

export const DEFAULT_DASH_RATIOS: DashRatios = { dash: 12, gap: 3 };

/** RENDER_SETTINGS' ISO 128-2 correction for round line caps. */
const CORRECTION = 1;

/** A `.kicad_sch` stroke type as a style; undefined for `default`. */
export function stroke_line_style(
    type: string | undefined,
): LineStyle | undefined {
    switch (type) {
        case "solid":
        case "dash":
        case "dot":
        case "dash_dot":
        case "dash_dot_dot":
            return type;
        default:
            return undefined;
    }
}

/** On/off lengths of one pattern repeat, starting with "on". */
function pattern(style: LineStyle, width: number, ratios: DashRatios) {
    const dash = Math.max(ratios.dash - CORRECTION, 1) * width;
    const gap = Math.max(ratios.gap + CORRECTION, 1) * width;
    const dot = Math.max(1 - CORRECTION, 0.2) * width;
    switch (style) {
        case "dash":
            return [dash, gap];
        case "dot":
            return [dot, gap];
        case "dash_dot":
            return [dash, gap, dot, gap];
        case "dash_dot_dot":
            return [dash, gap, dot, gap, dot, gap];
        default:
            return [];
    }
}

/**
 * The visible pieces of a polyline drawn in `style`. A solid line is one
 * piece, the polyline itself.
 */
export function styled_pieces(
    pts: readonly Vec2[],
    style: LineStyle,
    width: number,
    ratios: DashRatios = DEFAULT_DASH_RATIOS,
): Vec2[][] {
    const steps = pattern(style, width, ratios);
    if (!steps.length || width <= 0) return [[...pts]];

    const pieces: Vec2[][] = [];
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!;
        const b = pts[i]!;
        const length = b.sub(a).magnitude;
        if (length == 0) continue;
        const dir = b.sub(a).multiply(1 / length);
        let at = 0;
        for (let k = 0; at < length; k++) {
            const step = steps[k % steps.length]!;
            if (k % 2 == 0) {
                const end = Math.min(at + step, length);
                pieces.push([
                    a.add(dir.multiply(at)),
                    a.add(dir.multiply(end)),
                ]);
            }
            at += step;
        }
    }
    return pieces;
}
