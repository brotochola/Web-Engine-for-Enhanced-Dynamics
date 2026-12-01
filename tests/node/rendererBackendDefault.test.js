// DX-BACKENDDEFAULT: a scene that leaves renderer.backend unset draws with WebGL, unless it needs WebGPU (a layer with a
// compute shader, or a look shader with only a WGSL version, told by path then by source as 'auto' tells them); then it
// draws with WebGPU, and one console line says why. The scene's init decides it before the workers boot. 'webgl',
// 'webgpu' and 'auto' keep their meanings.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  assertSceneRendererConfig, normalizeRendererBackend, resolveDefaultRendererBackend,
} from '../../src/render/rendererBackend.js';
import { RENDERER_DEFAULTS } from '../../src/util/configDefaults.js';
import { Scene } from '../../src/core/scene.js';
import { quietly } from '../bench/workerHarness.mjs';

const WGSL_LOOK = '@fragment fn mainFrag() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }';
const GLSL_LOOK = 'precision mediump float;\nvoid main() { gl_FragColor = vec4(1.0); }';

function env(sources = {}) {
  const lines = [];
  const fetched = [];
  return {
    lines,
    fetched,
    env: {
      info: (m) => lines.push(m),
      fetchText: async (path) => {
        fetched.push(path);
        if (!(path in sources)) throw new Error('404');
        return sources[path];
      },
    },
  };
}

test('unset is null in the defaults and through the config check, a compute layer included', () => {
  assert.equal(RENDERER_DEFAULTS.backend, null);
  for (const value of [undefined, null, '']) assert.equal(normalizeRendererBackend(value), null);
  assert.equal(assertSceneRendererConfig({}), null);
  assert.equal(assertSceneRendererConfig({ renderer: { backend: null }, layers: { fire: { shader: { compute: 'sim' } } } }), null);
});

test('explicit values keep their meanings: webgl with a compute layer throws, and webgpu pass', () => {
  const compute = { fire: { shader: { fragment: 'fireLook', compute: 'fireSim' } } };
  assert.throws(() => assertSceneRendererConfig({ renderer: { backend: 'webgl' }, layers: compute }),
    /Layer "fire" uses a compute shader, which requires WebGPU/);
  assert.equal(assertSceneRendererConfig({ renderer: { backend: 'webgpu' }, layers: compute }), 'webgpu');
  assert.throws(() => normalizeRendererBackend('auto'), /must be "webgl" or "webgpu"/);
  assert.equal(assertSceneRendererConfig({ renderer: { backend: 'webgl' } }), 'webgl');
  assert.throws(() => normalizeRendererBackend('opengl'), /must be "webgl" or "webgpu"/);
});

test('unset without a compute layer or a WGSL-only look: WebGL, nothing said', async () => {
  const { env: e, lines } = env();
  assert.equal(await resolveDefaultRendererBackend({}, {}, e), 'webgl');
  assert.equal(await resolveDefaultRendererBackend({ layers: { plain: { zIndex: 5 } } }, {}, e), 'webgl');
  const looks = {
    water: { shader: { fragment: 'waterLook' } },
    glow: { shader: { fragment: { webgl: '/a.frag', webgpu: '/a.wgsl' } } },
    fog: { shader: { fragment: 'fogLook' } },
    bloom: { shader: { passes: [{ fragment: 'rows' }, { fragment: 'columns' }] } },
  };
  const assets = { waterLook: { webgl: '/w.frag', webgpu: '/w.wgsl' }, fogLook: '/fog.frag', rows: '/rows.frag', columns: { webgl: '/c.frag', webgpu: '/c.wgsl' } };
  assert.equal(await resolveDefaultRendererBackend({ layers: looks }, assets, e), 'webgl', 'looks with a GLSL version');
  assert.deepEqual(lines, []);
});

test('unset with a compute layer: WebGPU, one line naming the layer', async () => {
  const { env: e, lines } = env();
  const config = { layers: { plain: { zIndex: 1 }, fire: { shader: { fragment: { webgl: '/f.frag', webgpu: '/f.wgsl' }, compute: 'fireSim' } } } };
  assert.equal(await resolveDefaultRendererBackend(config, {}, e), 'webgpu');
  assert.deepEqual(lines, ['WeedJS: the scene draws with WebGPU: renderer.backend is not set and layer "fire" has a compute shader.']);
});

test('unset with a WGSL-only look: WebGPU, one line naming the layer; by path, by map, by source', async () => {
  const cases = [
    [{ heat: { shader: { fragment: 'heatLook' } } }, { heatLook: '/heat.wgsl' }, {}],
    [{ heat: { shader: { fragment: 'heatLook' } } }, { heatLook: '/heat.wgsl?v=2' }, {}],
    [{ heat: { shader: { fragment: 'heatLook' } } }, { heatLook: { webgpu: '/heat.wgsl' } }, {}],
    [{ heat: { shader: { fragment: { webgpu: '/heat.wgsl' } } } }, {}, {}],
    [{ heat: { shader: { fragment: 'heatLook' } } }, { heatLook: '/heat' }, { '/heat': WGSL_LOOK }],
    [{ fog: { shader: { fragment: 'fogLook' } }, heat: { shader: { passes: [{ fragment: 'rows' }, { fragment: 'heatLook' }] } } },
      { rows: '/rows.frag', fogLook: '/fog.frag', heatLook: '/heat.wgsl' }, {}],
  ];
  for (const [layers, assets, sources] of cases) {
    const { env: e, lines } = env(sources);
    assert.equal(await resolveDefaultRendererBackend({ layers }, assets, e), 'webgpu', JSON.stringify(layers));
    assert.deepEqual(lines, ['WeedJS: the scene draws with WebGPU: renderer.backend is not set and layer "heat"\'s look shader has only a WGSL version.']);
  }
});

