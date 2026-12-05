// Pixi's entity batch on pre-render's GPU queue (packGpuSprites 'preRender'), through updateSpritesFromRenderQueue: a
// frame read outside the consume/release handshake keeps what the batch holds, silently (N-76). DX-ONEPATH step 3: the
// split frames this file tested went with pre-render's old pack.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Query } from '../../src/core/query.js';
import { createViews } from '../../src/render/renderQueueLayout.js';
import {
  GPU_FLAG_SPLIT,
  GPU_POSE_FLOATS,
  GPU_SPRITE_FLOATS,
  GPU_STATIC_FLOATS,
  createGpuQueueViews,
  gpuQueueCaps,
  writeGpuQueueHeader,
} from '../../src/render/gpuQueueLayout.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const MAX = 3000;

const readShader = readEngineShader;
const GPU_SHADERS = { sprite: readShader('instancedSprite.wgsl') };

class Thing extends GameObject {}
Thing.components = [RigidBody, Collider, SpriteRenderer];

function scene() {
  Query.reset();
  const s = {
    totalEntityCount: 64,
    nextComponentId: 4,
    registeredClasses: [{ class: Thing, count: 64, startIndex: 0, entityType: 0, components: Thing.components }],
    componentPools: {
      Transform: { ComponentClass: Transform },
      RigidBody: { ComponentClass: RigidBody },
      Collider: { ComponentClass: Collider },
      SpriteRenderer: { ComponentClass: SpriteRenderer },
    },
    config: {
      worldWidth: 4000,
      worldHeight: 4000,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticles: 0 },
      decoration: { maxDecorations: 0 },
      bullet: { maxBullets: 0 },
      physics: { maxJoints: 0 },
      spatial: { cellSize: 100, maxNeighbors: 8, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0 },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: MAX, ySort: false },
      preRender: { packGpuSprites: 'preRender', sortSprites: 'preRender' },
      layers: {},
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
  createSceneSharedBuffers(s);
  return s;
}

/** Pixi on the scene's queues; a nearest atlas gives it a plain entity batch (pre-render then packs 15-float rows). */
async function bindPixi(px, s, nearest = false) {
  const m = s.renderQueueMemory;
  const caps = gpuQueueCaps(MAX, s.config.lighting);
  px.config = s.config;
  px._ySort = false;
  px._packGpuSpritesOn = 'preRender';
  px._queueInterp = false;
  px._lightGlowAdd = false;
  px._useWebGpu = true;
  px._engineShaders = GPU_SHADERS;
  px.renderQueueEnabled = true;
  px.renderQueueMaxItems = MAX;
  px.atlasScaleMode = nearest ? 'nearest' : 'linear';
  // Frames Pixi took (consumeNextRenderQueue), as updateSpritesFromRenderQueue sees them inside update().
  px._newQueueThisFrame = 1;
  px.lastReadFrame = 1;
  for (const b of [0, 1]) {
    const views = createViews(m.buffer, MAX, b ? m.layout.queueBByte : m.layout.queueAByte);
    px.renderQueueBuffers[b] = views;
    px._sortKeyU32ByBuf[b] = views.sortKeyU32;
    px.renderQueueCameraBuffers[b] = null;
    px.renderQueuePoseReadyBuffers[b] = null;
  }
  px.gpuQueueBuffers = [
    createGpuQueueViews(m.buffer, caps, m.layout.gpuAByte),
    createGpuQueueViews(m.buffer, caps, m.layout.gpuBByte),
  ];
  px.createEntitiesInstancedBatch(MAX);
  const uploads = { statics: 0 };
  for (const buf of px.entitiesBatch._buffers) buf.update = () => {};
  if (px.entitiesBatch._staticBuffers) for (const buf of px.entitiesBatch._staticBuffers) buf.update = () => { uploads.statics++; };
  return uploads;
}

const POSE_WORDS = [0, 1, 6, 7];

/**
 * One frame of pre-render's GPU queue in buffer b: n rows, split (with a generation) or as 15-float rows. The
 * poses move every frame; the statics are one generation's (as pre-render keeps them while it holds).
 */
