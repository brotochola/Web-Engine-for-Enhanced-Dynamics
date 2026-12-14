// E-76 W11, wired: the Pixi worker's real MESH layer path (initializeCustomLayers once, then updateCustomLayers
// every frame) on scenes that createSceneSharedBuffers builds, on the mesh memory, two ways: the JS rewrites
// (tests/reference/meshCorners.mjs and, for the UV batch's vertex records since E-453, tests/reference/meshUvVerts.mjs,
// in place of its _rewriteMeshCorners and _rewriteMeshUvVerts) and the corner kernel. Every frame the game side edits
// meshes through the MeshRenderer API (setVertices on grids, fans and stars; setRope; setMesh with new UVs or new
// indices; the same setPlane again; now and then a new topology or a clearMesh) and repaints one, and both runs must
// hold the same rows in the fill batch and the same records and indices in the UV batch, word for word. On the mesh
// memory the batches write there and upload arrays of their own (E-123), so each frame also checks that what the
// uploads sent is what the memory holds. Pixi runs on the WebGPU program path, which builds in Node; with no renderer, its uploads stop
// before the GPU.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { MeshGeometry } from '../../src/core/meshGeometry.js';
import { Layer } from '../../src/core/layer.js';
import { Query } from '../../src/core/query.js';
import { GameObject } from '../../src/core/gameObject.js';
import { COLLIDER_FILL_FLOATS, MESH_UV_VERT_FLOATS } from '../../src/render/colliderFillBatch.js';
import { rewriteExplicitMeshCorners } from '../reference/meshCorners.mjs';
import { rewriteMeshUvVerts } from '../reference/meshUvVerts.mjs';
import { LAYER_KIND, WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { cameraHeightScaleY } from '../../src/util/cameraView.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { createWeedPosePayload, initWeedPoseDefaults } from '../../src/box2d/box2dHotFields.js';
import { readEngineShader } from './engineShaderSources.mjs';

const N = 48;
const MAX_VERTS = 4096;
const MAX_INDICES = 12288;
const FRAMES = 120;

const SHADERS = {
  colliderFill: readEngineShader('colliderFill.wgsl'),
  meshUvFill: readEngineShader('meshUvFill.wgsl'),
};

class MeshThing extends GameObject {}
MeshThing.components = [RigidBody, Collider, MeshRenderer];

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function quietly(fn) {
  const saved = { log: console.log, warn: console.warn, info: console.info, debug: console.debug };
  console.log = console.warn = console.info = console.debug = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, saved);
  }
}

/** The main thread's shared buffers for a scene of N mesh entities on one MESH layer. */
function buildScene(
  renderer = { maxVisibleRenderables: 100, maxMeshVerts: MAX_VERTS, maxMeshIndices: MAX_INDICES },
  layers = { mesh: { kind: LAYER_KIND.MESH, zIndex: 2 } },
) {
  Query.reset();
  const scene = {
    totalEntityCount: N,
    nextComponentId: 4,
    registeredClasses: [{ class: MeshThing, count: N, startIndex: 0, entityType: 0, components: MeshThing.components }],
    componentPools: {
      Transform: { ComponentClass: Transform },
      RigidBody: { ComponentClass: RigidBody },
      Collider: { ComponentClass: Collider },
      MeshRenderer: { ComponentClass: MeshRenderer },
    },
    config: {
      worldWidth: 2000,
      worldHeight: 1000,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticlesPerThread: 0 },
      decoration: { maxDecorations: 0 },
      bullet: { maxBullets: 0 },
      physics: { enabled: false, maxJoints: 0 },
      spatial: { cellSize: 100, maxNeighbors: 8, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0 },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer,
      layers,
      wasm: { ...WASM_DEFAULTS },
    },
    buffers: { componentData: {} },
    views: {},
    camera: { zoom: 1, x: 0, y: 0 },
    inputBufferSize: 1,
    keyMap: {},
    updateKeyboardBuffer() {},
    preInitializeEntityTypeArrays() {},
    constructor: { queries: [] },
  };
  // As Scene.createSharedBuffers does with physics off: Transform's pose views on a Weed pose SAB.
  createSceneSharedBuffers(scene);
  scene.weedPose = createWeedPosePayload(N);
  initWeedPoseDefaults(scene.weedPose);
  return scene;
}

