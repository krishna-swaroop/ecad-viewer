/*
    Copyright (c) 2022 Alethea Katherine Flowers.
    Published under the standard MIT License.
    Full text available at: https://opensource.org/licenses/MIT
*/

/**
 * Low-level library for efficiently rendering sets of basic geometric
 * primitives using WebGL. Think of it as a really hard to use version
 * of SVG. This is the underlying code used by WebGL2Renderer to actually
 * turn abstract primitives into WebGL stuff.
 *
 * The highest-level and easiest to use interface is PrimitiveSet, which
 * provides a container of mixed primitives.
 *
 * The core principle here is primitive sets. These sets collect all the data
 * necessary to render *multiple* primitives. Primitive sets are write-once.
 * Call set() with a list of primitive objects to tesselate them and upload
 * their data to the GPU. Use draw() to have the GPU render the tesselated
 * geometry. Use dispose() to free GPU resources.
 *
 */

import { Color } from "../../base/color";
import type { IDisposable } from "../../base/disposable";
import { Matrix3, Vec2 } from "../../base/math";
import type { LayerTint } from "../renderer";
import {
    Circle,
    Outline,
    Polygon,
    Polyline,
    type OutlineLevel,
} from "../shapes";
import { triangulate } from "./triangulate";
import {
    build_ranges,
    cull_pills,
    cull_segments,
    cull_stats,
    cull_triangles,
    plan_cells,
    view_box,
    visible_draws,
    type Box,
    type CullRange,
} from "./cull";
import { Buffer, ShaderProgram, VertexArray } from "./helpers";
import polygon_frag_shader_src from "./polygon.frag.glsl";
import polygon_vert_shader_src from "./polygon.vert.glsl";
import pill_frag_shader_src from "./pill.frag.glsl";
import pill_vert_shader_src from "./pill.vert.glsl";

/**
 * Tesselator handles converting abstract primitives into triangles that
 * can be passed to the GPU and shaded.
 */
class Tesselator {
    /**
     * Convert a point cloud polygon into an array of triangles.
     * Populates this.vertices with the triangles and clears this.points.
     */
    static triangulate_polygon(polygon: Polygon) {
        if (polygon.vertices) {
            return polygon;
        }

        polygon.vertices = triangulate(polygon.points);
        polygon.points = [];

        return polygon;
    }
}

/** What a frame needs to know besides the matrix. */
export interface PillFrame {
    matrix: Matrix3;
    /** Half the viewport, in device pixels. */
    half_viewport: [number, number];
    /** Device pixels per CSS pixel. */
    pixel_ratio: number;
    tint?: LayerTint | null;
}

/** Whether the layer being drawn is blended; see WebGL2Renderer.blend. */
export interface BlendState {
    blend: boolean;
}

/** A colour as four bytes, in the order the GPU reads them. */
function pack_color(color: Color | false | null): number {
    const c = color || Color.red;
    const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
    return (
        ((byte(c.a) << 24) |
            (byte(c.b) << 16) |
            (byte(c.g) << 8) |
            byte(c.r)) >>>
        0
    );
}

/**
 * Draw what follows in one colour. For sets whose colour attribute is not an
 * array: they then read this value, which belongs to the context.
 */
function set_color(gl: WebGL2RenderingContext, at: GLint, packed: number) {
    gl.vertexAttrib4f(
        at,
        (packed & 255) / 255,
        ((packed >>> 8) & 255) / 255,
        ((packed >>> 16) & 255) / 255,
        (packed >>> 24) / 255,
    );
}

/**
 * A set of pills: the segments of stroked polylines, filled circles and rings.
 *
 * Each pill is one instance, expanded and shaded from its exact geometry in
 * pixels, so its edges are smooth at any zoom.
 */
export class PillSet implements IDisposable {
    /** Ends (4 floats), radii (2 floats), colour (4 bytes). */
    static readonly stride = 28;
    static readonly #words = PillSet.stride / 4;

    readonly #vao: VertexArray;
    readonly #buffer: Buffer;
    count = 0;

