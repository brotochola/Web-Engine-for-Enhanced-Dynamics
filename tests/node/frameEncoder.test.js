import test from 'node:test';
import assert from 'node:assert/strict';

// E-464b: one command encoder a frame on WebGPU (src/render/webgpu/frameEncoder.js with the bundle's patched
// GpuEncoderSystem and GpuUniformBatchPipe, scripts/buildPixi.mjs patchPixiFrameEncoder), on a fake WebGPU that logs the
// queue's timeline. A frame's render calls record into one encoder and submit once; a write to what an earlier render
// call used lands after that call's commands, as it did with a submit a render call: between passes the frame is
// submitted first, inside a pass the pass is split (ended, submitted, begun again with its contents loaded and its
// state set again); the uniform batch keeps its offsets for the frame and uploads only what each call added.

const log = [];
let ids = 0;
class GPUBuffer {
  constructor(label, size = 256) {
    this.label = label;
    this.size = size;
    this.id = ++ids;
  }
  destroy() {
    log.push(`destroy ${this.label}`);
  }
  mapAsync() {
    log.push(`map ${this.label}`);
    return Promise.resolve();
  }
}
class GPUTexture {
  constructor(label) {
    this.label = label;
  }
  destroy() {
    log.push(`destroy ${this.label}`);
  }
}
globalThis.GPUBuffer = GPUBuffer;
globalThis.GPUTexture = GPUTexture;

// A command on a pass after its end is a WebGPU validation error: logged as such.
class FakePass {
  constructor(enc, desc) {
    this.enc = enc;
    this.ended = false;
    enc.ops.push(`begin ${desc.label} ${desc.colorAttachments[0].loadOp}`);
  }
  op(s) {
    this.enc.ops.push(this.ended ? `${s} AFTER END` : s);
  }
  setPipeline(p) {
    this.op(`pipeline ${p.label}`);
  }
  setVertexBuffer(i, b) {
    this.op(`vertex ${i} ${b.label}`);
  }
  setIndexBuffer(b) {
    this.op(`index ${b.label}`);
  }
  setBindGroup(i, g) {
    this.op(`group ${i} ${g.label}`);
  }
  setViewport() {}
  setStencilReference(r) {
    this.op(`stencil ${r}`);
  }
  drawIndexed(n, inst) {
    this.op(`draw ${n}x${inst}`);
  }
  draw(n, inst) {
    this.op(`draw ${n}x${inst}`);
  }
  end() {
    this.op('end');
    this.ended = true;
  }
}
class FakeEncoder {
  constructor(n) {
    this.ops = [];
    this.n = n;
  }
  beginRenderPass(desc) {
    return new FakePass(this, desc);
  }
  beginComputePass(desc) {
    const ops = this.ops;
    return {
      setPipeline: (p) => ops.push(`${desc.label} ${p.label}`),
      setBindGroup: (i, g) => ops.push(`group ${g.label}`),
      dispatchWorkgroups: () => {},
      end: () => {},
    };
  }
  finish() {
    return { n: this.n, ops: this.ops };
  }
}
class FakeQueue {
  writeBuffer(buffer, offset, data, dataOffset, size) {
    log.push(`write ${buffer.label}${offset ? ` @${offset}` : ''}${size !== undefined ? ` ${size} B` : ''}`);
  }
  writeTexture(dest) {
    log.push(`write ${dest.texture.label}`);
  }
  copyExternalImageToTexture(src, dest) {
    log.push(`write ${dest.texture.label}`);
  }
  submit(list) {
    for (const cb of list) log.push(`submit ${cb.n}: ${cb.ops.join(', ')}`);
  }
}

const { Buffer, BufferUsage, BindGroup, UniformGroup, GpuEncoderSystem, GpuUniformBatchPipe } = await import('../../src/vendor/pixi.min.js');
const { FrameEncoder, SUBMIT_AFTER_PASSES } = await import('../../src/render/webgpu/frameEncoder.js');

