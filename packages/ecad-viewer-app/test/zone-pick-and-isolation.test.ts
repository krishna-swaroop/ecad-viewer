/**
 * Zones are pickable and the net highlight survives layer isolation.
 *
 * KiCad writes a single-layer zone as `(layer "F.Cu")`; only a multi-layer
 * zone gets `(layers ...)`. The pick target used to read `layers` alone, so
 * a single-layer zone sat on no layer and every click on it was rejected.
 * It is now hit on its copper, not its bounding box, and carries its net.
 *
 * Isolating a layer fades the other board layers to 0.25. It used to fade
 * the net-highlight passes too, so with a layer isolated a highlighted net
 * lost both its dim and its emphasis.
 */
import { expect } from "@esm-bundle/chai";
import { BoardParser } from "kicad-parser";

import "../build/ecad-viewer.js";

import { Matrix3, Vec2 } from "../src/base/math";
import { KicadPCB } from "../src/kicad";
import * as board_items from "../src/kicad/board";
import { ring_contains } from "../src/kicad/board_bbox_visitor";
import themes from "../src/kicanvas/themes";
import { LayerNames, LayerSet } from "../src/viewers/board/layers";
import { HIGHLIGHT_DIM_OPACITY } from "../src/viewers/board/painter";
import { BoardViewer } from "../src/viewers/board/viewer";

// NET_A: an L-shaped single-layer F.Cu pour (its fill leaves the square
// 4..10 x 4..10 empty), a 2-layer B.Cu/In1.Cu pour and an F.Cu track.
// NET_B: a track on B.Cu.
const BOARD = `
(kicad_pcb
  (version 20240108)
  (generator "pcbnew")
  (paper "A4")
  (layers
    (0 "F.Cu" signal)
    (1 "In1.Cu" signal)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
  )
  (net 0 "")
  (net 1 "NET_A")
  (net 2 "NET_B")
  (gr_rect (start 0 0) (end 40 30) (layer "Edge.Cuts") (width 0.1))
  (segment (start 20 2) (end 30 2) (width 0.4) (layer "F.Cu") (net 1) (uuid "seg-a"))
  (segment (start 20 25) (end 30 25) (width 0.4) (layer "B.Cu") (net 2) (uuid "seg-b"))
  (zone (net 1) (net_name "NET_A") (layer "F.Cu") (uuid "zone-l") (hatch edge 0.5)
    (connect_pads (clearance 0.5)) (min_thickness 0.25)
    (fill yes (thermal_gap 0.5) (thermal_bridge_width 0.5))
    (polygon (pts (xy 0 0) (xy 10 0) (xy 10 4) (xy 4 4) (xy 4 10) (xy 0 10)))
    (filled_polygon (layer "F.Cu") (pts (xy 0 0) (xy 10 0) (xy 10 4) (xy 4 4) (xy 4 10) (xy 0 10)))
  )
  (zone (net 1) (net_name "NET_A") (layers "In1.Cu" "B.Cu") (uuid "zone-multi") (hatch edge 0.5)
    (connect_pads (clearance 0.5)) (min_thickness 0.25)
    (fill yes (thermal_gap 0.5) (thermal_bridge_width 0.5))
    (polygon (pts (xy 20 10) (xy 30 10) (xy 30 20) (xy 20 20)))
    (filled_polygon (layer "In1.Cu") (pts (xy 20 10) (xy 30 10) (xy 30 20) (xy 20 20)))
    (filled_polygon (layer "B.Cu") (pts (xy 20 10) (xy 30 10) (xy 30 20) (xy 20 20)))
  )
)
`;

async function mount_viewer(): Promise<BoardViewer> {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 600;
    document.body.append(canvas);
    const viewer = new BoardViewer(canvas, false, themes.default.board);
    await viewer.setup();
    await viewer.load(
        new KicadPCB(
            "zones.kicad_pcb",
            new BoardParser().parse(BOARD) as never,
        ),
    );
    return viewer;
}

function unmount(viewer: BoardViewer) {
    const canvas = viewer.canvas;
    viewer.dispose();
    canvas.remove();
}

function zone(viewer: BoardViewer, uuid: string): board_items.Zone {
    return viewer.board.zones.find((z) => z.uuid === uuid)!;
}

