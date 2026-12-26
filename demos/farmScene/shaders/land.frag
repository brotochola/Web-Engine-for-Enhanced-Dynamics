#version 300 es
// The land seen from above. Its shape is in `land`, four bytes a cell (land.js): r height, g wet, b warm, a fertile. What its soil
// is like now is in `soil`, four a plot (groundView.js): r how green, g organic matter, b pH, a nitrogen. Turf grows in
// large pieces where the soil is good, and where it is spent there is earth: red where it is sour, pale where it is limy,
// dark where much rots. What was done to it is in `worked`, four a plot: r tilled, g its water, b trodden. Drawn in squares of a
// few px, as the plants are.
precision highp float;
precision highp int;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D land;
uniform sampler2D soil;
uniform sampler2D worked;
uniform float uSide;
uniform float uShown;
uniform float uWarmer;
uniform float uYear;
uniform vec4 uAim; // the plots that what is in the hand is for: a corner and the farthest one, in plots; x under 0, none

const float CELL = 24.0;
const float PLOT = 48.0;
const float SEA = 96.0 / 255.0;
const float ROCK = 196.0 / 255.0;
const float PIXEL = 1.5;

float hash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

vec4 smoothly(sampler2D map, vec2 at, float side) {
  vec2 g = at - 0.5;
  ivec2 c = ivec2(floor(g));
  vec2 f = fract(g);
  ivec2 most = ivec2(int(side) - 1);
  #define T(x, y) texelFetch(map, clamp(c + ivec2(x, y), ivec2(0), most), 0)
  return mix(mix(T(0, 0), T(1, 0), f.x), mix(T(0, 1), T(1, 1), f.x), f.y);
}

/** Where there is fresh water, 0 to 1 and round at its corners, and in `h` the height of the ground by it: the water's own says nothing. */
float river(vec2 at, inout float h, out float open) {
  vec2 g = at / 2.0;
  ivec2 c = ivec2(floor(g));
  vec2 f = fract(g);
  ivec2 most = ivec2(int(uSide) / 2 - 1);
  // What each of the nine plots round it counts for.
  vec2 before = 0.5 * (1.0 - f) * (1.0 - f);
  vec2 after = 0.5 * f * f;
  vec2 here = 1.0 - before - after;
  float wet = 0.0;
  float ground = 0.0;
  open = 0.0;
  for (int k = 0; k < 9; k++) {
    ivec2 d = ivec2(k % 3, k / 3);
    vec4 t = texelFetch(land, clamp(c + d - 1, ivec2(0), most) * 2, 0);
    float part = (d.x == 0 ? before.x : d.x == 1 ? here.x : after.x) * (d.y == 0 ? before.y : d.y == 1 ? here.y : after.y);
    if (t.g > 0.998) {
      wet += part;
      if (t.r < SEA) open += part;
    } else ground += part * t.r;
  }
  if (wet > 0.0) h = wet < 0.98 ? max(h, ground / (1.0 - wet)) : SEA + 0.12;
  return wet;
}

/** What was done to the plot that is `d` plots from `c`. */
vec4 done(ivec2 c, ivec2 d) {
  return texelFetch(worked, clamp(c + d, ivec2(0), ivec2(int(uSide) / 2 - 1)), 0);
}

/** How far inside the plots marked in `channel` a place is, px: under 0, outside. Their corners are round, and those side by side are one. */
float inside(vec2 w, int channel, float round, float wave) {
  vec2 p = w / PLOT;
  ivec2 c = ivec2(floor(p));
  vec2 f = fract(p) * PLOT;
  bool here = done(c, ivec2(0))[channel] > 0.5;
  vec2 to = vec2(f.x < PLOT * 0.5 ? -1.0 : 1.0, f.y < PLOT * 0.5 ? -1.0 : 1.0);
  vec2 off = vec2(min(f.x, PLOT - f.x), min(f.y, PLOT - f.y));
  bool side = done(c, ivec2(int(to.x), 0))[channel] > 0.5;
  bool over = done(c, ivec2(0, int(to.y)))[channel] > 0.5;
  if (!here) return -1.0;
  float edge = 99.0;
  if (!side) edge = min(edge, off.x);
  if (!over) edge = min(edge, off.y);
  if (!side && !over && off.x < round && off.y < round) edge = round - length(vec2(round) - off);
  return edge - 2.0 - wave;
}

