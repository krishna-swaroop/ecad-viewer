import { expect } from "@esm-bundle/chai";
import { SchematicParser } from "kicad-parser";

import { Color } from "../src/base/color";
import { NullRenderer } from "../src/graphics/null-renderer";
import { KicadSch } from "../src/kicad/schematic";
import kicad_default_theme from "../src/kicanvas/themes/kicad-default";
import { LayerNames, LayerSet } from "../src/viewers/schematic/layers";
import { SchematicPainter } from "../src/viewers/schematic/painter";

const theme = kicad_default_theme.schematic;

/**
 * Every connectable item KiCad lets you recolour from its properties dialog,
 * each next to an uncoloured twin. `(color 0 0 0 0)` is how KiCad writes
 * "unspecified", so those twins must fall back to the theme, not vanish.
 */
const FIXTURE = `
(kicad_sch
  (version 20250114)
  (generator "eeschema")
  (uuid "00000000-0000-0000-0000-000000000001")
  (paper "A4")
  (lib_symbols)
  (junction (at 20 20) (diameter 0) (color 0 0 255 1)
    (uuid "00000000-0000-0000-0000-00000000000a"))
  (junction (at 30 20) (diameter 0) (color 0 0 0 0)
    (uuid "00000000-0000-0000-0000-00000000000b"))
  (bus_entry (at 40 20) (size 2.54 2.54)
    (stroke (width 0) (type default) (color 0 128 0 1))
    (uuid "00000000-0000-0000-0000-00000000000c"))
  (wire (pts (xy 10 10) (xy 20 10))
    (stroke (width 0) (type default) (color 255 0 0 1))
    (uuid "00000000-0000-0000-0000-000000000010"))
  (wire (pts (xy 10 12) (xy 20 12))
    (stroke (width 0) (type default) (color 0 0 0 0))
    (uuid "00000000-0000-0000-0000-000000000011"))
  (wire (pts (xy 10 14) (xy 20 14))
    (stroke (width 0) (type default))
    (uuid "00000000-0000-0000-0000-000000000012"))
  (bus (pts (xy 10 16) (xy 20 16))
    (stroke (width 0) (type default) (color 255 128 0 1))
    (uuid "00000000-0000-0000-0000-000000000013"))
  (bus (pts (xy 10 18) (xy 20 18))
    (stroke (width 0) (type default))
    (uuid "00000000-0000-0000-0000-000000000014"))
  (polyline (pts (xy 60 10) (xy 70 10))
    (stroke (width 0.254) (type default) (color 0 0 0 0))
    (uuid "00000000-0000-0000-0000-000000000015"))
  (label "COLOURED" (at 10 40 0)
    (effects (font (size 1.27 1.27) (color 255 0 255 1)) (justify left bottom))
    (uuid "00000000-0000-0000-0000-000000000020"))
  (global_label "GCOLOURED" (shape input) (at 10 50 0)
    (effects (font (size 1.27 1.27) (color 0 255 255 1)) (justify left))
    (uuid "00000000-0000-0000-0000-000000000021"))
  (hierarchical_label "HCOLOURED" (shape output) (at 10 60 0)
    (effects (font (size 1.27 1.27) (color 128 0 128 1)) (justify left))
    (uuid "00000000-0000-0000-0000-000000000022"))
  (label "PLAIN" (at 10 70 0)
    (effects (font (size 1.27 1.27)) (justify left bottom))
    (uuid "00000000-0000-0000-0000-000000000023"))
  (sheet (at 100 100) (size 20 10)
    (stroke (width 0.1524) (type solid) (color 255 0 0 1))
    (fill (color 255 255 0 0.5))
    (uuid "00000000-0000-0000-0000-000000000030")
    (property "Sheetname" "Coloured" (at 100 99 0)
      (effects (font (size 1.27 1.27)) (justify left bottom)))
    (property "Sheetfile" "coloured.kicad_sch" (at 100 111 0)
      (effects (font (size 1.27 1.27)) (justify left top)))
    (pin "IN" input (at 100 105 180)
      (effects (font (size 1.27 1.27) (color 0 0 255 1)) (justify left))
      (uuid "00000000-0000-0000-0000-000000000031")))
  (sheet (at 140 100) (size 20 10)
    (stroke (width 0.1524) (type solid))
    (fill (color 0 0 0 0))
    (uuid "00000000-0000-0000-0000-000000000032")
    (property "Sheetname" "Plain" (at 140 99 0)
      (effects (font (size 1.27 1.27)) (justify left bottom)))
    (property "Sheetfile" "plain.kicad_sch" (at 140 111 0)
      (effects (font (size 1.27 1.27)) (justify left top)))
    (pin "OUT" output (at 140 105 180)
      (effects (font (size 1.27 1.27)) (justify left))
      (uuid "00000000-0000-0000-0000-000000000033")))
)
`;

