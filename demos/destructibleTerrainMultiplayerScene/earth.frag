#version 300 es
precision highp float;
in vec2 vWorld;
out vec4 finalColor;
/** What is left of each cell, 0 to 1. */
uniform sampler2D left;
uniform float uCell;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float at(ivec2 p) {
  ivec2 size = textureSize(left, 0);
  if (p.x < 0 || p.y < 0 || p.x >= size.x || p.y >= size.y) return 1.0;
  return texelFetch(left, p, 0).r;
}

void main() {
  // Between the middles of the cells, so a hole has a round edge and not the grid's.
  vec2 q = vWorld / uCell - 0.5;
  ivec2 b = ivec2(floor(q));
  vec2 f = q - vec2(b);
  float e = mix(mix(at(b), at(b + ivec2(1, 0)), f.x), mix(at(b + ivec2(0, 1)), at(b + ivec2(1, 1)), f.x), f.y);
  float grain = noise(vWorld / 13.0) * 0.6 + noise(vWorld / 4.0) * 0.4;
  vec3 floorColor = vec3(0.17, 0.13, 0.11) * (0.85 + 0.3 * grain);
  float stone = smoothstep(0.62, 0.7, noise(vWorld / 60.0));
  vec3 earth = mix(vec3(0.50, 0.35, 0.21), vec3(0.45, 0.45, 0.48), stone) * (0.75 + 0.5 * grain);
  float solid = smoothstep(0.42, 0.5, e);
  // The lit lip of a wall, and the shade it leaves on the floor.
  vec3 color = mix(floorColor * mix(1.0, 0.55, smoothstep(0.1, 0.45, e)), earth, solid);
  color += solid * (1.0 - smoothstep(0.5, 0.75, e)) * 0.22;
  finalColor = vec4(color, 1.0);
}
