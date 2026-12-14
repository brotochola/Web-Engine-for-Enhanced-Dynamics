// E-203 step 0: a bare draw of planted decorations from a copy on the GPU, outside the engine. The decorations are
// uploaded once to an instance buffer and drawn instanced, the sway worked out in the vertex shader with the particle
// worker's formula (delta = sin(t_ms * 0.002 * frequency + slot * 0.1) * amplitude; a shear sway writes it as the
// horizontal shear, x += local.y * delta, as instancedSprite.vert.glsl reads SWAY_LOOP_SKEW). decoGpuDrawBench.mjs drives
// it; nothing here is engine code.
//
// The field is decoChurnStressScene's ?planted=N&grass=1 (Predator's tufts g1..g8 over an 18 540 x 8 550 world, the same
// random numbers), seen in a 1920 x 1080 canvas at the zoom that puts about `view` of them in it.
//
// Modes:
//   all     one draw of every planted decoration; the vertex shader puts the ones off screen outside the clip space
//   chunks  the copy sorted by chunk (CHUNK world px a side, row by row) and, inside a chunk, by its foot (y); one draw a
//           row of chunks in view (WebGL2 has no base instance: the attributes' offsets move instead), so only the
//           chunks in view reach the vertex shader; the vertex shader still drops the ones off screen
//
// Timing: the frame (a clear and the field's draws) K times between two 1 x 1 read backs, K grown until a sample takes
// targetMs; minus the same with the clear alone. And with EXT_disjoint_timer_query_webgl2, a TIME_ELAPSED query around
// the draws of single frames (the median).
//
// DX-GPUDECO (runCopy): world rows against attached rows, drawn from the engine's own copy and weedDecoPose (the
// "copy cases" below), on WebGL2 and WebGPU.

const WORLD_W = 18540;
const WORLD_H = 8550;
const SEED = 0xdec0c4;
const CHUNK = 512;
const CANVAS_W = 1920;
const CANVAS_H = 1080;
const STRIDE = 32; // x, y, scale, alpha, amplitude, frequency, phase (slot * 0.1), texture: 8 floats

const VERT = `#version 300 es
precision highp float;
in vec2 aXY;
in vec2 aScaleAlpha;
in vec3 aSway; // amplitude, frequency, phase
in float aTex;
uniform vec4 uTexRect[8]; // the frame's uv rectangle in the atlas
uniform vec2 uTexSize[8]; // its size in px
uniform vec2 uCamera;     // the view's centre, world px
uniform float uZoom;
uniform vec2 uHalfCanvas;
uniform float uAngle;     // t_ms * 0.002
uniform vec4 uCull;       // the view in world px, grown by the largest reach
out vec2 vUv;
out float vAlpha;
void main() {
  if (aXY.x < uCull.x || aXY.x > uCull.z || aXY.y < uCull.y || aXY.y > uCull.w) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUv = vec2(0.0);
    vAlpha = 0.0;
    return;
  }
  vec2 quad = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  int t = int(aTex + 0.5);
  vec2 size = uTexSize[t];
  vec2 local = (quad - vec2(0.5, 1.0)) * size * aScaleAlpha.x;
  float delta = sin(uAngle * aSway.y + aSway.z) * aSway.x;
  vec2 world = vec2(local.x + local.y * delta, local.y) + aXY;
  vec2 ndc = (world - uCamera) * uZoom / uHalfCanvas;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
  vec4 r = uTexRect[t];
  vUv = r.xy + quad * r.zw;
  vAlpha = aScaleAlpha.y;
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
in float vAlpha;
uniform lowp sampler2D uTex;
out vec4 color;
void main() {
  vec4 t = texture(uTex, vUv);
  color = vec4(t.rgb * vAlpha, t.a * vAlpha);
}`;

