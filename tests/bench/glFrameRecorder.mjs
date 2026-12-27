#!/usr/bin/env node
/**
 * What the renderer asks of WebGL in a frame (E-230): Spector.js's capture, for a context that lives in a worker. Spector
 * needs the page's DOM and our WebGL context is Pixi's, on an OffscreenCanvas in the Pixi worker, so this wraps that
 * context's methods from inside the worker for a window of frames and counts, per frame:
 *   - draw calls (drawElements/drawArrays and their instanced forms) and the instances they draw
 *   - state binds (program, textures per unit, buffers per target, vertex arrays, framebuffers, render buffers) and how
 *     many of them bind what was bound already (redundant)
 *   - uniform calls, and the ones that set the same value again where it can tell (uniform1i/1f)
 *   - other state (enable/disable, blend, depth, color mask, viewport, scissor) and its redundant calls
 *   - bytes sent: bufferData/bufferSubData, texImage2D/texSubImage2D/texImage3D/texSubImage3D (from the view or w*h*bpp),
 *     compressed textures; not the room a bufferData with a size makes
 *   - clears, framebuffer blits, and the calls that make the CPU wait for the GPU (readPixels, getError, finish,
 *     clientWaitSync, getQueryParameter, getBufferSubData)
 * GPU time per frame when EXT_disjoint_timer_query_webgl2 is there (most Windows Chrome builds do not expose it).
 *
 * With --gpu-passes, the GPU time of each pass in the real frame (a TIME_ELAPSED query from one framebuffer bind to
 * the next, labelled by framebuffer, viewport and first program), where the extension is exposed. A TIME_ELAPSED range
 * counts the GPU's idle gaps inside it too (commands the CPU had not submitted yet): a pass's time is an upper bound of
 * its work, read with the GPU's busy share (Nsight Systems' GR Active) when they disagree. With --gpu-draws, a query
 * around each draw call instead (labelled by its pass and its index there): each pass's draws summed leave out the
 * gaps between them, so a pass whose draws sum far below its --gpu-passes time was waiting, not drawing. With
 * --probe-scissor <regex> as well, the draws whose label matches run under a 1 px scissor: their time against a run
 * without the probe is what their pixels cost (the frame drawn is then not the scene's). A draw's vertex array and an
 * upload's buffer carry their Pixi labels where Pixi has them (the geometry's labelled buffers: which batch, which ring
 * slot).
 * E-400: with --overdraw, pre-render's main queue sampled every 100 ms of the window (between its frames, so the buffer
 * it last wrote): each row's quad on the screen (|scaleX x frame width| x |scaleY x frame height| x zoom^2, the frame's
 * size from the texture metadata; a tiled row counts its quad, not its tiles) summed by row type and over the canvas's
 * pixels: how many times the queue's quads cover the screen, the floor and the full-screen passes left out. A quad's
 * clear texels count: the fragment runs on them. And `drawn`: the same with each frame's trimmed rectangle, the part of
 * the frame the sprite programs draw (the texture LUT's trim in Pixi's worker).
 * With --upload-hashes (BACKLOG_END_PLAN stage 2.0, question 3), each buffer and texture the window uploads: the KB a
 * frame, the frames it was uploaded in, and how many of them sent the same bytes as the frame before (a hash of each
 * frame's bytes per object, glUploadHashes.mjs; any object's bytes of the frame before count, so a ring that sends the
 * same rows to its other slot shows) and as its own last upload; labelled by id, Pixi's label, size, the attributes
 * that read it and the engine code that uploaded it. The hashing (some 15 MB a frame in bunnyMark) runs inside the
 * wrapped calls, in the Pixi worker: the GPU times and the scene's speed of that run are not a measurement.
 *
 *   node tests/bench/glFrameRecorder.mjs --scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene
 *     [--query k=v&k2=v2] [--warmup-ms 12000] [--record-ms 3000] [--gpu-passes | --gpu-draws [--probe-scissor re]]
 *     [--upload-hashes] [--overdraw] [--output gl.json] [--viewport WxH] [--channel chrome|chromium] (chrome: the
 *     installed Chrome, the discrete GPU here; chromium: Playwright's, the integrated one)
 * From Git Bash set MSYS_NO_PATHCONV=1. Headed Chrome (a headless one draws on a software path). The wrappers add a
 * little time to each call, so the scene's speed during the window is not a measurement; the counts are. The WebGPU
 * backend's side is webgpuFrameRecorder.mjs.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { isCli, parseArgs } from './microbenchHelpers.mjs';
import { benchWindowArgs, rememberBenchWindow } from './benchWindow.mjs';
import { formatUploadHashes, uploadHashKit } from './glUploadHashes.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Runs in the Pixi worker: wrap the context, record `ms`, unwrap, return the totals (atlasFormatProbe.mjs runs it too).
 * `uploadKit`: glUploadHashes.mjs's uploadHashKit as source text (--upload-hashes), or null.
 */
