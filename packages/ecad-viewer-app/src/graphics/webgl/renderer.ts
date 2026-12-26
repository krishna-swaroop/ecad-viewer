/*
    Copyright (c) 2023 Alethea Katherine Flowers.
    Published under the standard MIT License.
    Full text available at: https://opensource.org/licenses/MIT
*/

import { Color } from "../../base/color";
import { Angle, Matrix3, Vec2 } from "../../base/math";
import { RenderLayer, Renderer } from "../renderer";
import { Arc, Circle, Outline, Polygon, Polyline } from "../shapes";
import type { ShaderProgram } from "./helpers";
import { SmoothTarget } from "./smooth-target";
import {
    PillSet,
    PolygonSet,
    PrimitiveSet,
    SharedGeometry,
    ShaderTypes,
} from "./vector";

/**
 * WebGL2-based renderer
 */
export class WebGL2Renderer extends Renderer {
    override image(
        img: HTMLImageElement,
        x: number,
        y: number,
        scale: number,
    ): void {
        throw new Error("Method not implemented.");
    }
    /** Graphics layers */
    #layers: WebGL2RenderLayer[] = [];

    /** The layer currently being drawn to. */
    #active_layer: WebGL2RenderLayer | null;

    /** Projection matrix for clip -> screen */
    projection_matrix: Matrix3 = Matrix3.identity();

    /** WebGL backend */
    gl?: WebGL2RenderingContext;

    /** What several layers draw but the GPU holds once. */
    readonly shared_geometry = new SharedGeometry();

    #shader_programs: Map<ShaderTypes, ShaderProgram> = new Map();

    /**
     * Create a new WebGL2Renderer
     */
    constructor(canvas: HTMLCanvasElement) {
        super(canvas);
    }

    /**
     * Create and configure the WebGL2 context.
     */
    override async setup() {
        const gl = this.canvas.getContext("webgl2", {
            alpha: false,
            // Still frames are smoothed in #smooth_target instead.
            antialias: false,
        });

        if (gl == null) {
            throw new Error("Unable to create WebGL2 context");
        }

        this.gl = gl;
        this.#smooth_target = new SmoothTarget(gl);

        this.#blend = true;
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.GREATER);

        gl.clearDepth(0);
        gl.clearColor(...this.background_color.to_array());
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

        this.update_canvas_size();

