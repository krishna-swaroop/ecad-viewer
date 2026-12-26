/*
    Copyright (c) 2022 Alethea Katherine Flowers.
    Published under the standard MIT License.
    Full text available at: https://opensource.org/licenses/MIT
*/

/**
 * Basic abstract geometric primitives that can be drawn using the Renderer
 * classes. These are dumb data structures- the actual code used to draw
 * them is implemented as part of the specific Renderer.
 */

import { Angle, BBox, Vec2 } from "../base/math";
import { Color } from "../base/color";
import type { CullRange } from "./webgl/cull";

type OptionalDefaultColor = Color | false | null;

export class Image {
    /**
     * Create an image primitive
     * @param img - The HTML image element to draw
     * @param center - center of the image in world coordinates
     * @param scale - scale factor to apply to the image dimensions
     * @param src_bbox - The bounding box of the source image pixels (usually 0, 0, width, height)
     * @param target_bbox - The bounding box of the destination in world coordinates
     */
    constructor(
        public img: HTMLImageElement,
        public center: Vec2,
        public scale: number,
        public src_bbox: BBox,
        public target_bbox: BBox,
    ) {}
}

/** A filled circle */
export class Circle {
    /**
     * Create a filled circle
     * @param center - center of circle
     * @param radius - circle radius
     * @param color - fill color
     * @param inner_radius - radius of a round hole in it; 0 for a full disc
     */
    constructor(
        public center: Vec2,
        public radius: number,
        public color: OptionalDefaultColor,
        public inner_radius = 0,
    ) {}
}

/** A stroked circular arc */
export class Arc {
    /**
     * Create a stroked arc
     * @param center - center of arc circle
     * @param radius - arc circle radius
     * @param start_angle - arc start angle
     * @param end_angle - arc end angle
     * @param color - stroke color
     */
    constructor(
        public center: Vec2,
        public radius: number,
        public start_angle: Angle,
        public end_angle: Angle,
        public width: number,
        public color: OptionalDefaultColor,
    ) {}
}

/** Stroked polyline */
export class Polyline {
    /**
     * Create a stroked polyline
     * @param points - line segment points
     * @param width - thickness of the rendered lines
     * @param color - stroke color
     */
    constructor(
        public points: Vec2[],
        public width: number,
        public color: OptionalDefaultColor,
    ) {}

    /**
     * Create a rectangular outline from a bounding box.
     * @param bb
     * @param width - thickness of the rendered lines
     * @param color - fill color
     */
    static from_BBox(bb: BBox, width: number, color: Color) {
        return new Polyline(
            [
                bb.top_left,
                bb.top_right,
                bb.bottom_right,
                bb.bottom_left,
                bb.top_left,
            ],
            width,
            color,
        );
    }
}

/** Filled polygon */
export class Polygon {
    vertices?: Float32Array;

    /**
     * Bounds of the polygon when it arrives as triangles only (`points`
     * empty, `vertices` set) -- see `from_triangles`. Unused otherwise.
     */
    bbox?: BBox;

    /**
     * Set when `vertices` are already grouped for culling. The renderer then
     * keeps them on the GPU once, however many layers draw them, so the array
     * must not change afterwards.
     */
    ranges?: CullRange[];

    /**
     * A polygon already triangulated: interleaved xy triangle vertices and
     * their bounds, with no point list. Saves building and transforming a
     * point array that nothing would read (large zone fills: 150k points).
     */
    static from_triangles(
        vertices: Float32Array,
        bbox: BBox,
        color: OptionalDefaultColor,
        ranges?: CullRange[],
    ): Polygon {
        const polygon = new Polygon([], color);
        polygon.vertices = vertices;
        polygon.bbox = bbox;
        polygon.ranges = ranges;
        return polygon;
    }

    /**
     * Create a filled polygon
     * @param points - point cloud representing the polygon
     * @param color - fill color
     */
    constructor(
        public points: Vec2[],
        public color: OptionalDefaultColor,
    ) {}

    /**
     * Create a filled polygon from a bounding box.
     * @param bb
     * @param color - fill color
     */
    static from_BBox(bb: BBox, color: Color) {
        return new Polygon(
            [bb.top_left, bb.top_right, bb.bottom_right, bb.bottom_left],
            color,
        );
    }
}

/** The edges of an area at one level of detail. */
export interface OutlineLevel {
    /** Largest distance from the exact edges, in world units. */
    tolerance: number;
    /** Segments as x1, y1, x2, y2. */
    segments: Float32Array;
    /** Set when `segments` are already grouped for culling. */
    ranges?: CullRange[];
}

/**
 * Thin edges of an area, as wide on screen at any zoom. Drawn above the rest
 * of its layer, so that an area and its edge can each have an opacity.
 */
export class Outline {
    /**
     * @param levels - the same edges at rising tolerances, finest first; see
     *     kicad/zone-outline.ts. When the first has `ranges`, the renderer
     *     shares them between layers, as it does Polygon.ranges
     * @param bbox - bounds of the edges
     * @param color - stroke color
     */
    constructor(
        public levels: OutlineLevel[],
        public bbox: BBox,
        public color: OptionalDefaultColor,
    ) {}
}

export type Shape = Circle | Arc | Polygon | Polyline | Image | Outline;
