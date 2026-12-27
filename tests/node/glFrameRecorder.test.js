// glFrameRecorder.mjs's worker side on a WebGL that draws nothing and whose GPU takes a known time per draw: what a frame binds
// again, sends and draws, and how long each pass took, against calls made here.
import assert from 'node:assert/strict';
import test from 'node:test';

import { recordInWorker } from '../bench/glFrameRecorder.mjs';

const GL = {
  ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, FRAMEBUFFER: 0x8d40, DRAW_FRAMEBUFFER: 0x8ca9, READ_FRAMEBUFFER: 0x8ca8,
  TEXTURE_2D: 0x0de1, STATIC_DRAW: 0x88e4, CURRENT_PROGRAM: 0x8b8d, ACTIVE_TEXTURE: 0x84e0, DRAW_FRAMEBUFFER_BINDING: 0x8ca6,
  ACTIVE_UNIFORMS: 0x8b86, QUERY_RESULT: 0x8866, QUERY_RESULT_AVAILABLE: 0x8867, SCISSOR_TEST: 0x0c11, SCISSOR_BOX: 0x0c10,
  RGBA: 6408, UNSIGNED_BYTE: 5121,
};
const TIMER = { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb };
const DRAW_NS = 1e6;

let gpuNs = 0;
/** Whether the GPU says its clock jumped since it was last asked. */
let disjoint = false;
const nothing = () => {};
class FakeWebGl {
  getExtension(name) { return name === 'EXT_disjoint_timer_query_webgl2' ? TIMER : null; }
  getParameter(p) {
    if (p !== TIMER.GPU_DISJOINT_EXT) return null;
    const was = disjoint;
    disjoint = false; // asking clears it, as the extension says
    return was;
  }
  createQuery() { return { ns: 0 }; }
  beginQuery(_, q) { this.open = { q, from: gpuNs }; }
  endQuery() { this.open.q.ns = gpuNs - this.open.from; }
  getQueryParameter(q, p) { return p === GL.QUERY_RESULT_AVAILABLE ? true : q.ns; }
  getProgramParameter() { return 0; }
  getActiveUniform() { return null; }
  isEnabled() { return false; }
  drawElementsInstanced() { gpuNs += DRAW_NS; }
  drawArrays() { gpuNs += DRAW_NS; }
}
for (const name of ['useProgram', 'bindVertexArray', 'bindBuffer', 'bindFramebuffer', 'bindTexture', 'activeTexture', 'blendFunc', 'blendFuncSeparate',
  'blendEquation', 'blendEquationSeparate', 'enable', 'disable', 'scissor', 'viewport', 'bufferData', 'bufferSubData', 'texSubImage2D', 'texSubImage3D',
  'compressedTexSubImage2D']) FakeWebGl.prototype[name] = nothing;
Object.assign(FakeWebGl.prototype, GL);

/** What the recorder says of `frames` calls of `frame(gl)`. */
async function record(frame, { frames = 2, ...opts } = {}) {
  const gl = new FakeWebGl();
  const px = { frameNumber: 0, pixiApp: { renderer: { gl, uid: 1 } } };
  globalThis.self = { pixiRenderer: px };
  const done = recordInWorker({ ms: 40, ...opts });
  for (let f = 0; f < frames; f++) {
    frame(gl, f);
    px.frameNumber++;
  }
  const r = await done;
  assert.equal(r.error, undefined);
  assert.equal(r.frames, frames);
  return r;
}
const called = (r, name) => r.top.find((t) => t.name === name) ?? { perFrame: 0, redundantPerFrame: 0 };

