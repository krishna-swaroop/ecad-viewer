/**
 * What happens between a board being parsed and it being painted, while its
 * zone fills are still being made in workers.
 */
import { expect } from "@esm-bundle/chai";
import { BoardParser } from "kicad-parser";

import "../build/ecad-viewer.js";

import { KicadPCB } from "../src/kicad";
import themes from "../src/kicanvas/themes";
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
});
