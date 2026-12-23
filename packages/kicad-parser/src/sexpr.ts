/*
    Copyright (c) 2023 Alethea Katherine Flowers.
    Published under the standard MIT License.
    Full text available at: https://opensource.org/licenses/MIT
*/

import { listify, type List } from "./tokenizer";
import type { I_Color } from "./proto/common";

const is_string = (e: any): e is string => typeof e === "string";
const is_number = (e: any): e is number => typeof e === "number";

enum Kind {
    start,
    positional,
    pair,
    list,
    atom,
    item_list,
    expr,
}

type ListOrAtom = number | string | List;
type Obj = Record<string, any>;
type ItemFactory = (e: Parseable, ...args: any[]) => any;

type TypeProcessor = (obj: Obj, name: string, e: ListOrAtom) => any;
type PropertyDefinition = {
    name: string;
    kind: Kind;
    accepts?: string[];
    fn: TypeProcessor;
};

export const T = {
    any(obj: Obj, name: string, e: ListOrAtom): any {
        return e;
    },
    boolean(obj: Obj, name: string, e: ListOrAtom): boolean {
        switch (e) {
            case "false":
            case "no":
                return false;
            case "true":
            case "yes":
                return true;
            default:
                return e ? true : false;
        }
    },
    string(obj: Obj, name: string, e: ListOrAtom): string | undefined {
        if (is_string(e)) {
            return e;
        } else {
            return undefined;
        }
    },
    number(obj: Obj, name: string, e: ListOrAtom): number | undefined {
        if (is_number(e)) {
            return e;
        } else {
            return undefined;
        }
    },
    // A net reference is normally a numeric index into the nets table, e.g.
    // `(net 5)`. Some KiCad exports write the net NAME instead, e.g.
    // `(net "/CAN_A_L")`. Preserve either form (number index or string name) so
    // downstream (the board model, which knows the nets table) can resolve a
    // name to its number. Without this, T.number silently dropped the string and
    // every track/via lost its net — breaking net isolation & the info card.
    net(obj: Obj, name: string, e: ListOrAtom): number | string | undefined {
        if (is_number(e) || is_string(e)) {
            return e;
        }
        return undefined;
    },
    item(factory: ItemFactory, ...args: any[]): TypeProcessor {
        return (obj: Obj, name: string, e: ListOrAtom): any => {
            return factory(e as Parseable, ...args);
        };
    },
    object(start: any, ...defs: PropertyDefinition[]): TypeProcessor {
        const cached = new Map<string, CompiledSchema>();
        return (obj: Obj, name: string, e: ListOrAtom) => {
            let existing = {};
            if (start !== null) {
                existing = obj[name] ?? start ?? {};
            }
            let schema = cached.get(name);
            if (!schema) {
                schema = compile_schema(P.start(name), ...defs);
                cached.set(name, schema);
            }
            return {
                ...existing,
                ...parse_with(e as List, schema),
            };
        };
    },
    vec2(obj: Obj, name: string, e: ListOrAtom): { x: number; y: number } {
        const el = e as any[];
        return { x: el[1] || 0, y: el[2] || 0 };
    },
    vec4(
        obj: Obj,
        name: string,
        e: ListOrAtom,
    ): { x: number; y: number; z: number; w: number } {
        const el = e as any[];
        return { x: el[1] || 0, y: el[2] || 0, z: el[3] || 0, w: el[4] || 0 };
    },
    color(obj: Obj, name: string, e: ListOrAtom): I_Color {
        const el = e as [string, number, number, number, number?];
        return {
            r: el[1] / 255,
            g: el[2] / 255,
            b: el[3] / 255,
            a: el[4] ?? 1,
        };
    },
};