export async function recordInWorker({ ms, gpuPasses, gpuDraws, probeScissor, uploadKit = null }) {
  const px = self.pixiRenderer;
  const gl = px?.pixiApp?.renderer?.gl;
  if (!gl) return { error: 'no WebGL context in the Pixi worker (a WebGPU backend? webgpuFrameRecorder.mjs records that one)' };
  const proto = Object.getPrototypeOf(gl);
  // GPU time by pass (gpuPasses): a TIME_ELAPSED query from each framebuffer bind to the next, labelled by the
  // framebuffer, the viewport set in it and its first program; results read without waiting, summed by label. The
  // context's own methods (not the wrappers) run the queries, so they count in no total. gpuDraws: a query around each
  // draw call instead (no pass query: they cannot nest), labelled by its pass and its place in it, so a pass's time
  // splits into its draws and the idle gaps between them show as the difference from the pass mode's total.
  const perDraw = !!gpuDraws;
  const timerExt = gpuPasses || gpuDraws ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
  const raw = (n) => Object.getOwnPropertyDescriptor(proto, n).value;
  const qCreate = raw('createQuery');
  const qBegin = raw('beginQuery');
  const qEnd = raw('endQuery');
  const qParam = raw('getQueryParameter');
  const qParamGl = raw('getParameter');
  const passes = new Map();
  const drawPasses = new Map();
  const pending = [];
  const free = [];
  let seg = null;
  let disjoint = 0;
  // A program's first uniform names (its samplers name the pass: uLightData, uSunMap, uLampMap...), read once.
  const progSig = new Map();
  const uParam = raw('getProgramParameter');
  const uActive = raw('getActiveUniform');
  const signature = (p) => {
    if (!p) return '';
    let s = progSig.get(p);
    if (s !== undefined) return s;
    const names = [];
    const n = uParam.call(gl, p, gl.ACTIVE_UNIFORMS) | 0;
    for (let i = 0; i < n && names.length < 8; i++) {
      const u = uActive.call(gl, p, i);
      if (u && u.type >= 0x8b5e && u.type <= 0x8dd8 && /^u/.test(u.name)) names.push(u.name.replace(/\[0\]$/, ''));
    }
    s = names.join(',');
    progSig.set(p, s);
    return s;
  };
  const segLabel = (s) => `fbo#${s.fbo} ${s.viewport || '?'} prog#${s.program || 0} [${s.sig || ''}]`;
  const endSeg = () => {
    if (!seg) return;
    if (!perDraw) {
      qEnd.call(gl, timerExt.TIME_ELAPSED_EXT);
      pending.push(seg);
    }
    seg = null;
  };
  const beginSeg = (fbo) => {
    if (!timerExt) return;
    endSeg();
    const q = perDraw ? null : free.pop() || qCreate.call(gl);
    seg = { q, fbo, viewport: '', program: 0, draws: 0, instances: 0, frame: px.frameNumber | 0 };
    if (!perDraw) qBegin.call(gl, timerExt.TIME_ELAPSED_EXT, q);
  };
  // gpuDraws: the open draw's query, ended right after the draw call.
  let drawQ = null;
  // The textures Pixi has bound on the first units (its texture system's own record: a texture bound before the window
  // drew no bindTexture during it), by label and size, so that a costly draw of a common program can be named.
  const texNames = () => {
    try {
      const b = px.pixiApp.renderer.texture._boundTextures;
      const names = [];
      for (let i = 0; i < Math.min(4, b.length); i++) {
        const s = b[i];
        if (s) names.push(`${String(s.label || `#${s.uid}`).split('/').pop().slice(0, 24)} ${s.pixelWidth ?? s.width}x${s.pixelHeight ?? s.height}`);
      }
      return names.length ? ` {${names.join('; ')}}` : '';
    } catch {
      return '';
    }
  };
  // probeScissor: the draws whose label matches it run under a 1 px scissor (the state put back after), so their time
  // without the fill is read against a run without the probe: how much of a costly draw is pixels.
  const probeRe = perDraw && probeScissor ? new RegExp(probeScissor) : null;
  const rawEnable = raw('enable');
  const rawDisable = raw('disable');
  const rawIsEnabled = raw('isEnabled');
  const rawScissor = raw('scissor');
  let probeSaved = null;
  const beginDraw = (n, elements) => {
    if (!perDraw || !seg) return;
    const q = free.pop() || qCreate.call(gl);
    // The draw's own program (the pass's label names its first one): what a costly draw in a pass of many programs is.
    // E-477: and its vertex array, which names the geometry (a batch) where one program draws several.
    const pass = segLabel(seg);
    const p = bound.program;
    let label = `${pass} draw ${seg.draws}: prog#${idOf(p)} [${signature(p)}] vao#${idOf(bound.vao)}${glNameOf(bound.vao)}`;
    if (probeRe && probeRe.test(label)) {
      probeSaved = { on: rawIsEnabled.call(gl, gl.SCISSOR_TEST), box: qParamGl.call(gl, gl.SCISSOR_BOX) };
      rawEnable.call(gl, gl.SCISSOR_TEST);
      rawScissor.call(gl, 0, 0, 1, 1);
      label += ' (scissor 1 px)';
    }
    drawQ = { q, label: `${label}${texNames()}`, pass, draws: 1, instances: n, elements };
    qBegin.call(gl, timerExt.TIME_ELAPSED_EXT, q);
  };
  // gpuDraws: a clear or a blit timed like a draw (E-402: what the passes with no draw spend).
  const beginOp = (name) => {
    if (!perDraw || !timerExt) return;
    if (!seg) {
      const fb = bound.fbo.get(0x8ca9) ?? null;
      beginSeg(idOf(fb));
      seg.fboObj = fb;
    }
    const q = free.pop() || qCreate.call(gl);
    const pass = segLabel(seg);
    drawQ = { q, label: `${pass} ${name}`, pass, draws: 0, instances: 0, elements: 0 };
    qBegin.call(gl, timerExt.TIME_ELAPSED_EXT, q);
  };
  const endDraw = () => {
    if (!drawQ) return;
    qEnd.call(gl, timerExt.TIME_ELAPSED_EXT);
    pending.push(drawQ);
    drawQ = null;
    if (probeSaved !== null) {
      if (!probeSaved.on) rawDisable.call(gl, gl.SCISSOR_TEST);
      const b = probeSaved.box;
      rawScissor.call(gl, b[0], b[1], b[2], b[3]);
      probeSaved = null;
    }
  };
  const collect = () => {
    // The GPU's clock jumped since the last look: no time taken meanwhile is one. Asking clears the flag, so it is asked once
    // for all that wait, and those are dropped.
    const jumped = qParamGl.call(gl, timerExt.GPU_DISJOINT_EXT);
    if (jumped) for (const s of seg ? [...pending, seg] : pending) s.jumped = true;
    for (let i = pending.length - 1; i >= 0; i--) {
      const s = pending[i];
      if (!qParam.call(gl, s.q, gl.QUERY_RESULT_AVAILABLE)) continue;
      const ns = qParam.call(gl, s.q, gl.QUERY_RESULT);
      if (s.jumped) disjoint++;
      else {
        const k = s.label || segLabel(s);
        const p = passes.get(k) || { label: k, ns: 0, segments: 0, draws: 0, instances: 0, elements: 0 };
        p.ns += ns;
        p.segments++;
        p.draws += s.draws;
        p.instances += s.instances;
        p.elements += s.elements || 0;
        passes.set(k, p);
        if (s.pass) {
          const t = drawPasses.get(s.pass) || { label: s.pass, ns: 0, draws: 0, instances: 0 };
          t.ns += ns;
          t.draws += s.draws;
          t.instances += s.instances;
          drawPasses.set(s.pass, t);
        }
      }
      pending.splice(i, 1);
      free.push(s.q);
    }
  };
  let poll = 0;
  if (timerExt) poll = setInterval(collect, 4);
  const counts = Object.create(null);
  const redundant = Object.create(null);
  let draws = 0;
  let instances = 0;
  let bytesBuffer = 0;
  let bytesTexture = 0;
  const bound = { program: null, vao: null, fbo: new Map(), rbo: null, unit: 0, tex: new Map(), buf: new Map() };
  // What the context has bound when the window opens: a scene that draws with one program binds it once, before.
  bound.program = qParamGl.call(gl, gl.CURRENT_PROGRAM);
  bound.unit = qParamGl.call(gl, gl.ACTIVE_TEXTURE);
  bound.fbo.set(0x8ca9, qParamGl.call(gl, gl.DRAW_FRAMEBUFFER_BINDING));
  // What the uploads and queries were: calls and bytes per texture size and format, per buffer object, per pname.
  const detail = new Map();
  const ids = new WeakMap();
  let nextId = 1;
  const idOf = (o) => { if (!o) return 0; let i = ids.get(o); if (!i) ids.set(o, (i = nextId++)); return i; };
  // E-565: a buffer object's Pixi Buffer label, and a vertex array's: its geometry's labelled buffers (which batch and
  // ring slot a draw reads, which buffer an upload writes), from Pixi's own records (renderer.buffer and
  // renderer.geometry). Looked up again at most once a frame for an object it has no name for.
  const glNames = new WeakMap();
  // --upload-hashes' labels: a buffer's bytes (a number) or a texture's size ('WxH'), and the attributes that read a
  // buffer, from the same records (a texture's: Pixi's texture system's sources).
  const glSizes = new WeakMap();
  const glAttributes = new WeakMap();
  let namesFrame = -1;
  const refreshGlNames = () => {
    const r = px.pixiApp.renderer;
    const uid = r.uid;
    for (const b of Object.values(r.buffer?._managedBuffers?.items || {})) {
      const g = b && b._gpuData ? b._gpuData[uid] : null;
      if (g && g.buffer) {
        glNames.set(g.buffer, b.descriptor?.label || '');
        if (g.byteLength > 0) glSizes.set(g.buffer, g.byteLength);
      }
    }
    for (const s of r.texture?.managedTextures || []) {
      const g = s && s._gpuData ? s._gpuData[uid] : null;
      if (g && g.texture) {
        glNames.set(g.texture, String(s.label || '').split('/').pop());
        if (s.pixelWidth > 0) glSizes.set(g.texture, `${s.pixelWidth}x${s.pixelHeight}`);
      }
    }
    for (const geo of Object.values(r.geometry?._managedGeometries?.items || {})) {
      for (const [attribute, at] of Object.entries(geo?.attributes || {})) {
        const gb = at?.buffer?._gpuData?.[uid]?.buffer;
        if (!gb) continue;
        const names = glAttributes.get(gb) || new Set();
        names.add(attribute);
        glAttributes.set(gb, names);
      }
      const g = geo && geo._gpuData ? geo._gpuData[uid] : null;
      if (!g || !g.vaoCache) continue;
      // Pixi keeps a Buffer's label in its descriptor; the quads and index arrays a geometry wraps itself have none.
      const labels = [...new Set((geo.buffers || []).map((b) => b.descriptor?.label).filter(Boolean))].join('+');
      for (const vao of Object.values(g.vaoCache)) if (vao) glNames.set(vao, labels);
    }
  };
  const glNameOf = (o) => {
    if (!o) return '';
    if (!glNames.has(o) && namesFrame !== (px.frameNumber | 0)) {
      namesFrame = px.frameNumber | 0;
      try { refreshGlNames(); } catch { /* an older Pixi: ids alone */ }
    }
    const n = glNames.get(o);
    return n ? ` (${n})` : '';
  };
  const note = (key, bytes) => { const d = detail.get(key) || { calls: 0, bytes: 0 }; d.calls++; d.bytes += bytes; detail.set(key, d); };
  const state = new Map(); // a state call's last arguments, by name and first argument
  const uniformLast = new Map();
  const bpp = (format, type) => {
    const c = { 6408: 4, 6407: 3, 6410: 2, 6409: 1, 6406: 1, 6403: 1, 33319: 2, 36249: 4, 36248: 3, 33320: 1, 36244: 1 }[format] || 4;
    const b = { 5121: 1, 5126: 4, 5131: 2, 36193: 2, 5125: 4, 5124: 4, 5123: 2, 5122: 2 }[type] || 1;
    return c * b;
  };
  const viewBytes = (v) => (v && typeof v.byteLength === 'number' ? v.byteLength : 0);
  // What a buffer call sends: `length` elements of the view from `from` (all that follow when it is 0 or left out). A number
  // in the view's place only makes room.
  const sentBytes = (view, from = 0, length = 0) => {
    const size = view?.BYTES_PER_ELEMENT || 1;
    return length ? length * size : Math.max(0, viewBytes(view) - from * size);
  };
  // The object an upload to `target` writes: the one the window saw bound, or, bound before it opened, the context's
  // answer (a binding query, which Blink answers without the GPU process: N-233), kept as if bound in the window. A cube
  // face's texture is the cube map's.
  const BUFFER_BINDING = { 0x8892: 0x8894, 0x8893: 0x8895, 0x88eb: 0x88ed, 0x88ec: 0x88ef, 0x8a11: 0x8a28, 0x8f36: 0x8f36, 0x8f37: 0x8f37, 0x8c8e: 0x8c8f };
  const TEXTURE_BINDING = { 0x0de1: 0x8069, 0x806f: 0x806a, 0x8c1a: 0x8c1d, 0x8513: 0x8514 };
  const boundBuffer = (target) => {
    let o = bound.buf.get(target);
    if (o === undefined && BUFFER_BINDING[target]) bound.buf.set(target, (o = qParamGl.call(gl, BUFFER_BINDING[target])));
    return o;
  };
  const boundTexture = (target) => {
    const t = target >= 0x8515 && target <= 0x851a ? 0x8513 : target;
    const k = `${bound.unit}:${t}`;
    let o = bound.tex.get(k);
    if (o === undefined && TEXTURE_BINDING[t]) bound.tex.set(k, (o = qParamGl.call(gl, TEXTURE_BINDING[t])));
    return o;
  };
  // --upload-hashes: each upload's bytes hashed, per GL object and frame (glUploadHashes.mjs, rebuilt here from its
  // source), to tell the uploads that send the frame before's bytes again. The hashing runs inside the calls.
  const kit = uploadKit ? (0, eval)(`(${uploadKit})`)() : null;
  const tally = kit ? kit.createUploadTally(px.frameNumber | 0) : null;
  const uploadSites = new Map(); // object -> { kind, site }: the engine code of its first upload in the window
  let unpackRowLength = kit ? qParamGl.call(gl, 0x0cf2) | 0 : 0; // UNPACK_ROW_LENGTH
  const hashUpload = (name, a, obj, kind, bytes) => {
    const region = kit.uploadRegion(name, a, unpackRowLength, bpp);
    if (region.unhashed === 'alloc') return;
    if (!uploadSites.has(obj)) {
      const limit = Error.stackTraceLimit;
      Error.stackTraceLimit = 40;
      uploadSites.set(obj, { kind, site: kit.callSite(new Error().stack) });
      Error.stackTraceLimit = limit;
    }
    if (region.unhashed) tally.add(obj, px.frameNumber | 0, bytes, NaN, 0);
    else tally.add(obj, px.frameNumber | 0, region.bytes, kit.hashRegion(region), region.dst);
  };
  const wrapped = [];
  const wrap = (name, before, after) => {
    // The descriptor's value: reading proto[name] runs a getter (canvas, drawingBufferWidth) on the prototype and throws.
    const orig = Object.getOwnPropertyDescriptor(proto, name)?.value;
    if (typeof orig !== 'function') return;
    const fn = function (...args) {
      counts[name] = (counts[name] || 0) + 1;
      if (before) before(args);
      const r = orig.apply(this, args);
      if (after) after(args);
      return r;
    };
    gl[name] = fn;
    wrapped.push(name);
  };
  const redo = (name) => {
    redundant[name] = (redundant[name] || 0) + 1;
  };
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (typeof Object.getOwnPropertyDescriptor(proto, name)?.value !== 'function' || name === 'constructor') continue;
    let hook = null;
    // A pass's draws, and its program when the segment drew with the one already bound. A draw with no pass open (the
    // frame drew into the framebuffer bound before the recording, with no bind since) opens one for that framebuffer.
    const segDraw = (n) => {
      // A new Pixi frame starts a new segment on the same framebuffer (no bind in between).
      if (seg && seg.frame !== (px.frameNumber | 0)) {
        const fb = seg.fboObj;
        beginSeg(seg.fbo);
        seg.fboObj = fb;
      }
      if (!seg && timerExt) {
        const fb = bound.fbo.get(0x8ca9) ?? null;
        beginSeg(idOf(fb));
        seg.fboObj = fb;
      }
      if (!seg) return;
      seg.draws++;
      seg.instances += n;
      if (!seg.program && bound.program) {
        seg.program = idOf(bound.program);
        seg.sig = signature(bound.program);
      }
    };
    let after = null;
    // beginDraw's second argument: the draw's count (indices or vertices an instance).
    if (name === 'drawElements') hook = (a) => { draws++; instances++; segDraw(1); beginDraw(1, a[1] | 0); };
    else if (name === 'drawArrays') hook = (a) => { draws++; instances++; segDraw(1); beginDraw(1, a[2] | 0); };
    else if (name === 'drawElementsInstanced') hook = (a) => { draws++; instances += a[4] | 0; segDraw(a[4] | 0); beginDraw(a[4] | 0, a[1] | 0); };
    else if (name === 'drawArraysInstanced') hook = (a) => { draws++; instances += a[3] | 0; segDraw(a[3] | 0); beginDraw(a[3] | 0, a[2] | 0); };
    else if (perDraw && (name === 'clear' || name.startsWith('clearBuffer') || name === 'blitFramebuffer')) hook = () => beginOp(name);
    else if (name === 'getParameter' || name === 'isEnabled') hook = (a) => note(`${name} 0x${(a[0] >>> 0).toString(16)}`, 0);
    else if (name === 'useProgram') {
      hook = (a) => {
        if (bound.program === a[0]) redo(name);
        bound.program = a[0];
        if (seg && !seg.program && a[0]) {
          seg.program = idOf(a[0]);
          seg.sig = signature(a[0]);
        }
      };
    }
    else if (name === 'bindVertexArray') {
      hook = (a) => {
        if (bound.vao === a[0]) redo(name);
        else bound.buf.delete(0x8893); // the index buffer's bind is the vertex array's
        bound.vao = a[0];
      };
    }
    else if (name === 'activeTexture') hook = (a) => { if (bound.unit === a[0]) redo(name); bound.unit = a[0]; };
    else if (name === 'bindTexture') {
      hook = (a) => {
        const k = `${bound.unit}:${a[0]}`;
        if (bound.tex.get(k) === a[1]) {
          redo(name);
          note(`bindTexture again, prog#${idOf(bound.program)} [${signature(bound.program)}]`, 0);
        }
        bound.tex.set(k, a[1]);
      };
    }
    else if (name === 'bindBuffer') hook = (a) => { if (bound.buf.get(a[0]) === a[1]) redo(name); bound.buf.set(a[0], a[1]); };
    else if (name === 'bindFramebuffer') {
      hook = (a) => {
        // FRAMEBUFFER is the one drawn into and the one read.
        const targets = a[0] === 0x8d40 ? [0x8ca9, 0x8ca8] : [a[0]];
        if (targets.every((t) => bound.fbo.get(t) === a[1])) redo(name);
        for (const t of targets) bound.fbo.set(t, a[1]);
        // A new pass where the draw framebuffer changes (FRAMEBUFFER 0x8d40 or DRAW_FRAMEBUFFER 0x8ca9).
        if (timerExt && (a[0] === 0x8d40 || a[0] === 0x8ca9) && (!seg || seg.fboObj !== a[1])) {
          beginSeg(idOf(a[1]));
          seg.fboObj = a[1];
        }
      };
    }
    else if (name === 'bindRenderbuffer') hook = (a) => { if (bound.rbo === a[1]) redo(name); bound.rbo = a[1]; };
    else if (name === 'bufferData') {
      hook = (a) => {
        const b = sentBytes(a[1], a[3], a[4]);
        bytesBuffer += b;
        const o = boundBuffer(a[0]);
        note(`bufferData buffer#${idOf(o)}${glNameOf(o)} target ${a[0]}`, b);
        if (tally) {
          if (o) glSizes.set(o, typeof a[1] === 'number' ? a[1] : b);
          hashUpload(name, a, o, 'buffer', b);
        }
      };
    } else if (name === 'bufferSubData') {
      hook = (a) => {
        const b = sentBytes(a[2], a[3], a[4]);
        bytesBuffer += b;
        const o = boundBuffer(a[0]);
        note(`bufferSubData buffer#${idOf(o)}${glNameOf(o)} target ${a[0]}`, b);
        if (tally) hashUpload(name, a, o, 'buffer', b);
      };
    } else if (name === 'texImage2D' || name === 'texSubImage2D' || name === 'texImage3D' || name === 'texSubImage3D') {
      hook = (a) => {
        // N-216: the region the call names (width x height [x depth] x bytes a texel), not the source view: a call that
        // passes a sub-range of a large view (srcOffset) uploads only its region.
        const view = a.find((x) => x && typeof x.byteLength === 'number');
        const before = bytesTexture;
        const num = (...ix) => ix.every((i) => typeof a[i] === 'number');
        if (name === 'texSubImage2D' && num(4, 5, 6, 7)) bytesTexture += a[4] * a[5] * bpp(a[6], a[7]);
        else if (name === 'texImage2D' && num(3, 4, 6, 7) && a.length >= 9) bytesTexture += view ? a[3] * a[4] * bpp(a[6], a[7]) : 0;
        else if (name === 'texSubImage3D' && num(5, 6, 7, 8, 9)) bytesTexture += a[5] * a[6] * a[7] * bpp(a[8], a[9]);
        else if (name === 'texImage3D' && num(3, 4, 5, 7, 8)) bytesTexture += view ? a[3] * a[4] * a[5] * bpp(a[7], a[8]) : 0;
        else if (view) bytesTexture += view.byteLength;
        else if (a[a.length - 1] && a[a.length - 1].width) bytesTexture += a[a.length - 1].width * a[a.length - 1].height * 4;
        const dims = name === 'texSubImage2D' ? `${a[4]}x${a[5]}` : name === 'texImage2D' ? `${a[3]}x${a[4]}` : '';
        const tex = boundTexture(a[0]);
        const format = { texImage2D: 6, texSubImage2D: 6, texImage3D: 7, texSubImage3D: 8 }[name];
        note(`${name} texture#${idOf(tex)} ${dims} format ${a[format]} type ${a[format + 1]}`, bytesTexture - before);
        if (tally) {
          if (tex && name === 'texImage2D' && a.length >= 9) glSizes.set(tex, dims);
          hashUpload(name, a, tex, 'texture', bytesTexture - before);
        }
      };
    } else if (name.startsWith('compressedTex')) {
      hook = (a) => {
        const b = viewBytes(a.find((x) => x && typeof x.byteLength === 'number'));
        bytesTexture += b;
        note(`${name} texture#${idOf(boundTexture(a[0]))}`, b);
      };
    } else if (name === 'uniform1i' || name === 'uniform1f') {
      hook = (a) => {
        const k = a[0];
        if (k && uniformLast.get(k) === a[1]) {
          redo(name);
          note(`${name} again, prog#${idOf(bound.program)} [${signature(bound.program)}]`, 0);
        }
        uniformLast.set(k, a[1]);
      };
    } else if (['enable', 'disable', 'blendFunc', 'blendFuncSeparate', 'blendEquation', 'blendEquationSeparate', 'depthMask', 'depthFunc', 'colorMask', 'viewport', 'scissor', 'cullFace', 'frontFace', 'clearColor', 'pixelStorei', 'stencilMask', 'stencilFunc', 'stencilOp'].includes(name)) {
      hook = (a) => {
        if (name === 'viewport' && seg && !seg.viewport) seg.viewport = `${a[2]}x${a[3]}`;
        // blendFunc(a, b) is blendFuncSeparate(a, b, a, b): one state, as blendEquation's.
        const key = name === 'enable' || name === 'disable' ? `cap:${a[0]}` : name === 'pixelStorei' ? `${name}:${a[0]}` : name.replace('Separate', '');
        const val = name === 'enable' ? 1 : name === 'disable' ? 0 : name === 'blendFunc' || name === 'blendEquation' ? [...a, ...a].join(',') : a.join(',');
        if (state.get(key) === val) redo(name);
        state.set(key, val);
        if (name === 'pixelStorei' && a[0] === 0x0cf2) unpackRowLength = a[1] | 0;
      };
    }
    const timed = name === 'drawElements' || name === 'drawArrays' || name === 'drawElementsInstanced' || name === 'drawArraysInstanced'
      || name === 'clear' || name.startsWith('clearBuffer') || name === 'blitFramebuffer';
    if (perDraw && timed) after = endDraw;
    wrap(name, hook, after);
  }
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const f0 = px.frameNumber | 0;
  const t0 = performance.now();
  await new Promise((resolve) => setTimeout(resolve, ms));
  const frames = (px.frameNumber | 0) - f0;
  const elapsed = performance.now() - t0;
  for (const name of wrapped) delete gl[name];
  let gpu = null;
  if (timerExt) {
    endSeg();
    for (let t = 0; t < 50 && pending.length; t++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      collect();
    }
    clearInterval(poll);
    // N-243: rates a frame unrounded, with the totals they come from: a layer that draws in fewer than every frame read
    // about +-8 % per draw from a draws-a-frame rounded to 0.1. Only the printed table rounds.
    const perMs = (ns) => ns / 1e6 / Math.max(1, frames);
    const rate = (n) => n / Math.max(1, frames);
    const rows = [...passes.values()].sort((x, y) => y.ns - x.ns).map((p) => ({
      label: p.label, msPerFrame: perMs(p.ns), segmentsPerFrame: rate(p.segments), drawsPerFrame: rate(p.draws),
      instancesPerFrame: rate(p.instances), elementsPerDraw: p.draws > 0 ? p.elements / p.draws : 0, ns: p.ns,
      segments: p.segments, draws: p.draws, instances: p.instances,
    }));
    gpu = { msPerFrame: perMs([...passes.values()].reduce((s, p) => s + p.ns, 0)), disjoint, lost: pending.length, passes: rows, perDraw };
    // gpuDraws: each pass's draws summed (the pass's busy time, without the gaps between its draws).
    if (perDraw) {
      gpu.drawPasses = [...drawPasses.values()].sort((x, y) => y.ns - x.ns).map((p) => ({
        label: p.label, msPerFrame: perMs(p.ns), drawsPerFrame: rate(p.draws), instancesPerFrame: rate(p.instances),
        msPerDraw: p.draws > 0 ? p.ns / 1e6 / p.draws : 0, ns: p.ns, draws: p.draws, instances: p.instances,
      }));
    }
  }
  const per = (v) => Math.round((v / Math.max(1, frames)) * 10) / 10;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, perFrame: per(n), redundantPerFrame: per(redundant[name] || 0) }));
  // --upload-hashes: each object's uploads over the frames compared, labelled from Pixi's records as they are now.
  let uploadHashes = null;
  if (tally) {
    try { refreshGlNames(); } catch { /* ids alone */ }
    const t = tally.finish();
    uploadHashes = {
      framesCompared: t.frames,
      rows: t.rows.map((r) => {
        const o = r.key;
        const { kind, site } = uploadSites.get(o) || { kind: '?', site: '' };
        const size = o ? glSizes.get(o) : undefined;
        const attributes = o ? glAttributes.get(o) : undefined;
        return {
          label: `${kind}#${idOf(o)}`, name: (o && glNames.get(o)) || '', sizeBytes: typeof size === 'number' ? size : 0,
          dims: typeof size === 'string' ? size : '', attributes: attributes ? [...attributes].join(',') : '', site,
          framesUploaded: r.frames, calls: r.calls, bytes: r.bytes, kbPerFrame: r.bytes / 1024 / Math.max(1, frames),
          sameAsFrameBefore: r.samePrev, sameAsOwnLast: r.sameOwn, unread: r.unknown,
        };
      }).sort((x, y) => y.bytes - x.bytes),
    };
  }
  return {
    frames,
    ms: Math.round(elapsed),
    timerQuery: Boolean(timer),
    gpu,
    uploadHashes,
    perFrame: {
      calls: per(Object.values(counts).reduce((s, n) => s + n, 0)),
      draws: per(draws),
      instances: per(instances),
      bytesBuffer: per(bytesBuffer),
      bytesTexture: per(bytesTexture),
      redundant: per(Object.values(redundant).reduce((s, n) => s + n, 0)),
      // N-233: a getParameter of a binding (a texture, buffer, framebuffer, renderbuffer, program, vertex array, sampler
      // or transform feedback object, or the active unit) returns what only Blink holds, so Blink answers it without the
      // GPU process: not a wait. Predator's 11 a frame were all of those.
      syncCalls: per(['readPixels', 'getError', 'finish', 'clientWaitSync', 'getQueryParameter', 'getBufferSubData'].reduce((s, n) => s + (counts[n] || 0), 0)
        + [...detail].reduce((s, [k, d]) => s + (k.startsWith('getParameter 0x') && !new Set([0x8069, 0x806a, 0x8c1d, 0x8514, 0x8ca6,
          0x8caa, 0x8ca7, 0x8b8d, 0x85b5, 0x8894, 0x8895, 0x8a28, 0x88ed, 0x88ef, 0x8f36, 0x8f37, 0x8e25, 0x8919, 0x84e0])
          .has(parseInt(k.slice(15), 16)) ? d.calls : 0), 0)),
    },
    top,
    detail: [...detail]
      .map(([key, d]) => ({ key, perFrame: per(d.calls), kbPerFrame: Math.round((d.bytes / 1024 / Math.max(1, frames)) * 10) / 10 }))
      .sort((x, y) => y.kbPerFrame - x.kbPerFrame || y.perFrame - x.perFrame),
  };
}

