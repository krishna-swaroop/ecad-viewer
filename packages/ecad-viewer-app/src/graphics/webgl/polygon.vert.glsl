#version 300 es

uniform mat3 u_matrix;
uniform float u_depth;
in vec2 a_position;
in vec4 a_color;
out vec4 v_color;

void main() {
    v_color = a_color;
    // Clip space z runs from -1 to 1, depth from 0 to 1.
    gl_Position = vec4(
        (u_matrix * vec3(a_position, 1)).xy,
        2.0 * u_depth - 1.0,
        1
    );
}
