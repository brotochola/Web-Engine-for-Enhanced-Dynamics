import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Query } from '../../src/core/query.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import {
  computeAutoMaxVisibleRenderables, lightsWanted, renderQueueMemorySpec, resolveMaxLights,
} from '../../src/util/sceneSharedBuffers.js';
import { INDEXED_SPRITES_MAX_WEBGPU } from '../../src/render/rendererBackend.js';

// The keyed statics table (an entity's key, a decoration, LiquidFun and particle slot's, then a slot a queue row) is as
// big as the GPU holds; a scene that needs more does not load (the frames never drop to split for want of room).

class Prop extends GameObject {}
Prop.components = [Collider, SpriteRenderer];
class Lamp extends GameObject {}
Lamp.components = [Collider, SpriteRenderer, LightEmitter];

function scene({ entities = 64, lamps = 0, backend = 'webgpu', renderer = {}, decorations = 0, particles = 0, lighting = false, limits = null, maxLights = 10 } = {}) {
  Query.reset();
  return {
    _physicsEnabled: false,
    totalEntityCount: entities,
    nextComponentId: 3,
    gpuLimits: limits,
    registeredClasses: [
      { class: Prop, count: entities - lamps, startIndex: 0, entityType: 0, components: Prop.components },
      ...(lamps > 0 ? [{ class: Lamp, count: lamps, startIndex: entities - lamps, entityType: 1, components: Lamp.components }] : []),
    ],
    componentPools: {
      Transform: { ComponentClass: Transform },
      Collider: { ComponentClass: Collider },
      SpriteRenderer: { ComponentClass: SpriteRenderer },
    },
    config: {
      worldWidth: 4096,
      worldHeight: 4096,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticles: particles },
      decoration: { maxDecorations: decorations },
      bullet: { maxBullets: 0, maxImpactsPerFrame: 64 },
      physics: { enabled: false, maxJoints: 0 },
      spatial: { cellSize: 128, maxNeighbors: 8, maxEntitiesPerCell: 32, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      lighting: { enabled: lighting, maxLights, shadows: false, maxFlashes: 0 },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: null, ySort: false, backend, ...renderer },
      preRender: { packGpuSprites: 'pixi', sortSprites: 'pixi' },
      layers: {},
      wasm: { ...WASM_DEFAULTS },
    },
    buffers: { componentData: {} },
    views: {},
    camera: { zoom: 1, x: 0, y: 0 },
    inputBufferSize: 1,
    keyMap: {},
    updateKeyboardBuffer() {},
    preInitializeEntityTypeArrays() {},
    constructor: { queries: [] },
  };
}

test('keyed statics past the GPU\'s rows are a load error that names entities, queue rows, the limit and what to lower', () => {
  // 1 100 000 entities and as many queue rows: 2 200 000 rows, which the portable WebGPU binding holds.
  assert.doesNotThrow(() => renderQueueMemorySpec(scene({ entities: 1100000 })));
  // Add 700 000 decoration slots (queued too, so 1 800 000 queue rows): 1.1 M + 0.7 M + 1.8 M = 3.6 M rows.
  const big = scene({ entities: 1100000, decorations: 700000 });
  assert.throws(() => renderQueueMemorySpec(big), (e) => {
    assert.match(e.message, /need 3 600 000 rows in the keyed statics table/);
    assert.match(e.message, /1 100 000 entities \+ 700 000 decoration slots \+ 1 800 000 queue rows/);
    assert.match(e.message, new RegExp(`holds ${String(INDEXED_SPRITES_MAX_WEBGPU).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`));
    assert.match(e.message, /Lower the entity pools, decoration\.maxDecorations/);
    return true;
  });
  // The GPU's own limits (1 GiB binding) hold it: no error, and the decorations stay keyed.
  const roomy = scene({ entities: 1100000, decorations: 700000, limits: { maxStorageBytes: 1 << 30, maxBufferBytes: 2 ** 32, maxTextureSize: 16384 } });
  assert.equal(renderQueueMemorySpec(roomy).enabled, true);
});

test('WebGL: MAX_TEXTURE_SIZE rows of 1 024 hold the table', () => {
  const s = scene({ entities: 2200000, backend: 'webgl' });
  // 2.2 M entities + 2.2 M queue rows = 4.4 M > 4 194 304 on a GPU read at the portable 4 096.
  assert.throws(() => renderQueueMemorySpec(s), /need 4 400 000 rows.*MAX_TEXTURE_SIZE 4 096.*holds 4 194 304/);
  s.gpuLimits = { maxStorageBytes: 0, maxBufferBytes: 0, maxTextureSize: 8192 };
  assert.doesNotThrow(() => renderQueueMemorySpec(s));
});

test('the queue counts only the entities that can glow, so a lit scene of many props is not twice its entities', () => {
  // 1 M props and 10 000 lamps, lighting on: 1 010 000 queue rows (it was 2 010 000 with a glow slot for every entity).
  const s = scene({ entities: 1010000, lamps: 10000, lighting: true });
  assert.equal(computeAutoMaxVisibleRenderables(s), 1020000);
  // so it fits the portable WebGPU binding (1 010 000 + 1 020 000 = 2 030 000 <= 2 795 520)
  assert.doesNotThrow(() => renderQueueMemorySpec(s));
});

test('a scene that does not key its sprites (renderer.indexedSprites false) never needs the table', () => {
  const s = scene({ entities: 1100000, decorations: 1000000 });
  s.config.renderer.indexedSprites = false;
  assert.doesNotThrow(() => renderQueueMemorySpec(s));
  // DX-ONEPATH step 1(c): pre-render's pack keys them too (the same table, pre-render running the keyed kernel).
  const pre = scene({ entities: 1100000, decorations: 1000000 });
  pre.config.preRender.packGpuSprites = 'preRender';
  assert.throws(() => renderQueueMemorySpec(pre), /need 4 200 000 rows in the keyed statics table/);
});

