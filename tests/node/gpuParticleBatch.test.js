import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { GPU_ANIM_LUT_WIDTH, GpuParticleLayerBatch, packAnimStartLookup } from '../../src/render/gpuParticleBatch.js';
import { GpuParticleEnds } from '../../src/render/gpuParticleEnds.js';
import { GpuRingArray, RECIPES_SHAPE, RingTextures, WORDS_SHAPE, texRangeGl } from '../../src/render/gpuRingArray.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { fakeRingTextures } from '../helpers/fakeRingTextures.mjs';
import { GPU_RECIPE, GPU_RECIPE_WORDS, GPU_RING, GPU_WORD_INDEX_BITS } from '../../src/util/gpuParticleLayout.js';
import { seededRandom } from '../../src/util/utils.js';
import { BufferUsage, Texture, TextureSource } from '../../src/vendor/pixi.min.js';
import { runWgsl, wgslTexture } from '../helpers/wgslRun.mjs';
import { MATRICES } from '../helpers/spriteRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

// The renderer's side of a GPU particle layer, without a GPU: what it sends each frame and how many particles each ring
// draws. Which they are: gpuParticleCalls.test.js. The picture is checked in Chromium
// (tests/bench/stressScenes/gpuParticlesStressScene.js).

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
const WGSL = readEngineShader('gpuParticle.wgsl');
const SHADERS = {
  gpuParticle: WGSL,
  gpuParticleVert: readEngineShader('gpuParticle.vert.glsl'),
  gpuParticleFrag: readEngineShader('gpuParticle.frag.glsl'),
  gpuParticleFragAdd: readEngineShader('gpuParticle.frag.glsl'),
};
const EVERYWHERE = new Float32Array([-1e9, -1e9, 1e9, 1e9]);

function setup(opts = {}, maxParticles = 128) {
  const layers = { smoke: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: maxParticles } };
  Layer.reset();
  Layer.initializeFromConfig(layers, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  GpuParticles.initializeFromConfig({ layers });
  GpuParticles.writerSlot = 0;
  const shared = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(shared, 0, 1)[0] = 1;
  Time.bind(shared);
  globalThis.rng = seededRandom(7, 'gpu-batch');
  const ends = new GpuParticleEnds(null, null); // gpuParticleEnds.test.js holds its texture
  const batch = new GpuParticleLayerBatch({
    info: GpuParticles.layerOf('smoke'), textures: null, shaders: SHADERS, atlasSource: Texture.WHITE.source,
    lutSource: Texture.WHITE.source, animStartSource: Texture.WHITE.source, blendMode: 'normal', ends, ...opts,
  });
  const clock = new Float64Array(1);
  return {
    batch,
    draw: batch.rings[0],
    frame(view = EVERYWHERE) {
      Time.readSimNowInto(clock, 0);
      batch.update(clock, view);
    },
    restore() {
      batch.destroy();
      ends.destroy();
      GpuParticles.reset();
      Layer.reset();
      Time.unbind();
    },
  };
}

const emit = (count, lifespan = 5000, extra = {}) => ParticleEmitter.emit({ layer: 'smoke', count, x: 0, y: 0, lifespan, ...extra });
/** What each Buffer.update of `buffer` sends: [first item, items]. */
function updatesOf(buffer, itemBytes) {
  const sent = [];
  buffer.on('update', () => sent.push([buffer._updateOffset / itemBytes, buffer._updateSize / itemBytes]));
  return sent;
}
/** The particles a ring draws: 0 when its meshes do not show. */
function drawn(draw) {
  const shown = new Set(draw.meshes.map((mesh) => mesh.visible));
  assert.equal(shown.size, 1, 'every pass or none');
  return draw.meshes[0].visible ? draw.geometry.instanceCount : 0;
}