/** The Pixi worker, its per-scene state cleared, bound to `scene` through its real init of custom layers. */
async function initPixi(px, scene, meshGeom = undefined) {
  px.customLayers.fillSkip = [];
  px._colliderFillViews = null;
  px._colliderFillLayerCount = -1;
  px.customLayers.list = [];
  px.globalEntityCount = scene.totalEntityCount;
  px.config = scene.config;
  px._useWebGpu = true;
  px._engineShaders = SHADERS;
  px.pixiApp = { stage: { addChild() {}, sortChildren() {} }, renderer: null };
  await px.customLayers.initialize({
    config: scene.config,
    layerData: Layer.getSerializableData(),
    customLayerRenderQueues: scene.customLayerRenderQueues,
    // As sceneWorkerBootstrap posts it.
    meshGeom: meshGeom !== undefined ? meshGeom : {
      enabled: true,
      maxMeshVerts: MAX_VERTS,
      maxMeshIndices: MAX_INDICES,
      entityCount: scene.totalEntityCount,
      data: scene.buffers.meshGeomData,
      memory: scene.meshMemory?.memory || null,
      layout: scene.meshMemory?.layout || null,
    },
  });
}

const SEGS = [[3, 2], [4, 3]];
const QUAD_XY = [-16, -12, 16, -12, 16, 12, -16, 12];
const QUAD_IDX = [[0, 1, 2, 0, 2, 3], [1, 2, 3, 1, 3, 0]];

function ropePoints(r, n) {
  const pts = [];
  for (let i = 0; i < n; i++) pts.push((i - (n - 1) * 0.5) * 9, (r() - 0.5) * 14);
  return pts;
}

function star(r) {
  const xy = [];
  const outer = 18 + r() * 6;
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = (i & 1) === 0 ? outer : outer * 0.4;
    xy.push(Math.cos(a) * rad, Math.sin(a) * rad);
  }
  return xy;
}

function fan(r, n) {
  const xy = [];
  const rad = 10 + r() * 10;
  for (let i = 0; i < n; i++) xy.push(Math.cos((i / n) * Math.PI * 2) * rad, Math.sin((i / n) * Math.PI * 2) * rad);
  return xy;
}

function grid(r, sx, sy) {
  const xy = [];
  for (let j = 0; j <= sy; j++) for (let i = 0; i <= sx; i++) xy.push(-20 + (40 * i) / sx + (r() - 0.5) * 3, -15 + (30 * j) / sy + (r() - 0.5) * 3);
  return xy;
}

function makeMesh(r, mr, shape, fresh) {
  if (shape.kind === 'grid') {
    shape.segs = SEGS[fresh ? 0 : Math.floor(r() * SEGS.length)];
    mr.setPlane(40, 30, shape.segs[0], shape.segs[1]);
  } else if (shape.kind === 'rope') {
    shape.points = fresh ? 6 : 5 + Math.floor(r() * 3);
    mr.setRope(ropePoints(r, shape.points), 5);
  } else if (shape.kind === 'quad') {
    shape.uv = Array.from({ length: 8 }, () => r());
    mr.setMesh(QUAD_XY, QUAD_IDX[0], shape.uv);
  } else if (shape.kind === 'fan') {
    shape.verts = fresh ? 6 : 5 + Math.floor(r() * 3);
    mr.setMesh(fan(r, shape.verts));
  } else {
    mr.setPolygon(star(r));
  }
}

