// The recorded frames of LW-2's shadow golden (tests/node/lightPassGolden.test.js), as a runner other tests can drive:
// the real pre-render and lighting worker classes in Node on a keyed render-queue memory with shadows, the sun frames'
// region, the stamp and the casters' ways; 26 frames of a scene of 10 lights and 86 casters (three sheets' direction
// tables, cones, a light past maxShadowCastingLights, lighting.updateInterval 1, 2 and 3, a frame the keyed scan
// declines), each folded into the golden's FNV-1a hashes of the rows the pass writes. LW-6: pre-render writes and
// publishes each queue frame, and the lighting worker packs it at its lockstep step (tests/helpers/lightingWorkerBoot.mjs).
// The scene, the queue and the frames are the golden's, line for line (the golden keeps its own copy), so the same run
// gives the golden's hashes. `hooks.beforePack(pre, f, rows, lighting)` runs after pre-render published a frame (its
// queue and the collector's arrays written) and before the lighting worker's step; `hooks.afterPack(pre, f, rows, got,
// lighting)` after it, with the frame's rows (frameRows). Each worker is one instance a process: one run a process
// starts from the golden's state. shadowSceneWorkers gives the same workers, memory and scene to a test that steps them
// itself.
// Users: tests/node/sunFramesQueueKeys.test.js, lightTimers.test.js, lightingWorkerPass.test.js.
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
  GPU_CASTER_WAY_UPDATE_WORDS,
  GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS, computeGpuQueueBufferSize, createGpuQueueViews, gpuQueueCaps,
} from '../../src/render/gpuQueueLayout.js';
import {
  LIGHT_HDR_CASTER_WAYS, LIGHT_HDR_STAMP, LIGHT_HDR_STAMP_LIGHTS, LIGHT_HDR_SUN, LIGHT_STATE_WORDS, computeLightSlotBytes,
  createLightSlotViews,
} from '../../src/render/lightSlots.js';
import { keyedSunPoolWords, keyedSunTableSizes } from '../../src/render/gpuPackClient.js';
import { createRenderQueueMemory, renderQueueMemoryMap } from '../../src/util/renderQueueMemory.js';
import { PIXI_KEYED_HEADER, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';
import { mulberry32 } from '../bench/benchMath.js';
import { coreComponentData, emitSpec, initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { bootLightingBeside, newestLightSlot, stepLighting } from './lightingWorkerBoot.mjs';

export const KEY_CHANGED = 0x80000000;
export const KEY_TEX_ONLY = 0x40000000;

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

export const hex = (x) => `0x${(x >>> 0).toString(16).padStart(8, '0')}`;

export const N = 96; // entities: 0..9 lights, 10..95 casters
export const LIGHTS = 10;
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
 * The pre-render worker on a keyed render-queue memory with shadows, the sun's frames' region, the stamp and the ways, and
 * the lighting worker beside it on the same init data. `map`: the memory's regions with their owners
 * (renderQueueMemoryMap, the same arguments).
 */
async function bootShadows() {
  const { directionTables, textureMetadata, frames } = sheets();
  const caps = gpuQueueCaps(MAX, LIGHTING);
  const poolWords = keyedSunPoolWords(keyedSunTableSizes(directionTables, textureMetadata.proxyToGlobalAnim,
    textureMetadata.animationFrameCount));
  const emit = emitSpec(N, {
    casterBytes: ShadowCaster.getBufferSize(N),
    directionalBytes: DirectionalSprite.getBufferSize(N),
    keyedSunLights: LIGHTING.maxShadowCastingLights,
    keyedSunPoolWords: poolWords,
    casterWays: N,
    pixiKeyed: true,
  });
  const stamp = { maxSun: caps.maxSun, maxPerEntity: LIGHTING.maxShadowsPerEntity, maxLights: LIGHTING.maxShadowCastingLights,
    lightSlotBytes: computeLightSlotBytes(caps) };
  const m = createRenderQueueMemory(MAX, computeBufferSize(MAX), computeGpuQueueBufferSize(caps), emit, stamp);
  const map = renderQueueMemoryMap(MAX, computeBufferSize(MAX), computeGpuQueueBufferSize(caps), emit, stamp);
  const e = m.layout.emit;
  for (const C of [Transform, SpriteRenderer, ShadowCaster, DirectionalSprite, LightEmitter]) C.clearArrays();
  const lightingControl = new SharedArrayBuffer(LightingControl.BYTE_LENGTH);
  const worker = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const data = await initWorker(worker, {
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
  const lighting = await bootLightingBeside(data, N);
  LightingControl.bind(lightingControl);
  const views = [createGpuQueueViews(m.buffer, caps, m.layout.gpuAByte), createGpuQueueViews(m.buffer, caps, m.layout.gpuBByte)];
  const keyed = new Uint32Array(m.buffer, e.keyHeaderByte, PIXI_KEYED_HEADER_WORDS);
  // LW-3: the light slots, as Pixi views them (the shadow rows' place since the GPU queue's version 10).
  const at = m.layout.lightSlots;
  const slots = [createLightSlotViews(m.buffer, caps, at.aByte), createLightSlotViews(m.buffer, caps, at.bByte)];
  const lightState = new Int32Array(m.buffer, at.stateByte, LIGHT_STATE_WORDS);
  return { worker, lighting, m, map, caps, views, keyed, frames, slots, lightState };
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
 * entity's (the keyed scan declines the frame).
 * @returns {number} the rows
 */
function writeShadowQueue(pre, s, k, { decline = false } = {}) {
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
  return n;
}

/**
 * LW-6: the golden's workers, memory and scene for a test that steps them itself (bootShadows' fields): the sun and the
 * lights' query set as the golden's run sets them, lighting.updateInterval 1. `publish(k, camera)` runs pre-render's
 * frame k (the golden's components and queue, its camera [zoom, x, y, rotation] given or the golden's, `pieces` its
 * emit's piece instances) and publishes it, and returns the queue frame; the lighting worker does not step. `close()`
 * puts back what it set. Each worker is one instance a process: a later call boots them on a new scene.
 */
export async function shadowSceneWorkers(seed = 0x1b2c3d) {
  const boot = await bootShadows();
  const { worker: pre, keyed } = boot;
  const r = mulberry32(seed);
  const s = shadowScene(r);
  Sun._float32[Sun.F32.SHADOW_DIR_X] = Math.cos(-0.9);
  Sun._float32[Sun.F32.SHADOW_DIR_Y] = Math.sin(-0.9);
  keyed[PIXI_KEYED_HEADER.LIVE] = 1;
  LightingControl.updateInterval = 1;
  const savedActive = Query.queryActiveEntities;
  const savedFrame = Query.queryPublishedFrame;
  const lightIds = Uint32Array.from({ length: LIGHTS }, (_, i) => i);
  Query.queryActiveEntities = () => lightIds;
  Query.queryPublishedFrame = () => 1;
  const publish = (k, { camera = [1, -40 + 6 * k, -20 + 3 * k, 0], pieces = 0 } = {}) => {
    pre.selectWriteBuffers();
    writeShadowComponents(s, k, r);
    writeShadowQueue(pre, s, k);
    for (let e = LIGHTS; e < N; e++) pre.entityFrameIndex[e] = s.casters[e - LIGHTS].frame;
    pre._emitWriteCount = 0;
    pre._emitPieceInstances = pieces;
    pre._frameCameraZoom = camera[0];
    pre._frameCameraX = camera[1];
    pre._frameCameraY = camera[2];
    pre._frameCameraRot = camera[3];
    keyed[PIXI_KEYED_HEADER.WAYS_DRAWN] = Math.max(0, k - 2);
    pre.packSpriteAndShadowQueues();
    pre.publishFrame();
    return pre.renderQueueFrame;
  };
  const close = () => {
    Query.queryActiveEntities = savedActive;
    Query.queryPublishedFrame = savedFrame;
    LightingControl.unbind();
  };
  return { ...boot, s, publish, close };
}

/** The frames: (interval, camera zoom, x, y, rotation), and the ones whose queue is odd. */
export function shadowFrames() {
  const out = [];
  for (let k = 0; k < 26; k++) {
    const interval = k < 6 ? 1 : k < 14 ? 2 : k < 21 ? 3 : 1;
    const zoom = [1, 1, 0.8, 0.4, 1.5, 1][k % 6];
    out.push({
      k, interval, zoom, camX: -40 + 6 * k, camY: -20 + 3 * k, rot: k % 9 === 4 ? 0.2 : 0,
      decline: k === 2, pieces: k % 5 === 4, waysDrawn: k % 8 === 7 ? 0 : Math.max(0, k - 2),
    });
  }
  return out;
}

/**
 * A frame's rows where the golden reads them: the newest light slot the lighting worker published (Pixi's take, LW-6),
 * made from queue frame `frame` or, when the frame packed nothing, an older one; its header's counts (sun, stamp, ways,
 * lights) and the row columns.
 */
function frameRows(slots, lightState, frame) {
  const newest = newestLightSlot(slots, lightState);
  if (newest.index < 0) throw new Error(`no light slot published by frame ${frame}`);
  if (newest.frame > frame) throw new Error(`the newest light slot was made from frame ${newest.frame}, after ${frame}`);
  const dst = newest.slot;
  const hd = dst.header;
  return {
    sun: hd[LIGHT_HDR_SUN], stamp: hd[LIGHT_HDR_STAMP], ways: hd[LIGHT_HDR_CASTER_WAYS], ids: hd[LIGHT_HDR_STAMP_LIGHTS],
    sunRows: dst.sun, sunWaysFrame: dst.sunWaysFrame, sunWays: dst.sunWays, stampRows: dst.stamp,
    stampLightIdx: dst.stampLightIdx, stampLightIds: dst.stampLightIds, stampLightFade: dst.stampLightFade,
  };
}

/**
 * The golden's 26 frames on a fresh worker, its hooks around each pack (module comment).
 * @returns {Promise<{ counts: string, hashes: object, totals: object, errors: string[] }>} each frame's counts
 *   (sun/stamp/ways/lights) and the golden's row hashes (sun, ways, stamp, stampIdx, ids, fades) as hex
 */
export async function runShadowFrames(hooks = {}) {
  const { worker: pre, lighting, keyed, slots, lightState } = await bootShadows();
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
  const h = {};
  for (const key of ['sun', 'ways', 'stamp', 'stampIdx', 'ids', 'fades']) h[key] = 0x811c9dc5;
  const counts = [];
  const totals = { sun: 0, stamp: 0, ways: 0, ids: 0 };
  try {
    for (const f of shadowFrames()) {
      LightingControl.updateInterval = f.interval;
      pre.selectWriteBuffers();
      writeShadowComponents(s, f.k, r);
      const rows = writeShadowQueue(pre, s, f.k, f);
      for (let e = LIGHTS; e < N; e++) pre.entityFrameIndex[e] = s.casters[e - LIGHTS].frame;
      pre._emitWriteCount = 0;
      pre._emitPieceInstances = f.pieces ? 3 : 0;
      pre._frameCameraZoom = f.zoom;
      pre._frameCameraX = f.camX;
      pre._frameCameraY = f.camY;
      pre._frameCameraRot = f.rot;
      keyed[PIXI_KEYED_HEADER.WAYS_DRAWN] = f.waysDrawn;
      pre.packSpriteAndShadowQueues();
      pre.publishFrame();
      if (hooks.beforePack) hooks.beforePack(pre, f, rows, lighting);
      stepLighting(lighting);
      const got = frameRows(slots, lightState, pre.renderQueueFrame);
      if (hooks.afterPack) hooks.afterPack(pre, f, rows, got, lighting);
      counts.push(`${f.k}:${got.sun}/${got.stamp}/${got.ways}/${got.ids}`);
      totals.sun += got.sun;
      totals.stamp += got.stamp;
      totals.ways += got.ways;
      totals.ids += got.ids;
      h.sun = fnv(h.sun, bytesOf(got.sunRows, got.sun * GPU_KEYED_CASTER_FLOATS));
      h.ways = fnv(fnv(h.ways, bytesOf(got.sunWaysFrame)),
        bytesOf(got.sunWays, got.ways * GPU_CASTER_WAY_UPDATE_WORDS));
      h.stamp = fnv(h.stamp, bytesOf(got.stampRows, got.stamp * GPU_KEYED_STAMP_FLOATS));
      h.stampIdx = fnv(h.stampIdx, bytesOf(got.stampLightIdx, got.stamp));
      h.ids = fnv(h.ids, bytesOf(got.stampLightIds, got.ids));
      h.fades = fnv(h.fades, bytesOf(got.stampLightFade, got.ids));
    }
  } finally {
    Query.queryActiveEntities = savedActive;
    Query.queryPublishedFrame = savedFrame;
    console.error = savedError;
    LightingControl.unbind();
  }
  const hashes = {};
  for (const key of Object.keys(h)) hashes[key] = hex(h[key]);
  return { counts: counts.join(' '), hashes, totals, errors };
}