test('a frame sends the recipes published since the last one, from the shared memory, and what is new in the list', { concurrency: false }, () => {
  const { draw, frame, restore } = setup();
  try {
    assert.equal(draw.recipes.source.data, draw.ring.recipeBits, 'the buffer\'s data is the ring in the shared memory (E-488)');
    assert.ok(draw.recipes.source.data.buffer instanceof SharedArrayBuffer);
    assert.equal(draw.recipes.source.descriptor.usage, BufferUsage.STORAGE | BufferUsage.COPY_DST);
    const recipes = updatesOf(draw.recipes.source, GPU_RECIPE_WORDS * 4);
    const words = updatesOf(draw.words.source, 4);
    frame();
    assert.equal(drawn(draw), 0);
    emit(10);
    emit(5, 100);
    frame();
    assert.deepEqual([recipes, words], [[[0, 2]], [[0, 15]]]);
    emit(7);
    frame();
    assert.deepEqual([recipes[1], words[1]], [[2, 1], [15, 7]], 'the new call, after the others');
    frame();
    assert.deepEqual([recipes.length, words.length], [2, 2], 'nothing new, nothing sent');
    Time._advanceSimNow(200);
    frame();
    assert.deepEqual([recipes.length, words[2]], [2, [10, 7]], 'the list closes over the call that ended');
    assert.equal(drawn(draw), 17);
  } finally {
    restore();
  }
});

test('the calls cross the end of their ring as two pieces', { concurrency: false }, () => {
  const { draw, frame, restore } = setup();
  try {
    const rows = draw.ring.callRows;
    for (let k = 0; k < rows - 2; k++) emit(1, 100);
    frame();
    Time._advanceSimNow(200);
    const recipes = updatesOf(draw.recipes.source, GPU_RECIPE_WORDS * 4);
    for (let k = 0; k < 5; k++) emit(1);
    frame();
    assert.deepEqual(recipes, [[rows - 2, 2], [0, 3]]);
    assert.equal(drawn(draw), 5);
  } finally {
    restore();
  }
});

test('what is emitted out of view has its recipe sent, and is drawn once it is in view', { concurrency: false }, () => {
  const { batch, draw, frame, restore } = setup();
  try {
    const recipes = updatesOf(draw.recipes.source, GPU_RECIPE_WORDS * 4);
    emit(10, 5000, { x: 9000 });
    frame(new Float32Array([-50, -50, 50, 50]));
    assert.equal(batch.drawnParticles, 0);
    assert.equal(drawn(draw), 0);
    frame();
    assert.equal(batch.drawnParticles, 10);
    assert.equal(drawn(draw), 10);
    assert.deepEqual(recipes, [[0, 1]]);
  } finally {
    restore();
  }
});

test('more particles in view than the ring draws: said once, and counted once while it lasts', { concurrency: false }, (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { draw, frame, restore } = setup();
  try {
    const most = draw.ring.capacity;
    emit(most, 100);
    frame();
    assert.equal(warn.mock.callCount(), 0);
    emit(4, 100);
    frame();
    frame();
    assert.equal(drawn(draw), most);
    assert.equal(GpuParticles.stats('smoke')[0].overflows, 1);
    assert.match(warn.mock.calls[0].arguments[0], /"smoke" has more particles alive in view than this ring draws \(128\)/);
    Time._advanceSimNow(200);
    frame();
    emit(most + 0);
    emit(1);
    frame();
    assert.equal(GpuParticles.stats('smoke')[0].overflows, 2);
    assert.equal(warn.mock.callCount(), 1);
  } finally {
    restore();
  }
});

test('N-658: the writer comes round while a frame reads its ring: the calls it may be writing over are not drawn', { concurrency: false }, (t) => {
  t.mock.method(console, 'warn', () => {});
  const { draw, frame, restore } = setup();
  try {
    const { ring } = draw;
    for (let k = 0; k < ring.readableCalls; k++) emit(1);
    frame();
    assert.equal(drawn(draw), ring.readableCalls);
    emit(1); // the ring's last row: the next frame sends its recipe
    const before = Atomics.load(ring.header, GPU_RING.CALLS) >>> 0;
    // While that frame sends it (after its one look at the count), the writer goes on: a call of one particle, then one
    // of 50 on the row of the oldest call the frame can read.
    draw.recipes.source.once('update', () => {
      emit(1);
      emit(50);
    });
    const words = updatesOf(draw.words.source, 4);
    frame();
    const oldest = (Atomics.load(ring.header, GPU_RING.CALLS) >>> 0) - ring.readableCalls;
    const rows = Array.from({ length: before - oldest }, (_, k) => (oldest + k) & (ring.callRows - 1));
    const drawnRows = new Set(Array.from(draw.calls.words.subarray(0, drawn(draw)), (word) => word >>> GPU_WORD_INDEX_BITS));
    assert.deepEqual([...drawnRows], rows, 'the calls the writer is not on, a particle each');
    assert.equal(drawn(draw), rows.length);
    assert.deepEqual(words, [[0, rows.length]], 'sent whole');
    frame();
    assert.equal(drawn(draw), ring.capacity, 'then the new calls, 50 particles on one row');
  } finally {
    restore();
  }
});