/** One game frame: in-place edits, a repaint, and now and then a new topology or a clear. */
function gameFrame(r, api, shapes) {
  const p = r();
  const changed = p < 0.12 ? Math.floor(r() * N) : -1;
  if (changed >= 0) {
    if (p < 0.03) api[changed].clearMesh();
    else makeMesh(r, api[changed], shapes[changed], false);
  }
  if (r() < 0.2) api[Math.floor(r() * N)].tint = Math.floor(r() * 0xffffff);
  for (let i = 0; i < N; i++) {
    if (i === changed || r() < 0.3) continue;
    const mr = api[i];
    const shape = shapes[i];
    if (MeshGeometry.vertOffset[i] < 0) {
      if (r() < 0.3) makeMesh(r, mr, shape, true);
      continue;
    }
    if (shape.kind === 'grid') {
      if (r() < 0.85) mr.setVertices(grid(r, shape.segs[0], shape.segs[1]));
      else mr.setPlane(40 + r() * 4, 30, shape.segs[0], shape.segs[1]);
    } else if (shape.kind === 'rope') {
      mr.setRope(ropePoints(r, shape.points), 5);
    } else if (shape.kind === 'quad') {
      const w = r();
      if (w < 0.5) mr.setVertices(QUAD_XY.map((v) => v + (r() - 0.5) * 4));
      else if (w < 0.8) mr.setMesh(QUAD_XY, QUAD_IDX[0], (shape.uv = Array.from({ length: 8 }, () => r())));
      else mr.setMesh(QUAD_XY, QUAD_IDX[1], shape.uv);
    } else if (shape.kind === 'fan') {
      mr.setVertices(fan(r, shape.verts));
    } else {
      mr.setVertices(star(r));
    }
  }
}

/**
 * The UV batch's vertex rewrite through the JS reference, in place of Pixi's _rewriteMeshUvVerts: the same arguments,
 * result and ranges.
 */
function rewriteMeshUvVertsJs(batch, count, views, lastVertGen, genNow, lastUvGen, uvGenNow) {
  const r = rewriteMeshUvVerts(batch, count, views, lastVertGen, genNow, lastUvGen, uvGenNow);
  const done = r.result > 0;
  this.cornerFirstRow = done ? r.firstRow : 0;
  this.cornerPastRow = done ? r.pastRow : 0;
  this.cornerFirstIndex = done ? r.firstIndex : 0;
  this.cornerPastIndex = done ? r.pastIndex : 0;
  return r.result;
}

/**
 * One run: the scene, Pixi bound to it, FRAMES frames of game edits then Pixi's frame, the fill batch's rows and the
 * UV batch's records and indices after each. `kernel` false runs the JS rewrites in place of Pixi's own (the memory's
 * arrays either way).
 */
async function run(px, kernel) {
  const scene = await quietly(() => buildScene());
  await quietly(() => initPixi(px, scene));
  if (!kernel) {
    px.meshLayers.rewriteCorners = rewriteExplicitMeshCorners;
    px.meshLayers.rewriteUvVerts = rewriteMeshUvVertsJs;
  }
  const layerId = Layer.get('mesh').id;
  const cl = px.customLayers.byId[layerId];
  assert.ok(cl?.fillBatch, 'the MESH layer has its fill batch');
  const r = rng(0x11ed);
  const api = [];
  const shapes = [];
  for (let i = 0; i < N; i++) {
    const mr = new MeshRenderer(i);
    api.push(mr);
    MeshRenderer.active[i] = 1;
    MeshRenderer.layerMask[i] = 1 << layerId;
    Transform.x[i] = 100 + (i % 8) * 80;
    Transform.y[i] = 100 + ((i / 8) | 0) * 80;
    Transform.rotC[i] = Math.cos(i * 0.3);
    Transform.rotS[i] = Math.sin(i * 0.3);
    const p = r();
    const shape = { kind: p < 0.35 ? 'grid' : p < 0.55 ? 'rope' : p < 0.7 ? 'quad' : p < 0.85 ? 'fan' : 'star' };
    shapes.push(shape);
    makeMesh(r, mr, shape, true);
  }
  const frames = [];
  await quietly(() => {
    for (let f = 0; f < FRAMES; f++) {
      if (f > 0) gameFrame(r, api, shapes);
      px.customLayers.update();
      const fillN = cl.prevCount | 0;
      const uvN = cl.uvPrevCount | 0;
      const uvM = cl.uvIndexCount | 0;
      // What the uploads sent: each Buffer's own array.
      const fill = cl.fillBatch.dataU32.slice(0, fillN * COLLIDER_FILL_FLOATS);
      const uv = cl.uvFillBatch ? cl.uvFillBatch.dataU32.slice(0, uvN * MESH_UV_VERT_FLOATS) : new Uint32Array(0);
      const uvIndices = cl.uvFillBatch ? cl.uvFillBatch.indexData.slice(0, uvM) : new Uint32Array(0);
      // E-123: on the mesh memory, what the writers left there, every word of it copied before the upload.
      const fillAt = firstDiff(cl.fillBatch.rowsU32.subarray(0, fill.length), fill);
      assert.equal(fillAt, -1, `frame ${f}: fill float ${fillAt} is not what the upload sent`);
      if (cl.uvFillBatch) {
        const uvAt = firstDiff(cl.uvFillBatch.vertsU32.subarray(0, uv.length), uv);
        assert.equal(uvAt, -1, `frame ${f}: UV record float ${uvAt} is not what the upload sent`);
        const ixAt = firstDiff(cl.uvFillBatch.indices.subarray(0, uvM), uvIndices);
        assert.equal(ixAt, -1, `frame ${f}: UV index ${ixAt} is not what the upload sent`);
        assert.equal(cl.uvFillBatch.indexBuffer.data.length, uvM, `frame ${f}: the index buffer draws its indices`);
      }
      frames.push({ fillN, uvN, uvM, fill, uv, uvIndices });
    }
  });
  delete px.meshLayers.rewriteCorners;
  delete px.meshLayers.rewriteUvVerts;
  return { scene, cl, frames, kernel: px.meshLayers.cornersWasm, skip: px.customLayers.fillSkip[layerId] };
}

