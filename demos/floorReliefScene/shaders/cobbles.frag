#version 300 es
// The street zone's floor (its worldRect layer's fragment): granite cobbles set in dark joints, each stone a grey of its
// own. The stones are a jittered grid of centres, each pixel taking the nearest one (a Voronoi cell), and its distance in
// from the cell's border says joint or stone. cobblesNormal.frag computes the very same stones for the light (the
// layer's shader.normalFragment): keep the two cobble() functions alike. Both read the layer's picture `grain` (64 x 64
// bytes of noise the scene writes once): here its texels speckle the granite and its smoothed values mottle it, there
// the same smoothed values are the bumps of the stones' faces, so a stone's light and dark patches are its relief's.
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D grain;

const float CELL = 22.0;   // px between stone centres
const float JITTER = 0.34; // how far a centre strays from its cell's middle, in cells (3 x 3 cells always hold the nearest)
const float JOINT = 1.7;   // px of joint each side of a border
const float GRAIN_CELL = 5.0; // world px a grain texel spans when smoothed (the bumps' size)

float hash1(ivec2 c, uint seed) {
  uint h = uint(c.x + 4096) * 374761393u ^ uint(c.y + 4096) * 668265263u ^ seed * 2246822519u; // +4096: no negative cell
  h = (h ^ (h >> 13u)) * 1274126177u;
  return float(h ^ (h >> 16u)) / 4294967296.0;
}
vec2 centreOf(ivec2 c) {
  return (vec2(c) + 0.5 + (vec2(hash1(c, 1u), hash1(c, 2u)) - 0.5) * 2.0 * JITTER) * CELL;
}

// The stone a point lies in: its cell, and the distance in from its border (px) with the way to that border.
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
  // The nearest border: the bisector between this centre and each neighbour's.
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

float grainAt(ivec2 t) {
  return texelFetch(grain, t & 63, 0).r;
}
// The grain smoothed over GRAIN_CELL px (eased between texels): 0..1.
float bumps(vec2 p) {
  vec2 g = p / GRAIN_CELL;
  ivec2 i = ivec2(floor(g));
  vec2 f = fract(g);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = grainAt(i);
  float b = grainAt(i + ivec2(1, 0));
  float c = grainAt(i + ivec2(0, 1));
  float d = grainAt(i + ivec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

void main() {
  ivec2 cell;
  vec2 centre;
  float border;
  vec2 toBorder;
  cobble(vWorld, cell, centre, border, toBorder);
  // A world px's share of a screen px, for a soft edge one screen px wide whatever the zoom.
  float px = max(fwidth(vWorld.x), 1e-3);
  float stone = smoothstep(JOINT - 0.6 * px, JOINT + 0.6 * px, border);

  // Each stone its grey: cool and warm granites, a few dark ones; darker toward its edge, where the dirt is.
  float pick = hash1(cell, 3u);
  vec3 grey = pick < 0.15 ? vec3(84.0, 82.0, 84.0)
    : pick < 0.45 ? vec3(122.0, 120.0, 118.0)
    : pick < 0.7 ? vec3(134.0, 126.0, 116.0)
    : pick < 0.9 ? vec3(108.0, 110.0, 116.0)
    : vec3(146.0, 138.0, 128.0);
  float speckle = grainAt(ivec2(floor(vWorld)) + ivec2(17, 31));
  float speck = speckle > 0.93 ? 1.18 : speckle < 0.06 ? 0.8 : 1.0;
  float rim = 0.78 + 0.22 * smoothstep(JOINT, JOINT + 6.0, border);
  float mottle = 0.9 + 0.2 * bumps(vWorld);
  vec3 face = grey * rim * mottle * speck;

  // The joints: dark earth, mossy here and there.
  float moss = step(0.72, hash1(cell, 6u));
  vec3 joint = mix(vec3(52.0, 47.0, 42.0), vec3(50.0, 62.0, 38.0), moss) * (0.85 + 0.3 * speckle);

  finalColor = vec4(mix(joint, face, stone) / 255.0, 1.0);
}
