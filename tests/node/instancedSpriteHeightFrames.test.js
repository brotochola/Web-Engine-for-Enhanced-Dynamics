// E-500: with faces (DX-FACEDEPTH) the batch's opaque pass is two programs over the same instances: its own program keeps
// the instances whose frame has heights (they write their pixels' depth) and sends the others off screen, and its
// vertex-depth twin (vdepthMesh, drawn right before it) keeps those others. Each walks every instance. Where no frame of
// the atlas has heights (the maps table's MAPS_HEIGHTS: packMapsTable's `heights`), the first walk draws nothing, so the
// batch's own program is the vertex-depth one and the twin is not drawn: one walk over the instances. Checked on real
// batches (both backends, the plain, indexed and by-row programs): which instances each opaque draw that runs keeps, as
// its vertex stage decides it (the cull in its source, evaluated for a frame with heights and one without), so that every
// instance is drawn by exactly one of them, and the walks a frame makes. N-699: the vertex stages run on the CPU for a
// frame with heights and one without (spriteRun.mjs), and the fragments' depth output is read by reflection.
import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { InstancedSpriteBatch, SPLIT_POSE_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { MAPS_HEIGHTS, MAPS_TWIN, packMapsTable } from '../../src/render/mapsTable.js';
import { atlasTablesOf } from '../helpers/atlas.mjs';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';
import { glslProgramWgsl } from '../helpers/glslAsWgsl.mjs';
import { mapsTable as twinTable, spriteGlslVertexRun, spriteRowVertexRun, spriteVertexRun } from '../helpers/spriteRun.mjs';
import { wgslEntry } from '../helpers/wgslRun.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

/**
 * Whether the program's vertex stage keeps an instance whose frame has heights (`heights`), or one without: its vertex
 * run for a corner of queue row 7 (the by-row forms; the plain and indexed ones take the instance as theirs), whose maps
 * table marks the frame (MAPS_HEIGHTS) or not; an instance it does not keep goes off screen (2, 2, 2).
 */
function keeps(batch, shader, heights) {
  const options = { poseBlock: batch.poses.block, resources: { uMapsLut: twinTable(heights ? MAPS_HEIGHTS : 0) } };
  let out;
  if (shader.glProgram) out = spriteGlslVertexRun(shader.glProgram.vertex, { aQuad: [1, 1] }, { ...options, row: 7 });
  else {
    const source = shader.gpuProgram.vertex.source;
    const byRow = 'aInstRow' in wgslEntry(source, shader.gpuProgram.vertex.entryPoint).inputs;
    out = byRow ? spriteRowVertexRun(source, { aQuad: [1, 1] }, options) : spriteVertexRun(source, { aQuad: [1, 1] }, options);
  }
  const [x, y, z] = out.gl_Position ?? out.position;
  return !(x === 2 && y === 2 && z === 2);
}

/** Whether the program's pixels write their own depth (the frames with heights), or keep the vertex's (early depth): an
 * output at the builtin frag_depth (GLSL's gl_FragDepth). */
function writesPixelDepth(shader) {
  const fragment = shader.glProgram
    ? { source: glslProgramWgsl(shader.glProgram.fragment, 'fragment'), entryPoint: 'weedGlslMain' }
    : shader.gpuProgram.fragment;
  return Object.values(wgslEntry(fragment.source, fragment.entryPoint).outputs).some((o) => o.at === 'frag_depth');
}

/** The statics helper of a split batch on each backend (its keyed programs read the statics). */
function staticsOf(useWebGpu) {
  return useWebGpu
    ? { maxStorageBytes: 1 << 30, scatter() {} }
    : { maxSize: 16384, make: (bits, width, height, label) => new TextureSource({ width, height, label }), upload() {}, scatter() {} };
}

function makeBatch({ useWebGpu, heightFrames }) {
  const shaders = useWebGpu ? { sprite: readEngineShader('instancedSprite.wgsl') } : spriteGlslShaders();
  const statics = staticsOf(useWebGpu);
  const batch = new InstancedSpriteBatch({
    capacity: 64,
    label: 'e500',
    useWebGpu,
    shaders,
    split: true,
    statics,
    pixelDepth: { maps: new TextureSource({ width: 1, height: 1 }) },
    depthFaces: true,
    heightFrames,
  });
  for (const x of [...batch.ring.rows, ...batch.ring.slots]) x.update = () => {};
  return batch;
}

/** A keyed frame of `n` slots drawn by the indexed program, as its commit ends. */
function commit(batch, n) {
  batch._finishUpload(n, SPLIT_POSE_FLOATS * 4, true);
}

/** The opaque draws a frame makes with the batch's mesh on `shader`: the twin's (when drawn), then the batch's own. */
function opaqueDraws(batch, shader) {
  const draws = [];
  const twin = batch.vdepthShaderFor(shader);
  if (batch.vdepthMesh !== null && batch.vdepthMesh.visible && twin !== null) draws.push(twin);
  if (batch.mesh.visible) draws.push(shader);
  return draws;
}

/**
 * Each instance kind the atlas holds (a frame with heights where `heightFrames`, one without) drawn by exactly one opaque
 * draw; returns the draws.
 */
function assertEachOnce(batch, shader, label, heightFrames) {
  const draws = opaqueDraws(batch, shader);
  for (const heights of heightFrames ? [true, false] : [false]) {
    const by = draws.filter((s) => keeps(batch, s, heights));
    assert.equal(by.length, 1, `${label}: an instance ${heights ? 'with' : 'without'} heights drawn once`);
    assert.equal(writesPixelDepth(by[0]), heights, `${label}: its depth ${heights ? 'from its pixels' : 'from its vertices'}`);
  }
  return draws;
}

/** The maps table of an atlas of one 8 × 8 frame a windows entry, at (1, 1) of its page. */
function mapsTable(windows) {
  const names = windows.map((_, k) => `f${k}`);
  return packMapsTable(atlasTablesOf({
    frames: Object.fromEntries(names.map((name, k) => [name, { frame: { x: 1, y: 1, w: 8, h: 8 }, ...(windows[k] ? { maps: windows[k] } : {}) }])),
    animations: { all: names },
  }));
}

test('the maps table counts the frames with heights', () => {
  const t = mapsTable([{ x: 4, y: 2, heights: true }, { x: 2, y: 6, relief: true }, null]);
  assert.equal(t.heights, 1);
  assert.deepEqual(Array.from(t.data.subarray(0, 3)), [3, 1, MAPS_TWIN | MAPS_HEIGHTS], 'its window from its place in the atlas, its marks');
  assert.equal(mapsTable([{ x: 1, y: 1 }, null]).heights, 0);
  assert.equal(packMapsTable(null).heights, 0, 'no atlas');
});

for (const useWebGpu of [false, true]) {
  const backend = useWebGpu ? 'WebGPU' : 'WebGL';
  test(`${backend}: with faces, two opaque walks where a frame has heights and one where none has, every instance drawn once`, () => {
    const kind = 'indexed';
    // Some frame has heights: the batch's own program keeps those, its twin the others.
    const two = makeBatch({ useWebGpu, heightFrames: true });
    commit(two, 10);
    assert.equal(assertEachOnce(two, two._rowShader, `${backend} ${kind}, heights`, true).length, 2, 'two walks');
    assert.equal(two.vdepthMesh.geometry, two.mesh.geometry, 'both walks over the same instances');

    // None has: one walk, the batch's own program the vertex-depth one, no twin drawn.
    const one = makeBatch({ useWebGpu, heightFrames: false });
    commit(one, 10);
    assert.equal(one.vdepthShaderFor(one._rowShader), null, 'no twin');
    assert.equal(one.vdepthMesh, null, 'no twin mesh made');
    assert.equal(one.pixelDepthMeshes().before, null);
    assert.deepEqual(assertEachOnce(one, one._rowShader, `${backend} ${kind}, no heights`, false), [one._rowShader], 'one walk');

    // The atlas changes: the programs are made again, and the twin made then is drawn right before the batch's mesh.
    assert.equal(one.setHeightFrames(false), false, 'unchanged: nothing made');
    assert.equal(one.setHeightFrames(true), true);
    commit(one, 10);
    assert.ok(one.vdepthMesh !== null && one.vdepthMesh.visible);
    assert.equal(one.pixelDepthMeshes().before, one.vdepthMesh);
    assert.equal(assertEachOnce(one, one._rowShader, `${backend} ${kind}, heights again`, true).length, 2);
    assert.equal(two.setHeightFrames(false), true);
    commit(two, 10);
    // N-703: the twin's mesh went with its program, as where none was made.
    assert.equal(two.vdepthMesh, null, 'the twin no longer drawn');
    assert.equal(two.pixelDepthMeshes().before, null);
    assert.deepEqual(assertEachOnce(two, two._rowShader, `${backend} ${kind}, heights gone`, false), [two._rowShader]);
  });
}

test('without faces, height frames change nothing: one opaque program over every instance, writing its pixels\' depth', () => {
  for (const useWebGpu of [false, true]) {
    for (const heightFrames of [false, true]) {
      const shaders = useWebGpu ? { sprite: readEngineShader('instancedSprite.wgsl') } : spriteGlslShaders();
      const batch = new InstancedSpriteBatch({
        capacity: 16, label: 'e500-nofaces', useWebGpu, shaders, split: true, statics: staticsOf(useWebGpu),
        pixelDepth: { maps: new TextureSource({ width: 1, height: 1 }) }, heightFrames,
      });
      for (const x of [...batch.ring.rows, ...batch.ring.slots]) x.update = () => {};
      commit(batch, 4);
      assert.equal(batch.vdepthMesh, null);
      assert.ok(keeps(batch, batch._rowShader, true) && keeps(batch, batch._rowShader, false));
      assert.ok(writesPixelDepth(batch._rowShader));
      assert.equal(batch.setHeightFrames(!heightFrames), false, 'nothing made again without faces');
    }
  }
});

test('N-467: a run-time layer blend reaches the vertex-depth twin as it reaches the batch\'s mesh and its edge pass', () => {
  for (const useWebGpu of [false, true]) {
    const batch = makeBatch({ useWebGpu, heightFrames: true });
    assert.ok(batch.vdepthMesh !== null, 'faces and height frames make the twin');
    batch.setLayerBlend('add');
    assert.equal(batch.mesh.blendMode, 'add');
    if (batch.edgeMesh !== null) assert.equal(batch.edgeMesh.blendMode, 'add');
    assert.equal(batch.vdepthMesh.blendMode, 'add', `${useWebGpu ? 'WebGPU' : 'WebGL'}: the twin takes the layer's blend`);
  }
});
