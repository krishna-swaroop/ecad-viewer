import { expose, transfer } from "comlink";
import { BoardParser, SchematicParser, type BoardChunk } from "kicad-parser";
import {
    triangulate_flat,
    triangulation_ready,
} from "../graphics/webgl/triangulate";
import { cull_segments, cull_triangles } from "../graphics/webgl/cull";
import { zone_outline } from "../kicad/zone-outline";

/** A parsed file, and whether its text needs the CJK glyph set. */
export type ParseResult = { pod: any; has_cjk: boolean };

const CJK =
    /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u309f\uac00-\ud7af]/;

function has_cjk(content: string): boolean {
    return CJK.test(content);
}

/** One parsed piece of a board. */
export type ChunkResult = { chunk: BoardChunk; has_cjk: boolean };

/** The packed coordinates in a parsed board, which need not be copied. */
function coordinate_buffers(pod: any): ArrayBuffer[] {
    const buffers = new Set<ArrayBuffer>();
    const collect = (zones: any[] | undefined) => {
        for (const zone of zones ?? []) {
            for (const fill of zone?.filled_polygons ?? []) {
                const coords = fill?.coords;
                if (
                    coords instanceof Float64Array &&
                    coords.buffer instanceof ArrayBuffer
                ) {
                    buffers.add(coords.buffer);
                }
            }
        }
    };
    collect(pod.zones);
    for (const footprint of pod.footprints ?? []) collect(footprint?.zones);
    return [...buffers];
}

export class ParserWorker {
    set_perf_log(enabled: boolean) {
        (globalThis as any).__ECAD_PERF_LOG__ = !!enabled;
    }

    parse_board(content: string): ParseResult {
        const pod = new BoardParser().parse(content);
        return transfer(
            { pod, has_cjk: has_cjk(content) },
            coordinate_buffers(pod),
        );
    }

    /**
     * Parse one piece of a large board (see kicad-parser's board_split.ts),
     * several of them in parallel. Null when the board was cut in the wrong
     * place.
     */
    parse_board_chunk(content: string, first: boolean): ChunkResult | null {
        const chunk = new BoardParser().parseChunk(content, first);
        if (!chunk) return null;
        return transfer(
            { chunk, has_cjk: has_cjk(content) },
            coordinate_buffers(chunk.pod),
        );
    }

    /**
     * Triangulate rings (interleaved xy) exactly as the WebGL tesselator
     * would, so large zone fills are done here, in parallel, instead of one
     * after another on the main thread during paint. Each ring's outline, for
     * drawing its edge, comes with it. Results are transferred.
     */
    async prepare_fills(rings: Float64Array[]) {
        await triangulation_ready();
        const out = rings.map((ring) => {
            const triangles = triangulate_flat(ring);
            const outline = zone_outline(ring);
            // Grouped here, so that the renderer only has to upload them.
            for (const level of outline) {
                level.ranges = cull_segments(level.segments) ?? undefined;
            }
            return {
                triangles,
                ranges: cull_triangles(triangles) ?? undefined,
                outline,
            };
        });
        return transfer(
            out,
            out.flatMap(({ triangles, outline }) => [
                triangles.buffer as ArrayBuffer,
                ...outline.map((l) => l.segments.buffer as ArrayBuffer),
            ]),
        );
    }

    parse_schematic(content: string): ParseResult {
        return {
            pod: new SchematicParser().parse(content),
            has_cjk: has_cjk(content),
        };
    }
}

expose(new ParserWorker());