/** A WebGPU renderer of fakes around Pixi's own encoder system and uniform batch. */
function makeRenderer() {
  let encoders = 0;
  let groups = 0;
  const device = {
    queue: new FakeQueue(),
    createCommandEncoder: () => new FakeEncoder(++encoders),
    // The statics scatter's (staticsScatterGpu.js): its pipelines, staging buffers and bind groups.
    createShaderModule: () => ({}),
    createComputePipeline: (desc) => ({ label: desc.label, getBindGroupLayout: () => ({}) }),
    createBuffer: (desc) => Object.assign(new GPUBuffer(desc.label, desc.size), { usage: desc.usage }),
    createBindGroup: (desc) => ({ label: `${desc.entries[1].resource.buffer.label}#${++groups}` }),
  };
  const gpuBuffers = new Map();
  const renderer = {
    uid: 1,
    gpu: { device },
    gc: { now: 0 },
    pipeline: {
      getPipeline: (geometry, program) => program.pipeline,
      getBufferNamesToBind: () => ['aPosition'],
    },
    buffer: {
      getGPUBuffer(b) {
        let g = gpuBuffers.get(b);
        if (!g) {
          gpuBuffers.set(b, (g = new GPUBuffer(b.descriptor.label || `buffer${b.uid}`, b.data.byteLength)));
          g.usage = b.descriptor.usage; // Pixi's BufferUsage bits are WebGPU's
          b.on('update', () => this.updateBuffer(b));
        }
        return g;
      },
      updateBuffer(b) {
        const g = this.getGPUBuffer(b);
        if (b._updateID) {
          b._updateID = 0;
          device.queue.writeBuffer(g, b._updateOffset, b.data.buffer, b.data.byteOffset + b._updateOffset, b._updateSize || b.data.byteLength);
        }
        return g;
      },
    },
    bindGroup: {
      getBindGroup(group) {
        group._gpuEntry ||= { gpuBindGroup: { label: group.weedLabel } };
        return group._gpuEntry.gpuBindGroup;
      },
    },
    ubo: {
      ensureUniformGroup(group) {
        group.buffer ||= new Buffer({ data: new Float32Array(4), usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: group.weedLabel });
      },
      syncUniformGroup(group, data, offset) {
        this.ensureUniformGroup(group);
        (data || group.buffer.data).set(group.uniforms.uValue, offset || 0);
        return true;
      },
      updateUniformGroup(group) {
        if (group.isStatic && !group._dirtyId) return false;
        group._dirtyId = 0;
        this.syncUniformGroup(group);
        group.buffer.update();
        return true;
      },
    },
    texture: { getGpuSource: (source) => source.gpu },
    renderTarget: null,
    renderPipes: {},
  };
  const encoder = new GpuEncoderSystem(renderer);
  encoder.contextChange(renderer.gpu);
  renderer.encoder = encoder;
  const target = { label: 'rt', colorTextures: [{ gpu: new GPUTexture('rt-texture') }], depthStencilTexture: null };
  // Pixi's GpuRenderTargetAdaptor, as far as a pass goes: a descriptor that clears or loads, the pass it begins.
  const adaptor = {
    _activePass: null,
    startRenderPass(rt, clear, clearColor, viewport, mipLevel = 0, layer = 0) {
      const gpuRenderTarget = { descriptor: { label: rt.label, colorAttachments: [{ loadOp: clear ? 'clear' : 'load' }] } };
      encoder.beginRenderPass(gpuRenderTarget);
      this._activePass = { renderTarget: rt, mipLevel, layer };
    },
    finishRenderPass() {
      encoder.endRenderPass();
      this._activePass = null;
    },
  };
  renderer.renderTarget = { renderTarget: target, adaptor, viewport: { x: 0, y: 0, width: 8, height: 8 } };
  const batch = new GpuUniformBatchPipe(renderer);
  renderer.renderPipes.uniformBatch = batch;
  const frame = new FrameEncoder();
  frame.bind(renderer);
  return { renderer, encoder, batch, frame, target, adaptor };
}

const program = (label) => ({ layout: [{}, {}, {}], pipeline: { label } });
const uniforms = (label, value, isStatic = false) => {
  const g = new UniformGroup({ uValue: { value: new Float32Array(value), type: 'vec4<f32>' } }, { isStatic });
  g.weedLabel = label;
  return g;
};
const group = (label, resources) => {
  const g = new BindGroup();
  g.weedLabel = label;
  resources.forEach((r, i) => g.setResource(r, i));
  return g;
};
const geometry = (label) => {
  const buffer = new Buffer({ data: new Float32Array(8), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label });
  return { attributes: { aPosition: { buffer } }, indexBuffer: null, vertexCount: 6, instanceCount: 1 };
};

