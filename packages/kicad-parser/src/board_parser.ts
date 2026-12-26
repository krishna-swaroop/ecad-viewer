/*
    Copyright (c) 2023 Alethea Katherine Flowers.
    Published under the standard MIT License.
    Full text available at: https://opensource.org/licenses/MIT
*/

import * as B from "./proto/board";
import {
    P,
    type Parseable,
    T,
    type CompiledSchema,
    compile_schema,
    parse_expr,
    parse_with,
} from "./sexpr";
import {
    parseAt,
    parseEffects,
    parsePaper,
    parseStroke,
    parseTitleBlock,
} from "./common";
import {
    listify,
    listify_range,
    release_pts_scratch,
    scan_sexpr_children,
    type List,
} from "./tokenizer";
import { CHUNK_END, chunk_end_at } from "./board_split";
import { ecadPerfLog, isEcadPerfLogEnabled } from "./perf_log";

function parseLayer(expr: Parseable): B.I_Layer {
    return parse_expr(
        expr,
        P.positional("ordinal", T.number),
        P.positional("canonical_name", T.string),
        P.positional("type", T.string),
        P.positional("user_name", T.string),
    ) as unknown as B.I_Layer;
}

function parseStackupLayer(expr: Parseable): B.I_StackupLayer {
    return parse_expr(
        expr,
        P.positional("name", T.string),
        P.pair("type", T.string),
        P.pair("color", T.string),
        P.pair("thickness", T.number),
        P.pair("material", T.string),
        P.pair("epsilon_r", T.number),
        P.pair("loss_tangent", T.number),
    ) as unknown as B.I_StackupLayer;
}

function parseStackup(expr: Parseable): B.I_Stackup {
    return parse_expr(
        expr,
        P.start("stackup"),
        P.collection("layers", "layer", T.item(parseStackupLayer)),
        P.pair("copper_finish", T.string),
        P.pair("dielectric_constraints", T.boolean),
        P.pair("edge_connector", T.string),
        P.pair("castellated_pads", T.boolean),
        P.pair("edge_plating", T.boolean),
    ) as unknown as B.I_Stackup;
}

function parsePCBPlotParams(expr: Parseable): B.I_PCBPlotParams {
    return parse_expr(
        expr,
        P.start("pcbplotparams"),
        P.pair("layerselection", T.number),
        P.pair("disableapertmacros", T.boolean),
        P.pair("usegerberextensions", T.boolean),
        P.pair("usegerberattributes", T.boolean),
        P.pair("usegerberadvancedattributes", T.boolean),
        P.pair("creategerberjobfile", T.boolean),
        P.pair("gerberprecision", T.number),
        P.pair("svguseinch", T.boolean),
        P.pair("svgprecision", T.number),
        P.pair("excludeedgelayer", T.boolean),
        P.pair("plotframeref", T.boolean),
        P.pair("viasonmask", T.boolean),
        P.pair("mode", T.number),
        P.pair("useauxorigin", T.boolean),
        P.pair("hpglpennumber", T.number),
        P.pair("hpglpenspeed", T.number),
        P.pair("hpglpendiameter", T.number),
        P.pair("dxfpolygonmode", T.boolean),
        P.pair("dxfimperialunits", T.boolean),
        P.pair("dxfusepcbnewfont", T.boolean),
        P.pair("psnegative", T.boolean),
        P.pair("psa4output", T.boolean),
        P.pair("plotreference", T.boolean),
        P.pair("plotvalue", T.boolean),
        P.pair("plotinvisibletext", T.boolean),
        P.pair("sketchpadsonfab", T.boolean),
        P.pair("subtractmaskfromsilk", T.boolean),
        P.pair("outputformat", T.number),
        P.pair("mirror", T.boolean),
        P.pair("drillshape", T.number),
        P.pair("scaleselection", T.number),
        P.pair("outputdirectory", T.string),
        P.pair("plot_on_all_layers_selection", T.number),
        P.pair("dashed_line_dash_ratio", T.number),
        P.pair("dashed_line_gap_ratio", T.number),
        P.pair("pdf_front_fp_property_popups", T.boolean),
        P.pair("pdf_back_fp_property_popups", T.boolean),
        P.pair("plotfptext", T.boolean),
    ) as unknown as B.I_PCBPlotParams;
}

function parseSetup(expr: Parseable): B.I_Setup {
    return parse_expr(
        expr,
        P.start("setup"),
        P.pair("pad_to_mask_clearance", T.number),
        P.pair("solder_mask_min_width", T.number),
        P.pair("pad_to_paste_clearance", T.number),
        P.pair("pad_to_paste_clearance_ratio", T.number),
        P.vec2("aux_axis_origin"),
        P.vec2("grid_origin"),
        P.item("pcbplotparams", parsePCBPlotParams),
        P.item("stackup", parseStackup),
        P.pair("allow_soldermask_bridges_in_footprints", T.boolean),
    ) as unknown as B.I_Setup;
}

const NET_REF_SCHEMA = compile_schema(
    P.start("net"),
    P.positional("number_or_name", T.any),
    P.positional("name", T.string),
);

function parseNet(expr: Parseable): B.I_Net {
    // Classic: (net 5 "GND"). KiCad 9+/10 often omit the top-level nets
    // table entirely and only emit name-form refs elsewhere.
    const parsed = parse_with(expr, NET_REF_SCHEMA) as {
        number_or_name?: number | string;
        name?: string;
    };
    if (typeof parsed.number_or_name === "number") {
        return {
            number: parsed.number_or_name,
            name: parsed.name ?? "",
        };
    }
    if (typeof parsed.number_or_name === "string") {
        return { number: 0, name: parsed.number_or_name };
    }
    return { number: 0, name: parsed.name ?? "" };
}