test('an asset whose path names no dialect is told by its source: GLSL, or one that cannot be read, stays on WebGL', async () => {
  const { env: e, lines, fetched } = env({ '/look': GLSL_LOOK });
  assert.equal(await resolveDefaultRendererBackend({ layers: { a: { shader: { fragment: 'look' } } } }, { look: '/look' }, e), 'webgl');
  assert.deepEqual(fetched, ['/look']);
  assert.equal(await resolveDefaultRendererBackend({ layers: { a: { shader: { fragment: 'missing' } } } }, { missing: '/missing' }, e), 'webgl',
    'the load names the missing shader later');
  // A string that names no asset is not read at all: the load fails naming it (errorLookMissing).
  assert.equal(await resolveDefaultRendererBackend({ layers: { a: { shader: { fragment: '/not-an-asset.wgsl' } } } }, {}, e), 'webgl');
  assert.deepEqual(fetched, ['/look', '/missing']);
  assert.deepEqual(lines, []);
  const { env: paths, fetched: none } = env();
  await resolveDefaultRendererBackend({ layers: { a: { shader: { fragment: 'a' } }, b: { shader: { fragment: 'b' } } } }, { a: '/a.wgsl', b: '/b.frag' }, paths);
  assert.deepEqual(none, [], 'a path that names its dialect is not fetched');
});

class SilentWorker {
  constructor() {
    this.name = '';
    this.booted = [];
    this.onmessage = null;
    this.onerror = null;
  }
  postMessage(data) {
    if (data.msg === 'boot') this.booted.push(data.config.renderer.backend);
  }
  terminate() {}
}

const STOP = new Error('the test stops before the workers\' init');

/** Scene.init on real code up to createWorkers: the backend it decided, the one the renderer's boot carried, the lines. */
async function initBackend(SceneClass, sources) {
  const saved = { Worker: globalThis.Worker, fetch: globalThis.fetch, self: globalThis.self, info: console.info };
  const made = [];
  globalThis.Worker = class extends SilentWorker {
    constructor(...args) {
      super(...args);
      made.push(this);
    }
  };
  globalThis.self = globalThis;
  globalThis.fetch = async (url) => new Response(sources[String(url)] ?? 'void main() {}', { status: 200 });
  try {
    const scene = await quietly(() => new SceneClass({ canvas: { transferControlToOffscreen: () => ({}) } }));
    const constructed = scene.config.renderer.backend;
    scene.config.canvasWidth = 320;
    scene.config.canvasHeight = 180;
    scene._packBigAtlas = async () => ({ json: { frames: {}, animations: {}, meta: {} } });
    scene._installBigAtlas = () => {};
    scene.createWorkers = async function () {
      await this.preloadAssets(this.imageUrls, this.imageUrls.spritesheets || {}, this.audioUrls);
      throw STOP;
    };
    const lines = [];
    await assert.rejects(quietly(() => {
      console.info = (m) => lines.push(m);
      return scene.init();
    }), (err) => err === STOP);
    const renderer = made.find((w) => w === scene.workers.renderer);
    return { constructed, resolved: scene.config.renderer.backend, booted: renderer?.booted ?? [], lines: lines.filter((m) => /WebGPU/.test(m)) };
  } finally {
    for (const key of ['Worker', 'fetch', 'self']) {
      if (saved[key] === undefined) delete globalThis[key];
      else globalThis[key] = saved[key];
    }
    console.info = saved.info;
  }
}

const BASE = { physics: { enabled: false }, spatial: { numberOfSpatialWorkers: 1 }, logic: { numberOfLogicWorkers: 1 } };

class PlainLookScene extends Scene {
  static config = { ...BASE, layers: { glow: { zIndex: 5, shader: { fragment: 'glowLook' } } } };
  static assets = { shaders: { glowLook: { webgl: '/t/glow.frag', webgpu: '/t/glow.wgsl' } } };
}

class WgslLookScene extends Scene {
  static config = { ...BASE, layers: { glow: { zIndex: 5, shader: { fragment: 'glowLook' } } } };
  static assets = { shaders: { glowLook: '/t/glow.wgsl' } };
}

class PinnedWebgpuScene extends Scene {
  static config = { ...BASE, renderer: { backend: 'webgpu' } };
}

test('Scene.init decides an unset backend before the renderer boots: WebGL, or WebGPU for a WGSL-only look', async () => {
  const sources = { '/t/glow.frag': GLSL_LOOK, '/t/glow.wgsl': WGSL_LOOK };
  const plain = await initBackend(PlainLookScene, sources);
  assert.deepEqual(plain, { constructed: null, resolved: 'webgl', booted: ['webgl'], lines: [] });
  const wgsl = await initBackend(WgslLookScene, sources);
  assert.deepEqual(wgsl, {
    constructed: null,
    resolved: 'webgpu',
    booted: ['webgpu'],
    lines: ['WeedJS: the scene draws with WebGPU: renderer.backend is not set and layer "glow"\'s look shader has only a WGSL version.'],
  });
  const pinned = await initBackend(PinnedWebgpuScene, sources);
  assert.deepEqual(pinned, { constructed: 'webgpu', resolved: 'webgpu', booted: ['webgpu'], lines: [] });
});
