import test from 'node:test';
import assert from 'node:assert/strict';
import { readEngineShader } from './engineShaderSources.mjs';
import { ENGINE_SHADERS_GLSL, ENGINE_SHADERS_WGSL } from '../../src/render/engineShaderFiles.js';
import { INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { GPU_SPACE_SCREEN, makePackContext } from '../../src/render/gpuQueueLayout.js';
import { instancedSpriteGpuProgram } from '../../src/render/webgpu/instancedSpriteWgsl.js';
import { Container, GpuProgram } from '../../src/vendor/pixi.min.js';
import { Layer } from '../../src/core/layer.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';

const wgsl = readEngineShader('instancedSprite.wgsl');

/** A plain sprite batch on the default backend (WebGPU, whose programs build in Node). */
const batch = (opts = {}) => new InstancedSpriteBatch({ capacity: 4, label: 'pma', shaders: { sprite: wgsl }, ...opts });

/** The Pixi worker's own copy for one test: the harness hands out one instance, and a stub would outlive the test. */
const pixi = async () => cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));

test('normal fragment scales PMA rgb by instance alpha without re-multiplying tex.a', () => {
  // N-418: |alpha| scales the colour; a negative one (an additive frame) writes alpha 0.
  assert.match(wgsl, /let ia = abs\(in\.vColor\.a\);/);
  assert.match(wgsl, /let a = select\(t\.a \* ia, 0\.0, in\.vColor\.a < 0\.0\);/);
  assert.match(
    wgsl,
    /return vec4<f32>\(t\.rgb \* in\.vColor\.rgb \* ia, a\);/
  );
  assert.doesNotMatch(wgsl, /finalColor = c;/);
});

test('sprite fragment blends; it does not discard', () => {
  assert.match(wgsl, /fn mainFrag\(in: VertexOut\)[\s\S]*?return vec4<f32>\(t\.rgb \* in\.vColor\.rgb \* ia, a\);/);
  assert.doesNotMatch(wgsl, /fn mainFrag\(in: VertexOut\)[\s\S]*?discard/);
  assert.doesNotMatch(wgsl, /aInstAlphaCut/);
});

test('a batch draws on WebGPU by default: premultiplied rows with mainFrag, additive ones with mainFragAdd', () => {
  const pma = batch();
  assert.equal(pma._useWebGpu, true);
  assert.equal(pma.shader.gpuProgram.fragment.entryPoint, 'mainFrag');
  assert.equal(batch({ premultiplyAlpha: false }).shader.gpuProgram.fragment.entryPoint, 'mainFragAdd');
});

test('additive fragment scales PMA rgb by instance alpha, alpha forced 0', () => {
  assert.match(wgsl, /return vec4<f32>\(t\.rgb \* in\.vColor\.rgb \* abs\(in\.vColor\.a\), 0\.0\);/);
});

