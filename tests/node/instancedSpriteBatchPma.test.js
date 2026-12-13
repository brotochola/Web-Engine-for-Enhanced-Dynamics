import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readEngineShader } from './engineShaderSources.mjs';
import { ENGINE_SHADERS_GLSL, ENGINE_SHADERS_WGSL } from '../../src/render/engineShaderFiles.js';

const dir = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(dir, '../../src/render/instancedSpriteBatch.js'), 'utf8');
const gpuJs = readFileSync(join(dir, '../../src/render/webgpu/instancedSpriteWgsl.js'), 'utf8');
const wgsl = readEngineShader('instancedSprite.wgsl');
// N-303 CR-18: the upload's call setup (camera terms, type filters, indices) is gpuQueueLayout.js's makePackContext.
const packContext = readFileSync(join(dir, '../../src/render/gpuQueueLayout.js'), 'utf8');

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
  assert.match(src, /fragEntry = this\._premultiplyAlpha \? 'mainFrag'/);
  assert.match(wgsl, /fn mainFrag\(in: VertexOut\)[\s\S]*?return vec4<f32>\(t\.rgb \* in\.vColor\.rgb \* ia, a\);/);
  assert.doesNotMatch(wgsl, /fn mainFrag\(in: VertexOut\)[\s\S]*?discard/);
  assert.doesNotMatch(wgsl, /aInstAlphaCut/);
});

test('additive fragment scales PMA rgb by instance alpha, alpha forced 0', () => {
  assert.match(wgsl, /return vec4<f32>\(t\.rgb \* in\.vColor\.rgb \* abs\(in\.vColor\.a\), 0\.0\);/);
});

