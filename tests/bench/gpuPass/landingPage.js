/**
 * DX-GPUDECALS step 0: the landing stamp draw of GPU_DECALS_PLAN.md design 6, alone, outside the engine (gpuPassBench.mjs
 * --landing drives it; gpuPassLanding.html hosts it). The design lists every live STAY particle of a page's calls and draws
 * each k x k times, one instance for each tile its stamp may reach (k = 2 for a stamp up to a tile wide). Each of an
 * instance's four vertices reads the particle's texel of the landing table (RGBA32F here, as RGBA32UI in the design: 16
 * bytes, L the time it lands in ms, x and y in world px) and a texel of the page table (R32UI: page << 16 | slot + 1, one
 * word a tile); `passing` of them have L in (prevNow, now] and a tile that holds a slot the stamp reaches, and emit a small
 * quad into the page (2048 x 2048 RGBA8, clear off, blend ONE ONE_MINUS_SRC_ALPHA, the stamp fragment: a texture read,
 * the tint, the slot's rectangle by discard), the rest are degenerate. It is the draw's cost, not the engine's: no atlas, no
 * recipe, a table of seeded numbers.
 *
 * The same pass in GLSL and WGSL, drawn through the bench's own two backends (glBackend.js, gpuBackend.js) and timed as
 * page.js times a pass: K executions between two waits for the GPU, the empty round trip taken out.
 *
 * Parameters (the page's query; gpuPassBench.mjs --landing passes --query through):
 *   backend=webgl|webgpu
 *   candidates=50000,200000,500000,1000000   N, the particles listed (a list: one case each)
 *   passing=0,0.01   the share that lands in the window (a list; 0 is the vertex stage alone, 0.01 the lead's 1 %)
 *   quadrants=4   instances a candidate: k x k (1, 4, 9 or 16)
 *   stampPx=16   the stamp's size, texels of the page (the quad's side); tilePx=256 (a tile's texels), tileWorld=256
 *   (a tile's world px: texels a world px = tilePx / tileWorld), page=2048, tilesWide=64, tilesHigh=64 (the page table's
 *   size: a multiple of 64 wide for WebGPU's row alignment)
 *   pageRead=always|late   the page table's texel read by every vertex (the bench's conservative form) or only by those
 *   whose window test passed (the design's text; a branch)
 *   samples (12)  targetMs (25)  maxK (512)  warmupMs (300)  hangMs (10000)
 */

import { mulberry32 } from '../benchMath.js';
import { createGlBackend } from './glBackend.js';
import { createGpuBackend } from './gpuBackend.js';

const TABLE_WIDTH = 2048;

const log = (line) => {
  const el = document.getElementById('log');
  if (el) el.textContent += `${line}\n`;
};