function mulberry(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** decoChurnStressScene's plantGrass, as one array: 8 floats a decoration. */
function plantGrass(planted) {
  const rng = mulberry(SEED ^ 0x203);
  const out = new Float32Array(planted * 8);
  let i = 0;
  for (let k = 0; k < 8; k++) {
    const count = Math.floor(planted / 8) + (k < planted % 8 ? 1 : 0);
    const amp = 0.05 + (k / 7) * 0.03;
    const freq = 1 + (k / 7) * 2;
    for (let n = 0; n < count; n++, i++) {
      const o = i * 8;
      out[o] = rng() * WORLD_W;
      out[o + 1] = rng() * WORLD_H;
      out[o + 2] = 0.8 + rng() * 0.4;
      out[o + 3] = 0.7 + rng() * 0.3;
      out[o + 4] = amp;
      out[o + 5] = freq;
      out[o + 6] = i * 0.1;
      out[o + 7] = k;
    }
  }
  return out;
}

/** The copy in chunk order (row by row, then by foot inside a chunk); the first instance of each chunk (rows x cols + 1). */
function sortByChunk(src, planted) {
  const cols = Math.ceil(WORLD_W / CHUNK);
  const rows = Math.ceil(WORLD_H / CHUNK);
  const key = new Float64Array(planted);
  const order = new Uint32Array(planted);
  for (let i = 0; i < planted; i++) {
    const x = src[i * 8];
    const y = src[i * 8 + 1];
    const cx = Math.min(cols - 1, Math.floor(x / CHUNK));
    const cy = Math.min(rows - 1, Math.floor(y / CHUNK));
    key[i] = (cy * cols + cx) * 16384 + y / WORLD_H * 16383;
    order[i] = i;
  }
  order.sort((a, b) => key[a] - key[b]);
  const out = new Float32Array(planted * 8);
  const starts = new Uint32Array(rows * cols + 1);
  for (let j = 0; j < planted; j++) {
    const i = order[j];
    out.set(src.subarray(i * 8, i * 8 + 8), j * 8);
    starts[Math.floor(key[i] / 16384) + 1]++;
  }
  for (let c = 1; c <= rows * cols; c++) starts[c] += starts[c - 1];
  return { data: out, starts, cols, rows };
}

/** The grass atlas as an image: the tufts g1..g8 side by side, their uv rectangles and sizes. */
async function atlasImage() {
  const imgs = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(async (k) => {
    const blob = await (await fetch(`/demos/img/g${k}.png`)).blob();
    return createImageBitmap(blob, { premultiplyAlpha: 'premultiply' });
  }));
  const w = imgs.reduce((a, im) => a + im.width + 2, 0);
  const h = Math.max(...imgs.map((im) => im.height)) + 2;
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d');
  const rects = new Float32Array(32);
  const sizes = new Float32Array(16);
  let x = 1;
  imgs.forEach((im, k) => {
    g.drawImage(im, x, 1);
    rects.set([x / w, 1 / h, im.width / w, im.height / h], k * 4);
    sizes.set([im.width, im.height], k * 2);
    x += im.width + 2;
  });
  const maxSide = Math.max(...imgs.map((im) => Math.max(im.width, im.height)));
  return { canvas: c, rects, sizes, maxSide };
}

async function loadAtlas(gl) {
  const { canvas: c, rects, sizes, maxSide } = await atlasImage();
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return { tex, rects, sizes, maxSide };
}

function program(gl, vert = VERT, frag = FRAG) {
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, vert));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : NaN;
}