    /** Per-cell pill ranges, when the set was large enough to cull. */
    ranges?: CullRange[];

    /** Load the shader program required to render this primitive. */
    static async load_shader(gl: WebGL2RenderingContext) {
        return await ShaderProgram.load(
            gl,
            "pill",
            pill_vert_shader_src,
            pill_frag_shader_src,
        );
    }

    /** @param colored - false to be drawn in the colour given to render() */
    constructor(
        public gl: WebGL2RenderingContext,
        public shader: ShaderProgram,
        colored = true,
    ) {
        this.#vao = new VertexArray(gl);
        this.#buffer = new Buffer(gl);
        for (const name of ["a_ends", "a_radii", "a_color"]) {
            if (name === "a_color" && !colored) continue;
            gl.enableVertexAttribArray(shader[name]);
            gl.vertexAttribDivisor(shader[name], 1);
        }
    }

    /** Release GPU resources */
    dispose() {
        this.#vao.dispose();
        this.#buffer.dispose();
    }

    #upload(floats: Float32Array, count: number) {
        this.#buffer.set(floats.subarray(0, count * PillSet.#words));
        this.count = count;
    }

    /** Returns the first pill of each circle, and the total. */
    set_circles(circles: Circle[]): number[] {
        const floats = new Float32Array(circles.length * PillSet.#words);
        const colors = new Uint32Array(floats.buffer);
        let o = 0;
        for (const c of circles) {
            floats[o] = floats[o + 2] = c.center.x;
            floats[o + 1] = floats[o + 3] = c.center.y;
            floats[o + 4] = c.radius;
            floats[o + 5] = c.inner_radius;
            colors[o + 6] = pack_color(c.color);
            o += PillSet.#words;
        }
        this.#upload(floats, circles.length);
        return Array.from({ length: circles.length + 1 }, (_, i) => i);
    }

    /** Returns the first pill of each polyline, and the total. */
    set_lines(lines: Polyline[]): number[] {
        let capacity = 0;
        for (const line of lines) {
            capacity += Math.max(0, line.points.length - 1);
        }
        const floats = new Float32Array(capacity * PillSet.#words);
        const colors = new Uint32Array(floats.buffer);
        const starts: number[] = [];
        let count = 0;
        let o = 0;
        for (const line of lines) {
            starts.push(count);
            const radius = (line.width || 0) / 2;
            const color = pack_color(line.color);
            const points = line.points;
            for (let i = 1; i < points.length; i++) {
                const a = points[i - 1]!;
                const b = points[i]!;
                if (a.x === b.x && a.y === b.y) continue;
                floats[o] = a.x;
                floats[o + 1] = a.y;
                floats[o + 2] = b.x;
                floats[o + 3] = b.y;
                floats[o + 4] = radius;
                colors[o + 6] = color;
                o += PillSet.#words;
                count += 1;
            }
        }
        this.#upload(floats, count);
        starts.push(count);
        return starts;
    }

    /** Pills already in this set's own format. Puts them in another order. */
    set_words(floats: Float32Array, count: number) {
        this.ranges = cull_pills(floats, count, PillSet.#words) ?? undefined;
        this.#upload(floats, count);
    }

    /**
     * Segments (x1, y1, x2, y2) with a packed colour each, stroked `width` CSS
     * pixels wide.
     */
    set_segments(
        segments: Float32Array,
        packed: Uint32Array | undefined,
        width: number,
    ) {
        const count = segments.length / 4;
        const floats = new Float32Array(count * PillSet.#words);
        const colors = new Uint32Array(floats.buffer);
        for (let i = 0, o = 0; i < count; i++, o += PillSet.#words) {
            floats[o] = segments[i * 4]!;
            floats[o + 1] = segments[i * 4 + 1]!;
            floats[o + 2] = segments[i * 4 + 2]!;
            floats[o + 3] = segments[i * 4 + 3]!;
            floats[o + 4] = -width / 2;
            if (packed) colors[o + 6] = packed[i]!;
        }
        this.#upload(floats, count);
    }

    /** The [first, count] runs to draw: all, or the culled ones in `view`. */
    draws(view?: Box): [number, number][] {
        if (!this.count) return [];
        if (!this.ranges || !view) return [[0, this.count]];
        return visible_draws(this.ranges, view);
    }

    render(draws: [number, number][], color?: number) {
        this.#vao.bind();
        if (color !== undefined) {
            set_color(this.gl, this.shader["a_color"], color);
        }
        this.#buffer.bind();
        if (this.ranges) cull_stats.held += this.count * 4;
        for (const [first, count] of draws) {
            this.#draw(first, count);
            if (!this.ranges) continue;
            cull_stats.drawn += count * 4;
            cull_stats.calls += 1;
        }
    }

    #draw(first: number, count: number) {
        // WebGL2 has no base instance, so the attributes start at the range.
        const { gl, shader } = this;
        const { stride } = PillSet;
        const at = first * stride;
        gl.vertexAttribPointer(
            shader["a_ends"],
            4,
            gl.FLOAT,
            false,
            stride,
            at,
        );
        gl.vertexAttribPointer(
            shader["a_radii"],
            2,
            gl.FLOAT,
            false,
            stride,
            at + 16,
        );
        gl.vertexAttribPointer(
            shader["a_color"],
            4,
            gl.UNSIGNED_BYTE,
            true,
            stride,
            at + 24,
        );
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }
}

/** Strokes and dots, written as they come in the format a PillSet uploads. */
class PillWriter {
    static readonly words = PillSet.stride / 4;

    floats = new Float32Array(1024 * PillWriter.words);
    #colors = new Uint32Array(this.floats.buffer);
    count = 0;

    /** Make room for `more` pills. */
    #reserve(more: number) {
        const needed = (this.count + more) * PillWriter.words;
        if (needed <= this.floats.length) return;
        const grown = new Float32Array(needed * 2);
        grown.set(this.floats);
        this.floats = grown;
        this.#colors = new Uint32Array(grown.buffer);
    }

    #push(
        ax: number,
        ay: number,
        bx: number,
        by: number,
        radius: number,
        packed: number,
    ) {
        const { floats } = this;
        const o = this.count * PillWriter.words;
        floats[o] = ax;
        floats[o + 1] = ay;
        floats[o + 2] = bx;
        floats[o + 3] = by;
        floats[o + 4] = radius;
        floats[o + 5] = 0;
        this.#colors[o + 6] = packed;
        this.count += 1;
    }

    /** Polylines, moved by (dx, dy). */
    strokes(
        lines: Vec2[][],
        dx: number,
        dy: number,
        width: number,
        color: Color,
    ) {
        let segments = 0;
        for (const points of lines) segments += points.length;
        this.#reserve(segments);
        const packed = pack_color(color);
        for (const points of lines) {
            for (let i = 1; i < points.length; i++) {
                const a = points[i - 1]!;
                const b = points[i]!;
                if (a.x === b.x && a.y === b.y) continue;
                this.#push(
                    a.x + dx,
                    a.y + dy,
                    b.x + dx,
                    b.y + dy,
                    width / 2,
                    packed,
                );
            }
        }
    }

    /** A disc at every crossing of the columns `xs` and the rows `ys`. */
    dots(xs: number[], ys: number[], radius: number, color: Color) {
        this.#reserve(xs.length * ys.length);
        const packed = pack_color(color);
        for (const x of xs) {
            for (const y of ys) this.#push(x, y, x, y, radius, packed);
        }
    }
}

