/**
 * Large zone fills are on the GPU once, for their copper layer and for a net
 * highlight, and overlapping ones keep their order.
 */
import { expect } from "@esm-bundle/chai";
import { BoardParser } from "kicad-parser";

import type { WebGL2Renderer } from "../src/graphics/webgl";
import { cull_segments, cull_triangles } from "../src/graphics/webgl/cull";
import {
    triangulate_flat,
    triangulation_ready,
} from "../src/graphics/webgl/triangulate";
import { KicadPCB } from "../src/kicad";
import themes from "../src/kicanvas/themes";
import { BoardViewer } from "../src/viewers/board/viewer";

/** A 100 × 80 mm plane whose top edge has `teeth` teeth. */
function plane(layer: string, teeth: number): string {
    const points = ["(xy 0 80)", "(xy 0 0)", "(xy 100 0)", "(xy 100 80)"];
    for (let i = teeth - 1; i > 0; i--) {
        points.push(`(xy ${(i * 100) / teeth} ${i % 2 ? 79 : 80})`);
    }
    const pts = `(pts ${points.join(" ")})`;
    return `(zone (net 1) (net_name "GND") (layer "${layer}") (uuid "${layer}")
      (hatch edge 0.5) (connect_pads (clearance 0.2)) (min_thickness 0.2)
      (fill yes (thermal_gap 0.5) (thermal_bridge_width 0.5))
      (polygon ${pts}) (filled_polygon (layer "${layer}") ${pts}))`;
}

async function mount() {
    await triangulation_ready();
    const canvas = document.createElement("canvas");
    canvas.style.cssText =
        "position:fixed;left:0;top:0;width:800px;height:600px";
    document.body.append(canvas);
    const viewer = new BoardViewer(canvas, false, themes.default.board);
    await viewer.setup();
    const board = new KicadPCB(
        "planes.kicad_pcb",
        new BoardParser().parse(`(kicad_pcb (version 20240108)
          (generator "pcbnew") (paper "A3")
          (layers (0 "F.Cu" signal) (1 "In1.Cu" signal) (31 "B.Cu" signal)
            (44 "Edge.Cuts" user))
          (net 0 "") (net 1 "GND")
          (gr_rect (start 0 0) (end 100 80) (layer "Edge.Cuts") (width 0.1))
          ${plane("F.Cu", 3000)} ${plane("In1.Cu", 5000)})`) as never,
    );
    // As the project loader's workers prepare them.
    for (const zone of board.zones) {
        for (const fill of zone.filled_polygons!) {
            fill.triangles = triangulate_flat(fill.coords);
            fill.triangles_ranges = cull_triangles(fill.triangles)!;
            fill.triangles_bbox = fill.bbox;
            for (const level of fill.outline) {
                level.ranges = cull_segments(level.segments) ?? undefined;
            }
            expect(fill.triangles_ranges).to.not.equal(null);
            expect(fill.outline[0]!.ranges).to.not.equal(undefined);
        }
    }
    await viewer.load(board);
    await viewer.loaded;
    return viewer;
}

suite("shared zone fills", () => {
    test("a highlight reuses them, and the last layer frees them", async () => {
        const viewer = await mount();
        const renderer = viewer.renderer as WebGL2Renderer;
        const { shared_geometry } = renderer;
        // Two fills and their two outlines.
        expect(shared_geometry.size).to.equal(4);

        let uploaded = 0;
        const gl = renderer.gl!;
        const upload = gl.bufferData;
        gl.bufferData = ((
            target: number,
            data: ArrayBufferView,
            use: number,
        ) => {
            uploaded += data.byteLength;
            upload.call(gl, target, data, use);
        }) as typeof gl.bufferData;
        viewer.highlight_net(1, false);
        expect(shared_geometry.size).to.equal(4);
        expect(uploaded).to.be.lessThan(10_000);

        viewer.dispose();
        viewer.canvas.remove();
        expect(shared_geometry.size).to.equal(0);
    });

    test("a replaced scene takes its highlight with it", async () => {
        const viewer = await mount();
        const renderer = viewer.renderer as WebGL2Renderer;
        const layers = () => Array.from(renderer.layers).length;
        const switch_highlighted = (variant: string | null) => {
            viewer.highlight_net(1, false);
            viewer.set_variant(variant);
        };
        switch_highlighted("A");
        const before = layers();
        switch_highlighted("B");
        switch_highlighted(null);
        expect(layers()).to.equal(before);

        // Nor does a grid drawn again leave the last one behind.
        for (const x of [500, 1000, 1500]) {
            viewer.viewport.camera.center.set(x, 0);
            viewer.draw();
        }
        expect(layers()).to.equal(before);

        viewer.highlight_net(1, false);
        viewer.dispose();
        viewer.canvas.remove();
        expect(layers()).to.equal(0);
        expect(renderer.shared_geometry.size).to.equal(0);
    });

    test("one highlighted plane covers the other everywhere", async () => {
        const viewer = await mount();
        try {
            viewer.highlight_net(1, false);
            viewer.viewport.camera.center.set(50, 35);
            viewer.viewport.camera.zoom = 12;
            viewer.draw_now();
            const gl = (viewer.renderer as WebGL2Renderer).gl!;
            const { width, height } = viewer.canvas;
            const px = new Uint32Array(width * height);
            gl.readPixels(
                0,
                0,
                width,
                height,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                new Uint8Array(px.buffer),
            );
            const counts = new Map<number, number>();
            for (const p of px) counts.set(p, (counts.get(p) ?? 0) + 1);
            // All but the grid's dots is one colour.
            expect(Math.max(...counts.values())).to.be.greaterThan(
                px.length * 0.97,
            );
        } finally {
            viewer.dispose();
            viewer.canvas.remove();
        }
    });
});