function firstDiff(a, b) {
  const n = Math.max(a.length, b.length);
  for (let q = 0; q < n; q++) if (a[q] !== b[q]) return q;
  return -1;
}

test('Pixi draws the same mesh rows on the mesh memory through the kernel as the JS rewrite did', async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');

  const js = await run(px, false);
  const mem = js.scene.meshMemory;
  assert.ok(mem, 'the mesh memory');
  assert.equal(js.scene.buffers.meshGeomData, mem.buffer, 'MeshGeometry lives in it');
  assert.equal(MeshGeometry.vertOffset.buffer, mem.buffer);
  assert.equal(MeshGeometry.vertOffset.byteOffset, 0, 'from byte 0');
  assert.ok(js.cl.meshRegion, 'the layer has its regions');
  assert.equal(js.cl.fillBatch.rows.buffer, mem.buffer, 'fill rows in the memory');
  assert.equal(js.cl.fillBatch.rows.byteOffset, js.cl.meshRegion.fillRowsByte);
  // E-453: the UV batch's records, their entities, its indices and its span table in the memory, at the layer's regions.
  const uvBatch = js.cl.uvFillBatch;
  const region = js.cl.meshRegion;
  for (const [name, view, byte] of [
    ['records', uvBatch.verts, region.uvVertsByte],
    ['record words', uvBatch.vertsU32, region.uvVertsByte],
    ['entities', uvBatch.vertexEntity, region.uvVertEntityByte],
    ['indices', uvBatch.indices, region.uvIndicesByte],
    ['span table', uvBatch.indexSpan, region.uvIndexSpanByte],
  ]) {
    assert.equal(view.buffer, mem.buffer, `UV ${name} in the memory`);
    assert.equal(view.byteOffset, byte, `UV ${name} at its region`);
  }
  assert.equal(uvBatch.capacity, region.uvVerts);
  assert.equal(uvBatch.indexCapacity, region.uvIndices);
  assert.equal(uvBatch.indexSpan.length, N * 2, 'a span for each entity');
  // E-123: each Pixi Buffer uploads an array of its own, not a view on the memory.
  for (const batch of [js.cl.fillBatch, uvBatch]) {
    assert.equal(batch.buffer.data, batch.data);
    assert.ok(!(batch.data.buffer instanceof SharedArrayBuffer), 'the upload array is not shared');
    assert.equal(batch.dataU32.buffer, batch.data.buffer);
  }
  assert.equal(js.cl.fillBatch.rowsU32.buffer, mem.buffer);
  assert.equal(js.cl.fillBatch.rowsU32.byteOffset, js.cl.fillBatch.rows.byteOffset);
  assert.equal(uvBatch.indexBuffer.data.buffer, uvBatch.indexData.buffer, 'the indices from an array of their own too');
  assert.ok(!(uvBatch.indexData.buffer instanceof SharedArrayBuffer));
  for (const name of ['instanceEntity', 'lastVertGen', 'frameVertGen', 'lastUvGen', 'frameUvGen']) {
    assert.equal(js.skip[name].buffer, mem.buffer, `${name} in the memory`);
  }

  const calls = js.kernel.calls;
  const wasm = await run(px, true);
  assert.ok(wasm.kernel, 'the kernel bound');
  assert.equal(calls, 0, 'the JS run did not call the kernel');
  assert.ok(wasm.kernel.calls > FRAMES / 2, `the kernel ran (${wasm.kernel.calls} calls)`);

  let rewrites = 0;
  let uvTriangles = 0;
  for (let f = 0; f < FRAMES; f++) {
    const a = js.frames[f];
    const other = wasm.frames[f];
    assert.equal(other.fillN, a.fillN, `frame ${f}: fill rows`);
    assert.equal(other.uvN, a.uvN, `frame ${f}: UV records`);
    assert.equal(other.uvM, a.uvM, `frame ${f}: UV indices`);
    const atFill = firstDiff(other.fill, a.fill);
    assert.equal(atFill, -1, `frame ${f}: fill row ${Math.floor(atFill / COLLIDER_FILL_FLOATS)}, float ${atFill % COLLIDER_FILL_FLOATS}`);
    const atUv = firstDiff(other.uv, a.uv);
    assert.equal(atUv, -1, `frame ${f}: UV record ${Math.floor(atUv / MESH_UV_VERT_FLOATS)}, float ${atUv % MESH_UV_VERT_FLOATS}`);
    const atIx = firstDiff(other.uvIndices, a.uvIndices);
    assert.equal(atIx, -1, `frame ${f}: UV index ${atIx}`);
    if (f > 0 && a.uvN === js.frames[f - 1].uvN) rewrites++;
    uvTriangles += a.uvM / 3;
  }
  assert.ok(rewrites > FRAMES / 2, `${rewrites} frames kept their topology`);
  assert.ok(uvTriangles > FRAMES * 100, `${uvTriangles} UV triangles compared`);
});

