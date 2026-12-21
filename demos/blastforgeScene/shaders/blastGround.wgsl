// blastGround.wgsl – blastGround.frag for WebGPU, line by line: the ground layer (blastGround.js), per world pixel.
//
// The ground is Blastforge's paintGround with its own hash and noise: grass with dirt patches, dirt, stone tiles or
// a dark void (uGround). Over it, the ground half of Blastforge's composite:
//   - shockwave rings shift whole pixels around them (uWave0-5),
//   - the haze over a hot fireball wobbles rows sideways (uHeat0-3),
//   - the scorch picture darkens the ground in three dithered steps,
//   - blast and fire lights brighten it, posterized in four dithered steps, in the palette's light color
//     (uLight0-7, uLightCol).
// The engine's prelude declares the uniforms (customUniforms), the picture (scorch, one texel per uScorchCell world
// px) and VertexOut (vWorld). Keep the two files alike: a change to one is a change to both.

var<private> BAYER: array<f32, 16> = array<f32, 16>(
  -0.47, 0.03, -0.345, 0.155, 0.28, -0.22, 0.405, -0.095,
  -0.2825, 0.2175, -0.4075, 0.0925, 0.4675, -0.0325, 0.3425, -0.1575
);
var<private> GRASS: array<i32, 5> = array<i32, 5>(0x2f5229, 0x3b6531, 0x47763a, 0x548843, 0x64994d);
var<private> GRASS_DIRT: array<i32, 3> = array<i32, 3>(0x4e3b2b, 0x614a35, 0x755a40);
var<private> DIRT: array<i32, 5> = array<i32, 5>(0x4a3727, 0x5a4330, 0x6b5039, 0x7c5e43, 0x8e6d4e);
var<private> STONE: array<i32, 5> = array<i32, 5>(0x3b3940, 0x4c4a52, 0x5b5962, 0x6a6871, 0x7a7881);

fn rgb(c: i32) -> vec3<f32> {
  return vec3<f32>(f32((c >> 16u) & 255), f32((c >> 8u) & 255), f32(c & 255)) / 255.0;
}

// Blastforge's hash2: the same 32-bit integer mixing (u32 multiplication wraps as Math.imul does).
fn hash2(x: i32, y: i32, s: i32) -> f32 {
  var h = (u32(x) * 374761393u) ^ (u32(y) * 668265263u) ^ (u32(s) * 1442695041u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h) / 4294967296.0;
}

fn vnoise(p: vec2<f32>, s: i32) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let x = i32(i.x);
  let y = i32(i.y);
  let a = hash2(x, y, s);
  let b = hash2(x + 1, y, s);
  let c = hash2(x, y + 1, s);
  let d = hash2(x + 1, y + 1, s);
  return a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y;
}

fn fbm(p: vec2<f32>, s: i32) -> f32 {
  return vnoise(p, s) * 0.55 + vnoise(p * 2.1, s + 7) * 0.3 + vnoise(p * 4.3, s + 13) * 0.15;
}

fn groundAt(p: vec2<i32>) -> vec3<f32> {
  let x = p.x;
  let y = p.y;
  let b = BAYER[(y & 3) * 4 + (x & 3)];
  let w = vec2<f32>(p);
  let kind = i32(customUniforms.uGround + 0.5);
  if (kind == 0) {
    let m = fbm(w * 0.013, 5);
    let n = fbm(w * 0.045, 1);
    if (m + b * 0.06 < 0.34) { return rgb(GRASS_DIRT[clamp(i32(floor((n + b * 0.2) * 3.4 - 0.4)), 0, 2)]); }
    var k = clamp(i32(floor((n - 0.22 + b * 0.16) * 8.5)), 0, 4);
    if (hash2(x, y, 9) > 0.975) { k = min(4, k + 1); }
    return rgb(GRASS[k]);
  }
  if (kind == 1) {
    let n = fbm(w * 0.05, 3);
    var k = clamp(i32(floor((n - 0.2 + b * 0.18) * 8.0)), 0, 4);
    if (hash2(x, y, 4) > 0.993) { k = 4; }
    else if (hash2(x, y - 1, 4) > 0.993) { k = 0; }
    return rgb(DIRT[k]);
  }
  if (kind == 2) {
    let lx = x & 31;
    let ly = y & 31;
    let tone = hash2(x >> 5u, y >> 5u, 2);
    let n = vnoise(w * 0.2, 6);
    var k = 1 + i32(floor(tone * 2.99));
    if (n + b * 0.2 > 0.78) { k = min(4, k + 1); }
    else if (n + b * 0.2 < 0.2) { k = max(0, k - 1); }
    if (lx == 0 || ly == 0) { k = 0; }
    else if (lx == 1 || ly == 1) { k = min(4, k + 1); }
    else if (lx == 31 || ly == 31) { k = max(0, k - 1); }
    return rgb(STONE[k]);
  }
  if ((x & 31) == 0 && (y & 31) == 0) { return rgb(0x34303c); }
  return rgb(select(0x1c1a22, 0x24212b, hash2(x, y, 1) > 0.996));
}