export function readLandingParams(search) {
  const q = new URLSearchParams(search);
  const num = (k, d) => {
    const v = q.get(k);
    const n = v === null || v === '' ? NaN : Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const list = (k, d) => {
    const v = q.get(k);
    if (v === null || v === '') return d;
    const out = v.split(',').map(Number).filter((n) => Number.isFinite(n));
    return out.length > 0 ? out : d;
  };
  const quadrants = [1, 4, 9, 16].includes(num('quadrants', 4)) ? num('quadrants', 4) : 4;
  return {
    backend: q.get('backend') === 'webgpu' ? 'webgpu' : 'webgl',
    candidates: list('candidates', [50000, 200000, 500000, 1000000]).map((n) => Math.max(1, Math.floor(n))),
    passing: list('passing', [0, 0.01]).map((n) => Math.min(1, Math.max(0, n))),
    quadrants,
    stampPx: Math.max(1, num('stampPx', 16)),
    tilePx: Math.max(8, Math.floor(num('tilePx', 256))),
    tileWorld: Math.max(1, num('tileWorld', 256)),
    page: Math.max(64, Math.floor(num('page', 2048))),
    tilesWide: Math.max(64, Math.ceil(num('tilesWide', 64) / 64) * 64),
    tilesHigh: Math.max(1, Math.floor(num('tilesHigh', 64))),
    pageRead: q.get('pageRead') === 'late' ? 'late' : 'always',
    // prim=points (WebGL only): one point a candidate's quadrant (gl_VertexID, gl_PointSize the stamp's side, the uv
    // from gl_PointCoord) in place of an instanced quad of four vertices.
    prim: q.get('prim') === 'points' ? 'points' : 'quads',
    samples: Math.max(3, Math.floor(num('samples', 12))),
    targetMs: Math.max(2, num('targetMs', 25)),
    maxK: Math.max(1, Math.floor(num('maxK', 512))),
    warmupMs: Math.max(0, num('warmupMs', 300)),
    hangMs: Math.max(1000, num('hangMs', 10000)),
  };
}

/** The window of the frame being drawn: prevNow and now, ms on the ring's epoch. */
const PREV_NOW = 100000;
const NOW = PREV_NOW + 16.67;

/**
 * The landing table: one texel (L, x, y, spare) a ring slot, 2048 wide. `passing` of the particles land in the window; of
 * the rest half landed before it (their stain is there) and half have not landed yet; positions all over the tiles.
 */
export function landingTable(p, nMax, passing, seed) {
  const rows = Math.ceil(nMax / TABLE_WIDTH);
  const data = new Float32Array(rows * TABLE_WIDTH * 4);
  const rng = mulberry32(seed);
  const width = p.tilesWide * p.tileWorld;
  const height = p.tilesHigh * p.tileWorld;
  for (let i = 0; i < nMax; i++) {
    const r = rng();
    data[i * 4] = r < passing ? PREV_NOW + 0.001 + rng() * (NOW - PREV_NOW - 0.001) : rng() < 0.5 ? PREV_NOW - 1 - rng() * 5000 : NOW + 1 + rng() * 5000;
    data[i * 4 + 1] = rng() * width;
    data[i * 4 + 2] = rng() * height;
  }
  return { data, width: TABLE_WIDTH, height: rows };
}

/** The page table: every tile has a slot on the page (slot = tile mod the page's slots + 1). */
export function pageTable(p) {
  const slots = (p.page / p.tilePx) ** 2;
  const data = new Uint32Array(p.tilesWide * p.tilesHigh);
  for (let t = 0; t < data.length; t++) data[t] = (0 << 16) | ((t % slots) + 1);
  return { data, width: p.tilesWide, height: p.tilesHigh };
}

/** A soft round stamp, premultiplied RGBA8, 64 x 64. */
function stampTexture() {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5) * 2;
      const a = Math.max(0, Math.min(1, (1 - d) * 3));
      const o = (y * size + x) * 4;
      data[o] = Math.round(255 * a);
      data[o + 1] = Math.round(255 * a);
      data[o + 2] = Math.round(255 * a);
      data[o + 3] = Math.round(255 * a);
    }
  }
  return { data, width: size, height: size };
}

/** The pass as points in GLSL (WebGL 2): one vertex a candidate's quadrant. */
function glslPoints(p) {
  const k = Math.round(Math.sqrt(p.quadrants));
  const late = p.pageRead === 'late';
  const vertex = `
in vec2 aQuad;
uniform highp sampler2D uLanding;
uniform highp usampler2D uPageTable;
uniform vec2 uWindow;
uniform vec4 uPage;
uniform vec4 uTiles;
flat out vec4 vSlot;
const int QUADRANTS = ${p.quadrants};
const int K = ${k};
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  gl_PointSize = 0.0;
  vSlot = vec4(0.0);
  int candidate = gl_VertexID / QUADRANTS;
  int quadrant = gl_VertexID - candidate * QUADRANTS;
  vec4 row = texelFetch(uLanding, ivec2(candidate & 2047, candidate >> 11), 0);
  float tile = uTiles.x;
  bool lands = row.x > uWindow.x && row.x <= uWindow.y;
  ivec2 base = ivec2(floor(row.yz / tile - 0.5 * float(K - 1)));
  ivec2 t = clamp(base + ivec2(quadrant % K, quadrant / K), ivec2(0), ivec2(int(uTiles.y) - 1, int(uTiles.z) - 1));
  uint word = 0u;
  ${late ? 'if (lands) ' : ''}word = texelFetch(uPageTable, t, 0).r;
  float half_ = 0.5 * uPage.w * tile / uPage.y;
  vec2 origin = vec2(t) * tile;
  bool reaches = row.y + half_ > origin.x && row.y - half_ < origin.x + tile && row.z + half_ > origin.y && row.z - half_ < origin.y + tile;
  if (!lands || word == 0u || !reaches) return;
  int slot = int(word & 0xffffu) - 1;
  int slots = int(uPage.z);
  vec2 slotOrigin = vec2(float(slot % slots), float(slot / slots)) * uPage.y;
  vec2 inSlot = (row.yz - origin) * (uPage.y / tile);
  vec2 pos = slotOrigin + inSlot;
  gl_Position = vec4(pos / uPage.x * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = uPage.w;
  vSlot = vec4(slotOrigin, slotOrigin + uPage.y);
}
`;
  const fragment = `#version 300 es
precision highp float;
flat in vec4 vSlot;
uniform sampler2D uStamp;
out vec4 finalColor;
void main() {
  vec4 t = texture(uStamp, gl_PointCoord);
  vec2 at = gl_FragCoord.xy;
  if (at.x < vSlot.x || at.y < vSlot.y || at.x >= vSlot.z || at.y >= vSlot.w) discard;
  float a = t.a * 0.8;
  finalColor = vec4(t.rgb * vec3(0.8, 0.05, 0.05) * a, a);
}
`;
  return { vertex, fragment };
}

