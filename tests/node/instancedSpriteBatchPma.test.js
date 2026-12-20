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
import { wgslEntry, wgslResources, wgslStruct } from '../helpers/wgslRun.mjs';
import { frameTable, spritePixelRun, spriteVertexRun } from '../helpers/spriteRun.mjs';
import { lightPassGlslPixel, lightPassPixel } from '../helpers/lightPassRun.mjs';
import { runGlsl } from '../helpers/glslAsWgsl.mjs';
import { wgslTexture } from '../helpers/wgslRun.mjs';

const wgsl = readEngineShader('instancedSprite.wgsl');

/** A plain sprite batch on the default backend (WebGPU, whose programs build in Node). */
const batch = (opts = {}) => new InstancedSpriteBatch({ capacity: 4, label: 'pma', shaders: { sprite: wgsl }, ...opts });

/** The Pixi worker's own copy for one test: the harness hands out one instance, and a stub would outlive the test. */
const pixi = async () => cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));

// N-699: the fragments run on the CPU (tests/helpers/spriteRun.mjs) over a premultiplied texel.
const near = (got, want, what, eps = 1e-6) => want.forEach((v, i) => assert.ok(Math.abs(got[i] - v) < eps, `${what}: ${got} against ${want}`));
const TEXEL = [0.6, 0.3, 0.1, 0.6];

test('normal fragment scales PMA rgb by instance alpha without re-multiplying tex.a', () => {
  // N-418: |alpha| scales the colour; a negative one (an additive frame) writes alpha 0.
  const pixel = (vColor) => spritePixelRun(wgsl, 'mainFrag', { vColor }, { texel: TEXEL }).out;
  near(pixel([0.5, 1, 0.25, 0.8]), [0.6 * 0.5 * 0.8, 0.3 * 0.8, 0.1 * 0.25 * 0.8, 0.6 * 0.8], 'a row\'s alpha');
  near(pixel([0.5, 1, 0.25, -0.8]), [0.6 * 0.5 * 0.8, 0.3 * 0.8, 0.1 * 0.25 * 0.8, 0], 'an additive frame\'s');
});

test('sprite fragment blends; it does not discard', () => {
  for (const [texel, vColor] of [[[0, 0, 0, 0], [1, 1, 1, 1]], [TEXEL, [1, 1, 1, 0]], [[0.001, 0, 0, 0.001], [1, 1, 1, 0.01]]]) {
    const { out, discarded } = spritePixelRun(wgsl, 'mainFrag', { vColor }, { texel });
    assert.equal(discarded, false, `${texel} at ${vColor}`);
    near(out, [texel[0] * vColor[0] * vColor[3], texel[1] * vColor[1] * vColor[3], texel[2] * vColor[2] * vColor[3], texel[3] * vColor[3]], 'blended');
  }
  assert.equal(wgslEntry(wgsl, 'mainVert').inputs.aInstAlphaCut, undefined, 'no alpha cut');
});

test('a batch draws on WebGPU by default: premultiplied rows with mainFrag, additive ones with mainFragAdd', () => {
  const pma = batch();
  assert.equal(pma._useWebGpu, true);
  assert.equal(pma.shader.gpuProgram.fragment.entryPoint, 'mainFrag');
  assert.equal(batch({ premultiplyAlpha: false }).shader.gpuProgram.fragment.entryPoint, 'mainFragAdd');
});

test('additive fragment scales PMA rgb by instance alpha, alpha forced 0', () => {
  for (const a of [0.8, -0.8]) {
    near(spritePixelRun(wgsl, 'mainFragAdd', { vColor: [0.5, 1, 0.25, a] }, { texel: TEXEL }).out, [0.6 * 0.5 * 0.8, 0.3 * 0.8, 0.1 * 0.25 * 0.8, 0], `alpha ${a}`);
  }
});

