// The street zone's relief for the light on WebGPU: cobblesNormal.frag line by line (the layer's shader.normalFragment,
// DX-FLOORNORMALS). The same stones as cobbles.wgsl; each a dome leaning its own way, its face bumped by the smoothed
// grain cobbles.wgsl mottles it with, the joints flat; the normal in the picture's space as n * 0.5 + 0.5. uRelief 0
// writes no normal (alpha 0): lit flat.

const CELL: f32 = 22.0;
const JITTER: f32 = 0.34;
const JOINT: f32 = 1.7;
const GRAIN_CELL: f32 = 5.0;
const HEIGHT: f32 = 2.4;
const SHOULDER: f32 = 7.0;
const LEAN: f32 = 0.05;
const BUMPS: f32 = 0.5;
const ROUND: f32 = 2.5;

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

// The soft minimum of the distances to the stone's sides (x) and its gradient (yz): the dome rounds over its corners
// and its top instead of rising in facets to a ridge.
fn roundedBorder(p: vec2<f32>, cell: vec2<i32>, centre: vec2<f32>) -> vec3<f32> {
  var sum = 0.0;
  var weighed = vec2<f32>(0.0);
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      if (i == 0 && j == 0) { continue; }
      let q = centreOf(cell + vec2<i32>(i, j));
      let n = normalize(q - centre);
      let w = exp(-dot(0.5 * (q + centre) - p, n) / ROUND);
      sum += w;
      weighed += w * n;
    }
  }
  return vec3<f32>(-ROUND * log(sum), -weighed / sum);
}

fn grainAt(t: vec2<i32>) -> f32 {
  return textureLoad(grain, t & vec2<i32>(63, 63), 0).r;
}
fn bumpsSlope(p: vec2<f32>) -> vec2<f32> {
  let g = p / GRAIN_CELL;
  let i = vec2<i32>(floor(g));
  let f = fract(g);
  let u = f * f * (3.0 - 2.0 * f);
  let du = 6.0 * f * (1.0 - f);
  let a = grainAt(i);
  let b = grainAt(i + vec2<i32>(1, 0));
  let c = grainAt(i + vec2<i32>(0, 1));
  let d = grainAt(i + vec2<i32>(1, 1));
  return du * vec2<f32>(b - a + (a - b - c + d) * u.y, c - a + (a - b - c + d) * u.x) / GRAIN_CELL;
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  if (customUniforms.uRelief < 0.5) {
    return vec4<f32>(0.0);
  }
  let s = cobble(in.vWorld);
  let soft = roundedBorder(in.vWorld, s.cell, s.centre);
  var slope = vec2<f32>(0.0);
  let r = (soft.x - JOINT) / SHOULDER;
  if (r > 0.0) {
    let rc = min(r, 1.0);
    if (r < 1.0) { slope += HEIGHT * 2.0 * (1.0 - r) / SHOULDER * soft.yz; }
    let a = hash1(s.cell, 8u) * 6.2831853;
    slope += LEAN * hash1(s.cell, 9u) * vec2<f32>(cos(a), sin(a)) * rc;
    slope += BUMPS * bumpsSlope(in.vWorld) * rc;
  }
  let n = normalize(vec3<f32>(-slope.x, slope.y, 1.0));
  return vec4<f32>(n * 0.5 + 0.5, 1.0);
}