test('a mesh edit uploads nothing on another MESH layer, and only the rows it touched on its own', async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const scene = await quietly(() =>
    buildScene(undefined, {
      still: { kind: LAYER_KIND.MESH, zIndex: 2 },
      moving: { kind: LAYER_KIND.MESH, zIndex: 3 },
    }),
  );
  await quietly(() => initPixi(px, scene));
  const still = px.customLayers.byId[Layer.get('still').id];
  const moving = px.customLayers.byId[Layer.get('moving').id];
  const api = [];
  for (let i = 0; i < N; i++) {
    const mr = new MeshRenderer(i);
    api.push(mr);
    MeshRenderer.active[i] = 1;
    MeshRenderer.layerMask[i] = 1 << (i < 40 ? Layer.get('still').id : Layer.get('moving').id);
    Transform.x[i] = 100 + (i % 8) * 80;
    Transform.y[i] = 100 + ((i / 8) | 0) * 80;
    Transform.rotC[i] = 1;
    Transform.rotS[i] = 0;
    mr.setPlane(40, 30, 3, 2);
  }
  // E-453: the UV batch's records, and the ranges of its indices the rewrite wrote (each mesh's triangles again).
  const spy = (batch) => {
    const log = { whole: 0, ranges: [], indexRanges: [] };
    const { upload, uploadRange, uploadIndexRange } = batch;
    batch.upload = function (...args) {
      log.whole++;
      return upload.apply(this, args);
    };
    batch.uploadRange = function (first, past) {
      log.ranges.push([first, past]);
      return uploadRange.call(this, first, past);
    };
    batch.uploadIndexRange = function (first, past) {
      log.indexRanges.push([first, past]);
      return uploadIndexRange.call(this, first, past);
    };
    return log;
  };
  await quietly(() => {
    px.customLayers.update();
    px.customLayers.update();
  });
  // setPlane's meshes carry UVs, so their vertices are the UV batch's records.
  const stillLog = spy(still.uvFillBatch);
  const movingLog = spy(moving.uvFillBatch);
  const planeTris = 3 * 2 * 2;
  const planeVerts = 4 * 3;
  const plane = (v) => {
    const xy = [];
    for (let j = 0; j <= 2; j++) for (let i = 0; i <= 3; i++) xy.push(-20 + (40 * i) / 3 + v, -15 + 15 * j);
    return xy;
  };

  // One mesh on the moving layer: entity 42, the third of its eight.
  api[42].setVertices(plane(3));
  await quietly(() => px.customLayers.update());
  assert.deepEqual(stillLog, { whole: 0, ranges: [], indexRanges: [] }, 'the still layer sends nothing');
  assert.deepEqual(
    movingLog,
    { whole: 0, ranges: [[2 * planeVerts, 3 * planeVerts]], indexRanges: [[2 * planeTris * 3, 3 * planeTris * 3]] },
    'the moving layer sends one mesh',
  );
  const at = 2 * planeVerts * MESH_UV_VERT_FLOATS;
  const end = at + planeVerts * MESH_UV_VERT_FLOATS;
  assert.equal(
    firstDiff(moving.uvFillBatch.dataU32.subarray(at, end), moving.uvFillBatch.vertsU32.subarray(at, end)),
    -1,
    'and the Buffer holds the new records',
  );

  // Two meshes far apart in the record order: the range spans them.
  api[41].setVertices(plane(1));
  api[46].setVertices(plane(2));
  await quietly(() => px.customLayers.update());
  assert.deepEqual(movingLog.ranges[1], [1 * planeVerts, 7 * planeVerts]);
  assert.deepEqual(movingLog.indexRanges[1], [1 * planeTris * 3, 7 * planeTris * 3]);
  assert.deepEqual(stillLog, { whole: 0, ranges: [], indexRanges: [] });

  // A frame with no edit sends nothing, and a repaint still sends the layer whole.
  await quietly(() => px.customLayers.update());
  assert.equal(movingLog.ranges.length, 2);
  api[42].tint = 0x123456;
  await quietly(() => px.customLayers.update());
  assert.equal(movingLog.whole, 1);
});

