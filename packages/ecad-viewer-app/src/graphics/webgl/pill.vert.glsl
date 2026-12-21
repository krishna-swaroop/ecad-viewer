#version 300 es

// A pill is a stroked segment with round ends; a circle is a pill of no
// length. One instance per pill, four vertices per instance (a strip).

precision highp float;

// World to clip space.
uniform mat3 u_matrix;
// Half the viewport, in device pixels.
uniform vec2 u_half_viewport;
// Device pixels per CSS pixel.
uniform float u_pixel_ratio;

// Both ends, in world units.
in vec4 a_ends;
// Outer and inner radius in world units. A negative outer radius is in CSS
// pixels instead: a stroke that keeps its width on screen, with square ends.
in vec2 a_radii;
in vec4 a_color;

// Device pixels along and across the pill, from its first end.
out vec2 v_position;
flat out float v_length;
flat out vec2 v_radii;
flat out float v_square;
flat out vec4 v_color;

vec2 to_pixels(vec2 world) {
    return (u_matrix * vec3(world, 1)).xy * u_half_viewport;
}

void main() {
    vec2 start = to_pixels(a_ends.xy);
    vec2 line = to_pixels(a_ends.zw) - start;
    float line_length = length(line);
    vec2 along = line_length > 0.0 ? line / line_length : vec2(1, 0);
    vec2 across = vec2(-along.y, along.x);

    float scale = length(u_matrix[0].xy * u_half_viewport);
    v_radii = vec2(
        a_radii.x < 0.0 ? -a_radii.x * u_pixel_ratio : a_radii.x * scale,
        a_radii.y * scale
    );
    v_square = a_radii.x < 0.0 ? 1.0 : 0.0;
    v_length = line_length;
    v_color = a_color;

    // How far any coverage reaches past the segment; see pill.frag.glsl.
    float reach = max(v_radii.x, 0.5) + 0.5;
    float past_end = v_square > 0.5 ? v_radii.x : reach;
    v_position = vec2(
        (gl_VertexID & 1) == 0 ? -past_end : line_length + past_end,
        (gl_VertexID & 2) == 0 ? -reach : reach
    );
    vec2 pixels = start + along * v_position.x + across * v_position.y;
    gl_Position = vec4(pixels / u_half_viewport, 0, 1);
}