/** A render call as Pixi runs one: renderStart, its pass, its draws, the batch's renderEnd, postrender. */
function renderCall(r, draws, clear = true) {
  r.encoder.renderStart();
  r.adaptor.startRenderPass(r.target, clear, undefined, r.renderer.renderTarget.viewport);
  for (const d of draws) d();
  r.batch.renderEnd();
  r.encoder.postrender();
}

const meshDraw = (r, geo, prog, groups, instances = 1) => () => {
  const shader = { gpuProgram: prog, groups, _overrides: undefined };
  r.encoder.draw({ geometry: geo, shader, state: {}, instanceCount: instances });
};

test('a frame\'s render calls record into one encoder, submitted once at its end; outside a frame, one each', () => {
  const r = makeRenderer();
  const geo = geometry('quad');
  const prog = program('sprites');
  const tex = { _resourceId: 900, _resourceType: 'textureSource', gpu: new GPUTexture('atlas'), on() {}, off() {} };
  const g1 = group('textures', [tex]);
  log.length = 0;
  r.frame.beginFrame();
  for (let k = 0; k < 3; k++) renderCall(r, [meshDraw(r, geo, prog, [null, g1, null])]);
  assert.equal(log.filter((l) => l.startsWith('submit')).length, 0, 'nothing submitted inside the frame');
  r.frame.endFrame();
  const submits = log.filter((l) => l.startsWith('submit'));
  assert.equal(submits.length, 1);
  assert.match(submits[0], /^submit 1: begin rt clear, pipeline sprites, vertex 0 quad, group 1 textures, draw 6x1, end, begin rt clear/);
  assert.equal(r.frame.submits, 1);
  log.length = 0;
  renderCall(r, [meshDraw(r, geo, prog, [null, g1, null])]);
  renderCall(r, [meshDraw(r, geo, prog, [null, g1, null])]);
  assert.equal(log.filter((l) => l.startsWith('submit')).length, 2, 'Pixi\'s own submit a render call');
});

test('after a render call the frame submits what it holds once that is SUBMIT_AFTER_PASSES passes', () => {
  const r = makeRenderer();
  const geo = geometry('quad');
  const prog = program('sprites');
  log.length = 0;
  r.frame.beginFrame();
  const calls = SUBMIT_AFTER_PASSES + 2;
  for (let k = 0; k < calls; k++) renderCall(r, [meshDraw(r, geo, prog, [null, null, null])]);
  const passes = (l) => l.split('begin rt').length - 1;
  const early = log.filter((l) => l.startsWith('submit'));
  assert.deepEqual(early.map(passes), [SUBMIT_AFTER_PASSES], 'the first passes go at the end of the call that made them enough');
  r.frame.endFrame();
  assert.deepEqual(log.filter((l) => l.startsWith('submit')).map(passes), [SUBMIT_AFTER_PASSES, calls - SUBMIT_AFTER_PASSES]);
  assert.equal(r.frame.passSubmits, 1);
});

test('the uniform batch keeps its offsets for the frame and uploads only what each call added', () => {
  const r = makeRenderer();
  const local = uniforms('local', [1, 2, 3, 4]);
  log.length = 0;
  r.frame.beginFrame();
  const call = () => renderCall(r, [() => {
    r.batch.getUniformBindGroup(local, true);
    r.batch.getUniformBindGroup(local, true);
  }]);
  call();
  call();
  r.frame.endFrame();
  // Each group takes 128 bytes: the first call added 0..256, the second 256..512. The buffer as laid out gets them at
  // their offsets, the shifted copy (bytes from 128 on, at 0) at theirs less 128.
  const writes = log.filter((l) => l.startsWith('write')).map((w) => w.split(' ').slice(2).join(' '));
  assert.deepEqual(writes, ['256 B', '128 B', '@256 256 B', '@128 256 B']);
  assert.equal(r.batch._batchBuffer.byteIndex, 0, 'the frame\'s end starts the batch again');
  assert.equal(r.batch.weedUploaded, 0);
});