/** The pass in GLSL (WebGL 2). */
export function glsl(p) {
  if (p.prim === 'points') return glslPoints(p);
  const k = Math.round(Math.sqrt(p.quadrants));
  const late = p.pageRead === 'late';
  const vertex = `
in vec2 aQuad;
uniform highp sampler2D uLanding;
uniform highp usampler2D uPageTable;
uniform vec2 uWindow;
uniform vec4 uPage;
uniform vec4 uTiles;
out vec2 vUv;
out vec2 vPagePos;
flat out vec4 vSlot;
const int QUADRANTS = ${p.quadrants};
const int K = ${k};
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vUv = aQuad;
  vPagePos = vec2(0.0);
  vSlot = vec4(0.0);
  int candidate = gl_InstanceID / QUADRANTS;
  int quadrant = gl_InstanceID - candidate * QUADRANTS;
  vec4 row = texelFetch(uLanding, ivec2(candidate & 2047, candidate >> 11), 0);
  float tile = uTiles.x;
  bool lands = row.x > uWindow.x && row.x <= uWindow.y;
  ivec2 base = ivec2(floor(row.yz / tile - 0.5 * float(K - 1)));
  ivec2 t = clamp(base + ivec2(quadrant % K, quadrant / K), ivec2(0), ivec2(int(uTiles.y) - 1, int(uTiles.z) - 1));
  uint word = 0u;
  ${late ? 'if (lands) ' : ''}word = texelFetch(uPageTable, t, 0).r;
  float half_ = 0.5 * uPage.w * tile / uPage.y;
  vec2 origin = vec2(t) * tile;
  bool reaches = row.y + half_ > origin.x && row.y - half_ < origin.x + tile && row.z + half_ > origin.y && row.z - half_ < origin.y + tile;
  if (!lands || word == 0u || !reaches) return;
  int slot = int(word & 0xffffu) - 1;
  int slots = int(uPage.z);
  vec2 slotOrigin = vec2(float(slot % slots), float(slot / slots)) * uPage.y;
  vec2 inSlot = (row.yz - origin) * (uPage.y / tile);
  vec2 pos = slotOrigin + inSlot + (aQuad - 0.5) * uPage.w;
  vec2 ndc = pos / uPage.x * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
  vPagePos = pos;
  vSlot = vec4(slotOrigin, slotOrigin + uPage.y);
}
`;
  const fragment = `#version 300 es
precision highp float;
in vec2 vUv;
in vec2 vPagePos;
flat in vec4 vSlot;
uniform sampler2D uStamp;
out vec4 finalColor;
void main() {
  vec4 t = texture(uStamp, vUv);
  if (vPagePos.x < vSlot.x || vPagePos.y < vSlot.y || vPagePos.x >= vSlot.z || vPagePos.y >= vSlot.w) discard;
  float a = t.a * 0.8;
  finalColor = vec4(t.rgb * vec3(0.8, 0.05, 0.05) * a, a);
}
`;
  return { vertex, fragment };
}

