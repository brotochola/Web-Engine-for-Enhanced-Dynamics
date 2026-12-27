#!/usr/bin/env node
/**
 * E-203: the decorations' sway in GLSL and WGSL (src/render/decorationGpuSway.js DECO_SWAY_GLSL, DECO_SWAY_WGSL) against
 * its JS form (decoSwayFacing), on a GPU: random copy rows of every mode and both clock bases, their facing worked out by
 * a WebGL2 vertex shader (transform feedback) and a WebGPU compute shader, compared with the JS's. Prints the largest
 * difference of each; exits 1 past TOLERANCE (a GPU's sine is a few float steps from Math.sin, more on large angles).
 *
 * DX-GPUDECO: then the whole pose (DECO_POSE_GLSL, DECO_POSE_WGSL weedDecoPose) against its JS form (decoAttachedPose)
 * from a copy laid out by DecorationCopy (src/render/decorationCopy.js): world rows and rows attached to parents that are
 * turned, flipped and scaled (uniform and not), every sway mode, turned or not with the parent, shear markers. The
 * WebGL2 program reads the copy as the RGBA32UI texture the renderer binds (uDecoCopy), the WebGPU one as the storage
 * buffer at group 2, binding DECO_COPY_BINDING. Prints the largest difference of the place (px), the facing and the words
 * passed through (lift, foot, scale: none expected); exits 1 past ATTACHED_TOLERANCE.
 *
 *   node tests/bench/decoSwayParity.mjs [--channel chrome|chromium] [--rows 65536] [--entities 4096]
 *
 * --channel chrome (default): the installed Chrome (the GTX 1650 on this PC); chromium: Playwright's (the Radeon).
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { refuseOption } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
/** Radians of facing (a unit pair's components, or a shear) the GPU may differ by. */
const TOLERANCE = 2e-4;
/**
 * DX-GPUDECO: the attached pose's: the place within 2 float steps at |x| below 32 768 px (a GPU may fuse a multiply and
 * an add the JS rounds apart), the facing within the sway's, the lift, foot and scale exact (read from the parent's words).
 */
const ATTACHED_TOLERANCE = { place: 1 / 256, facing: 2e-4, passed: 0 };

function parseCli(argv) {
  const o = { channel: 'chrome', rows: 65536, entities: 4096 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--channel') o.channel = argv[++i];
    else if (argv[i] === '--rows') o.rows = Number(argv[++i]);
    else if (argv[i] === '--entities') o.entities = Number(argv[++i]);
    else refuseOption(argv[i]);
  }
  return o;
}