function writeGpuFrame(px, b, n, split, gen, frame) {
  const g = px.gpuQueueBuffers[b];
  const rows = new Float32Array(n * GPU_SPRITE_FLOATS);
  for (let i = 0; i < rows.length; i++) {
    const salt = POSE_WORDS.includes(i % 15) ? frame : split ? gen * 10 : 1000 + frame;
    rows[i] = ((i * 2654435761) % 1000) / 7 + salt;
  }
  if (split) {
    for (let k = 0; k < n; k++) {
      g.spritePose.set([rows[k * 15], rows[k * 15 + 1], rows[k * 15 + 6], rows[k * 15 + 7]], k * GPU_POSE_FLOATS);
      g.spriteStatic.set([2, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14].map((j) => rows[k * 15 + j]), k * GPU_STATIC_FLOATS);
    }
  } else {
    g.sprites.set(rows);
  }
  writeGpuQueueHeader(g.header, { sprite: n, glow: 0, sun: 0, stamp: 0, particle: 0, staticGen: split ? gen : 0 },
    split ? GPU_FLAG_SPLIT : 0);
  px.renderQueueBuffers[b].count[0] = n;
  return rows;
}

function batchRows(batch, n) {
  if (!batch.split) return Float32Array.from(batch.data.subarray(0, n * GPU_SPRITE_FLOATS));
  const rows = new Float32Array(n * GPU_SPRITE_FLOATS);
  for (let k = 0; k < n; k++) {
    [0, 1, 6, 7].forEach((j, t) => { rows[k * 15 + j] = batch.data[k * 4 + t]; });
    [2, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14].forEach((j, t) => { rows[k * 15 + j] = batch.staticData[k * 11 + t]; });
  }
  return rows;
}



// Frames read outside the consume/release handshake (before Pixi took its first, or a resume redrawing the last one)
// can catch pre-render's next frame half written: the header's counts cleared while the queue holds the new rows.
// Before the first frame nothing is drawn; on a resume the batch keeps the rows it last committed. Neither is said.
test('a frame outside the handshake, half written or complete, keeps the last committed rows, and says nothing', async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const s = await quietly(() => scene());
  await quietly(() => bindPixi(px, s));
  const batch = px.entitiesBatch;
  const halfWritten = (b, rows) => {
    writeGpuQueueHeader(px.gpuQueueBuffers[b].header, { sprite: 0, glow: 0, sun: 0, stamp: 0, particle: 0, staticGen: 0 }, 0);
    px.renderQueueBuffers[b].count[0] = rows;
  };
  const errors = [];
  const error = console.error;
  console.error = (msg) => errors.push(String(msg));
  px.renderQueueSync = new Int32Array(new SharedArrayBuffer(8)); // the consume/release handshake pre-render keeps
  try {
    px._newQueueThisFrame = 0;
    px.lastReadFrame = 0;
    halfWritten(0, 300);
    px._setReadBuffer(0);
    px.updateSpritesFromRenderQueue();
    assert.equal(px.visibleEntityCount, 0, 'before the first frame: nothing drawn');
    assert.equal(batch.mesh.visible, false);

    // A frame Pixi took (pre-render's are keyed frames; this stands for one): 300 instances on the batch.
    px._newQueueThisFrame = 1;
    px.lastReadFrame = 1;
    px._setReadBuffer(1);
    batch.data.fill(0.25, 0, 300 * 4);
    batch.geometry.instanceCount = 300;
    batch.mesh.visible = true;
    px.visibleEntityCount = 300;
    const rows = Float32Array.from(batch.data.subarray(0, 300 * 4));

    px._newQueueThisFrame = 0;
    halfWritten(1, 310);
    px.updateSpritesFromRenderQueue();
    assert.equal(px.visibleEntityCount, 300, 'a resume: the last committed rows stay');
    assert.equal(batch.mesh.visible, true);
    assert.deepEqual(Float32Array.from(batch.data.subarray(0, 300 * 4)), rows);

    // N-76: pre-render writing its next frame there, whose header already reads complete, is not committed either.
    writeGpuFrame(px, 1, 310, true, 5, 2);
    px.updateSpritesFromRenderQueue();
    assert.equal(px.visibleEntityCount, 300, 'a frame Pixi did not take, complete or not, is not committed');
    assert.deepEqual(Float32Array.from(batch.data.subarray(0, 300 * 4)), rows);
  } finally {
    console.error = error;
  }
  assert.deepEqual(errors, [], 'nothing said');
});