/** A worker on one MESH layer with a look it can swap at run time: no shader to compile in Node, and every render logged. */
async function lookLayer(options) {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const scene = await quietly(() => buildScene(undefined, { shade: { kind: LAYER_KIND.MESH, zIndex: 2, ...options } }));
  await quietly(() => initPixi(px, scene));
  px.canvasWidth = 800;
  px.canvasHeight = 600;
  px._collectSunLayers();
  const cl = px.customLayers.byId[Layer.get('shade').id];
  const look = cl.fillBatch.shader;
  px.lookShaders.create = () => look;
  // The mesh's destroy would take the fill batch's shader with it.
  const destroy = px._destroyCustomLayerPostProcess;
  px._destroyCustomLayerPostProcess = function (layer) {
    if (layer.shaderMesh) layer.shaderMesh.shader = null;
    return destroy.call(this, layer);
  };
  const drawn = [];
  px._submitRender = (opts) => drawn.push(opts.container);
  px.meshLayers.renderFillToRt = () => {};
  return { px, cl, drawn };
}

test('a composed look on a MESH layer can be taken off and put back', async () => {
  const { px, cl, drawn } = await lookLayer({});
  await quietly(() => {
    px.lookShaders.setLayerShader('shade', 'look', 'look');
    Layer._alpha[cl.layerId] = 0.5;
    px.meshLayers.ensureLookComposite(cl);
  });
  const composed = cl.rtOut;
  assert.ok(composed, 'the alpha made it compose');

  await quietly(() => {
    px.lookShaders.setLayerShader('shade', null, null);
    px.customLayers.update();
  });
  assert.equal(cl.shaderMesh, null);
  assert.ok(!drawn.includes(null), 'no render of a look that is gone');
  assert.equal(cl.displaySprite.texture, cl.rt, 'the raw layer shows');

  await quietly(() => px.lookShaders.setLayerShader('shade', 'look', 'look'));
  assert.equal(cl.displaySprite.texture, composed, 'the look shows again');
  assert.ok(cl.displaySprite.visible);
  Layer._alpha[cl.layerId] = 1;
});