/** The pass in WGSL. */
export function wgsl(p) {
  const k = Math.round(Math.sqrt(p.quadrants));
  const late = p.pageRead === 'late';
  return `
struct Uniforms {
  uWindow: vec2<f32>,
  uPage: vec4<f32>,
  uTiles: vec4<f32>,
}

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var uLanding: texture_2d<f32>;
@group(0) @binding(2) var uPageTable: texture_2d<u32>;
@group(0) @binding(3) var uStamp: texture_2d<f32>;
@group(0) @binding(4) var uSampler: sampler;

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vUv: vec2<f32>,
  @location(1) vPagePos: vec2<f32>,
  @location(2) @interpolate(flat) vSlot: vec4<f32>,
}

const QUADRANTS: u32 = ${p.quadrants}u;
const K: i32 = ${k};

@vertex
fn mainVert(@location(0) aQuad: vec2<f32>, @builtin(instance_index) instance: u32) -> VertexOut {
  var out: VertexOut;
  out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  out.vUv = aQuad;
  out.vPagePos = vec2<f32>(0.0);
  out.vSlot = vec4<f32>(0.0);
  let candidate = instance / QUADRANTS;
  let quadrant = i32(instance - candidate * QUADRANTS);
  let c = i32(candidate);
  let row = textureLoad(uLanding, vec2<i32>(c & 2047, c >> 11u), 0);
  let tile = uniforms.uTiles.x;
  let lands = row.x > uniforms.uWindow.x && row.x <= uniforms.uWindow.y;
  let base = vec2<i32>(floor(row.yz / tile - 0.5 * f32(K - 1)));
  let t = clamp(base + vec2<i32>(quadrant % K, quadrant / K), vec2<i32>(0), vec2<i32>(i32(uniforms.uTiles.y) - 1, i32(uniforms.uTiles.z) - 1));
  var word = 0u;
  ${late ? 'if (lands) { word = textureLoad(uPageTable, t, 0).r; }' : 'word = textureLoad(uPageTable, t, 0).r;'}
  let half_ = 0.5 * uniforms.uPage.w * tile / uniforms.uPage.y;
  let origin = vec2<f32>(t) * tile;
  let reaches = row.y + half_ > origin.x && row.y - half_ < origin.x + tile && row.z + half_ > origin.y && row.z - half_ < origin.y + tile;
  if (!lands || word == 0u || !reaches) {
    return out;
  }
  let slot = i32(word & 0xffffu) - 1;
  let slots = i32(uniforms.uPage.z);
  let slotOrigin = vec2<f32>(f32(slot % slots), f32(slot / slots)) * uniforms.uPage.y;
  let inSlot = (row.yz - origin) * (uniforms.uPage.y / tile);
  let pos = slotOrigin + inSlot + (aQuad - 0.5) * uniforms.uPage.w;
  let ndc = pos / uniforms.uPage.x * 2.0 - 1.0;
  out.position = vec4<f32>(ndc.x, -ndc.y, 0.0, 1.0);
  out.vPagePos = pos;
  out.vSlot = vec4<f32>(slotOrigin, slotOrigin + uniforms.uPage.y);
  return out;
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let t = textureSample(uStamp, uSampler, in.vUv);
  if (in.vPagePos.x < in.vSlot.x || in.vPagePos.y < in.vSlot.y || in.vPagePos.x >= in.vSlot.z || in.vPagePos.y >= in.vSlot.w) {
    discard;
  }
  let a = t.a * 0.8;
  return vec4<f32>(t.rgb * vec3<f32>(0.8, 0.05, 0.05) * a, a);
}
`;
}

function stats(values) {
  const v = values.slice().sort((a, b) => a - b);
  const at = (q) => {
    const x = (v.length - 1) * q;
    const lo = Math.floor(x);
    const hi = Math.ceil(x);
    return v[lo] + (v[hi] - v[lo]) * (x - lo);
  };
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const median = at(0.5);
  return { median, p25: at(0.25), p75: at(0.75), min: v[0], max: v[v.length - 1], mean, spread: median > 0 ? (at(0.75) - at(0.25)) / median : 0 };
}

/** ms per execution of a pass: warm-up, K grown to `targetMs` a sample, the empty round trip taken out (page.js's timePass). */
async function timePass(backend, h, p) {
  const until = performance.now() + p.warmupMs;
  do {
    await backend.timeK(h, 1);
  } while (performance.now() < until);
  let k = 1;
  let ms = await backend.timeK(h, k);
  while (ms < p.targetMs && k < p.maxK) {
    k = Math.min(p.maxK, k * 2);
    ms = await backend.timeK(h, k);
  }
  const empty = [];
  for (let i = 0; i < 7; i++) empty.push(await backend.timeEmpty());
  const overheadMs = stats(empty).median;
  const per = [];
  for (let s = 0; s < p.samples; s++) per.push(Math.max(0, (await backend.timeK(h, k)) - overheadMs) / k);
  return { k, overheadMs, ...stats(per), samples: per };
}

