import { expect } from "@esm-bundle/chai";
import { SchematicParser } from "kicad-parser";

import { Color } from "../src/base/color";
import { Vec2 } from "../src/base/math";
import { NullRenderer } from "../src/graphics/null-renderer";
import {
    NetclassAssignments,
    NetclassTable,
    type SchematicNetclassMembers,
} from "../src/kicad/netclass";
import {
    DirectiveLabel,
    KicadSch,
    SchematicInstanceContext,
} from "../src/kicad/schematic";
import kicad_default_theme from "../src/kicanvas/themes/kicad-default";
import { LayerNames, LayerSet } from "../src/viewers/schematic/layers";
import { styled_pieces } from "../src/viewers/schematic/line-style";
import { SchematicPainter } from "../src/viewers/schematic/painter";
import { directive_label_shape } from "../src/viewers/schematic/painters/label";

const theme = kicad_default_theme.schematic;
const MIL = 0.0254;

/**
 * The netclasses of the parity fixture, checked against KiCad 10.0.8's own
 * `kicad-cli sch export svg` of the same project: HV (priority 0) is red,
 * dashed, 16 mil; SLOW (priority 1) is blue and dotted with no widths;
 * BUSC draws buses 30 mil wide in magenta.
 */
const NET_SETTINGS = {
    classes: [
        {
            name: "Default",
            priority: 2147483647,
            bus_width: 12,
            wire_width: 6,
            line_style: 0,
            schematic_color: "rgba(0, 0, 0, 0.000)",
        },
        {
            name: "HV",
            priority: 0,
            wire_width: 16,
            line_style: 1,
            schematic_color: "rgb(220, 30, 30)",
        },
        {
            name: "SLOW",
            priority: 1,
            line_style: 2,
            schematic_color: "rgb(30, 120, 220)",
        },
        {
            name: "BUSC",
            priority: 3,
            bus_width: 30,
            schematic_color: "rgb(200, 0, 200)",
        },
    ],
};

const RED = new Color(220 / 255, 30 / 255, 30 / 255, 1).to_css();
const BLUE = new Color(30 / 255, 120 / 255, 220 / 255, 1).to_css();
const MAGENTA = new Color(200 / 255, 0, 200 / 255, 1).to_css();

const SCH = `
(kicad_sch
  (version 20250114)
  (generator "eeschema")
  (uuid "00000000-0000-0000-0000-000000000001")
  (paper "A4")
  (lib_symbols)
  (wire (pts (xy 25.4 25.4) (xy 50.8 25.4)) (stroke (width 0) (type default))
    (uuid "00000000-0000-0000-0000-0000000000a1"))
  (wire (pts (xy 25.4 45.72) (xy 50.8 45.72))
    (stroke (width 0.5) (type dash_dot) (color 0 160 0 1))
    (uuid "00000000-0000-0000-0000-0000000000a2"))
  (wire (pts (xy 25.4 55.88) (xy 50.8 55.88)) (stroke (width 0) (type default))
    (uuid "00000000-0000-0000-0000-0000000000a3"))
  (junction (at 50.8 25.4) (diameter 0) (color 0 0 0 0)
    (uuid "00000000-0000-0000-0000-0000000000a4"))
  (label "HV_IN" (at 25.4 25.4 0)
    (effects (font (size 1.27 1.27)) (justify left bottom))
    (uuid "00000000-0000-0000-0000-0000000000a5"))
  (bus (pts (xy 25.4 76.2) (xy 76.2 76.2)) (stroke (width 0) (type default))
    (uuid "00000000-0000-0000-0000-0000000000a6"))
  (netclass_flag "" (length 2.54) (shape round) (at 38.1 55.88 0)
    (effects (font (size 1.27 1.27)) (justify left bottom))
    (uuid "00000000-0000-0000-0000-0000000000a7")
    (property "Netclass" "SLOW" (at 38.735 53.34 0)
      (effects (font (size 1.27 1.27) italic) (justify left))))
  (sheet (at 101.6 25.4) (size 25.4 15.24)
    (stroke (width 0.4) (type solid) (color 0 120 0 1))
    (fill (color 255 240 180 0.6))
    (uuid "00000000-0000-0000-0000-0000000000c1")
    (property "Sheetname" "Child" (at 101.6 24.6884 0)
      (effects (font (size 1.27 1.27)) (justify left bottom)))
    (property "Sheetfile" "child.kicad_sch" (at 101.6 41.2246 0)
      (effects (font (size 1.27 1.27)) (justify left top)))
    (pin "HV_OUT" input (at 101.6 30.48 180)
      (effects (font (size 1.27 1.27)) (justify left))
      (uuid "00000000-0000-0000-0000-0000000000c2")))
)
`;