async function setup(planted) {
  const canvas = document.getElementById('c');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const prog = program(gl);
  gl.useProgram(prog);
  const atlas = await loadAtlas(gl);
  const u = (n) => gl.getUniformLocation(prog, n);
  gl.uniform4fv(u('uTexRect'), atlas.rects);
  gl.uniform2fv(u('uTexSize'), atlas.sizes);
  gl.uniform2f(u('uHalfCanvas'), CANVAS_W / 2, CANVAS_H / 2);
  gl.uniform1i(u('uTex'), 0);
  const t0 = performance.now();
  const raw = plantGrass(planted);
  const sorted = sortByChunk(raw, planted);
  const buildMs = performance.now() - t0;
  const loc = (n) => gl.getAttribLocation(prog, n);
  const attrs = [[loc('aXY'), 2, 0], [loc('aScaleAlpha'), 2, 8], [loc('aSway'), 3, 16], [loc('aTex'), 1, 28]];
  const mkBuffer = (data) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const u0 = performance.now();
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const uploadMs = performance.now() - u0;
    for (const [l, n, off] of attrs) {
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, n, gl.FLOAT, false, STRIDE, off);
      gl.vertexAttribDivisor(l, 1);
    }
    return { vao, buf, uploadMs };
  };
  const plain = mkBuffer(raw);
  const chunked = mkBuffer(sorted.data);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, atlas.tex);
  return { gl, renderer, timer, prog, u, atlas, raw, sorted, plain, chunked, attrs, buildMs, planted };
}

/** One case's camera: zoom for `view` in the canvas, a centre at angle `a` of the scene's 600 px orbit. */
function camera(ctx, view, a) {
  const zoom = Math.sqrt(((ctx.planted / (WORLD_W * WORLD_H)) * CANVAS_W * CANVAS_H) / view);
  const cx = WORLD_W * 0.5 + Math.cos(a) * 600;
  const cy = WORLD_H * 0.5 + Math.sin(a * 1.37) * 600;
  const hw = CANVAS_W / 2 / zoom;
  const hh = CANVAS_H / 2 / zoom;
  const reach = ctx.atlas.maxSide * 1.2;
  return { zoom, cx, cy, cull: [cx - hw - reach, cy - hh - reach, cx + hw + reach, cy + hh + 0.5 * reach + reach] };
}

/** The draws of one frame in `mode`; returns the instances sent to the vertex shader. */
function drawField(ctx, mode, cam, angle) {
  const { gl, u } = ctx;
  gl.uniform2f(u('uCamera'), cam.cx, cam.cy);
  gl.uniform1f(u('uZoom'), cam.zoom);
  gl.uniform1f(u('uAngle'), angle);
  gl.uniform4f(u('uCull'), cam.cull[0], cam.cull[1], cam.cull[2], cam.cull[3]);
  if (mode === 'all') {
    gl.bindVertexArray(ctx.plain.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, ctx.planted);
    return ctx.planted;
  }
  const { starts, cols, rows } = ctx.sorted;
  gl.bindVertexArray(ctx.chunked.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, ctx.chunked.buf);
  const c0 = Math.max(0, Math.floor(cam.cull[0] / CHUNK));
  const c1 = Math.min(cols - 1, Math.floor(cam.cull[2] / CHUNK));
  const r0 = Math.max(0, Math.floor(cam.cull[1] / CHUNK));
  const r1 = Math.min(rows - 1, Math.floor(cam.cull[3] / CHUNK));
  let sent = 0;
  for (let r = r0; r <= r1; r++) {
    const first = starts[r * cols + c0];
    const count = starts[r * cols + c1 + 1] - first;
    if (count <= 0) continue;
    for (const [l, n, off] of ctx.attrs) gl.vertexAttribPointer(l, n, gl.FLOAT, false, STRIDE, first * STRIDE + off);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    sent += count;
  }
  return sent;
}

/** How many planted fall inside the canvas (their position, no reach), counted on the CPU. */
function inView(ctx, cam) {
  const hw = CANVAS_W / 2 / cam.zoom;
  const hh = CANVAS_H / 2 / cam.zoom;
  const d = ctx.raw;
  let n = 0;
  for (let i = 0; i < ctx.planted; i++) {
    const x = d[i * 8];
    const y = d[i * 8 + 1];
    if (x > cam.cx - hw && x < cam.cx + hw && y > cam.cy - hh && y < cam.cy + hh) n++;
  }
  return n;
}

const px = new Uint8Array(4);
function sync(gl) {
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
}