/**
 * E-451: the GPU's power state and clocks while `fn` runs, from nvidia-smi every 200 ms where it exists (null else): the
 * share of samples in each pstate and the median graphics clock (MHz) and utilization (%). A paced scene can keep the GPU
 * at its idle clock, where a draw takes several times what it takes at full clock. E-522: the memory clock's median too
 * (memClockMHz), the bandwidth a draw had.
 */
export async function withGpuClocks(fn) {
  let proc = null;
  let text = '';
  try {
    proc = spawn('nvidia-smi', ['--query-gpu=pstate,clocks.gr,utilization.gpu,clocks.mem', '--format=csv,noheader,nounits', '-lms', '200'], { windowsHide: true });
    proc.stdout.on('data', (d) => { text += d; });
    proc.on('error', () => { proc = null; });
  } catch {
    proc = null;
  }
  try {
    const result = await fn();
    return { result, clocks: summariseClocks(text) };
  } finally {
    if (proc) proc.kill();
  }
}

function summariseClocks(text) {
  const rows = text.split(/\r?\n/).map((l) => l.split(',').map((x) => x.trim())).filter((r) => r.length >= 3 && /^P\d+$/.test(r[0]));
  if (!rows.length) return null;
  const median = (xs) => { const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : NaN; };
  const states = {};
  for (const r of rows) states[r[0]] = (states[r[0]] || 0) + 1;
  for (const k of Object.keys(states)) states[k] = Math.round((states[k] / rows.length) * 100);
  return { samples: rows.length, pstates: states, clockMHz: median(rows.map((r) => +r[1])), utilization: median(rows.map((r) => +r[2])),
    memClockMHz: median(rows.map((r) => +r[3])) };
}