const PAGE = "/00000000-0000-0000-0000-000000000001";

const ASSIGNMENTS: SchematicNetclassMembers[] = [
    {
        netClass: "HV,SLOW",
        pages: [
            {
                sheetPath: PAGE,
                uuids: [
                    "00000000-0000-0000-0000-0000000000a1",
                    "00000000-0000-0000-0000-0000000000a2",
                    "00000000-0000-0000-0000-0000000000a4",
                    "00000000-0000-0000-0000-0000000000a5",
                    "00000000-0000-0000-0000-0000000000c2",
                ],
            },
        ],
    },
    {
        netClass: "SLOW,Default",
        pages: [
            {
                sheetPath: PAGE,
                uuids: [
                    "00000000-0000-0000-0000-0000000000a3",
                    "00000000-0000-0000-0000-0000000000a7",
                ],
            },
        ],
    },
    {
        netClass: "BUSC",
        pages: [
            {
                sheetPath: PAGE,
                uuids: ["00000000-0000-0000-0000-0000000000a6"],
            },
        ],
    },
];

type Shape = { color: Color; width?: number; points?: Vec2[]; radius?: number };

function paint(assignments = ASSIGNMENTS) {
    const sch = new KicadSch(
        "parity.kicad_sch",
        new SchematicParser().parse(SCH),
    );
    sch.project = {
        resolve_text_var: () => undefined,
        netclass_table: new NetclassTable(NET_SETTINGS),
        schematic_netclasses: new NetclassAssignments(assignments),
    } as unknown as KicadSch["project"];
    const layers = new LayerSet(theme);
    const painter = new SchematicPainter(
        new NullRenderer(),
        layers,
        theme,
        new SchematicInstanceContext(sch, PAGE),
    );
    painter.paint(sch);
    const shapes = (name: LayerNames) =>
        (layers.by_name(name)!.graphics as unknown as { shapes: Shape[] })
            .shapes;
    return { sch, shapes };
}

suite("netclass table", () => {
    const table = new NetclassTable(NET_SETTINGS);

    test("merges a composite class by priority", () => {
        // KiCad draws BOTH (assigned HV and SLOW) red and dashed.
        const both = table.resolve("HV,SLOW");
        expect(both.color?.to_css()).to.equal(RED);
        expect(both.line_style).to.equal("dash");
        expect(both.wire_width).to.be.closeTo(16 * MIL, 1e-9);
        expect(both.bus_width).to.be.closeTo(12 * MIL, 1e-9);
    });

    test("fills widths from Default, never its colour", () => {
        const slow = table.resolve("SLOW,Default");
        expect(slow.color?.to_css()).to.equal(BLUE);
        expect(slow.line_style).to.equal("dot");
        expect(slow.wire_width).to.be.closeTo(6 * MIL, 1e-9);

        const with_default_colour = new NetclassTable({
            classes: [
                { name: "Default", schematic_color: "rgb(1, 2, 3)" },
                { name: "X" },
            ],
        });
        expect(with_default_colour.resolve("Default").color).to.not.be
            .undefined;
        expect(with_default_colour.resolve("X,Default").color).to.be.undefined;
    });

    test("a class with no priority outranks priority 0, as in KiCad", () => {
        const table = new NetclassTable({
            classes: [
                { name: "Z", priority: 0, schematic_color: "rgb(1, 1, 1)" },
                { name: "A", schematic_color: "rgb(2, 2, 2)" },
            ],
        });
        expect(table.resolve("A,Z").color?.to_css()).to.equal(
            new Color(2 / 255, 2 / 255, 2 / 255, 1).to_css(),
        );
    });

    test("an undefined class or no project falls back to KiCad's Default", () => {
        expect(table.resolve("NOPE").color).to.be.undefined;
        const builtin = new NetclassTable().resolve(undefined);
        expect(builtin.wire_width).to.be.closeTo(6 * MIL, 1e-9);
        expect(builtin.bus_width).to.be.closeTo(12 * MIL, 1e-9);
        expect(builtin.line_style).to.equal("solid");
    });
});

suite("line styles", () => {
    test("cuts dashes and gaps the way STROKE_PARAMS does", () => {
        const w = 0.1;
        const pieces = styled_pieces(
            [new Vec2(0, 0), new Vec2(10, 0)],
            "dash",
            w,
        );
        // dash = (12 - 1) w, gap = (3 + 1) w: a 1.5 mm repeat.
        expect(pieces[0]![1]!.x).to.be.closeTo(1.1, 1e-9);
        expect(pieces[1]![0]!.x).to.be.closeTo(1.5, 1e-9);
        expect(pieces.length).to.equal(7);
        // The last dash is clipped at the end of the segment.
        expect(pieces.at(-1)![1]!.x).to.be.closeTo(10, 1e-9);
    });

    test("solid is the polyline itself", () => {
        const pts = [new Vec2(0, 0), new Vec2(1, 0), new Vec2(1, 1)];
        expect(styled_pieces(pts, "solid", 0.1)).to.deep.equal([pts]);
    });
});

