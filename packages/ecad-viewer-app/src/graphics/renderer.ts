/*
    Copyright (c) 2023 Alethea Katherine Flowers.
    Published under the standard MIT License.
    Full text available at: https://opensource.org/licenses/MIT
*/

import { Color } from "../base/color";
import type { IDisposable } from "../base/disposable";
import { Angle, BBox, Arc as MathArc, Matrix3, Vec2 } from "../base/math";
import { Arc, Circle, Outline, Polygon, Polyline, Image } from "./shapes";

/**
 * KiCanvas' abstraction over various graphics backends.
 *
 * In general, KiCanvas uses a retained-mode rendering system. That is,
 * drawing commands are issued to the renderer by a "painter" and the renderer
 * does not immediately draw the specified graphics. Instead, the renderer will
 * compile all of the drawing commands together into a "layer". These layers
 * will be actually rendered later.
 *
 * This approach gives us a hell of a lot of speed in exchange for some memory
 * usage. All of the complex logic to turn schematic or board objects into
 * graphics primitives is done just once before anything is actually rendered.
 * After that, KiCanvas can easily re-draw everything with different
 * transformations, visibilities, and orders without having to re-calculate
 * everything.
 *
 */
export abstract class Renderer implements IDisposable {
    #current_bbox: BBox | null;

    canvas: HTMLCanvasElement;
    canvas_size: Vec2 = new Vec2(0, 0);
    state: RenderStateStack = new RenderStateStack();
    #background_color: Color = Color.white.copy();
    /**
     * Paint-pass-only color transform. Document comparison sets this while a
     * native item is painted; overlays and camera frames never touch it.
     */
    color_transform?: (color: Color) => Color;

    constructor(canvas: HTMLCanvasElement) {
        this.canvas = canvas;
        this.background_color = this.#background_color;
    }

    get background_color(): Color {
        return this.#background_color;
    }

    set background_color(color: Color) {
        const effectiveColor = (window as any).white_bg ? Color.white : color;
        this.#background_color = effectiveColor;
        this.canvas.style.backgroundColor = this.#background_color.to_css();
    }

    abstract setup(): Promise<void>;

    abstract dispose(): void;

    /** Optional: fired when canvas backing size changes (ResizeObserver). */
    on_resize?: () => void;

    protected prep_image(
        image_or_img: Image | HTMLImageElement,
        x?: number,
        y?: number,
        scale?: number,
        ppi?: number,
    ): Image {
        let image: Image;

        // Convert pixels to world units (assuming mm)
        // 25.4 mm / 96 DPI = ~0.26458 mm per pixel.
        // If ppi is provided, use it. Otherwise default to 300 PPI.
        const PIXEL_TO_MM = 25.4 / (ppi ?? 300);

        if (image_or_img instanceof Image) {
            image = image_or_img;
        } else {
            // Calculate the source BBox (usually the entire image)
            const src_bbox = new BBox(
                0,
                0,
                image_or_img.width,
                image_or_img.height,
            );

            // Calculate the width/height in world units
            const width = image_or_img.width * scale! * PIXEL_TO_MM;
            const height = image_or_img.height * scale! * PIXEL_TO_MM;

            // Calculate the target BBox (where it lands in the world)
            const target_bbox = new BBox(
                x! - width / 2,
                y! - height / 2,
                width,
                height,
            );

            image = new Image(
                image_or_img,
                new Vec2(x!, y!),
                scale!,
                src_bbox,
                target_bbox,
            );
        }

        // Apply transformations to the center and the target bounding box
        image.center = this.state.matrix.transform(image.center);
        image.target_bbox = image.target_bbox.transform(this.state.matrix);

        this.add_bbox(image.target_bbox);

        return image;
    }

    /**
     * Update the canvas and context with the new viewport size if needed. This
     * is typically called by clear_canvas().
     */
    abstract update_canvas_size(): void;

    /**
     * Clear the canvas. Typically called at the start of a frame.
     */
    abstract clear_canvas(): void;

    /**
     * Whether the camera is moving. A renderer may then trade smooth edges for
     * speed: the frame is replaced within milliseconds.
     */
    moving = false;

    /** Called when everything of a frame has been drawn. */
    finish_frame(): void {}

    /**
     * Start a new bbox for automatically tracking bounding boxes of drawn objects.
     */
    start_bbox(): void {
        this.#current_bbox = new BBox(0, 0, 0, 0);
    }