/**
 * A set of filled polygons
 */
export class PolygonSet implements IDisposable {
    shader: ShaderProgram;
    vao: VertexArray;
    position_buf: Buffer;
    color_buf?: Buffer;
    vertex_count: number;

    /**
     * Load the shader program required to render this primitive.
     */
    static async load_shader(gl: WebGL2RenderingContext) {
        return await ShaderProgram.load(
            gl,
            "polygon",
            polygon_vert_shader_src,
            polygon_frag_shader_src,
        );
    }

    /**
     * Create a new polygon set.
     * @param {WebGL2RenderingContext} gl
     * @param {ShaderProgram?} shader - optional override for the shader program used when drawing.
     * @param colored - false to be drawn in the colour given to render()
     */
    constructor(
        public gl: WebGL2RenderingContext,
        shader: ShaderProgram,
        colored = true,
    ) {
        this.shader = shader;
        this.vao = new VertexArray(gl);
        this.position_buf = this.vao.buffer(this.shader["a_position"], 2);
        if (colored) {
            this.color_buf = this.vao.buffer(
                this.shader["a_color"],
                4,
                gl.UNSIGNED_BYTE,
                true,
            );
        }
        this.vertex_count = 0;
    }

    /**
     * Release GPU resources
     */
    dispose() {
        this.vao.dispose();
        this.position_buf.dispose();
        this.color_buf?.dispose();
    }