test('WebGL: the ring\'s arrays are textures, sent the same pieces', { concurrency: false }, () => {
  const textures = fakeRingTextures();
  const { draw, frame, restore } = setup({ textures });
  try {
    frame();
    assert.deepEqual(textures.allocated, [], 'E-647: no emit yet, no storage');
    emit(100);
    frame();
    emit(20);
    frame();
    assert.deepEqual(textures.sent, [['recipes', 0, 1], ['words', 0, 100], ['recipes', 1, 1], ['words', 100, 20]]);
    // Of the two rings (the main thread's and a worker's), the one that emitted takes its storage, once an array.
    assert.deepEqual(textures.allocated, ['recipes', 'words']);
    assert.equal(drawn(draw), 120);
    assert.deepEqual(Object.keys(draw.geometry.attributes), ['aQuad'], 'the corner is the only attribute');
  } finally {
    restore();
    // DX-GPUDECALS: each ring's landing slots too, and the layer's placeholder table.
    assert.ok(textures.made.length === 7 && textures.made.every((source) => source.destroyed), 'the three textures of the two rings and the layer\'s go with it');
  }
});

test('destroy lets go of the meshes, the shaders and the buffers', { concurrency: false }, () => {
  const { batch, draw, frame, restore } = setup({ sorted: true });
  emit(10);
  frame();
  const { meshes, geometry } = draw;
  assert.equal(meshes.length, 2, 'a sorted layer\'s two passes');
  const buffers = [draw.words.source, draw.recipes.source, geometry.attributes.aQuad.buffer, geometry.indexBuffer];
  const shaders = meshes.map((mesh) => mesh.shader);
  restore();
  assert.ok(meshes.every((mesh) => mesh.destroyed) && buffers.every((buffer) => buffer.destroyed) && shaders.every((shader) => shader._destroyed));
  assert.equal(batch.rings.length, 0);
});

test('a ring\'s clock is now on its own epoch', { concurrency: false }, () => {
  const { draw, frame, restore } = setup();
  try {
    Time._advanceSimNow(1000);
    emit(4, 100, { delay: 500 });
    Time._advanceSimNow(250);
    frame();
    assert.equal(draw.uniforms.uniforms.uGpuParticles[0], 250, 'ms since the ring\'s epoch');
    assert.equal(drawn(draw), 4);
    Time._advanceSimNow(400); // 650 ms: the last particle dies at 600
    frame();
    assert.equal(drawn(draw), 0);
  } finally {
    restore();
  }
});

test('DX-GPUDECALS: with decals, each frame\'s window is on the ring\'s epoch, and a call is drawn until the last frame\'s clock is past its end', { concurrency: false }, () => {
  for (const decals of [true, false]) {
    const { batch, draw, frame, restore } = setup({ decals });
    try {
      const landing = draw.uniforms.uniforms.uLanding;
      assert.deepEqual([...landing.subarray(0, 3)], [-Infinity, decals ? 1 : 0, draw.ring.capacity - 1], 'the last frame\'s now, the switch, the slot mask');
      Time._advanceSimNow(1000);
      emit(4, 96);
      frame();
      assert.deepEqual([...draw.clocks], [-Infinity, 0], 'the first frame\'s window: (-inf, now]');
      Time._advanceSimNow(50);
      frame();
      assert.deepEqual([...draw.clocks], [0, 50]);
      assert.equal(landing[0], 0, 'the shaders\' prevNow: the last frame\'s now, the same float');
      Time._advanceSimNow(150); // 200 ms: the call ended at 97
      frame();
      assert.equal(drawn(draw), decals ? 4 : 0, decals ? 'drawn once more: the last frame was before its end' : 'gone at its end');
      frame();
      assert.equal(drawn(draw), 0, 'then gone');
      assert.equal(batch.rings[1].clocks[1], 1200 - batch.rings[1].ring.epoch[0], 'a ring with no call has its window too');
    } finally {
      restore();
    }
  }
});

