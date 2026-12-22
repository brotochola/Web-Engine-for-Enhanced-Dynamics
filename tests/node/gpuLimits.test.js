import test from 'node:test';
import assert from 'node:assert/strict';

import { limitsOfGl, limitsOfRenderer, limitsOfWebGpu, probeGpuLimits } from '../../src/render/gpuLimits.js';

// The GPU's limits that size the keyed statics table: read on the page before the queue is sized, and from the renderer's
// device once it exists.

const GIB = 1024 * 1024 * 1024;

async function withGlobals(values, fn) {
  const saved = new Map();
  for (const name of Object.keys(values)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    return await fn();
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

test('a WebGPU adapter\'s limits are the storage binding, the buffer size and the largest 2D texture', () => {
  assert.deepEqual(
    limitsOfWebGpu({ maxStorageBufferBindingSize: GIB, maxBufferSize: 4 * GIB, maxTextureDimension2D: 16384, maxBindGroups: 4 }),
    { maxStorageBytes: GIB, maxBufferBytes: 4 * GIB, maxTextureSize: 16384 },
  );
  assert.deepEqual(limitsOfWebGpu({}), { maxStorageBytes: 0, maxBufferBytes: 0, maxTextureSize: 0 }, 'a limit not reported is 0');
  assert.equal(limitsOfWebGpu(undefined), null);
});

test('a WebGL context\'s limit is MAX_TEXTURE_SIZE', () => {
  const gl = { MAX_TEXTURE_SIZE: 0x0d33, getParameter: (p) => (p === 0x0d33 ? 16384 : 0) };
  assert.deepEqual(limitsOfGl(gl), { maxStorageBytes: 0, maxBufferBytes: 0, maxTextureSize: 16384 });
  assert.equal(limitsOfGl(null), null);
});

test('the renderer\'s limits come from its device (WebGPU) or its context (WebGL)', () => {
  const renderer = {
    gpu: { device: { limits: { maxStorageBufferBindingSize: GIB, maxBufferSize: 2 * GIB, maxTextureDimension2D: 8192 } } },
    gl: { MAX_TEXTURE_SIZE: 1, getParameter: () => 4096 },
  };
  assert.deepEqual(limitsOfRenderer(renderer, true), { maxStorageBytes: GIB, maxBufferBytes: 2 * GIB, maxTextureSize: 8192 });
  assert.deepEqual(limitsOfRenderer(renderer, false), { maxStorageBytes: 0, maxBufferBytes: 0, maxTextureSize: 4096 });
  assert.equal(limitsOfRenderer(undefined, true), null);
  assert.equal(limitsOfRenderer({}, false), null);
});

test('the page asks the adapter it will draw with (WebGPU) or a context it loses at once (WebGL)', async () => {
  const asked = [];
  const adapter = { limits: { maxStorageBufferBindingSize: GIB, maxBufferSize: 4 * GIB, maxTextureDimension2D: 16384 } };
  const navigator = { gpu: { requestAdapter: async (opts) => { asked.push(opts); return adapter; } } };
  const webgpu = await withGlobals({ navigator }, () => probeGpuLimits(true));
  assert.deepEqual(webgpu, { maxStorageBytes: GIB, maxBufferBytes: 4 * GIB, maxTextureSize: 16384 });
  assert.deepEqual(asked, [{ powerPreference: 'high-performance' }], 'the renderer device\'s power preference');

  let lost = 0;
  class FakeCanvas {
    getContext(kind, attributes) {
      assert.equal(kind, 'webgl2');
      assert.equal(attributes.powerPreference, 'high-performance');
      return {
        MAX_TEXTURE_SIZE: 7,
        getParameter: () => 8192,
        getExtension: (name) => (name === 'WEBGL_lose_context' ? { loseContext: () => { lost++; } } : null),
      };
    }
  }
  const webgl = await withGlobals({ OffscreenCanvas: FakeCanvas }, () => probeGpuLimits(false));
  assert.deepEqual(webgl, { maxStorageBytes: 0, maxBufferBytes: 0, maxTextureSize: 8192 });
  assert.equal(lost, 1, 'the question\'s context is lost');
});

test('on Windows the adapter is asked without a power preference, which Chrome ignores there and warns about', async () => {
  const adapter = { limits: {} };
  for (const where of [{ userAgentData: { platform: 'Windows' } }, { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }]) {
    const asked = [];
    const navigator = { ...where, gpu: { requestAdapter: async (opts) => { asked.push(opts); return adapter; } } };
    await withGlobals({ navigator }, () => probeGpuLimits(true));
    assert.deepEqual(asked, [{}], JSON.stringify(where));
  }
  const asked = [];
  const navigator = { userAgentData: { platform: 'Linux' }, gpu: { requestAdapter: async (opts) => { asked.push(opts); return adapter; } } };
  await withGlobals({ navigator }, () => probeGpuLimits(true));
  assert.deepEqual(asked, [{ powerPreference: 'high-performance' }], 'elsewhere it still asks for the fast GPU');
});

test('a page that cannot ask (no WebGPU, no context, an adapter that refuses) gets null: the portable limits', async () => {
  assert.equal(await withGlobals({ navigator: {} }, () => probeGpuLimits(true)), null);
  assert.equal(await withGlobals({ navigator: { gpu: { requestAdapter: async () => null } } }, () => probeGpuLimits(true)), null);
  assert.equal(await withGlobals({ navigator: { gpu: { requestAdapter: async () => { throw new Error('no'); } } } }, () => probeGpuLimits(true)), null);
  assert.equal(await probeGpuLimits(false), null, 'node: no canvas');
});