test('vertex shader uses aInstRotCS without cos/sin of angle', () => {
  assert.match(wgsl, /@location\(4\) aInstRotCS: vec2<f32>/);
  assert.match(wgsl, /let c = aInstRotCS\.x;/);
  assert.doesNotMatch(wgsl, /cos\(aInstRot\)/);
  assert.match(src, /INSTANCED_SPRITE_FLOATS = 15/);
  assert.doesNotMatch(src, /aInstAlphaCut/);
  assert.doesNotMatch(wgsl, /aInstAlphaCut/);
  assert.match(wgsl, /aInstTileInv/);
  assert.match(wgsl, /aInstTileOff/);
  assert.match(wgsl, /out\.vPlace = weedPlace\(out\.vLocal, out\.vWorld, aInstTileInv, aInstTileOff\);/);
  assert.match(wgsl, /uTileWorld: vec4<f32>/);
  assert.match(wgsl, /select\(world, world \* uniforms\.uTileWorld\.z \+ uniforms\.uTileWorld\.xy, uniforms\.uTileWorld\.w > 0\.5\)/);
  assert.match(src, /this\._tileWorld = new Float32Array\(4\)/);
  assert.match(packContext, /useScreen = space === GPU_SPACE_SCREEN/);
  assert.match(src, /makePackContext\(q, opts \|\| EMPTY_UPLOAD_OPTS, this\.capacity, this\._uploadCtx\)/);
  assert.match(wgsl, /textureLoad\(uTexLut/);
  assert.match(wgsl, /bitcast<u32>\(aInstTintBits\)/);
  assert.match(src, /instancedSpriteGpuProgram/);
  assert.match(wgsl, /@group\(2\) @binding\(2\) var uTexLut/);
  assert.match(gpuJs, /unfilterable-float/);
});

test('ctor sets State.depthMask; upload excludeType0/1; indices skip filter', () => {
  assert.match(src, /depthMask = true/);
  assert.match(src, /state\.depthMask = depthMask !== false/);
  assert.match(packContext, /excludeType0/);
  assert.match(packContext, /excludeType1/);
  assert.match(packContext, /o\.indices/);
  assert.match(packContext, /useIndices/);
});

const pixiSrc = readFileSync(join(dir, '../../src/workers/pixiWorker.js'), 'utf8');
// N-256 PW-1: the texture tables are made and uploaded by the renderer's assets.
const assetsSrc = readFileSync(join(dir, '../../src/render/pixi/assets.js'), 'utf8');
// N-256 PW-3: the custom layers' batches and targets are made and drawn by src/render/pixi/customLayers.js.
const customSrc = readFileSync(join(dir, '../../src/render/pixi/customLayers.js'), 'utf8');
const packLayer = readFileSync(join(dir, '../../src/render/packSpriteLayer.js'), 'utf8');

test('empty instanced meshes stay hidden and are not RT roots (WebGPU instanceCount 0)', async () => {
  // N-256 PW-4: emptyInstancedMesh is the MESH layers' module's, which the worker imports.
  const { emptyInstancedMesh } = await import('../../src/render/pixi/meshLayers.js');
  assert.match(pixiSrc, /obj\.visible = !!on && !emptyInstancedMesh\(obj\)/);
  assert.match(pixiSrc, /this\._rtEmptyContainer = new Container\(\)/);
  // N-256 PW-8: the shadow maps' passes draw the empty container in its place (src/render/pixi/shadowMaps.js).
  assert.match(readFileSync(join(dir, '../../src/render/pixi/shadowMaps.js'), 'utf8'), /rtOpts\.container = this\.worker\._rtEmptyContainer/);
  assert.match(customSrc, /emptyInstancedMesh\(densityMesh\)/);

  const start = pixiSrc.indexOf('function setDisplayVisible');
  const end = pixiSrc.indexOf('function makeBatchViews');
  assert.ok(start >= 0 && end > start);
  const box = {};
  new Function('emptyInstancedMesh', `${pixiSrc.slice(start, end)}; this.setDisplayVisible = setDisplayVisible`).call(box, emptyInstancedMesh);

  assert.equal(emptyInstancedMesh(null), false);
  assert.equal(emptyInstancedMesh({}), false);
  assert.equal(emptyInstancedMesh({ geometry: { instanceCount: 1 } }), false);
  assert.equal(emptyInstancedMesh({ geometry: { instanceCount: 0 } }), true);

  const sprite = { visible: true };
  box.setDisplayVisible(sprite, true);
  assert.equal(sprite.visible, true);
  const emptyMesh = { visible: true, geometry: { instanceCount: 0 } };
  box.setDisplayVisible(emptyMesh, true);
  assert.equal(emptyMesh.visible, false);
  const filled = { visible: false, geometry: { instanceCount: 4 } };
  box.setDisplayVisible(filled, true);
  assert.equal(filled.visible, true);
  box.setDisplayVisible(filled, false);
  assert.equal(filled.visible, false);
});

test('particles share the painter list; glow stays ADD; no second particle batch', () => {
  // E-456: one pass splits the glows out and counts the particles (packSpriteLayer.test.js checks its lists).
  assert.match(packLayer, /splitGlowQueueIndices\(typeArr, count, idxE, idxG, splitCounts\)/);
  assert.match(packLayer, /opts\.indices = idxG/);
  assert.match(pixiSrc, /splitGlow/);
  assert.match(pixiSrc, /_packGlowBatch\.upload\(this\._packQ, packOpts\)/);
  assert.doesNotMatch(pixiSrc, /alphaDiscard/);
  assert.doesNotMatch(pixiSrc, /entitiesParticleBatch/);
  assert.doesNotMatch(pixiSrc, /_rqIdxParticle/);
  assert.doesNotMatch(packLayer, /entitiesParticleBatch/);
});

test('render-queue partition idx buffers are Uint32 (no Uint16 wrap past 65535)', () => {
  // W10: on the render-queue memory they are painterSlotList's Uint32Array views (painterRadixWired.test.js).
  assert.match(pixiSrc, /_rqIdxEntity = painterWasm \? painterSlotList\(painterWasm, 'entity', maxItems\) : new Uint32Array\(maxItems\)/);
  assert.match(pixiSrc, /_rqIdxGlow = painterWasm \? painterSlotList\(painterWasm, 'glow', maxItems\) : new Uint32Array\(maxItems\)/);
  assert.doesNotMatch(pixiSrc, /_rqIdxEntity = new Uint16Array\(maxItems\)/);
  assert.doesNotMatch(pixiSrc, /_rqIdxGlow = new Uint16Array\(maxItems\)/);
  assert.doesNotMatch(pixiSrc, /_rqIdxParticle/);
});

test('entity and custom-layer uploads pass queue repeatX/Y and tile fields', () => {
  assert.match(pixiSrc, /this\.renderQueueRepeatX = buffer\.repeatX/);
  assert.match(pixiSrc, /src\.repeatX = this\.renderQueueRepeatX/);
  assert.match(pixiSrc, /src\.repeatY = this\.renderQueueRepeatY/);
  assert.match(pixiSrc, /src\.tileMulX = this\.renderQueueTileMulX/);
  assert.match(pixiSrc, /src\.tileOffsetU = this\.renderQueueTileOffsetU/);
  assert.match(pixiSrc, /this\._bindRenderQueueTo\(q, count\)/);
  assert.match(customSrc, /this\.worker\._bindSpriteQueue\(q, ref, count\)/);
  assert.match(src, /_beginUpload\(/);
  assert.match(src, /_finishUpload\(/);
  assert.doesNotMatch(src, /coveragePass/);
  assert.doesNotMatch(src, /SPRITE_OPAQUE_ALPHA/);
});

test('GLSL twins keep PMA rgb * instance alpha; no tex.a re-multiply', () => {
  const glsl = [
    readEngineShader('instancedSprite.frag.glsl'),
    readEngineShader('instancedSpriteAdditive.frag.glsl'),
  ].join('\n');
  assert.match(glsl, /finalColor = vec4\(t\.rgb \* vColor\.rgb \* ia, a\);/);
  assert.match(glsl, /finalColor = vec4\(t\.rgb \* vColor\.rgb \* abs\(vColor\.a\), 0\.0\);/);
  assert.match(src, /glProgramFrom/);
  assert.match(src, /useWebGpu = true/);
});

test('pixi binds packed LUT as rgba32float TextureSource', () => {
  assert.match(assetsSrc, /packTextureLutRgba/);
  assert.match(assetsSrc, /TEX_LUT_RGBA_WIDTH/);
  assert.match(pixiSrc, /setLutSource/);
  assert.match(assetsSrc, /rgba32FloatSource\(rgba, layout\.width, layout\.height/);
  assert.match(assetsSrc, /uploadTexLutTexture/);
  assert.match(customSrc, /uploadMethodId = 'external'/);
  assert.match(assetsSrc, /uploadRgba32Float\(source, data, this\.texLutWidth/);
  assert.match(pixiSrc, /preference: backend/);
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
  // N-256 PW-6: the light pass is src/render/pixi/lighting.js's.
  assert.match(readFileSync(join(dir, '../../src/render/pixi/lighting.js'), 'utf8'), /\/MAX_LIGHTS\/g/);
  // N-303 CR-17: the renderer fetches them from engineShaderFiles.js's tables (bundleEngineShaders.test.js).
  const fetched = [...ENGINE_SHADERS_GLSL, ...ENGINE_SHADERS_WGSL].map(([, file]) => file);
  for (const file of ['lightingBasic.frag.glsl', 'instancedSprite.wgsl', 'instancedSprite.vert.glsl']) assert.ok(fetched.includes(file), file);
});

test('lighting WGSL reconstructs world from framebuffer Y without flip', () => {
  const glsl = readEngineShader('lightingBasic.frag.glsl');
  const wgsl = readEngineShader('lightingBasic.wgsl');
  assert.match(glsl, /normCoord = vec2\(gl_FragCoord\.x, y\) \/ uViewport/);
  assert.match(wgsl, /let normCoord = vec2<f32>\(in\.position\.x, y\) \/ vp/);
  assert.doesNotMatch(wgsl, /1\.0 - in\.position\.y/);
});
