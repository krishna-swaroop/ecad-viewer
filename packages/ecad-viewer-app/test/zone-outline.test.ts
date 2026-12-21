/**
 * Zone outlines: a fill's edges without the slits KiCad joins its holes with,
 * and the coarser versions drawn when zoomed out.
 */
import { expect } from "@esm-bundle/chai";

import { zone_outline } from "../src/kicad/zone-outline";

type Point = [number, number];

const flat = (points: Point[]) => Float64Array.from(points.flat());

function length(segments: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < segments.length; i += 4) {
        sum += Math.hypot(
            segments[i + 2]! - segments[i]!,
            segments[i + 3]! - segments[i + 1]!,
        );
    }
    return sum;
}

/** A 20 mm square with a round hole, joined by a slit along y = 10. */
function plane(hole_points: number): Float64Array {
    const hole: Point[] = [];
    for (let i = 0; i <= hole_points; i++) {
        const a = Math.PI + (2 * Math.PI * (i % hole_points)) / hole_points;
        hole.push([10 + 5 * Math.cos(a), 10 + 5 * Math.sin(a)]);
    }
    // The slit meets the hole where the hole starts and ends.
    return flat([
        [0, 0],
        [0, 10],
        ...hole,
        [0, 10],
        [0, 20],
        [20, 20],
        [20, 0],
    ]);
}

suite("zone outline", () => {
    test("a plain ring keeps every edge, the closing one too", () => {
        const [exact] = zone_outline(
            flat([
                [0, 0],
                [10, 0],
                [10, 5],
                [0, 5],
            ]),
        );
        expect(exact!.tolerance).to.equal(0);
        expect(exact!.segments.length / 4).to.equal(4);
        expect(length(exact!.segments)).to.be.closeTo(30, 1e-4);
    });

    test("the slit to a hole is no edge", () => {
        const [exact] = zone_outline(plane(64));
        const circle = 64 * 2 * 5 * Math.sin(Math.PI / 64);
        expect(length(exact!.segments)).to.be.closeTo(80 + circle, 1e-3);
    });

    test("coarser levels have fewer segments, within their tolerance", () => {
        const levels = zone_outline(plane(2000));
        expect(levels.length).to.be.greaterThan(1);
        for (let l = 1; l < levels.length; l++) {
            const { tolerance, segments } = levels[l]!;
            const finer = levels[l - 1]!;
            expect(tolerance).to.be.greaterThan(finer.tolerance);
            expect(segments.length).to.be.lessThan(finer.segments.length);
            for (let i = 0; i < segments.length; i += 4) {
                const x = (segments[i]! + segments[i + 2]!) / 2;
                const y = (segments[i + 1]! + segments[i + 3]!) / 2;
                const to_square = Math.min(x, y, 20 - x, 20 - y);
                const to_hole = Math.abs(Math.hypot(x - 10, y - 10) - 5);
                expect(Math.min(to_square, to_hole)).to.be.below(
                    tolerance + 1e-4,
                );
            }
        }
    });

    test("a small outline is only kept exact", () => {
        expect(zone_outline(plane(64))).to.have.length(1);
    });

    test("nothing in, nothing out", () => {
        const [exact] = zone_outline(new Float64Array(0));
        expect(exact!.segments.length).to.equal(0);
    });
});
