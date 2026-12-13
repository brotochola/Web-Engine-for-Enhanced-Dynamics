#version 300 es
// The barrio's floor relief for the light (DX-CURBS): the floor layer's shader.normalFragment (DX-FLOORNORMALS). It runs
// over the same rectangle as floor.frag at the light's resolution, with the same uniforms and pictures, finds the street
// under each pixel as floor.frag does (the same three candidates, the same choice) and writes a normal in three places only:
//
//   the kerb's shadow   the street beside a 15 cm kerb whose sidewalk faces the sun, as far as the kerb's shadow reaches
//                       (0.15 m / tan(elevation), times the sun's share across the kerb): a normal leaning away from the
//                       sun, so the light pass takes the sun's direct share off there and leaves its sky (inside a
//                       house's shadow it takes nothing more off). Its strength follows the sun (uKerbSun: none at night).
//   the kerb's face     the kerb's 7 cm line on the street side leans toward the street: a lamp or a sun on the street's
//                       side lights it.
//   the cobbles         each stone of floor.frag's adoquin() a low cushion (1.2 cm, rounded over 5 cm from its joints),
//                       leaning a little its own way; the joints flat. Faded out when a light texel covers more than about
//                       a third of a stone, where it would only shimmer.
//
// Everywhere else it writes alpha 0: the floor is lit flat there, as without a normalFragment. uRelief 0 (the panel's R)
// writes none at all. The normal goes out in the picture's space (x right, y up the screen, z out of the floor) as
// n * 0.5 + 0.5; the floor's metres are uSYN as tall on the screen, so a slope across y is 1 / uSYN as steep there.
// Like floor.frag it decides first and writes once (D3D inlines every call).
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D cellA;     // rg: street 1 (+1), ba: street 2 (+1)
uniform sampler2D cellB;     // rg: street 3 (+1)
uniform sampler2D segs;      // 12 RGBA8 texels a street: 24 values of 16 bits (fixed point)
uniform float uMW, uMH, uSF, uSYN, uGC, uCW, uCH;
uniform float uRX, uRY, uRE;   // the roundabout: its centre and its road's radius (no kerb or cobbles inside it)
uniform float uRelief;               // 0: no relief at all
uniform float uSunX, uSunY, uSunZ;   // towards the sun in the floor's metres (x, y up, z): a unit vector
uniform float uKerbSun;              // how much of the kerb's shadow shows (0 at night, 1 in a full sun)

const float KERB = .15, KERB_LINE = .07;
const float STONE_H = .012, STONE_S = .05, LEAN = .03;

int b8(float v) { return int(v * 255.0 + 0.5); }
float hash2(int a, int b) { uint h = uint(a) * 374761393u ^ uint(b) * 668265263u; h = (h ^ (h >> 13u)) * 1274126177u; return float(h ^ (h >> 16u)) / 4294967296.0; }
float fmod_(float a, float m) { return a - m * floor(a / m); }
struct Seg { vec2 a; vec2 dir; vec2 n; float len, hw, sw, med, prio; int type, mat, tips; };
int rankOf(float prio) { return int(prio / 5000.0); }
float u16(int id, int m) { vec4 t = texelFetch(segs, ivec2(m >> 1, id), 0); return (m & 1) == 0 ? float(b8(t.r) + b8(t.g) * 256) : float(b8(t.b) + b8(t.a) * 256); }
float dPos(float q) { return q / 50.0 - 20.0; }
float dUnit(float q) { return q / 32767.5 - 1.0; }
Seg loadSeg(int id) { Seg s;
  s.a = vec2(dPos(u16(id, 0)), dPos(u16(id, 1))); s.dir = vec2(dUnit(u16(id, 2)), dUnit(u16(id, 3))); s.n = vec2(dUnit(u16(id, 4)), dUnit(u16(id, 5)));
  s.len = u16(id, 6) / 50.0; s.hw = u16(id, 7) / 1000.0; s.sw = u16(id, 8) / 1000.0; s.med = u16(id, 9) / 1000.0; s.prio = u16(id, 10);
  s.type = int(u16(id, 12)); s.mat = int(u16(id, 13)); s.tips = int(u16(id, 15)); return s; }

// A cobble's slope (dh/du, dh/dv, in m a m) at (u, v), the street's own metres (along it, across it), as adoquin() lays
// the stones: 0.3 x 0.2 m in rows, every other row half a stone along; the joint is the first 13 % and 17 % of a cell.
vec2 cobbleSlope(float u, float v) {
  float bw = .3, bh = .2, row = floor(v / bh), uu = u + fmod_(row, 2.0) * bw * .5, cu = floor(uu / bw), lu = uu / bw - cu, lv = v / bh - row;
  if (lu < .13 || lv < .17) return vec2(0.0);
  float du0 = (lu - .13) * bw, du1 = (1.0 - lu) * bw, dv0 = (lv - .17) * bh, dv1 = (1.0 - lv) * bh;
  float du = min(du0, du1), dv = min(dv0, dv1), su = du0 < du1 ? 1.0 : -1.0, sv = dv0 < dv1 ? 1.0 : -1.0;
  // A cushion h = H p(du) p(dv), p(x) = 1 - (1 - x / S)^2 up to S, 1 past it.
  float xu = min(du / STONE_S, 1.0), xv = min(dv / STONE_S, 1.0), pu = 1.0 - (1.0 - xu) * (1.0 - xu), pv = 1.0 - (1.0 - xv) * (1.0 - xv);
  vec2 g = STONE_H * vec2(su * 2.0 * (1.0 - xu) / STONE_S * pv, sv * 2.0 * (1.0 - xv) / STONE_S * pu);
  float a = hash2(int(cu) * 13 + 5, int(row) * 7 + 11) * 6.2831853, l = LEAN * hash2(int(cu) * 5 + 3, int(row) * 11 + 1);
  return g + l * vec2(cos(a), sin(a));
}