/** Share of the page's pixels that are not 0, so a run shows its quads were drawn. */
async function coverage(backend, key) {
  try {
    const t = await backend.readTarget(key);
    if (!t) return null;
    let n = 0;
    for (let i = 0; i < t.data.length; i += 4) if (t.data[i] | t.data[i + 1] | t.data[i + 2] | t.data[i + 3]) n++;
    return n / (t.width * t.height);
  } catch {
    return null;
  }
}

async function run() {
  const p = readLandingParams(location.search);
  const canvas = document.getElementById('c');
  const out = { params: p, info: null, rows: [], userAgent: navigator.userAgent };
  let backend = null;
  try {
    backend = p.backend === 'webgpu' ? await createGpuBackend(canvas, { hangMs: p.hangMs, intBits: 'exact' }) : createGlBackend(canvas);
    out.info = backend.info;
    log(`${p.backend}: ${JSON.stringify(backend.info)}`);
    const nMax = Math.max(...p.candidates);
    const table = pageTable(p);
    const stamp = stampTexture();
    backend.createTexture('pageTable', { kind: 'data', format: 'r32ui', width: table.width, height: table.height, data: table.data });
    backend.createTexture('stamp', { kind: 'data', format: 'rgba8', width: stamp.width, height: stamp.height, data: stamp.data, filter: 'linear' });
    backend.createTexture('page', { kind: 'target', format: 'rgba8', width: p.page, height: p.page, filter: 'linear' });
    const quad = { name: 'aQuad', size: 2, data: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), indices: new Uint16Array([0, 1, 2, 0, 2, 3]), count: 4 };
    const code = glsl(p);
    const wgslCode = wgsl(p);
    let seed = 0x1a4d;
    for (const passing of p.passing) {
      const landing = landingTable(p, nMax, passing, seed++);
      const key = `landing:${passing}`;
      backend.createTexture(key, { kind: 'data', format: 'rgba32f', width: landing.width, height: landing.height, data: landing.data });
      let passed = 0;
      for (const n of p.candidates) {
        let row = { candidates: n, passing, quadrants: p.quadrants };
        try {
          // Those that pass the window test among the first n.
          passed = 0;
          for (let i = 0; i < n; i++) if (landing.data[i * 4] > Math.fround(PREV_NOW) && landing.data[i * 4] <= Math.fround(NOW)) passed++;
          const spec = {
            name: 'landing',
            glsl: code,
            wgsl: { code: wgslCode, vertexEntry: 'mainVert', fragmentEntry: 'mainFrag' },
            vertex: quad,
            instances: { count: n * p.quadrants },
            points: p.prim === 'points',
            textures: { uLanding: key, uPageTable: 'pageTable', uStamp: 'stamp' },
            uniforms: {
              uWindow: [PREV_NOW, NOW],
              uPage: [p.page, p.tilePx, p.page / p.tilePx, p.stampPx],
              uTiles: [p.tileWorld, p.tilesWide, p.tilesHigh, 0],
            },
            targets: ['page'],
            blend: ['premultiplied'],
            clear: null,
          };
          const h = await backend.createPass(spec);
          backend.draw(h);
          await backend.timeEmpty();
          const r = await timePass(backend, h, p);
          const covered = await coverage(backend, 'page');
          const ns = (r.median * 1e6) / n;
          row = {
            ...row,
            instances: n * p.quadrants,
            passed,
            medianMs: r.median,
            p25Ms: r.p25,
            p75Ms: r.p75,
            spread: r.spread,
            k: r.k,
            overheadMs: r.overheadMs,
            nsPerCandidate: ns,
            nsPerInstance: ns / p.quadrants,
            coverage: covered,
            unfed: h.unknown,
          };
          log(`${p.backend} N=${n} passing=${passing}: ${r.median.toFixed(4)} ms (${ns.toFixed(3)} ns a candidate, K ${r.k})`);
        } catch (err) {
          row.error = String(err?.message || err);
          log(`${p.backend} N=${n} passing=${passing}: ${row.error}`);
          if (/^hang:/.test(row.error)) {
            out.rows.push(row);
            throw err;
          }
        }
        out.rows.push(row);
      }
    }
  } catch (err) {
    out.error = String(err?.stack || err?.message || err);
    log(out.error);
  } finally {
    try {
      backend?.destroy();
    } catch {
      // A lost device or context has nothing left to free.
    }
  }
  return out;
}

if (typeof window !== 'undefined') window.__GPU_PASS_LANDING__ = { run, readLandingParams };
