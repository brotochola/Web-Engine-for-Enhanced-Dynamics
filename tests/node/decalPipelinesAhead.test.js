// E-660: on WebGPU, the decals' draws have their render pipelines built at init with the frame's others (pixiWorker
// _buildPipelinesAhead), not in the frame of the first decal or of the first GPU particle call that stays on the floor,
// which waited for their compile: the tile draw on the canvas, and into a page the erase, the ring's stamps, the landing
// pass (into a ring's landing table) and the stamp lists. Their targets are made later, so one-texel stand-ins of their
// formats are asked for, and released before init goes on. On the real worker (workerHarness), over Pixi's pipeline
// system and a fake device; the landings' own first draws: gpuParticleLandings.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Container, DOMAdapter, WebWorkerAdapter } from '../../src/vendor/pixi.min.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { fakePipelineDevice, fakeTarget, pipelinesMadeByDraw, pixiPipelineSystem, surfaceTargets } from '../helpers/pixiPipelinesAhead.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};
DOMAdapter.set(WebWorkerAdapter);

const WGSL_SHADERS = {
  decalTile: readEngineShader('decalTile.wgsl'),
  decalStamp: readEngineShader('decalStamp.wgsl'),
  decalStampFragWgsl: readEngineShader('decalStampFrag.wgsl'),
  gpuParticle: readEngineShader('gpuParticle.wgsl'),
};
const DECALS = { enabled: true, tileSize: 64, tilePixelSize: 64, resolution: 1, tilesX: 16, tilesY: 16, totalTiles: 256, maxMegabytes: 0 };
/** A GPU particle layer's batch as the pipelines ahead read it: one that leaves decals, its own draws none to build. */
const DECAL_LAYER = { decals: true, look: false, passes: [], rings: [{ meshes: [], light: null }] };

/** The Pixi worker on WebGPU, with its decals made (_initDecals), over Pixi's pipeline system and a fake device. */
async function webgpuWorker(layers) {
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const px = new shared.constructor({ postMessage: () => {}, onmessage: null });
  px._useWebGpu = true;
  px._engineShaders = { ...WGSL_SHADERS };
  px.canvasWidth = 256;
  px.canvasHeight = 256;
  const device = fakePipelineDevice();
  const system = pixiPipelineSystem(device);
  const canvas = { label: 'the canvas' };
  const canvasTarget = fakeTarget('bgra8unorm', 'depth24plus-stencil8');
  const targets = surfaceTargets(canvas, canvasTarget);
  px.pixiApp = { stage: new Container(), renderer: { pipeline: system, renderTarget: targets, view: { renderTarget: canvas } } };
  px._initDecals({ decals: DECALS });
  px.particleLayers.batches = layers;
  return { px, device, system, targets, canvas, canvasTarget };
}