    /**
     * Convert an array of triangle vertices to polylines.
     *
     * This is a helper function for debugging. It allows easily drawing the
     * outlines of the results of triangulation.
     *
     */
    static polyline_from_triangles(
        triangles: Float32Array,
        width: number,
        color: Color,
    ): Polyline[] {
        const lines: Polyline[] = [];
        for (let i = 0; i < triangles.length; i += 6) {
            const a = new Vec2(triangles[i], triangles[i + 1]);
            const b = new Vec2(triangles[i + 2], triangles[i + 3]);
            const c = new Vec2(triangles[i + 4], triangles[i + 5]);
            lines.push(new Polyline([a, b, c, a], width, color));
        }
        return lines;
    }

    /**
     * Tesselate (triangulate) and upload a list of polygons to the GPU.
     */
    set(polygons: Polygon[]): number[] {
        let total_vertex_data_length = 0;
        const starts: number[] = [];

        for (const polygon of polygons) {
            Tesselator.triangulate_polygon(polygon);
            total_vertex_data_length += polygon.vertices?.length ?? 0;
        }

        const total_vertices = total_vertex_data_length / 2;

        const vertex_data = new Float32Array(total_vertex_data_length);
        const color_data = new Uint32Array(total_vertices);

        let vertex_data_idx = 0;
        for (const polygon of polygons) {
            starts.push(vertex_data_idx / 2);
            if (polygon.vertices == null) {
                continue;
            }

            const first = vertex_data_idx / 2;
            vertex_data.set(polygon.vertices, vertex_data_idx);
            vertex_data_idx += polygon.vertices.length;
            color_data.fill(
                pack_color(polygon.color),
                first,
                vertex_data_idx / 2,
            );
        }

        // Large polygon sets (plane fills) are culled per triangle: one plane
        // is one polygon, so polygon-level cells could never skip it.
        const triangle_ranges = cull_triangles(vertex_data, color_data);
        if (triangle_ranges) this.ranges = triangle_ranges;
        this.position_buf.set(vertex_data);
        this.color_buf?.set(color_data);
        this.vertex_count = vertex_data_idx / 2;
        starts.push(this.vertex_count);
        return starts;
    }

    /** Upload triangles that are grouped for culling already. */
    set_grouped(vertices: Float32Array, ranges: CullRange[]) {
        this.position_buf.set(vertices);
        this.vertex_count = vertices.length / 2;
        this.ranges = ranges;
    }

    /** Per-cell vertex ranges, when the set was large enough to cull. */
    ranges?: CullRange[];

    render(view?: Box, color?: number) {
        if (!this.vertex_count) {
            return;
        }
        this.vao.bind();
        if (color !== undefined) {
            set_color(this.gl, this.shader["a_color"], color);
        }
        draw_ranges(this.gl, this.vertex_count, this.ranges, view);
    }
}

/**
 * A set of primitives
 *
 * This is the primary interface to this module. It's used to collect a set
 * of primitives (circles, polylines, and polygons), upload their data to the
 * GPU, and draw them together. This is conceptually a "layer", all primitives
 * are drawn at the same depth.
 *
 * Like the underlying primitive sets, this is intended to be write once. Once
 * you call commit() the primitive data is released from working RAM and exists
 * only in the GPU buffers. To modify the data, you'd dispose() of this layer
 * and create a new one.
 *
 */