test('a write to what an earlier call used submits the frame first; inside a pass, the pass splits and gets its state again', () => {
  const r = makeRenderer();
  const geo = geometry('quad');
  const prog = program('lamps');
  const lampUniforms = uniforms('lamp-uniforms', [1, 0, 0, 0]);
  const g2 = group('lamp-group', [lampUniforms]);
  const tiles = new GPUTexture('lamp-tiles');
  const tileSource = { _resourceId: 901, _resourceType: 'textureSource', gpu: tiles, on() {}, off() {} };
  const g1 = group('tiles-group', [tileSource]);
  log.length = 0;
  r.frame.beginFrame();
  // Call 1 draws with the lamp uniforms and the tiles.
  renderCall(r, [meshDraw(r, geo, prog, [null, g1, g2])]);
  // Call 2: the stencil set, then a draw whose sync writes the lamp uniforms call 1 read: the pass splits before it.
  lampUniforms.uniforms.uValue[0] = 2;
  renderCall(r, [() => r.encoder.setStencilReference(7), meshDraw(r, geo, prog, [null, g1, g2])], false);
  // Between calls: the tiles written again (the volumes' list) after call 2 read them: the frame goes first.
  r.renderer.gpu.device.queue.writeTexture({ texture: tiles }, new Float32Array(4), {}, {});
  r.frame.endFrame();
  const t = log.filter((l) => l.startsWith('submit') || l.startsWith('write lamp'));
  assert.deepEqual(t, [
    // Call 1 and call 2 up to the split: the pass ended there.
    'submit 1: begin rt clear, pipeline lamps, vertex 0 quad, group 1 tiles-group, group 2 lamp-group, draw 6x1, end, ' +
      'begin rt load, stencil 7, pipeline lamps, vertex 0 quad, group 1 tiles-group, end',
    'write lamp-uniforms 16 B',
    // The rest of call 2 on a new encoder: the pass begun again (load), its pipeline, buffers, groups and stencil set
    // again, then the draw; submitted before the tiles' write, and nothing left for the frame's end.
    'submit 2: begin rt load, pipeline lamps, vertex 0 quad, group 1 tiles-group, stencil 7, group 2 lamp-group, draw 6x1, end',
    'write lamp-tiles',
  ]);
  assert.equal(r.frame.splits, 1);
  assert.equal(r.frame.flushes, 1);
  assert.equal(r.frame.submits, 2);
});

test('a uniform write that repeats the bytes the buffer holds is dropped instead of splitting the frame', () => {
  const r = makeRenderer();
  const geo = geometry('quad');
  const prog = program('shadows');
  const sun = uniforms('sun-uniforms', [0.5, 0.25, 0, 1]);
  const g2 = group('sun-group', [sun]);
  r.renderer.ubo.ensureUniformGroup(sun);
  r.renderer.buffer.getGPUBuffer(sun.buffer); // made before the frame: each sync is a write
  log.length = 0;
  r.frame.beginFrame();
  renderCall(r, [meshDraw(r, geo, prog, [null, null, g2])]);
  renderCall(r, [meshDraw(r, geo, prog, [null, null, g2])], false); // the same bytes synced again
  sun.uniforms.uValue[0] = 0.75;
  renderCall(r, [meshDraw(r, geo, prog, [null, null, g2])], false); // new bytes: the split
  r.frame.endFrame();
  assert.deepEqual(log.filter((l) => l.startsWith('write sun')), ['write sun-uniforms 16 B', 'write sun-uniforms 16 B']);
  assert.equal(r.frame.repeats, 1);
  assert.equal(r.frame.splits, 1);
  assert.equal(r.frame.submits, 2);
});

test('a vertex buffer uploaded as it is bound, after an earlier call drew it, goes on the pass begun again', () => {
  const r = makeRenderer();
  const geo = geometry('quad');
  const prog = program('sprites');
  log.length = 0;
  r.frame.beginFrame();
  renderCall(r, [meshDraw(r, geo, prog, [null, null, null])]);
  // New vertices marked for the bind's upload (no update event): call 2's bind uploads them, after call 1 drew the old.
  geo.attributes.aPosition.buffer._updateID++;
  renderCall(r, [meshDraw(r, geo, prog, [null, null, null])], false);
  r.frame.endFrame();
  const t = log.filter((l) => l.startsWith('submit') || l.startsWith('write quad'));
  assert.deepEqual(t, [
    'write quad 32 B', // the first upload, at call 1's bind
    'submit 1: begin rt clear, pipeline sprites, vertex 0 quad, draw 6x1, end, begin rt load, pipeline sprites, end',
    'write quad 32 B',
    'submit 2: begin rt load, pipeline sprites, vertex 0 quad, vertex 0 quad, draw 6x1, end',
  ]);
  assert.ok(!log.some((l) => l.includes('AFTER END')), log.join('\n'));
});

