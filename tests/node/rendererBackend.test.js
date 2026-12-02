import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  normalizeRendererBackend,
  assertSceneRendererConfig,
  assertLookShaderCompatible,
  assertComputeShaderCompatible,
  assertLoadedShadersCompatible,
  resolveShaderPath,
  resolveShaderDialect,
  detectShaderDialectFromPath,
  detectShaderDialectFromSource,
  errorShaderFetchFailed,
  errorCompileFailed,
} from '../../src/render/rendererBackend.js';

const WGSL_LOOK = `@fragment fn mainFrag() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }`;
const GLSL_LOOK = `precision mediump float;\nvoid main() { gl_FragColor = vec4(1.0); }`;

test('normalizeRendererBackend keeps unset as null (the scene\'s init decides it, DX-BACKENDDEFAULT)', () => {
  assert.equal(normalizeRendererBackend(undefined), null);
  assert.equal(normalizeRendererBackend('webgl'), 'webgl');
  assert.equal(normalizeRendererBackend('webgpu'), 'webgpu');
});

test('invalid backend string throws a full-sentence WeedJS error', () => {
  assert.throws(
    () => normalizeRendererBackend('opengl'),
    /WeedJS: config\.renderer\.backend must be "webgl" or "webgpu"/
  );
});

test('webgl plus compute throws before workers', () => {
  assert.throws(
    () =>
      assertSceneRendererConfig({
        renderer: { backend: 'webgl' },
        layers: { fire: { shader: { fragment: 'fireLook', compute: 'fireSim' } } },
      }),
    /WeedJS: Layer "fire" uses a compute shader, which requires WebGPU/
  );
});

test('assertSceneRendererConfig rejects invalid backend and webgl+compute', () => {
  assert.throws(
    () => assertSceneRendererConfig({ renderer: { backend: 'metal' } }),
    /must be "webgl" or "webgpu"/
  );
  assert.throws(
    () =>
      assertSceneRendererConfig({
        renderer: { backend: 'webgl' },
        layers: { fire: { shader: { compute: 'sim' } } },
      }),
    /Layer "fire" uses a compute shader/
  );
  assert.equal(assertSceneRendererConfig({}), null);
});

test('look WGSL on webgl throws; GLSL on webgpu throws', () => {
  assert.throws(
    () =>
      assertLookShaderCompatible({
        backend: 'webgl',
        layerName: 'water',
        asset: 'metaball',
        path: '/demos/shaders/metaball.wgsl',
        source: WGSL_LOOK,
      }),
    /look shader "metaball" is WGSL/
  );
  assert.throws(
    () =>
      assertLookShaderCompatible({
        backend: 'webgpu',
        layerName: 'water',
        asset: 'metaball',
        path: '/demos/shaders/metaball.frag',
        source: GLSL_LOOK,
      }),
    /look shader "metaball" is GLSL/
  );
});

test('compute source must be WGSL', () => {
  assert.throws(
    () =>
      assertComputeShaderCompatible({
        layerName: 'fire',
        asset: 'fireFluid',
        path: '/shaders/fireFluid.frag',
        source: GLSL_LOOK,
      }),
    /compute shader "fireFluid" must be WGSL/
  );
});

test('path vs body dialect mismatch throws', () => {
  assert.throws(
    () => resolveShaderDialect('metaball', '/demos/shaders/metaball.frag', WGSL_LOOK),
    /does not match its contents \(file looks like GLSL, source looks like WGSL\)/
  );
});