/**
 * E-400: in Pixi's worker, each textureId's drawn share of its frame: the trimmed rectangle the sprite programs draw
 * (the texture LUT's trimW x trimH) over the frame's own size (origW x origH, what pre-render's frame sizes hold); null
 * without the LUT.
 */
function trimSharesInWorker() {
  const lut = self.pixiRenderer && self.pixiRenderer.assets && self.pixiRenderer.assets.texLut;
  if (!lut || !lut.length) return null;
  const n = (lut.length / 12) | 0;
  const out = new Array(n);
  for (let t = 0; t < n; t++) {
    const o = lut[t * 12] * lut[t * 12 + 1];
    out[t] = o > 0 ? Math.round(((lut[t * 12 + 8] * lut[t * 12 + 9]) / o) * 1e4) / 1e4 : 1;
  }
  return out;
}

/**
 * E-400: in pre-render's worker, its main queue's quads on the screen by row type (the row's |scale x frame size| x zoom^2
 * over the canvas's pixels; with `trim`, trimSharesInWorker's shares, the trimmed rectangle the programs draw too) and its
 * rows; null where pre-render has no queue or frame sizes.
 */
function queueCoverInWorker(trim) {
  const w = self.preRenderWorker;
  if (!w || !w.renderQueueCount || !w.frameWidth || !w.frameHeight || !(w.canvasWidth > 0) || !(w.canvasHeight > 0)) return null;
  if (trim) self.__e400Trim = Float32Array.from(trim);
  const share = self.__e400Trim || null;
  const n = w.renderQueueCount[0] | 0;
  const zoom = +w._frameCameraZoom;
  if (!(n > 0) || !(zoom > 0)) return null;
  const sx = w.renderQueueScaleX;
  const sy = w.renderQueueScaleY;
  const tex = w.renderQueueTextureId;
  const type = w.renderQueueType;
  const fw = w.frameWidth;
  const fh = w.frameHeight;
  const area = new Float64Array(8);
  const trimmed = new Float64Array(8);
  const rows = new Float64Array(8);
  for (let i = 0; i < n; i++) {
    const t = type ? Math.min(7, type[i]) : 0;
    const id = tex[i];
    if (id >= fw.length) continue;
    const a = Math.abs(sx[i] * fw[id]) * Math.abs(sy[i] * fh[id]);
    area[t] += a;
    trimmed[t] += share && id < share.length ? a * share[id] : a;
    rows[t]++;
  }
  const screen = w.canvasWidth * w.canvasHeight;
  const k = (zoom * zoom) / screen;
  return {
    rows: Array.from(rows), cover: Array.from(area, (a) => a * k), drawn: Array.from(trimmed, (a) => a * k), zoom,
    canvas: [w.canvasWidth, w.canvasHeight],
  };
}