test('DX-GPUDECALS: the landing table every draw of a ring binds: its own, then none again', { concurrency: false }, () => {
  const { draw, restore } = setup({ sorted: true });
  try {
    const none = draw.noLandings;
    assert.ok(draw.meshes.every((mesh) => mesh.shader.resources.uLandings === none), 'the layer\'s placeholder');
    const table = TextureSource.from({ resource: new Uint32Array(4), width: 1, height: 1, format: 'rgba32uint' });
    draw.setLandingTable(table);
    assert.ok(draw.meshes.every((mesh) => mesh.shader.resources.uLandings === table) && draw.landings === table);
    draw.setLandingTable(none);
    assert.ok(draw.meshes.every((mesh) => mesh.shader.resources.uLandings === none));
    table.destroy();
  } finally {
    restore();
  }
});

test('E-488: a range of an array goes to its own texels and no other', () => {
  const FILL = 0xdeadbeef;
  for (const shape of [WORDS_SHAPE, RECIPES_SHAPE]) {
    const row = 1 << shape.rowShift;
    const itemWords = shape.texels * shape.channels;
    const items = row * 4;
    const bits = new Uint32Array(items * itemWords).map((_, w) => w + 1);
    for (const [from, n] of [[0, items], [0, 10], [row - 1, 2], [row, row], [5, row], [row + 3, 2 * row], [items - 1, 1], [7, row * 3 + 5]]) {
      const texels = new Uint32Array(items * itemWords).fill(FILL);
      let calls = 0;
      const gl = {
        TEXTURE_2D: 1, RED_INTEGER: 2, RGBA_INTEGER: 3, UNSIGNED_INT: 4,
        texSubImage2D(target, level, x, y, width, height, format, type, data, offset) {
          calls++;
          assert.equal(format, shape.channels === 1 ? gl.RED_INTEGER : gl.RGBA_INTEGER);
          const rowWords = row * itemWords;
          for (let r = 0; r < height; r++) {
            const length = width * shape.channels;
            texels.set(data.subarray(offset + r * length, offset + (r + 1) * length), (y + r) * rowWords + x * shape.channels);
          }
        },
      };
      texRangeGl(gl, shape, bits, from, n);
      assert.ok(calls <= 3, 'a partial first row, the whole rows, a partial last one');
      for (let w = 0; w < texels.length; w++) {
        const inside = w >= from * itemWords && w < (from + n) * itemWords;
        if (texels[w] !== (inside ? bits[w] : FILL)) assert.fail(`${shape.format} [${from}, ${from + n}): word ${w} is ${texels[w]}`);
      }
    }
  }
});

test('the WebGL textures are empty integer ones of whole rows from their first send (one texel before), bound in the last unit, and the binding goes back', () => {
  const calls = [];
  const gl = new Proxy({
    getParameter: (name) => (name === 'MAX_COMBINED_TEXTURE_IMAGE_UNITS' ? 32 : 'before'),
    bindTexture: (target, texture) => calls.push(['bind', texture]),
    texImage2D: (...args) => calls.push(['make', args[2], args[3], args[4], args[6], args[8]]),
    texSubImage2D: (...args) => calls.push(['send', args[2], args[3], args[4], args[5]]),
    pixelStorei() {},
    texParameteri() {},
  }, { get: (target, name) => target[name] ?? name });
  const units = [];
  const textures = new RingTextures({ gl, texture: { bind: (source, unit) => units.push(unit), getGlSource: () => ({ texture: 'ours' }) } });
  const words = new GpuRingArray(new Uint32Array(4096), WORDS_SHAPE, 'w', textures);
  const recipes = new GpuRingArray(new Uint32Array(64 * GPU_RECIPE_WORDS), RECIPES_SHAPE, 'r', textures);
  words.send(4090, 10);
  assert.deepEqual(calls, [
    ['bind', 'ours'], ['make', 'R32UI', 1, 1, 'RED_INTEGER', null], ['bind', 'before'],
    ['bind', 'ours'], ['make', 'RGBA32UI', 1, 1, 'RGBA_INTEGER', null], ['bind', 'before'],
    ['bind', 'ours'], ['make', 'R32UI', 1024, 4, 'RED_INTEGER', null], ['bind', 'before'],
    ['bind', 'ours'], ['send', 1018, 3, 6, 1], ['bind', 'before'],
    ['bind', 'ours'], ['send', 0, 0, 4, 1], ['bind', 'before'],
  ]);
  assert.equal(recipes.allocated, false, 'E-647: never sent, never given its storage');
  calls.length = 0;
  words.send(0, 1);
  assert.equal(calls.filter((call) => call[0] === 'make').length, 0, 'once');
  assert.ok(units.every((unit) => unit === 31));
  assert.equal(words.source.autoGarbageCollect, false);
  words.destroy();
  recipes.destroy();
});

