// LW-2 (LIGHTING_WORKER_PLAN.md): the golden of pre-render's light pass, recorded before the pass moved out of
// preRenderWorker.js (into ShadowPack and WallRowsPass) and unchanged by the move. The real pre-render class in Node, on
// a render-queue memory laid out as a scene lays it out, runs recorded frames through its stable entry points only
// (the init message, selectWriteBuffers, packSpriteAndShadowQueues, buildVisibilityPolygons, publishFrame, and the
// queue's columns and the collector's arrays it reads), and the bytes the pass writes are folded into FNV-1a hashes:
// - the shadows: the sun's keyed caster rows (with the directional sprites' sun frames), the casters' ways updates and
//   the scan's number, the stamp rows (with the lamps' frames), the stamp rows' light index, the lights' ids and fades,
//   and their counts and flags; at lighting.updateInterval 1, 2 and 3 (frames the tick skips republished the last pack;
//   LW-3: they publish nothing, and the reader's pick names the last pack), lamps with cones (level and leaning), a light
//   past maxShadowCastingLights, a frame whose queue is not the collector's rows, a frame the keyed scan declines;
// - the walls: both row buffers whole (their headers, the frame's signature, the serial, the rows), at interval 1 and 2,
//   cones, compound solids, and frames that stand still so the row cache (OL-9) keeps rows.
// A frame's counts are listed in plain text too, so a change shows where it starts.
// LW-3: the shadow rows left the GPU queue for the two light slots (src/render/lightSlots.js). Each frame reads them where
// Pixi would for the queue frame pre-render built (lightSlotForFrame, Pixi's pick): the rows' hashes and the counts are
// the ones LW-2 recorded, byte for byte; the header's hash, the GPU queue's header and the slot's (its counts, flags,
// frame, version and camera), was recorded again once, when the header moved. The LW-3 tests at the end run the same
// pre-render and scene with a real Pixi worker's pick: a frame the tick skips, pre-render a frame ahead, shadows off.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { DirectionalSprite, MODE_GROUP, MODE_PINNED } from '../../src/components/directionalSprite.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Sun } from '../../src/core/sun.js';
import { Query } from '../../src/core/query.js';
import { LightingControl } from '../../src/core/lightingControl.js';
import { computeBufferSize, RENDER_QUEUE_CAMERA_BYTES } from '../../src/render/renderQueueLayout.js';
import {
  GPU_CASTER_WAY_UPDATE_WORDS, GPU_HDR_FLAGS,
  GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS, computeGpuQueueBufferSize, createGpuQueueViews, gpuQueueCaps,
} from '../../src/render/gpuQueueLayout.js';
import {
  LIGHT_FLAG_KEYED_CASTERS, LIGHT_FLAG_PIECE_CASTERS, LIGHT_HDR_CASTER_WAYS, LIGHT_HDR_FLAGS, LIGHT_HDR_FRAME, LIGHT_HDR_STAMP,
  LIGHT_HDR_STAMP_LIGHTS, LIGHT_HDR_SUN, LIGHT_SLOT_NEWEST, LIGHT_STATE_WORDS, computeLightSlotBytes, createLightSlotViews,
  emptyLightSlotViews, lightSlotForFrame, lightSlotSerial,
} from '../../src/render/lightSlots.js';
import { keyedSunPoolWords, keyedSunTableSizes } from '../../src/render/gpuPackClient.js';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { PIXI_KEYED_HEADER, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';
import { mulberry32 } from '../bench/benchMath.js';
import { bindPoseColumns, cloneWorker, coreComponentData, emitSpec, initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { wallRowsLayout } from '../../src/render/visibility/lampWallRow.js';
import { bootPreRenderGather, makeScene, writeFrame } from '../helpers/visibilityWired.mjs';

const KEY_CHANGED = 0x80000000;
const KEY_TEX_ONLY = 0x40000000;

/** FNV-1a over `bytes`, from `h`. */
function fnv(h, bytes) {
  let x = h >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    x ^= bytes[i];
    x = Math.imul(x, 0x01000193) >>> 0;
  }
  return x;
}

/** A typed view's first `n` elements as bytes (a copy-free view). */
function bytesOf(view, n = view.length) {
  return new Uint8Array(view.buffer, view.byteOffset, n * view.BYTES_PER_ELEMENT);
}

const hex = (x) => `0x${(x >>> 0).toString(16).padStart(8, '0')}`;

// ---------------------------------------------------------------------------------------------------------------------
// The shadows.

const N = 96; // entities: 0..9 lights, 10..95 casters
const LIGHTS = 10;
const MAX = 128; // queue rows
const LIGHTING = {
  enabled: true, shadows: true, maxShadowCastingLights: 6, maxShadowsPerLight: 24, maxShadowsPerEntity: 3, maxLights: 32,
};

/**
 * Three sheets' direction tables (spriteDirections.js buildDirectionTable's fields): 1 eight even directions in two
 * groups, 2 four with flips, 3 five uneven; their animations in the atlas (proxyToGlobalAnim) four frames each.
 */
function sheets() {
  const even = (count, start) => Array.from({ length: count }, (_, k) => start + (k * 2 * Math.PI) / count);
  const directionTables = {
    1: {
      count: 8, uniform: true, start: 0, step: Math.PI / 4, angles: even(8, 0),
      anim: Array.from({ length: 16 }, (_, s) => s), flip: new Array(16).fill(0), groups: ['walk', 'idle'],
      solid: false, contact: false,
    },
    2: {
      count: 4, uniform: true, start: Math.PI / 4, step: Math.PI / 2, angles: even(4, Math.PI / 4),
      anim: [0, 1, 2, 1], flip: [0, 0, 0, 1], groups: ['walk'], solid: false, contact: true,
    },
    3: {
      count: 5, uniform: false, start: 0.2, step: (2 * Math.PI) / 5, angles: [0.2, 1.1, 2.6, 3.9, 5.3],
      anim: [0, 1, 2, 3, 4], flip: [0, 0, 0, 0, 0], groups: ['walk'], solid: true, contact: false,
    },
  };
  const proxy = {};
  const starts = [];
  const counts = [];
  let global = 0;
  let frame = 0;
  for (const id of [1, 2, 3]) {
    const locals = Math.max(...directionTables[id].anim) + 1;
    proxy[id] = [];
    for (let a = 0; a < locals; a++) {
      proxy[id][a] = global;
      starts[global] = frame;
      counts[global] = 4;
      frame += 4;
      global++;
    }
  }
  const textureMetadata = {
    animationFrameStart: starts,
    animationFrameCount: counts,
    proxyToGlobalAnim: proxy,
    animationNameToIndex: {},
    frameWidth: new Uint16Array(frame).fill(32),
    frameHeight: new Uint16Array(frame).fill(48),
  };
  return { directionTables, textureMetadata, frames: frame };
}

/**
 * The pre-render worker on a keyed render-queue memory with shadows, the sun's frames' region, the stamp and the ways.
 * `lightSlots` false: a memory laid out without the light slots (a stamp spec without lightSlotBytes).
 */
async function bootShadows({ lightSlots = true } = {}) {
  const { directionTables, textureMetadata, frames } = sheets();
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
    lightSlotBytes: lightSlots ? computeLightSlotBytes(caps) : 0 });
  const e = m.layout.emit;
  for (const C of [Transform, SpriteRenderer, ShadowCaster, DirectionalSprite, LightEmitter]) C.clearArrays();
  const lightingControl = new SharedArrayBuffer(LightingControl.BYTE_LENGTH);
  const worker = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  await initWorker(worker, {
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
        SpriteRenderer: e.spriteRendererByte,
        ShadowCaster: e.shadowCasterByte,
        DirectionalSprite: e.directionalSpriteByte,
      },
      visibleLightsData: new SharedArrayBuffer(4 + LIGHTING.maxLights * 4),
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
        sync: new SharedArrayBuffer(8),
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
  LightingControl.bind(lightingControl);
  const views = [createGpuQueueViews(m.buffer, caps, m.layout.gpuAByte), createGpuQueueViews(m.buffer, caps, m.layout.gpuBByte)];
  const keyed = new Uint32Array(m.buffer, e.keyHeaderByte, PIXI_KEYED_HEADER_WORDS);
  // LW-3: the light slots, as Pixi views them (the shadow rows' place since the GPU queue's version 10).
  const at = m.layout.lightSlots;
  const slots = [createLightSlotViews(m.buffer, caps, at.aByte), createLightSlotViews(m.buffer, caps, at.bByte)];
  const lightState = new Int32Array(m.buffer, at.stateByte, LIGHT_STATE_WORDS);
  return { worker, m, caps, views, keyed, frames, slots, lightState };
}