export const P = {
    start(name: string): PropertyDefinition {
        return {
            kind: Kind.start,
            name: name,
            fn: T.string,
        };
    },
    positional(
        name: string,
        typefn: TypeProcessor = T.any,
    ): PropertyDefinition {
        return {
            kind: Kind.positional,
            name: name,
            fn: typefn,
        };
    },
    pair(
        name: string,
        typefn: TypeProcessor = T.any,
        { legacy = [] }: { legacy?: string[] } = {},
    ): PropertyDefinition {
        return {
            kind: Kind.pair,
            name: name,
            accepts: [name, ...legacy],
            fn: (obj: Obj, name: string, e: ListOrAtom) => {
                return typefn(obj, name, (e as any[])[1]);
            },
        };
    },
    list(name: string, typefn: TypeProcessor = T.any): PropertyDefinition {
        return {
            kind: Kind.list,
            name: name,
            accepts: [name],
            fn: (obj: Obj, name: string, e: ListOrAtom) => {
                return (e as List[]).slice(1).map((n) => typefn(obj, name, n));
            },
        };
    },
    collection(
        name: string,
        accept: string,
        typefn: TypeProcessor = T.any,
    ): PropertyDefinition {
        return {
            kind: Kind.item_list,
            name: name,
            accepts: [accept],
            fn: (obj: Obj, name: string, e: ListOrAtom) => {
                const list = obj[name] ?? [];
                list.push(typefn(obj, name, e));
                return list;
            },
        };
    },
    mapped_collection(
        name: string,
        accept: string,
        keyfn: (obj: any) => string,
        typefn: TypeProcessor = T.any,
    ): PropertyDefinition {
        return {
            kind: Kind.item_list,
            name: name,
            accepts: [accept],
            fn: (obj: Obj, name: string, e: ListOrAtom) => {
                const map = obj[name] ?? {}; // Use object map for POD, not Map class
                const val = typefn(obj, name, e);
                const key = keyfn(val);
                map[key] = val;
                return map;
            },
        };
    },
    dict(
        name: string,
        accept: string,
        typefn: TypeProcessor = T.any,
    ): PropertyDefinition {
        return {
            kind: Kind.item_list,
            name: name,
            accepts: [accept],
            fn: (obj: Obj, name: string, e: ListOrAtom) => {
                const el = e as [string, string, any];
                const rec = obj[name] ?? {};
                rec[el[1]] = typefn(obj, name, el[2]);
                return rec;
            },
        };
    },
    atom(name: string, values?: string[]): PropertyDefinition {
        let typefn: TypeProcessor;
        // Without `values` this is a boolean flag; with them it is one keyword
        // out of a set, and a `(keyword ...)` list is not a form it can take.
        const is_flag = !values;

        if (values) {
            typefn = T.string;
        } else {
            typefn = T.boolean;
            values = [name];
        }

        return {
            kind: Kind.atom,
            name: name,
            accepts: values,
            fn(obj: Obj, name: string, e: ListOrAtom) {
                if (Array.isArray(e)) {
                    if (e.length == 1) {
                        e = e[0]!;
                    } else if (is_flag) {
                        // `(flag yes)` / `(flag no)`. KiCad accepts the bare
                        // token and the explicit pair for the same flag, and
                        // writes the pair. Reading the whole list here instead
                        // made every pair truthy, so `(flag no)` came back
                        // `true` — invisible against KiCad's own files, which
                        // only ever write `yes` and omit the token otherwise,
                        // but wrong for anything that spells `no` out.
                        e = e[1]!;
                    }
                }
                return typefn(obj, name, e);
            },
        };
    },
    expr(name: string, typefn: TypeProcessor = T.any): PropertyDefinition {
        return {
            kind: Kind.expr,
            name: name,
            accepts: [name],
            fn: typefn,
        };
    },
    object(
        name: string,
        start: any,
        ...defs: PropertyDefinition[]
    ): PropertyDefinition {
        return P.expr(name, T.object(start, ...defs));
    },
    item(
        name: string,
        factory: ItemFactory,
        ...args: any[]
    ): PropertyDefinition {
        return P.expr(name, T.item(factory, ...args));
    },
    vec2(name: string) {
        return P.expr(name, T.vec2);
    },
    vec4(name: string) {
        return P.expr(name, T.vec4);
    },
    color(name = "color") {
        return P.expr(name, T.color);
    },
};

