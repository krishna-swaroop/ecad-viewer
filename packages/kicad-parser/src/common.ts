/*
    Copyright (c) 2023 Alethea Katherine Flowers.
    Published under the standard MIT License.
    Full text available at: https://opensource.org/licenses/MIT
*/

import type {
    I_At,
    I_Effects,
    I_Stroke,
    I_TitleBlock,
    I_Paper,
} from "./proto/common";
import {
    P,
    type Parseable,
    T,
    compile_schema,
    parse_with,
} from "./sexpr";
import { listify, type List } from "./tokenizer";

export function parseAt(expr: Parseable): I_At {
    if (typeof expr === "string") {
        const parsed = listify(expr);
        expr =
            parsed.length === 1 && Array.isArray(parsed[0])
                ? (parsed[0] as List)
                : parsed;
    }
    const arr = expr as any[];
    if (arr[0] !== "at") {
        throw new Error(`Expression must start with at found ${arr[0]} in ${expr}`);
    }
    let x = 0;
    let y = 0;
    let rotation = 0;
    let unlocked = false;
    let posIndex = 0;
    for (let i = 1; i < arr.length; i++) {
        const el = arr[i];
        if (typeof el === "number") {
            if (posIndex === 0) x = el;
            else if (posIndex === 1) y = el;
            else if (posIndex === 2) rotation = el;
            posIndex++;
        } else if (typeof el === "string") {
            if (el === "unlocked") {
                unlocked = true;
            } else {
                // Match parse_with's positional consumption semantics: an
                // unrecognized string token (e.g. a scientific-notation number
                // degraded to an atom by the tokenizer) still consumes its
                // positional slot with T.number -> undefined (default 0).
                posIndex++;
            }
        } else if (Array.isArray(el)) {
            if (el[0] === "position") {
                x = el[1] || 0;
                y = el[2] || 0;
            } else if (el[0] === "unlocked") {
                unlocked =
                    el.length === 1
                        ? true
                        : el[1] === "false" || el[1] === "no"
                          ? false
                          : el[1] === "true" || el[1] === "yes"
                            ? true
                            : Boolean(el[1]);
            }
        }
    }
    return {
        position: { x, y },
        rotation,
        unlocked,
    };
}

const STROKE_SCHEMA = compile_schema(
    P.start("stroke"),
    P.pair("width", T.number),
    P.pair("type", T.string),
    P.color(),
);

export function parseStroke(expr: Parseable): I_Stroke {
    return parse_with(expr, STROKE_SCHEMA) as unknown as I_Stroke;
}

const EFFECTS_SCHEMA = compile_schema(
    P.start("effects"),
    P.object(
        "font",
        {},
        P.start("font"),
        P.pair("face", T.string),
        P.vec2("size"),
        P.pair("thickness", T.number),
        P.atom("bold"),
        P.atom("italic"),
        P.pair("line_spacing", T.number),
        P.color(),
    ),
    P.item("justify", (e) => {
        // e is like ['justify', 'left', 'center'] or ['justify', 'right', 'bottom', 'mirror']
        let horiz = "center";
        let vert = "center";
        let mirror = false;
        if (Array.isArray(e)) {
            for (let i = 1; i < e.length; i++) {
                const item = e[i];
                if (typeof item === "string") {
                    if (item === "left" || item === "right") {
                        horiz = item;
                    } else if (item === "top" || item === "bottom") {
                        vert = item;
                    } else if (item === "mirror") {
                        mirror = true;
                    }
                }
            }
        }
        return { horiz, vert, mirror };
    }),
    P.atom("hide"),
    P.pair("href", T.string),
);

export function parseEffects(expr: Parseable): I_Effects {
    return parse_with(expr, EFFECTS_SCHEMA) as unknown as I_Effects;
}

const TITLE_BLOCK_SCHEMA = compile_schema(
    P.start("title_block"),
    P.pair("title", T.string),
    P.pair("date", T.string),
    P.pair("rev", T.string),
    P.pair("company", T.string),
    P.dict("comment", "comment", T.string),
);

export function parseTitleBlock(expr: Parseable): I_TitleBlock {
    return parse_with(expr, TITLE_BLOCK_SCHEMA) as unknown as I_TitleBlock;
}

const PAPER_SCHEMA = compile_schema(
    P.start("paper"),
    P.positional("size", T.string),
    P.positional("width", T.number),
    P.positional("height", T.number),
    P.atom("portrait"),
);

export function parsePaper(expr: Parseable): I_Paper {
    return parse_with(expr, PAPER_SCHEMA) as unknown as I_Paper;
}