/** LW-3: the light slot Pixi reads for queue frame `frame` (pixiWorker.js _pickLightSlot), null before the first publish. */
function slotFor(slots, lightState, frame) {
  const pick = lightSlotForFrame(lightState, 0, slots[0].header, slots[1].header, frame);
  return pick < 0 ? null : slots[pick];
}

/**
 * The GPU queue's flags up to its version 9 (GPU_FLAG_KEYED_CASTERS 8, GPU_FLAG_PIECE_CASTERS 64, reserved since): the
 * light slot's flags in the bits they had, beside the GPU queue header's own, so the golden's flag column keeps its values.
 */
function flagsAsBefore(gpuFlags, lightFlags) {
  return (gpuFlags | 0) | ((lightFlags & LIGHT_FLAG_KEYED_CASTERS) !== 0 ? 8 : 0)
    | ((lightFlags & LIGHT_FLAG_PIECE_CASTERS) !== 0 ? 64 : 0);
}

/** The scene's entities: lights 0..9 (cones, a leaning one, one off, one on the floor, one far away), casters after. */
function shadowScene(r) {
  const lights = [];
  for (let i = 0; i < LIGHTS; i++) {
    const cone = i === 1 || i === 6 || i === 8;
    lights.push({
      x: i === 9 ? 5000 : 90 + 125 * i, y: 140 + 70 * (i % 4), vx: (r() - 0.5) * 30, vy: (r() - 0.5) * 30,
      radius: 200 + 25 * i, shadowRange: i === 3 ? 150 : 0, brightness: i === 2 ? 0.6 : i === 7 ? 0 : 1.2,
      elevation: i === 5 ? 0 : 40, casts: i === 4 ? 0 : 1, angle: 0.3 * i,
      coneCos: cone ? Math.cos((40 * Math.PI) / 180) : -2, floorCos: i === 8 ? Math.cos((60 * Math.PI) / 180) : cone
        ? Math.cos((40 * Math.PI) / 180) : -2,
      coneInvSpan: cone ? 3 : 0, dir: 0.7 * i, offX: i === 6 ? 12 : 0, offY: i === 6 ? -4 : 0,
    });
  }
  const casters = [];
  for (let e = LIGHTS; e < N; e++) {
    const sheet = [1, 2, 3, 0][Math.floor(r() * 4)];
    const count = sheet === 1 ? 8 : sheet === 2 ? 4 : sheet === 3 ? 5 : 8;
    const pickMode = r();
    casters.push({
      e, sheet,
      x: 40 + r() * 1200, y: 60 + r() * 640, vx: (r() - 0.5) * 40, vy: (r() - 0.5) * 40,
      ds: sheet !== 0 && r() < 0.8 ? 1 : 0,
      mode: pickMode < 0.6 ? MODE_GROUP : pickMode < 0.85 ? MODE_PINNED : 0,
      dir: Math.floor(r() * count), anim: Math.floor(r() * 2), frame: Math.floor(r() * 4),
      facing: (r() - 0.5) * 8, facingFrom: r() < 0.7 ? 0 : 1, aimX: (r() - 0.5) * 100, aimY: (r() - 0.5) * 100,
      casts: r() < 0.92 ? 1 : 0, sunKind: r() < 0.7 ? 0 : 1 + Math.floor(r() * 3), lampKind: r() < 0.7 ? 0 : 1 + Math.floor(r() * 3),
      orient: r() < 0.85 ? 0 : 1, opacity: r() < 0.8 ? 1 : 0.5, baseRadius: r() < 0.8 ? 0 : 6,
      view: r() < 0.8 ? 0 : 1 | (2 << 2), ownFrame: r() < 0.1 ? 1 + Math.floor(r() * 20) : 0,
      shadowH: r() < 0.85 ? 20 + r() * 30 : 0, flip: r() < 0.3 ? -1 : 1,
    });
  }
  return { lights, casters };
}