const rgb = (r: number, g: number, b: number, a = 1) =>
    new Color(r / 255, g / 255, b / 255, a).to_css();

function load() {
    const parsed = new SchematicParser().parse(FIXTURE);
    return new KicadSch("colours.kicad_sch", parsed);
}

/** The CSS colours drawn on one layer of the whole document. */
function colors_on(layer_name: LayerNames) {
    const gfx = new NullRenderer();
    const layers = new LayerSet(theme);
    new SchematicPainter(gfx, layers, theme).paint(load());
    const shapes = (
        layers.by_name(layer_name)!.graphics as unknown as {
            shapes: { color: Color }[];
        }
    ).shapes;
    return new Set(shapes.map((s) => s.color.to_css()));
}

suite("schematic item colours", () => {
    test("treats (color 0 0 0 0) as unspecified", () => {
        const sch = load();
        expect(sch.wires[1]!.stroke.color).to.be.undefined;
        expect(sch.junctions[1]!.color).to.be.undefined;
        expect(sch.sheets[1]!.background_color).to.be.undefined;
        expect(sch.sheets[0]!.border_color?.to_css()).to.equal(rgb(255, 0, 0));
    });

    test("wires and buses use their own stroke colour", () => {
        const colors = colors_on(LayerNames.wire);
        expect(colors).to.include(rgb(255, 0, 0));
        expect(colors).to.include(rgb(255, 128, 0));
        expect(colors).to.include(theme.wire.to_css());
        expect(colors).to.include(theme.bus.to_css());
    });

    test("junctions and bus entries use their own colour", () => {
        const colors = colors_on(LayerNames.junction);
        expect(colors).to.include(rgb(0, 0, 255));
        expect(colors).to.include(rgb(0, 128, 0));
        expect(colors).to.include(theme.junction.to_css());
    });

    test("labels and sheet pins use their own text colour", () => {
        const colors = colors_on(LayerNames.label);
        for (const own of [
            rgb(255, 0, 255),
            rgb(0, 255, 255),
            rgb(128, 0, 128),
            rgb(0, 0, 255),
        ]) {
            expect(colors).to.include(own);
        }
        // Uncoloured fallbacks: a local label, and a sheet pin on KiCad's
        // sheet-pin layer colour rather than the hierarchical-label one.
        expect(colors).to.include(theme.label_local.to_css());
        expect(colors).to.include(theme.sheet_label.to_css());
        expect(colors).to.not.include(theme.label_global.to_css());
        expect(colors).to.not.include(theme.label_hier.to_css());
    });

    test("sheets use their own border and fill colours", () => {
        const fills = colors_on(LayerNames.symbol_background);
        expect(fills).to.include(rgb(255, 255, 0, 0.5));
        expect(fills).to.include(theme.sheet_background.to_css());

        const borders = colors_on(LayerNames.symbol_foreground);
        expect(borders).to.include(rgb(255, 0, 0));
        expect(borders).to.include(theme.sheet.to_css());
    });

    test("an unspecified graphic stroke falls back to the note colour", () => {
        expect(colors_on(LayerNames.notes)).to.include(theme.note.to_css());
    });
});
