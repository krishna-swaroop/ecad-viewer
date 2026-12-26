/**
 * Hidden footprint properties left as text: put back, they must be exactly
 * what a full parse gives, on every board in the test tree.
 */
import * as fs from "fs";
import * as path from "path";

import { BoardParser, restore_properties } from "../src/board_parser";
import type { I_Footprint } from "../src/proto/board";

function boards(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...boards(full));
        else if (entry.name.endsWith(".kicad_pcb")) out.push(full);
    }
    return out;
}

const deferring = new BoardParser({ defer_hidden_properties: true });

/** The footprint as if nothing had been left as text. */
function restored({ hidden_properties, ...footprint }: I_Footprint) {
    if (!hidden_properties) return footprint;
    return {
        ...footprint,
        properties_kicad_8: restore_properties(
            footprint.properties_kicad_8 ?? [],
            hidden_properties,
            (property) => property,
        ),
    };
}

function footprint(content: string, parser = deferring) {
    return parser.parse(`(kicad_pcb (footprint "A" ${content}))`)
        .footprints[0]!;
}

describe("hidden footprint properties", () => {
    it.each(
        boards(__dirname)
            .filter((f) => !f.includes("malformed"))
            .map((f) => [path.relative(__dirname, f), f]),
    )("are the same once restored: %s", (_, file) => {
        const text = fs.readFileSync(file, "utf-8");
        const whole = new BoardParser().parse(text);
        const { footprints, ...rest } = deferring.parse(text);
        expect({
            ...rest,
            ...(footprints && { footprints: footprints.map(restored) }),
        }).toEqual(whole);
    });

    it("are left out, but for the reference and value", () => {
        const fp = footprint(`(layer "F.Cu")
            (property "Reference" "R\\"1" (layer "F.SilkS") (hide yes))
            (property "Value" "10k" (layer "F.Fab"))
            (property "MPN" "(hide no)" (layer "F.Fab") (hide yes))
            (pad "1" smd rect (at 0 0))
            (property "Note" "shown" (layer "F.Fab") (hide no))`);
        expect(fp.properties_kicad_8.map((p) => p.name)).toEqual([
            "Value",
            "Note",
        ]);
        expect(fp.hidden_properties).toMatchObject({
            shown_at: [1, 3],
            reference: 'R"1',
        });
        expect(fp.hidden_properties!.value).toBeUndefined();
        expect(fp.pads.length).toBe(1);
        expect(
            restored(fp).properties_kicad_8.map((p) => [p.name, p.value]),
        ).toEqual([
            ["Reference", 'R"1'],
            ["Value", "10k"],
            ["MPN", "(hide no)"],
            ["Note", "shown"],
        ]);
    });

    it("do not take in what lies between them", () => {
        const hidden = (name: string) =>
            `(property "${name}" "X" (layer "F.Fab") (hide yes))`;
        for (const between of ["(future_tag 1)", "placed", "5", '"text"']) {
            const text = `"A" (layer "F.Cu") ${hidden("MPN")} ${between}
                ${hidden("Vendor")}`;
            const fp = footprint(text);
            expect(fp.hidden_properties!.text).not.toContain(between);
            expect(restored(fp)).toEqual(footprint(text, new BoardParser()));
        }
    });

    it("are parsed as before when written in another way", () => {
        for (const hide of ["hide", "(hide)", "(hide  yes)", "(hide true)"]) {
            const text = `(property "MPN" "X" (layer "F.Fab") ${hide})`;
            const fp = footprint(text);
            expect(fp.hidden_properties).toBeUndefined();
            expect(fp).toEqual(footprint(text, new BoardParser()));
        }
    });
});