test('vertex shader uses aInstRotCS without cos/sin of angle', () => {
  assert.match(wgsl, /@location\(4\) aInstRotCS: vec2<f32>/);
  assert.match(wgsl, /let c = aInstRotCS\.x;/);
  assert.doesNotMatch(wgsl, /cos\(aInstRot\)/);
  // The row carries cos and sin, not an angle.
  assert.equal(INSTANCED_SPRITE_FLOATS, 15);
  assert.doesNotMatch(wgsl, /aInstAlphaCut/);
  assert.match(wgsl, /aInstTileInv/);
  assert.match(wgsl, /aInstTileOff/);
  assert.match(wgsl, /out\.vPlace = weedPlace\(out\.vLocal, out\.vWorld, aInstTileInv, aInstTileOff\);/);
  assert.match(wgsl, /uTileWorld: vec4<f32>/);
  assert.match(wgsl, /select\(world, world \* uniforms\.uTileWorld\.z \+ uniforms\.uTileWorld\.xy, uniforms\.uTileWorld\.w > 0\.5\)/);
  assert.match(wgsl, /textureLoad\(uTexLut/);
  assert.match(wgsl, /bitcast<u32>\(aInstTintBits\)/);
  assert.match(wgsl, /@group\(2\) @binding\(2\) var uTexLut/);
});

test('the LUT is bound as an unfilterable float texture (RGBA32F), the program textureLoads it', () => {
  const lutOf = (program) => program.gpuLayout[2].find((entry) => entry.binding === 2);
  assert.equal(lutOf(instancedSpriteGpuProgram(GpuProgram, wgsl, 'mainFrag', 'lut')).texture.sampleType, 'unfilterable-float');
  assert.equal(lutOf(batch().shader.gpuProgram).texture.sampleType, 'unfilterable-float');
});

test('uTileWorld is four floats, and each upload\'s setup turns world tiling off (w = 0)', () => {
  const b = batch();
  const tileWorld = b.shader.resources.uniforms.uniforms.uTileWorld;
  assert.ok(tileWorld instanceof Float32Array && tileWorld.length === 4);
  tileWorld.set([5, 6, 2, 1]);
  b._beginUpload({ count: 2 }, null);
  assert.deepEqual(Array.from(tileWorld), [0, 0, 1, 0]);
});

test('an upload\'s setup reuses the batch\'s one pack context; an empty queue hides the batch', () => {
  const b = batch();
  const world = b._beginUpload({ count: 3 }, null);
  assert.equal(world, b._uploadCtx);
  assert.equal(world.useScreen, false);
  const screen = b._beginUpload({ count: 3 }, { space: GPU_SPACE_SCREEN });
  assert.equal(screen, world, 'the same object, not one a call');
  assert.equal(screen.useScreen, true);
  assert.equal(b._beginUpload({ count: 0 }, null), null);
  assert.equal(b.geometry.instanceCount, 0);
  assert.equal(b.mesh.visible, false);
});

test('the batch writes depth unless told not to', () => {
  assert.equal(batch().mesh.state.depthMask, true);
  assert.equal(batch({ depthMask: false }).mesh.state.depthMask, false);
});

test('makePackContext: excludeType0/1 filter a queue with types; an index list skips the filter and sets the scan', () => {
  const q = { count: 6 };
  const type = new Uint8Array(6);
  const ex = makePackContext(q, { type, excludeType0: 3, excludeType1: 1 }, 8, {});
  assert.deepEqual([ex.exclude0, ex.exclude1, ex.hasExclude, ex.filterTypes], [3, 1, true, true]);
  const none = makePackContext(q, { type }, 8, {});
  assert.deepEqual([none.exclude0, none.exclude1, none.hasExclude, none.filterTypes], [-1, -1, false, false]);
  const indices = Uint32Array.of(4, 1);
  const listed = makePackContext(q, { type, excludeType0: 3, indices, indexCount: 2 }, 8, {});
  assert.equal(listed.useIndices, true);
  assert.equal(listed.indices, indices);
  assert.equal(listed.filterTypes, false, 'the list was filtered when it was made');
  assert.equal(listed.scanCount, 2);
});

test('empty instanced meshes stay hidden and are not RT roots (WebGPU instanceCount 0)', async () => {
  // N-256 PW-4: emptyInstancedMesh is the MESH layers' module's, which the worker imports.
  const { emptyInstancedMesh } = await import('../../src/render/pixi/meshLayers.js');
  assert.equal(emptyInstancedMesh(null), false);
  assert.equal(emptyInstancedMesh({}), false);
  assert.equal(emptyInstancedMesh({ geometry: { instanceCount: 1 } }), false);
  assert.equal(emptyInstancedMesh({ geometry: { instanceCount: 0 } }), true);

  const px = await pixi();
  Layer.reset();
  try {
    Layer.initializeFromConfig({ bg: {} }, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
    // A layer's display object shows with its layer, unless it is an instanced mesh with no instance.
    const sprite = { visible: true };
    px._applyLayerPresentation('bg', sprite);
    assert.equal(sprite.visible, true);
    const emptyMesh = { visible: true, geometry: { instanceCount: 0 } };
    px._applyLayerPresentation('bg', emptyMesh);
    assert.equal(emptyMesh.visible, false);
    const filled = { visible: false, geometry: { instanceCount: 4 } };
    px._applyLayerPresentation('bg', filled);
    assert.equal(filled.visible, true);
    Layer.get('bg').visible = false;
    px._applyLayerPresentation('bg', filled);
    assert.equal(filled.visible, false);
  } finally {
    Layer.reset();
  }

  // A target with nothing to draw is cleared by drawing the worker's empty container, not an empty mesh.
  const drawn = [];
  px._submitRender = (opts) => drawn.push(opts.container);
  px.sunMapRT = { label: 'sun-map' };
  px.shadowMaps.sunMapDrew = false;
  px.shadowMaps.sunMapClear = false;
  px.shadowMaps._clearSunMapIfEmpty();
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0], px._rtEmptyContainer);
  assert.ok(drawn[0] instanceof Container && drawn[0].children.length === 0);
});

test('entity uploads read the render queue\'s repeat and tile columns', async () => {
  const px = await pixi();
  const columns = {};
  for (const name of [
    'count', 'x', 'y', 'scaleX', 'scaleY', 'rotC', 'rotS', 'z', 'alpha', 'tint', 'textureId', 'anchorX', 'anchorY', 'type',
    'repeatX', 'repeatY', 'tileMode', 'tileOffsetU', 'tileOffsetV', 'tileMulX', 'tileMulY', 'repeats', 'sortKey',
  ]) columns[name] = new Float32Array(2);
  px.renderQueueBuffers = [columns];
  for (const name of ['_sortKeyU32ByBuf', 'renderQueueCameraBuffers', 'renderQueuePoseReadyBuffers', 'renderQueueStampBuffers',
    'renderQueueAnimClockBuffers']) px[name] = [null];
  px.renderQueueParticleClockBuffers = [new Float32Array(0)];
  px._setReadBuffer(0);
  const q = {};
  px._bindRenderQueueTo(q, 2);
  assert.equal(q.count, 2);
  for (const name of ['repeatX', 'repeatY', 'tileMode', 'tileOffsetU', 'tileOffsetV', 'tileMulX', 'tileMulY', 'repeats']) {
    assert.equal(q[name], columns[name], name);
  }
});

