// LW-2 (LIGHTING_WORKER_PLAN.md): the light pass's two classes, ShadowPack (src/render/shadowPack.js) and WallRowsPass
// (src/render/visibility/wallRowsPass.js), keep the shape their constructor gives them (CLAUDE.md's engine code rules;
// workerShape.test.js holds the workers to the same): the lighting worker (LW-6; pre-render until then) binds them at its
// init and runs them on frames, and afterwards each has the fields a fresh one has, in the same order (none added later: N-32), every typed array of the
// class it was born with (none born null: E-71), and every field that came to hold a fraction born a double (E-350).
// The lint checks the source too (weed/fields-in-constructor covers both files). LW-6: the worker's other per-scene
// objects too (LightQueueSlots, WallPoseLatch, VisibleLights), the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ShadowPack } from '../../src/render/shadowPack.js';
import { WallRowsPass } from '../../src/render/visibility/wallRowsPass.js';
import { WallPoseLatch } from '../../src/render/visibility/wallPoseLatch.js';
import { LightQueueSlots } from '../../src/render/lightQueueSlots.js';
import { VisibleLights } from '../../src/render/visibleLights.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { DirectionalSprite, MODE_GROUP } from '../../src/components/directionalSprite.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Sun } from '../../src/core/sun.js';
import { Query } from '../../src/core/query.js';
import { LightingControl } from '../../src/core/lightingControl.js';
import { computeBufferSize, RENDER_QUEUE_CAMERA_BYTES } from '../../src/render/renderQueueLayout.js';
import { computeGpuQueueBufferSize, gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import {
  LIGHT_HDR_STAMP, LIGHT_HDR_SUN, LIGHT_STATE_WORDS, computeLightSlotBytes, createLightSlotViews,
} from '../../src/render/lightSlots.js';
import { keyedSunPoolWords, keyedSunTableSizes } from '../../src/render/gpuPackClient.js';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { PIXI_KEYED_HEADER, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';
import { bindPoseColumns, coreComponentData, emitSpec, initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { bootWalls, makeScene, runFrame, writeFrame } from '../helpers/visibilityWired.mjs';
import { bootLightingBeside, newestLightSlot, stepLighting } from '../helpers/lightingWorkerBoot.mjs';

/** A number V8 stores as a Smi: an integer in the 31-bit range, not -0 (a double). As workerShape.test.js has it. */
function isSmi(x) {
  return Number.isInteger(x) && !Object.is(x, -0) && x >= -(2 ** 30) && x < 2 ** 30;
}

/** What a field holds, as its shape sees it: a typed array's class, null, an array, or its typeof. */
function kindOf(v) {
  if (v === null) return 'null';
  if (ArrayBuffer.isView(v)) return v.constructor.name;
  if (Array.isArray(v)) return 'Array';
  return typeof v;
}

/**
 * `used` (bound and run) against `born` (a fresh instance): the same fields in the same order; a typed array born as
 * the class it holds now (never null); any other field born as what it holds now, or null (an object bound later);
 * a field holding a fraction now born a double. Returns the problems, by field.
 */
function shapeProblems(label, born, used) {
  const out = [];
  const bornKeys = Object.keys(born);
  const usedKeys = Object.keys(used);
  if (bornKeys.join() !== usedKeys.join()) {
    out.push(`${label}: fields ${usedKeys.filter((k) => !bornKeys.includes(k)).join(' ') || '(none new)'} past the `
      + `constructor's, or out of its order`);
  }
  for (const key of bornKeys) {
    const b = born[key];
    const u = used[key];
    const bk = kindOf(b);
    const uk = kindOf(u);
    if (ArrayBuffer.isView(b) || ArrayBuffer.isView(u)) {
      if (bk !== uk) out.push(`${label}.${key}: born ${bk}, holds ${uk} (a typed array is born an empty one of its class)`);
    } else if (b !== null && bk !== uk) {
      out.push(`${label}.${key}: born ${bk}, holds ${uk}`);
    }
    if (typeof u === 'number' && !Number.isInteger(u) && isSmi(b)) {
      out.push(`${label}.${key}: holds ${u}, born ${b} (a Smi: start it as -0, or NaN for "none")`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// ShadowPack: pre-render with shadows, its sun frames' region, the stamp and the casters' ways, and the lighting worker
// beside it.

const N = 40; // entities: 0..5 lights, the casters after
const LIGHTS = 6;
const MAX = 64;
const LIGHTING = {
  enabled: true, shadows: true, maxShadowCastingLights: 4, maxShadowsPerLight: 16, maxShadowsPerEntity: 2, maxLights: 16,
};

/** One sheet of eight directions, an animation a direction of four frames, its atlas tables typed as textureMetadata.js makes them. */
function sheet() {
  const directionTables = {
    1: {
      count: 8, uniform: true, start: 0, step: Math.PI / 4,
      angles: Array.from({ length: 8 }, (_, k) => (k * Math.PI) / 4),
      anim: Array.from({ length: 8 }, (_, k) => k), flip: new Array(8).fill(0), groups: ['walk'], solid: false, contact: false,
    },
  };
  const proxy = { 1: Uint32Array.from({ length: 8 }, (_, a) => a) };
  const textureMetadata = {
    animationFrameStart: Int32Array.from({ length: 8 }, (_, a) => a * 4),
    animationFrameCount: new Int32Array(8).fill(4),
    proxyToGlobalAnim: proxy,
    animationNameToIndex: {},
    frameWidth: new Uint16Array(32).fill(32),
    frameHeight: new Uint16Array(32).fill(48),
  };
  return { directionTables, textureMetadata };
}

async function bootShadows() {
  const { directionTables, textureMetadata } = sheet();
  const caps = gpuQueueCaps(MAX, LIGHTING);
  const poolWords = keyedSunPoolWords(keyedSunTableSizes(directionTables, textureMetadata.proxyToGlobalAnim,
    textureMetadata.animationFrameCount));
  const m = createRenderQueueMemory(MAX, computeBufferSize(MAX), computeGpuQueueBufferSize(caps), emitSpec(N, {
    casterBytes: ShadowCaster.getBufferSize(N),
    directionalBytes: DirectionalSprite.getBufferSize(N),
    keyedSunLights: LIGHTING.maxShadowCastingLights,
    keyedSunPoolWords: poolWords,
    casterWays: N,
    pixiKeyed: true,
  }), { maxSun: caps.maxSun, maxPerEntity: LIGHTING.maxShadowsPerEntity, maxLights: LIGHTING.maxShadowCastingLights,
    lightSlotBytes: computeLightSlotBytes(caps) });
  const e = m.layout.emit;
  for (const C of [Transform, SpriteRenderer, ShadowCaster, DirectionalSprite, LightEmitter]) C.clearArrays();
  const lightingControl = new SharedArrayBuffer(LightingControl.BYTE_LENGTH);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const data = await initWorker(pre, {
    config: { worldWidth: 2000, worldHeight: 1500, lighting: LIGHTING, camera: { floorScaleY: 0.8 } },
    globalEntityCount: N,
    buffers: {
      componentData: {
        ...coreComponentData(N),
        SpriteRenderer: m.buffer,
        ShadowCaster: m.buffer,
        DirectionalSprite: m.buffer,
        LightEmitter: new SharedArrayBuffer(LightEmitter.getBufferSize(N)),
      },
      componentDataByte: {
        SpriteRenderer: e.spriteRendererByte, ShadowCaster: e.shadowCasterByte, DirectionalSprite: e.directionalSpriteByte,
      },
      lightingControl,
    },
    extra: {
      sunData: new SharedArrayBuffer(Sun.BYTE_LENGTH),
      shadows: {
        enabled: true,
        maxShadowCastingLights: LIGHTING.maxShadowCastingLights,
        maxShadowsPerLight: LIGHTING.maxShadowsPerLight,
        maxShadowsPerEntity: LIGHTING.maxShadowsPerEntity,
      },
      directionTables,
      textureMetadata,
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
      gpuQueue: { dataA: m.buffer, dataAByte: m.layout.gpuAByte, dataB: m.buffer, dataBByte: m.layout.gpuBByte, caps },
    },
  });
  bindPoseColumns(N);
  const lighting = await bootLightingBeside(data, N);
  LightingControl.bind(lightingControl);
  // LW-3: the shadow rows' light slots, as Pixi views them.
  const at = m.layout.lightSlots;
  const slots = [createLightSlotViews(m.buffer, caps, at.aByte), createLightSlotViews(m.buffer, caps, at.bByte)];
  const lightState = new Int32Array(m.buffer, at.stateByte, LIGHT_STATE_WORDS);
  const keyed = new Uint32Array(m.buffer, e.keyHeaderByte, PIXI_KEYED_HEADER_WORDS);
  return { pre, lighting, slots, lightState, keyed };
}

/** Frame k's lights (a cone among them) and casters (walking, turning), and the queue rows the emit would leave. */
function writeShadowFrame(pre, k) {
  for (let i = 0; i < LIGHTS; i++) {
    Transform.active[i] = 1;
    Transform.x[i] = 100 + 150 * i + 3 * k;
    Transform.y[i] = 200 + 40 * (i % 3);
    Transform.rotC[i] = 1;
    Transform.rotS[i] = 0;
    LightEmitter.active[i] = 1;
    LightEmitter.radius[i] = 260 + 10 * i;
    LightEmitter.brightness[i] = i === 2 ? 0.6 : 1.2;
    LightEmitter.elevation[i] = 40;
    LightEmitter.castShadows[i] = 1;
    const cone = i === 1;
    LightEmitter.coneCos[i] = cone ? Math.cos(0.7) : -2;
    LightEmitter.floorCos[i] = cone ? Math.cos(0.7) : -2;
    LightEmitter.coneInvSpan[i] = cone ? 3 : 0;
    LightEmitter.dirC[i] = Math.cos(0.4 * i);
    LightEmitter.dirS[i] = Math.sin(0.4 * i);
  }
  let n = 0;
  for (let e = LIGHTS; e < N; e++) {
    Transform.active[e] = 1;
    Transform.x[e] = 60 + 29 * (e - LIGHTS) + 2 * k;
    Transform.y[e] = 120 + 13 * ((e * 7) % 31);
    Transform.rotC[e] = 1;
    Transform.rotS[e] = 0;
    SpriteRenderer.active[e] = 1;
    SpriteRenderer.spritesheetId[e] = 1;
    DirectionalSprite.active[e] = 1;
    DirectionalSprite.mode[e] = MODE_GROUP;
    DirectionalSprite.directionIndex[e] = (e + k) % 8;
    DirectionalSprite.animation[e] = 0;
    DirectionalSprite.facing[e] = 0.3 * e + 0.1 * k;
    ShadowCaster.active[e] = 1;
    ShadowCaster.heightMultiplier[e] = 1;
    ShadowCaster.sunKind[e] = e % 5 === 0 ? 1 : 0;
    ShadowCaster.opacity[e] = 1;
    pre.renderQueueX[n] = Transform.x[e];
    pre.renderQueueY[n] = Transform.y[e];
    pre.renderQueueScaleX[n] = 1;
    pre.renderQueueScaleY[n] = 1;
    pre.renderQueueRotC[n] = 1;
    pre.renderQueueRotS[n] = 0;
    pre.renderQueueZ[n] = 0;
    pre.renderQueueAlpha[n] = 1;
    pre.renderQueueTint[n] = 0xffffff;
    pre.renderQueueTextureId[n] = ((e + k) % 8) * 4 + (k % 4);
    pre.renderQueueAnchorX[n] = 0.5;
    pre.renderQueueAnchorY[n] = 1;
    pre.renderQueueShadowH[n] = 24 + (e % 4) * 5.5;
    pre.renderQueueShadowOffX[n] = 0;
    pre.renderQueueShadowOffY[n] = 0;
    pre.renderQueueType[n] = 0;
    pre.renderQueueKey[n] = e;
    pre._renderableType[n] = 0;
    pre._renderableIndex[n] = e;
    pre.entityFrameIndex[e] = k % 4;
    n++;
  }
  pre.renderQueueCount[0] = n;
}

test('LW-2: ShadowPack keeps its constructor\'s shape through the lighting worker\'s bind and frames at intervals 1 and 2', async () => {
  const born = new ShadowPack();
  const bornQueue = new LightQueueSlots();
  const { pre, lighting, slots, lightState, keyed } = await bootShadows();
  Sun._float32[Sun.F32.SHADOW_DIR_X] = Math.cos(-0.9);
  Sun._float32[Sun.F32.SHADOW_DIR_Y] = Math.sin(-0.9);
  keyed[PIXI_KEYED_HEADER.LIVE] = 1;
  const savedActive = Query.queryActiveEntities;
  const savedFrame = Query.queryPublishedFrame;
  const lightIds = Uint32Array.from({ length: LIGHTS }, (_, i) => i);
  Query.queryActiveEntities = () => lightIds;
  Query.queryPublishedFrame = () => 1;
  const savedDetail = lighting.collectDetailedStats;
  lighting.collectDetailedStats = true; // the stamp lights' timer runs (a fraction of a ms)
  let sun = 0;
  let stamp = 0;
  try {
    for (let k = 0; k < 8; k++) {
      LightingControl.updateInterval = k < 4 ? 1 : 2;
      pre.selectWriteBuffers();
      writeShadowFrame(pre, k);
      pre._emitWriteCount = 0;
      pre._emitPieceInstances = 0;
      pre._frameCameraZoom = k % 2 ? 0.75 : 1.25;
      pre._frameCameraX = -30 + 5 * k;
      pre._frameCameraY = -10 + 2 * k;
      pre._frameCameraRot = 0;
      keyed[PIXI_KEYED_HEADER.WAYS_DRAWN] = k;
      pre.packSpriteAndShadowQueues();
      pre.publishFrame();
      // LW-6: the lighting worker's lockstep step on it, and the slot Pixi takes (pixiWorker.js _takeLightSlot).
      stepLighting(lighting);
      const dst = newestLightSlot(slots, lightState).slot;
      sun += dst.header[LIGHT_HDR_SUN];
      stamp += dst.header[LIGHT_HDR_STAMP];
    }
  } finally {
    Query.queryActiveEntities = savedActive;
    Query.queryPublishedFrame = savedFrame;
    lighting.collectDetailedStats = savedDetail;
    LightingControl.unbind();
  }
  assert.ok(sun > 0 && stamp > 0, `the frames packed rows (sun ${sun}, stamp ${stamp})`);
  assert.ok(lighting.shadowQTimeThisFrame > 0 && !Number.isInteger(lighting.shadowQTimeThisFrame), 'the step timed');
  assert.deepEqual(shapeProblems('LightQueueSlots', bornQueue, lighting._queue), []);
  const pack = lighting._shadowPack;
  assert.ok(pack instanceof ShadowPack);
  assert.ok(pack._stampWasm !== null && pack._sunFrameTables !== null, 'bound with the stamp and the direction tables');
  assert.ok(!Number.isInteger(pack._floorScaleY), 'a fraction where a Smi would change the field\'s representation');
  assert.deepEqual([...shapeProblems('ShadowPack', born, pack), ...shapeProblems('ShadowPack.input', born.input, pack.input)], []);
});

// ---------------------------------------------------------------------------------------------------------------------
// WallRowsPass: the lighting worker with walls (the gather in the engine memory), then an init without them (its release).

test('LW-2: WallRowsPass keeps its constructor\'s shape through the lighting worker\'s bind, sweeps at intervals 1 and 2, and release', async () => {
  const born = new WallRowsPass();
  const bornPoses = new WallPoseLatch();
  const bornLights = new VisibleLights();
  const scene = makeScene(0x5eed, { lights: 8, boxes: 30, circles: 10, polygons: 6, rings: 2, cones: 0.4 });
  const boot = await bootWalls(scene, { maxVerts: 256, maxNeighbors: 128 });
  const { driver, worker } = boot;
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  driver.renderQueueFrame = 0;
  let rows = 0;
  try {
    for (let k = 0; k < 8; k++) {
      LightingControl.updateInterval = k < 4 ? 1 : 2;
      writeFrame(boot, k < 6 ? 0.1 * k : 0.5);
      const frame = runFrame(boot);
      rows += frame ? frame.lamps.length : 0;
      driver.renderQueueFrame++;
    }
  } finally {
    LightingControl.unbind();
  }
  assert.ok(rows > 0, `the sweeps wrote rows (${rows})`);
  const walls = worker._wallRows;
  assert.ok(walls instanceof WallRowsPass);
  assert.ok(walls._visSweep !== null && walls._wallRowsWrite !== null, 'bound with the sweep and the row buffers');
  assert.equal(walls._poses, worker._poses, 'the worker\'s pose latch is its pose source');
  assert.ok(worker._poses instanceof WallPoseLatch);
  assert.deepEqual(shapeProblems('WallRowsPass', born, walls), []);
  assert.deepEqual(shapeProblems('WallPoseLatch', bornPoses, worker._poses), []);
  assert.deepEqual(shapeProblems('VisibleLights', bornLights, worker._visibleLights), []);
  // The next init without walls lets the memory and the kernels go: the same fields still.
  await bootWalls(scene, { walls: false });
  assert.equal(walls._visSweep, null, 'released');
  assert.equal(walls._wallRowsWrite, null);
  assert.deepEqual(shapeProblems('WallRowsPass (released)', born, walls), []);
  assert.deepEqual(shapeProblems('WallPoseLatch (released)', bornPoses, worker._poses), []);
});