/**
 * E-400: queueCoverInWorker every 100 ms in pre-render's worker until `done()` says stop; the samples' means: `cover`, the
 * frames' quads, and `drawn`, their trimmed rectangles (what the sprite programs draw, from Pixi's texture LUT).
 */
async function sampleQueueCover(page, done) {
  const pre = page.workers().find((w) => w.url().includes('preRenderWorker'));
  const pixi = page.workers().find((w) => w.url().includes('pixiWorker'));
  if (!pre) return null;
  const trim = pixi ? await pixi.evaluate(trimSharesInWorker).catch(() => null) : null;
  const samples = [];
  let first = true;
  while (!done()) {
    const s = await pre.evaluate(queueCoverInWorker, first ? trim : null).catch(() => null);
    first = false;
    if (s) samples.push(s);
    await page.waitForTimeout(100);
  }
  if (!samples.length) return null;
  const NAMES = ['sprite', 'particle', 'decoration', 'glow', 'bullet', 'trail', 'type6', 'type7'];
  const mean = (k, t) => samples.reduce((a, s) => a + s[k][t], 0) / samples.length;
  const byType = {};
  for (let t = 0; t < 8; t++) {
    const rows = mean('rows', t);
    if (rows > 0) byType[NAMES[t]] = { rows: Math.round(rows), cover: +mean('cover', t).toFixed(3), drawn: +mean('drawn', t).toFixed(3) };
  }
  const total = (k) => +Object.values(byType).reduce((a, x) => a + x[k], 0).toFixed(3);
  return {
    samples: samples.length, zoom: +(samples.reduce((a, s) => a + s.zoom, 0) / samples.length).toFixed(4), canvas: samples[0].canvas,
    cover: total('cover'), drawn: trim ? total('drawn') : null, byType,
  };
}