for (const [name, options] of [['alphaBySun', { alphaBySun: 'night' }], ['sunProjected', { sunProjected: true }]]) {
  test(`a look set at run time on a MESH layer with ${name} composes, so the sun still reaches it`, async () => {
    const { px, cl } = await lookLayer(options);
    assert.equal(cl.rtOut, null);
    await quietly(() => px.lookShaders.setLayerShader('shade', 'look', 'look'));
    assert.ok(cl.rtOut, 'it goes through rtOut');
    assert.equal(cl.displaySprite.texture, cl.rtOut);
    assert.equal(px._layerRuntime.shade, cl.displaySprite, 'the alpha lands on the sprite, which every look obeys');
  });
}

test('a look set at run time on a plain MESH layer stays on the stage', async () => {
  const { px, cl } = await lookLayer({});
  await quietly(() => px.lookShaders.setLayerShader('shade', 'look', 'look'));
  assert.equal(cl.rtOut, null);
  assert.equal(px._layerRuntime.shade, cl.shaderMesh);
});

test('layer.alpha reaches the textured rows of a plain MESH layer, set before them or after', async () => {
  const { px, cl } = await lookLayer({});
  const layer = Layer.get('shade');
  layer.alpha = 0.3;
  px.syncLayerAlphaFromSharedState();

  const mr = new MeshRenderer(0);
  MeshRenderer.active[0] = 1;
  MeshRenderer.layerMask[0] = 1 << cl.layerId;
  Transform.x[0] = 100;
  Transform.y[0] = 100;
  Transform.rotC[0] = 1;
  Transform.rotS[0] = 0;
  mr.setPlane(40, 30, 3, 2);
  await quietly(() => {
    px.customLayers.update();
    px.customLayers.update();
  });
  assert.ok(cl.uvFillBatch, 'a plane has UVs: rows of their own');
  assert.ok(Math.abs(cl.uvFillBatch.mesh.alpha - 0.3) < 1e-6, 'made after the alpha was set');

  layer.alpha = 0.6;
  px.syncLayerAlphaFromSharedState();
  assert.ok(Math.abs(cl.fillBatch.mesh.alpha - 0.6) < 1e-6);
  assert.ok(Math.abs(cl.uvFillBatch.mesh.alpha - 0.6) < 1e-6, 'and when it changes');
  layer.alpha = 1;
});

/** A sunProjected layer of one still plane, drawn once, with its RT draws counted. */
async function sunLayer() {
  const { px, cl } = await lookLayer({ sunProjected: true });
  const mr = new MeshRenderer(0);
  MeshRenderer.active[0] = 1;
  MeshRenderer.layerMask[0] = 1 << cl.layerId;
  Transform.x[0] = 100;
  Transform.y[0] = 100;
  Transform.rotC[0] = 1;
  Transform.rotS[0] = 0;
  mr.setPlane(40, 30, 3, 2);
  let draws = 0;
  px.meshLayers.renderFillToRt = () => {
    draws++;
  };
  await quietly(() => {
    px.customLayers.update();
    px.customLayers.update();
  });
  draws = 0;
  return { px, cl, mr, frame: () => quietly(() => px.customLayers.update()), draws: () => draws };
}

test('a mesh that changed while the sun showed nothing is drawn when the sun comes back', async () => {
  const { px, cl, mr, frame, draws } = await sunLayer();
  await frame();
  assert.equal(draws(), 0, 'nothing moved, nothing drawn');

  px._layerSunFactor[cl.layerId] = 0;
  mr.setPlane(60, 30, 3, 2);
  await frame();
  await frame();
  assert.equal(draws(), 0, 'at factor 0 it draws nothing, though the rows moved');

  px._layerSunFactor[cl.layerId] = 0.5;
  await frame();
  assert.equal(draws(), 1, 'the same sun, but the RT is old');
  await frame();
  assert.equal(draws(), 1, 'and then it rests');
});