        this.#shader_programs.set(
            ShaderTypes.PolygonSet,
            await PolygonSet.load_shader(gl),
        );
        this.#shader_programs.set(
            ShaderTypes.PillSet,
            await PillSet.load_shader(gl),
        );
    }

    override dispose() {
        this.#size_observer?.disconnect();
        this.#size_observer = undefined;
        // A copy: each layer takes itself off the list.
        for (const layer of [...this.#layers]) {
            layer.dispose();
        }
        this.#smooth_target?.dispose();
        this.#smooth_target = undefined;
        this.gl = undefined;
        this.#shader_programs.clear();
    }

    #blend = true;

    /**
     * Whether drawing blends with what is below. Off for an opaque layer:
     * the same picture for less work.
     */
    get blend(): boolean {
        return this.#blend;
    }

    set blend(on: boolean) {
        if (on === this.#blend || !this.gl) return;
        this.#blend = on;
        if (on) this.gl.enable(this.gl.BLEND);
        else this.gl.disable(this.gl.BLEND);
    }

    override set background_color(color: Color) {
        super.background_color = color;
        // Inset views clear with this too (viewers/board/board-view.ts).
        this.gl?.clearColor(...this.background_color.to_array());
    }

    override get background_color(): Color {
        return super.background_color;
    }

    #size_dirty = true;
    #size_observer?: ResizeObserver;

    /** Device pixels per CSS pixel. */
    get pixel_ratio(): number {
        return Math.min(window.devicePixelRatio || 1, 2);
    }

    override update_canvas_size() {
        if (!this.gl) {
            return;
        }

        // Avoid getBoundingClientRect() every frame — it forces layout.
        if (!this.#size_observer) {
            this.#size_observer = new ResizeObserver(() => {
                this.#size_dirty = true;
                // Resize the GL backing store before notifying listeners so a
                // re-paint (document comparison) does not run at 0×0 / 300×150.
                this.update_canvas_size();
                this.on_resize?.();
            });
            this.#size_observer.observe(this.canvas);
        }

        const dpr = this.pixel_ratio;
        const rect = this.canvas.getBoundingClientRect();
        const logical_w = rect.width;
        const logical_h = rect.height;
        const pixel_w = Math.round(rect.width * dpr);
        const pixel_h = Math.round(rect.height * dpr);

        // Always sync when the backing store disagrees with layout — do not
        // trust size_dirty alone (a prior 0×0 pass can clear the flag and leave
        // the default 300×150 buffer while clientWidth is already real).
        if (
            !this.#size_dirty &&
            this.canvas.width === pixel_w &&
            this.canvas.height === pixel_h
        ) {
            return;
        }
        this.#size_dirty = false;

        if (
            this.canvas_size.x == pixel_w &&
            this.canvas_size.y == pixel_h &&
            this.canvas.width === pixel_w &&
            this.canvas.height === pixel_h
        ) {
            return;
        }
        this.canvas_size.set(pixel_w, pixel_h);

        this.canvas.width = pixel_w;
        this.canvas.height = pixel_h;
        // Made again at the new size by the next still frame.
        this.#smooth_target?.dispose();

        this.gl.viewport(0, 0, pixel_w, pixel_h);
        this.projection_matrix = Matrix3.orthographic(logical_w, logical_h);
    }

    override clear_canvas() {
        if (this.gl == null) throw new Error("Uninitialized");

        // Update canvas size and projection matrix if needed. The measurement
        // inside forces layout, so a settled frame must not reach it: the
        // observer is what marks the box stale, and a zero-width backing store
        // is wrong whatever the flag says (a property read, not a layout read).
        if (this.#size_dirty || this.canvas.width === 0) {
            this.update_canvas_size();
        }

        this.begin_frame(this.canvas.width, this.canvas.height);
    }

    #smooth_target?: SmoothTarget;
    /** The size of the frame being drawn smoothly, if one is. */
    #smooth_frame?: [number, number];

    /**
     * Start a frame in the bottom left `width` by `height` device pixels of
     * the canvas. It is there once finish_frame() has been called.
     */
    begin_frame(width: number, height: number) {
        const gl = this.gl!;
        // A frame that threw may have left the smooth target bound.
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.#smooth_frame =
            !this.moving && this.#smooth_target?.bind(width, height)
                ? [width, height]
                : undefined;
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }

    override finish_frame() {
        if (!this.#smooth_frame) return;
        this.#smooth_target?.resolve(...this.#smooth_frame);
        this.#smooth_frame = undefined;
    }

    override start_layer(name: string, depth = 0) {
        if (this.gl == null) throw new Error("Uninitialized");
        this.#active_layer = new WebGL2RenderLayer(
            this,
            name,
            new PrimitiveSet(
                this.gl,
                this.#shader_programs,
                this,
                this.shared_geometry,
            ),
        );
    }

    override end_layer(): RenderLayer {
        if (this.#active_layer == null) throw new Error("No active layer");

        this.#active_layer.geometry.commit();
        this.#layers.push(this.#active_layer);
        this.#active_layer = null;

        return this.#layers.at(-1)!;
    }

    override arc(
        arc_or_center: Arc | Vec2,
        radius?: number,
        start_angle?: Angle,
        end_angle?: Angle,
        width?: number,
        color?: Color,
    ): void {
        super.prep_arc(
            arc_or_center,
            radius,
            start_angle,
            end_angle,
            width,
            color,
        );
    }

    override circle(
        circle_or_center: Circle | Vec2,
        radius?: number,
        color?: Color,
    ): void {
        const circle = super.prep_circle(circle_or_center, radius, color);

        if (!circle.color) {
            return;
        }

        this.#active_layer!.geometry.add_circle(circle);
    }

    override line(
        line_or_points: Polyline | Vec2[],
        width?: number,
        color?: Color,
    ): void {
        const line = super.prep_line(line_or_points, width, color);

        if (!line.color) {
            return;
        }

        this.#active_layer!.geometry.add_line(line);
    }

    override dots(
        xs: number[],
        ys: number[],
        radius: number,
        color: Color,
    ): void {
        // A grid has a hundred thousand of them: see placed_polylines.
        if (
            this.tracking_bbox ||
            this.color_transform ||
            !this.state.matrix.is_identity
        ) {
            super.dots(xs, ys, radius, color);
            return;
        }
        this.#active_layer!.geometry.add_dots(xs, ys, radius, color);
    }

    override polylines(lines: Vec2[][], width?: number, color?: Color): void {
        this.placed_polylines(lines, 0, 0, width, color);
    }

    override placed_polylines(
        lines: Vec2[][],
        dx: number,
        dy: number,
        width?: number,
        color?: Color,
    ): void {
        // Bulk text (net labels, board text) is stroked by the thousand on
        // layers that never track bboxes, usually at an identity state
        // matrix. In that case skip prep_line's per-stroke copy, matrix pass
        // and bbox bookkeeping: at that volume it costs more than the
        // tessellation it feeds.
        if (this.tracking_bbox || !this.state.matrix.is_identity) {
            const placed =
                dx || dy
                    ? lines.map((points) =>
                          points.map((p) => new Vec2(p.x + dx, p.y + dy)),
                      )
                    : lines;
            super.polylines(placed, width, color);
            return;
        }

        let stroke_color =
            color ?? this.state.stroke ?? Color.transparent_black;
        if (stroke_color.is_transparent_black) {
            stroke_color = this.state.stroke ?? Color.transparent_black;
        }
        if (this.color_transform) {
            stroke_color = this.color_transform(stroke_color);
        }

        this.#active_layer!.geometry.add_strokes(
            lines,
            dx,
            dy,
            width ?? this.state.stroke_width,
            stroke_color,
        );
    }

    override polygon(polygon_or_points: Polygon | Vec2[], color?: Color): void {
        const polygon = super.prep_polygon(polygon_or_points, color);

        if (!polygon.color) {
            return;
        }

        this.#active_layer!.geometry.add_polygon(polygon);
    }

    override outline(outline: Outline): void {
        const prepped = super.prep_outline(outline);
        if (prepped.color) {
            this.#active_layer!.geometry.add_outline(prepped);
        }
    }

    override get layers(): Iterable<RenderLayer> {
        const layers = this.#layers;
        return {
            *[Symbol.iterator]() {
                for (const layer of layers) {
                    yield layer;
                }
            },
        };
    }

    override remove_layer(layer: WebGL2RenderLayer) {
        const idx = this.#layers.indexOf(layer);
        if (idx == -1) {
            return;
        }
        this.#layers.splice(idx, 1);
    }
}

