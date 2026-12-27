#version 300 es
// river.frag: the river (river.js), per world pixel, in steps of 2 px as the sprites are: wet sand, shallows, deep water that
// flows, light on it, and foam along the banks. river.wgsl is the same for WebGPU: a change to one is a change to both.
precision highp float;
precision highp int;

in vec2 vWorld;
out vec4 finalColor;

uniform sampler2D bed;   // px in from the bank + 127, the flow, the fords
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

vec4 cellAt(vec2 world) {
  vec2 p = world / uCell - 0.5;
  ivec2 i = ivec2(floor(p));
  vec2 f = p - floor(p);
  ivec2 most = textureSize(bed, 0) - 1;
  vec4 a = texelFetch(bed, clamp(i, ivec2(0), most), 0);
  vec4 b = texelFetch(bed, clamp(i + ivec2(1, 0), ivec2(0), most), 0);
  vec4 c = texelFetch(bed, clamp(i + ivec2(0, 1), ivec2(0), most), 0);
  vec4 d = texelFetch(bed, clamp(i + ivec2(1, 1), ivec2(0), most), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

/** Noise carried along by the flow: two of them that take turns, so nothing stretches. */
float carried(vec2 p, vec2 flow, vec2 grain, float pace) {
  float t = uTime * pace;
  float a = fract(t);
  float b = fract(t + 0.5);
  vec2 side = vec2(-flow.y, flow.x);
  vec2 pa = p - flow * a * 90.0;
  vec2 pb = p - flow * b * 90.0 + 57.0;
  float na = noise(vec2(dot(pa, flow), dot(pa, side)) * grain);
  float nb = noise(vec2(dot(pb, flow), dot(pb, side)) * grain);
  return mix(na, nb, abs(a * 2.0 - 1.0));
}

void main() {
  vec4 cell = cellAt(vWorld);
  if (cell.r < 0.36) discard;
  vec2 p = floor(vWorld * 0.5) * 2.0;
  cell = cellAt(p);
  float rough = (noise(p * 0.035) - 0.5) * 16.0 + (noise(p * 0.11) - 0.5) * 7.0;
  float inside = cell.r * 255.0 - 127.0 + rough;
  if (inside < -20.0) discard;
  float ford = cell.a;
  vec2 flow = normalize(cell.gb * 2.0 - 1.0 + 1e-4);
  float waves = carried(p, flow, vec2(0.022, 0.075), 0.34);
  float small = carried(p + 31.0, flow, vec2(0.06, 0.16), 0.5);
  // The bank: damp earth, then wet sand.
  if (inside < 0.0) {
    float wet = smoothstep(-20.0, 0.0, inside);
    vec3 earth = mix(vec3(0.42, 0.35, 0.20), vec3(0.50, 0.41, 0.25), noise(p * 0.2));
    float a = wet * wet * 0.92;
    finalColor = vec4(earth * (1.0 - 0.28 * wet) * a, a);
    return;
  }
  float deep = smoothstep(4.0, 58.0, inside) * (1.0 - 0.74 * ford);
  float step5 = floor((deep + (small - 0.5) * 0.12) * 6.0 + 0.5) / 6.0;
  vec3 shallow = mix(vec3(0.44, 0.52, 0.38), vec3(0.58, 0.55, 0.38), ford);
  vec3 middle = vec3(0.18, 0.42, 0.46);
  vec3 bottom = vec3(0.09, 0.26, 0.36);
  vec3 color = step5 < 0.5 ? mix(shallow, middle, step5 * 2.0) : mix(middle, bottom, step5 * 2.0 - 1.0);
  // Its own darker swells, and the sky on the crests.
  color *= 0.93 + 0.14 * floor(waves * 4.0) / 3.0;
  float crest = step(0.735 - 0.05 * ford, waves * 0.62 + small * 0.38);
  color = mix(color, vec3(0.62, 0.80, 0.82), crest * 0.55);
  float glint = step(0.86, small) * step(0.55, waves);
  color = mix(color, vec3(0.93, 0.98, 0.96), glint * 0.7);
  // Pebbles show through a ford.
  float pebble = step(0.80, noise(floor(p / 4.0) * 1.7)) * ford;
  color = mix(color, vec3(0.42, 0.39, 0.31), pebble * 0.45);
  // Foam comes and goes along the bank.
  float lap = inside + sin(uTime * 1.3 + p.x * 0.02 + p.y * 0.016) * 2.2;
  float foam = (1.0 - smoothstep(2.0, 9.0, lap)) * step(0.36, small + (1.0 - smoothstep(0.0, 4.0, lap)) * 0.3);
  color = mix(color, vec3(0.86, 0.91, 0.86), foam * 0.75);
  float a = mix(0.72, 0.97, smoothstep(0.0, 16.0, inside));
  finalColor = vec4(color * a, a);
}