test('GLSL twins keep PMA rgb * instance alpha; no tex.a re-multiply', () => {
  const glsl = [
    readEngineShader('instancedSprite.frag.glsl'),
    readEngineShader('instancedSpriteAdditive.frag.glsl'),
  ].join('\n');
  assert.match(glsl, /finalColor = vec4\(t\.rgb \* vColor\.rgb \* ia, a\);/);
  assert.match(glsl, /finalColor = vec4\(t\.rgb \* vColor\.rgb \* abs\(vColor\.a\), 0\.0\);/);
});

test('the texture LUT is an RGBA32F texture the engine uploads itself, and every batch is pointed at it', async () => {
  const px = await pixi();
  const uploads = [];
  px.gpuRecording.uploadRgba32Float = (source, data, width, height, label) => {
    uploads.push({ source, data, width, height, label });
    return true;
  };
  px._useWebGpu = true;
  px.config = {};
  px.assets.rebuildTextureLut();
  const lut = px.assets.texLutSource;
  assert.equal(lut.format, 'rgba32float');
  assert.equal(lut.uploadMethodId, 'external', 'Pixi does not upload it on WebGPU');
  const up = uploads.find((u) => u.label === 'weed-tex-lut');
  assert.ok(up, 'the LUT went up');
  assert.equal(up.source, lut);
  assert.equal(up.data, px.assets.texLutRgba);
  assert.deepEqual([up.width, up.height], [lut.width, lut.height]);
  assert.equal(up.data.length, lut.width * lut.height * 4);

  const bound = [];
  const target = (name) => ({ setLutSource: (source) => bound.push([name, source]) });
  px.entitiesBatch = target('entities');
  px.entitiesGlowBatch = target('glow');
  px.customLayers.list = [{ batch: target('layer'), fillBatch: target('fill'), uvFillBatch: null }];
  px.layerBatches.bindLut();
  assert.deepEqual(bound, [['entities', lut], ['glow', lut], ['layer', lut], ['fill', lut]]);
});

test('packTextureLutRgba writes 12 floats (the last two the frame base) into 3 RGBA32F texels, then the row\'s flags', async () => {
  const { packTextureLutRgba, TEX_LUT_FLOATS } = await import(
    '../../src/render/instancedSpriteBatch.js'
  );
  const lut = new Float32Array(TEX_LUT_FLOATS);
  for (let i = 0; i < TEX_LUT_FLOATS; i++) lut[i] = i + 1;
  const rgba = packTextureLutRgba(lut, 1);
  assert.equal(rgba.length, 16);
  for (let i = 0; i < 12; i++) assert.equal(rgba[i], i + 1);
  // H-EDGE: a LUT buildTextureLut did not make knows nothing of its frames' texels: its frame's soft-or-glow bit is set.
  assert.deepEqual(Array.from(rgba.subarray(12)), [1, 0, 0, 0]);
});

test('lighting GLSL loop bound is MAX_LIGHTS token', () => {
  const lighting = readEngineShader('lightingBasic.frag.glsl');
  assert.match(lighting, /for \(int ts = 0; ts < 2 \* MAX_LIGHTS; ts\+\+\)/);
  assert.doesNotMatch(lighting, /\$\{this\.maxLights\}/);
  // N-303 CR-17: the renderer fetches them from engineShaderFiles.js's tables (bundleEngineShaders.test.js).
  const fetched = [...ENGINE_SHADERS_GLSL, ...ENGINE_SHADERS_WGSL].map(([, file]) => file);
  for (const file of ['lightingBasic.frag.glsl', 'instancedSprite.wgsl', 'instancedSprite.vert.glsl']) assert.ok(fetched.includes(file), file);
});

test('the light pass the renderer builds loops over its own maxLights', async () => {
  // N-256 PW-6: the light pass is src/render/pixi/lighting.js's.
  const px = await pixi();
  px.config = { lighting: {} };
  px.maxLights = 7;
  px._useWebGpu = true;
  px.lightingResolution = 1;
  px._engineShaders = { lightingFrag: readEngineShader('lightingBasic.wgsl') };
  px.pixiApp = { stage: { addChild() {} }, renderer: {} };
  px._registerLayerDisplayObject = () => {};
  px.lighting.createLightingSystem();
  const built = px.lighting.lightingShader.gpuProgram.fragment.source;
  assert.doesNotMatch(built, /MAX_LIGHTS/);
  assert.match(built, /ts < 2 \* 7;/);
});

test('lighting WGSL reconstructs world from framebuffer Y without flip', () => {
  const glsl = readEngineShader('lightingBasic.frag.glsl');
  const wgsl = readEngineShader('lightingBasic.wgsl');
  assert.match(glsl, /normCoord = vec2\(gl_FragCoord\.x, y\) \/ uViewport/);
  assert.match(wgsl, /let normCoord = vec2<f32>\(in\.position\.x, y\) \/ vp/);
  assert.doesNotMatch(wgsl, /1\.0 - in\.position\.y/);
});