export type Parseable = string | List;

/**
 * An element in an expression had no matching definition, so it's skipped.
 *
 * This is a no-op ON PURPOSE, and it is a hot path: it fires for every
 * unrecognised element — uuids, tstamps, and any token the caller didn't define
 * — which on a 9 MB board is tens of thousands of times per parse.
 *
 * It used to be:
 *
 *     log.debug(`no def for bare element ${element} ... in expression ${expr}`);
 *
 * which looked harmless because Logger.debug discards the message below DEBUG
 * level. But arguments are evaluated BEFORE the call, so that template literal
 * was built every single time — and `${expr}` stringifies the ENTIRE enclosing
 * expression array, recursively. A CPU profile of a 9 MB board attributed 89% of
 * self-time to parse_expr and another 8% to the GC churning through those
 * throwaway strings. Deleting them took the parse from ~4,700 ms to ~235 ms (20x)
 * with byte-identical output.
 *
 * If you want the diagnostic back, gate the STRING CONSTRUCTION, not just the
 * emit:
 *
 *     if (log.level >= LogLevel.DEBUG) {
 *         log.debug(`no def for ${element} ...`);
 *     }
 */
function log_unmatched(): void {
    // intentionally empty — see doc comment above
}

export interface CompiledSchema {
    start_name: string | string[] | null;
    defs_map: Map<string | number, PropertyDefinition>;
}

export function compile_schema(...defs: PropertyDefinition[]): CompiledSchema {
    const defs_map = new Map<string | number, PropertyDefinition>();
    let start_name: string | string[] | null = null;
    let n = 0;

    for (const def of defs) {
        if (def.kind == Kind.start) {
            start_name = def.name;
        } else if (def.kind == Kind.positional) {
            defs_map.set(n, def);
            n++;
        } else {
            for (const a of def.accepts!) {
                defs_map.set(a, def);
            }
        }
    }

    return { start_name, defs_map };
}

export function parse_with(expr: string | List, schema: CompiledSchema) {
    if (is_string(expr)) {
        expr = listify(expr);
        if (expr.length == 1 && Array.isArray(expr[0])) {
            expr = expr[0];
        }
    }

    let start_idx = 0;
    const { start_name, defs_map } = schema;

    if (start_name !== null) {
        const first = (expr as any)[0] as string;
        const ok =
            typeof start_name === "string"
                ? first === start_name
                : start_name.includes(first);
        if (!ok) {
            throw new Error(
                `Expression must start with ${start_name} found ${first} in ${expr}`,
            );
        }
        start_idx = 1;
    }

    const out: Record<string, any> = {};
    let n = 0;
    const len = expr.length;

    for (let i = start_idx; i < len; i++) {
        const element = expr[i]!;
        let def: PropertyDefinition | undefined;

        if (typeof element === "string") {
            def = defs_map.get(element);
            if (!def) {
                def = defs_map.get(n);
                if (!def) {
                    log_unmatched();
                    continue;
                }
                n++;
            }
        } else if (typeof element === "number") {
            def = defs_map.get(n);
            if (!def) {
                log_unmatched();
                continue;
            }
            n++;
        } else if (Array.isArray(element)) {
            def = defs_map.get(element[0] as string);
        }

        if (!def) {
            log_unmatched();
            continue;
        }

        const value = def.fn(out, def.name, element);
        out[def.name] = value;
    }

    return out;
}

export function parse_expr(expr: string | List, ...defs: PropertyDefinition[]) {
    return parse_with(expr, compile_schema(...defs));
}

export function parse_expr_partial(
    expr: string | List,
    ...defs: PropertyDefinition[]
) {
    return parse_expr(expr, ...defs); // Logic is essentially same with loop skip
}