/** K frames between two waits for the GPU: ms a frame. `draw(f)` draws frame f's field; null: the clear alone. */
function timeDraws(gl, k, draw) {
  sync(gl);
  const t0 = performance.now();
  for (let f = 0; f < k; f++) {
    gl.clearColor(0.08, 0.1, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (draw) draw(f);
  }
  sync(gl);
  return (performance.now() - t0) / k;
}

/** timeDraws over the field in `mode`; `field` false: the clear alone. */
function timeFrames(ctx, mode, view, k, field, a0) {
  return timeDraws(ctx.gl, k, field ? (f) => drawField(ctx, mode, camera(ctx, view, a0 + f * 0.045), (a0 + f) * 33.3 * 0.002) : null);
}

/** The timer query around single frames' draws (`draw(f)`): the median ms, or NaN without the extension. */
async function timerDraws(gl, timer, frames, draw) {
  if (!timer) return NaN;
  const got = [];
  const pending = [];
  for (let f = 0; f < frames; f++) {
    await new Promise((r) => requestAnimationFrame(r));
    gl.clearColor(0.08, 0.1, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const q = gl.createQuery();
    gl.beginQuery(timer.TIME_ELAPSED_EXT, q);
    draw(f);
    gl.endQuery(timer.TIME_ELAPSED_EXT);
    pending.push(q);
    while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q0 = pending.shift();
      if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) got.push(gl.getQueryParameter(q0, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q0);
    }
  }
  for (let w = 0; w < 30 && pending.length; w++) {
    await new Promise((r) => requestAnimationFrame(r));
    while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q0 = pending.shift();
      if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) got.push(gl.getQueryParameter(q0, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q0);
    }
  }
  return median(got);
}

/** timerDraws over the field in `mode`. */
function timerFrames(ctx, mode, view, frames) {
  return timerDraws(ctx.gl, ctx.timer, frames, (f) => drawField(ctx, mode, camera(ctx, view, f * 0.045), f * 16.7 * 0.002));
}

async function runCase(ctx, { mode, view, samples = 9, targetMs = 40 }) {
  let k = 4;
  while (k < 4096 && timeFrames(ctx, mode, view, k, true, 0) * k < targetMs) k *= 2;
  const field = [];
  const clear = [];
  for (let s = 0; s < samples; s++) {
    field.push(timeFrames(ctx, mode, view, k, true, s * 7.1));
    clear.push(timeFrames(ctx, mode, view, k, false, 0));
    await new Promise((r) => setTimeout(r, 0));
  }
  const cam = camera(ctx, view, 0);
  const sent = drawField(ctx, mode, cam, 0);
  const timerMs = await timerFrames(ctx, mode, view, 90);
  return {
    mode, view, zoom: +cam.zoom.toFixed(4), inView: inView(ctx, cam), sentToVertexShader: sent, k,
    frameMs: +median(field).toFixed(4), clearMs: +median(clear).toFixed(4), fieldMs: +(median(field) - median(clear)).toFixed(4),
    spread: [+Math.min(...field).toFixed(4), +Math.max(...field).toFixed(4)], timerMs: Number.isFinite(timerMs) ? +timerMs.toFixed(4) : null,
  };
}

// DX-GPUDECO: the cost of an attached row. The same grass drawn from the engine's copy (src/render/decorationCopy.js)
// through the engine's weedDecoPose (DECO_POSE_GLSL, DECO_POSE_WGSL): `world`, every row a world one; `attached`, every
// row attached to a parent (COPY_PER_PARENT a parent, turned with it, swaying), placed so that both draw the same
// picture. The attached branch's three texel reads (its attach texel and its parent's two) and its arithmetic are the
// difference. Each kind on WebGL2 (TIME_ELAPSED where exposed) and WebGPU (timestamp queries where exposed), as ms a
// frame (K frames between two waits, less the clear alone) and as GPU ms per 100 000 instances.