test('an engine pass between render calls records into the frame\'s encoder; none with a render pass open', () => {
  const r = makeRenderer();
  const geo = geometry('quad');
  const prog = program('sprites');
  const updates = new GPUBuffer('statics-updates');
  log.length = 0;
  r.frame.beginFrame();
  const encoder = r.frame.encoderFor([updates]);
  assert.ok(encoder, 'before the first render call: the frame\'s encoder, made');
  encoder.ops.push('scatter');
  renderCall(r, [meshDraw(r, geo, prog, [null, null, null])]);
  r.encoder.renderStart();
  r.adaptor.startRenderPass(r.target, true, undefined, r.renderer.renderTarget.viewport);
  assert.equal(r.frame.encoderFor([updates]), null, 'a render pass open');
  r.batch.renderEnd();
  r.encoder.postrender();
  // The next scatter's updates written after the first scatter read them: the frame goes first.
  r.renderer.gpu.device.queue.writeBuffer(updates, 0, new Uint32Array(4));
  r.frame.endFrame();
  assert.deepEqual(log.filter((l) => l.startsWith('submit') || l.startsWith('write statics')), [
    'submit 1: scatter, begin rt clear, pipeline sprites, vertex 0 quad, draw 6x1, end, begin rt clear, end',
    'write statics-updates',
  ]);
});

test('another encoder\'s submit and a destroy of what the frame used submit the frame first', () => {
  const r = makeRenderer();
  const geo = geometry('quad');
  const prog = program('sprites');
  const queue = r.renderer.gpu.device.queue;
  log.length = 0;
  r.frame.beginFrame();
  renderCall(r, [meshDraw(r, geo, prog, [null, null, null])]);
  queue.submit([{ n: 'scatter', ops: ['compute'] }]);
  renderCall(r, [meshDraw(r, geo, prog, [null, null, null])]);
  r.renderer.buffer.getGPUBuffer(geo.attributes.aPosition.buffer).destroy();
  r.frame.endFrame();
  const t = log.filter((l) => !l.startsWith('write'));
  assert.deepEqual(t.map((l) => l.split(':')[0]), ['submit 1', 'submit scatter', 'submit 2', 'destroy quad']);
  assert.equal(r.frame.flushes, 2);
  // Nothing recorded yet: another encoder's submit goes as it is.
  log.length = 0;
  r.frame.beginFrame();
  queue.submit([{ n: 'early', ops: [] }]);
  r.frame.endFrame();
  assert.deepEqual(log, ['submit early: ']);
});

test('a frame\'s scatters take a staging set each: no submit between them; after a submit, the first set again', async () => {
  // DX-GPUDECO: the decorations' statics, then the entities' pack's, then a by-row batch's poses twice, in one frame.
  // Each scatter's updates are written into a set no scatter of the open submit read, so none submits the frame first.
  const { createStaticsScatterGpu, scatterStaticsGpu, scatterPosesGpu } = await import('../../src/render/webgpu/staticsScatterGpu.js');
  const r = makeRenderer();
  const geo = geometry('quad');
  const prog = program('sprites');
  const state = createStaticsScatterGpu(r.renderer.gpu.device);
  const statics = new GPUBuffer('statics');
  const poses = new GPUBuffer('poses');
  const words = new Uint32Array(64);
  const frame = () => {
    r.frame.beginFrame();
    scatterStaticsGpu(state, statics, words, 2, null, 0, r.frame);
    scatterStaticsGpu(state, statics, words, 3, words, 1, r.frame);
    scatterPosesGpu(state, poses, words, 1, 16, r.frame);
    scatterPosesGpu(state, poses, words, 2, 16, r.frame);
    renderCall(r, [meshDraw(r, geo, prog, [null, null, null])]);
    r.frame.endFrame();
  };
  log.length = 0;
  frame();
  assert.equal(r.frame.flushes, 0, 'no write landed on what the frame had used');
  const submits = log.filter((l) => l.startsWith('submit'));
  assert.equal(submits.length, 1);
  assert.match(submits[0], /weed-statics-updates#1, .*weed-statics-updates#4, .*weed-poses-records#7, .*weed-poses-records#8, begin rt clear/);
  frame();
  assert.equal(r.frame.flushes, 0);
  assert.equal(state.staticsSets.length, 2, 'the next frame took the same two sets');
  assert.equal(state.posesSets.length, 2);
  // Outside a frame every scatter submits at once: the first set serves them all.
  scatterStaticsGpu(state, statics, words, 2, null, 0, null);
  scatterStaticsGpu(state, statics, words, 2, null, 0, null);
  assert.equal(state.staticsSets.length, 2);
});
