import { expect } from "@esm-bundle/chai";
import { SchematicParser } from "kicad-parser";

import { KicadSch } from "../src/kicad/schematic";
import kicad_default_theme from "../src/kicanvas/themes/kicad-default";
import { SchematicViewer } from "../src/viewers/schematic/viewer";

/**
 * Framing a symbol that was found by reference.
 *
 * A symbol is painted once a layer. One whose fields are all hidden draws
 * nothing on the last of them, which used to leave it an empty box at the
 * page origin, so finding it framed a blank corner of the sheet.
 */

const SHOWN = "00000000-0000-0000-0000-0000000000aa";
const HIDDEN = "00000000-0000-0000-0000-0000000000bb";

const symbol = (uuid: string, reference: string, x: number, hide: string) => `
  (symbol (lib_id "Device:R") (at ${x} 100 0) (unit 1)
    (uuid "${uuid}")
    (property "Reference" "${reference}" (at ${x + 3} 99 0)
      (effects (font (size 1.27 1.27)) ${hide}))
    (property "Value" "V" (at ${x + 3} 102 0)
      (effects (font (size 1.27 1.27)) ${hide}))
    (pin "1" (uuid "${uuid.slice(0, -2)}${reference.slice(1)}1"))
    (pin "2" (uuid "${uuid.slice(0, -2)}${reference.slice(1)}2")))`;

const SCH = `
(kicad_sch
  (version 20250114)
  (generator "eeschema")
  (uuid "00000000-0000-0000-0000-000000000001")
  (lib_symbols
    (symbol "Device:R"
      (pin_numbers (hide yes))
      (pin_names (hide yes))
      (symbol "R_0_1"
        (rectangle (start -1.016 -2.54) (end 1.016 2.54)
          (stroke (width 0.254) (type default)) (fill (type none))))
      (symbol "R_1_1"
        (pin passive line (at 0 3.81 270) (length 1.27)
          (name "~" (effects (font (size 1.27 1.27))))
          (number "1" (effects (font (size 1.27 1.27)))))
        (pin passive line (at 0 -3.81 90) (length 1.27)
          (name "~" (effects (font (size 1.27 1.27))))
          (number "2" (effects (font (size 1.27 1.27))))))))
  ${symbol(SHOWN, "R1", 100, "")}
  ${symbol(HIDDEN, "R2", 140, "(hide yes)")}
)
`;

suite("framing a symbol", () => {
    let viewer: SchematicViewer;
    let canvas: HTMLCanvasElement;

    setup(async () => {
        const sch = new KicadSch(
            "t.kicad_sch",
            new SchematicParser().parse(SCH),
        );
        canvas = document.createElement("canvas");
        canvas.style.width = "800px";
        canvas.style.height = "600px";
        document.body.append(canvas);
        viewer = new SchematicViewer(
            canvas,
            true,
            kicad_default_theme.schematic,
        );
        await viewer.setup();
        await viewer.load(sch);
    });

    teardown(() => {
        viewer.dispose();
        canvas.remove();
    });

    for (const [name, uuid, x] of [
        ["with fields", SHOWN, 100],
        ["with every field hidden", HIDDEN, 140],
    ] as const) {
        test(`a symbol ${name} is framed by its whole body`, () => {
            const bounds = viewer.symbol_bounds(uuid)!;
            expect(bounds.x).to.be.at.most(x - 1.016);
            expect(bounds.x2).to.be.at.least(x + 1.016);
            expect(bounds.y).to.be.at.most(100 - 2.54);
            expect(bounds.y2).to.be.at.least(100 + 2.54);
        });

        test(`a symbol ${name} keeps a painted box`, () => {
            const box = viewer.schematic_renderer.get_item_bbox(uuid)!;
            expect(box.valid).to.equal(true);
            expect(box.center.x).to.be.closeTo(x, 10);
        });
    }

    test("a pin is centred with its surroundings", () => {
        expect(viewer.zoom_fit_pin(SHOWN, "2")).to.equal(true);
        const { center, bbox } = viewer.viewport.camera;
        expect(center.x).to.be.closeTo(100, 1);
        expect(center.y).to.be.closeTo(103.2, 1);
        expect(Math.min(bbox.w, bbox.h)).to.be.within(45, 60);
        expect(viewer.zoom_fit_pin(SHOWN, "9")).to.equal(false);
    });

    test("an unknown symbol has no bounds", () => {
        expect(viewer.symbol_bounds("nope")).to.equal(null);
    });
});