function parseNetReference(expr: Parseable): B.I_Net {
    return parseNet(expr);
}

const LINE_SCHEMAS = new Map<string, CompiledSchema>();
function getLineSchema(start: string): CompiledSchema {
    let s = LINE_SCHEMAS.get(start);
    if (!s) {
        s = compile_schema(
            P.start(start),
            P.pair("layer", T.string),
            P.pair("tstamp", T.string),
            P.pair("uuid", T.string),
            P.atom("locked"),
            P.vec2("start"),
            P.vec2("end"),
            P.pair("width", T.number),
            P.item("stroke", parseStroke),
        );
        LINE_SCHEMAS.set(start, s);
    }
    return s;
}

function parseLine(expr: Parseable, start: string): B.I_Line {
    return parse_with(expr, getLineSchema(start)) as unknown as B.I_Line;
}

function parse_gr_Line(expr: Parseable) {
    return parseLine(expr, "gr_line");
}

function parse_fp_Line(expr: Parseable) {
    return parseLine(expr, "fp_line");
}

const CIRCLE_SCHEMAS = new Map<string, CompiledSchema>();
function getCircleSchema(start: string): CompiledSchema {
    let s = CIRCLE_SCHEMAS.get(start);
    if (!s) {
        s = compile_schema(
            P.start(start),
            P.pair("layer", T.string),
            P.pair("tstamp", T.string),
            P.pair("uuid", T.string),
            P.atom("locked"),
            P.vec2("center"),
            P.vec2("end"),
            P.pair("width", T.number),
            P.pair("fill", T.string),
            P.item("stroke", parseStroke),
        );
        CIRCLE_SCHEMAS.set(start, s);
    }
    return s;
}

function parseCircle(expr: Parseable, start: string): B.I_Circle {
    return parse_with(expr, getCircleSchema(start)) as unknown as B.I_Circle;
}

function parse_gr_Circle(expr: Parseable) {
    return parseCircle(expr, "gr_circle");
}
function parse_fp_Circle(expr: Parseable): B.I_Circle {
    return parseCircle(expr, "fp_circle");
}

const ARC_SCHEMAS = new Map<string, CompiledSchema>();
function getArcSchema(start: string): CompiledSchema {
    let s = ARC_SCHEMAS.get(start);
    if (!s) {
        s = compile_schema(
            P.start(start),
            P.pair("layer", T.string),
            P.pair("tstamp", T.string),
            P.pair("uuid", T.string),
            P.atom("locked"),
            P.vec2("start"),
            P.vec2("mid"),
            P.vec2("end"),
            P.pair("angle", T.number),
            P.pair("width", T.number),
            P.item("stroke", parseStroke),
        );
        ARC_SCHEMAS.set(start, s);
    }
    return s;
}

function parseArc(expr: Parseable, start: string): B.I_Arc {
    return parse_with(expr, getArcSchema(start)) as unknown as B.I_Arc;
}

function parse_gr_Arc(expr: Parseable) {
    return parseArc(expr, "gr_arc");
}

function parse_fp_Arc(expr: Parseable) {
    return parseArc(expr, "fp_arc");
}

function parse_poly_Arc(expr: Parseable) {
    return parseArc(expr, "arc");
}

function unpackCoordsToVec2(coords: Float64Array): { x: number; y: number }[] {
    const n = coords.length >> 1;
    const out = new Array<{ x: number; y: number }>(n);
    for (let i = 0; i < n; i++) {
        out[i] = { x: coords[i * 2]!, y: coords[i * 2 + 1]! };
    }
    return out;
}

const POLY_PTS_SCHEMA = compile_schema(
    P.start("pts"),
    P.collection("items", "xy", T.vec2),
    P.collection("items", "arc", T.item(parse_poly_Arc)),
);

const POLY_SCHEMAS = new Map<string, CompiledSchema>();
function getPolySchema(start: string): CompiledSchema {
    let s = POLY_SCHEMAS.get(start);
    if (!s) {
        s = compile_schema(
            P.start(start),
            P.pair("layer", T.string),
            P.pair("tstamp", T.string),
            P.pair("uuid", T.string),
            P.atom("locked"),
            P.expr("pts", (obj, name, expr) => {
                if (
                    Array.isArray(expr) &&
                    expr.length === 2 &&
                    (expr[1] as unknown) instanceof Float64Array
                ) {
                    return unpackCoordsToVec2(
                        expr[1] as unknown as Float64Array,
                    );
                }
                const parsed = parse_with(expr as List, POLY_PTS_SCHEMA);
                return (parsed as { items: any[] })?.["items"];
            }),
            P.pair("width", T.number),
            P.pair("fill", T.string),
            P.atom("island"),
            P.item("stroke", parseStroke),
        );
        POLY_SCHEMAS.set(start, s);
    }
    return s;
}

function parsePoly(expr: Parseable, start: string): B.I_Poly {
    return parse_with(expr, getPolySchema(start)) as unknown as B.I_Poly;
}

function parse_gr_poly(expr: Parseable) {
    return parsePoly(expr, "gr_poly");
}

function parse_fp_poly(expr: Parseable) {
    return parsePoly(expr, "fp_poly");
}