/**
 * The bench page (sources, not the bundle) on `opts.scene` (`sceneExport`, `query`, `width` x `height`) in a new page of
 * `browser`, served on `port`, run for `opts.warmupMs`: the page and its Pixi worker (angleHlslDump.mjs opens it too).
 */
export async function openBenchScene(browser, port, opts) {
  const page = await browser.newPage({ viewport: { width: opts.width ?? 1280, height: opts.height ?? 720 } });
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.goto(`http://127.0.0.1:${port}/tests/bench/integratedWorkerBenchmark.html?src=1${opts.query ? `&${opts.query}` : ''}`);
  await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__));
  await page.evaluate(({ m, e }) => window.__WEED_BENCHMARK__.prepare({ warmupMs: 600000, durationMs: 600000, sampleIntervalMs: 1000,
    sceneModule: m, sceneExport: e, collectDetailedStats: false, collectGpuStats: false }), { m: opts.scene, e: opts.sceneExport });
  await page.waitForTimeout(opts.warmupMs);
  const worker = page.workers().find((w) => w.url().includes('pixiWorker'));
  if (!worker) throw new Error('no Pixi worker');
  return { page, worker };
}

export async function recordGlFrames(opts) {
  const server = await createStaticBenchmarkServer(repoRoot);
  const browser = await chromium.launch({ headless: false, channel: opts.channel ?? 'chrome', args: ['--mute-audio', ...benchWindowArgs()] });
  try {
    const { page, worker } = await openBenchScene(browser, server.port, opts);
    // E-400: the queue's cover sampled through the window, beside the recording.
    let recording = true;
    const cover = opts.overdraw ? sampleQueueCover(page, () => !recording) : null;
    const { result, clocks } = await withGpuClocks(() => worker.evaluate(recordInWorker,
      { ms: opts.recordMs, gpuPasses: !!opts.gpuPasses, gpuDraws: !!opts.gpuDraws, probeScissor: opts.probeScissor || null,
        uploadKit: opts.uploadHashes ? uploadHashKit.toString() : null }))
      .finally(() => { recording = false; });
    if (result && !result.error) result.gpuClocks = clocks;
    if (result && !result.error && cover) result.queueCover = await cover;
    await rememberBenchWindow(page);
    return result;
  } finally {
    await browser.close();
    await server.close?.();
  }
}

