import { SchematicParser } from "../src/schematic_parser";

/**
 * Netclass flags (SCH_DIRECTIVE_LABEL). KiCad writes them as `netclass_flag`;
 * `directive_label` is the spelling early 7.0 builds wrote and KiCad still
 * reads. They used to be dropped entirely, so a flag never drew and a
 * serialized sheet lost it.
 */
const SCH = `
(kicad_sch
  (version 20250114)
  (generator "eeschema")
  (uuid "00000000-0000-0000-0000-000000000001")
  (netclass_flag "" (length 3.81) (shape diamond) (at 44.45 55.88 180)
    (fields_autoplaced yes)
    (effects (font (size 1.27 1.27)) (justify right bottom))
    (uuid "00000000-0000-0000-0000-0000000000f1")
    (property "Netclass" "SLOW" (at 45.085 58.42 0)
      (effects (font (size 1.27 1.27) italic) (justify left))))
  (directive_label "" (shape dot) (at 10 10 0)
    (effects (font (size 1.27 1.27)) (justify left bottom))
    (uuid "00000000-0000-0000-0000-0000000000f2"))
)
`;

describe("netclass flags", () => {
    it("parses both spellings with shape, length and fields", () => {
        const sch = new SchematicParser().parse(SCH);
        const [flag, legacy] = sch.directive_labels!;

        expect(flag!.shape).toBe("diamond");
        expect(flag!.length).toBe(3.81);
        expect(flag!.at.rotation).toBe(180);
        expect(flag!.uuid).toBe("00000000-0000-0000-0000-0000000000f1");
        expect(flag!.properties.map((p) => [p.name, p.text])).toEqual([
            ["Netclass", "SLOW"],
        ]);

        expect(legacy!.shape).toBe("dot");
        expect(legacy!.length).toBeUndefined();
    });

    it("survives a serialize round trip", () => {
        const parser = new SchematicParser();
        const sch = parser.parse(SCH);
        const again = parser.parse(parser.save(sch));

        expect(again.directive_labels).toHaveLength(2);
        expect(again.directive_labels![0]!.shape).toBe("diamond");
        expect(again.directive_labels![0]!.length).toBe(3.81);
        expect(again.directive_labels![0]!.properties[0]!.text).toBe("SLOW");
    });
});