test('the anim-start lookup maps animation indices to atlas ids; 0 is the white circle', () => {
  const { data, width, height } = packAnimStartLookup([0, 5, 9, 12], 3);
  assert.equal(width, 64);
  assert.equal(height, 1);
  assert.deepEqual([data[0], data[4], data[8], data[12]], [3, 5, 9, 12]);
  assert.equal(data[16], -1, 'past the table: no texture');
});

test('E-570: the WebGPU shader finds an animation in the anim-start lookup by the lookup\'s own row width', () => {
  // A table of 70 animations is two rows; animation 66 is on row 1, column 2.
  const starts = Array.from({ length: 70 }, (_, a) => 100 + a);
  const { data, width, height } = packAnimStartLookup(starts, 7);
  assert.equal(height, 2);
  assert.equal(data[(1 * width + 2) * 4], 166);
  // gpuParticle.wgsl takes the row and the column by a shift and a mask of that width (no signed division).
  const shift = Math.log2(GPU_ANIM_LUT_WIDTH);
  assert.ok(Number.isInteger(shift), 'the row width is a power of two');
  // N-699: the WGSL, run: a particle of each animation draws the frame the lookup gives it. The atlas lookup here has one
  // frame a row, whose uv's left is its texture id, so the particle's vAtlasUV tells which it read.
  const lut = new Float32Array(3 * 200 * 4);
  for (let id = 0; id < 200; id++) lut.set([1, 1, id, 0, id + 1, 1, 0, 0, 1, 1, 0, 0], id * 12);
  const resources = {
    uAnimStart: wgslTexture(width, height, data), uTexLut: wgslTexture(3, 200, lut), ...MATRICES,
    uniforms: { uGpuParticles: [10, 0, 0, 0] }, uWords: new Uint32Array([0]),
  };
  for (const anim of [1, 63, 64, 66, 69]) {
    const recipe = new Uint32Array(GPU_RECIPE_WORDS);
    recipe[GPU_RECIPE.LIFE] = 0x7c00; // endless
    recipe[GPU_RECIPE.FRAME_0_HAS] = anim;
    const { out } = runWgsl(WGSL, 'mainVert', { aQuad: [0, 0], instance: 0 }, { ...resources, uRecipes: recipe });
    assert.equal(out.vAtlasUV[0], 100 + anim, `animation ${anim}: row ${anim >> shift}, column ${anim % GPU_ANIM_LUT_WIDTH}`);
  }
});

test('DX-GPUDECALS: a batch made again starts its first window at the last frame\'s clock (lastFrameMs); a clock that went back has none', { concurrency: false }, () => {
  const { draw, frame, restore } = setup({ decals: true, lastFrameMs: 700 });
  try {
    Time._advanceSimNow(1000);
    frame();
    const epoch = draw.ring.epoch[0];
    assert.deepEqual([...draw.clocks], [Math.fround(700 - epoch), Math.fround(Time.simNowMs - epoch)]);
  } finally {
    restore();
  }
  const later = setup({ decals: true, lastFrameMs: 1e9 });
  try {
    later.frame();
    assert.equal(later.draw.clocks[0], -Infinity, 'another scene\'s clock');
  } finally {
    later.restore();
  }
});
