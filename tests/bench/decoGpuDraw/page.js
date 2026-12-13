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

async function loadAtlas(gl) {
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
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const maxSide = Math.max(...imgs.map((im) => Math.max(im.width, im.height)));
  return { tex, rects, sizes, maxSide };
}

function program(gl) {
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG));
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

/** K frames between two waits for the GPU: ms a frame. `field` false: the clear alone. */
function timeFrames(ctx, mode, view, k, field, a0) {
  const { gl } = ctx;
  sync(gl);
  const t0 = performance.now();
  for (let f = 0; f < k; f++) {
    gl.clearColor(0.08, 0.1, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (field) drawField(ctx, mode, camera(ctx, view, a0 + f * 0.045), (a0 + f) * 33.3 * 0.002);
  }
  sync(gl);
  return (performance.now() - t0) / k;
}

/** The timer query around single frames' draws: the median ms, or NaN without the extension. */
async function timerFrames(ctx, mode, view, frames) {
  const { gl, timer } = ctx;
  if (!timer) return NaN;
  const got = [];
  const pending = [];
  for (let f = 0; f < frames; f++) {
    await new Promise((r) => requestAnimationFrame(r));
    gl.clearColor(0.08, 0.1, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const q = gl.createQuery();
    gl.beginQuery(timer.TIME_ELAPSED_EXT, q);
    drawField(ctx, mode, camera(ctx, view, f * 0.045), f * 16.7 * 0.002);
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
};
document.getElementById('log').textContent = 'ready';
