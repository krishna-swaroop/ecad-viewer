#version 300 es

precision highp float;

uniform float u_alpha;
// A colour to draw towards, and how far.
uniform vec4 u_tint;

in vec4 v_color;

out vec4 o_color;

void main() {
    vec4 i_color = v_color;
    i_color.rgb = mix(i_color.rgb, u_tint.rgb, u_tint.a);
    i_color.a *= u_alpha;
    o_color = i_color;
}