void main() {
  float plots = uSide * CELL / PLOT;
  if (uShown > 0.5) {
    vec4 cell = smoothly(land, vWorld / CELL, uSide);
    vec3 shown = texelFetch(soil, clamp(ivec2(vWorld / PLOT), ivec2(0), ivec2(int(plots) - 1)), 0).rgb;
    bool dry = cell.r >= SEA && cell.r < ROCK && cell.a > 0.05;
    finalColor = vec4(dry ? shown : vec3(0.10, 0.12, 0.15) + 0.05 * step(ROCK, cell.r) + vec3(0.02, 0.10, 0.16) * step(0.998, texelFetch(land, clamp(ivec2(vWorld / CELL), ivec2(0), ivec2(int(uSide) - 1)), 0).g), 1.0);
    return;
  }
  // Far off, the squares are smaller than the screen's: no need of them, and they would shimmer.
  float px = max(fwidth(vWorld.x), 0.0001);
  float near = 1.0 - smoothstep(1.2, 3.0, px);
  vec2 w = mix(vWorld, (floor(vWorld / PIXEL) + 0.5) * PIXEL, step(px, PIXEL));
  vec4 t = smoothly(land, w / CELL, uSide);
  vec4 s = smoothly(soil, w / PLOT, plots);
  float h = t.r;
  float wide = noise(w / 210.0);
  float middle = noise(w / 74.0 + 7.0);
  float small = noise(w / 21.0 + 3.0);
  // Its banks wind about.
  float open;
  float fresh = river(w / CELL + (vec2(noise(w / 58.0 + 31.0), noise(w / 58.0 + 67.0)) - 0.5) * 1.5, h, open);
  float grain = hash(floor(w / PIXEL));
  float ragged = (wide - 0.5) * 0.55 + (middle - 0.5) * 0.4 + (small - 0.5) * 0.2 * near;
  vec3 col;
  float shore = h + (small - 0.5) * 0.012;
  if (shore < SEA) {
    float deep = clamp((SEA - shore) / SEA * 2.2, 0.0, 1.0);
    // In steps, as the rest.
    deep = mix(deep, floor(deep * 9.0 + (small - 0.5) * 0.8) / 9.0, near);
    col = mix(vec3(0.24, 0.53, 0.58), vec3(0.07, 0.19, 0.33), sqrt(clamp(deep, 0.0, 1.0)));
    if (shore > SEA - 0.008) col = vec3(0.62, 0.78, 0.76);
  } else {
    float warmth = t.b + uWarmer;
    // The earth, by what is in it.
    float ph = s.b;
    vec3 earth = mix(vec3(0.56, 0.31, 0.21), vec3(0.49, 0.35, 0.24), smoothstep(0.18, 0.42, ph + (middle - 0.5) * 0.1));
    earth = mix(earth, vec3(0.74, 0.66, 0.50), smoothstep(0.55, 0.88, ph + (middle - 0.5) * 0.12));
    earth = mix(earth, vec3(0.27, 0.20, 0.17), smoothstep(0.1, 0.8, s.g) * 0.75);
    earth *= mix(1.06, 0.88, t.g);
    earth *= 1.0 + (step(0.62, small) - step(small, 0.3)) * 0.06 * near;
    earth *= 1.0 + (step(0.985, grain) * 0.28 - step(grain, 0.02) * 0.22) * near;

    // The turf: green in spring, yellow in a dry summer and in autumn, grey in the cold.
    float dryness = 1.0 - smoothstep(0.32, 0.6, t.g);
    vec3 turf = mix(vec3(0.36, 0.55, 0.25), vec3(0.42, 0.56, 0.24), t.b);
    turf = mix(turf, vec3(0.27, 0.46, 0.22), smoothstep(0.35, 0.85, s.a) * 0.8);
    turf = mix(turf, vec3(0.66, 0.60, 0.31), dryness * (0.35 + 0.5 * smoothstep(0.02, 0.3, uWarmer)));
    float autumn = smoothstep(0.42, 0.55, uYear) * (1.0 - smoothstep(0.95, 1.0, uYear));
    turf = mix(turf, vec3(0.63, 0.53, 0.28), autumn * (1.0 - smoothstep(0.3, 0.52, warmth)) * 0.75);
    turf = mix(turf, vec3(0.50, 0.50, 0.38), 1.0 - smoothstep(0.1, 0.24, warmth));
    turf *= 1.0 + (step(0.6, middle) - step(middle, 0.36)) * 0.055;
    // Blades, here and there.
    vec2 blade = floor(w / PIXEL / vec2(1.0, 2.0));
    float b = hash(blade + 11.0);
    turf *= 1.0 + (step(0.955, b) * 0.14 - step(b, 0.05) * 0.16) * near;

    // Where feet go, it is bare and beaten.
    float path = inside(w, 2, 16.0, (small - 0.5) * 9.0 + (grain - 0.5) * 3.0);
    if (path > 0.0) earth = mix(vec3(0.68, 0.55, 0.38), vec3(0.62, 0.49, 0.33), step(0.55, small)) * (1.0 + (step(0.94, grain) * 0.16 - step(grain, 0.05) * 0.15) * near);
    float green = path > 0.0 ? 0.0 : s.r + ragged;
    float edge = 0.5;
    col = green > edge ? turf : earth;
    // Its edge stands a little over the earth: dark round it, light on it.
    if (green <= edge && green > edge - 0.035) col = mix(earth, vec3(0.20, 0.26, 0.15), 0.62 * near + 0.15);
    else if (green > edge && green < edge + 0.03) col *= 1.07;

    // The plough's furrows, dark when they are wet.
    ivec2 plot = ivec2(floor(w / PLOT));
    vec4 deed = done(plot, ivec2(0));
    if (deed.r > 0.5) {
      float bed = inside(w, 0, 11.0, (hash(floor(w / PIXEL / 3.0)) - 0.5) * 2.0);
      if (bed > 0.0) {
        vec3 clod = mix(vec3(0.47, 0.29, 0.20), vec3(0.45, 0.32, 0.22), smoothstep(0.18, 0.42, ph));
        clod = mix(clod, vec3(0.64, 0.55, 0.42), smoothstep(0.55, 0.88, ph) * 0.8);
        clod = mix(clod, vec3(0.25, 0.18, 0.15), smoothstep(0.08, 0.7, s.g) * 0.75);
        // Four ridges a plot, lit from above, with a clod here and there.
        float row = fract((w.y + (noise(vec2(w.x / 14.0, floor(w.y / 12.0) * 3.0)) - 0.5) * 2.4) / 12.0);
        clod *= row < 0.16 ? 0.66 : row < 0.32 ? 0.84 : row > 0.86 ? 0.88 : row > 0.52 && row < 0.72 ? 1.16 : 1.03;
        float lump = hash(floor(w / vec2(4.5, 3.0)));
        clod *= 1.0 + (step(0.93, lump) * 0.13 - step(lump, 0.07) * 0.13) * near;
        float wetness = smoothstep(0.30, 0.72, deed.g + (small - 0.5) * 0.1);
        clod = mix(clod, clod * vec3(0.56, 0.54, 0.60), floor(wetness * 4.0 + 0.5) / 4.0);
        col = bed < 1.8 ? clod * 0.62 : clod;
      }
    }
    float sand = 1.0 - smoothstep(SEA + 0.012, SEA + 0.034, h + (middle - 0.5) * 0.02);
    col = mix(col, vec3(0.83, 0.75, 0.55) * (1.0 + (step(0.96, grain) - step(grain, 0.04)) * 0.07 * near), step(0.5, sand + (small - 0.5) * 0.3));
    float stone = smoothstep(ROCK - 0.09, ROCK, h + (middle - 0.5) * 0.05);
    vec3 rock = mix(vec3(0.47, 0.45, 0.44), vec3(0.37, 0.35, 0.36), step(0.5, small));
    col = mix(col, rock, step(0.5, stone + (small - 0.5) * 0.5));
    // Snow: always on the tops, and lower down in the cold.
    float cold = 1.0 - smoothstep(0.18, 0.28, warmth + (middle - 0.5) * 0.07 + (small - 0.5) * 0.05);
    float top = smoothstep(ROCK + 0.06, ROCK + 0.12, h + (small - 0.5) * 0.04);
    col = mix(col, vec3(0.90, 0.93, 0.97), max(step(0.5, cold) * 0.92, top));
    // The rivers and the lakes: mud at their edge, and ice in the cold.
    if (fresh > 0.0) {
      float bank = fresh + (small - 0.5) * 0.12 * near;
      if (bank > 0.34) {
        float deep = clamp(open * 0.85 + (bank - 0.34) * 0.35, 0.0, 1.0);
        deep = mix(deep, floor(deep * 6.0 + 0.25 + (small - 0.5) * 0.4) / 6.0, near);
        vec3 water = mix(vec3(0.40, 0.66, 0.68), vec3(0.16, 0.40, 0.55), deep);
        water *= 1.0 + (step(0.985, grain) * 0.18) * near;
        vec3 ice = mix(vec3(0.80, 0.90, 0.95), vec3(0.70, 0.83, 0.91), step(0.55, small));
        col = mix(water, ice, step(0.5, cold));
      } else if (bank > 0.25) col = mix(col, vec3(0.42, 0.34, 0.24), 0.55);
    }
  }
  // What one is about to work on: the corners of a square.
  if (uAim.x >= 0.0) {
    vec2 a = vWorld - uAim.xy * PLOT;
    vec2 most = (uAim.zw - uAim.xy + 1.0) * PLOT;
    vec2 from = min(a, most - a);
    float line = min(from.x, from.y);
    if (line > 0.0 && line < 2.4 && max(from.x, from.y) < 14.0) col = mix(col, vec3(1.0, 0.97, 0.82), 0.92);
    else if (line > 0.0 && line < 4.0 && max(from.x, from.y) < 15.6) col *= 0.7;
  }
  finalColor = vec4(col, 1.0);
}