// 4×4 ordered dither for the composite, as the field's look uses.
fn bayer2(a0: vec2<f32>) -> f32 {
  let a = floor(a0);
  return fract(a.x * 0.5 + a.y * a.y * 0.75);
}

fn bayer4(a: vec2<f32>) -> f32 {
  return bayer2(0.5 * a) * 0.25 + bayer2(a);
}

// A shockwave's push at px: along the ring, falling off a few pixels either side.
fn wavePush(w: vec4<f32>, px: vec2<f32>) -> vec2<f32> {
  if (w.w <= 0.0) { return vec2<f32>(0.0); }
  let dv = (px - w.xy) * vec2<f32>(1.0, 1.18);
  let d = length(dv);
  let k = (d - w.z) / 5.0;
  return (dv / max(d, 0.001)) * w.w * exp(-k * k);
}

fn lightAt(l: vec4<f32>, px: vec2<f32>) -> f32 {
  if (l.w <= 0.0 || l.z <= 0.0) { return 0.0; }
  let q = max(0.0, 1.0 - length((px - l.xy) * vec2<f32>(1.0, 1.18)) / l.z);
  return l.w * q * q;
}

// The scorch at world pixel px, bilinear between cells (each holds the scorch at its center): the lab keeps one texel
// per pixel, and its bands follow the soft circles, not the cells.
fn scorchAt(px: vec2<f32>) -> f32 {
  let last = vec2<i32>(textureDimensions(scorch, 0)) - vec2<i32>(1);
  let c = (px + 0.5) / customUniforms.uScorchCell - 0.5;
  let f = fract(c);
  let lo = clamp(vec2<i32>(floor(c)), vec2<i32>(0), last);
  let hi = min(lo + vec2<i32>(1), last);
  let top = mix(textureLoad(scorch, lo, 0).r, textureLoad(scorch, vec2<i32>(hi.x, lo.y), 0).r, f.x);
  let bottom = mix(textureLoad(scorch, vec2<i32>(lo.x, hi.y), 0).r, textureLoad(scorch, hi, 0).r, f.x);
  return mix(top, bottom, f.y);
}

fn heatAt(h: vec4<f32>, px: vec2<f32>) -> f32 {
  if (h.w <= 0.0 || h.z <= 0.0) { return 0.0; }
  return h.w * max(0.0, 1.0 - length((px - h.xy) * vec2<f32>(1.0, 1.18)) / h.z);
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let u = customUniforms;
  let px = floor(in.vWorld);
  let dth = bayer4(px) - 0.46875;

  let push = wavePush(u.uWave0, px) + wavePush(u.uWave1, px) + wavePush(u.uWave2, px) + wavePush(u.uWave3, px)
           + wavePush(u.uWave4, px) + wavePush(u.uWave5, px);
  let cpx = px - floor(push + 0.5);

  let heat = heatAt(u.uHeat0, cpx) + heatAt(u.uHeat1, cpx) + heatAt(u.uHeat2, cpx) + heatAt(u.uHeat3, cpx);
  let haze = smoothstep(0.015, 0.09, heat);
  let gpx = cpx + vec2<f32>(floor(sin(px.y * 0.9 + u.uBlastTime * 15.0) * haze * 1.6 + 0.5), 0.0);
  var g = groundAt(vec2<i32>(gpx));

  let sc = scorchAt(gpx) + dth * 0.22;
  if (sc > 0.78) { g *= vec3<f32>(0.22, 0.2, 0.2); }
  else if (sc > 0.5) { g *= vec3<f32>(0.42, 0.38, 0.36); }
  else if (sc > 0.24) { g *= vec3<f32>(0.68, 0.64, 0.6); }

  let lt = lightAt(u.uLight0, px) + lightAt(u.uLight1, px) + lightAt(u.uLight2, px) + lightAt(u.uLight3, px)
         + lightAt(u.uLight4, px) + lightAt(u.uLight5, px) + lightAt(u.uLight6, px) + lightAt(u.uLight7, px);
  let lq = floor(clamp(lt + dth * 0.3, 0.0, 1.25) * 4.0) / 4.0;
  g += g * u.uLightCol * lq * 1.7 + u.uLightCol * lq * 0.05;

  return vec4<f32>(g, 1.0);
}