class WebGL2RenderLayer extends RenderLayer {
    constructor(
        public override readonly renderer: WebGL2Renderer,
        public override readonly name: string,
        public geometry: PrimitiveSet,
    ) {
        super(renderer, name);
    }

    override dispose(): void {
        this.clear();
        // Drop the renderer's reference too. Dynamic layers (grid, net
        // labels) are rebuilt many times per session; without this every
        // rebuild left a dead layer in the renderer's list.
        this.renderer.remove_layer(this);
    }

    clear() {
        this.geometry?.dispose();
    }

    render(transform: Matrix3, depth: number, global_alpha = 1) {
        const gl = this.renderer.gl!;
        const projection = this.renderer.projection_matrix;
        const pixel_ratio = this.renderer.pixel_ratio;
        const frame = {
            matrix: projection.multiply(transform),
            // The projection maps the viewport's CSS size to clip space.
            half_viewport: [
                pixel_ratio / Math.abs(projection.elements[0]!),
                pixel_ratio / Math.abs(projection.elements[4]!),
            ] as [number, number],
            pixel_ratio,
            tint: this.tint,
        };

        if (this.composite_operation != "source-over") {
            gl.blendFunc(gl.ONE_MINUS_DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
        }

        this.geometry.render(frame, depth, global_alpha);

        if (this.composite_operation != "source-over") {
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        }
    }
}
