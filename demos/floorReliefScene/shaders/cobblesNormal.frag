#version 300 es
// The street zone's relief for the light: its worldRect layer's shader.normalFragment (DX-FLOORNORMALS). It runs over the
// same rectangle as cobbles.frag, with the same uniforms and pictures, finds the same stones (cobble() is cobbles.frag's),
// and writes each pixel's normal in the picture's space (x right, y up the screen, z out of the floor) as
// n * 0.5 + 0.5, the way the engine reads it. The engine draws it at the light's resolution, only when the view changes.
//
// Each stone is a worn dome 2.4 px high whose shoulder spans 7 px in from its joint, round over its corners and top,
// leaning a little its own way, its face
// bumped by the smoothed grain cobbles.frag mottles it with (smooth, so it does not shimmer as the camera moves); the
// joints are flat. uRelief 0 writes no normal (alpha 0): the floor is lit flat, as without a normalFragment (the scene's
// R key).
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D grain;
uniform float uRelief;

const float CELL = 22.0;
const float JITTER = 0.34;
const float JOINT = 1.7;
const float GRAIN_CELL = 5.0;
const float HEIGHT = 2.4;   // px a stone's top stands above its joint
const float SHOULDER = 7.0; // px in from the joint over which it rounds up
const float LEAN = 0.05;    // px a px, at most: how far a stone leans
const float BUMPS = 0.5;    // px between the grain's lowest and highest bump
const float ROUND = 2.5;    // px over which the sides' distances blend: how round a stone's corners and top are

float hash1(ivec2 c, uint seed) {
  uint h = uint(c.x + 4096) * 374761393u ^ uint(c.y + 4096) * 668265263u ^ seed * 2246822519u; // +4096: no negative cell
  h = (h ^ (h >> 13u)) * 1274126177u;
  return float(h ^ (h >> 16u)) / 4294967296.0;
}
vec2 centreOf(ivec2 c) {
  return (vec2(c) + 0.5 + (vec2(hash1(c, 1u), hash1(c, 2u)) - 0.5) * 2.0 * JITTER) * CELL;
}

void cobble(vec2 p, out ivec2 cell, out vec2 centre, out float border, out vec2 toBorder) {
  ivec2 base = ivec2(floor(p / CELL));
  float best = 1e9;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      ivec2 c = base + ivec2(i, j);
      vec2 q = centreOf(c);
      float d = dot(q - p, q - p);
      if (d < best) { best = d; cell = c; centre = q; }
    }
  }
  border = 1e9;
  toBorder = vec2(1.0, 0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      if (i == 0 && j == 0) continue;
      vec2 q = centreOf(cell + ivec2(i, j));
      vec2 n = normalize(q - centre);
      float d = dot(0.5 * (q + centre) - p, n);
      if (d < border) { border = d; toBorder = n; }
    }
  }
}

// The dome's shape: a soft minimum of the distances to the stone's sides (instead of the nearest side alone), so the
// dome rounds over its corners and its top instead of rising in facets to a ridge, as a worn cobble does. Writes the
// soft distance and its gradient (the sides' inward directions weighed by how near each one is, negated).
void roundedBorder(vec2 p, ivec2 cell, vec2 centre, out float soft, out vec2 gradient) {
  float sum = 0.0;
  vec2 weighed = vec2(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      if (i == 0 && j == 0) continue;
      vec2 q = centreOf(cell + ivec2(i, j));
      vec2 n = normalize(q - centre);
      float w = exp(-dot(0.5 * (q + centre) - p, n) / ROUND);
      sum += w;
      weighed += w * n;
    }
  }
  soft = -ROUND * log(sum);
  gradient = -weighed / sum;
}

float grainAt(ivec2 t) {
  return texelFetch(grain, t & 63, 0).r;
}
// The slope (per px) of cobbles.frag's bumps(): the grain smoothed over GRAIN_CELL px, eased between texels.
vec2 bumpsSlope(vec2 p) {
  vec2 g = p / GRAIN_CELL;
  ivec2 i = ivec2(floor(g));
  vec2 f = fract(g);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float a = grainAt(i);
  float b = grainAt(i + ivec2(1, 0));
  float c = grainAt(i + ivec2(0, 1));
  float d = grainAt(i + ivec2(1, 1));
  return du * vec2(b - a + (a - b - c + d) * u.y, c - a + (a - b - c + d) * u.x) / GRAIN_CELL;
}

void main() {
  if (uRelief < 0.5) {
    finalColor = vec4(0.0);
    return;
  }
  ivec2 cell;
  vec2 centre;
  float border;
  vec2 toBorder;
  cobble(vWorld, cell, centre, border, toBorder);
  float soft;
  vec2 gradient;
  roundedBorder(vWorld, cell, centre, soft, gradient);
  vec2 slope = vec2(0.0); // dh/dx, dh/dy in the world (y down)
  float r = (soft - JOINT) / SHOULDER;
  if (r > 0.0) {
    float rc = min(r, 1.0);
    // The dome: h = HEIGHT (1 - (1 - r)^2), rising with the soft distance to the sides.
    if (r < 1.0) slope += HEIGHT * 2.0 * (1.0 - r) / SHOULDER * gradient;
    float a = hash1(cell, 8u) * 6.2831853;
    slope += LEAN * hash1(cell, 9u) * vec2(cos(a), sin(a)) * rc;
    slope += BUMPS * bumpsSlope(vWorld) * rc;
  }
  // A surface z = h(x, y) with y down: (-dh/dx, +dh/dy, 1) in the picture's space (y up).
  vec3 n = normalize(vec3(-slope.x, slope.y, 1.0));
  finalColor = vec4(n * 0.5 + 0.5, 1.0);
}