test('vertex shader uses aInstRotCS without cos/sin of angle', () => {
  const inputs = wgslEntry(wgsl, 'mainVert').inputs;
  assert.deepEqual(inputs.aInstRotCS, { at: 4, type: 'vec2<f32>' });
  assert.equal(inputs.aInstRot, undefined, 'no angle');
  assert.equal(inputs.aInstAlphaCut, undefined, 'no alpha cut');
  // The row carries cos and sin, not an angle.
  assert.equal(INSTANCED_SPRITE_FLOATS, 15);
  // A 30 x 40 frame (its size from the texture table) turned by (cos, sin): its top right corner along the turn.
  const [c, s] = [Math.cos(0.7), Math.sin(0.7)];
  const lut = { uTexLut: frameTable(30, 40) };
  near(spriteVertexRun(wgsl, { aQuad: [1, 0], aInstRotCS: [c, s] }, { resources: lut }).position, [100 + 30 * c, 50 + 30 * s, 0, 1], 'turned', 1e-4);
  // The tint's bits: 0xAARRGGBB.
  near(spriteVertexRun(wgsl, { tint: 0x80ff4020 }).vColor, [1, 0x40 / 255, 0x20 / 255, 0x80 / 255], 'the tint');
  // A tiled row's place: world px times tileInv where it is positive, the corner's own times -tileInv where negative, plus
  // the offset; world tiling (uTileWorld.w) moves and scales the world the place reads.
  assert.deepEqual(wgslStruct(wgsl, 'TileUniforms').uTileWorld.type, 'vec4<f32>');
  const tiled = { aQuad: [1, 1], aInstTileInv: [0.1, -0.5], aInstTileOff: [0.25, 0.5] };
  const plain = spriteVertexRun(wgsl, tiled);
  near(plain.vPlace, [110 * 0.1 + 0.25, -1 * -0.5 + 0.5], 'tiled place', 1e-5);
  const worldTiled = spriteVertexRun(wgsl, tiled, { uniforms: { uTileWorld: [3, 4, 2, 1] } });
  near(worldTiled.vWorld, [110 * 2 + 3, 70 * 2 + 4], 'world tiling', 1e-4);
  near(worldTiled.vPlace, [(110 * 2 + 3) * 0.1 + 0.25, -1 * -0.5 + 0.5], 'world tiled place', 1e-4);
  near(spriteVertexRun(wgsl, { aQuad: [1, 1] }).vPlace, [1, 1], 'no tiling: the corner');
  assert.deepEqual(wgslResources(wgsl).uTexLut, { at: '2:2', type: 'texture_2d<f32>', access: 'read' });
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
  // N-699: both programs run for one pixel of a premultiplied texel of alpha 0.5, an instance of alpha 0.5 (runGlsl).
  const texel = [0.4, 0.2, 0.1, 0.5];
  const pixel = (file) => runGlsl(readEngineShader(file), 'fragment',
    { vColor: [1, 1, 1, 0.5], vAtlasUV: [0, 0, 1, 1], vLocal: [0.5, 0.5], vPlace: [0.5, 0.5], vRepeat: [0, 0, 0] },
    { uTexture: wgslTexture(1, 1, new Float32Array(texel)) }, { pick: true }).out.finalColor;
  const near = (got, want, what) => assert.ok(got.every((v, k) => Math.abs(v - want[k]) < 1e-6), `${what}: ${got}`);
  near(pixel('instancedSprite.frag.glsl'), [0.2, 0.1, 0.05, 0.25], 'rgb and alpha times the instance\'s alpha alone');
  near(pixel('instancedSpriteAdditive.frag.glsl'), [0.2, 0.1, 0.05, 0], 'additive: alpha 0');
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
  // N-699: kept pin: the token the renderer replaces with its maxLights (the text is the contract).
  assert.match(lighting, /for \(int ts = 0; ts < 2 \* MAX_LIGHTS; ts\+\+\)/);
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
  // N-699: kept pin: no token left (the build's replacement, text).
  assert.doesNotMatch(built, /MAX_LIGHTS/);
  // N-699: kept pin: the bound is its maxLights (a run would need 14 lights in one tile to see it).
  assert.match(built, /ts < 2 \* 7;/);
});

for (const [lang, run, file] of [['WGSL', lightPassPixel, 'lightingBasic.wgsl'], ['GLSL', lightPassGlslPixel, 'lightingBasic.frag.glsl']]) test(`lighting ${lang} reconstructs world from framebuffer Y without flip`, () => {
  // One lamp on the floor at world (2.5, 0.5), the pixel (2.5, 0.5) of a 100 x 100 canvas at zoom 1: the pixel at y 0.5
  // stands under it, the one at 3.5 three px off (a flip would put both near y 99, the lower one nearer).
  const lamp = new Float32Array([2.5, 0.5, 400, 0, 0.5, 0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const source = readEngineShader(file);
  const lit = (y, flip) => run({}, {
    source, position: [2.5, y], uniforms: { uBaseAmbient: 0, uSunIntensity: 0, uTileGrid: [1000, 0, 1, 1], uTileWords: [1, 1, 0, 0], uFlipY: flip ? 1 : 0 },
    resources: { uLightData: wgslTexture(1, 4, lamp), uLightTiles: wgslTexture(1, 2, new Uint32Array([1, 0, 0, 0, 1, 0, 0, 0])) },
  })[0];
  const [under, off] = [lit(0.5), lit(3.5)];
  assert.ok(under > off && off > lit(0.5, true), `the lamp's pixel is the brightest: ${under}, ${off}, flipped ${lit(0.5, true)}`);
  // Flipped (uFlipY): the pixel at y 99.5 is the one under the lamp.
  assert.ok(Math.abs(lit(99.5, true) - under) < 1e-6, 'flipped, the other end');
});