/** In the page: the rows, the JS's facings, and each backend's. */
async function inPage({ rows }) {
  const m = await import('/src/render/decorationGpuSway.js');
  const W = m.DECO_COPY_WORDS;
  const u = new Uint32Array(rows * W);
  const f = new Float32Array(u.buffer);
  let a = 0x203;
  const r = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const clocks = new Float32Array(2);
  m.decoSwayClocks(3.6e6 + 12345.678, 3.6e6 - 200000, 3.6e6, clocks);
  for (let i = 0; i < rows; i++) {
    const o = i * W;
    const ang = r() * 6.283;
    const mode = i & 3;
    const rate = m.decoSwayRate(0.5 + r() * 3);
    f[o + m.DECO_COPY.X] = r() * 1e4;
    f[o + m.DECO_COPY.Y] = r() * 1e4;
    f[o + m.DECO_COPY.C] = Math.cos(ang);
    f[o + m.DECO_COPY.S] = Math.sin(ang);
    f[o + m.DECO_COPY.AMP] = 0.01 + r() * 0.3;
    f[o + m.DECO_COPY.RATE] = rate;
    f[o + m.DECO_COPY.PHASE] = mode === 2 ? clocks[i & 4 ? 1 : 0] - r() * 3000 : m.decoSwayPhase(i, rate, 3.6e6);
    u[o + m.DECO_COPY.FLAGS] = mode | (i & 4 ? m.DECO_SWAY_BASE_BIT : 0);
  }
  const want = new Float32Array(rows * 2);
  const out = [0, 0];
  for (let i = 0; i < rows; i++) {
    m.decoSwayFacing(f, u, i * W, clocks[0], clocks[1], out);
    want[2 * i] = out[0];
    want[2 * i + 1] = out[1];
  }
  const worst = (got) => {
    let w = 0;
    for (let i = 0; i < got.length; i++) w = Math.max(w, Math.abs(got[i] - want[i]));
    return w;
  };
  const result = { rows };

  // WebGL2: one point a row, the facing out by transform feedback.
  {
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
    const vs = `#version 300 es
precision highp float;
precision highp int;
in uvec4 aP;
in uvec4 aW;
uniform vec2 uClocks;
out vec2 vOut;
${m.DECO_SWAY_GLSL}
void main() { vOut = weedDecoSway(uintBitsToFloat(aP), aW, uClocks); gl_Position = vec4(0.0); }`;
    const fs = '#version 300 es\nprecision highp float;\nout vec4 c;\nvoid main() { c = vec4(0.0); }';
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.transformFeedbackVaryings(p, ['vOut'], gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    gl.useProgram(p);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, u, gl.STATIC_DRAW);
    const lp = gl.getAttribLocation(p, 'aP');
    const lw = gl.getAttribLocation(p, 'aW');
    gl.enableVertexAttribArray(lp);
    gl.vertexAttribIPointer(lp, 4, gl.UNSIGNED_INT, W * 4, 0);
    gl.enableVertexAttribArray(lw);
    gl.vertexAttribIPointer(lw, 4, gl.UNSIGNED_INT, W * 4, 16);
    gl.uniform2f(gl.getUniformLocation(p, 'uClocks'), clocks[0], clocks[1]);
    const tf = gl.createBuffer();
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, tf);
    gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, rows * 8, gl.STREAM_READ);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, tf);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, rows);
    gl.endTransformFeedback();
    const got = new Float32Array(rows * 2);
    gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, got);
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    result.webgl = { renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '?', worst: worst(got) };
  }

  // WebGPU: a compute shader, one invocation a row.
  if (navigator.gpu) {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    const device = await adapter.requestDevice();
    const code = `${m.DECO_SWAY_WGSL}
@group(0) @binding(0) var<storage, read> rowsIn: array<vec4<u32>>;
@group(0) @binding(1) var<storage, read_write> outF: array<vec2<f32>>;
@group(0) @binding(2) var<uniform> clocks: vec4<f32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= arrayLength(&outF)) { return; }
  outF[i] = weedDecoSway(bitcast<vec4<f32>>(rowsIn[2u * i]), rowsIn[2u * i + 1u], clocks.xy);
}`;
    const module = device.createShaderModule({ code });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((x) => x.type === 'error');
    if (errors.length) throw new Error(errors.map((x) => x.message).join('\n'));
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    const mk = (size, usage, data) => {
      const b = device.createBuffer({ size, usage, mappedAtCreation: !!data });
      if (data) {
        new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        b.unmap();
      }
      return b;
    };
    const rowsBuf = mk(u.byteLength, GPUBufferUsage.STORAGE, u);
    const outBuf = mk(rows * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    const uni = mk(16, GPUBufferUsage.UNIFORM, new Float32Array([clocks[0], clocks[1], 0, 0]));
    const read = mk(rows * 8, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: rowsBuf } }, { binding: 1, resource: { buffer: outBuf } }, { binding: 2, resource: { buffer: uni } }],
    });
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(Math.ceil(rows / 64));
    pass.end();
    enc.copyBufferToBuffer(outBuf, 0, read, 0, rows * 8);
    device.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const got = new Float32Array(read.getMappedRange().slice(0));
    const ai = adapter.info || {};
    result.webgpu = { renderer: `${ai.vendor || ''} ${ai.architecture || ''} ${ai.description || ''}`.trim(), worst: worst(got) };
    for (const b of [rowsBuf, outBuf, uni, read]) b.destroy();
    device.destroy();
  }
  return result;
}

/**
 * DX-GPUDECO, in the page: a copy of `rows` slots and `entities` parents (DecorationCopy's layout and writeParent),
 * the JS's pose of every slot (decoAttachedPose: x, y, c, s, lift, foot, scaleX, scaleY) and each backend's weedDecoPose.
 */