/** Draw all vertices, or only the culled ranges that meet `view`. */
function draw_ranges(
    gl: WebGL2RenderingContext,
    vertex_count: number,
    ranges: CullRange[] | undefined,
    view: Box | undefined,
) {
    if (!ranges || !view) {
        gl.drawArrays(gl.TRIANGLES, 0, vertex_count);
        return;
    }
    cull_stats.held += vertex_count;
    for (const [first, count] of visible_draws(ranges, view)) {
        gl.drawArrays(gl.TRIANGLES, first, count);
        cull_stats.drawn += count;
        cull_stats.calls += 1;
    }
}

/** Width of an area's outline, in CSS pixels. */
export const OUTLINE_WIDTH = 1.2;

/**
 * An outline is drawn at this many times its layer's opacity, up to opaque:
 * a fill faint enough to see through still has a clear edge.
 */
export const OUTLINE_GAIN = 2.7;

/** An outline may be off by this many device pixels. */
const OUTLINE_ERROR = 0.75;

/** The coarsest of `levels` (finest first) no coarser than `tolerance`. */
function level_within<T extends { tolerance: number }>(
    levels: readonly T[],
    tolerance: number,
): T {
    let best = levels[0]!;
    for (const level of levels) {
        if (level.tolerance <= tolerance) best = level;
    }
    return best;
}

/** The outlines of one layer, at each of their levels of detail. */
class OutlineSet implements IDisposable {
    /** Finest first. */
    readonly #levels: { tolerance: number; set: PillSet }[] = [];

    constructor(
        gl: WebGL2RenderingContext,
        shader: ShaderProgram,
        outlines: Outline[],
    ) {
        const tolerances = new Set<number>();
        for (const { levels } of outlines) {
            for (const level of levels) tolerances.add(level.tolerance);
        }
        for (const tolerance of [...tolerances].sort((a, b) => a - b)) {
            // An outline without this level takes part with its next finer one.
            const parts = outlines.map(
                ({ levels }) => level_within(levels, tolerance).segments,
            );
            const length = parts.reduce((sum, p) => sum + p.length, 0);
            const segments = new Float32Array(length);
            const colors = new Uint32Array(length / 4);
            let o = 0;
            parts.forEach((part, i) => {
                segments.set(part, o);
                colors.fill(
                    pack_color(outlines[i]!.color),
                    o / 4,
                    (o + part.length) / 4,
                );
                o += part.length;
            });
            const set = new PillSet(gl, shader);
            set.ranges = cull_segments(segments, colors) ?? undefined;
            set.set_segments(segments, colors, OUTLINE_WIDTH);
            this.#levels.push({ tolerance, set });
        }
    }

    /** One outline grouped for culling already, drawn in any colour. */
    static grouped(
        gl: WebGL2RenderingContext,
        shader: ShaderProgram,
        levels: readonly OutlineLevel[],
    ): OutlineSet {
        const outline = new OutlineSet(gl, shader, []);
        for (const { tolerance, segments, ranges } of levels) {
            const set = new PillSet(gl, shader, false);
            set.ranges = ranges;
            set.set_segments(segments, undefined, OUTLINE_WIDTH);
            outline.#levels.push({ tolerance, set });
        }
        return outline;
    }