    /**
     * Whether a painter currently tracks bounding boxes. Backends use this to
     * skip per-primitive bbox work they would throw away.
     */
    protected get tracking_bbox(): boolean {
        return this.#current_bbox != null;
    }

    /**
     * Adds a bbox to the current bbox.
     */
    add_bbox(bb: BBox) {
        const cur = this.#current_bbox;
        if (!cur || !bb.valid) {
            return;
        }
        if (!cur.valid) {
            cur.x = bb.x;
            cur.y = bb.y;
            cur.w = bb.w;
            cur.h = bb.h;
            cur.context = bb.context;
            return;
        }
        const x1 = Math.min(cur.x, bb.x);
        const y1 = Math.min(cur.y, bb.y);
        const x2 = Math.max(cur.x2, bb.x2);
        const y2 = Math.max(cur.y2, bb.y2);
        cur.x = x1;
        cur.y = y1;
        cur.w = x2 - x1;
        cur.h = y2 - y1;
        cur.context = bb.context;
    }

    /**
     * Stop adding drawing to the current bbox and return it.
     */
    end_bbox(context: any): BBox {
        const bb = this.#current_bbox;
        if (bb == null) {
            throw new Error("No current bbox");
        }

        bb.context = context;

        this.#current_bbox = null;
        return bb;
    }

    /**
     * Start a new layer of graphics.
     *
     * Each layer represents a set of primitives
     * that are all drawn at the same time and at the same depth. end_layer()
     * must be called for the graphics to actually show up.
     */
    abstract start_layer(name: string): void;

    /**
     * Finish a layer of graphics.
     *
     * Performs any additional work needed such as tesselation and buffer
     * management.
     */
    abstract end_layer(): RenderLayer;

    /**
     * Iterate through layers.
     */
    abstract get layers(): Iterable<RenderLayer>;

    /**
     * Remove a layer, called automatically by layer.dispose
     */
    abstract remove_layer(layer: RenderLayer): void;

    /**
     * Draw a filled circle
     */
    abstract circle(circle: Circle): void;
    abstract circle(center: Vec2, radius: number, color?: Color): void;
    abstract circle(
        circle_or_center: Circle | Vec2,
        radius?: number,
        color?: Color,
    ): void;

    protected prep_circle(
        circle_or_center: Circle | Vec2,
        radius?: number,
        color?: Color,
    ): Circle {
        let circle: Circle;
        if (circle_or_center instanceof Circle) {
            circle = circle_or_center;
        } else {
            circle = new Circle(
                circle_or_center,
                radius!,
                color ?? this.state.fill,
            );
        }

        if (!circle.color || circle.color.is_transparent_black) {
            circle.color = this.state.fill ?? Color.transparent_black;
        }
        if (this.color_transform) {
            circle.color = this.color_transform(circle.color);
        }

        circle.center = this.state.matrix.transform(circle.center);

        if (this.#current_bbox) {
            const radial = new Vec2(circle.radius, circle.radius);
            this.add_bbox(
                BBox.from_points([
                    circle.center.add(radial),
                    circle.center.sub(radial),
                ]),
            );
        }

        return circle;
    }

    /**
     * Draw a stroked arc
     */
    abstract arc(arc: Arc): void;
    abstract arc(
        center: Vec2,
        radius: number,
        start_angle: Angle,
        end_angle: Angle,
        width?: number,
        color?: Color,
    ): void;
    abstract arc(
        arc_or_center: Arc | Vec2,
        radius?: number,
        start_angle?: Angle,
        end_angle?: Angle,
        width?: number,
        color?: Color,
    ): void;

    protected prep_arc(
        arc_or_center: Arc | Vec2,
        radius?: number,
        start_angle?: Angle,
        end_angle?: Angle,
        width?: number,
        color?: Color,
    ): Arc {
        let arc: Arc;
        if (arc_or_center instanceof Arc) {
            arc = arc_or_center;
        } else {
            arc = new Arc(
                arc_or_center,
                radius!,
                start_angle ?? new Angle(0),
                end_angle ?? new Angle(Math.PI * 2),
                width ?? this.state.stroke_width,
                color ?? this.state.stroke,
            );
        }

        if (!arc.color || arc.color.is_transparent_black) {
            arc.color = this.state.stroke ?? Color.transparent_black;
        }

        // TODO: This should probably be its own method.
        const math_arc = new MathArc(
            arc.center,
            arc.radius,
            arc.start_angle,
            arc.end_angle,
            arc.width,
        );
        const points = math_arc.to_polyline();

        this.line(new Polyline(points, arc.width, arc.color));

        return arc;
    }

