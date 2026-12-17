import test from 'node:test';
import assert from 'node:assert/strict';

import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { Layer } from '../../src/core/layer.js';
import { MeshGeometry } from '../../src/core/meshGeometry.js';
import { COLLIDER_FILL_FLOATS, MESH_UV_VERT, MESH_UV_VERT_FLOATS } from '../../src/render/colliderFillBatch.js';
import { PixiMeshLayers } from '../../src/render/pixi/meshLayers.js';
import { buildMeshLayerScene } from '../helpers/meshLayerScene.mjs';
import { rewriteExplicitMeshCorners } from '../reference/meshCorners.mjs';
import { rewriteMeshUvVerts } from '../reference/meshUvVerts.mjs';

// B24. A logic worker edits a mesh in place: it stores the vertices, then bumps
// that entity's vertex generation. Pixi redrew entities whose generation moved,
// and only afterwards copied the live generations as "drawn". A write landing
// between Pixi's vertex read and that copy was recorded as drawn although its
// vertices were not: the edit stayed invisible until the mesh changed again.
// Pixi now copies the generations before reading vertices and records that copy.

/** The MESH layers' generation bookkeeping (N-256 PW-4: src/render/pixi/meshLayers.js), on its own. */
function vertGenMethods() {
  return new PixiMeshLayers({});
}

/** One entity, one triangle, explicit mesh (no index buffer). */
function views() {
  return {
    entityCount: 1,
    meshVertGen: new Uint32Array([1]),
    meshVertexX: new Float32Array([0, 10, 0]),
    meshVertexY: new Float32Array([0, 0, 10]),
    meshVertOffset: new Int32Array([0]),
    meshVertCount: new Int32Array([3]),
  };
}

function drawnX(out) {
  return [out[0], out[2], out[4]];
}

test('a write between the vertex read and the bookkeeping is drawn next frame', () => {
  const px = vertGenMethods();
  const v = views();
  const skip = { lastVertGen: new Uint32Array([0]), frameVertGen: null };
  const out = new Float32Array(COLLIDER_FILL_FLOATS);
  const instance = new Uint32Array([0]);

  // Frame 1: draw edit A.
  let genNow = px.captureVertGen(skip, v);
  assert.equal(rewriteExplicitMeshCorners(out, 1, instance, v, COLLIDER_FILL_FLOATS, skip.lastVertGen, genNow), 1);
  assert.deepEqual(drawnX(out), [0, 10, 0]);
  // Edit B lands now: vertices, then the generation.
  v.meshVertexX.set([5, 25, 5]);
  v.meshVertGen[0] = 2;
  px.commitVertGen(skip, v);

  // Frame 2: B must be redrawn.
  genNow = px.captureVertGen(skip, v);
  rewriteExplicitMeshCorners(out, 1, instance, v, COLLIDER_FILL_FLOATS, skip.lastVertGen, genNow);
  assert.deepEqual(drawnX(out), [5, 25, 5], 'edit B is on screen');
  px.commitVertGen(skip, v);

  // Frame 3: nothing new, nothing rewritten.
  out.fill(-1);
  genNow = px.captureVertGen(skip, v);
  rewriteExplicitMeshCorners(out, 1, instance, v, COLLIDER_FILL_FLOATS, skip.lastVertGen, genNow);
  assert.deepEqual(drawnX(out), [-1, -1, -1]);
});

test('the dirty check reads the captured generations, not the live ones', () => {
  const v = views();
  const out = new Float32Array(COLLIDER_FILL_FLOATS).fill(-1);
  const instance = new Uint32Array([0]);
  // Captured before a write: unchanged against last, so nothing is drawn
  // even though the live generation already moved (it is caught next frame).
  v.meshVertGen[0] = 9;
  rewriteExplicitMeshCorners(out, 1, instance, v, COLLIDER_FILL_FLOATS, new Uint32Array([1]), new Uint32Array([1]));
  assert.deepEqual(drawnX(out), [-1, -1, -1]);
});

// The same race on Pixi's real MESH layer pass (N-256 PW-3: customLayers.update), both of its vertex-reading paths: a
// logic worker's write (vertices, then the generation, as MeshGeometry makes it) that lands after the pass read the
// vertices and before its frame ends is drawn the next frame.
const scene = await silently(() => buildMeshLayerScene({ count: 1, layers: ['ground'] }));
const e = scene.entities[0].index;
const ground = () => scene.px.customLayers.byId[Layer.get('ground').id];
const drawnFillX = () => drawnX(scene.rows('ground').find((row) => row.entity === e).corners);
const drawnHeights = () => drawnU(ground().uvFillBatch.verts);

/** The scene's build, without its warnings (its stand-in scene registers no queries). */
async function silently(fn) {
  const saved = { log: console.log, warn: console.warn, info: console.info, debug: console.debug };
  console.log = console.warn = console.info = console.debug = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, saved);
  }
}

/** `write` once, right after the pass's call to the mesh layers' `method` returns. */
function landingAfter(method, write) {
  const meshLayers = scene.px.meshLayers;
  const real = meshLayers[method];
  meshLayers[method] = function (...args) {
    meshLayers[method] = real;
    const out = real.apply(this, args);
    write();
    return out;
  };
}