/** The copy cases' vertex shader (WebGL2): a quad of the row's tuft, its corner turned and scaled by the pose. */
function copyVert(decoPoseGlsl) {
  return `#version 300 es
precision highp float;
precision highp int;
${decoPoseGlsl}
uniform vec4 uTexRect[8];
uniform vec2 uTexSize[8];
uniform vec2 uCamera;
uniform float uZoom;
uniform vec2 uHalfCanvas;
out vec2 vUv;
out float vAlpha;
void main() {
  vec2 xy;
  vec2 rot;
  float fade;
  float lift;
  float foot;
  vec2 scale;
  bool onParent;
  weedDecoPose(uint(gl_InstanceID), xy, rot, fade, lift, foot, scale, onParent);
  vec2 quad = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  int t = gl_InstanceID & 7;
  vec2 local = (quad - vec2(0.5, 1.0)) * uTexSize[t] * scale;
  vec2 world = rot.x > 1.005 ? vec2(local.x + local.y * rot.y, local.y)
    : vec2(rot.x * local.x - rot.y * local.y, rot.y * local.x + rot.x * local.y);
  world += xy - vec2(0.0, lift);
  vec2 ndc = (world - uCamera) * uZoom / uHalfCanvas;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
  vec4 r = uTexRect[t];
  vUv = r.xy + quad * r.zw;
  // The foot is read as the programs read it (a depth's), so no compiler leaves it out.
  vAlpha = fade * (foot > -1e30 ? 0.9 : 0.0);
}`;
}

/** The same in WGSL: group 0 the uniforms and the atlas, group 2 the copy (weedDecoPose's binding). */
function copyWgsl(decoPoseWgsl) {
  return `${decoPoseWgsl}
struct CopyUniforms { camera: vec2<f32>, halfCanvas: vec2<f32>, zoom: f32, pad0: f32, pad1: f32, pad2: f32,
  rects: array<vec4<f32>, 8>, sizes: array<vec4<f32>, 8> }
@group(0) @binding(0) var<uniform> uni: CopyUniforms;
@group(0) @binding(1) var uTex: texture_2d<f32>;
@group(0) @binding(2) var uSmp: sampler;
struct CopyOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32>, @location(1) alpha: f32 }
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) inst: u32) -> CopyOut {
  let d = weedDecoPose(inst);
  let quad = vec2<f32>(f32(v & 1u), f32(v >> 1u));
  let t = inst & 7u;
  let local = (quad - vec2<f32>(0.5, 1.0)) * uni.sizes[t].xy * d.scale;
  var world = vec2<f32>(d.rot.x * local.x - d.rot.y * local.y, d.rot.y * local.x + d.rot.x * local.y);
  if (d.rot.x > 1.005) { world = vec2<f32>(local.x + local.y * d.rot.y, local.y); }
  world = world + d.xy - vec2<f32>(0.0, d.lift);
  let ndc = (world - uni.camera) * uni.zoom / uni.halfCanvas;
  var o: CopyOut;
  o.pos = vec4<f32>(ndc.x, -ndc.y, 0.0, 1.0);
  let r = uni.rects[t];
  o.uv = r.xy + quad * r.zw;
  o.alpha = d.fade * select(0.0, 0.9, d.foot > -1e30);
  return o;
}
@fragment fn fs(i: CopyOut) -> @location(0) vec4<f32> {
  let c = textureSample(uTex, uSmp, i.uv);
  return vec4<f32>(c.rgb * i.alpha, c.a * i.alpha);
}`;
}

/**
 * The two copies: `instances` slots and their parents (perParent a parent) over the canvas seen at `zoom`; the same tufts
 * in the same places, world rows in one, attached rows in the other.
 */
