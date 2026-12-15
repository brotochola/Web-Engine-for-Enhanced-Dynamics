// DX-GPUDECALS: particle.decalsMaxMegabytes, the GPU memory the decal tiles may take, and the keys that went with the CPU path.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Scene } from '../../src/core/scene.js';
import { PARTICLE_DEFAULTS, RENDERER_DEFAULTS } from '../../src/util/configDefaults.js';
import { unknownConfigKeys } from '../../src/util/configKeys.js';

function fakeGame() {
  return { canvas: { width: 800, height: 600 } };
}

function sceneWith(particle) {
  class DecalScene extends Scene {
    static config = { lighting: { enabled: false }, particle };
  }
  return new DecalScene(fakeGame());
}

test('particle.decalsMaxMegabytes defaults to 128 MB and a scene keeps its own value, 0 (no cap) included', () => {
  assert.equal(PARTICLE_DEFAULTS.decalsMaxMegabytes, 128);
  assert.equal(sceneWith({ decals: true }).config.particle.decalsMaxMegabytes, 128);
  assert.equal(sceneWith({ decals: true, decalsMaxMegabytes: 512 }).config.particle.decalsMaxMegabytes, 512);
  assert.equal(sceneWith({ decals: true, decalsMaxMegabytes: 0 }).config.particle.decalsMaxMegabytes, 0);
});

test('particle.decalsMaxMegabytes that is not a number of megabytes warns and falls back to the default', () => {
  const warnings = [];
  const warn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    for (const bad of [-1, NaN, Infinity, '256', null]) {
      warnings.length = 0;
      const scene = sceneWith({ decals: true, decalsMaxMegabytes: bad });
      assert.equal(scene.config.particle.decalsMaxMegabytes, 128, `${String(bad)} falls back to 128`);
      assert.ok(warnings.some((w) => w.includes('particle.decalsMaxMegabytes')), `${String(bad)} warns`);
    }
  } finally {
    console.warn = warn;
  }
});

test('renderer.maxDecalTileUploadsPerFrame is gone: nothing uploads a tile, so the key is an unknown one', () => {
  assert.equal(Object.hasOwn(RENDERER_DEFAULTS, 'maxDecalTileUploadsPerFrame'), false);
  const [gone] = unknownConfigKeys({ renderer: { maxDecalTileUploadsPerFrame: 8 } });
  assert.equal(gone.path, 'renderer.maxDecalTileUploadsPerFrame');
  assert.equal(unknownConfigKeys({ particle: { decalsMaxMegabytes: 64 } }).length, 0);
});