function zones_at(viewer: BoardViewer, x: number, y: number) {
    return viewer
        .find_items_under_pos(new Vec2(x, y))
        .filter((entry) => entry.item instanceof board_items.Zone);
}

suite("zone picking", () => {
    let viewer: BoardViewer;
    setup(async () => {
        viewer = await mount_viewer();
    });
    teardown(() => unmount(viewer));

    test("a single-layer zone, written with (layer ...), is picked", () => {
        expect(zone(viewer, "zone-l").layers ?? []).to.have.length(0);
        const hits = zones_at(viewer, 2, 2);
        expect(hits.map((h) => h.item)).to.deep.equal([zone(viewer, "zone-l")]);
        expect(hits[0]!.net).to.equal(1);
        expect([...hits[0]!.on_layers()]).to.deep.equal([LayerNames.f_cu]);
    });

    test("a multi-layer zone, written with (layers ...), is still picked", () => {
        const hits = zones_at(viewer, 25, 15);
        expect(hits.map((h) => h.item)).to.deep.equal([
            zone(viewer, "zone-multi"),
        ]);
        expect([...hits[0]!.on_layers()].sort()).to.deep.equal(
            [LayerNames.b_cu, LayerNames.in1_cu].sort(),
        );
    });

    test("a zone is hit on its copper, not anywhere in its bounding box", () => {
        // Inside the L's bounding box but in the notch it leaves empty.
        expect(zones_at(viewer, 8, 8)).to.have.length(0);
        expect(zones_at(viewer, 2, 8)).to.have.length(1);
        expect(zones_at(viewer, 8, 2)).to.have.length(1);
    });

    test("a zone on a hidden layer is not picked", () => {
        viewer.set_host_layer_visibility(LayerNames.f_cu, false);
        expect(zones_at(viewer, 2, 2)).to.have.length(0);
    });

    test("double-clicking a zone highlights its net", () => {
        viewer.on_dblclick(new Vec2(2, 2));
        expect([...viewer.highlighted_nets]).to.deep.equal([1]);
    });

    test("the even-odd ring test", () => {
        const square = [0, 0, 10, 0, 10, 10, 0, 10];
        expect(ring_contains(square, new Vec2(5, 5))).to.equal(true);
        expect(ring_contains(square, new Vec2(15, 5))).to.equal(false);
        // A fill with a hole bridged in: a 10x10 square with a 4..6 hole.
        const holed = [
            0, 0, 10, 0, 10, 10, 0, 10, 0, 5, 4, 5, 4, 6, 6, 6, 6, 4, 4, 4, 4,
            5, 0, 5,
        ];
        expect(ring_contains(holed, new Vec2(5, 5.5))).to.equal(false);
        expect(ring_contains(holed, new Vec2(2, 2))).to.equal(true);
    });
});

suite("net highlight under layer isolation", () => {
    let viewer: BoardViewer;
    setup(async () => {
        viewer = await mount_viewer();
    });
    teardown(() => unmount(viewer));

    async function alphas(): Promise<Map<string, number>> {
        const seen = new Map<string, number>();
        const layers = viewer.layers as LayerSet;
        const watched = [
            layers.selection_bg,
            layers.selection_fg,
            layers.selection_mask,
            layers.by_name(LayerNames.b_cu)!,
            layers.by_name(LayerNames.f_cu)!,
        ];
        for (const layer of watched) {
            const graphics = layer.graphics;
            if (!graphics) continue;
            const render = graphics.render.bind(graphics);
            graphics.render = (
                camera: Matrix3,
                depth: number,
                alpha: number,
            ) => {
                seen.set(layer.name, alpha);
                render(camera, depth, alpha);
            };
        }
        viewer.draw();
        await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        return seen;
    }

    test("isolating a layer keeps the highlight's dim and emphasis", async () => {
        viewer.set_highlighted_nets([1]);
        viewer.set_host_layer_highlight(LayerNames.f_cu);
        const seen = await alphas();
        const layers = viewer.layers as LayerSet;
        expect(seen.get(layers.selection_bg.name)).to.equal(
            HIGHLIGHT_DIM_OPACITY,
        );
        expect(seen.get(layers.selection_mask.name)).to.equal(1);
        // The isolation itself still fades the other board layers.
        expect(seen.get(LayerNames.b_cu)).to.equal(0.25);
        expect(seen.get(LayerNames.f_cu)).to.not.equal(0.25);
    });
});
