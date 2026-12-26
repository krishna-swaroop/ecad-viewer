/**
 * What happens between a board being parsed and it being painted, while its
 * zone fills are still being made in workers.
 */
import { expect } from "@esm-bundle/chai";
import { BoardParser } from "kicad-parser";

import "../build/ecad-viewer.js";

import { KicadPCB } from "../src/kicad";
import themes from "../src/kicanvas/themes";
import type { BoardPainter } from "../src/viewers/board/painter";
import { BoardViewer } from "../src/viewers/board/viewer";

function board(name: string): string {
    return `(kicad_pcb (version 20240108) (generator "pcbnew") (paper "A4")
      (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
      (net 0 "") (net 1 "${name}")
      (gr_rect (start 0 0) (end 50 40) (layer "Edge.Cuts") (width 0.1))
      (segment (start 5 5) (end 45 5) (width 1) (layer "F.Cu") (net 1)
        (uuid "${name}")))`;
}

const next_frame = () => new Promise((done) => requestAnimationFrame(done));

interface Host extends HTMLElement {
    replaceSources(update: {
        revisionKey: string;
        sources: { filename: string; content: string }[];
    }): Promise<void>;
}

suite("loading a board", () => {
    test("a frame before the canvas has a size draws nothing, and does not fail", async () => {
        const canvas = document.createElement("canvas");
        canvas.style.cssText = "display:none";
        document.body.append(canvas);
        const viewer = new BoardViewer(canvas, false, themes.default.board);
        await viewer.setup();
        try {
            viewer.draw_now();
        } finally {
            viewer.dispose();
            canvas.remove();
        }
    });

    test("what can be picked is ready ahead of the paint, and is the board's own", async () => {
        const canvas = document.createElement("canvas");
        canvas.style.cssText = "width:400px;height:300px";
        document.body.append(canvas);
        const viewer = new BoardViewer(canvas, true, themes.default.board);
        await viewer.setup();
        const parse = (name: string) =>
            new KicadPCB(
                `${name}.kicad_pcb`,
                new BoardParser().parse(board(name)) as never,
            );
        try {
            const [first, second] = [parse("first"), parse("second")];
            await viewer.load(first);
            expect(viewer.overlay_item_bounds("first")).to.not.equal(undefined);

            // Getting the next one ready leaves the shown one alone.
            const index = viewer.prepare(second);
            expect(viewer.prepare(second)).to.equal(index);
            expect(viewer.overlay_item_bounds("first")).to.not.equal(undefined);
            expect(viewer.overlay_item_bounds("second")).to.equal(undefined);

            await viewer.load(second);
            expect(viewer.overlay_item_bounds("first")).to.equal(undefined);
            expect(viewer.overlay_item_bounds("second")).to.not.equal(
                undefined,
            );
        } finally {
            viewer.dispose();
            canvas.remove();
        }
    });

    test("the last board asked for is the one shown", async () => {
        const host = document.createElement("ecad-viewer") as Host;
        host.style.cssText = "display:block;width:400px;height:300px";
        document.body.append(host);
        const source = (name: string) => ({
            revisionKey: name,
            sources: [{ filename: "a.kicad_pcb", content: board(name) }],
        });
        try {
            await host.replaceSources(source("one"));
            type App = HTMLElement & {
                viewer: BoardViewer;
                load(src: unknown): Promise<void>;
            };
            const app = host.shadowRoot!.querySelector("kc-board-app") as App;
            const shown = app.viewer.board;
            expect(shown.nets[1]!.name).to.equal("one");

            // A board of the same kind whose fills never seem to finish...
            const Board = shown.constructor as typeof KicadPCB;
            const make = (name: string) =>
                new Board(
                    `${name}.kicad_pcb`,
                    new BoardParser().parse(board(name)) as never,
                );
            const [slow, quick] = [make("slow"), make("quick")];
            let finish!: () => void;
            slow.prepared = new Promise((done) => (finish = done));
            const loads = [app.load(slow)];
            await next_frame();
            expect(app.viewer.board, "still waiting").to.equal(shown);

            // ...does not come back over one asked for after it.
            loads.push(app.load(quick));
            await loads[1];
            expect(app.viewer.board).to.equal(quick);
            finish();
            await Promise.all(loads);
            expect(app.viewer.board).to.equal(quick);
        } finally {
            host.remove();
        }
    });

    suite("painting ahead of the zone fills", () => {
        /** A board with a large plane, a small pour and a track. */
        const planes = (name: string) => {
            const ring = (n: number, y: number) =>
                Array.from({ length: n }, (_, i) => {
                    const a = (i / n) * 2 * Math.PI;
                    return `(xy ${10 + 5 * Math.cos(a)} ${y + 5 * Math.sin(a)})`;
                }).join("");
            const zone = (layer: string, n: number) =>
                `(zone (net 1) (net_name "${name}") (layer "${layer}")
                  (filled_polygon (layer "${layer}") (pts ${ring(n, 10)})))`;
            const text = board(name).replace(/\)$/, "");
            const parsed = new BoardParser().parse(
                `${text}${zone("F.Cu", 6000)}${zone("B.Cu", 12)})`,
            );
            return new KicadPCB(`${name}.kicad_pcb`, parsed as never);
        };
        const PLANE = ":F.Cu:Zones";
        const POUR = ":B.Cu:Zones";

        let canvas: HTMLCanvasElement;
        let viewer: BoardViewer;
        /** The layers painted since the last call, sorted. */
        let painted: () => string[];
        const kept = () => [...viewer.renderer.layers].length;

        setup(async () => {
            canvas = document.createElement("canvas");
            canvas.style.cssText = "width:400px;height:300px";
            document.body.append(canvas);
            viewer = new BoardViewer(canvas, true, themes.default.board);
            await viewer.setup();
            let names: string[] = [];
            const start_layer = viewer.renderer.start_layer;
            viewer.renderer.start_layer = function (name: string) {
                names.push(name);
                return start_layer.call(this, name);
            };
            painted = () => {
                const all = names.sort();
                names = [];
                return all;
            };
        });
        teardown(() => {
            viewer.dispose();
            canvas.remove();
        });

        test("only what waits for a fill is left to do on load", async () => {
            await viewer.load(planes("shown"));
            const [shown, layers, count] = [
                viewer.board,
                viewer.layers,
                kept(),
            ];
            const all = painted();
            expect(all).to.include.members([PLANE, POUR, "F.Cu"]);

            const next = planes("next");
            await viewer.paint_ahead(next);
            const ahead = painted();
            expect(ahead).to.include.members([POUR, "F.Cu"]);
            expect(ahead).to.not.include(PLANE);
            expect(viewer.board, "shown meanwhile").to.equal(shown);
            expect(viewer.layers).to.equal(layers);

            await viewer.load(next);
            const rest = painted();
            expect(rest).to.include(PLANE);
            expect(rest).to.not.include.members([POUR, "F.Cu"]);
            expect([...ahead, ...rest].sort()).to.deep.equal(all);
            expect(viewer.board).to.equal(next);
            expect(kept(), "the shown board's layers are freed").to.equal(
                count,
            );
        });

        test("is done again when the colours change before the load", async () => {
            await viewer.load(planes("shown"));
            const [all, count] = [painted(), kept()];
            const next = planes("next");
            await viewer.paint_ahead(next);
            viewer.set_color_mode("net");
            painted();
            await viewer.load(next);
            expect(painted()).to.deep.equal(all);
            expect(viewer.layers.net_colored).to.equal(true);
            expect(kept()).to.equal(count);
        });

        test("takes its net colours from the board it is of", async () => {
            const color = () =>
                (viewer as unknown as { painter: BoardPainter }).painter
                    .net_colored;
            viewer.set_color_mode("net");
            await viewer.load(planes("shown"));
            const all = painted();
            const next = planes("next");
            await viewer.paint_ahead(next);
            const ahead = painted();
            await viewer.load(next);
            viewer.draw_now();
            expect([...ahead, ...painted()].sort()).to.deep.equal(all);
            expect(color()).to.equal(next);
        });

        test("is dropped for a board that was not painted ahead", async () => {
            await viewer.load(planes("shown"));
            const count = kept();
            await viewer.paint_ahead(planes("first"));
            await viewer.load(planes("second"));
            expect(kept()).to.equal(count);
        });

        test("is dropped for another board, or for the one shown", async () => {
            const shown = planes("shown");
            await viewer.load(shown);
            const count = kept();
            const [first, second] = [planes("first"), planes("second")];
            // The first gives way while it is being painted.
            await Promise.all([
                viewer.paint_ahead(first),
                viewer.paint_ahead(second),
            ]);
            await viewer.paint_ahead(shown);
            expect(kept()).to.equal(count);
        });

        test("a load that does not wait paints the rest once", async () => {
            const next = planes("next");
            await viewer.load(planes("shown"));
            const all = painted();
            const ahead = viewer.paint_ahead(next);
            await viewer.load(next);
            await ahead;
            expect(painted()).to.deep.equal(all);
        });
    });
});
