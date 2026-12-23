#version 300 es
// The land seen from above, from its four bytes a cell (land.js): r height, g wet, b warm, a fertile.
precision highp float;
precision highp int;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D land;
uniform float uSide;

const float CELL = 16.0;
const float SEA = 96.0 / 255.0;
const float ROCK = 196.0 / 255.0;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

vec4 cellAt(ivec2 p) { return texelFetch(land, clamp(p, ivec2(0), ivec2(int(uSide) - 1)), 0); }

void main() {
  vec2 g = vWorld / CELL - 0.5;
  ivec2 c = ivec2(floor(g));
  vec2 f = fract(g);
  vec4 t = mix(mix(cellAt(c), cellAt(c + ivec2(1, 0)), f.x), mix(cellAt(c + ivec2(0, 1)), cellAt(c + ivec2(1, 1)), f.x), f.y);
  float h = t.r;
  vec3 col;
  if (h < SEA) {
    float deep = clamp((SEA - h) / SEA * 2.2, 0.0, 1.0);
    col = mix(vec3(0.20, 0.46, 0.53), vec3(0.06, 0.17, 0.30), sqrt(deep));
  } else {
    vec3 dry = mix(vec3(0.50, 0.49, 0.44), vec3(0.73, 0.63, 0.43), t.b);
    vec3 green = mix(vec3(0.33, 0.42, 0.33), vec3(0.30, 0.42, 0.20), t.b);
    col = mix(dry, green, smoothstep(0.3, 0.72, t.g) * smoothstep(0.1, 0.45, t.a));
    col = mix(vec3(0.80, 0.73, 0.55), col, smoothstep(SEA, SEA + 0.02, h));
    col = mix(col, vec3(0.40, 0.38, 0.37), smoothstep(ROCK - 0.05, ROCK, h));
    col = mix(col, vec3(0.90, 0.92, 0.95), smoothstep(ROCK + 0.07, ROCK + 0.13, h));
  }
  col *= 0.97 + 0.06 * hash(floor(vWorld / 4.0));
  finalColor = vec4(col, 1.0);
}
