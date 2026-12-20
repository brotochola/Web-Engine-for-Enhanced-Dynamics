import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createSceneSharedBuffers,
  computeAutoMaxVisibleRenderables,
  resolveMaxSpriteInstances,
  resolveMaxVisibleRenderables,
  validateSceneSharedBufferConfig,
  MAX_SPATIAL_CELLS,
} from '../../src/util/sceneSharedBuffers.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { FlashComponent } from '../../src/components/flashComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';

function createValidationScene(overrides = {}) {
  const scene = {
    totalEntityCount: 10,
    nextComponentId: 3,
    registeredClasses: [
      { class: class TestEntityA {}, startIndex: 0, count: 5 },
      { class: class TestEntityB {}, startIndex: 5, count: 5 },
    ],
    config: {
      worldWidth: 1024,
      worldHeight: 1024,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticlesPerThread: 10 },
      decoration: { maxDecorations: 10 },
      bullet: { maxBullets: 10 },
      physics: { maxJoints: 10 },
      spatial: {
        cellSize: 128,
        maxNeighbors: 32,
        maxEntitiesPerCell: 64,
        rowsPerBlock: 2,
        numberOfSpatialWorkers: 1,
      },
      lighting: { enabled: false, maxLights: 10, shadows: false },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: 100 },
      layers: {},
    },
    buffers: { componentData: {} },
    views: {},
    camera: { zoom: 1, x: 0, y: 0 },
    inputBufferSize: 1,
    keyMap: {},
    updateKeyboardBuffer() {},
  };

  return {
    ...scene,
    ...overrides,
    config: {
      ...scene.config,
      ...(overrides.config || {}),
      particle: { ...scene.config.particle, ...(overrides.config?.particle || {}) },
      decoration: { ...scene.config.decoration, ...(overrides.config?.decoration || {}) },
      bullet: { ...scene.config.bullet, ...(overrides.config?.bullet || {}) },
      physics: { ...scene.config.physics, ...(overrides.config?.physics || {}) },
      spatial: { ...scene.config.spatial, ...(overrides.config?.spatial || {}) },
      lighting: { ...scene.config.lighting, ...(overrides.config?.lighting || {}) },
      renderer: { ...scene.config.renderer, ...(overrides.config?.renderer || {}) },
    },
  };
}

test('createSceneSharedBuffers rejects entity counts that exceed Uint16 storage', () => {
  const scene = createValidationScene({ totalEntityCount: 65536 });

  assert.throws(
    () => createSceneSharedBuffers(scene),
    /totalEntityCount must be an integer in \[0, 65535\]/
  );
});

test('createSceneSharedBuffers rejects maxEntitiesPerCell values that exceed Uint8 cell counts', () => {
  const scene = createValidationScene({
    config: { spatial: { maxEntitiesPerCell: 256 } },
  });

  assert.throws(
    () => createSceneSharedBuffers(scene),
    /spatial\.maxEntitiesPerCell must be an integer in \[1, 255\]/
  );
});

test('createSceneSharedBuffers rejects spatial grids with too many cells for Uint16 caches', () => {
  const scene = createValidationScene({
    config: {
      worldWidth: 70000,
      worldHeight: 70000,
      spatial: { cellSize: 1 },
    },
  });

  assert.throws(
    () => createSceneSharedBuffers(scene),
    /spatial grid columns must be an integer in \[1, 65535\]/
  );
});

test('validateSceneSharedBufferConfig accepts a 512 by 512 spatial hash', () => {
  const scene = createValidationScene({
    config: {
      worldWidth: 4096,
      worldHeight: 4096,
      spatial: { cellSize: 8 },
    },
  });
  assert.doesNotThrow(() => validateSceneSharedBufferConfig(scene));
});

test('validateSceneSharedBufferConfig rejects one cell past the spatial ceiling', () => {
  const atCap = createValidationScene({
    config: {
      worldWidth: 1024,
      worldHeight: 1024,
      spatial: { cellSize: 1 },
    },
  });
  assert.doesNotThrow(() => validateSceneSharedBufferConfig(atCap));

  const past = createValidationScene({
    config: {
      worldWidth: 1025,
      worldHeight: 1025,
      spatial: { cellSize: 1 },
    },
  });
  assert.throws(
    () => validateSceneSharedBufferConfig(past),
    new RegExp(`spatial total cells must be an integer in \\[1, ${MAX_SPATIAL_CELLS}\\]`)
  );
});

