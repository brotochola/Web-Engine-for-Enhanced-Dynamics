/**
 * DBG-3: the Layers panel's alpha fades a layer on every render path, instead of acting as on or off.
 *   - The entities' opaque pass (E-448) draws solid pixels with blending off: it is not allowed while the entities layer
 *     fades (the real Pixi worker's frame, through workerHarness), so the batch blends every pixel.
 *   - The unshaded composite fades with the lighting layer, whose light it makes up for.
 *   - The light's meshes read the layer's alpha (uColor.a): the multiplied half mixes toward white, the added halves
 *     scale by it. N-699: their programs run on the CPU, both languages (glslAsWgsl.mjs, wgslRun.mjs), as does the light
 *     pass's.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, cloneWorker } from '../bench/workerHarness.mjs';
import { Layer } from '../../src/core/layer.js';
import { lightEdgesGlsl, lightEdgesWgsl } from '../../src/render/lightEdges.js';
import { UNSHADED_COMPOSITE_FRAG, UNSHADED_COMPOSITE_WGSL } from '../../src/render/unshadedComposite.js';
import { readEngineShader } from './engineShaderSources.mjs';
import { lightingSource } from '../../src/render/faceMap.js';
import { runGlsl } from '../helpers/glslAsWgsl.mjs';
import { lightPassPixel } from '../helpers/lightPassRun.mjs';
import { IDENTITY } from '../helpers/spriteRun.mjs';
import { runWgsl, wgslResources, wgslTexture } from '../helpers/wgslRun.mjs';

/** The worker's own copy for one test: the harness hands out one instance, and a stub put on it would outlive the test. */
async function pixi() {
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  return cloneWorker(shared);
}

/** One frame of updateSpritesFromRenderQueue up to the opaque pass's gate, with the entities layer at `alpha`. */
async function opaqueAllowedAt(alpha) {
  const px = await pixi();
  const allowed = [];
  px.renderQueueEnabled = true;
  px.renderQueueSync = null;
  px.renderQueueCount = null;
  px._gpuQueueRead = null;
  px._opaqueOn = true;
  px.screenLayers.shown = () => false;
  px.keyedFrames.refusePackedFrame = () => 0;
  px.entitiesGlowBatch = null;
  px._entitiesRoot = { alpha };
  px.entitiesBatch = {
    setPixelDepthTerms() {},
    opaque: { setAllowed: (on) => allowed.push(on), setView() {} },
    hide() {},
  };
  px.keyedFrames.updateSpritesFromRenderQueue();
  return allowed;
}

test('the entities\' opaque pass is allowed at layer alpha 1 and not while the layer fades', async () => {
  assert.deepEqual(await opaqueAllowedAt(1), [true]);
  assert.deepEqual(await opaqueAllowedAt(0.5), [false]);
  assert.deepEqual(await opaqueAllowedAt(0.999), [false]);
});

test('the lighting layer\'s alpha reaches the unshaded composite', async () => {
  const px = await pixi();
  const saved = { byId: Layer._byId, alpha: Layer._alpha, dirty: Layer._alphaDirty, count: Layer.count };
  Layer._byId = [{ id: 0, name: 'lighting' }];
  Layer._alpha = new Float32Array(Layer.MAX_LAYERS).fill(1);
  Layer._alphaDirty = new Int32Array(Layer.MAX_LAYERS);
  Layer.count = 1;
  px._layerRuntime = { lighting: { alpha: 1 } };
  px.customLayers.byId = {};
  px._sunLayers = [];
  px.lighting.unshadedComposite = { alpha: 1 };
  try {
    Layer._alpha[0] = 0.25;
    Layer._alphaDirty[0] = 1;
    px.syncLayerAlphaFromSharedState();
    assert.equal(px._layerRuntime.lighting.alpha, 0.25);
    assert.equal(px.lighting.unshadedComposite.alpha, 0.25);
  } finally {
    Layer._byId = saved.byId;
    Layer._alpha = saved.alpha;
    Layer._alphaDirty = saved.dirty;
    Layer.count = saved.count;
  }
});