test('loaded look/compute assets are checked against backend', () => {
  assert.throws(
    () =>
      assertLoadedShadersCompatible({
        backend: 'webgl',
        layers: { water: { shader: { fragment: 'metaball' } } },
        shaderAssets: { metaball: '/demos/shaders/metaball.wgsl' },
        loadedSources: { metaball: WGSL_LOOK },
      }),
    /renderer\.backend is "webgl"/
  );
  assert.throws(
    () =>
      assertLoadedShadersCompatible({
        backend: 'webgpu',
        layers: { fire: { shader: { fragment: 'fireLook', compute: 'fireSim' } } },
        shaderAssets: { fireLook: '/x.wgsl', fireSim: '/x.frag' },
        loadedSources: { fireLook: WGSL_LOOK, fireSim: GLSL_LOOK },
      }),
    /compute shader "fireSim" must be WGSL/
  );
  assert.throws(
    () =>
      assertLoadedShadersCompatible({
        backend: 'webgpu',
        layers: { fire: { shader: { fragment: 'fireLook' } } },
        shaderAssets: {},
        loadedSources: {},
      }),
    /look shader "fireLook" was not loaded/
  );
});

test('resolveShaderPath accepts a string or a webgl/webgpu map', () => {
  const assets = {
    rock: {
      webgl: '/demos/shaders/rockContour.frag',
      webgpu: '/demos/shaders/rockContour.wgsl',
    },
    fire: '/demos/shaders/fire.wgsl',
  };
  assert.equal(resolveShaderPath('rock', assets, 'webgl'), '/demos/shaders/rockContour.frag');
  assert.equal(resolveShaderPath('rock', assets, 'webgpu'), '/demos/shaders/rockContour.wgsl');
  assert.equal(resolveShaderPath('fire', assets, 'webgpu'), '/demos/shaders/fire.wgsl');
  assert.throws(
    () => resolveShaderPath('rock', { rock: { webgl: '/x.frag' } }, 'webgpu'),
    /has no path for renderer\.backend "webgpu"/
  );
});

test('loaded dual-map look uses the backend dialect', () => {
  const assets = {
    rockContour: {
      webgl: '/demos/shaders/rockContour.frag',
      webgpu: '/demos/shaders/rockContour.wgsl',
    },
  };
  assert.equal(
    assertLoadedShadersCompatible({
      backend: 'webgl',
      layers: { terrain: { shader: { fragment: 'rockContour' } } },
      shaderAssets: assets,
      loadedSources: { rockContour: GLSL_LOOK },
    }),
    undefined
  );
  assert.throws(
    () =>
      assertLoadedShadersCompatible({
        backend: 'webgpu',
        layers: { terrain: { shader: { fragment: 'rockContour' } } },
        shaderAssets: { rockContour: { webgl: '/x.frag', webgpu: '/x.frag' } },
        loadedSources: { rockContour: GLSL_LOOK },
      }),
    /look shader "rockContour" is GLSL/
  );
});

test('rockContour assets match backend dialect and the terrain map', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const frag = fs.readFileSync(path.join(here, '../../demos/shaders/rockContour.frag'), 'utf8');
  const wgsl = fs.readFileSync(path.join(here, '../../demos/shaders/rockContour.wgsl'), 'utf8');
  assert.equal(detectShaderDialectFromSource(frag), 'glsl');
  assert.equal(detectShaderDialectFromSource(wgsl), 'wgsl');
  const assets = {
    rockContour: {
      webgl: '/demos/shaders/rockContour.frag',
      webgpu: '/demos/shaders/rockContour.wgsl',
    },
  };
  assert.equal(resolveShaderPath('rockContour', assets, 'webgl'), '/demos/shaders/rockContour.frag');
  assert.equal(resolveShaderPath('rockContour', assets, 'webgpu'), '/demos/shaders/rockContour.wgsl');
  assertLookShaderCompatible({
    backend: 'webgl',
    layerName: 'terrain',
    asset: 'rockContour',
    path: assets.rockContour.webgl,
    source: frag,
  });
  assertLookShaderCompatible({
    backend: 'webgpu',
    layerName: 'terrain',
    asset: 'rockContour',
    path: assets.rockContour.webgpu,
    source: wgsl,
  });
});

test('detect dialect from path and source', () => {
  assert.equal(detectShaderDialectFromPath('/a/b.wgsl'), 'wgsl');
  assert.equal(detectShaderDialectFromPath('/a/b.frag'), 'glsl');
  assert.equal(detectShaderDialectFromSource(WGSL_LOOK), 'wgsl');
  assert.equal(detectShaderDialectFromSource(GLSL_LOOK), 'glsl');
});

