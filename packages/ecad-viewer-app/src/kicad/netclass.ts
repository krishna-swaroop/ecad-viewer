/*
    Schematic netclass styles: the colour, wire width, bus width and line
    style a net takes from its netclass when an item sets none of its own.

    The classes come from the `.kicad_pro` (`net_settings.classes`); which
    class a net is in comes from the host, since the viewer has no netlist.
    KiCad names a net's effective class after the classes it merges, joined
    with commas ("HV,Default"), so a name that is not a class is split and
    merged here the way NET_SETTINGS::makeEffectiveNetclass does it.
*/

import { Color } from "../base/color";

/** A stroke style, in the `.kicad_sch` token spelling. */
export type LineStyle = "solid" | "dash" | "dot" | "dash_dot" | "dash_dot_dot";

/** KiCad's LINE_STYLE enum, as `.kicad_pro` stores it. */
const LINE_STYLES: LineStyle[] = [
    "solid",
    "dash",
    "dot",
    "dash_dot",
    "dash_dot_dot",
];

/** Schematic lengths in `.kicad_pro` are mils. */
const MIL = 0.0254;

export const DEFAULT_NETCLASS = "Default";

/** What a net draws with when its items set nothing of their own. */
export interface NetclassStyle {
    /** Undefined when no class sets one: the item takes its layer colour. */
    color?: Color;
    /** Millimetres. */
    wire_width: number;
    /** Millimetres. */
    bus_width: number;
    line_style: LineStyle;
}

/** One `net_settings.classes[]` entry; absent fields are not set. */
interface NetclassEntry {
    name: string;
    priority: number;
    color?: Color;
    wire_width?: number;
    bus_width?: number;
    line_style?: LineStyle;
}

function parse_color(value: unknown): Color | undefined {
    if (typeof value != "string") return undefined;
    try {
        const color = Color.from_css(value);
        // "rgba(0, 0, 0, 0.000)" is COLOR4D::UNSPECIFIED.
        return color.is_transparent_black ? undefined : color;
    } catch {
        return undefined;
    }
}

function parse_mils(value: unknown): number | undefined {
    return typeof value == "number" && Number.isFinite(value)
        ? value * MIL
        : undefined;
}

function parse_entry(raw: unknown): NetclassEntry | undefined {
    if (!raw || typeof raw != "object") return undefined;
    const entry = raw as Record<string, unknown>;
    if (typeof entry["name"] != "string" || !entry["name"]) return undefined;
    const name = entry["name"];
    const style = entry["line_style"];
    return {
        name,
        priority:
            name == DEFAULT_NETCLASS
                ? Number.MAX_SAFE_INTEGER
                : typeof entry["priority"] == "number"
                  ? entry["priority"]
                  : // KiCad's NETCLASS constructor: an entry with no priority
                    // outranks one with priority 0.
                    -1,
        color: parse_color(entry["schematic_color"]),
        wire_width: parse_mils(entry["wire_width"]),
        bus_width: parse_mils(entry["bus_width"]),
        line_style: typeof style == "number" ? LINE_STYLES[style] : undefined,
    };
}

/** The netclasses of one project, resolved by effective class name. */
export class NetclassTable {
    #classes = new Map<string, NetclassEntry>();
    #resolved = new Map<string, NetclassStyle>();
    #default: NetclassStyle;

    constructor(net_settings?: unknown) {
        const classes = (net_settings as { classes?: unknown } | undefined)
            ?.classes;
        if (Array.isArray(classes)) {
            for (const raw of classes) {
                const entry = parse_entry(raw);
                if (entry) this.#classes.set(entry.name, entry);
            }
        }

        // KiCad's built-in Default when the project has none: 6 mil wires,
        // 12 mil buses, solid, no colour.
        const own = this.#classes.get(DEFAULT_NETCLASS);
        this.#default = {
            color: own?.color,
            wire_width: own?.wire_width ?? 6 * MIL,
            bus_width: own?.bus_width ?? 12 * MIL,
            line_style: own?.line_style ?? "solid",
        };
    }

    get default_style(): NetclassStyle {
        return this.#default;
    }

    /** The style of a net whose effective class is called `name`. */
    resolve(name: string | undefined): NetclassStyle {
        if (!name || name == DEFAULT_NETCLASS) return this.#default;
        let style = this.#resolved.get(name);
        if (!style) {
            style = this.#merge(name);
            this.#resolved.set(name, style);
        }
        return style;
    }

    #merge(name: string): NetclassStyle {
        const exact = this.#classes.get(name);
        // A class named in a label but never defined is an empty implicit
        // class: it contributes nothing. Default fills in widths below, and
        // never its colour or line style (NET_SETTINGS::addMissingDefaults).
        const constituents = (
            exact ? [exact] : name.split(",").map((n) => this.#classes.get(n))
        ).filter(
            (nc): nc is NetclassEntry => !!nc && nc.name != DEFAULT_NETCLASS,
        );
        if (!constituents.length) {
            return { ...this.#default, color: undefined, line_style: "solid" };
        }

        // Highest priority is the lowest number; same priority by name.
        // Applied from the lowest priority up, so the highest wins.
        constituents.sort(
            (a, b) => a.priority - b.priority || (a.name < b.name ? -1 : 1),
        );
        const merged: Partial<NetclassStyle> = {};
        for (const nc of constituents.reverse()) {
            if (nc.wire_width !== undefined) merged.wire_width = nc.wire_width;
            if (nc.bus_width !== undefined) merged.bus_width = nc.bus_width;
            if (nc.line_style !== undefined) merged.line_style = nc.line_style;
            if (nc.color) merged.color = nc.color;
        }
        return {
            color: merged.color,
            wire_width: merged.wire_width ?? this.#default.wire_width,
            bus_width: merged.bus_width ?? this.#default.bus_width,
            line_style: merged.line_style ?? "solid",
        };
    }
}

/** One netclass's items on one sheet instance, as the host lists them. */
export interface SchematicNetclassMembers {
    /** The net's effective class name, as the netlist gives it. */
    netClass: string;
    pages: Array<{ sheetPath: string; uuids: string[] }>;
}

/** Which netclass each item is in, per sheet instance path. */
export class NetclassAssignments {
    #by_page = new Map<string, Map<string, string>>();

    constructor(entries: readonly SchematicNetclassMembers[] = []) {
        for (const entry of entries) {
            for (const page of entry.pages) {
                let items = this.#by_page.get(page.sheetPath);
                if (!items) {
                    items = new Map();
                    this.#by_page.set(page.sheetPath, items);
                }
                for (const uuid of page.uuids) items.set(uuid, entry.netClass);
            }
        }
    }

    get empty() {
        return this.#by_page.size == 0;
    }

    netclass_of(sheet_path: string, uuid: string): string | undefined {
        return this.#by_page.get(sheet_path)?.get(uuid);
    }
}