test("E-660: the decals' pipelines are built ahead at init, into one-texel stand-ins of the pages and the landing tables, released then", async () => {
  const { px, device, system, targets, canvas } = await webgpuWorker([DECAL_LAYER]);
  const asked = [];
  const getRenderTarget = targets.getRenderTarget;
  targets.getRenderTarget = (surface) => {
    if (surface !== canvas) asked.push({ surface, source: surface.source, texels: [surface.width, surface.height, surface.source.format] });
    return getRenderTarget(surface);
  };
  const geometries = [];
  const pipelineAhead = system.weedPipelineAhead.bind(system);
  system.weedPipelineAhead = (geometry, ...rest) => {
    geometries.push({ geometry, buffers: geometry.buffers.slice() });
    return pipelineAhead(geometry, ...rest);
  };
  const shared = [px.decalPages._quad, px.decalPages._quadIndex, px.decalStamps._quad, px.decalStamps._quadIndex];
  const listeners = () => shared.map((buffer) => buffer.listenerCount('update') + buffer.listenerCount('change'));
  const listenersBefore = listeners();
  await px._buildPipelinesAhead();
  const built = device.made.map((p) => [p.how, p.label, p.format, p.depth, p.blend]).sort();
  assert.deepEqual(built, [
    ['async', 'PIXI Pipeline (decal-erase)', 'rgba8unorm', null, 'erase'],
    ['async', 'PIXI Pipeline (decal-stamps)', 'rgba8unorm', null, 'normal'],
    ['async', 'PIXI Pipeline (decal-tiles)', 'bgra8unorm', 'depth24plus-stencil8', 'normal'],
    ['async', 'PIXI Pipeline (gpu-particle-landings)', 'rgba32uint', null, null],
    ['async', 'PIXI Pipeline (gpu-particle-stamps)', 'rgba8unorm', null, 'normal'],
  ]);
  // Two stand-ins, a page's and a landing table's, each one texel; both gone, and Pixi keeps no target of theirs.
  const standIns = [...new Map(asked.map((a) => [a.surface, a])).values()];
  assert.deepEqual(standIns.map((a) => a.texels).sort(), [[1, 1, 'rgba32uint'], [1, 1, 'rgba8unorm']]);
  for (const { surface, source } of standIns) assert.ok(surface.destroyed && source.destroyed, `${source.label} destroyed`);
  assert.deepEqual([...targets.kept.keys()], [canvas], 'no stand-in target kept');
  assert.equal(px.decalPages.pages.length, 0, 'no page made for it');
  // The geometries made for it, and their own buffers, gone; the pages' and the stamps' quads, shared, kept, and no
  // geometry of it listens to them.
  assert.equal(geometries.length, 5);
  for (const { geometry, buffers } of geometries) {
    assert.equal(geometry.attributes, null, 'the geometry destroyed');
    for (const buffer of buffers) assert.equal(buffer.destroyed === true, !shared.includes(buffer));
  }
  assert.deepEqual(listeners(), listenersBefore);
});

test("E-660: without a layer that leaves decals, the landings' pipelines are not built; without decals, none", async () => {
  const plain = await webgpuWorker([{ ...DECAL_LAYER, decals: false }]);
  await plain.px._buildPipelinesAhead();
  assert.deepEqual(plain.device.made.map((p) => p.label).sort(), [
    'PIXI Pipeline (decal-erase)', 'PIXI Pipeline (decal-stamps)', 'PIXI Pipeline (decal-tiles)',
  ]);
  const none = await webgpuWorker([DECAL_LAYER]);
  none.px.decalsEnabled = false;
  await none.px._buildPipelinesAhead();
  assert.deepEqual(none.device.made, []);
});

test("E-660: the first page's draws (its tiles on the canvas, its erases, the ring's stamps into it) find the pipelines built ahead", async () => {
  const { px, device, system, canvasTarget, targets } = await webgpuWorker([]);
  await px._buildPipelinesAhead();
  const ahead = device.made.length;
  assert.equal(ahead, 3);
  // A tile in view gets its slot (the first page is made for it), so its tile draw shows this frame.
  const pages = px.decalPages;
  pages.cull(1, 128, 128, 0);
  assert.notEqual(pages.claimTile(2 + 2 * DECALS.tilesX, -1), 0);
  pages.flush();
  const page = pages.pages[0];
  assert.ok(page.tileMesh.visible, 'the tile draw shows');
  const pageTarget = targets.getRenderTarget(page.renderTexture);
  const stamps = px.decalStamps._perPage[0];
  const draws = {
    tiles: { geometry: page.tileGeometry, program: page.tileShader.gpuProgram, state: page.tileMesh.state, target: canvasTarget, blendMode: 'normal' },
    erases: { geometry: page.eraseGeometry, program: page.eraseShader.gpuProgram, state: page.eraseMesh.state, target: pageTarget, blendMode: 'erase' },
    stamps: { geometry: stamps.geometry, program: stamps.shader.gpuProgram, state: stamps.mesh.state, target: pageTarget, blendMode: 'normal' },
  };
  for (const [name, draw] of Object.entries(draws)) assert.deepEqual(pipelinesMadeByDraw(system, device, draw), [], `${name}: none made in the frame`);
  assert.equal(device.made.length, ahead);
});