test('a bind of what is bound already is redundant, and no other', async () => {
  const [va, vb, index, a, b] = [{}, {}, {}, {}, {}];
  const r = await record((gl) => {
    // The index buffer's bind belongs to the vertex array.
    gl.bindVertexArray(va);
    gl.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, index);
    gl.bindVertexArray(vb);
    gl.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, index);
    gl.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, index); // again
    // FRAMEBUFFER is the one drawn into and the one read.
    gl.bindFramebuffer(GL.FRAMEBUFFER, a);
    gl.bindFramebuffer(GL.DRAW_FRAMEBUFFER, b);
    gl.bindFramebuffer(GL.FRAMEBUFFER, a);
    gl.bindFramebuffer(GL.READ_FRAMEBUFFER, a); // again
    gl.bindFramebuffer(GL.FRAMEBUFFER, b);
    // Both forms set one state.
    gl.blendFunc(1, 771);
    gl.blendFuncSeparate(770, 771, 1, 771);
    gl.blendFunc(1, 771);
    gl.blendFuncSeparate(1, 771, 1, 771); // again
    gl.blendFunc(0, 1);
  });
  assert.equal(called(r, 'bindBuffer').redundantPerFrame, 1);
  assert.equal(called(r, 'bindFramebuffer').redundantPerFrame, 1);
  assert.equal(called(r, 'blendFunc').redundantPerFrame, 0);
  assert.equal(called(r, 'blendFuncSeparate').redundantPerFrame, 1);
});

test('the bytes a frame sends, not those it only makes room for', async () => {
  const r = await record((gl) => {
    gl.bindBuffer(GL.ARRAY_BUFFER, {});
    gl.bufferData(GL.ARRAY_BUFFER, 1 << 20, GL.STATIC_DRAW); // room
    gl.bufferData(GL.ARRAY_BUFFER, new Uint8Array(100), GL.STATIC_DRAW);
    gl.bufferData(GL.ARRAY_BUFFER, new Float32Array(100), GL.STATIC_DRAW, 10, 20); // 80
    gl.bufferSubData(GL.ARRAY_BUFFER, 0, new Float32Array(100), 90); // from its 90th: 40
    gl.bufferSubData(GL.ARRAY_BUFFER, 0, new Float32Array(100), 10, 20); // 80
    gl.texSubImage2D(GL.TEXTURE_2D, 0, 0, 0, 4, 2, GL.RGBA, GL.UNSIGNED_BYTE, new Uint8Array(1000), 8); // 32 of a larger view
    gl.compressedTexSubImage2D(GL.TEXTURE_2D, 0, 0, 0, 8, 8, 0x8e8c, new Uint8Array(64));
  });
  assert.equal(r.perFrame.bytesBuffer, 300);
  assert.equal(r.perFrame.bytesTexture, 96);
});

test('draws, their instances and each pass\'s time', async () => {
  const [near, far] = [{}, {}];
  const frame = (gl) => {
    gl.bindFramebuffer(GL.FRAMEBUFFER, near);
    gl.viewport(0, 0, 64, 64);
    gl.drawElementsInstanced(4, 6, 0, 0, 7);
    gl.drawArrays(4, 0, 6);
    gl.bindFramebuffer(GL.FRAMEBUFFER, far);
    gl.viewport(0, 0, 32, 32);
    gl.drawArrays(4, 0, 6);
  };
  for (const mode of ['gpuPasses', 'gpuDraws']) {
    const r = await record(frame, { frames: 3, [mode]: true });
    assert.deepEqual([r.perFrame.draws, r.perFrame.instances], [3, 9]);
    const passes = mode === 'gpuPasses' ? r.gpu.passes : r.gpu.drawPasses;
    assert.deepEqual(passes.map((p) => [/(\d+x\d+)/.exec(p.label)[1], p.msPerFrame]), [['64x64', 2], ['32x32', 1]]);
    assert.equal(r.gpu.lost, 0);
  }
});

test('when the GPU\'s clock jumped, no time taken until then counts', async () => {
  const r = await record((gl, f) => {
    gl.bindFramebuffer(GL.FRAMEBUFFER, {});
    gl.drawArrays(4, 0, 6);
    if (f === 2) disjoint = true;
  }, { frames: 3, gpuPasses: true });
  assert.equal(r.gpu.msPerFrame, 0);
  assert.equal(r.gpu.disjoint, 3);
});