async function copyFields(instances, perParent, zoom) {
  const m = await import('/src/render/decorationGpuSway.js');
  const { DecorationCopy, DECO_COPY_TEX_WIDTH } = await import('/src/render/decorationCopy.js');
  const { SWAY_LOOP } = await import('/src/util/decorationSway.js');
  const parents = Math.ceil(instances / perParent);
  const world = new DecorationCopy(instances, parents);
  const attached = new DecorationCopy(instances, parents);
  const rng = mulberry(SEED ^ 0x6dec0);
  const w = CANVAS_W / zoom;
  const h = CANVAS_H / zoom;
  const px = new Float64Array(parents);
  const py = new Float64Array(parents);
  const pa = new Float64Array(parents);
  for (let e = 0; e < parents; e++) {
    px[e] = rng() * w;
    py[e] = rng() * h;
    pa[e] = rng() * 0.6 - 0.3;
    for (const copy of [world, attached]) copy.writeParent(e, px[e], py[e], Math.cos(pa[e]), Math.sin(pa[e]), 0, py[e], 1, 1);
  }
  for (let i = 0; i < instances; i++) {
    const e = (i / perParent) | 0;
    const x = px[e] + rng() * 120 - 60;
    const y = py[e] + rng() * 80 - 40;
    const turn = rng() * 0.6 - 0.3;
    const rate = m.decoSwayRate(1 + rng() * 2);
    const amp = 0.05 + rng() * 0.03;
    const phase = m.decoSwayPhase(i, rate, 0);
    for (const copy of [world, attached]) {
      const at = copy.rowAt(i);
      const onParent = copy === attached;
      // An attached row's local place and facing, turned back by its parent's turn: drawn where the world row is.
      const c = Math.cos(-pa[e]);
      const s = Math.sin(-pa[e]);
      copy.f[at + m.DECO_COPY.X] = onParent ? c * (x - px[e]) - s * (y - py[e]) : x;
      copy.f[at + m.DECO_COPY.Y] = onParent ? s * (x - px[e]) + c * (y - py[e]) : y;
      copy.f[at + m.DECO_COPY.C] = Math.cos(onParent ? turn - pa[e] : turn);
      copy.f[at + m.DECO_COPY.S] = Math.sin(onParent ? turn - pa[e] : turn);
      copy.f[at + m.DECO_COPY.AMP] = amp;
      copy.f[at + m.DECO_COPY.RATE] = rate;
      copy.f[at + m.DECO_COPY.PHASE] = phase;
      copy.u[at + m.DECO_COPY.FLAGS] = SWAY_LOOP | (onParent ? m.DECO_ATTACHED | m.DECO_INHERIT : 0);
      if (onParent) copy.u[copy.attachWordAt(i) + m.DECO_ATTACH.PARENT] = e + 1;
    }
  }
  for (const copy of [world, attached]) copy.f[m.DECO_HEAD.FADE] = 1;
  return { m, world, attached, width: DECO_COPY_TEX_WIDTH, camera: [w / 2, h / 2] };
}

/** The header's clocks at frame f (decoSwayClocks from base 0), written into `copy`. */
function copyClocks(fields, copy, f) {
  const t = f * 16.7;
  copy.f[fields.m.DECO_HEAD.CLOCK0] = t;
  copy.f[fields.m.DECO_HEAD.CLOCK1] = t;
}