async function attachedInPage({ rows, entities }) {
  const m = await import('/src/render/decorationGpuSway.js');
  const { DecorationCopy, DECO_COPY_TEX_WIDTH } = await import('/src/render/decorationCopy.js');
  const { SWAY_IMPULSE, SWAY_LOOP, SWAY_LOOP_SKEW, SWAY_OFF } = await import('/src/util/decorationSway.js');
  let a = 0x6dec0;
  const r = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const copy = new DecorationCopy(rows, entities);
  const { u, f } = copy;
  const base0 = 3.6e6 - 200000;
  const base1 = 3.6e6;
  const clocks = new Float32Array(2);
  m.decoSwayClocks(3.6e6 + 12345.678, base0, base1, clocks);
  f[m.DECO_HEAD.CLOCK0] = clocks[0];
  f[m.DECO_HEAD.CLOCK1] = clocks[1];
  f[m.DECO_HEAD.FADE] = 1;
  // The parents: placed up to 20 000 px out, turned; a scale of every kind (a flip its sign).
  const scales = [[1, 1], [-1, 1], [1, -1], [-1, -1], [0.66, 0.55], [-0.66, 0.55], [2.5, 2.5], [0.4, -1.7]];
  for (let e = 0; e < entities; e++) {
    const ang = r() * 6.283;
    const [sx, sy] = e % 9 === 8 ? [0.3 + r() * 2, 0.3 + r() * 2] : scales[e % 9];
    copy.writeParent(e, r() * 4e4 - 2e4, r() * 4e4 - 2e4, Math.cos(ang), Math.sin(ang), r() * 60, r() * 4e4 - 2e4, sx, sy);
  }
  const modes = [SWAY_OFF, SWAY_LOOP, SWAY_IMPULSE, SWAY_LOOP_SKEW];
  for (let i = 0; i < rows; i++) {
    const o = copy.rowAt(i);
    const kind = i % 6; // 0: a world row; 1 to 4: attached, sway mode kind - 1; 5: attached, sheared (a shear marker)
    const mode = kind === 0 ? modes[(i >> 3) & 3] : kind === 5 ? SWAY_OFF : modes[kind - 1];
    const ang = r() * 6.283;
    const rate = m.decoSwayRate(0.5 + r() * 3);
    const which = i & 64 ? 1 : 0;
    f[o + m.DECO_COPY.X] = kind === 0 ? r() * 4e4 - 2e4 : r() * 800 - 400;
    f[o + m.DECO_COPY.Y] = kind === 0 ? r() * 4e4 - 2e4 : r() * 800 - 400;
    f[o + m.DECO_COPY.C] = kind === 5 ? 1.01 + r() * 0.98 : Math.cos(ang);
    f[o + m.DECO_COPY.S] = kind === 5 ? r() * 1.6 - 0.8 : Math.sin(ang);
    f[o + m.DECO_COPY.AMP] = 0.01 + r() * 0.3;
    f[o + m.DECO_COPY.RATE] = rate;
    f[o + m.DECO_COPY.PHASE] = mode === SWAY_IMPULSE ? clocks[which] - r() * 3000 : m.decoSwayPhase(i, rate, which ? base1 : base0);
    let flags = mode | (which ? m.DECO_SWAY_BASE_BIT : 0);
    if (kind !== 0) {
      flags |= m.DECO_ATTACHED | (kind !== 5 && (i & 8) !== 0 ? m.DECO_INHERIT : 0);
      const at = copy.attachWordAt(i);
      u[at + m.DECO_ATTACH.PARENT] = ((r() * entities) | 0) + 1;
      f[at + m.DECO_ATTACH.OFFSET_X] = r() * 120 - 60;
      f[at + m.DECO_ATTACH.OFFSET_Y] = r() * 120 - 60;
    }
    u[o + m.DECO_COPY.FLAGS] = flags;
  }
  const want = new Float32Array(rows * 8);
  const pose = new Float64Array(8);
  for (let i = 0; i < rows; i++) want.set(m.decoAttachedPose(u, f, i, clocks, pose), i * 8);
  /** The largest difference of the place, the facing and the passed words over every slot (a NaN stays: past any). */
  const worst = (got) => {
    const w = { place: 0, facing: 0, passed: 0 };
    for (let i = 0; i < rows; i++) {
      for (let k = 0; k < 8; k++) {
        const d = Math.abs(got[i * 8 + k] - want[i * 8 + k]);
        const key = k < 2 ? 'place' : k < 4 ? 'facing' : 'passed';
        if (Number.isNaN(d) || d > w[key]) w[key] = Number.isNaN(w[key]) ? w[key] : d;
      }
    }
    return w;
  };
  const result = { rows, entities, attached: rows - Math.ceil(rows / 6) };

  // WebGL2: one point a slot, its pose out by transform feedback, the copy an RGBA32UI texture.
  {
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
    const vs = `#version 300 es
precision highp float;
precision highp int;
out vec4 vA;
out vec4 vB;
${m.DECO_POSE_GLSL}
void main() {
  vec2 xy;
  vec2 rot;
  float fade;
  float lift;
  float foot;
  vec2 scale;
  bool onParent;
  weedDecoPose(uint(gl_VertexID), xy, rot, fade, lift, foot, scale, onParent);
  vA = vec4(xy, rot);
  vB = vec4(lift, foot, scale);
  gl_Position = vec4(0.0);
}`;
    const fs = '#version 300 es\nprecision highp float;\nout vec4 c;\nvoid main() { c = vec4(0.0); }';
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.transformFeedbackVaryings(p, ['vA', 'vB'], gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    gl.useProgram(p);
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, DECO_COPY_TEX_WIDTH, copy.texRows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, u);
    gl.uniform1i(gl.getUniformLocation(p, 'uDecoCopy'), 0);
    const tf = gl.createBuffer();
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, tf);
    gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, rows * 32, gl.STREAM_READ);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, tf);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, rows);
    gl.endTransformFeedback();
    const got = new Float32Array(rows * 8);
    gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, got);
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    result.webgl = { renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '?', worst: worst(got) };
    gl.deleteTexture(tex);
    gl.deleteBuffer(tf);
  }

  // WebGPU: a compute shader, one invocation a slot; the copy the storage buffer weedDecoPose binds (group 2).
  if (navigator.gpu) {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    const device = await adapter.requestDevice();
    const code = `${m.DECO_POSE_WGSL}
@group(0) @binding(0) var<storage, read_write> outF: array<vec4<f32>>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (2u * i >= arrayLength(&outF)) { return; }
  let d = weedDecoPose(i);
  outF[2u * i] = vec4<f32>(d.xy, d.rot);
  outF[2u * i + 1u] = vec4<f32>(d.lift, d.foot, d.scale);
}`;
    const module = device.createShaderModule({ code });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((x) => x.type === 'error');
    if (errors.length) throw new Error(errors.map((x) => x.message).join('\n'));
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    const mk = (size, usage, data) => {
      const b = device.createBuffer({ size, usage, mappedAtCreation: !!data });
      if (data) {
        new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        b.unmap();
      }
      return b;
    };
    const copyBuf = mk(u.byteLength, GPUBufferUsage.STORAGE, u);
    const outBuf = mk(rows * 32, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    const read = mk(rows * 32, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    const out = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: outBuf } }] });
    // The auto layout's group 1 holds nothing; every group up to 2 is set.
    const none = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [] });
    const decoCopy = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(2),
      entries: [{ binding: m.DECO_COPY_BINDING, resource: { buffer: copyBuf } }],
    });
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, out);
    pass.setBindGroup(1, none);
    pass.setBindGroup(2, decoCopy);
    pass.dispatchWorkgroups(Math.ceil(rows / 64));
    pass.end();
    enc.copyBufferToBuffer(outBuf, 0, read, 0, rows * 32);
    device.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const got = new Float32Array(read.getMappedRange().slice(0));
    const ai = adapter.info || {};
    result.webgpu = { renderer: `${ai.vendor || ''} ${ai.architecture || ''} ${ai.description || ''}`.trim(), worst: worst(got) };
    for (const b of [copyBuf, outBuf, read]) b.destroy();
    device.destroy();
  }
  return result;
}