function parseCurve(expr: Parseable, start: string): B.I_Curve {
    const parsed = parse_expr(
        expr,
        P.start(start),
        P.pair("layer", T.string),
        P.pair("tstamp", T.string),
        P.pair("uuid", T.string),
        P.atom("locked"),
        P.expr("pts", (_obj, _name, e) => {
            if (
                Array.isArray(e) &&
                e.length === 2 &&
                (e[1] as unknown) instanceof Float64Array
            ) {
                return unpackCoordsToVec2(e[1] as unknown as Float64Array);
            }
            return (e as List[]).slice(1).map((n) => T.vec2(_obj, _name, n));
        }),
        P.pair("width", T.number),
        P.item("stroke", parseStroke),
    ) as unknown as B.I_Curve;
    return { ...parsed, shape: "curve" };
}

function parse_gr_curve(expr: Parseable) {
    return parseCurve(expr, "gr_curve");
}

function parse_fp_curve(expr: Parseable) {
    return parseCurve(expr, "fp_curve");
}

function parse_polygon(expr: Parseable) {
    return parsePoly(expr, "polygon");
}

const FILLED_POLYGON_SCHEMA = compile_schema(
    P.start("filled_polygon"),
    P.pair("layer", T.string),
    P.pair("tstamp", T.string),
    P.pair("uuid", T.string),
    P.atom("locked"),
    P.expr("pts", (obj, _name, ptsExpr) => {
        if (Array.isArray(ptsExpr) && ptsExpr[0] === "pts") {
            if (
                ptsExpr.length === 2 &&
                (ptsExpr[1] as unknown) instanceof Float64Array
            ) {
                obj["coords"] = ptsExpr[1];
                return [];
            }
            let xyCount = 0;
            let hasArc = false;
            for (let i = 1; i < ptsExpr.length; i++) {
                const el = ptsExpr[i];
                if (Array.isArray(el)) {
                    if (el[0] === "xy") {
                        xyCount++;
                    } else if (el[0] === "arc") {
                        hasArc = true;
                        break;
                    }
                }
            }
            if (!hasArc) {
                const coords = new Float64Array(xyCount * 2);
                let idx = 0;
                for (let i = 1; i < ptsExpr.length; i++) {
                    const el = ptsExpr[i];
                    if (Array.isArray(el) && el[0] === "xy") {
                        coords[idx++] = (el[1] as number) || 0;
                        coords[idx++] = (el[2] as number) || 0;
                    }
                }
                obj["coords"] = coords;
                return [];
            }
        }
        const parsed = parse_with(ptsExpr as List, POLY_PTS_SCHEMA);
        return (parsed as { items: any[] })?.["items"];
    }),
    P.pair("width", T.number),
    P.pair("fill", T.string),
    P.atom("island"),
    P.item("stroke", parseStroke),
);

function parse_filled_polygon(expr: Parseable): B.I_Poly {
    return parse_with(expr, FILLED_POLYGON_SCHEMA) as unknown as B.I_Poly;
}

const RECT_SCHEMAS = new Map<string, CompiledSchema>();
function getRectSchema(start: string): CompiledSchema {
    let s = RECT_SCHEMAS.get(start);
    if (!s) {
        s = compile_schema(
            P.start(start),
            P.pair("layer", T.string),
            P.pair("tstamp", T.string),
            P.pair("uuid", T.string),
            P.atom("locked"),
            P.vec2("start"),
            P.vec2("end"),
            P.pair("width", T.number),
            P.pair("fill", T.string),
            P.item("stroke", parseStroke),
        );
        RECT_SCHEMAS.set(start, s);
    }
    return s;
}

function parseRect(expr: Parseable, start: string): B.I_Rect {
    return parse_with(expr, getRectSchema(start)) as unknown as B.I_Rect;
}

function parse_gr_Rect(expr: Parseable) {
    return parseRect(expr, "gr_rect");
}

function parse_fp_Rect(expr: Parseable) {
    return parseRect(expr, "fp_rect");
}

function parseTextRenderCache(expr: Parseable): B.I_TextRenderCache {
    return parse_expr(
        expr,
        P.start("render_cache"),
        P.positional("text", T.string),
        P.positional("angle", T.number),
        P.pair("uuid", T.string),
        P.collection("polygons", "polygon", T.item(parse_polygon)),
    ) as unknown as B.I_TextRenderCache;
}

const FP_TEXT_SCHEMA = compile_schema(
    P.start("fp_text"),
    P.atom("locked"),
    P.positional("type", T.string), // reference, value, user
    P.positional("text", T.string),
    P.item("at", parseAt),
    P.atom("hide"),
    P.atom("unlocked"),
    P.pair("uuid", T.string),
    P.object(
        "layer",
        {},
        P.start("layer"),
        P.positional("name", T.string),
        P.atom("knockout"),
    ),
    P.pair("tstamp", T.string),
    P.item("effects", parseEffects),
    P.item("render_cache", parseTextRenderCache),
);

function parseFpText(expr: Parseable): B.I_FpText {
    return parse_with(expr, FP_TEXT_SCHEMA) as unknown as B.I_FpText;
}

const GR_TEXT_SCHEMA = compile_schema(
    P.start("gr_text"),
    P.positional("text", T.string),
    P.item("at", parseAt),
    P.object(
        "layer",
        {},
        P.start("layer"),
        P.positional("name", T.string),
        P.atom("knockout"),
    ),
    P.atom("unlocked"),
    P.atom("hide"),
    P.atom("locked"),
    P.item("effects", parseEffects),
    P.pair("tstamp", T.string),
    P.pair("uuid", T.string),
    P.item("render_cache", parseTextRenderCache),
);

