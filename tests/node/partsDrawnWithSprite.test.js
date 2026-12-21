// N-678. In inputsTogetherScene's stills (60 Hz, WebGL, its movers moved by Transform) a mover's attached decoration and
// its light's halo stood about 20 px ahead of its sprite: one tick of logic's. Pre-render builds its frame while logic
// and physics run their next one (E-661 took the last wait away; with no physics nothing ever ordered pre-render after
// logic). The collect took the sprite's pose, and then the parents list (DX-GPUDECO) and the emit's glow row read
// Transform again, after logic's tick had moved the entity. Every part drawn with an entity now takes the pose its sprite
// was collected at (preRenderWorker.js _drawnPose; preRenderEmit.c glow_row reads it from the halo's collector row).
//
// Logic's tick is put where its thread put it: after the collect wrote the sprite's row, before the halo's row and the
// parents list. It moves the mover 20 px right and 10 px down, turns it a quarter and lifts it 4 px.
// E-702: the sprite's row written by the collect kernel too, which stores it in the row index _drawnPose reads.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { Layer } from '../../src/core/layer.js';
import { Query } from '../../src/core/query.js';
import { computeGpuQueueBufferSize, gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import { computeBufferSize, RENDER_QUEUE_CAMERA_BYTES } from '../../src/render/renderQueueLayout.js';
import { MESH_POSE_FLOATS, createMeshPoseLists } from '../../src/util/meshPoseList.js';
import { PARENT_POSE, PARENT_POSE_FLOATS, createParentPoseLists } from '../../src/util/parentPoseList.js';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { bindPoseColumns, coreComponentData, initWorker, loadWorker } from '../bench/workerHarness.mjs';

const N = 4;
/** The mover: a sprite, an attached decoration and a light 48 px ahead of it with a halo (inputsTogetherScene's). */
const E = 1;
const MAX = 8;
const LIGHT_OFFSET_X = 48;

/** Sheet 1's one animation (texture 0), and the halo's picture (texture 1). */
function metadata() {
  return {
    animationFrameStart: [0, 1],
    animationFrameCount: [1, 1],
    proxyToGlobalAnim: { 1: [0] },
    animationNameToIndex: { _lightHalo: 1 },
    frameWidth: Uint16Array.of(16, 64),
    frameHeight: Uint16Array.of(16, 64),
  };
}

/**
 * A pre-render worker booted as a scene without physics boots it: the emit kernel bound, LightEmitter in the emit's
 * blocks, Transform's pose in the collect's (the glow rows' columns in the memory), and the parents lists.
 */
async function setup() {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const caps = gpuQueueCaps(MAX, { enabled: false });
  const m = createRenderQueueMemory(MAX, computeBufferSize(MAX), computeGpuQueueBufferSize(caps), {
    entities: N,
    textureBytes: 1 << 20,
    spriteBytes: SpriteRenderer.getBufferSize(N),
    casterBytes: 0,
    decorationBytes: 0,
    lightBytes: LightEmitter.getBufferSize(N),
  }, null, false, {
    entities: N, transformBytes: Transform.getBufferSize(N), colliderBytes: 0, rigidBodyBytes: 0, bullets: null, visibility: null,
  });
  const e = m.layout.emit;
  SpriteRenderer.clearArrays();
  LightEmitter.clearArrays();
  const w = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  await initWorker(w, {
    config: {
      worldWidth: 1000, worldHeight: 1000, preRender: { interpolation: false }, lighting: { lightGlow: 'sorted' },
      debug: { checks: false },
    },
    globalEntityCount: N,
    buffers: {
      componentData: { ...coreComponentData(N), SpriteRenderer: m.buffer, LightEmitter: m.buffer },
      componentDataByte: { SpriteRenderer: e.spriteRendererByte, LightEmitter: e.lightEmitterByte },
      parentPoseLists: createParentPoseLists(N),
      parentPoseCapacity: N,
      lightPoseLists: createMeshPoseLists(N),
      lightPoseCapacity: N,
    },
    extra: {
      textureMetadata: metadata(),
      renderQueueMemory: m.memory,
      renderQueueLayout: m.layout,
      renderQueue: {
        maxItems: MAX,
        sync: new SharedArrayBuffer(12),
        dataA: m.buffer,
        dataAByte: m.layout.queueAByte,
        dataB: m.buffer,
        dataBByte: m.layout.queueBByte,
        cameraA: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
        cameraB: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
        entityTextureData: m.buffer,
        entityTextureByte: e.lastTextureByte,
      },
    },
  });
  bindPoseColumns(N);
  const pose = m.layout.collect.poseByte;
  Transform.x = new Float32Array(m.buffer, pose, N);
  Transform.y = new Float32Array(m.buffer, pose + 4 * N, N);
  Transform.rotC = new Float32Array(m.buffer, pose + 12 * N, N);
  Transform.rotS = new Float32Array(m.buffer, pose + 16 * N, N);
  Transform.z = new Float32Array(m.buffer, m.layout.collect.transformByte, N);
  // In the memory too, as the collect kernel reads it (E-702's frames through the kernel).
  Transform.active = new Uint8Array(m.buffer, m.layout.collect.transformByte + 4 * N, N);
  if (!w._emitWasm || !w._emitWasm.texturesReady) throw new Error('the emit kernel did not bind');
  for (let i = 0; i < N; i++) {
    Transform.active[i] = 1;
    Transform.x[i] = 100 * (i + 1);
    Transform.y[i] = 200;
    Transform.rotC[i] = 1;
    Transform.rotS[i] = 0;
    Transform.z[i] = 0;
  }
  const sr = SpriteRenderer;
  sr.active[E] = 1;
  sr.renderVisible[E] = 1;
  sr.spritesheetId[E] = 1;
  sr.animationState[E] = 0;
  sr.scaleX[E] = 1;
  sr.scaleY[E] = 1;
  sr.alpha[E] = 1;
  sr.anchorX[E] = 0.5;
  sr.anchorY[E] = 0.5;
  sr.inheritTransformRotation[E] = 1;
  sr.spriteRotC[E] = 1;
  sr.renderDirty[E] = 1;
  sr.keyedDirty[E] = 1;
  const le = LightEmitter;
  le.active[E] = 1;
  le.radius[E] = 300;
  le.brightness[E] = 1;
  le.color[E] = 0xffcc88;
  le.glow[E] = 1;
  le.glowRadius[E] = 12;
  le.offsetX[E] = LIGHT_OFFSET_X;
  // Every part in view and drawn: no cull, the zoom that shows the decorations.
  w.skipCull = true;
  w._decorationZoomAlpha = 1;
  w._frameCameraBoundsValid = true;
  return w;
}

/** Logic's next tick of the mover (Transform written by its tick, as placeAt writes it). */
function logicTick() {
  Transform.x[E] += 20;
  Transform.y[E] += 10;
  Transform.rotC[E] = 0;
  Transform.rotS[E] = 1;
  Transform.z[E] += 4;
}

/**
 * E-702: the entities' collect as update() runs it, through the collect kernel (the cull off), which writes the sprite's
 * row and, as a drawn pose was asked since the collect before, its entry in the row index; `between` runs where logic's
 * tick lands, after the kernel and before the halo pass that ends the collect (_collectEntityGlow). The index starts with
 * a stale entry for the mover.
 */
function collectByKernel(w, between) {
  const visualRange = Collider.visualRange;
  const glow = Object.getPrototypeOf(w)._collectEntityGlow;
  w.cameraData = new Float32Array(16);
  w._skipCullMode = 1;
  // The scene has no Collider columns in the memory.
  Collider.visualRange = null;
  w._spriteRowOf[E] = 5;
  w._collectEntityGlow = function (...a) {
    between();
    return glow.apply(this, a);
  };
  try {
    w.collectVisibleEntities();
  } finally {
    delete w._collectEntityGlow;
    Collider.visualRange = visualRange;
  }
  assert.equal(w._collectTableWritten, true, 'the kernel took the frame');
  assert.equal(w._rowIndexByKernel, true, 'a drawn pose was asked: the kernel writes the row index');
  assert.equal(w._spriteRowOf[E], 0, 'the kernel indexed the sprite\'s row');
  assert.equal(w._rowsIndexedTo, 0, 'the JS did not walk the rows');
}

/**
 * One frame of pre-render's, in update()'s order: the sprite's collect, the light's halo (_collectEntityGlow, at the end
 * of the entities' collect), the parents list, the emit. `between` runs after the sprite's row is written. `kernel`: the
 * sprite's row by the collect kernel (collectByKernel), else by the JS (collectRenderable).
 */
function frame(w, between, kernel = false) {
  const lights = Query.queryActiveEntities;
  const counts = DecorationPool._attachedDecorationCount;
  Query.queryActiveEntities = () => Uint32Array.of(E);
  DecorationPool._attachedDecorationCount = new Uint8Array(N);
  DecorationPool._attachedDecorationCount[E] = 1;
  try {
    w.selectWriteBuffers();
    w._renderableCount = 0;
    w._bindCollectPoses();
    if (kernel) {
      collectByKernel(w, between);
    } else {
      w.collectRenderable(0, E);
      between();
      w._collectEntityGlow(Transform.x, Transform.y, 1, 0, 0, 0, 1000, 0, 1000);
    }
    w._poseLists.writeParentPoses();
    w._poseLists.writeLightPoses();
    w.buildRenderQueue(1000 / 60);
  } finally {
    Query.queryActiveEntities = lights;
    DecorationPool._attachedDecorationCount = counts;
  }
  const list = w._poseLists._parentPoseLists[w._queueBuf];
  const lightList = w._poseLists._lightPoseLists[w._queueBuf];
  assert.deepEqual(Array.from(lightList.entity.subarray(0, lightList.count[0])), [E], 'the light, listed');
  assert.equal(w.renderQueueCount[0], 2, 'the sprite and its halo');
  assert.deepEqual([w.renderQueueType[0], w.renderQueueType[1]], [0, 3]);
  assert.deepEqual(Array.from(list.entity.subarray(0, list.count[0])), [E], 'the mover, a parent');
  return {
    sprite: { x: w.renderQueueX[0], y: w.renderQueueY[0], rotC: w.renderQueueRotC[0], rotS: w.renderQueueRotS[0], z: w.renderQueueZ[0] },
    halo: { x: w.renderQueueX[1], y: w.renderQueueY[1], z: w.renderQueueZ[1] },
    parent: Array.from(list.pose.subarray(0, PARENT_POSE_FLOATS)),
    light: Array.from(lightList.pose.subarray(0, MESH_POSE_FLOATS)),
  };
}

test('N-678: an attached decoration\'s parent row is where its sprite was collected, though logic moved it since', async () => {
  const w = await setup();
  const { sprite, parent } = frame(w, logicTick);
  assert.deepEqual([sprite.x, sprite.y, sprite.rotC, sprite.rotS, sprite.z], [200, 200, 1, 0, 0], 'the sprite: the pose it was collected at');
  const P = PARENT_POSE;
  assert.deepEqual([parent[P.X], parent[P.Y], parent[P.ROT_C], parent[P.ROT_S], parent[P.Z]], [200, 200, 1, 0, 0],
    'its decorations\' parent: the sprite\'s pose and z, not logic\'s next tick (220, 210, turned, 4 up)');
});

test('N-678: a light\'s halo is where its entity\'s sprite was collected, though logic moved it since', async () => {
  const w = await setup();
  const { sprite, halo } = frame(w, logicTick);
  assert.deepEqual([sprite.x, sprite.y, sprite.z], [200, 200, 0]);
  assert.deepEqual([halo.x, halo.y, halo.z], [200 + LIGHT_OFFSET_X, 200, 0],
    'the halo: its light\'s offset from the sprite\'s pose, not from logic\'s next tick (220, 258 turned, 4 up)');
});

test('N-678: with nothing moving between the reads, the sprite, its halo and its parent row stand as they did', async () => {
  const w = await setup();
  const { sprite, halo, parent } = frame(w, () => {});
  assert.deepEqual([sprite.x, sprite.y], [200, 200]);
  assert.deepEqual([halo.x, halo.y], [200 + LIGHT_OFFSET_X, 200]);
  assert.deepEqual([parent[PARENT_POSE.X], parent[PARENT_POSE.Y]], [200, 200]);
  // A second frame, the mover where logic's tick left it: every part follows (the rows map does not keep last frame's).
  logicTick();
  const next = frame(w, () => {});
  assert.deepEqual([next.sprite.x, next.sprite.y, next.sprite.z], [220, 210, 4]);
  assert.deepEqual([next.halo.x, next.halo.y, next.halo.z], [220, 210 + LIGHT_OFFSET_X, 4], 'turned a quarter: the offset points down');
  assert.deepEqual([next.parent[PARENT_POSE.X], next.parent[PARENT_POSE.Y], next.parent[PARENT_POSE.ROT_S], next.parent[PARENT_POSE.Z]],
    [220, 210, 1, 4]);
});

test('N-701: a light the drawn frame has not got (spawned since logic captured that frame) has no halo and no pool yet', async () => {
  const w = await setup();
  const lights = Query.queryActiveEntities;
  const live = Transform.active;
  Query.queryActiveEntities = () => Uint32Array.of(E);
  // The held frame's copy of active: E not in it. Its light is live (LightEmitter.active 1), its pose the slot's stale one.
  Transform.active = new Uint8Array(N);
  try {
    w.selectWriteBuffers();
    w._renderableCount = 0;
    w._bindCollectPoses();
    w._collectEntityGlow(Transform.x, Transform.y, 1, 0, 0, 0, 1000, 0, 1000);
    w._poseLists.writeLightPoses();
  } finally {
    Query.queryActiveEntities = lights;
    Transform.active = live;
  }
  assert.equal(LightEmitter.active[E], 1);
  assert.equal(w._renderableCount, 0, 'no halo');
  assert.equal(w._poseLists._lightPoseLists[w._queueBuf].count[0], 0, 'no pool pose');
});

test('N-687: a light\'s pose for its pool is where its entity\'s sprite was collected, though logic moved it since', async () => {
  // Pixi centres the light's pool at this pose (lighting.js packLightData), not at the Transform logic has moved on.
  const w = await setup();
  const { sprite, light } = frame(w, logicTick);
  assert.deepEqual([sprite.x, sprite.y], [200, 200]);
  assert.deepEqual(light, [200, 200, 1, 0], 'the sprite\'s pose, not logic\'s next tick (220, 210, turned)');
  logicTick();
  const next = frame(w, () => {});
  assert.deepEqual(next.light, [240, 220, 0, 1], 'the next frame: where the sprite is drawn then');
});

test('E-702: with the sprite\'s row written by the collect kernel, its halo, its parent row and its light\'s pose stand at it, though logic moved it since', async () => {
  // The row index is the kernel's (stored beside the row), not one the JS builds from the rows: a drawn pose was asked
  // the frame before.
  const w = await setup();
  w._rowIndexAsked = true;
  const { sprite, halo, parent, light } = frame(w, logicTick, true);
  const P = PARENT_POSE;
  assert.deepEqual([sprite.x, sprite.y, sprite.rotC, sprite.rotS, sprite.z], [200, 200, 1, 0, 0], 'the sprite: the pose it was collected at');
  assert.deepEqual([halo.x, halo.y, halo.z], [200 + LIGHT_OFFSET_X, 200, 0], 'the halo: the light\'s offset from the sprite\'s pose');
  assert.deepEqual([parent[P.X], parent[P.Y], parent[P.ROT_C], parent[P.ROT_S], parent[P.Z]], [200, 200, 1, 0, 0],
    'its decorations\' parent: the sprite\'s pose and z');
  assert.deepEqual(light, [200, 200, 1, 0], 'its light\'s pool: the sprite\'s pose');
  // The next frame (the first asked its drawn poses), the mover where logic's ticks left it (turned a quarter: the halo's
  // offset points down).
  logicTick();
  const next = frame(w, () => {}, true);
  assert.deepEqual([next.sprite.x, next.sprite.y, next.sprite.z], [240, 220, 8]);
  assert.deepEqual([next.halo.x, next.halo.y, next.halo.z], [240, 220 + LIGHT_OFFSET_X, 8]);
  assert.deepEqual([next.parent[P.X], next.parent[P.Y], next.parent[P.ROT_S], next.parent[P.Z]], [240, 220, 1, 8]);
  assert.deepEqual(next.light, [240, 220, 0, 1]);
});
