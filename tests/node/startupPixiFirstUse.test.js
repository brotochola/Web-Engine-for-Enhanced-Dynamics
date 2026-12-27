// E-494: the programs the renderer made the first time a pass drew (the lamps' map, the sun's map, their volumes, the UV
// meshes, the G-buffer and unshaded passes over the entities) are made at init when the config
// says the pass runs, and so linked ahead with the rest (E-475); the pass's own first call then gets the very program made
// at init (GlProgram.from), already linked, instead of a new one to link while the frame waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { GlProgram } from '../../src/vendor/pixi.min.js';
import { meshUvFillProgram } from '../../src/render/meshUvFillBatch.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

const readShader = readEngineShader;
const GL_SHADERS = {
  ...spriteGlslShaders(),
  shadowVert: readShader('instancedSpriteShadow.vert.glsl'),
  sunMapFrag: readShader('sunShadowMap.frag.glsl'),
  faceFrag: readShader('faceMap.frag.glsl'),
  meshUvFillVert: readShader('meshUvFill.vert.glsl'),
  meshUvFillFrag: readShader('meshUvFill.frag.glsl'),
  gpuParticleVert: readShader('gpuParticle.vert.glsl'),
  decalStampFrag: readShader('decalStamp.frag.glsl'),
};

/** The programs made while `fn` runs (GlProgram.weedMade, as the worker's init collects them). */
function programsMadeBy(fn) {
  const made = [];
  GlProgram.weedMade = made;
  try {
    fn();
  } finally {
    GlProgram.weedMade = null;
  }
  return made;
}

/** A program's name, from the SHADER_NAME Pixi puts in its fragment source. */
function nameOf(program) {
  return /#define SHADER_NAME (\S+)-fragment/.exec(program.fragment)?.[1] ?? '?';
}

async function glRenderer() {
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const px = new shared.constructor({ postMessage: () => {}, onmessage: null });
  px._useWebGpu = false;
  px._engineShaders = { ...GL_SHADERS };
  px.pixiApp = { renderer: { gl: null } };
  return px;
}

test("a lit scene's maps, volumes and UV meshes: their programs made at init, and the passes' first calls get them", async () => {
  const px = await glRenderer();
  px.gpuCasterBatch = { mesh: {} };
  // The maps draw keyed caster rows, which the entity batch's keyed frames give; no frame of the atlas casts columns.
  px.entitiesBatch = { keyed: true, columnTextureCount: 0 };
  px.assets.atlasMapsSource = {};
  px._sunMapOn = true;
  px._lampMapOn = true;
  px._lampCacheOn = true;
  px.customLayers.list = [
    { layerId: 3, uvVertCapacity: 0, uvIndexCapacity: 0, sunProjected: false },
    { layerId: 6, uvVertCapacity: 64, uvIndexCapacity: 96, sunProjected: true },
  ];

  const made = programsMadeBy(() => px._makeFirstUsePrograms());
  const names = made.map(nameOf).sort();
  assert.deepEqual(names, [
    'lamp-map-keyed', 'lamp-map-lathes', 'lamp-map-volume-cache', 'lamp-map-volume-copy', 'lamp-map-volumes',
    'mesh-uv-6', 'sun-map-keyed', 'sun-map-lathes', 'sun-map-volumes',
  ]);

  // The passes, on their first draw, make their programs by the same calls: each gets the one made at init.
  const later = programsMadeBy(() => {
    assert.ok(made.includes(px.lampMap.keyedProgram().glProgram), "the lamps' cards");
    assert.ok(made.includes(px.shadowMaps.sunMapKeyedProgram().glProgram), "the sun's map");
    assert.ok(made.includes(px.latheCasters.program(0).glProgram), "the sun's lathes");
    assert.ok(made.includes(px.latheCasters.program(1).glProgram), "the lamps' lathes");
    assert.ok(made.includes(px.shadowMaps.sunMapVolumeProgram().glProgram), "the sun map's volumes");
    assert.ok(made.includes(px.lampMap.cacheCopyProgram().glProgram), "the lamps' cache copy");
    assert.ok(made.includes(meshUvFillProgram(false, px._engineShaders, 'mesh-uv-9').glProgram), 'any layer\'s UV mesh');
  });
  assert.equal(later.length, 0, 'no program made after init');
  // The volumes' programs are made once and kept.
  const volumes = px.lampMap.volumeProgram.glProgram;
  px.lampMap.makeVolumePrograms();
  assert.equal(px.lampMap.volumeProgram.glProgram, volumes);
  assert.ok(made.includes(volumes));
});

// N-739: these two linked in the first frames of Hold the Barn and Cops & Crops, 220 to 250 ms each of a first visit.
test("an atlas with a frame that casts columns: each map's columns program is made at init, and its pass's first draw gets it", async () => {
  const px = await glRenderer();
  px.gpuCasterBatch = { mesh: {} };
  px.entitiesBatch = { keyed: true, columnTextureCount: 3 };
  px._sunMapOn = true;
  px._lampMapOn = true;
  const names = () => programsMadeBy(() => px._makeFirstUsePrograms()).map(nameOf).filter((name) => name.includes('columns'));
  px.assets.atlasMapsSource = null;
  assert.deepEqual(names(), [], 'no sheet has maps: no pass draws columns');
  px.assets.atlasMapsSource = {};
  assert.deepEqual(names(), ['sun-map-columns-keyed', 'lamp-map-columns-keyed']);
  px._sunMapOn = false;
  assert.deepEqual(names(), [], 'the lamps\' made already, the sun\'s not asked');
  const later = programsMadeBy(() => ['sun', 'lamp'].forEach((kind) => assert.ok(px.shadowMaps.keyedColumnsProgram(kind).glProgram)));
  assert.equal(later.length, 0, 'no program made after init');
});

test('without the maps or a UV mesh, no program is made for them', async () => {
  const px = await glRenderer();
  px.gpuCasterBatch = { mesh: {} };
  px.customLayers.list = [{ layerId: 2, uvVertCapacity: 0, uvIndexCapacity: 0, sunProjected: true }];
  px.atlasMapsSource = null;
  const made = programsMadeBy(() => px._makeFirstUsePrograms());
  assert.deepEqual(made.map(nameOf), []);
});


test("DX-GPUDECALS: with decals and a GPU particle layer, the landings' programs are made at init, and their first draws get them", async () => {
  const px = await glRenderer();
  px.particleLayers.batches = [{}];
  assert.deepEqual(programsMadeBy(() => px._makeFirstUsePrograms()).map(nameOf), [], 'decals off: none');
  px.decalsEnabled = true;
  const made = programsMadeBy(() => px._makeFirstUsePrograms());
  assert.deepEqual(made.map(nameOf).sort(), ['gpu-particle-landings', 'gpu-particle-stamps']);
  // The first call that stays on the floor makes its landing pass and its stamp lists by the same calls.
  const later = programsMadeBy(() => {
    assert.ok(made.includes(px.decalLandings.landingProgram()), 'the landing pass');
    assert.ok(made.includes(px.decalLandings.stampProgram()), 'the stamps');
  });
  assert.equal(later.length, 0, 'no program made after init');
});
