#!/usr/bin/env node
/**
 * E-203: the decorations' sway in GLSL and WGSL (src/render/decorationGpuSway.js DECO_SWAY_GLSL, DECO_SWAY_WGSL) against
 * its JS form (decoSwayFacing), on a GPU: random copy rows of every mode and both clock bases, their facing worked out by
 * a WebGL2 vertex shader (transform feedback) and a WebGPU compute shader, compared with the JS's. Prints the largest
 * difference of each; exits 1 past TOLERANCE (a GPU's sine is a few float steps from Math.sin, more on large angles).
 *
 *   node tests/bench/decoSwayParity.mjs [--channel chrome|chromium] [--rows 65536]
 *
 * --channel chrome (default): the installed Chrome (the GTX 1650 on this PC); chromium: Playwright's (the Radeon).
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
/** Radians of facing (a unit pair's components, or a shear) the GPU may differ by. */
const TOLERANCE = 2e-4;

function parseCli(argv) {
  const o = { channel: 'chrome', rows: 65536 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--channel') o.channel = argv[++i];
    else if (argv[i] === '--rows') o.rows = Number(argv[++i]);
    else throw new Error(`decoSwayParity: unknown argument ${argv[i]}`);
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
