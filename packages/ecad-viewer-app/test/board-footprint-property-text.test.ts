import { expect } from "@esm-bundle/chai";
import { BoardParser } from "kicad-parser";

import { NullRenderer, NullRenderLayer } from "../src/graphics/null-renderer";
import { KicadPCB } from "../src/kicad";
import themes from "../src/kicanvas/themes";
import {
    FabVirtualLayerNames,
    LayerNames,
    LayerSet,
    virtual_layer_for,
} from "../src/viewers/board/layers";
import { BoardPainter } from "../src/viewers/board/painter";

/**
 * Footprint text written as `(property ...)`, as KiCad 8 and later save a
 * footprint's Reference, Value and fields, is drawn on its own layer.
 */

const BOARD = `
(kicad_pcb
  (version 20260206)
  (generator "pcbnew")
  (layers
    (0 "F.Cu" signal)
    (2 "B.Cu" signal)
    (5 "F.SilkS" user "F.Silkscreen")
    (7 "B.SilkS" user "B.Silkscreen")
    (15 "F.Fab" user)
  )
  (footprint "R_0805"
    (layer "F.Cu")
    (uuid "00000000-0000-0000-0000-000000000001")
    (at 10 10 90)
    (property ki_fp_filters "R_*")
    (property "Reference" "R78"
      (at 2.4 0 0)
      (unlocked yes)
      (layer "F.SilkS")
      (uuid "00000000-0000-0000-0000-000000000002")
      (effects (font (size 0.8 0.8) (thickness 0.15))))
    (property "Value" "47k"
      (at 0 0 90)
      (layer "F.Fab")
      (uuid "00000000-0000-0000-0000-000000000003")
      (effects (font (size 1 1) (thickness 0.15))))
    (property "MPN" "RC0805FR-0747KL"
      (at 0 0 90)
      (layer "F.Fab")
      (hide yes)
      (uuid "00000000-0000-0000-0000-000000000004")
      (effects (font (size 1 1) (thickness 0.15))))
  )
)
`;

function painted() {
    const b = new KicadPCB(
        "fields.kicad_pcb",
        new BoardParser().parse(BOARD) as never,
    );
    const layers = new LayerSet(b, themes.default.board);
    new BoardPainter(new NullRenderer(), layers, themes.default.board).paint(b);
    const shapes = new Map<string, number>();
    for (const layer of layers.in_order()) {
        const n = (layer.graphics as NullRenderLayer | undefined)?.shapes
            .length;
        if (n) shapes.set(layer.name, n);
    }
    return shapes;
}

suite("footprint property text", () => {
    test("a property keeps the layer it was placed on", () => {
        const b = new KicadPCB(
            "fields.kicad_pcb",
            new BoardParser().parse(BOARD) as never,
        );
        const names = b.footprints[0]!.properties_kicad_8.map(
            (p) => p.layer?.name,
        );
        expect(names).to.deep.equal([
            undefined,
            LayerNames.f_silks,
            LayerNames.f_fab,
            LayerNames.f_fab,
        ]);
    });

    test("Reference and Value are drawn on their layers", () => {
        const shapes = painted();
        expect(
            shapes.get(
                virtual_layer_for(
                    LayerNames.f_silks,
                    FabVirtualLayerNames.fp_ref,
                ),
            ),
            "R78 on the silkscreen",
        ).to.be.greaterThan(0);
        expect(
            shapes.get(
                virtual_layer_for(
                    LayerNames.f_fab,
                    FabVirtualLayerNames.fp_value,
                ),
            ),
            "47k on the fab layer",
        ).to.be.greaterThan(0);
    });

    test("a hidden field draws nothing", () => {
        const shapes = painted();
        expect(
            shapes.get(
                virtual_layer_for(
                    LayerNames.f_fab,
                    FabVirtualLayerNames.hidden_text,
                ),
            ),
        ).to.equal(undefined);
    });

    test("hidden fields left as text by the parser are there when read", () => {
        const parse = (defer_hidden_properties: boolean) =>
            new KicadPCB(
                "fields.kicad_pcb",
                new BoardParser({ defer_hidden_properties }).parse(
                    BOARD.replace('"F.SilkS")', '"F.SilkS") (hide yes)'),
                ) as never,
            ).footprints[0]!;
        const [fp, whole] = [parse(true), parse(false)];
        expect(fp.reference).to.equal("R78");
        expect(fp.value).to.equal("47k");
        expect([...fp.drawn_items()].length).to.equal(2);

        expect(fp.property_text("MPN", null)).to.equal("RC0805FR-0747KL");
        expect(fp.effective_properties(null)).to.deep.equal(
            whole.effective_properties(null),
        );
        const fields = (f: typeof fp) =>
            f.properties_kicad_8.map((p) => [p.name, p.uuid, p.parent === f]);
        expect(fields(fp)).to.deep.equal(fields(whole));
        expect([...fp.items()].length).to.equal(4);
        expect([...fp.drawn_items()].length).to.equal(2);
    });
});