suite("netclass flags", () => {
    const flag = (rotation: number, justify: string) =>
        new DirectiveLabel(
            {
                text: "",
                at: { position: { x: 0, y: 0 }, rotation } as any,
                effects: { justify: { horiz: justify } } as any,
                fields_autoplaced: false,
                shape: "round",
                properties: [],
            },
            undefined,
        );
    // Directions as KiCad 10.0.8 plots them (y down).
    const cases: Array<[number, string, [number, number]]> = [
        [0, "left", [0, -1]],
        [180, "right", [0, 1]],
        [90, "left", [-1, 0]],
        [270, "right", [1, 0]],
    ];
    for (const [rotation, justify, [dx, dy]] of cases) {
        test(`at ${rotation}°, justified ${justify}, points (${dx}, ${dy})`, () => {
            const tip = directive_label_shape(flag(rotation, justify))[2]!;
            expect(tip.x).to.be.closeTo(dx * 2.54, 1e-9);
            expect(tip.y).to.be.closeTo(dy * 2.54, 1e-9);
        });
    }
});

suite("schematic netclass styling", () => {
    test("a wire takes its net's colour, width and dashes", () => {
        const wires = paint().shapes(LayerNames.wire);
        const hv = wires.filter((s) => s.color.to_css() == RED);
        expect(hv.length).to.be.greaterThan(1); // dashed into pieces
        expect(hv[0]!.width).to.be.closeTo(16 * MIL, 1e-9);
        expect(hv.every((s) => s.points![0]!.y == 25.4)).to.be.true;
    });

    test("a wire's own stroke wins over its netclass", () => {
        const wires = paint().shapes(LayerNames.wire);
        const green = wires.filter(
            (s) => s.color.to_css() == new Color(0, 160 / 255, 0, 1).to_css(),
        );
        expect(green.length).to.be.greaterThan(1); // dash_dot
        expect(green[0]!.width).to.equal(0.5);
    });

    test("dotted SLOW wire and a wide BUSC bus", () => {
        const wires = paint().shapes(LayerNames.wire);
        const slow = wires.filter((s) => s.color.to_css() == BLUE);
        expect(slow.length).to.be.greaterThan(10);
        const bus = wires.filter((s) => s.color.to_css() == MAGENTA);
        expect(bus.length).to.equal(1);
        expect(bus[0]!.width).to.be.closeTo(30 * MIL, 1e-9);
    });

    test("junctions, labels and sheet pins take the netclass colour", () => {
        const { shapes } = paint();
        const junction = shapes(LayerNames.junction).find(
            (s) => s.radius !== undefined,
        )!;
        expect(junction.color.to_css()).to.equal(RED);
        // At least 170% of the 16 mil wire.
        expect(junction.radius! * 2).to.be.at.least(16 * MIL * 1.7 - 1e-9);

        const labels = new Set(
            shapes(LayerNames.label).map((s) => s.color.to_css()),
        );
        expect(labels).to.include(RED);
        expect(labels).to.not.include(theme.label_local.to_css());
        expect(labels).to.not.include(theme.sheet_label.to_css());
    });

    test("a flag draws in the netclass-reference colour, its field in the net's", () => {
        const { shapes } = paint();
        const flag = new Set(
            shapes(LayerNames.label).map((s) => s.color.to_css()),
        );
        expect(flag).to.include(theme.netclass_flag.to_css());
        const fields = new Set(
            shapes(LayerNames.symbol_field).map((s) => s.color.to_css()),
        );
        expect(fields).to.include(BLUE);
    });

    test("sheet border keeps its own width", () => {
        const border = paint()
            .shapes(LayerNames.symbol_foreground)
            .find(
                (s) =>
                    s.color.to_css() == new Color(0, 120 / 255, 0, 1).to_css(),
            )!;
        expect(border.width).to.equal(0.4);
    });

    test("without assignments everything is in Default", () => {
        const wires = paint([]).shapes(LayerNames.wire);
        const colours = new Set(wires.map((s) => s.color.to_css()));
        expect(colours).to.not.include(RED);
        expect(colours).to.include(theme.wire.to_css());
        expect(colours).to.include(theme.bus.to_css());
    });
});