function parseGrText(expr: Parseable): B.I_GrText {
    return parse_with(expr, GR_TEXT_SCHEMA) as unknown as B.I_GrText;
}

function parseDimension(expr: Parseable): B.I_Dimension {
    return parse_expr(
        expr,
        P.start("dimension"),
        P.atom("locked"),
        P.positional("type", T.string), // aligned, leader, etc
        P.pair("layer", T.string),
        P.pair("tstamp", T.string),
        P.pair("uuid", T.string),
        P.collection("pts", "pts", (obj, name, e) => {
            if (
                Array.isArray(e) &&
                e.length === 2 &&
                (e[1] as unknown) instanceof Float64Array
            ) {
                return unpackCoordsToVec2(e[1] as unknown as Float64Array);
            }
            return parse_expr(e as any, P.collection("points", "xy", T.vec2))[
                "points"
            ];
        }),
        P.pair("height", T.number),
        P.pair("orientation", T.number),
        P.pair("leader_length", T.number),
        P.item("gr_text", parseGrText),
        P.object(
            "format",
            {},
            P.start("format"),
            P.pair("prefix", T.string),
            P.pair("suffix", T.string),
            P.pair("units", T.number),
            P.pair("units_format", T.number),
            P.pair("precision", T.number),
            P.pair("override_value", T.string),
            P.pair("suppress_zeroes", T.boolean),
        ),
        P.object(
            "style",
            {},
            P.start("style"),
            P.pair("thickness", T.number),
            P.pair("arrow_length", T.number),
            P.pair("text_position_mode", T.number),
            P.pair("extension_height", T.number),
            P.pair("text_frame", T.number),
            P.pair("extension_offset", T.number),
            P.pair("keep_text_aligned", T.boolean),
        ),
    ) as unknown as B.I_Dimension;
}

const PAD_PRIMITIVES_SCHEMA = compile_schema(
    P.start("primitives"),
    P.collection("items", "gr_line", T.item(parse_gr_Line)),
    P.collection("items", "gr_circle", T.item(parse_gr_Circle)),
    P.collection("items", "gr_arc", T.item(parse_gr_Arc)),
    P.collection("items", "gr_rect", T.item(parse_gr_Rect)),
    P.collection("items", "gr_poly", T.item(parse_gr_poly)),
);

const PAD_SCHEMA = compile_schema(
    P.start("pad"),
    P.positional("number", T.string),
    P.positional("type", T.string),
    P.positional("shape", T.string),
    P.atom("locked"),
    P.item("at", parseAt),
    P.vec2("size"),
    P.vec2("rect_delta"),
    P.list("layers", T.string),
    P.pair("remove_unused_layers", T.boolean),
    P.pair("keep_end_layers", T.boolean),
    P.pair("roundrect_rratio", T.number),
    P.pair("chamfer_ratio", T.number),
    P.object(
        "chamfer",
        {},
        P.start("chamfer"),
        P.atom("top_left"),
        P.atom("top_right"),
        P.atom("bottom_right"),
        P.atom("bottom_left"),
    ),
    P.pair("pinfunction", T.string),
    P.pair("pintype", T.string),
    P.pair("die_length", T.number),
    P.pair("solder_mask_margin", T.number),
    P.pair("solder_paste_margin", T.number),
    P.pair("solder_paste_margin_ratio", T.number),
    P.pair("clearance", T.number),
    P.pair("thermal_width", T.number),
    P.pair("thermal_gap", T.number),
    P.pair("thermal_bridge_angle", T.number),
    P.pair("zone_connect", T.number),
    P.object(
        "drill",
        {},
        P.start("drill"),
        P.atom("oval"),
        P.positional("diameter", T.number),
        P.positional("width", T.number),
        P.vec2("offset"),
    ),
    P.item("net", parseNetReference),
    P.object(
        "options",
        {},
        P.start("options"),
        P.pair("clearance", T.string),
        P.pair("anchor", T.string),
    ),
    P.expr("primitives", (_obj, _name, expr) => {
        const parsed = parse_with(expr as List, PAD_PRIMITIVES_SCHEMA);
        return (parsed as { items: any[] })?.["items"];
    }),
    P.pair("tstamp", T.string),
    P.pair("uuid", T.string),
);

function parsePad(expr: Parseable): B.I_Pad {
    return parse_with(expr, PAD_SCHEMA) as unknown as B.I_Pad;
}

const MODEL_SCHEMA = compile_schema(
    P.start("model"),
    P.positional("filename", T.string),
    P.object(
        "offset",
        {},
        P.start("offset"),
        P.collection("xyz", "xyz", T.number),
    ),
    P.object(
        "scale",
        {},
        P.start("scale"),
        P.collection("xyz", "xyz", T.number),
    ),
    P.object(
        "rotate",
        {},
        P.start("rotate"),
        P.collection("xyz", "xyz", T.number),
    ),
    P.atom("hide"),
    P.pair("opacity", T.number),
);

function parseModel(expr: Parseable): B.I_Model {
    return parse_with(expr, MODEL_SCHEMA) as unknown as B.I_Model;
}

const PROPERTY_KICAD8_SCHEMA = compile_schema(
    P.start("property"),
    P.positional("name", T.string),
    P.positional("value", T.string),
    P.item("at", parseAt),
    P.atom("unlocked"),
    P.object(
        "layer",
        {},
        P.start("layer"),
        P.positional("name", T.string),
        P.atom("knockout"),
    ),
    P.atom("hide"),
    P.pair("uuid", T.string),
    P.item("effects", parseEffects),
    P.item("render_cache", parseTextRenderCache),
);