test('a scene within the portable limits never asks the GPU; one past them asks, and its limits decide', async () => {
  const { gpuLimitsForScene } = await import('../../src/render/gpuLimits.js');
  const { staticsRowsNeeded } = await import('../../src/util/sceneSharedBuffers.js');
  const calls = [];
  const probe = async (webgpu) => {
    calls.push(webgpu);
    return { maxStorageBytes: 1 << 30, maxBufferBytes: 2 ** 32, maxTextureSize: 16384 };
  };
  // Predator-sized: 44 000 entities, 100 000 queue rows.
  const small = scene({ entities: 44000 });
  assert.equal(staticsRowsNeeded(small), 88000);
  assert.equal(await gpuLimitsForScene(small.config, { rows: staticsRowsNeeded(small), lights: 10 }, probe), null);
  const edge = scene({ entities: 1397760 });
  assert.equal(staticsRowsNeeded(edge), 2795520, 'exactly the portable WebGPU rows');
  assert.equal(await gpuLimitsForScene(edge.config, { rows: staticsRowsNeeded(edge), lights: 10 }, probe), null);
  assert.deepEqual(calls, [], 'the probe was never called');
  // One row more asks it (WebGPU), and the scene then loads on the limits it got.
  const over = scene({ entities: 1397761 });
  const limits = await gpuLimitsForScene(over.config, { rows: staticsRowsNeeded(over), lights: 10 }, probe);
  assert.deepEqual(calls, [true]);
  over.gpuLimits = limits;
  assert.doesNotThrow(() => renderQueueMemorySpec(over));
  // WebGL asks with false; a probe that cannot answer leaves the portable limits, and the load fails naming them.
  const gl = scene({ entities: 2200000, backend: 'webgl' });
  assert.equal(await gpuLimitsForScene(gl.config, { rows: staticsRowsNeeded(gl), lights: 10 }, async (webgpu) => { calls.push(webgpu); return null; }), null);
  assert.deepEqual(calls, [true, false]);
  assert.throws(() => renderQueueMemorySpec(gl), /portable limits/);
  // Not keyed and not indexed: no rows, no probe.
  const none = scene({ entities: 3000000 });
  none.config.renderer.indexedSprites = false;
  assert.equal(staticsRowsNeeded(none), 0);
  // DX-ONEPATH step 1(c): where pre-render packs and sorts, its frames are keyed: the keyed table's rows.
  const pre = scene({ entities: 3000000 });
  pre.config.preRender = { packGpuSprites: 'preRender', sortSprites: 'preRender' };
  pre.config.renderer.ySort = true;
  assert.equal(staticsRowsNeeded(pre), 6000000);
});

test('lighting.maxLights: null takes every light the scene holds, up to the texture side; past it the GPU is asked', async () => {
  const { gpuLimitsForScene } = await import('../../src/render/gpuLimits.js');
  const { staticsRowsNeeded } = await import('../../src/util/sceneSharedBuffers.js');
  const calls = [];
  const probe = async (webgpu) => {
    calls.push(webgpu);
    return { maxStorageBytes: 1 << 30, maxBufferBytes: 2 ** 32, maxTextureSize: 16384 };
  };
  // 300 lamps: automatic is 300, within the portable side, so the GPU is not asked.
  const few = scene({ entities: 1000, lamps: 300, lighting: true, maxLights: null });
  assert.equal(lightsWanted(few), 300);
  assert.equal(await gpuLimitsForScene(few.config, { rows: staticsRowsNeeded(few), lights: lightsWanted(few) }, probe), null);
  resolveMaxLights(few);
  assert.equal(few.config.lighting.maxLights, 300);
  // A scene with no light still gets one column (the texture is never 0 wide).
  const none = scene({ entities: 1000, lighting: true, maxLights: null });
  resolveMaxLights(none);
  assert.equal(none.config.lighting.maxLights, 1);
  // 12 000 lamps on WebGPU: past the portable 8 192, so the GPU is asked, and its 16 384 holds them all.
  const many = scene({ entities: 20000, lamps: 12000, lighting: true, maxLights: null });
  many.gpuLimits = await gpuLimitsForScene(many.config, { rows: staticsRowsNeeded(many), lights: lightsWanted(many) }, probe);
  assert.deepEqual(calls, [true]);
  resolveMaxLights(many);
  assert.equal(many.config.lighting.maxLights, 12000);
  // A GPU that cannot answer leaves the portable side: automatic stops there (a frame keeps the nearest lights).
  const unread = scene({ entities: 20000, lamps: 12000, lighting: true, maxLights: null, backend: 'webgl' });
  resolveMaxLights(unread);
  assert.equal(unread.config.lighting.maxLights, 4096);
  // A number is kept as an override; one wider than the texture is a load error that names the side.
  const set = scene({ entities: 1000, lamps: 300, lighting: true, maxLights: 64 });
  resolveMaxLights(set);
  assert.equal(set.config.lighting.maxLights, 64);
  const wide = scene({ entities: 1000, lamps: 300, lighting: true, maxLights: 9000 });
  assert.throws(() => resolveMaxLights(wide), /lighting\.maxLights is 9000, wider than the light-data texture can be on the portable limits.*8192 texels/);
  wide.gpuLimits = { maxStorageBytes: 0, maxBufferBytes: 0, maxTextureSize: 16384 };
  assert.doesNotThrow(() => resolveMaxLights(wide));
  assert.throws(() => resolveMaxLights(scene({ maxLights: 0 })), /lighting\.maxLights must be an integer in \[1,/);
});
