import test from 'node:test';
import assert from 'node:assert/strict';
import { readEngineShaders } from '../../scripts/buildBundle.js';
import {
  ENGINE_SHADERS_GLSL, ENGINE_SHADERS_WGSL, PARTICLE_SHADERS_GLSL, PARTICLE_SHADERS_WGSL,
} from '../../src/render/engineShaderFiles.js';

// An npm install ships dist/ only: every shader the renderer fetches must be in the bundle.
test('bundles embed every engine shader the renderer fetches', () => {
  const embedded = readEngineShaders();
  const tables = [ENGINE_SHADERS_GLSL, ENGINE_SHADERS_WGSL, PARTICLE_SHADERS_GLSL, PARTICLE_SHADERS_WGSL];
  const files = tables.flat().map(([, file]) => file);
  assert.ok(files.length > 30, `found ${files.length} files`);
  for (const file of files) {
    const p = '/src/shaders/' + file;
    assert.ok(embedded[p] && embedded[p].trim().length > 0, `${p} is not embedded`);
  }
  for (const table of tables) {
    const keys = table.map(([key]) => key);
    assert.equal(new Set(keys).size, keys.length, 'one file a key');
  }
});

// The renderer's real _fetchEngineShaders and _fetchParticleShaders, served from src/shaders by a stub fetch.
test("the renderer fetches each backend's table into its _engineShaders keys", async () => {
  const { loadWorker, cloneWorker } = await import('../bench/workerHarness.mjs');
  const { additiveFragGlsl } = await import('../../src/render/shaderVariants.js');
  const embedded = readEngineShaders();
  const saved = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(url);
    const text = embedded[url];
    return { ok: text !== undefined, status: text === undefined ? 404 : 200, text: async () => text };
  };
  try {
    const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
    for (const webgpu of [false, true]) {
      const px = cloneWorker(shared);
      px._useWebGpu = webgpu;
      asked.length = 0;
      await px._fetchEngineShaders();
      await px._fetchParticleShaders({ gpuParticles: { layers: [{}] } });
      const tables = webgpu ? [ENGINE_SHADERS_WGSL, PARTICLE_SHADERS_WGSL] : [ENGINE_SHADERS_GLSL, PARTICLE_SHADERS_GLSL];
      const pairs = tables.flat();
      assert.deepEqual(asked.sort(), pairs.map(([, file]) => '/src/shaders/' + file).sort());
      for (const [key] of pairs) assert.ok(px._engineShaders[key].length > 0, key);
      if (!webgpu) {
        assert.equal(px._engineShaders.spriteFragAdd, additiveFragGlsl(px._engineShaders.spriteFrag));
        assert.equal(px._engineShaders.gpuParticleFragAdd, additiveFragGlsl(px._engineShaders.gpuParticleFrag));
      }
    }
  } finally {
    globalThis.fetch = saved;
  }
});