/** The components' columns at frame k (the scene's entities move a little each frame, some walk a frame or turn). */
function writeShadowComponents(s, k, r) {
  for (let i = 0; i < LIGHTS; i++) {
    const L = s.lights[i];
    Transform.active[i] = 1;
    Transform.x[i] = L.x + L.vx * k;
    Transform.y[i] = L.y + L.vy * k;
    Transform.z[i] = 0;
    Transform.rotC[i] = Math.cos(L.angle + 0.05 * k);
    Transform.rotS[i] = Math.sin(L.angle + 0.05 * k);
    LightEmitter.active[i] = 1;
    LightEmitter.radius[i] = L.radius;
    LightEmitter.shadowRange[i] = L.shadowRange;
    LightEmitter.brightness[i] = L.brightness;
    LightEmitter.elevation[i] = L.elevation;
    LightEmitter.castShadows[i] = L.casts;
    LightEmitter.coneCos[i] = L.coneCos;
    LightEmitter.floorCos[i] = L.floorCos;
    LightEmitter.coneInvSpan[i] = L.coneInvSpan;
    LightEmitter.dirC[i] = Math.cos(L.dir);
    LightEmitter.dirS[i] = Math.sin(L.dir);
    LightEmitter.offsetX[i] = L.offX;
    LightEmitter.offsetY[i] = L.offY;
  }
  for (const c of s.casters) {
    const e = c.e;
    if (r() < 0.15) c.frame = (c.frame + 1) % 4;
    if (r() < 0.08) c.dir = (c.dir + 1) % 5;
    Transform.active[e] = 1;
    Transform.x[e] = c.x + c.vx * k;
    Transform.y[e] = c.y + c.vy * k;
    Transform.z[e] = 0;
    Transform.rotC[e] = 1;
    Transform.rotS[e] = 0;
    SpriteRenderer.active[e] = 1;
    SpriteRenderer.spritesheetId[e] = c.sheet;
    DirectionalSprite.active[e] = c.ds;
    DirectionalSprite.mode[e] = c.mode;
    DirectionalSprite.directionIndex[e] = c.dir;
    DirectionalSprite.animation[e] = c.anim;
    DirectionalSprite.facing[e] = c.facing + 0.1 * k;
    DirectionalSprite.facingFrom[e] = c.facingFrom;
    DirectionalSprite.aimX[e] = c.aimX;
    DirectionalSprite.aimY[e] = c.aimY;
    ShadowCaster.active[e] = c.casts;
    ShadowCaster.heightMultiplier[e] = 1;
    ShadowCaster.sunKind[e] = c.sunKind;
    ShadowCaster.lampKind[e] = c.lampKind;
    ShadowCaster.orient[e] = c.orient;
    ShadowCaster.opacity[e] = c.opacity;
    ShadowCaster.baseRadius[e] = c.baseRadius;
    ShadowCaster.view[e] = c.view;
    ShadowCaster.textureId[e] = c.ownFrame;
    ShadowCaster.textureScaleX[e] = c.ownFrame ? 1.25 : 0;
    ShadowCaster.textureScaleY[e] = c.ownFrame ? 0.75 : 0;
    ShadowCaster.textureAnchorX[e] = c.ownFrame ? 0.5 : NaN;
    ShadowCaster.textureAnchorY[e] = c.ownFrame ? 1 : NaN;
  }
}