test('the real pass: a write that lands during the full pack is drawn the next frame', () => {
  // A new mesh is a topology change: the full pack reads the vertices.
  MeshRenderer.setMesh(e, [0, 0, 10, 0, 0, 10]);
  landingAfter('packUvLayer', () => MeshGeometry.writeVertices(e, [5, 0, 25, 0, 5, 10]));
  scene.frame();
  assert.deepEqual(drawnFillX(), [0, 10, 0]);
  scene.frame();
  assert.deepEqual(drawnFillX(), [5, 25, 5], 'the write is on screen');
});

test('the real pass: a write that lands during the in-place rewrite is drawn the next frame', () => {
  MeshGeometry.writeVertices(e, [1, 0, 11, 0, 1, 10]);
  landingAfter('rewriteCorners', () => MeshGeometry.writeVertices(e, [2, 0, 12, 0, 2, 10]));
  scene.frame();
  assert.deepEqual(drawnFillX(), [1, 11, 1]);
  scene.frame();
  assert.deepEqual(drawnFillX(), [2, 12, 2], 'the write is on screen');
});

test('E-118, the real pass: a height write that lands during the UV records\' rewrite is drawn the next frame', () => {
  // Heights take the mesh to the UV batch's records (a topology change); a second write is in place.
  MeshRenderer.setHeights(e, [1, 2, 3]);
  scene.frame();
  assert.deepEqual(drawnHeights(), [1, 2, 3]);
  MeshRenderer.setHeights(e, [4, 5, 6]);
  landingAfter('rewriteUvVerts', () => MeshRenderer.setHeights(e, [7, 8, 9]));
  scene.frame();
  assert.deepEqual(drawnHeights(), [4, 5, 6]);
  scene.frame();
  assert.deepEqual(drawnHeights(), [7, 8, 9], 'the write is on screen');
});

/** One entity, one fan triangle with UVs (the UV batch's vertex records), and its skip state with UV generations. */
function uvViews() {
  return {
    ...views(),
    meshUvU: new Float32Array([0, 1, 0]),
    meshUvV: new Float32Array([0, 0, 1]),
    meshUvGen: new Uint32Array([1]),
    meshIndexOffset: new Int32Array([-1]),
    meshIndexCount: new Uint32Array(1),
    meshIndices: new Uint16Array(3),
  };
}

/** The UV batch's target for that mesh: 3 vertex records, its fan's indices, its span. */
function uvTarget() {
  return {
    verts: new Float32Array(3 * MESH_UV_VERT_FLOATS),
    vertexEntity: new Uint32Array(3),
    indices: new Uint32Array(3),
    indexSpan: new Uint32Array([0, 3]),
  };
}

function uvSkip() {
  return { lastVertGen: new Uint32Array([0]), frameVertGen: null, lastUvGen: new Uint32Array(1), frameUvGen: new Uint32Array(0) };
}

/** The records' x and u, vertex by vertex. */
function recordX(out) {
  return [0, 1, 2].map((q) => out[q * MESH_UV_VERT_FLOATS + MESH_UV_VERT.XY]);
}

function drawnU(out) {
  return [0, 1, 2].map((q) => out[q * MESH_UV_VERT_FLOATS + MESH_UV_VERT.UV]);
}

function uvFrame(px, t, v, skip) {
  const genNow = px.captureVertGen(skip, v);
  const uvNow = px.captureUvGen(skip, v);
  const code = rewriteMeshUvVerts(t, 3, v, skip.lastVertGen, genNow, skip.lastUvGen, uvNow).result;
  px.commitVertGen(skip, v);
  px.commitUvGen(skip, v);
  return code;
}

test('E-118: a write whose UV bump a capture missed draws its UVs the next frame', () => {
  const px = vertGenMethods();
  const v = uvViews();
  const skip = uvSkip();
  const t = uvTarget();
  const out = t.verts;
  assert.equal(uvFrame(px, t, v, skip), 1);
  assert.deepEqual(drawnU(out), [0, 1, 0]);
  // A UV write whose vertex bump the next capture sees and whose UV bump it does not.
  v.meshUvU.set([0.5, 0.75, 0.25]);
  v.meshVertexX.set([5, 25, 5]);
  v.meshVertGen[0] = 2;
  uvFrame(px, t, v, skip);
  assert.deepEqual(recordX(out), [5, 25, 5], 'the positions are drawn');
  assert.deepEqual(drawnU(out), [0, 1, 0], 'the UVs wait for their bump');
  v.meshUvGen[0] = 2;
  // The vertex generation is the drawn one now; the UV generation alone moved: the run is rewritten.
  uvFrame(px, t, v, skip);
  assert.deepEqual(drawnU(out), [0.5, 0.75, 0.25], 'the UVs are on screen');
});

test('E-118: a write whose vertex bump a capture missed is drawn whole by the two frames', () => {
  const px = vertGenMethods();
  const v = uvViews();
  const skip = uvSkip();
  const t = uvTarget();
  const out = t.verts;
  uvFrame(px, t, v, skip);
  v.meshUvU.set([0.5, 0.75, 0.25]);
  v.meshVertexX.set([5, 25, 5]);
  v.meshUvGen[0] = 2;
  // The capture sees the UV bump only: the run is rewritten from what is in the columns.
  uvFrame(px, t, v, skip);
  assert.deepEqual(drawnU(out), [0.5, 0.75, 0.25]);
  v.meshVertGen[0] = 2;
  out.fill(-1);
  uvFrame(px, t, v, skip);
  assert.deepEqual(recordX(out), [5, 25, 5], 'the vertex bump rewrites the positions');
  assert.deepEqual(drawnU(out), [-1, -1, -1], 'and leaves the UVs, drawn the frame before');
});
