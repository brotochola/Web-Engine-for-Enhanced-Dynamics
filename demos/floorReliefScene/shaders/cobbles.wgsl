// The street zone's floor for WebGPU: cobbles.frag line by line (granite cobbles in dark joints, a jittered grid of
// centres, each pixel in its nearest one's cell, speckled and mottled by the layer's picture `grain`).
// cobblesNormal.wgsl finds the same stones for the light: keep the two cobble() functions alike. The engine's prelude
// declares the uniforms (customUniforms), the picture (grain) and VertexOut (vWorld).

const CELL: f32 = 22.0;
const JITTER: f32 = 0.34;
const JOINT: f32 = 1.7;
const GRAIN_CELL: f32 = 5.0;

fn hash1(c: vec2<i32>, seed: u32) -> f32 {
  var h = (u32(c.x + 4096) * 374761393u) ^ (u32(c.y + 4096) * 668265263u) ^ (seed * 2246822519u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  return f32(h ^ (h >> 16u)) / 4294967296.0;
}
fn centreOf(c: vec2<i32>) -> vec2<f32> {
  return (vec2<f32>(c) + 0.5 + (vec2<f32>(hash1(c, 1u), hash1(c, 2u)) - 0.5) * 2.0 * JITTER) * CELL;
}

struct Cobble {
  cell: vec2<i32>,
  centre: vec2<f32>,
  border: f32,
  toBorder: vec2<f32>,
}

fn cobble(p: vec2<f32>) -> Cobble {
  var out: Cobble;
  let base = vec2<i32>(floor(p / CELL));
  var best = 1e9;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let c = base + vec2<i32>(i, j);
      let q = centreOf(c);
      let d = dot(q - p, q - p);
      if (d < best) { best = d; out.cell = c; out.centre = q; }
    }
  }
  out.border = 1e9;
  out.toBorder = vec2<f32>(1.0, 0.0);
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      if (i == 0 && j == 0) { continue; }
      let q = centreOf(out.cell + vec2<i32>(i, j));
      let n = normalize(q - out.centre);
      let d = dot(0.5 * (q + out.centre) - p, n);
      if (d < out.border) { out.border = d; out.toBorder = n; }
    }
  }
  return out;
}

fn grainAt(t: vec2<i32>) -> f32 {
  return textureLoad(grain, t & vec2<i32>(63, 63), 0).r;
}
fn bumps(p: vec2<f32>) -> f32 {
  let g = p / GRAIN_CELL;
  let i = vec2<i32>(floor(g));
  let f = fract(g);
  let u = f * f * (3.0 - 2.0 * f);
  let a = grainAt(i);
  let b = grainAt(i + vec2<i32>(1, 0));
  let c = grainAt(i + vec2<i32>(0, 1));
  let d = grainAt(i + vec2<i32>(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let px = max(fwidth(in.vWorld.x), 1e-3);
  let s = cobble(in.vWorld);
  let stone = smoothstep(JOINT - 0.6 * px, JOINT + 0.6 * px, s.border);

  let pick = hash1(s.cell, 3u);
  var grey = vec3<f32>(146.0, 138.0, 128.0);
  if (pick < 0.15) { grey = vec3<f32>(84.0, 82.0, 84.0); }
  else if (pick < 0.45) { grey = vec3<f32>(122.0, 120.0, 118.0); }
  else if (pick < 0.7) { grey = vec3<f32>(134.0, 126.0, 116.0); }
  else if (pick < 0.9) { grey = vec3<f32>(108.0, 110.0, 116.0); }
  let speckle = grainAt(vec2<i32>(floor(in.vWorld)) + vec2<i32>(17, 31));
  var speck = 1.0;
  if (speckle > 0.93) { speck = 1.18; } else if (speckle < 0.06) { speck = 0.8; }
  let rim = 0.78 + 0.22 * smoothstep(JOINT, JOINT + 6.0, s.border);
  let mottle = 0.9 + 0.2 * bumps(in.vWorld);
  let face = grey * rim * mottle * speck;

  let moss = step(0.72, hash1(s.cell, 6u));
  let joint = mix(vec3<f32>(52.0, 47.0, 42.0), vec3<f32>(50.0, 62.0, 38.0), moss) * (0.85 + 0.3 * speckle);

  return vec4<f32>(mix(joint, face, stone) / 255.0, 1.0);
}