/**
 * The frame's queue rows as the emit leaves them (a row a caster in entity order, its key its entity, KEY_CHANGED and
 * KEY_TEX_ONLY on some; a glow row among them) and the collector's arrays beside them. `decline`: one row's key is no
 * entity's (the keyed scan declines the frame); `rowsOff`: the collector holds one row fewer than the queue.
 * @returns {number} the rows
 */
function writeShadowQueue(pre, s, k, { decline = false, rowsOff = false } = {}) {
  let n = 0;
  const textureOf = (c) => (c.sheet === 0 ? 0 : (c.sheet - 1) * 16 + c.anim * 4 + c.frame);
  for (const c of s.casters) {
    const e = c.e;
    pre.renderQueueX[n] = Transform.x[e];
    pre.renderQueueY[n] = Transform.y[e];
    pre.renderQueueScaleX[n] = c.flip;
    pre.renderQueueScaleY[n] = 1;
    pre.renderQueueRotC[n] = 1;
    pre.renderQueueRotS[n] = 0;
    pre.renderQueueZ[n] = 0;
    pre.renderQueueAlpha[n] = 1;
    pre.renderQueueTint[n] = 0xffffff;
    pre.renderQueueTextureId[n] = textureOf(c);
    pre.renderQueueAnchorX[n] = 0.5;
    pre.renderQueueAnchorY[n] = 1;
    pre.renderQueueShadowH[n] = c.shadowH;
    pre.renderQueueShadowOffX[n] = 0;
    pre.renderQueueShadowOffY[n] = 0;
    pre.renderQueueType[n] = 0;
    let key = e;
    if ((e + k) % 7 === 0) key |= KEY_CHANGED;
    if ((e + k) % 11 === 0) key |= KEY_CHANGED | KEY_TEX_ONLY;
    pre.renderQueueKey[n] = key >>> 0;
    if (pre.renderQueuePieces) pre.renderQueuePieces[n] = 0;
    if (pre.renderQueueAnimStart) pre.renderQueueAnimStart[n] = 0;
    if (pre.renderQueueAnimWord) pre.renderQueueAnimWord[n] = 0;
    pre._renderableType[n] = 0;
    pre._renderableIndex[n] = e;
    n++;
    if (n === 20) {
      // A light's glow row (queue type 3): the scan leaves it out.
      pre.renderQueueX[n] = Transform.x[1];
      pre.renderQueueY[n] = Transform.y[1];
      pre.renderQueueShadowH[n] = 10;
      pre.renderQueueType[n] = 3;
      pre.renderQueueKey[n] = 0xffffffff;
      pre._renderableType[n] = 3;
      pre._renderableIndex[n] = 1;
      n++;
    }
  }
  if (decline) {
    // A caster row keyed past the entities: no scene makes one (the scan declines the frame and the last pack stands).
    pre.renderQueueKey[5] = 0x3ffffff0;
  }
  pre.renderQueueCount[0] = n;
  pre._collectedRows = rowsOff ? n - 1 : n;
  return n;
}

/** The frames: (interval, camera zoom, x, y, rotation), and the ones whose queue is odd. */
function shadowFrames() {
  const out = [];
  for (let k = 0; k < 26; k++) {
    const interval = k < 6 ? 1 : k < 14 ? 2 : k < 21 ? 3 : 1;
    const zoom = [1, 1, 0.8, 0.4, 1.5, 1][k % 6];
    out.push({
      k, interval, zoom, camX: -40 + 6 * k, camY: -20 + 3 * k, rot: k % 9 === 4 ? 0.2 : 0,
      decline: k === 2, rowsOff: k === 9, pieces: k % 5 === 4, waysDrawn: k % 8 === 7 ? 0 : Math.max(0, k - 2),
    });
  }
  return out;
}