async function main() {
  const o = parseCli(process.argv.slice(2));
  const server = await createStaticBenchmarkServer(repoRoot);
  const args = ['--mute-audio', '--enable-unsafe-webgpu'];
  if (os.platform() === 'win32') args.push('--disable-features=CalculateNativeWinOcclusion');
  const browser = await chromium.launch({ channel: o.channel, headless: false, args });
  let bad = false;
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/decoGpuDraw.html#idle`);
    const r = await page.evaluate(inPage, { rows: o.rows });
    console.log(`${o.channel}: ${r.rows} rows`);
    for (const k of ['webgl', 'webgpu']) {
      if (!r[k]) {
        console.log(`  ${k}: not available`);
        continue;
      }
      const ok = r[k].worst <= TOLERANCE;
      bad ||= !ok;
      console.log(`  ${k} (${r[k].renderer}): largest difference from the JS ${r[k].worst.toExponential(2)} ${ok ? 'ok' : `PAST ${TOLERANCE}`}`);
    }
    const at = await page.evaluate(attachedInPage, { rows: o.rows, entities: o.entities });
    console.log(`  DX-GPUDECO weedDecoPose: ${at.rows} slots (${at.attached} attached), ${at.entities} parents`);
    for (const k of ['webgl', 'webgpu']) {
      if (!at[k]) {
        console.log(`    ${k}: not available`);
        continue;
      }
      const w = at[k].worst;
      const past = Object.keys(ATTACHED_TOLERANCE).filter((key) => !(w[key] <= ATTACHED_TOLERANCE[key]));
      bad ||= past.length > 0;
      console.log(`    ${k} (${at[k].renderer}): place ${w.place.toExponential(2)} px, facing ${w.facing.toExponential(2)}, ` +
        `lift/foot/scale ${w.passed.toExponential(2)} ${past.length ? `PAST ${past.map((key) => `${key} ${ATTACHED_TOLERANCE[key]}`).join(', ')}` : 'ok'}`);
    }
  } finally {
    await browser.close();
    await server.close?.();
  }
  if (bad) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