/** `--viewport WxH` (default 1280x720): the page's size, so the canvas's (runIntegratedWorkerBenchmark draws 1920x1080). */
export function viewportArg(v) {
  const m = typeof v === 'string' ? /^(\d+)x(\d+)$/.exec(v) : null;
  return m ? { width: Number(m[1]), height: Number(m[2]) } : {};
}

async function main() {
  const args = parseArgs();
  if (!args.scene || !args['scene-export']) {
    console.error('usage: glFrameRecorder.mjs --scene <module> --scene-export <Class> [--query k=v] [--warmup-ms N] [--record-ms N] ' +
      '[--gpu-passes | --gpu-draws [--probe-scissor re]] [--upload-hashes] [--overdraw] [--output file] [--viewport WxH] ' +
      '[--channel chrome|chromium]\n  --upload-hashes: per buffer and texture, whether each frame uploads the bytes of the frame before ' +
      '(the hashing runs inside the calls: that run\'s GPU times and speed are not a measurement)');
    process.exit(2);
  }
  const r = await recordGlFrames({
    scene: String(args.scene),
    sceneExport: String(args['scene-export']),
    channel: typeof args.channel === 'string' ? args.channel : 'chrome',
    query: typeof args.query === 'string' ? args.query.replace(/^\?/, '') : '',
    warmupMs: Number(args['warmup-ms'] ?? 12000),
    recordMs: Number(args['record-ms'] ?? 3000),
    gpuPasses: !!args['gpu-passes'],
    gpuDraws: !!args['gpu-draws'],
    probeScissor: typeof args['probe-scissor'] === 'string' ? args['probe-scissor'] : null,
    uploadHashes: !!args['upload-hashes'],
    overdraw: !!args.overdraw,
    ...viewportArg(args.viewport),
  });
  if (r.error) {
    console.error(r.error);
    process.exit(1);
  }
  const p = r.perFrame;
  console.log(`${r.frames} frames in ${r.ms} ms; per frame: ${p.calls} GL calls, ${p.draws} draws (${p.instances} instances), ` +
    `${p.redundant} redundant, ${(p.bytesBuffer / 1024).toFixed(1)} KB buffers, ${(p.bytesTexture / 1024).toFixed(1)} KB textures, ` +
    `${p.syncCalls} calls that can wait for the GPU (binding queries left out, N-233); timer queries: ${r.timerQuery ? 'yes' : 'no'}`);
  for (const row of r.top.slice(0, 30)) console.log(`  ${String(row.perFrame).padStart(7)}  ${row.name}${row.redundantPerFrame ? `  (${row.redundantPerFrame} redundant)` : ''}`);
  console.log('uploads and queries, per frame:');
  for (const row of r.detail.slice(0, 20)) console.log(`  ${String(row.perFrame).padStart(6)} calls ${String(row.kbPerFrame).padStart(7)} KB  ${row.key}`);
  if (r.uploadHashes) for (const line of formatUploadHashes(r.uploadHashes)) console.log(line);
  if (r.gpu?.perDraw) {
    console.log(`GPU time in draws (a timer query per draw, ${r.gpu.disjoint} disjoint, ${r.gpu.lost} unread): ${r.gpu.msPerFrame.toFixed(3)} ms a frame; by pass:`);
    for (const row of r.gpu.drawPasses.slice(0, 20)) {
      console.log(`  ${row.msPerFrame.toFixed(3).padStart(7)} ms  ${row.drawsPerFrame.toFixed(1).padStart(5)} draws ${String(Math.round(row.instancesPerFrame)).padStart(7)} inst  ${row.label}`);
    }
    console.log('the costliest draws:');
    for (const row of r.gpu.passes.slice(0, 30)) {
      console.log(`  ${row.msPerFrame.toFixed(3).padStart(7)} ms  x${row.segmentsPerFrame.toFixed(1).padStart(4)} ${String(Math.round(row.instancesPerFrame)).padStart(7)} inst ` +
        `${String(Math.round(row.elementsPerDraw)).padStart(8)} el  ${row.label}`);
    }
  } else if (r.gpu) {
    console.log(`GPU time by pass (timer queries, ${r.gpu.disjoint} disjoint, ${r.gpu.lost} unread): ${r.gpu.msPerFrame.toFixed(3)} ms a frame`);
    for (const row of r.gpu.passes.slice(0, 30)) {
      console.log(`  ${row.msPerFrame.toFixed(3).padStart(7)} ms  x${row.segmentsPerFrame.toFixed(1).padStart(4)}  ${row.drawsPerFrame.toFixed(1).padStart(5)} draws ` +
        `${String(Math.round(row.instancesPerFrame)).padStart(7)} inst  ${row.label}`);
    }
  } else if (args['gpu-passes'] || args['gpu-draws']) console.log('GPU time: no EXT_disjoint_timer_query_webgl2 in this context');
  if (r.gpuClocks) {
    const c = r.gpuClocks;
    console.log(`GPU clocks in the window (nvidia-smi, ${c.samples} samples): ${Object.entries(c.pstates).map(([k, v]) => `${k} ${v} %`).join(', ')}; ` +
      `median ${c.clockMHz} MHz, ${c.utilization} % busy${Number.isFinite(c.memClockMHz) ? `, memory ${c.memClockMHz} MHz` : ''}`);
  }
  if (r.queueCover) {
    const c = r.queueCover;
    console.log(`queue cover (${c.samples} samples, zoom ${c.zoom}, canvas ${c.canvas.join(' x ')}): ${c.cover} screens of frames' quads` +
      `${c.drawn !== null ? `, ${c.drawn} of their trimmed rectangles (drawn)` : ''}; ` +
      Object.entries(c.byType).map(([k, v]) => `${k} ${v.cover}${c.drawn !== null ? ` / ${v.drawn}` : ''} (${v.rows} rows)`).join(', '));
  }
  if (args.output) fs.writeFileSync(String(args.output), JSON.stringify(r, null, 1));
}

if (isCli(import.meta.url)) await main();