// The golden's values, recorded on the pass in preRenderWorker.js (before LW-2's move); the header's hash recorded again
// at LW-3 (the GPU queue's header without the shadows' words, version 10, and the light slot's header and camera).
const SHADOW_GOLDEN = {
  counts: '0:66/51/53/6/8 1:66/49/53/6/8 2:66/49/53/6/8 3:66/54/3/6/8 4:66/53/3/6/72 5:66/53/3/6/8 6:66/54/1/6/8 '
    + '7:66/50/53/6/8 8:66/50/53/6/8 9:66/49/2/6/72 10:66/49/2/6/72 11:66/46/2/6/8 12:66/46/2/6/8 13:66/45/53/6/8 '
    + '14:66/42/53/6/72 15:66/42/53/6/72 16:66/42/53/6/72 17:66/32/53/6/8 18:66/32/53/6/8 19:66/32/53/6/8 '
    + '20:66/26/53/6/8 21:66/25/53/6/8 22:66/23/53/6/8 23:66/22/53/5/8 24:66/21/53/5/72 25:66/19/53/5/8',
  header: 0x8136bee6,
  sun: 0x1d5e284f,
  ways: 0xa5be917b,
  stamp: 0xc872420d,
  stampIdx: 0x71aba9ac,
  ids: 0xe45ce315,
  fades: 0xe190b758,
};