// A light of 0.6 everywhere (the meshes' light target, 4 x 4), an unshaded colour over it; a pixel at (0.5, 0.5).
const LIGHT = 0.6;
const UNSHADED = [0.5, 0.25, 0.75, 1];
const everywhere = (texel) => wgslTexture(4, 4, new Float32Array(Array(16).fill(texel).flat()));

/** One pixel of a light mesh's fragment (or a composite's) at the layer's `alpha`: GLSL's finalColor, WGSL's colour. */
function meshPixel(lang, { glsl, wgsl }, alpha) {
  const textures = { uLight: everywhere([LIGHT, LIGHT, LIGHT, 1]), uUnshaded: everywhere(UNSHADED) };
  if (lang === 'GLSL') return runGlsl(glsl, 'fragment', { vUV: [0.5, 0.5] }, { ...textures, uColor: [1, 1, 1, alpha], uShareFrom: 0.5 }, { pick: true }).out.finalColor;
  const source = wgsl.replace(/^enable \w+;\n/gm, '');
  const all = {
    ...textures, edgeShare: { uShareFrom: 0.5 }, globalUniforms: { uProjectionMatrix: IDENTITY, uWorldTransformMatrix: IDENTITY },
    localUniforms: { uTransformMatrix: IDENTITY, uColor: [1, 1, 1, alpha] },
  };
  const declared = wgslResources(source);
  return runWgsl(source, 'mainFrag', { vUV: [0.5, 0.5] }, Object.fromEntries(Object.entries(all).filter(([name]) => name in declared))).out;
}
const near = (a, b, what) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-5), `${what}: ${a} against ${b}`);

test('the light\'s meshes read the layer\'s alpha, GLSL and WGSL', () => {
  // The multiplied light mixes toward white by the alpha; the added unshaded colour (alpha 0) scales by it.
  const programs = (kind) => ({ glsl: lightEdgesGlsl(kind).fragment, wgsl: lightEdgesWgsl(kind) });
  for (const lang of ['GLSL', 'WGSL']) {
    for (const alpha of [1, 0.25, 0]) {
      const white = 1 + (LIGHT - 1) * alpha;
      for (const kind of ['lightFloor', 'lightEntity']) near(meshPixel(lang, programs(kind), alpha), [white, white, white, 1], `${lang} ${kind} at ${alpha}`);
      const added = [...UNSHADED.slice(0, 3).map((c) => c * (1 - LIGHT) * alpha), 0];
      for (const kind of ['unshadedFloor', 'unshadedEntity']) near(meshPixel(lang, programs(kind), alpha), added, `${lang} ${kind} at ${alpha}`);
      near(meshPixel(lang, { glsl: UNSHADED_COMPOSITE_FRAG, wgsl: UNSHADED_COMPOSITE_WGSL }, alpha), added, `${lang} the unshaded composite at ${alpha}`);
    }
  }
  // The light pass: ambient 0.1 and a sun of 0.5 overhead, 0.6, toward white by the alpha (its pixel's colour, both languages).
  const glsl = lightingSource(readEngineShader('lightingBasic.frag.glsl'), { faces: true, sunMap: false, ids: true }).replace(/MAX_LIGHTS/g, '64');
  for (const alpha of [1, 0.25]) {
    const white = 1 + (LIGHT - 1) * alpha;
    near(lightPassPixel({}, { alpha, source: readEngineShader('lightingBasic.wgsl') }), [white, white, white, 1], `WGSL light pass at ${alpha}`);
    const values = {
      uCameraPos: [0, 0], uZoom: 1, uViewport: [100, 100], uFullCanvasSize: [100, 100], uCameraRot: [1, 0], uBaseAmbient: 0.1,
      uSunIntensity: 0.5, uSunR: 1, uSunG: 1, uSunB: 1, uGroundInvScaleY: 1, uFaceLight: [1, 0, 0, 1], uFaceSun: [0, 0, 1, 1],
      uColor: [1, 1, 1, alpha], uFaceMap: everywhere([0, 0, 0, 0]), uFaceIds: everywhere([0, 0, 0, 1]),
    };
    near(runGlsl(glsl, 'fragment', { gl_FragCoord: [2.5, 2.5, 0, 1] }, values, { pick: true }).out.finalColor, [white, white, white, 1], `GLSL light pass at ${alpha}`);
  }
});