/** WebGL2: each copy as the renderer's RGBA32UI texture; returns each kind's timing. */
async function copyCasesGl(fields, { instances, zoom, samples }) {
  const canvas = document.getElementById('c');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const prog = program(gl, copyVert(fields.m.DECO_POSE_GLSL));
  gl.useProgram(prog);
  const atlas = await loadAtlas(gl);
  // The atlas went up premultiplied; the copy's words must go up as they are (Chrome's renderer crashes premultiplying
  // an RGBA_INTEGER upload).
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  const u = (n) => gl.getUniformLocation(prog, n);
  gl.uniform4fv(u('uTexRect'), atlas.rects);
  gl.uniform2fv(u('uTexSize'), atlas.sizes);
  gl.uniform2f(u('uHalfCanvas'), CANVAS_W / 2, CANVAS_H / 2);
  gl.uniform2f(u('uCamera'), fields.camera[0], fields.camera[1]);
  gl.uniform1f(u('uZoom'), zoom);
  gl.uniform1i(u('uTex'), 0);
  gl.uniform1i(u('uDecoCopy'), 1);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, atlas.tex);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.bindVertexArray(gl.createVertexArray());
  const results = {};
  for (const kind of ['world', 'attached']) {
    const copy = fields[kind];
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, fields.width, copy.texRows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, copy.u);
    // A frame: the header's two texels (the clocks), as the renderer sends them each frame, then the draw.
    const draw = (f) => {
      copyClocks(fields, copy, f);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, copy.u, 0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, instances);
    };
    let k = 4;
    while (k < 4096 && timeDraws(gl, k, draw) * k < 40) k *= 2;
    const field = [];
    const clear = [];
    for (let s = 0; s < samples; s++) {
      field.push(timeDraws(gl, k, draw));
      clear.push(timeDraws(gl, k, null));
      await new Promise((r) => setTimeout(r, 0));
    }
    const timerMs = await timerDraws(gl, timer, 90, draw);
    results[kind] = copyResult(field, clear, k, timerMs, instances);
    gl.deleteTexture(tex);
  }
  return { renderer, timerQuery: !!timer, ...results };
}

/** WebGPU: each copy as the renderer's storage buffer (group 2), drawn into a canvas-sized target; each kind's timing. */
async function copyCasesGpu(fields, { instances, zoom, samples }) {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const stamps = adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: stamps ? ['timestamp-query'] : [] });
  const ai = adapter.info || {};
  const renderer = `${ai.vendor || ''} ${ai.architecture || ''} ${ai.description || ''}`.trim();
  const module = device.createShaderModule({ code: copyWgsl(fields.m.DECO_POSE_WGSL) });
  const errors = (await module.getCompilationInfo()).messages.filter((x) => x.type === 'error');
  if (errors.length) throw new Error(errors.map((x) => x.message).join('; '));
  const format = 'rgba8unorm';
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: {
      module,
      entryPoint: 'fs',
      targets: [{ format, blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }],
    },
    primitive: { topology: 'triangle-strip' },
  });
  const target = device.createTexture({ size: [CANVAS_W, CANVAS_H], format, usage: GPUTextureUsage.RENDER_ATTACHMENT });
  const view = target.createView();
  const img = await atlasImage();
  const atlasTex = device.createTexture({
    size: [img.canvas.width, img.canvas.height], format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.copyExternalImageToTexture({ source: img.canvas }, { texture: atlasTex, premultipliedAlpha: true }, [img.canvas.width, img.canvas.height]);
  const uni = new Float32Array(8 + 32 + 32);
  uni.set([fields.camera[0], fields.camera[1], CANVAS_W / 2, CANVAS_H / 2, zoom, 0, 0, 0]);
  uni.set(img.rects, 8);
  for (let t = 0; t < 8; t++) uni.set([img.sizes[2 * t], img.sizes[2 * t + 1], 0, 0], 40 + 4 * t);
  const uniBuf = device.createBuffer({ size: uni.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(uniBuf, 0, uni);
  const group0 = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniBuf } },
      { binding: 1, resource: atlasTex.createView() },
      { binding: 2, resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }) },
    ],
  });
  // The auto layout's group 1 holds nothing; every group up to 2 is set.
  const group1 = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [] });
  const querySet = stamps ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
  const resolve = stamps ? device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) : null;
  const readBack = stamps ? device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) : null;
  const results = {};
  for (const kind of ['world', 'attached']) {
    const copy = fields[kind];
    const copyBuf = device.createBuffer({ size: copy.u.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(copyBuf, 0, copy.u);
    const group2 = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(2),
      entries: [{ binding: fields.m.DECO_COPY_BINDING, resource: { buffer: copyBuf } }],
    });
    /** Frame f: the header's clocks, a clear, the draw (`draw` false: the clear alone), timed by the pass if `stamp`. */
    const frame = (f, draw, stamp) => {
      copyClocks(fields, copy, f);
      device.queue.writeBuffer(copyBuf, 0, copy.u, 0, 8);
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view, clearValue: { r: 0.08, g: 0.1, b: 0.08, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
        ...(stamp ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : null),
      });
      if (draw) {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group0);
        pass.setBindGroup(1, group1);
        pass.setBindGroup(2, group2);
        pass.draw(4, instances);
      }
      pass.end();
      if (stamp) {
        enc.resolveQuerySet(querySet, 0, 2, resolve, 0);
        enc.copyBufferToBuffer(resolve, 0, readBack, 0, 16);
      }
      device.queue.submit([enc.finish()]);
    };
    const timeGpu = async (k, draw) => {
      await device.queue.onSubmittedWorkDone();
      const t0 = performance.now();
      for (let f = 0; f < k; f++) frame(f, draw, false);
      await device.queue.onSubmittedWorkDone();
      return (performance.now() - t0) / k;
    };
    let k = 4;
    while (k < 4096 && (await timeGpu(k, true)) * k < 40) k *= 2;
    const field = [];
    const clear = [];
    for (let s = 0; s < samples; s++) {
      field.push(await timeGpu(k, true));
      clear.push(await timeGpu(k, false));
    }
    let timerMs = NaN;
    if (stamps) {
      const got = [];
      for (let f = 0; f < 90; f++) {
        frame(f, true, true);
        await readBack.mapAsync(GPUMapMode.READ);
        const t = new BigUint64Array(readBack.getMappedRange().slice(0));
        readBack.unmap();
        if (t[1] > t[0]) got.push(Number(t[1] - t[0]) / 1e6);
      }
      timerMs = median(got);
    }
    results[kind] = copyResult(field, clear, k, timerMs, instances);
    copyBuf.destroy();
  }
  for (const b of [uniBuf, resolve, readBack]) b?.destroy();
  querySet?.destroy();
  target.destroy();
  atlasTex.destroy();
  device.destroy();
  return { renderer, timerQuery: stamps, ...results };
}