test('LW-2 golden: the shadows\' pack writes the bytes it wrote before the move', async (t) => {
  const { worker: pre, views, keyed, slots, lightState } = await bootShadows();
  const r = mulberry32(0x1b2c3d);
  const s = shadowScene(r);
  // The sun from the south-west, its shadows to the north-east.
  Sun._float32[Sun.F32.SHADOW_DIR_X] = Math.cos(-0.9);
  Sun._float32[Sun.F32.SHADOW_DIR_Y] = Math.sin(-0.9);
  keyed[PIXI_KEYED_HEADER.LIVE] = 1;
  const savedActive = Query.queryActiveEntities;
  const savedFrame = Query.queryPublishedFrame;
  const savedError = console.error;
  const lightIds = Uint32Array.from({ length: LIGHTS }, (_, i) => i);
  Query.queryActiveEntities = () => lightIds;
  Query.queryPublishedFrame = () => 1;
  const errors = [];
  console.error = (...a) => errors.push(a.join(' '));
  const h = { header: 0x811c9dc5, sun: 0x811c9dc5, ways: 0x811c9dc5, stamp: 0x811c9dc5, stampIdx: 0x811c9dc5, ids: 0x811c9dc5, fades: 0x811c9dc5 };
  const counts = [];
  const totals = { sun: 0, stamp: 0, ways: 0, ids: 0 };
  try {
    for (const f of shadowFrames()) {
      LightingControl.updateInterval = f.interval;
      pre.selectWriteBuffers();
      writeShadowComponents(s, f.k, r);
      writeShadowQueue(pre, s, f.k, f);
      for (let e = LIGHTS; e < N; e++) pre.entityFrameIndex[e] = s.casters[e - LIGHTS].frame;
      pre._emitWriteCount = 0;
      pre._emitPieceInstances = f.pieces ? 3 : 0;
      pre._frameCameraZoom = f.zoom;
      pre._frameCameraX = f.camX;
      pre._frameCameraY = f.camY;
      pre._frameCameraRot = f.rot;
      keyed[PIXI_KEYED_HEADER.WAYS_DRAWN] = f.waysDrawn;
      const gpu = views[pre._queueBuf];
      pre.packSpriteAndShadowQueues();
      // LW-3: what Pixi reads for the queue frame this frame builds.
      const dst = slotFor(slots, lightState, pre.renderQueueFrame + 1);
      assert.ok(dst, `frame ${f.k}: a light slot published`);
      const hd = dst.header;
      const sun = hd[LIGHT_HDR_SUN];
      const stamp = hd[LIGHT_HDR_STAMP];
      const ways = hd[LIGHT_HDR_CASTER_WAYS];
      const ids = hd[LIGHT_HDR_STAMP_LIGHTS];
      counts.push(`${f.k}:${sun}/${stamp}/${ways}/${ids}/${flagsAsBefore(gpu.header[GPU_HDR_FLAGS], hd[LIGHT_HDR_FLAGS])}`);
      totals.sun += sun;
      totals.stamp += stamp;
      totals.ways += ways;
      totals.ids += ids;
      h.header = fnv(fnv(fnv(h.header, bytesOf(gpu.header)), bytesOf(hd)), bytesOf(dst.camera));
      h.sun = fnv(h.sun, bytesOf(dst.sun, sun * GPU_KEYED_CASTER_FLOATS));
      h.ways = fnv(fnv(h.ways, bytesOf(dst.sunWaysFrame)), bytesOf(dst.sunWays, ways * GPU_CASTER_WAY_UPDATE_WORDS));
      h.stamp = fnv(h.stamp, bytesOf(dst.stamp, stamp * GPU_KEYED_STAMP_FLOATS));
      h.stampIdx = fnv(h.stampIdx, bytesOf(dst.stampLightIdx, stamp));
      h.ids = fnv(h.ids, bytesOf(dst.stampLightIds, ids));
      h.fades = fnv(h.fades, bytesOf(dst.stampLightFade, ids));
      pre.publishFrame();
    }
  } finally {
    Query.queryActiveEntities = savedActive;
    Query.queryPublishedFrame = savedFrame;
    console.error = savedError;
    LightingControl.unbind();
  }
  // The frames reach what they are there for.
  assert.ok(totals.sun > 500 && totals.stamp > 500 && totals.ways > 0 && totals.ids > 0, JSON.stringify(totals));
  assert.equal(errors.filter((x) => /declined a frame/.test(x)).length, 1, `the declined frame said once (${errors.join(' | ')})`);
  const got = {
    counts: counts.join(' '),
    header: hex(h.header), sun: hex(h.sun), ways: hex(h.ways), stamp: hex(h.stamp), stampIdx: hex(h.stampIdx),
    ids: hex(h.ids), fades: hex(h.fades),
  };
  t.diagnostic(JSON.stringify(got));
  assert.equal(got.counts, SHADOW_GOLDEN.counts, 'each frame\'s counts (sun/stamp/ways/lights/flags)');
  for (const key of ['header', 'sun', 'ways', 'stamp', 'stampIdx', 'ids', 'fades']) {
    assert.equal(got[key], hex(SHADOW_GOLDEN[key]), `${key}'s bytes`);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The walls.

const WALL_GOLDEN = {
  counts: '0:11/0/1/0 1:11/11/1/2 2:11/11/3/2 3:11/11/3/4 4:11/11/5/4 5:11/11/5/6 6:11/11/7/6 7:11/11/7/8 8:11/11/9/8 '
    + '9:11/11/9/8 10:11/11/9/10 11:11/11/9/10 12:11/11/11/10 13:11/11/11/10 14:11/11/11/12 15:11/11/11/12 '
    + '16:11/11/13/12 17:11/11/13/12 18:11/11/13/14 19:11/11/13/14 20:11/11/15/14 21:11/11/15/16 22:11/11/17/16 '
    + '23:11/11/17/18 24:11/11/19/18 25:11/11/19/20 26:11/11/21/20 27:11/11/21/22 28:11/11/23/22 29:11/11/23/24',
  rows: 0x4c108e43,
};

test('LW-2 golden: the walls\' sweep writes the rows it wrote before the move', async (t) => {
  const scene = makeScene(0x5eed, { lights: 14, boxes: 70, circles: 24, polygons: 16, rings: 3, cones: 0.4 });
  const boot = await bootPreRenderGather(scene, { groundScaleY: 0.8, maxVerts: 256, maxNeighbors: 128 });
  // After the init (a worker's init lets go of the last scene's statics, LightingControl's buffer among them).
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  const { pre, rowSabs } = boot;
  pre.renderQueueFrame = 0;
  const buffers = rowSabs.map((sab) => new Uint8Array(sab));
  const layout = wallRowsLayout(scene.lights, 256);
  const headers = rowSabs.map((sab) => new Int32Array(sab, 0, layout.headerInts));
  // (interval, time): the scene stands still for a few frames now and then, where the row cache keeps rows.
  const frames = [];
  for (let k = 0; k < 30; k++) {
    const interval = k < 8 ? 1 : k < 20 ? 2 : 1;
    // Still: the same time as the period's first frame.
    const from = k >= 3 && k < 8 ? 3 : k >= 12 && k < 18 ? 12 : k >= 24 ? 24 : k;
    frames.push({ k, interval, t: from * 0.11 });
  }
  let h = 0x811c9dc5;
  const counts = [];
  let rows = 0;
  for (const f of frames) {
    LightingControl.updateInterval = f.interval;
    writeFrame(boot, f.t);
    pre.buildVisibilityPolygons();
    pre.renderQueueFrame++;
    h = fnv(fnv(h, buffers[0]), buffers[1]);
    counts.push(`${f.k}:${headers[0][0]}/${headers[1][0]}/${headers[0][layout.serialAt]}/${headers[1][layout.serialAt]}`);
    rows += headers[0][0] + headers[1][0];
  }
  LightingControl.unbind();
  assert.ok(rows > 50, `the frames write rows (${rows})`);
  const got = { counts: counts.join(' '), rows: hex(h) };
  t.diagnostic(JSON.stringify(got));
  assert.equal(got.counts, WALL_GOLDEN.counts, 'each frame\'s rows and serials in buffers A and B');
  assert.equal(got.rows, hex(WALL_GOLDEN.rows), 'both row buffers\' bytes');
});

// ---------------------------------------------------------------------------------------------------------------------
// LW-3: the light slots, on the same pre-render, memory and scene: what pre-render publishes, and what Pixi's pick
// (pixiWorker.js _pickLightSlot, the real method) reads for each queue frame.

/** A Pixi worker (a copy for this test) with no light slot bound yet. */
async function pixiWorker() {
  return cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
}

/** Pixi's light slots as its _initRenderQueue binds them: the memory's two slots, its state word, the empty slot. */
function bindPixiSlots(px, { m, caps }) {
  const at = m.layout.lightSlots;
  px._lightEmpty = emptyLightSlotViews(caps);
  px._lightSlotViews = [createLightSlotViews(m.buffer, caps, at.aByte), createLightSlotViews(m.buffer, caps, at.bByte)];
  px._lightState = new Int32Array(m.buffer, at.stateByte, LIGHT_STATE_WORDS);
  px._lightRead = px._lightEmpty;
  px._lightRowsAge = 0;
}

/** Light slot `which`'s bytes (its header, camera and rows), folded. */
function slotHash({ m }, which) {
  const at = m.layout.lightSlots;
  return fnv(0x811c9dc5, new Uint8Array(m.buffer, which === 0 ? at.aByte : at.bByte, at.bytes));
}

/** What a shadow frame reads beside the worker (the sun's direction, the lights' query) while `fn` runs. */
async function withShadowStatics(keyed, fn) {
  Sun._float32[Sun.F32.SHADOW_DIR_X] = Math.cos(-0.9);
  Sun._float32[Sun.F32.SHADOW_DIR_Y] = Math.sin(-0.9);
  keyed[PIXI_KEYED_HEADER.LIVE] = 1;
  const savedActive = Query.queryActiveEntities;
  const savedFrame = Query.queryPublishedFrame;
  const lightIds = Uint32Array.from({ length: LIGHTS }, (_, i) => i);
  Query.queryActiveEntities = () => lightIds;
  Query.queryPublishedFrame = () => 1;
  try {
    return await fn();
  } finally {
    Query.queryActiveEntities = savedActive;
    Query.queryPublishedFrame = savedFrame;
    LightingControl.unbind();
  }
}

/**
 * Pre-render's frame k, as the golden runs one: its inputs, the sprites' and shadows' pack, the publish.
 * @returns {number} the queue frame it built (a light slot packed in it carries it in LIGHT_HDR_FRAME)
 */
function shadowFrame(pre, s, k, r, keyed) {
  pre.selectWriteBuffers();
  writeShadowComponents(s, k, r);
  writeShadowQueue(pre, s, k);
  for (let e = LIGHTS; e < N; e++) pre.entityFrameIndex[e] = s.casters[e - LIGHTS].frame;
  pre._emitWriteCount = 0;
  pre._emitPieceInstances = 0;
  pre._frameCameraZoom = 1;
  pre._frameCameraX = -40 + 6 * k;
  pre._frameCameraY = -20 + 3 * k;
  pre._frameCameraRot = 0;
  keyed[PIXI_KEYED_HEADER.WAYS_DRAWN] = Math.max(0, k - 2);
  const frame = pre.renderQueueFrame + 1;
  pre.packSpriteAndShadowQueues();
  pre.publishFrame();
  return frame;
}

test('LW-3: at lighting.updateInterval 2 a frame the tick skips publishes nothing, and Pixi\'s pick for it is the last pack', async () => {
  const px = await pixiWorker();
  const boot = await bootShadows();
  const { worker: pre, keyed, lightState } = boot;
  bindPixiSlots(px, boot);
  const r = mulberry32(0x2c3d4e);
  const s = shadowScene(r);
  await withShadowStatics(keyed, () => {
    LightingControl.updateInterval = 2;
    let lastPack = -1;
    let skipped = 0;
    for (let k = 0; k < 8; k++) {
      const state = Atomics.load(lightState, 0);
      const bytes = [slotHash(boot, 0), slotHash(boot, 1)];
      const frame = shadowFrame(pre, s, k, r, keyed);
      // The first frame at the interval packs, then the even ones (lightTick.js: the frames the renderer draws maps on).
      if (k === 0 || frame % 2 === 0) {
        assert.equal(lightSlotSerial(Atomics.load(lightState, 0)), lightSlotSerial(state) + 1, `frame ${frame}: published`);
        lastPack = frame;
      } else {
        skipped++;
        assert.equal(Atomics.load(lightState, 0), state, `frame ${frame}: the tick skips it, nothing published`);
        assert.deepEqual([slotHash(boot, 0), slotHash(boot, 1)], bytes, `frame ${frame}: neither slot written`);
      }
      px._pickLightSlot(frame);
      const read = px._lightRead;
      assert.equal(read.header[LIGHT_HDR_FRAME], lastPack, `frame ${frame}: Pixi's pick is the last pack's slot`);
      assert.equal(px._lightRowsAge, frame - lastPack, `frame ${frame}: the rows' age`);
      assert.ok(read.header[LIGHT_HDR_SUN] > 0, `frame ${frame}: with its rows`);
    }
    assert.ok(skipped >= 3, `frames skipped: ${skipped}`);
  });
});

test('LW-3: pre-render a frame ahead: Pixi\'s pick for F is F\'s slot, which F + 1 leaves alone and F + 2 takes once F is back', async () => {
  const px = await pixiWorker();
  const boot = await bootShadows();
  const { worker: pre, keyed, lightState } = boot;
  bindPixiSlots(px, boot);
  const r = mulberry32(0x3d4e5f);
  const s = shadowScene(r);
  await withShadowStatics(keyed, () => {
    LightingControl.updateInterval = 1;
    shadowFrame(pre, s, 0, r, keyed); // a first pack: both slots have held one by F + 1
    const F = shadowFrame(pre, s, 1, r, keyed);
    const slotF = Atomics.load(lightState, 0) & LIGHT_SLOT_NEWEST;
    const bytesF = slotHash(boot, slotF);
    // Pixi has not taken F yet, and the render queue lets pre-render build F + 1 meanwhile.
    const F1 = shadowFrame(pre, s, 2, r, keyed);
    assert.equal(F1, F + 1);
    const slotF1 = Atomics.load(lightState, 0) & LIGHT_SLOT_NEWEST;
    assert.equal(slotF1, slotF ^ 1, 'F + 1 went into the other slot');
    px._pickLightSlot(F);
    assert.equal(px._lightRead, px._lightSlotViews[slotF], 'Pixi\'s pick for F: F\'s slot, though F + 1\'s is the newest');
    assert.equal(px._lightRead.header[LIGHT_HDR_FRAME], F);
    assert.equal(px._lightRowsAge, 0);
    assert.equal(slotHash(boot, slotF), bytesF, 'F\'s slot\'s bytes as F published them');
    // Pixi draws F and gives it back (the queue holds pre-render's F + 2 until then: renderQueueFrame > consumed + 1).
    const bytesF1 = slotHash(boot, slotF1);
    const F2 = shadowFrame(pre, s, 3, r, keyed);
    assert.equal(Atomics.load(lightState, 0) & LIGHT_SLOT_NEWEST, slotF, 'F + 2 took F\'s slot, F given back');
    assert.equal(px._lightSlotViews[slotF].header[LIGHT_HDR_FRAME], F2);
    px._pickLightSlot(F1);
    assert.equal(px._lightRead, px._lightSlotViews[slotF1], 'Pixi\'s pick for F + 1: its slot');
    assert.equal(px._lightRead.header[LIGHT_HDR_FRAME], F1);
    assert.equal(slotHash(boot, slotF1), bytesF1, 'F + 1\'s slot\'s bytes, F + 2 written beside them');
  });
});

test('LW-3: shadows switched off at run time: Pixi\'s next pick has no rows', async () => {
  const px = await pixiWorker();
  const boot = await bootShadows();
  const { worker: pre, keyed } = boot;
  bindPixiSlots(px, boot);
  const r = mulberry32(0x4e5f60);
  const s = shadowScene(r);
  const pack = pre._shadowPack;
  await withShadowStatics(keyed, () => {
    LightingControl.updateInterval = 2;
    const on = shadowFrame(pre, s, 0, r, keyed);
    px._pickLightSlot(on);
    assert.ok(px._lightRead.header[LIGHT_HDR_SUN] > 0 && px._lightRead.header[LIGHT_HDR_STAMP] > 0, 'rows while on');
    // Off: the flag the pack's early return reads (counts 0, published as an empty pack whatever the interval).
    pack.shadowsEnabled = false;
    try {
      const off = shadowFrame(pre, s, 1, r, keyed);
      px._pickLightSlot(off);
      const h = px._lightRead.header;
      assert.equal(h[LIGHT_HDR_FRAME], off, 'an empty pack published for the frame');
      for (const [what, word] of [['sun rows', LIGHT_HDR_SUN], ['stamp rows', LIGHT_HDR_STAMP], ['ways', LIGHT_HDR_CASTER_WAYS],
        ['lights', LIGHT_HDR_STAMP_LIGHTS], ['flags', LIGHT_HDR_FLAGS]]) {
        assert.equal(h[word], 0, `no ${what}`);
      }
    } finally {
      pack.shadowsEnabled = true;
    }
  });
});

// Last in the file: the init it runs fails half way.
test('LW-3: pre-render\'s init with shadows on and a memory without the light slots is an error', async () => {
  await assert.rejects(bootShadows({ lightSlots: false }), /no light slots/);
});
