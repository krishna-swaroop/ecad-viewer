/**
 * Parallel board parsing: the merged pieces must be exactly what one
 * BoardParser.parse of the whole file gives, for every board in the test tree
 * and several piece counts.
 */
import * as fs from "fs";
import * as path from "path";

import { BoardParser } from "../src/board_parser";
import { split_board_text } from "../src/board_split";

function boards(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...boards(full));
        else if (entry.name.endsWith(".kicad_pcb")) out.push(full);
    }
    return out;
}

const files = boards(__dirname).filter((f) => !f.includes("malformed"));

/** The merged pieces, or null when any was refused. */
function split_parse(text: string, k: number) {
    const parser = new BoardParser();
    const texts = split_board_text(text, k);
    const chunks = texts.map((t, i) => parser.parseChunk(t, i === 0));
    const whole = chunks.filter((c) => c !== null);
    return {
        count: texts.length,
        pod:
            whole.length && whole.length === texts.length
                ? parser.mergeChunks(whole)
                : null,
    };
}

const SEGMENT = (n: number) =>
    `(segment (start ${n} 0) (end 1 1) (width 0.2) (layer "F.Cu") (net 1))`;

describe("split_board_text + parseChunk + mergeChunks", () => {
    it("finds board fixtures to test", () => {
        expect(files.length).toBeGreaterThan(3);
    });

    for (const file of files) {
        const name = path.relative(__dirname, file);
        for (const k of [2, 3, 5]) {
            it(`${name}, ${k} pieces, matches a whole parse`, () => {
                const text = fs.readFileSync(file, "utf8");
                const { count, pod } = split_parse(text, k);
                if (count) expect(pod).toEqual(new BoardParser().parse(text));
            });
        }
    }

    it("really splits a board that has enough items", () => {
        const file = files.find((f) => f.endsWith("video.kicad_pcb"))!;
        const { count, pod } = split_parse(fs.readFileSync(file, "utf8"), 4);
        expect(count).toBe(4);
        expect(pod).not.toBeNull();
    });

    it("keeps settings that come after items, in file order", () => {
        const text = `(kicad_pcb
\t(version 20240108)
\t(net 0 "")
\t${SEGMENT(1)}
\t${SEGMENT(2)}
\t(net 1 "LATE")
\t(property "A" "first")
\t${SEGMENT(3)}
\t${SEGMENT(4)}
\t(property "A" "last")
\t(embedded_fonts no)
)
`;
        for (const k of [2, 3, 4, 8]) {
            const { count, pod } = split_parse(text, k);
            expect(count).toBeGreaterThan(1);
            expect(pod).toEqual(new BoardParser().parse(text));
        }
    });

    it("refuses pieces cut inside a string or a nested list", () => {
        const items = [1, 2, 3].map((n) => `\t${SEGMENT(n)}\n`).join("");
        const inside = "\n\t(segment".repeat(40);
        for (const item of [
            `\t(gr_text "${inside}" (at 1 2) (layer "F.SilkS"))\n`,
            `\t(footprint "a"${inside}${")".repeat(40)})\n`,
        ]) {
            const text = `(kicad_pcb\n\t(version 1)\n${item}${items})`;
            const { count, pod } = split_parse(text, 2);
            expect(count).toBe(2);
            expect(pod).toBeNull();
        }
    });

    it("is not misled by its own mark in a file", () => {
        const start = "(kicad_pcb\n\t(prism_chunk_end)\n\t(net 1 ";
        const end = "\n(prism_chunk_end))";
        const parser = new BoardParser();
        expect(parser.parseChunk(`${start}"A")${end}`, true)).not.toBeNull();
        // Cut inside a string, which takes in the real mark.
        expect(parser.parseChunk(`${start}"A${end}`, true)).toBeNull();
    });

    it("refuses a board that closes early", () => {
        const items = [1, 2, 3, 4].map((n) => `\t${SEGMENT(n)}\n`);
        items[1] += ")";
        const text = `(kicad_pcb\n\t(version 1)\n${items.join("")})`;
        expect(split_parse(text, 2).pod).toBeNull();
    });

    it("leaves other texts whole", () => {
        for (const text of [
            "",
            "(kicad_sch\n\t(version 1)\n\t(paper A4))",
            `(kicad_pcb (version 1) (net 0 "") ${SEGMENT(1)} ${SEGMENT(2)})`,
            "(kicad_pcb\n\t(version 1)\n\t(paper A4)) trailing",
        ]) {
            expect(split_board_text(text, 4)).toEqual([]);
        }
    });
});