function parsePropertyKicad8(expr: Parseable): B.I_Property_Kicad_8 {
    return parse_with(
        expr,
        PROPERTY_KICAD8_SCHEMA,
    ) as unknown as B.I_Property_Kicad_8;
}

const ZONE_FILL_SCHEMA = compile_schema(
    P.start("fill"),
    P.positional("fill", T.boolean),
    P.pair("mode", T.string),
    P.pair("thermal_gap", T.number),
    P.pair("thermal_bridge_width", T.number),
    P.object(
        "smoothing",
        {},
        P.start("smoothing"),
        P.positional("style", T.string),
        P.pair("radius", T.number),
    ),
    P.pair("radius", T.number),
    P.pair("island_removal_mode", T.number),
    P.pair("island_area_min", T.number),
    P.pair("hatch_thickness", T.number),
    P.pair("hatch_gap", T.number),
    P.pair("hatch_orientation", T.number),
    P.pair("hatch_smoothing_level", T.number),
    P.pair("hatch_smoothing_value", T.number),
    P.pair("hatch_border_algorithm", T.string),
    P.pair("hatch_min_hole_area", T.number),
    P.pair("uuid", T.string),
);

function parseZoneFill(expr: Parseable): B.I_ZoneFill {
    return parse_with(expr, ZONE_FILL_SCHEMA) as unknown as B.I_ZoneFill;
}

const ZONE_KEEPOUT_SCHEMA = compile_schema(
    P.start("keepout"),
    P.pair("tracks", T.string),
    P.pair("vias", T.string),
    P.pair("pads", T.string),
    P.pair("copperpour", T.string),
    P.pair("footprints", T.string),
    P.pair("uuid", T.string),
);

function parseZoneKeepout(expr: Parseable): B.I_ZoneKeepout {
    return parse_with(expr, ZONE_KEEPOUT_SCHEMA) as unknown as B.I_ZoneKeepout;
}

const ZONE_SCHEMA = compile_schema(
    P.start("zone"),
    P.atom("locked"),
    P.pair("net", T.net),
    P.pair("net_name", T.string),
    P.pair("name", T.string),
    P.pair("layer", T.string),
    P.list("layers", T.string),
    P.object(
        "hatch",
        {},
        P.start("hatch"),
        P.positional("style", T.string),
        P.positional("pitch", T.number),
    ),
    P.pair("priority", T.number),
    P.object(
        "connect_pads",
        {},
        P.start("connect_pads"),
        P.positional("type", T.string),
        P.pair("clearance", T.number),
    ),
    P.pair("min_thickness", T.number),
    P.pair("filled_areas_thickness", T.boolean),
    P.item("keepout", parseZoneKeepout),
    P.item("fill", parseZoneFill),
    P.collection("polygons", "polygon", T.item(parse_polygon)),
    P.collection(
        "filled_polygons",
        "filled_polygon",
        T.item(parse_filled_polygon),
    ),
    P.pair("tstamp", T.string),
    P.pair("uuid", T.string),
);

function parseZone(expr: Parseable): B.I_Zone {
    return parse_with(expr, ZONE_SCHEMA) as unknown as B.I_Zone;
}

function parseZoneStreamed(src: string, start: number, end: number): B.I_Zone {
    const out: Record<string, any> = {};
    const defs = ZONE_SCHEMA.defs_map;
    const ok = scan_sexpr_children(
        src,
        start,
        end,
        "zone",
        (tag, cStart, cEnd) => {
            const def = defs.get(tag);
            if (!def) return;
            const child = listify_range(src, cStart, cEnd, true)[0];
            if (child !== undefined) {
                out[def.name] = def.fn(out, def.name, child);
            }
        },
        (scalar) => {
            if (typeof scalar === "string") {
                const def = defs.get(scalar);
                if (def) out[def.name] = def.fn(out, def.name, scalar);
            }
        },
    );
    if (!ok) {
        const expr = listify_range(src, start, end, true)[0] as List;
        return parseZone(expr);
    }
    return out as unknown as B.I_Zone;
}

/**
 * KiCad reads the booleans of a footprint variant record with
 * `parseMaybeAbsentBool(true)`: a bare `(dnp)` means true. Its writer always
 * spells `yes`/`no`, so this only matters for hand-edited files.
 */
function maybeAbsentBool(
    obj: Record<string, any>,
    name: string,
    e: unknown,
): boolean {
    const value = (e as any[])[1];
    return value === undefined ? true : T.boolean(obj, name, value);
}

function parseFootprintVariantField(
    expr: Parseable,
): B.I_FootprintVariantField {
    const parsed = parse_expr(
        expr,
        P.start("field"),
        P.pair("name", T.string),
        P.pair("value", T.string),
    );
    return { name: parsed["name"] ?? "", value: parsed["value"] ?? "" };
}

function parseFootprintVariant(expr: Parseable): B.I_FootprintVariant {
    const parsed = parse_expr(
        expr,
        P.start("variant"),
        P.pair("name", T.string),
        P.expr("dnp", maybeAbsentBool),
        P.expr("exclude_from_bom", maybeAbsentBool),
        P.expr("exclude_from_pos_files", maybeAbsentBool),
        P.collection("fields", "field", T.item(parseFootprintVariantField)),
    );
    const variant: B.I_FootprintVariant = {
        name: parsed["name"] ?? "",
        fields: parsed["fields"] ?? [],
    };
    for (const token of [
        "dnp",
        "exclude_from_bom",
        "exclude_from_pos_files",
    ] as const) {
        if (parsed[token] !== undefined) variant[token] = parsed[token];
    }
    return variant;
}