    dispose() {
        for (const { set } of this.#levels) set.dispose();
    }

    get count() {
        return this.#levels.reduce((sum, { set }) => sum + set.count, 0);
    }

    /** The coarsest level that looks exact at `scale` pixels per unit. */
    at(scale: number): PillSet {
        return level_within(this.#levels, OUTLINE_ERROR / scale).set;
    }
}

/**
 * GPU geometry that several layers draw, each in its own colour: a zone fill
 * is on its copper layer and again in a net highlight, and a plane's fill is
 * by far the largest thing on a board. Known by the array it was made from,
 * and freed when the last layer that draws it goes.
 */
export class SharedGeometry {
    readonly #entries = new Map<
        Float32Array,
        { set: IDisposable; users: number }
    >();

    get size() {
        return this.#entries.size;
    }

    acquire<T extends IDisposable>(key: Float32Array, make: () => T): T {
        let entry = this.#entries.get(key);
        if (!entry) {
            entry = { set: make(), users: 0 };
            this.#entries.set(key, entry);
        }
        entry.users += 1;
        return entry.set as T;
    }

    release(key: Float32Array) {
        const entry = this.#entries.get(key);
        if (!entry || --entry.users > 0) return;
        entry.set.dispose();
        this.#entries.delete(key);
    }
}

/** A layer's own set, or a shared one and the colour to draw it in. */
interface Part<T> {
    set: T;
    shared?: { key: Float32Array; color: number };
}

/**
 * Split `shapes` into parts, keeping their order: within a layer the first
 * shape drawn at a pixel wins. Shapes without a key are batched.
 */
function to_parts<S extends { color: Color | false | null }, T>(
    shapes: readonly S[],
    key_of: (shape: S) => Float32Array | undefined,
    batch: (shapes: S[]) => T,
    share: (key: Float32Array, shape: S) => T,
): Part<T>[] {
    const parts: Part<T>[] = [];
    let run: S[] = [];
    const flush = () => {
        if (run.length) parts.push({ set: batch(run) });
        run = [];
    };
    for (const shape of shapes) {
        const key = key_of(shape);
        if (!key) {
            run.push(shape);
            continue;
        }
        flush();
        const color = pack_color(shape.color);
        parts.push({ set: share(key, shape), shared: { key, color } });
    }
    flush();
    return parts;
}

const polyline_box = (l: Polyline): Box => points_box(l.points, l.width / 2);
const circle_box = (c: Circle): Box => ({
    x0: c.center.x - c.radius,
    y0: c.center.y - c.radius,
    x1: c.center.x + c.radius,
    y1: c.center.y + c.radius,
});

function points_box(points: Vec2[], pad: number): Box {
    let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
    for (const p of points) {
        if (p.x < x0) x0 = p.x;
        if (p.y < y0) y0 = p.y;
        if (p.x > x1) x1 = p.x;
        if (p.y > y1) y1 = p.y;
    }
    return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}

export enum ShaderTypes {
    PolygonSet = "polygon",
    PillSet = "pill",
}

/**
 * A layer's pills take a short range of depth, for their coverage: see
 * pill.frag.glsl. The step is several units of a 24-bit depth buffer; the
 * whole range is far less than the distance to the next layer.
 */
const COVERAGE_STEPS = 64;
const DEPTH_STEP = 1e-6;
/**
 * The pass that measures coverage costs as much as drawing. With more pills of
 * a layer in view than this, each is too small for the difference to show.
 */
const MEASURED_PILLS = 500;
/** The end of that range. Polygons are drawn here, over any pill. */
const DEPTH_RANGE = (COVERAGE_STEPS + 1) * DEPTH_STEP;

export class PrimitiveSet implements IDisposable {
    #polygons: Polygon[] = [];
    #circles: Circle[] = [];
    #lines: Polyline[] = [];
    #pills?: PillWriter;
    #outlines: Outline[] = [];

    #fills: Part<PolygonSet>[] = [];
    #circle_set?: PillSet;
    #line_set?: PillSet;
    #pill_set?: PillSet;
    #edges: Part<OutlineSet>[] = [];

    /**
     * Create a new primitive set
     */
    constructor(
        public gl: WebGL2RenderingContext,
        private readonly shader_programs: Map<ShaderTypes, ShaderProgram>,
        private readonly state: BlendState,
        private readonly shared: SharedGeometry,
    ) {}

    /**
     * Release GPU resources
     */
    dispose() {
        for (const { set, shared } of [...this.#fills, ...this.#edges]) {
            if (shared) this.shared.release(shared.key);
            else set.dispose();
        }
        this.#fills = [];
        this.#edges = [];
        this.#circle_set?.dispose();
        this.#line_set?.dispose();
        this.#pill_set?.dispose();
    }

    /**
     * Clear committed geometry
     */
    clear() {
        this.dispose();

        this.#circle_set = undefined;
        this.#line_set = undefined;
        this.#pill_set = undefined;
        this.#pills = undefined;

        this.#polygons = [];
        this.#circles = [];
        this.#lines = [];
        this.#outlines = [];
    }

    /**
     * Collect a new filled circle
     */
    add_circle(circle: Circle) {
        this.#circles.push(circle);
    }

    /**
     * Collect a new filled polygon
     */
    add_polygon(polygon: Polygon) {
        this.#polygons.push(polygon);
    }

    /**
     * Collect a new polyline
     */
    add_line(line: Polyline) {
        this.#lines.push(line);
    }

    /** Collect the strokes of text, moved by (dx, dy). */
    add_strokes(
        lines: Vec2[][],
        dx: number,
        dy: number,
        width: number,
        color: Color,
    ) {
        this.#pills ??= new PillWriter();
        this.#pills.strokes(lines, dx, dy, width, color);
    }

    /** Collect a disc at every crossing of `xs` and `ys`. */
    add_dots(xs: number[], ys: number[], radius: number, color: Color) {
        this.#pills ??= new PillWriter();
        this.#pills.dots(xs, ys, radius, color);
    }

    /**
     * Collect the outline of an area
     */
    add_outline(outline: Outline) {
        this.#outlines.push(outline);
    }

    /**
     * Tesselate all collected primitives and upload their data to the GPU.
     */
    commit() {
        const pill_shader = this.shader_programs.get(ShaderTypes.PillSet)!;
        if (this.#polygons.length) {
            const { gl } = this;
            const shader = this.shader_programs.get(ShaderTypes.PolygonSet)!;
            this.#fills = to_parts(
                this.#polygons,
                (p) => (p.ranges ? p.vertices : undefined),
                (polygons) => {
                    // Polygons are culled per triangle inside set().
                    const set = new PolygonSet(gl, shader);
                    set.set(polygons);
                    return set;
                },
                (vertices, { ranges }) =>
                    this.shared.acquire(vertices, () => {
                        const set = new PolygonSet(gl, shader, false);
                        set.set_grouped(vertices, ranges!);
                        return set;
                    }),
            );
            this.#polygons = undefined!;
        }
        if (this.#lines.length) {
            this.#line_set = new PillSet(this.gl, pill_shader);
            const plan = plan_cells(
                this.#lines,
                polyline_box,
                (l) => l.points.length,
            );
            const starts = this.#line_set.set_lines(plan?.order ?? this.#lines);
            if (plan) this.#line_set.ranges = build_ranges(plan, starts);
            this.#lines = undefined!;
        }
        if (this.#pills?.count) {
            this.#pill_set = new PillSet(this.gl, pill_shader);
            this.#pill_set.set_words(this.#pills.floats, this.#pills.count);
            this.#pills = undefined;
        }
        if (this.#circles.length) {
            this.#circle_set = new PillSet(this.gl, pill_shader);
            const plan = plan_cells(this.#circles, circle_box);
            const starts = this.#circle_set.set_circles(
                plan?.order ?? this.#circles,
            );
            if (plan) this.#circle_set.ranges = build_ranges(plan, starts);
            this.#circles = undefined!;
        }
        if (this.#outlines.length) {
            const { gl } = this;
            this.#edges = to_parts(
                this.#outlines,
                ({ levels }) =>
                    levels[0]?.ranges ? levels[0].segments : undefined,
                (outlines) => new OutlineSet(gl, pill_shader, outlines),
                (segments, { levels }) =>
                    this.shared.acquire(segments, () =>
                        OutlineSet.grouped(gl, pill_shader, levels),
                    ),
            );
            this.#outlines = undefined!;
        }
    }

    /** Vertices held by this layer's sets; for diagnostics. */
    get vertex_count() {
        return (
            this.#fills.reduce((sum, { set }) => sum + set.vertex_count, 0) +
            (this.#line_set?.count ?? 0) * 4 +
            (this.#pill_set?.count ?? 0) * 4 +
            (this.#circle_set?.count ?? 0) * 4 +
            this.#edges.reduce((sum, { set }) => sum + set.count, 0) * 4
        );
    }

    /**
     * Draw all the previously commit()ed primitives
     * @param frame - the camera and viewport
     * @param depth - used for depth testing
     * @param alpha - multiplies the alpha of the colors
     */
    render(frame: PillFrame, depth = 0, alpha = 1) {
        const { matrix } = frame;
        const tint = frame.tint
            ? ([
                  frame.tint.color.r,
                  frame.tint.color.g,
                  frame.tint.color.b,
                  frame.tint.amount,
              ] as const)
            : ([0, 0, 0, 0] as const);
        const scale =
            Math.hypot(
                matrix.elements[0]! * frame.half_viewport[0],
                matrix.elements[1]! * frame.half_viewport[1],
            ) || 0;
        const edges = this.#edges.map(({ set, shared }) => ({
            set: set.at(scale),
            color: shared?.color,
        }));
        // The world box this matrix shows, for culled sets only.
        const culled =
            this.#fills.some(({ set }) => set.ranges) ||
            this.#line_set?.ranges ||
            this.#circle_set?.ranges ||
            this.#pill_set?.ranges ||
            edges.some(({ set }) => set.ranges);
        const view = culled ? view_box(matrix.inverse()) : undefined;

        if (this.#fills.length) {
            const shader = this.shader_programs.get(ShaderTypes.PolygonSet)!;
            shader.bind();
            shader["u_matrix"].mat3f(false, matrix.elements);
            shader["u_depth"].f1(depth + DEPTH_RANGE);
            shader["u_alpha"].f1(alpha);
            shader["u_tint"].f4(...tint);
            for (const { set, shared } of this.#fills) {
                set.render(view, shared?.color);
            }
        }

        const pills = [this.#circle_set, this.#line_set, this.#pill_set]
            .filter((s) => !!s)
            .map((set) => ({ set, color: undefined }));
        if (!pills.length && !edges.length) return;

        const shader = this.shader_programs.get(ShaderTypes.PillSet)!;
        shader.bind();
        shader["u_matrix"].mat3f(false, matrix.elements);
        shader["u_half_viewport"].f2(...frame.half_viewport);
        shader["u_pixel_ratio"].f1(frame.pixel_ratio);
        shader["u_steps"].f1(COVERAGE_STEPS);
        shader["u_depth_step"].f1(DEPTH_STEP);
        shader["u_tint"].f4(...tint);
        if (pills.length) {
            shader["u_depth"].f1(depth);
            shader["u_alpha"].f1(alpha);
            this.#render_pills(shader, pills, view, true);
        }
        if (edges.length) {
            // Above the layer's fills.
            shader["u_depth"].f1(depth + 2 * DEPTH_RANGE);
            shader["u_alpha"].f1(alpha * OUTLINE_GAIN);
            this.#render_pills(shader, edges, view, false);
        }
    }

    /** See pill.frag.glsl for the passes. */
    #render_pills(
        shader: ShaderProgram,
        sets: { set: PillSet; color?: number }[],
        view: Box | undefined,
        measure: boolean,
    ) {
        const { gl } = this;
        const draws = sets.map(({ set }) => set.draws(view));
        const drawn = draws.flat().reduce((sum, [, count]) => sum + count, 0);
        if (!drawn) return;

        const blended = this.state.blend;
        if (measure && blended && drawn <= MEASURED_PILLS) {
            gl.colorMask(false, false, false, false);
            shader["u_measure"].f1(1);
            sets.forEach(({ set, color }, i) => set.render(draws[i]!, color));
            gl.colorMask(true, true, true, true);
        }

        // Soft edges are blended whatever the layer's opacity.
        this.state.blend = true;
        shader["u_measure"].f1(0);
        shader["u_opaque"].f1(blended ? 0 : 1);
        sets.forEach(({ set, color }, i) => set.render(draws[i]!, color));
        this.state.blend = blended;
    }
}