void main() {
  finalColor = vec4(0.0);
  float wy = uMH - vWorld.y / (uSF * uSYN), wx = vWorld.x / uSF;
  float pxm = max(length(vec2(dFdx(wx), dFdy(wx))), length(vec2(dFdx(wy), dFdy(wy))));
  if (uRelief < 0.5 || wx < 0.0 || wy < 0.0 || wx > uMW || wy > uMH) return;
  float dr = uRE > 0.0 ? length(vec2(wx - uRX, wy - uRY)) : 1e9;
  if (dr < uRE) return;
  // floor.frag's choice of the street under the point (pixelMat), the sidewalks left out.
  ivec2 cc = ivec2(clamp(int(wx / uGC), 0, int(uCW) - 1), clamp(int(wy / uGC), 0, int(uCH) - 1));
  vec4 A = texelFetch(cellA, cc, 0), B = texelFetch(cellB, cc, 0);
  int ids[3]; ids[0] = b8(A.r) + b8(A.g) * 256 - 1; ids[1] = b8(A.b) + b8(A.a) * 256 - 1; ids[2] = b8(B.r) + b8(B.g) * 256 - 1;
  int rid = -1; float rk = 0.0, rd = 0.0, rt = 0.0, rds = 0.0;
  int worst = 9, rrank = 0, tid = -1, trank = 0; float tt = 0.0, tds = 0.0;
  for (int k = 0; k < 3; k++) { int id = ids[k]; if (id < 0) continue; Seg s = loadSeg(id); int rank = rankOf(s.prio);
    vec2 p = vec2(wx, wy) - s.a; float t = dot(p, s.dir), tc = clamp(t, 0.0, s.len), d = length(vec2(wx, wy) - (s.a + s.dir * tc)), ds = dot(p, s.n);
    int tip = t < 0.0 ? s.tips & 255 : t > s.len ? s.tips >> 8 : 0;
    if (tip > 0 && abs(ds) < s.hw) { if (max(-t, t - s.len) < float(tip - 1) * .1 && (tid < 0 || rank > trank)) { tid = id; trank = rank; tt = t; tds = ds; } }
    else if (d < s.hw) { float kk = (d - s.hw) - s.prio * .01; if (rank > 0) worst = min(worst, rank); if (rid < 0 || kk < rk) { rid = id; rk = kk; rd = d; rt = t; rds = ds; rrank = rank; } } }
  bool tip = rid >= 0 && tid >= 0 && trank > rrank;
  if (tip) { rid = tid; rrank = trank; rt = tt; rds = tds; rd = abs(tds); }
  if (rid < 0) return;
  Seg s = loadSeg(rid); float ad = abs(rds), edge = s.hw - rd;
  bool kerb = s.sw > 0.0 && s.mat != 2 && s.mat != 3 && worst >= rrank;
  // The kerb's outward normal here (from the street to its sidewalk): the side's, or round a street's rounded end.
  vec2 nk = tip ? sign(rds) * s.n : (vec2(wx, wy) - s.a - s.dir * clamp(rt, 0.0, s.len)) / max(rd, 1e-4);
  vec3 n = vec3(0.0, 0.0, 1.0);
  bool some = false;
  float across = dot(nk, vec2(uSunX, uSunY));
  if (kerb && uKerbSun > 0.0 && across > 0.0 && edge < KERB_LINE + KERB * across / max(uSunZ, .1)) {
    // A normal leaning away from the sun by A, so that n . sun = sin(E - A) takes the direct share off whole: the light
    // pass divides by the flat floor's sin(E) taken from 0.25 up (floorReliefSun), so under 14.5° it leans past grazing.
    vec2 h = vec2(uSunX, uSunY) * inversesqrt(max(dot(vec2(uSunX, uSunY), vec2(uSunX, uSunY)), 1e-6));
    float lean = (asin(uSunZ) - asin(uSunZ - max(uSunZ, .25))) * uKerbSun;
    n = vec3(-h * sin(lean), cos(lean)); some = true;
  } else if (kerb && edge < KERB_LINE) {
    n = normalize(vec3(-nk, 1.0)); some = true;
  } else if (s.mat == 4 && !(s.type == 0 && ad < s.med + .12 && !tip) && !(kerb && edge < .4)) {
    float fade = 1.0 - smoothstep(.06, .12, pxm);
    if (fade > 0.0) {
      vec2 g = cobbleSlope(rt, ad) * fade;
      vec2 gf = g.x * s.dir + g.y * sign(rds) * s.n;   // dh/dwx, dh/dwy
      n = normalize(vec3(-gf, 1.0)); some = true;
    }
  }
  if (some) finalColor = vec4(normalize(vec3(n.x, n.y / uSYN, n.z)) * .5 + .5, 1.0);
}