    abstract image(
        img: HTMLImageElement,
        x: number,
        y: number,
        scale: number,
        ppi?: number,
    ): void;

    /**
     * Draw a stroked polyline
     */
    abstract line(line: Polyline): void;
    abstract line(points: Vec2[], width?: number, color?: Color): void;
    abstract line(
        line_or_points: Polyline | Vec2[],
        width?: number,
        color?: Color,
    ): void;

    protected prep_line(
        line_or_points: Polyline | Vec2[],
        width?: number,
        color?: Color,
    ): Polyline {
        let line: Polyline;
        if (line_or_points instanceof Polyline) {
            line = line_or_points;
        } else {
            line = new Polyline(
                line_or_points,
                width ?? this.state.stroke_width,
                color ?? this.state.stroke,
            );
        }

        if (!line.color || line.color.is_transparent_black) {
            line.color = this.state.stroke ?? Color.transparent_black;
        }
        if (this.color_transform) {
            line.color = this.color_transform(line.color);
        }

        if (!this.state.matrix.is_identity) {
            line.points = Array.from(
                this.state.matrix.transform_all(line.points),
            );
        }

        // Bounds are only tracked while a painter asked for them. The label
        // layers stroke thousands of lines per repaint and never do, so do
        // not build a bbox per stroke for nobody.
        if (this.#current_bbox) {
            let bbox = BBox.from_points(line.points);
            bbox = bbox.grow(line.width);
            this.add_bbox(bbox);
        }

        return line;
    }

    /**
     * Draw a filled polygon
     */
    abstract polygon(polygon: Polygon): void;
    abstract polygon(points: Vec2[], color?: Color): void;
    abstract polygon(polygon_or_points: Polygon | Vec2[], color?: Color): void;

    protected prep_polygon(
        polygon_or_points: Polygon | Vec2[],
        color?: Color,
    ): Polygon {
        let polygon: Polygon;
        if (polygon_or_points instanceof Polygon) {
            polygon = polygon_or_points;
        } else {
            polygon = new Polygon(polygon_or_points, color ?? this.state.fill);
        }

        if (!polygon.color || polygon.color.is_transparent_black) {
            polygon.color = this.state.fill ?? Color.transparent_black;
        }
        if (this.color_transform) {
            polygon.color = this.color_transform(polygon.color);
        }

        const matrix = this.state.matrix;

        // Triangles only (Polygon.from_triangles): there is no point list to
        // transform. An affine transform of the triangles is the
        // triangulation of the transformed polygon, so transform them.
        if (polygon.vertices && polygon.bbox && polygon.points.length === 0) {
            if (!matrix.is_identity) {
                const v = polygon.vertices;
                const out = new Float32Array(v.length);
                const e = matrix.elements;
                let min_x = Infinity;
                let min_y = Infinity;
                let max_x = -Infinity;
                let max_y = -Infinity;
                for (let i = 0; i < v.length; i += 2) {
                    const x = v[i]! * e[0]! + v[i + 1]! * e[3]! + e[6]!;
                    const y = v[i]! * e[1]! + v[i + 1]! * e[4]! + e[7]!;
                    out[i] = x;
                    out[i + 1] = y;
                    if (x < min_x) min_x = x;
                    if (x > max_x) max_x = x;
                    if (y < min_y) min_y = y;
                    if (y > max_y) max_y = y;
                }
                polygon.vertices = out;
                polygon.ranges = undefined;
                polygon.bbox = BBox.from_corners(min_x, min_y, max_x, max_y);
            }
            if (this.#current_bbox) {
                this.add_bbox(polygon.bbox);
            }
            return polygon;
        }

        if (!matrix.is_identity) {
            polygon.points = Array.from(matrix.transform_all(polygon.points));
        }
        // Precomputed triangles are in the polygon's own coordinates; under
        // any other transform they would land in the wrong place, so drop
        // them and let the tesselator triangulate the transformed points.
        if (polygon.vertices && !matrix.is_identity) {
            polygon.vertices = undefined;
        }

        if (this.#current_bbox) {
            this.add_bbox(BBox.from_points(polygon.points));
        }

        return polygon;
    }

    /**
     * Draw the edges of an area at a constant width on screen. Backends that
     * cannot do that draw nothing.
     */
    outline(outline: Outline): void {
        this.prep_outline(outline);
    }