test('a still MESH layer draws again after its RT is rebuilt', async () => {
  const { px, cl, frame, draws } = await sunLayer();
  px._releaseTextureBindGroups = () => {};
  px.lookShaders.unbindTexture = () => {};
  const rt = cl.rt;
  await quietly(() => px.customLayers.resizeRTs(cl, 1024, 768));
  assert.notEqual(cl.rt, rt);
  await frame();
  assert.equal(draws(), 1, 'the new RT is empty');
  await frame();
  assert.equal(draws(), 1);
});

test('a MESH layer without MeshGeometry fills its collider shapes in arrays of its own', async () => {
  // renderer.maxMeshVerts 0 (the destructible terrain scenes): no mesh memory and no corner to rewrite, so the
  // layer's batch keeps arrays of its own and Pixi binds no kernel.
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const scene = await quietly(() => buildScene({ maxVisibleRenderables: 100 }));
  assert.equal(scene.meshMemory, null, 'no mesh memory');
  await quietly(() => initPixi(px, scene, null));
  const cl = px.customLayers.byId[Layer.get('mesh').id];
  assert.ok(cl?.fillBatch, 'the MESH layer has its fill batch');
  assert.equal(cl.meshRegion, null, 'no regions');
  assert.ok(!(cl.fillBatch.rows.buffer instanceof SharedArrayBuffer), 'rows of its own');
  assert.equal(px.meshLayers.cornersWasm, null, 'no kernel');
});

// N-532: the mesh of an entity in the air is drawn as high as its sprite, z x the camera's heightScaleY: not raised at all
// by a camera that shows no height (pitch π/2 or 0), and raised by the same ratio with the lighting off. A sunProjected
// layer's z is a height its volumes cast from, so a flat camera keeps it.
test('a mesh in the air is raised as its sprite is under any camera; a sunProjected layer keeps its height', async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  // The sunProjected layer draws into a texture: no renderer here.
  px._submitRender = () => {};
  for (const camera of [{ pitch: Math.PI / 2 }, { pitch: 0 }, { pitch: 0.82 }, undefined]) {
    const scene = await quietly(() => buildScene(undefined, {
      drawn: { kind: LAYER_KIND.MESH, zIndex: 2 },
      volumes: { kind: LAYER_KIND.MESH, zIndex: 3, sunProjected: true },
    }));
    scene.config.camera = camera;
    await quietly(() => initPixi(px, scene));
    const drawn = px.customLayers.byId[Layer.get('drawn').id];
    const volumes = px.customLayers.byId[Layer.get('volumes').id];
    // Entities 0 to 3: a UV mesh and a plain one (the fill batch), both in the air; the same UV mesh on the floor; a volume.
    const layers = [drawn, drawn, drawn, volumes];
    const heights = [40, 40, 0, 40];
    for (let i = 0; i < N; i++) {
      MeshRenderer.active[i] = i < 4 ? 1 : 0;
      if (i >= 4) continue;
      MeshRenderer.layerMask[i] = 1 << layers[i].layerId;
      Transform.x[i] = 100 + i * 80;
      Transform.rotC[i] = 1;
      Transform.z[i] = heights[i];
      const mr = new MeshRenderer(i);
      if (i === 1) mr.setMesh([0, -10, 10, 10, -10, 10]);
      else mr.setPlane(40, 30, 1, 1);
      if (i === 3) mr.setHeights([0, 0, 20, 20]);
    }
    await quietly(() => px.customLayers.update());
    const what = JSON.stringify(camera);
    // writeMeshPoseTable's lifts: after the poses' rows, entity i's at float i (N entities: one row of poses).
    const lift = (batch, i) => batch.poseTable[1024 + i];
    const sprite = Math.fround(40 * cameraHeightScaleY(scene.config));
    assert.equal(lift(drawn.uvFillBatch, 0), sprite, `${what}: a UV mesh`);
    assert.equal(lift(drawn.fillBatch, 1), sprite, `${what}: a plain one`);
    assert.equal(lift(drawn.uvFillBatch, 2), 0, `${what}: on the floor`);
    assert.equal(lift(volumes.uvFillBatch, 3), sprite || 40, `${what}: a volume's height`);
  }
});