/** A kind's numbers: ms a frame less the clear, the GPU's timer, and both per 100 000 instances. */
function copyResult(field, clear, k, timerMs, instances) {
  const fieldMs = median(field) - median(clear);
  const per = 100000 / instances;
  return {
    k, frameMs: +median(field).toFixed(4), clearMs: +median(clear).toFixed(4), fieldMs: +fieldMs.toFixed(4),
    timerMs: Number.isFinite(timerMs) ? +timerMs.toFixed(4) : null,
    fieldMsPer100k: +(fieldMs * per).toFixed(4), timerMsPer100k: Number.isFinite(timerMs) ? +(timerMs * per).toFixed(4) : null,
  };
}

window.__DECO_GPU__ = {
  async run({ planted = 1000000, cases }) {
    const ctx = await setup(planted);
    const results = [];
    for (const c of cases) results.push(await runCase(ctx, c));
    return {
      renderer: ctx.renderer, timerQuery: !!ctx.timer, planted, canvas: [CANVAS_W, CANVAS_H], buildMs: +ctx.buildMs.toFixed(1),
      uploadMs: +ctx.plain.uploadMs.toFixed(1), bufferMB: +((planted * STRIDE) / 1048576).toFixed(1), results,
    };
  },
  /** DX-GPUDECO: world rows against attached rows from the engine's copy, on WebGL2 and WebGPU. */
  async runCopy({ instances = 100000, perParent = 8, zoom = 0.25, samples = 9, backends = ['webgl', 'webgpu'] }) {
    const fields = await copyFields(instances, perParent, zoom);
    const opts = { instances, zoom, samples };
    const webgl = backends.includes('webgl') ? await copyCasesGl(fields, opts) : null;
    const webgpu = backends.includes('webgpu') ? await copyCasesGpu(fields, opts) : null;
    return { instances, perParent, zoom, canvas: [CANVAS_W, CANVAS_H], copyMB: +(fields.world.u.byteLength / 1048576).toFixed(1), webgl, webgpu };
  },
};
document.getElementById('log').textContent = 'ready';