    protected prep_outline(outline: Outline): Outline {
        if (outline.color && this.color_transform) {
            outline.color = this.color_transform(outline.color);
        }
        const matrix = this.state.matrix;
        if (!matrix.is_identity) {
            const e = matrix.elements;
            outline.levels = outline.levels.map(({ tolerance, segments }) => {
                const out = new Float32Array(segments.length);
                for (let i = 0; i < segments.length; i += 2) {
                    const x = segments[i]!;
                    const y = segments[i + 1]!;
                    out[i] = x * e[0]! + y * e[3]! + e[6]!;
                    out[i + 1] = x * e[1]! + y * e[4]! + e[7]!;
                }
                return { tolerance, segments: out };
            });
            outline.bbox = outline.bbox.transform(matrix);
        }
        this.add_bbox(outline.bbox);
        return outline;
    }

    /** Draw a list of glyphs */
    glyphs(glyphs: any[]) {
        // TODO
    }

    /**
     * Draw several polylines that share a stroke style as a batch.
     *
     * The base implementation defers to line(); backends may override this to
     * group the polylines into fewer draw commands.
     */
    polylines(lines: Vec2[][], width?: number, color?: Color): void {
        for (const points of lines) {
            this.line(points, width, color);
        }
    }

    /** Draw a disc at every crossing of the columns `xs` and the rows `ys`. */
    dots(xs: number[], ys: number[], radius: number, color: Color): void {
        for (const x of xs) {
            for (const y of ys) this.circle(new Vec2(x, y), radius, color);
        }
    }

    /**
     * Draw polylines moved by (dx, dy). The points are left as they are, so
     * the same text can be shaped once and drawn at many places.
     */
    placed_polylines(
        lines: Vec2[][],
        dx: number,
        dy: number,
        width?: number,
        color?: Color,
    ): void {
        this.polylines(
            lines.map((points) =>
                points.map((p) => new Vec2(p.x + dx, p.y + dy)),
            ),
            width,
            color,
        );
    }
}

/** A colour a whole layer is drawn towards, and how far, from 0 to 1. */
export interface LayerTint {
    color: Color;
    amount: number;
}

export abstract class RenderLayer implements IDisposable {
    composite_operation: GlobalCompositeOperation = "source-over";
    /** Applied as the layer is drawn, so it can change with the view. */
    tint: LayerTint | null = null;

    constructor(
        public readonly renderer: Renderer,
        public readonly name: string,
    ) {}

    dispose() {
        this.renderer.remove_layer(this);
    }

    abstract clear(): void;

    abstract render(
        camera: Matrix3,
        depth: number,
        global_alpha?: number,
    ): void;
}

/** Its values are shared by the states copied from it: replace them. */
export class RenderState {
    constructor(
        public matrix: Matrix3 = Matrix3.identity(),
        public fill: Color = Color.black,
        public stroke: Color = Color.black,
        public stroke_width: number = 0,
    ) {}

    copy() {
        return new RenderState(
            this.matrix,
            this.fill,
            this.stroke,
            this.stroke_width,
        );
    }
}

export class RenderStateStack {
    #stack: RenderState[];

    constructor() {
        this.#stack = [new RenderState()];
    }

    get top() {
        return this.#stack.at(-1)!;
    }

    /**
     * @returns the current transformation matrix
     */
    get matrix(): Matrix3 {
        return this.top.matrix;
    }

    /**
     * Set the transformation matrix stack.
     */
    set matrix(mat: Matrix3) {
        this.top.matrix = mat;
    }

    get stroke(): Color {
        return this.top.stroke;
    }

    set stroke(c: Color) {
        this.top.stroke = c;
    }

    get fill(): Color {
        return this.top.fill;
    }

    set fill(c: Color) {
        this.top.fill = c;
    }

    get stroke_width(): number {
        return this.top.stroke_width;
    }

    set stroke_width(n: number) {
        this.top.stroke_width = n;
    }

    /**
     * Multiply the current matrix with the given one, which must not change
     * from then on.
     */
    multiply(mat: Matrix3) {
        const { top } = this;
        top.matrix = top.matrix.is_identity ? mat : top.matrix.multiply(mat);
    }

    /**
     * Save the current state to the stack.
     */
    push() {
        this.#stack.push(this.top.copy());
    }

    /**
     * Pop the current transformation matrix off the stack and restore the
     * previous one.
     */
    pop() {
        this.#stack.pop();
    }
}