test('compile failure message names layer, asset, and backend', () => {
  assert.match(
    errorCompileFailed('look', 'metaball', 'water', 'WebGL', new Error('syntax')).message,
    /WeedJS: Failed to compile look shader "metaball" for layer "water" on WebGL: syntax/
  );
});

test('fetch failure message names the asset and HTTP status', () => {
  assert.match(
    errorShaderFetchFailed('metaball', '/demos/shaders/metaball.frag', 404).message,
    /Failed to load shader asset "metaball" from \/demos\/shaders\/metaball\.frag \(HTTP 404\)/
  );
});

test('E-177: keyed sprite frames whichever worker packs, unless indexedSprites is off', async () => {
  const { keyedSpritesEnabled } = await import('../../src/render/rendererBackend.js');
  const config = (renderer, packGpuSprites = 'pixi') => ({ renderer, preRender: { packGpuSprites } });
  assert.equal(keyedSpritesEnabled(config({ backend: 'webgl' })), true);
  // E-187: on WebGPU too, the scatter a compute pass over the statics storage buffer.
  assert.equal(keyedSpritesEnabled(config({ backend: 'webgpu' })), true, 'WebGPU too (E-187)');
  assert.equal(keyedSpritesEnabled(config({})), true, 'unset: WebGL');
  // DX-ONEPATH step 1(c): pre-render runs the same keyed kernel.
  assert.equal(keyedSpritesEnabled(config({ backend: 'webgl' }, 'preRender')), true, 'pre-render packs');
  assert.equal(keyedSpritesEnabled(config({ backend: 'webgl' }, 'prerender')), false, 'no such worker');
  assert.equal(keyedSpritesEnabled(config({ backend: 'webgl', indexedSprites: false })), false, 'switched off');
  assert.equal(keyedSpritesEnabled(null), false);
});

test('the keyed statics table holds what the GPU holds (WebGPU: storage binding within the buffer; WebGL: the texture)', async () => {
  const { keyedStaticsMax, INDEXED_SPRITES_MAX_WEBGL, INDEXED_SPRITES_MAX_WEBGPU } = await import('../../src/render/rendererBackend.js');
  const config = (backend) => ({ renderer: { backend } });
  const MIB = 1024 * 1024;
  // No limits (a page that could not ask): the portable ones.
  assert.equal(keyedStaticsMax(config(undefined)), INDEXED_SPRITES_MAX_WEBGL);
  assert.equal(keyedStaticsMax(config('webgl')), INDEXED_SPRITES_MAX_WEBGL);
  assert.equal(keyedStaticsMax(config('webgpu')), INDEXED_SPRITES_MAX_WEBGPU);
  assert.equal(INDEXED_SPRITES_MAX_WEBGPU % 1024, 0, 'whole texture rows, which the table rounds up to');
  assert.ok(INDEXED_SPRITES_MAX_WEBGPU * 48 <= 128 * MIB);
  // A real GPU's: Chrome's desktop adapter binds 1 GiB or more (4 GiB buffers).
  const gtx = { maxStorageBytes: 1024 * MIB, maxBufferBytes: 4096 * MIB, maxTextureSize: 16384 };
  assert.equal(keyedStaticsMax(config('webgpu'), gtx), Math.floor(1024 * MIB / 48 / 1024) * 1024);
  assert.equal(keyedStaticsMax(config('webgl'), gtx), 16384 * 1024, 'WebGL: MAX_TEXTURE_SIZE rows of 1 024');
  // The buffer's own size bounds a binding that is larger.
  assert.equal(keyedStaticsMax(config('webgpu'), { maxStorageBytes: 1024 * MIB, maxBufferBytes: 256 * MIB }), Math.floor(256 * MIB / 48 / 1024) * 1024);
  // A limit the GPU does not report counts the portable one; a texture narrower than the table's 3 072 texels holds none.
  assert.equal(keyedStaticsMax(config('webgpu'), { maxStorageBytes: 0, maxBufferBytes: 0, maxTextureSize: 16384 }), INDEXED_SPRITES_MAX_WEBGPU);
  assert.equal(keyedStaticsMax(config('webgl'), { maxStorageBytes: 0, maxBufferBytes: 0, maxTextureSize: 2048 }), 0);
});

