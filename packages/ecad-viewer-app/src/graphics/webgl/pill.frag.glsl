#version 300 es

precision highp float;

uniform float u_depth;
uniform float u_alpha;
// A colour to draw towards, and how far.
uniform vec4 u_tint;
// 1 for a pass that only finds each pixel's coverage, 0 for one that draws.
uniform float u_measure;
// Depth between two steps of coverage, and the number of steps.
uniform float u_depth_step;
uniform float u_steps;
// 1 when the layer is drawn without blending: its colours' alpha is ignored.
uniform float u_opaque;

in vec2 v_position;
flat in float v_length;
flat in vec2 v_radii;
flat in float v_square;
flat in vec4 v_color;

out vec4 o_color;

// Share of the pixel inside a disc or stroke of this radius. One thinner than
// a pixel is drawn a pixel wide and fainter, so it fades instead of breaking
// into dots.
float coverage(float distance, float radius) {
    return min(1.0, 2.0 * radius) *
        clamp(max(radius, 0.5) + 0.5 - distance, 0.0, 1.0);
}

void main() {
    float past_end = v_position.x - clamp(v_position.x, 0.0, v_length);
    // Square ends are cut by the geometry. Along a curve of short segments
    // each then covers a pixel as much as its neighbour does.
    if (v_square > 0.5) past_end = 0.0;
    float distance = length(vec2(past_end, v_position.y));
    float covered = coverage(distance, v_radii.x);
    if (v_radii.y > 0.0) covered -= coverage(distance, v_radii.y);

    if (covered < 0.004) discard;

    // Within a layer, more coverage is deeper: a shape's soft edge never cuts
    // into another's body, and equal coverage is drawn once. A soft edge that
    // came first is still blended under, which shows only on a translucent
    // layer. For those a first pass leaves the greatest coverage in the depth
    // buffer, and half a step more then passes at that coverage alone.
    float level = floor(covered * u_steps + 0.5);
    gl_FragDepth = u_depth + (level + 0.5 * (1.0 - u_measure)) * u_depth_step;

    float alpha = min(1.0, v_color.a * u_alpha);
    vec3 color = mix(v_color.rgb, u_tint.rgb, u_tint.a);
    o_color = vec4(color, mix(alpha, 1.0, u_opaque) * covered);
}