function parseBoardVariant(expr: Parseable): B.I_BoardVariant {
    const parsed = parse_expr(
        expr,
        P.start("variant"),
        P.pair("name", T.string),
        P.pair("description", T.string),
    );
    const variant: B.I_BoardVariant = { name: parsed["name"] ?? "" };
    if (parsed["description"] !== undefined)
        variant.description = parsed["description"];
    return variant;
}

const FOOTPRINT_SCHEMA = compile_schema(
    P.start("footprint"),
    P.positional("library_link", T.string),
    P.pair("version", T.number),
    P.pair("embedded_fonts", T.boolean),
    P.pair("generator", T.string),
    P.atom("locked"),
    P.atom("placed"),
    P.pair("layer", T.string),
    P.pair("tedit", T.string),
    P.pair("tstamp", T.string),
    P.item("at", parseAt),
    P.pair("uuid", T.string),
    P.pair("descr", T.string),
    P.pair("tags", T.string),
    P.pair("sheetname", T.string),
    P.pair("sheetfile", T.string),
    P.pair("path", T.string),
    P.pair("autoplace_cost90", T.number),
    P.pair("autoplace_cost180", T.number),
    P.pair("solder_mask_margin", T.number),
    P.pair("solder_paste_margin", T.number),
    P.pair("solder_paste_margin_ratio", T.number, {
        legacy: ["solder_paste_ratio"],
    }),
    P.pair("clearance", T.number),
    P.pair("zone_connect", T.number),
    P.pair("thermal_width", T.number),
    P.pair("thermal_gap", T.number),
    P.object(
        "attr",
        {},
        P.start("attr"),
        P.atom("through_hole"),
        P.atom("smd"),
        P.atom("virtual"),
        P.atom("board_only"),
        P.atom("exclude_from_pos_files"),
        P.atom("exclude_from_bom"),
        P.atom("dnp"),
        P.atom("allow_solder_mask_bridges"),
        P.atom("allow_missing_courtyard"),
    ),
    P.collection("variants", "variant", T.item(parseFootprintVariant)),
    P.dict("properties", "property", T.string),
    P.collection("properties_kicad_8", "property", T.item(parsePropertyKicad8)),
    P.collection("drawings", "fp_line", T.item(parse_fp_Line)),
    P.collection("drawings", "fp_circle", T.item(parse_fp_Circle)),
    P.collection("drawings", "fp_arc", T.item(parse_fp_Arc)),
    P.collection("drawings", "fp_poly", T.item(parse_fp_poly)),
    P.collection("drawings", "fp_rect", T.item(parse_fp_Rect)),
    P.collection("drawings", "fp_curve", T.item(parse_fp_curve)),
    P.collection("fp_texts", "fp_text", T.item(parseFpText)),
    P.collection("zones", "zone", T.item(parseZone)),
    P.collection("models", "model", T.item(parseModel)),
    P.collection("pads", "pad", T.item(parsePad)),
);

function parseFootprint(expr: Parseable): B.I_Footprint {
    return parse_with(expr, FOOTPRINT_SCHEMA) as unknown as B.I_Footprint;
}

/** Whether the property at `src[start, end)` is hidden, or null if unclear. */
function scan_property(
    src: string,
    start: number,
    end: number,
): { hide: boolean; name?: string; value?: string } | null {
    const words: (string | number)[] = [];
    let hide = false;
    let clear = true;
    const ok = scan_sexpr_children(
        src,
        start,
        end,
        "property",
        (tag, tag_start, tag_end) => {
            if (tag !== "hide") return;
            // Any other spelling is left to the full parser.
            if (src.slice(tag_start, tag_end) === "(hide yes)") hide = true;
            else clear = false;
        },
        (word) => words.push(word),
    );
    // Name and value only: a bare flag may follow them in older files.
    if (!ok || !clear || words.length !== 2) return null;
    const [name, value] = words;
    if (typeof name !== "string" || typeof value !== "string") return null;
    // parse_with() would take these for flags of the property.
    if (PROPERTY_KICAD8_SCHEMA.defs_map.has(name)) return null;
    if (PROPERTY_KICAD8_SCHEMA.defs_map.has(value)) return null;
    return { hide, name, value };
}

/**
 * Parse the footprint at `src[start, end)`, leaving its hidden properties as
 * text (see I_Footprint.hidden_properties).
 */
function parseFootprintDeferred(
    src: string,
    start: number,
    end: number,
): B.I_Footprint {
    const out: Record<string, any> = {};
    const defs = FOOTPRINT_SCHEMA.defs_map;
    const hidden: B.I_HiddenProperties = { text: "", shown_at: [] };
    let count = 0;
    let words = 0;
    // The run of adjacent hidden properties being read.
    let run_start = 0;
    let run_end = 0;
    const end_run = () => {
        hidden.text += src.slice(run_start, run_end);
        run_start = run_end = 0;
    };

    const ok = scan_sexpr_children(
        src,
        start,
        end,
        "footprint",
        (tag, child_start, child_end) => {
            const def = defs.get(tag);
            if (!def) {
                end_run();
                return;
            }
            if (tag === "property") {
                const at = count++;
                const found = scan_property(src, child_start, child_end);
                if (found?.hide) {
                    if (found.name === "Reference")
                        hidden.reference = found.value;
                    else if (found.name === "Value") hidden.value = found.value;
                    if (run_start === run_end) run_start = child_start;
                    run_end = child_end;
                    return;
                }
                hidden.shown_at.push(at);
            }
            end_run();
            const child = listify_range(src, child_start, child_end, true)[0];
            out[def.name] = def.fn(out, def.name, child!);
        },
        (word) => {
            end_run();
            // As in parse_with(): a flag, or else the next positional value.
            const def =
                (typeof word === "string" ? defs.get(word) : undefined) ??
                defs.get(words++);
            if (def) out[def.name] = def.fn(out, def.name, word);
        },
    );
    if (!ok) {
        return parseFootprint(listify_range(src, start, end, true)[0] as List);
    }
    end_run();
    if (hidden.text) out["hidden_properties"] = hidden;
    return out as unknown as B.I_Footprint;
}