test('a scene whose keyed statics do not fit the GPU is a load error naming the numbers, never split frames', async () => {
  const { assertKeyedStaticsFit, keyedStaticsError, keyedStaticsNeed, keyedRowsDeviceError, INDEXED_SPRITES_MAX_WEBGPU } =
    await import('../../src/render/rendererBackend.js');
  const webgpu = { renderer: { backend: 'webgpu' } };
  const parts = { entities: 1048575, decorations: 200000, liquidFun: 0, particles: 500000, maxSprites: 1048575 };
  assert.equal(keyedStaticsNeed(parts), 1048575 + 200000 + 500000 + 1048575);
  // The portable binding holds 2 795 520; this scene needs 2 797 150: one entity pool less and it fits.
  assert.throws(() => assertKeyedStaticsFit(webgpu, parts), (e) => {
    assert.match(e.message, /need 2 797 150 rows in the keyed statics table/);
    assert.match(e.message, /1 048 575 entities \+ 200 000 decoration slots \+ 500 000 particle slots \+ 1 048 575 queue rows/);
    assert.match(e.message, /storage binding on the portable limits.*134 217 728 bytes, 48 a row.*holds 2 795 520/);
    assert.match(e.message, /Lower the entity pools, decoration\.maxDecorations, particle\.maxParticles/);
    return true;
  });
  assert.equal(keyedStaticsError(webgpu, { ...parts, entities: 1000000 }), null);
  // The same scene on a GPU that binds 1 GiB loads, and the message says whose limit it was.
  const gtx = { maxStorageBytes: 1073741824, maxBufferBytes: 4294967296, maxTextureSize: 16384 };
  assert.equal(keyedStaticsError(webgpu, parts, gtx), null);
  const tooBig = { entities: 1048575, decorations: 1048575, liquidFun: 1048575, particles: 1048575, maxSprites: 20000000 };
  assert.match(keyedStaticsError(webgpu, tooBig, gtx), /storage binding on this GPU \(1 073 741 824 bytes/);
  // WebGL: 4 096 rows of 1 024 by default (4 194 304).
  const webgl = { renderer: { backend: 'webgl' } };
  assert.match(keyedStaticsError(webgl, { entities: 3000000, maxSprites: 1200000 }), /holds 4 194 304/);
  assert.equal(keyedStaticsError(webgl, { entities: 3000000, maxSprites: 1200000 }, { maxTextureSize: 8192 }), null);
  assert.match(keyedStaticsError(webgl, { entities: 10, maxSprites: 10 }, { maxTextureSize: 2048 }), /MAX_TEXTURE_SIZE 2 048/);
  // The device Pixi drew with must hold the table the page sized: the same text.
  assert.equal(keyedRowsDeviceError(true, INDEXED_SPRITES_MAX_WEBGPU, null), null);
  assert.match(keyedRowsDeviceError(true, INDEXED_SPRITES_MAX_WEBGPU + 1024, null), /the keyed statics table has 2 796 544 rows/);
  assert.equal(keyedRowsDeviceError(false, 5000000, { maxTextureSize: 8192 }), null);
  assert.match(keyedRowsDeviceError(false, 5000000, { maxTextureSize: 4096 }), /MAX_TEXTURE_SIZE 4 096.*holds 4 194 304/);
});

test('a string shader.fragment that names no asset is a load error (no path is read)', () => {
  assert.throws(
    () => assertLoadedShadersCompatible({
      backend: 'webgl',
      layers: { fog: { shader: { fragment: '/fog.frag' } } },
      shaderAssets: {},
      loadedSources: {},
    }),
    /Layer "fog" look shader "\/fog\.frag" was not loaded\. Add it to static\.assets\.shaders\./
  );
});