test('validateSceneSharedBufferConfig takes particle.maxParticlesPerThread from 0 to 1 048 575 and refuses any other', () => {
  const sceneOf = (maxParticles) => createValidationScene({ config: { particle: { maxParticlesPerThread: maxParticles } } });
  for (const maxParticles of [0, 1, 20000, 1048575]) {
    assert.doesNotThrow(() => validateSceneSharedBufferConfig(sceneOf(maxParticles)), `${maxParticles}`);
  }
  for (const maxParticles of [1048576, 3e9, Infinity, -1, 1.5, NaN]) {
    assert.throws(
      () => validateSceneSharedBufferConfig(sceneOf(maxParticles)),
      /particle\.maxParticlesPerThread must be an integer in \[0, 1048575\]/,
      `${maxParticles}`,
    );
  }
});

test('computeAutoMaxVisibleRenderables matches pool formula', () => {
  const scene = createValidationScene({
    totalEntityCount: 100,
    config: {
      particle: { maxParticlesPerThread: 50 },
      decoration: { maxDecorations: 20 },
      bullet: { maxBullets: 10 },
      lighting: { enabled: false },
      renderer: { maxVisibleRenderables: null },
    },
  });
  // 100 + 20 + 10*2 + 0 glow + 0 adobe: the particles are drawn without a queue row
  assert.equal(computeAutoMaxVisibleRenderables(scene), 140);
});

test('computeAutoMaxVisibleRenderables counts a glow row for each entity of a LightEmitter class, not every entity', () => {
  const config = {
    particle: { maxParticlesPerThread: 0 },
    decoration: { maxDecorations: 0 },
    bullet: { maxBullets: 0 },
    lighting: { enabled: true },
  };
  const scene = createValidationScene({
    totalEntityCount: 100,
    registeredClasses: [
      { class: class Lamp {}, startIndex: 0, count: 10, components: [LightEmitter] },
      { class: class Prop {}, startIndex: 10, count: 90, components: [] },
    ],
    config,
  });
  // 100 entities + 10 glow rows (the lamps), not 100
  assert.equal(computeAutoMaxVisibleRenderables(scene), 110);
  // lighting off: a LightEmitter class still glows (the collect does not look at lighting.enabled)
  scene.config.lighting.enabled = false;
  assert.equal(computeAutoMaxVisibleRenderables(scene), 110);
  // no class lists a LightEmitter: no glow rows
  scene.registeredClasses = [{ class: class Prop {}, startIndex: 0, count: 100, components: [] }];
  assert.equal(computeAutoMaxVisibleRenderables(scene), 100);
});

test('computeAutoMaxVisibleRenderables counts decorations once, and every LightEmitter pool', () => {
  const scene = createValidationScene({
    totalEntityCount: 300,
    registeredClasses: [
      { class: class Lamp {}, startIndex: 0, count: 100, components: [LightEmitter] },
      { class: class Flash {}, startIndex: 100, count: 200, components: [LightEmitter, FlashComponent] },
    ],
    config: {
      decoration: { maxDecorations: 20 },
      bullet: { maxBullets: 0 },
      lighting: { enabled: true },
    },
  });
  // 300 entities + 20 decorations + 300 glow rows
  assert.equal(computeAutoMaxVisibleRenderables(scene), 300 + 20 + 300);
});

// E-678: a piece character is one queue row; its layers are sprite instances.
test('a piece character is one auto row, and its largest frame\'s layers are sprite instances', () => {
  AdobeAnimRegistry.clearForSceneUnload();
  AdobeAnimRegistry.register('testAsset', {
    framePieceCount: new Uint16Array([3, 8, 2]),
  });

  const scene = createValidationScene({
    totalEntityCount: 10,
    registeredClasses: [
      {
        class: class AdobeEnt {},
        startIndex: 0,
        count: 10,
        components: [AdobeAnimComponent],
      },
    ],
    config: {
      particle: { maxParticlesPerThread: 0 },
      decoration: { maxDecorations: 0 },
      bullet: { maxBullets: 0 },
      lighting: { enabled: false },
    },
  });
  assert.equal(computeAutoMaxVisibleRenderables(scene), 10, 'a row a character');
  // Auto rows (10), and 10 + 10*(8-1) = 80 instances.
  scene.config.renderer = { maxVisibleRenderables: null };
  assert.equal(resolveMaxSpriteInstances(scene), 80, 'its layers past its row');
  assert.equal(scene.config.renderer.maxVisibleRenderables, 10, 'the rows the scene keeps');
  // Rows set below the characters' pool: as many roots as rows can be drawn, each with its layers.
  scene.config.renderer = { maxVisibleRenderables: 4 };
  assert.equal(resolveMaxSpriteInstances(scene), 4 + 4 * 7);
  AdobeAnimRegistry.clearForSceneUnload();
});

