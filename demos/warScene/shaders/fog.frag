#version 300 es
// fog.frag: the fog of war (fog.js) over the world: a picture of a pixel a cell, smoothed so no cell shows, its edge drawn out
// by drifting smoke. fog.wgsl is the same for WebGPU: a change to one is a change to both.
precision highp float;
precision highp int;

in vec2 vWorld;
out vec4 finalColor;

uniform sampler2D shade;
uniform float uCell;
uniform float uTime;

float hash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

/** A quadratic spline through the nine cells round it. */
float darkness(vec2 world) {
  vec2 p = world / uCell;
  vec2 i = floor(p);
  vec2 f = p - i;
  vec3 wx = vec3(0.5 * (1.0 - f.x) * (1.0 - f.x), 0.5 + f.x * (1.0 - f.x), 0.5 * f.x * f.x);
  vec3 wy = vec3(0.5 * (1.0 - f.y) * (1.0 - f.y), 0.5 + f.y * (1.0 - f.y), 0.5 * f.y * f.y);
  ivec2 most = textureSize(shade, 0) - 1;
  float sum = 0.0;
  for (int r = 0; r < 3; r++) {
    for (int c = 0; c < 3; c++) sum += texelFetch(shade, clamp(ivec2(i) + ivec2(c - 1, r - 1), ivec2(0), most), 0).r * wx[c] * wy[r];
  }
  return sum;
}

void main() {
  vec2 drift = vec2(uTime * 0.045, uTime * -0.03);
  vec2 puff = vec2(noise(vWorld * 0.011 + drift), noise(vWorld * 0.011 - drift + 41.0)) - 0.5;
  float a = darkness(vWorld + puff * 70.0);
  if (a < 0.004) discard;
  // Two layers of it, each askew, so the noise's own squares do not show.
  vec2 q = vec2(vWorld.x * 0.8 - vWorld.y * 0.6, vWorld.x * 0.6 + vWorld.y * 0.8);
  vec2 r = vec2(vWorld.x * 0.45 + vWorld.y * 0.9, vWorld.y * 0.45 - vWorld.x * 0.9);
  float thick = noise(q * 0.0031 + drift * 0.6) * 0.65 + noise(r * 0.0074 - drift) * 0.35;
  vec3 smoke = mix(vec3(0.024, 0.032, 0.046), vec3(0.046, 0.058, 0.080), thick);
  finalColor = vec4(smoke * a, a);
}
