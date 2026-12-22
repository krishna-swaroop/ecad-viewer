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
import { LayerNames } from "../src/viewers/board/layers";
import { is_ground_net, net_color } from "../src/viewers/board/net-colors";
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
    (49 "F.Fab" user)
  )
  (net 0 "")
  (net 1 "VBUS")
  (net 2 "GND")
  (gr_rect (start 0 0) (end 40 30) (layer "Edge.Cuts") (width 0.1))
  (footprint "R_0805" (layer "F.Cu") (at 10 10) (uuid "fp-r1")
    (pad "1" smd rect (at 0 0) (size 4 4) (layers "F.Cu") (net 1 "VBUS") (uuid "r1-1"))
  )
  (segment (start 20 5) (end 20 25) (width 2) (layer "F.Cu") (net 1) (uuid "seg-f"))
  (segment (start 4 25) (end 14 25) (width 2) (layer "B.Cu") (net 2) (uuid "seg-b"))
  (via (at 30 15) (size 4) (drill 2) (layers "F.Cu" "B.Cu") (net 1) (uuid "via-1"))
  (zone (net 1) (net_name "VBUS") (layer "F.Cu") (uuid "tear-1") (name "$teardrop_padvia$")
    (hatch full 0.1) (attr (teardrop (type padvia))) (connect_pads yes (clearance 0))
    (min_thickness 0.0254) (filled_areas_thickness no)
    (fill yes (thermal_gap 0.5) (thermal_bridge_width 0.5))
    (polygon (pts (xy 34 2) (xy 39 2) (xy 39 8) (xy 34 8)))
    (filled_polygon (layer "F.Cu") (pts (xy 34 2) (xy 39 2) (xy 39 8) (xy 34 8)))
  )
  (zone (net 1) (net_name "VBUS") (layer "F.Cu") (uuid "tear-2") (name "$teardrop_padvia$")
    (hatch full 0.1) (attr (teardrop (type padvia))) (connect_pads yes (clearance 0))
    (min_thickness 0.0254) (filled_areas_thickness no)
    (fill yes (thermal_gap 0.5) (thermal_bridge_width 0.5))
    (polygon (pts (xy 29 16.2) (xy 31 16.2) (xy 30 22)))
    (filled_polygon (layer "F.Cu") (pts (xy 29 16.2) (xy 31 16.2) (xy 30 22)))
  )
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

    const close = (actual: number[], expected: number[]) =>
        actual.forEach((v, i) => expect(v).to.be.closeTo(expected[i]!, 3));
    const bytes = (name: string) => {
        const { r, g, b } = net_color(name);
        return [r, g, b].map((v) => v * 255);
    };

    test("a teardrop is as solid as the track it belongs to", () => {
        close(pixel(36, 5), pixel(20.7, 7.3));
        viewer.set_highlighted_nets([1]);
        close(pixel(36, 5), pixel(20.7, 7.3));
        viewer.clear_highlighted_nets();
        viewer.set_color_mode("net");
        close(pixel(36, 5), bytes("VBUS"));
    });

    test("a highlighted teardrop stays under its via", () => {
        viewer.set_highlighted_nets([1]);
        // The ring, where the teardrop reaches it and where it does not.
        close(pixel(30, 16.5), pixel(30, 13.5));
        close(pixel(30, 19), pixel(20.7, 7.3));
    });

    test("a frame that failed does not keep the next from the canvas", () => {
        const { renderer } = viewer;
        const gl = (renderer as WebGL2Renderer).gl!;
        const on_canvas = () => !gl.getParameter(gl.FRAMEBUFFER_BINDING);
        renderer.moving = false;
        renderer.clear_canvas();
        expect(on_canvas()).to.equal(false);
        // Nothing finished it, and the next one is of a moving camera.
        renderer.moving = true;
        renderer.clear_canvas();
        expect(on_canvas()).to.equal(true);
    });

    test("copper takes its net's colour, and its layer's again", () => {
        const layered = pixel(20.7, 7.3);
        expect(viewer.set_color_mode("net")).to.equal(true);
        expect(viewer.set_color_mode("net")).to.equal(false);
        expect(viewer.get_host_view_state().colorMode).to.equal("net");
        close(pixel(20.7, 7.3), bytes("VBUS"));
        close(pixel(31.5, 15), bytes("VBUS"));

        viewer.set_color_mode("layer");
        close(pixel(20.7, 7.3), layered);
    });

    test("in net colours, copper under the front layer in view recedes", () => {
        viewer.set_color_mode("net");
        const sum = (c: number[]) => c.reduce((a, b) => a + b, 0);
        const under = pixel(13, 24.5);
        expect(sum(under)).to.be.below(sum(bytes("GND")) * 0.7);

        viewer.set_host_layer_visibility(LayerNames.f_cu, false);
        close(pixel(13, 24.5), bytes("GND"));
    });

    test("component values start switched off and can be switched on", () => {
        const values = () => {
            const { objectVisibility: v } = viewer.get_host_view_state();
            return [v.references, v.values];
        };
        expect(values()).to.deep.equal([true, false]);
        viewer.set_host_object_visibility("values", true);
        expect(values()).to.deep.equal([true, true]);
        viewer.set_host_object_visibility("values", false);
    });

    test("changing colours keeps the view as the user set it", () => {
        viewer.set_host_layer_visibility(LayerNames.b_cu, false);
        viewer.set_host_object_opacity("zones", 0.5);
        viewer.set_highlighted_nets([1]);
        viewer.set_color_mode("net");
        const state = viewer.get_host_view_state();
        const back = state.layers.find((l) => l.name === "B.Cu");
        expect(back!.visible).to.equal(false);
        expect(state.objectOpacity.zones).to.equal(0.5);
        expect([...viewer.highlighted_nets]).to.deep.equal([1]);
        close(pixel(20.7, 7.3), bytes("VBUS"));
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

suite("net colours", () => {
    test("grounds are told by name", () => {
        for (const name of ["GND", "/psu/AGND", "GNDA", "GND_1", "PWR_GND"]) {
            expect(is_ground_net(name), name).to.equal(true);
        }
        for (const name of ["VBUS", "GNDSENSE_OUT_P", "Net-(U1-GND_EN)"]) {
            expect(is_ground_net(name), name).to.equal(false);
        }
    });

    test("neighbours in a bus do not look alike", () => {
        for (let i = 0; i < 31; i++) {
            const a = net_color(`DATA${i}`);
            const b = net_color(`DATA${i + 1}`);
            const apart = Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
            expect(apart, `DATA${i}`).to.be.above(0.3);
        }
    });

    test("no net and an unconnected pin look the same", () => {
        expect(net_color("unconnected-(U1-Pad3)")).to.equal(net_color(""));
    });
});