test('resolveMaxVisibleRenderables keeps explicit override', () => {
  const scene = createValidationScene({
    totalEntityCount: 100,
    config: {
      particle: { maxParticlesPerThread: 50 },
      decoration: { maxDecorations: 20 },
      bullet: { maxBullets: 10 },
      renderer: { maxVisibleRenderables: 100 },
    },
  });
  assert.equal(resolveMaxVisibleRenderables(scene), 100);
  assert.equal(scene.config.renderer.maxVisibleRenderables, 100);
});

test('resolveMaxVisibleRenderables auto-fills null', () => {
  const scene = createValidationScene({
    totalEntityCount: 100,
    config: {
      particle: { maxParticlesPerThread: 50 },
      decoration: { maxDecorations: 20 },
      bullet: { maxBullets: 10 },
      lighting: { enabled: false },
      renderer: { maxVisibleRenderables: null },
    },
  });
  assert.equal(resolveMaxVisibleRenderables(scene), 140);
  assert.equal(scene.config.renderer.maxVisibleRenderables, 140);
});

test('a custom sprite layer\'s queue buffers and collector are regions of the render-queue memory', () => {
  const scene = createValidationScene({ config: { layers: { fx: {}, sparks: {} } } });
  // What a full build reads besides the validation's fields.
  Object.assign(scene, { componentPools: {}, preInitializeEntityTypeArrays() {}, constructor: { queries: [] } });
  createSceneSharedBuffers(scene);
  const rqm = scene.renderQueueMemory;
  const queues = Object.values(scene.customLayerRenderQueues);
  assert.equal(queues.length, 2, 'both layers have a queue');
  const placed = rqm.layout.emit.customLayers;
  assert.equal(placed.length, 2);
  const starts = [];
  for (const q of queues) {
    assert.equal(q.dataA, rqm.buffer, `${q.layerName}: buffer A is the memory's`);
    assert.equal(q.dataB, rqm.buffer, `${q.layerName}: buffer B too`);
    for (const at of [q.dataAByte, q.dataBByte, q.collectorByte]) {
      assert.ok(at > 0 && at % 64 === 0, `${q.layerName}: ${at} is a line of the memory`);
      starts.push(at);
    }
    assert.ok(placed.some((c) => c.layerId === q.layerId && c.maxItems === q.maxItems), `${q.layerName}: in the layout`);
  }
  assert.equal(new Set(starts).size, starts.length, 'no two regions share a start');
  assert.ok(!starts.includes(rqm.layout.queueAByte) && !starts.includes(rqm.layout.queueBByte), 'apart from the entities queue');
});

test('without the bullet tick\'s regions, BulletComponent is one of the emit\'s blocks', () => {
  // No spatial worker: the bullet tick has no grid to cast against, so its regions are not made.
  const scene = createValidationScene({ config: { spatial: { numberOfSpatialWorkers: 0 }, bullet: { maxBullets: 40 } } });
  Object.assign(scene, { componentPools: {}, preInitializeEntityTypeArrays() {}, constructor: { queries: [] } });
  createSceneSharedBuffers(scene);
  const rqm = scene.renderQueueMemory;
  assert.equal(rqm.layout.collect?.bullets ?? null, null, 'no bullet tick regions');
  const at = rqm.layout.emit.bulletComponentByte;
  assert.ok(at > 0 && at % 64 === 0, `a block of the memory (${at})`);
  assert.equal(scene.buffers.componentData.BulletComponent, rqm.buffer);
  assert.equal(scene.buffers.componentDataByte.BulletComponent, at);
});
