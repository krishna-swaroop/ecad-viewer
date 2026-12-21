/**
 * How the PCB tab draws copper: what is above what, how smooth a frame is
 * while the camera moves, and what a via's hole shows.
 */
import { expect } from "@esm-bundle/chai";
import { BoardParser } from "kicad-parser";

import { Vec2 } from "../src/base/math";
import type { WebGL2Renderer } from "../src/graphics/webgl";
import { KicadPCB } from "../src/kicad";
import themes from "../src/kicanvas/themes";
import { BoardViewer } from "../src/viewers/board/viewer";

const BOARD = `
(kicad_pcb
  (version 20240108)
  (generator "pcbnew")
  (paper "A4")
  (layers
    (0 "F.Cu" signal)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
  )
  (net 0 "")
  (net 1 "VBUS")
  (gr_rect (start 0 0) (end 40 30) (layer "Edge.Cuts") (width 0.1))
  (footprint "R_0805" (layer "F.Cu") (at 10 10) (uuid "fp-r1")
    (pad "1" smd rect (at 0 0) (size 4 4) (layers "F.Cu") (net 1 "VBUS") (uuid "r1-1"))
  )
  (segment (start 20 5) (end 20 25) (width 2) (layer "F.Cu") (net 1) (uuid "seg-f"))
  (via (at 30 15) (size 4) (drill 2) (layers "F.Cu" "B.Cu") (net 1) (uuid "via-1"))
)
`;

const frame = () =>
    new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

suite("board look", function () {
    let viewer: BoardViewer;

    setup(async () => {
        const canvas = document.createElement("canvas");
        Object.assign(canvas.style, {
            position: "fixed",
            left: "0px",
            top: "0px",
            width: "800px",
            height: "600px",
        });
        document.body.append(canvas);
        viewer = new BoardViewer(canvas, false, themes.default.board);
        await viewer.setup();
        await viewer.load(
            new KicadPCB(
                "look.kicad_pcb",
                new BoardParser().parse(BOARD) as never,
            ),
        );
        await viewer.loaded;
        viewer.draw_now();
    });

    teardown(() => {
        const canvas = viewer.canvas;
        viewer.dispose();
        canvas.remove();
    });

    /** The colour drawn at a place on the board. */
    function pixel(x: number, y: number): number[] {
        viewer.draw_now();
        const gl = (viewer.renderer as WebGL2Renderer).gl!;
        const at = viewer.viewport.camera.world_to_screen(new Vec2(x, y));
        const scale = viewer.canvas.width / viewer.canvas.clientWidth;
        const out = new Uint8Array(4);
        gl.readPixels(
            Math.round(at.x * scale),
            viewer.canvas.height - 1 - Math.round(at.y * scale),
            1,
            1,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            out,
        );
        expect(gl.getError()).to.equal(gl.NO_ERROR);
        return Array.from(out.subarray(0, 3));
    }

    test("a via is a ring, and its hole shows the board", () => {
        const { via_through } = themes.default.board;
        const byte = (v: number) => Math.round(v * 255);
        const ring = pixel(31.5, 15);
        const expected = [via_through.r, via_through.g, via_through.b];
        expected.forEach((v, i) => {
            expect(ring[i]).to.be.closeTo(byte(v), 60);
        });
        const hole = pixel(30, 15);
        const { board_substrate } = themes.default.board;
        const board = [board_substrate.r, board_substrate.g, board_substrate.b];
        hole.forEach((v, i) => expect(v).to.be.closeTo(byte(board[i]!), 3));
    });

    test("a pad is lighter than a track of its layer", () => {
        const sum = (c: number[]) => c.reduce((a, b) => a + b, 0);
        // Clear of the names written on both.
        expect(sum(pixel(8.5, 8.5))).to.be.greaterThan(sum(pixel(20.7, 7.3)));
    });

    test("a layer's zones are drawn under its tracks and pads", () => {
        const names = Array.from(
            viewer.layers.in_display_order(),
            (layer) => layer.name,
        );
        const at = (name: string) => {
            const index = names.indexOf(name);
            expect(index, name).to.be.at.least(0);
            return index;
        };
        for (const copper of ["F.Cu", "B.Cu"]) {
            expect(at(`:${copper}:Zones`)).to.be.below(at(copper));
        }
    });

    test("only a moving camera's frames skip smoothing, then one is smooth", async () => {
        const { camera } = viewer.viewport;
        const { renderer } = viewer;
        await new Promise((resolve) => setTimeout(resolve, 200));

        // A jump to another view is not motion.
        camera.center = new Vec2(10, 10);
        viewer.draw_now();
        expect(renderer.moving).to.equal(false);
        viewer.draw_now();
        expect(renderer.moving).to.equal(false);

        camera.center = new Vec2(11, 10);
        viewer.draw_now();
        expect(renderer.moving).to.equal(true);

        await new Promise((resolve) => setTimeout(resolve, 120));
        await frame();
        expect(renderer.moving).to.equal(false);
    });
});
