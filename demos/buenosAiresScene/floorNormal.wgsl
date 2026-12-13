// The barrio's floor relief for the light on WebGPU (DX-CURBS): floorNormal.frag line by line, the floor layer's
// shader.normalFragment (DX-FLOORNORMALS). The kerb's shadow (a normal leaning away from the sun, as far as a 15 cm kerb's shadow
// reaches), the kerb's face leaning toward the street, each cobble a low cushion; alpha 0 everywhere else (lit flat), and
// everywhere with uRelief 0. floorNormal.frag says why each is as it is. The engine's prelude declares the uniforms
// (customUniforms) and the pictures.

const KERB: f32 = 0.15;
const KERB_LINE: f32 = 0.07;
const STONE_H: f32 = 0.012;
const STONE_S: f32 = 0.05;
const LEAN: f32 = 0.03;

fn b8(v: f32) -> i32 { return i32(v * 255.0 + 0.5); }
fn hash2(a: i32, b: i32) -> f32 {
  var h = (u32(a) * 374761393u) ^ (u32(b) * 668265263u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  return f32(h ^ (h >> 16u)) / 4294967296.0;
}
fn fmod_(a: f32, m: f32) -> f32 { return a - m * floor(a / m); }
struct Seg { a: vec2f, dir: vec2f, n: vec2f, len: f32, hw: f32, sw: f32, med: f32, prio: f32, rtype: i32, mat: i32, tips: i32 }
fn rankOf(prio: f32) -> i32 { return i32(prio / 5000.0); }
fn u16(id: i32, m: i32) -> f32 {
  let t = textureLoad(segs, vec2<i32>(m >> 1u, id), 0);
  if ((m & 1) == 0) { return f32(b8(t.r) + b8(t.g) * 256); }
  return f32(b8(t.b) + b8(t.a) * 256);
}
fn dPos(q: f32) -> f32 { return q / 50.0 - 20.0; }
fn dUnit(q: f32) -> f32 { return q / 32767.5 - 1.0; }
fn loadSeg(id: i32) -> Seg {
  var s: Seg;
  s.a = vec2f(dPos(u16(id, 0)), dPos(u16(id, 1)));
  s.dir = vec2f(dUnit(u16(id, 2)), dUnit(u16(id, 3)));
  s.n = vec2f(dUnit(u16(id, 4)), dUnit(u16(id, 5)));
  s.len = u16(id, 6) / 50.0;
  s.hw = u16(id, 7) / 1000.0;
  s.sw = u16(id, 8) / 1000.0;
  s.med = u16(id, 9) / 1000.0;
  s.prio = u16(id, 10);
  s.rtype = i32(u16(id, 12));
  s.mat = i32(u16(id, 13));
  s.tips = i32(u16(id, 15));
  return s;
}

// A cobble's slope (dh/du, dh/dv) in the street's own metres, as adoquin() lays the stones (floorNormal.frag).
fn cobbleSlope(u: f32, v: f32) -> vec2f {
  let bw = 0.3;
  let bh = 0.2;
  let row = floor(v / bh);
  let uu = u + fmod_(row, 2.0) * bw * 0.5;
  let cu = floor(uu / bw);
  let lu = uu / bw - cu;
  let lv = v / bh - row;
  if (lu < 0.13 || lv < 0.17) { return vec2f(0.0); }
  let du0 = (lu - 0.13) * bw;
  let du1 = (1.0 - lu) * bw;
  let dv0 = (lv - 0.17) * bh;
  let dv1 = (1.0 - lv) * bh;
  let du = min(du0, du1);
  let dv = min(dv0, dv1);
  let su = select(-1.0, 1.0, du0 < du1);
  let sv = select(-1.0, 1.0, dv0 < dv1);
  let xu = min(du / STONE_S, 1.0);
  let xv = min(dv / STONE_S, 1.0);
  let pu = 1.0 - (1.0 - xu) * (1.0 - xu);
  let pv = 1.0 - (1.0 - xv) * (1.0 - xv);
  let g = STONE_H * vec2f(su * 2.0 * (1.0 - xu) / STONE_S * pv, sv * 2.0 * (1.0 - xv) / STONE_S * pu);
  let a = hash2(i32(cu) * 13 + 5, i32(row) * 7 + 11) * 6.2831853;
  let l = LEAN * hash2(i32(cu) * 5 + 3, i32(row) * 11 + 1);
  return g + l * vec2f(cos(a), sin(a));
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let U = customUniforms;
  let wy = U.uMH - in.vWorld.y / (U.uSF * U.uSYN);
  let wx = in.vWorld.x / U.uSF;
  let pxm = max(length(vec2f(dpdx(wx), dpdy(wx))), length(vec2f(dpdx(wy), dpdy(wy))));
  if (U.uRelief < 0.5 || wx < 0.0 || wy < 0.0 || wx > U.uMW || wy > U.uMH) { return vec4f(0.0); }
  var dr = 1e9;
  if (U.uRE > 0.0) { dr = length(vec2f(wx - U.uRX, wy - U.uRY)); }
  if (dr < U.uRE) { return vec4f(0.0); }
  // floor.wgsl's choice of the street under the point (pixelMat), the sidewalks left out.
  let cc = vec2<i32>(clamp(i32(wx / U.uGC), 0, i32(U.uCW) - 1), clamp(i32(wy / U.uGC), 0, i32(U.uCH) - 1));
  let A = textureLoad(cellA, cc, 0);
  let B = textureLoad(cellB, cc, 0);
  var ids = array<i32, 3>(b8(A.r) + b8(A.g) * 256 - 1, b8(A.b) + b8(A.a) * 256 - 1, b8(B.r) + b8(B.g) * 256 - 1);
  var rid = -1;
  var rk = 0.0;
  var rd = 0.0;
  var rt = 0.0;
  var rds = 0.0;
  var worst = 9;
  var rrank = 0;
  var tid = -1;
  var trank = 0;
  var tt = 0.0;
  var tds = 0.0;
  for (var k = 0; k < 3; k++) {
    let id = ids[k];
    if (id < 0) { continue; }
    let s = loadSeg(id);
    let rank = rankOf(s.prio);
    let p = vec2f(wx, wy) - s.a;
    let t = dot(p, s.dir);
    let tc = clamp(t, 0.0, s.len);
    let d = length(vec2f(wx, wy) - (s.a + s.dir * tc));
    let ds = dot(p, s.n);
    var tipV = 0;
    if (t < 0.0) { tipV = s.tips & 255; } else if (t > s.len) { tipV = s.tips >> 8u; }
    if (tipV > 0 && abs(ds) < s.hw) {
      if (max(-t, t - s.len) < f32(tipV - 1) * 0.1 && (tid < 0 || rank > trank)) { tid = id; trank = rank; tt = t; tds = ds; }
    } else if (d < s.hw) {
      let kk = (d - s.hw) - s.prio * 0.01;
      if (rank > 0) { worst = min(worst, rank); }
      if (rid < 0 || kk < rk) { rid = id; rk = kk; rd = d; rt = t; rds = ds; rrank = rank; }
    }
  }
  let tip = rid >= 0 && tid >= 0 && trank > rrank;
  if (tip) { rid = tid; rrank = trank; rt = tt; rds = tds; rd = abs(tds); }
  if (rid < 0) { return vec4f(0.0); }
  let s = loadSeg(rid);
  let ad = abs(rds);
  let edge = s.hw - rd;
  let kerb = s.sw > 0.0 && s.mat != 2 && s.mat != 3 && worst >= rrank;
  var nk = (vec2f(wx, wy) - s.a - s.dir * clamp(rt, 0.0, s.len)) / max(rd, 1e-4);
  if (tip) { nk = sign(rds) * s.n; }
  var n = vec3f(0.0, 0.0, 1.0);
  var some = false;
  let sun = vec2f(U.uSunX, U.uSunY);
  let across = dot(nk, sun);
  if (kerb && U.uKerbSun > 0.0 && across > 0.0 && edge < KERB_LINE + KERB * across / max(U.uSunZ, 0.1)) {
    let h = sun * inverseSqrt(max(dot(sun, sun), 1e-6));
    let lean = (asin(U.uSunZ) - asin(U.uSunZ - max(U.uSunZ, 0.25))) * U.uKerbSun;
    n = vec3f(-h * sin(lean), cos(lean));
    some = true;
  } else if (kerb && edge < KERB_LINE) {
    n = normalize(vec3f(-nk, 1.0));
    some = true;
  } else if (s.mat == 4 && !(s.rtype == 0 && ad < s.med + 0.12 && !tip) && !(kerb && edge < 0.4)) {
    let fade = 1.0 - smoothstep(0.06, 0.12, pxm);
    if (fade > 0.0) {
      let g = cobbleSlope(rt, ad) * fade;
      let gf = g.x * s.dir + g.y * sign(rds) * s.n;
      n = normalize(vec3f(-gf, 1.0));
      some = true;
    }
  }
  if (!some) { return vec4f(0.0); }
  return vec4f(normalize(vec3f(n.x, n.y / U.uSYN, n.z)) * 0.5 + 0.5, 1.0);
}