/**
 * All of a footprint's properties in file order, given those that were parsed
 * with it and the text of the hidden ones.
 */
export function restore_properties<T>(
    shown: readonly T[],
    hidden: B.I_HiddenProperties,
    make: (property: B.I_Property_Kicad_8) => T,
): T[] {
    const all = listify(hidden.text).map((expr) =>
        make(parsePropertyKicad8(expr as List)),
    );
    hidden.shown_at.forEach((at, i) => all.splice(at, 0, shown[i]!));
    return all;
}

const LINE_SEGMENT_SCHEMA = compile_schema(
    P.start("segment"),
    P.vec2("start"),
    P.vec2("end"),
    P.pair("width", T.number),
    P.pair("layer", T.string),
    P.pair("net", T.net),
    P.atom("locked"),
    P.pair("tstamp", T.string),
    P.pair("uuid", T.string),
);

function parseLineSegment(expr: Parseable): B.I_LineSegment {
    return parse_with(expr, LINE_SEGMENT_SCHEMA) as unknown as B.I_LineSegment;
}

const ARC_SEGMENT_SCHEMA = compile_schema(
    P.start("arc"),
    P.vec2("start"),
    P.vec2("mid"),
    P.vec2("end"),
    P.pair("width", T.number),
    P.pair("layer", T.string),
    P.pair("net", T.net),
    P.atom("locked"),
    P.pair("tstamp", T.string),
    P.pair("uuid", T.string),
);

function parseArcSegment(expr: Parseable): B.I_ArcSegment {
    return parse_with(expr, ARC_SEGMENT_SCHEMA) as unknown as B.I_ArcSegment;
}

const VIA_SCHEMA = compile_schema(
    P.start("via"),
    P.item("at", parseAt),
    P.pair("size", T.number),
    P.pair("drill", T.number),
    P.list("layers", T.string),
    P.atom("remove_unused_layers"),
    P.atom("keep_end_layers"),
    P.atom("locked"),
    P.atom("free"),
    P.pair("net", T.net),
    P.pair("tstamp", T.string),
    P.pair("uuid", T.string),
    P.atom("type", ["blind", "micro", "through-hole"]),
);

function parseVia(expr: Parseable): B.I_Via {
    return parse_with(expr, VIA_SCHEMA) as unknown as B.I_Via;
}

function parseGroup(expr: Parseable): B.I_Group {
    return parse_expr(
        expr,
        P.start("group"),
        P.positional("name", T.string),
        P.pair("id", T.string),
        P.atom("locked"),
        P.collection("members", "members", T.string),
    ) as unknown as B.I_Group;
}

const BOARD_SCHEMA = compile_schema(
    P.start("kicad_pcb"),
    P.pair("version", T.number),
    P.pair("generator", T.string),
    P.pair("embedded_fonts", T.boolean),
    P.pair("generator_version", T.string),
    P.object(
        "general",
        {},
        P.start("general"),
        P.pair("thickness", T.number),
        P.atom("legacy_teardrops"),
    ),
    P.item("paper", parsePaper),
    P.item("title_block", parseTitleBlock),
    P.item("setup", parseSetup),
    // `P.dict` has already taken the key from the expression and
    // passes the value here. Treating that value as the expression
    // again indexed into the string: `(property "VERSION" "1.4.0")`
    // parsed to `"4"`, so a board's text variables resolved to a
    // single character of themselves.
    P.dict("properties", "property", T.string),
    P.list("layers", T.item(parseLayer)),
    P.collection("nets", "net", T.item(parseNet)),
    P.expr("variants", (obj: Record<string, any>, name: string, e: unknown) =>
        (e as any[]).slice(1).map((entry) => parseBoardVariant(entry)),
    ),
    P.collection("footprints", "footprint", T.item(parseFootprint)),
    P.collection("footprints", "module", T.item(parseFootprint)), // Support legacy module
    P.collection("zones", "zone", T.item(parseZone)),
    P.collection("segments", "segment", T.item(parseLineSegment)),
    P.collection("segments", "arc", T.item(parseArcSegment)),
    P.collection("vias", "via", T.item(parseVia)),
    P.collection("drawings", "gr_line", T.item(parse_gr_Line)),
    P.collection("drawings", "gr_circle", T.item(parse_gr_Circle)),
    P.collection("drawings", "gr_arc", T.item(parse_gr_Arc)),
    P.collection("drawings", "gr_poly", T.item(parse_gr_poly)),
    P.collection("drawings", "gr_rect", T.item(parse_gr_Rect)),
    P.collection("drawings", "gr_curve", T.item(parse_gr_curve)),
    P.collection("drawings", "gr_text", T.item(parseGrText)),
    P.collection("drawings", "dimension", T.item(parseDimension)),
    P.collection("groups", "group", T.item(parseGroup)),
);

/** The fields that hold a board's items, of which it may have very many. */
const ITEM_FIELDS = new Set([
    "footprints",
    "zones",
    "segments",
    "vias",
    "drawings",
    "groups",
]);

/** What BoardParser.parseChunk() found in one piece of a board. */
export interface BoardChunk {
    pod: B.I_KicadPCB;
    /** Its other expressions, in file order, unless it is the first piece. */
    rest: { tag: string; expr: List }[];
}

export interface BoardParserOptions {
    /**
     * Leave the hidden properties of footprints as text. A board has tens of
     * thousands of them, they are never drawn, and few are ever looked at.
     */
    defer_hidden_properties?: boolean;
}

export class BoardParser {
    constructor(private readonly options: BoardParserOptions = {}) {}

    /**
     * Parse a `.kicad_mod` file into one footprint.
     *
     * A footprint file is a bare `(footprint ...)` expression, not a board, so
     * `parse` cannot read one -- it starts at `kicad_pcb`. This mirrors
     * `SchematicParser.parseLibSymbols` for the other half of a library asset.
     */
    public parseFootprintFile(text: string): B.I_Footprint {
        const expr = listify(text);
        const root =
            expr.length === 1 && Array.isArray(expr[0]) ? expr[0] : expr;
        return parseFootprint(root);
    }

    public parse(text: string): B.I_KicadPCB {
        const want_breakdown =
            isEcadPerfLogEnabled() && text.length > 1_000_000;
        const t0 = want_breakdown ? performance.now() : 0;

        // Stream top-level `(kicad_pcb ...)` children one at a time so we never
        // hold a full multi-hundred-MB intermediate S-expr AST in RAM, and skip
        // unreferenced top-level blocks (e.g. KiCad 9 `(embedded_files ...)`
        // base64 blobs) in O(1) memory.
        const out: Record<string, any> = {};
        try {
            if (stream_board(text, out, this.options)) {
                if (want_breakdown) {
                    const t1 = performance.now();
                    ecadPerfLog(
                        `PCB streamed  ${(text.length / 1_048_576).toFixed(1)}MB  total=${(t1 - t0).toFixed(0)}ms`,
                    );
                }
                return out as unknown as B.I_KicadPCB;
            }
        } finally {
            release_pts_scratch();
        }

        // Fallback for non-standard/malformed inputs so error messages stay identical.
        const expr = listify(text);
        const root =
            expr.length === 1 && Array.isArray(expr[0]) ? expr[0] : expr;
        return parse_with(root, BOARD_SCHEMA) as unknown as B.I_KicadPCB;
    }

    /**
     * Parse one piece from split_board_text(). Null when the piece is not a
     * whole number of items; the pieces are then of no use.
     */
    public parseChunk(text: string, first: boolean): BoardChunk | null {
        const out: Record<string, any> = {};
        const rest: BoardChunk["rest"] = [];
        let ended = false;
        try {
            const streamed = stream_board(text, out, this.options, (tag, expr, start) => {
                if (tag === CHUNK_END) ended = start === chunk_end_at(text);
                else if (first) return false;
                else rest.push({ tag, expr: expr() });
                return true;
            });
            if (!streamed || !ended) return null;
        } finally {
            release_pts_scratch();
        }
        return { pod: out as unknown as B.I_KicadPCB, rest };
    }

    /**
     * What parsing the whole board would have returned, from its pieces in
     * order. Uses up the first one.
     */
    public mergeChunks(chunks: BoardChunk[]): B.I_KicadPCB {
        const merged = chunks[0]!.pod as unknown as Record<string, any>;
        for (const { pod, rest } of chunks.slice(1)) {
            for (const [name, items] of Object.entries(pod)) {
                merged[name] = merged[name]?.concat(items) ?? items;
            }
            for (const { tag, expr } of rest) parse_child(merged, tag, expr);
        }
        return merged as unknown as B.I_KicadPCB;
    }
}

function parse_child(out: Record<string, any>, tag: string, expr: List) {
    const def = BOARD_SCHEMA.defs_map.get(tag);
    if (def) out[def.name] = def.fn(out, def.name, expr);
}

/**
 * Parse the children of `(kicad_pcb ...)` into `out`, one at a time. Those
 * that are not items go to `other` first, if given, which returns whether it
 * took them. False when `text` is not one such list.
 */
function stream_board(
    text: string,
    out: Record<string, any>,
    options: BoardParserOptions,
    other?: (tag: string, expr: () => List, start: number) => boolean,
): boolean {
    return scan_sexpr_children(
        text,
        0,
        text.length,
        "kicad_pcb",
        (tag, start, end) => {
            if (tag === "zone") {
                (out["zones"] ??= []).push(parseZoneStreamed(text, start, end));
                return;
            }
            if (tag === "footprint" && options.defer_hidden_properties) {
                (out["footprints"] ??= []).push(
                    parseFootprintDeferred(text, start, end),
                );
                return;
            }
            const def = BOARD_SCHEMA.defs_map.get(tag);
            // Skips embedded_files & unknown blocks with 0 allocs.
            if (!def && !(other && tag === CHUNK_END)) return;
            const expr = () => listify_range(text, start, end, true)[0] as List;
            if (!ITEM_FIELDS.has(def?.name ?? "") && other?.(tag, expr, start))
                return;
            if (def) parse_child(out, tag, expr());
        },
    );
}
