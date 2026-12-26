// LW-7 (docs/internal/LIGHTING_WORKER_PLAN.md): Pixi's light preparation before it takes the queue. On a copy of the real
// Pixi worker (tests/bench/workerHarness.mjs):
// - the light data packed apart from the light pass's uniforms (PixiLighting.prepareLightData, then
//   writeLightPassUniforms) is updateLighting's, bit for bit, and nothing goes to the GPU before the uniforms;
// - the lights' cull takes a margin (computeVisibleLights).
// On the real pre-render and lighting workers (LW-2's golden scene, tests/helpers/lightPassShadowFrames.mjs) and Pixi's
// real frame (update, _lightBeforeQueue, its light tick, the light slot's take and give back), its passes stubbed:
// - the slot goes back before Pixi takes the queue: the worker packs twice meanwhile, none held;
// - the order rule: no maps from rows newer than the queue frame drawn, whatever the lag; a camera jump draws the maps
//   again after the sprites from the copy kept of the slot, without a take;
// - N-726: a renderer slower than pre-render, a queue frame always out past the one it draws, draws its maps every frame,
//   and at lighting.updateInterval 2 every second one, a camera jump included.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { Transform } from '../../src/components/transform.js';
import { LightingControl } from '../../src/core/lightingControl.js';
import { Query } from '../../src/core/query.js';
import { lightDataTextureFloatCount } from '../../src/util/utils.js';
import {
  LIGHT_HDR_FRAME, LIGHT_HDR_STAMP_LIGHTS, LIGHT_STATE_WORDS, createLightSlotViews, emptyLightSlotViews, keptLightSlotViews,
  lightSlotSerial,
} from '../../src/render/lightSlots.js';
import { PixiLightTick } from '../../src/render/pixi/lightTick.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { shadowSceneWorkers } from '../helpers/lightPassShadowFrames.mjs';
import { newestLightSlot, stepLightingFree } from '../helpers/lightingWorkerBoot.mjs';

const N = 6;
const MAX_LIGHTS = 8;

/** Six lights: a cone among them, one raised, colours apart. */
function lights() {
  LightEmitter.initializeArrays(new SharedArrayBuffer(LightEmitter.getBufferSize(N)), N);
  Transform.active = new Uint8Array(N).fill(1);
  Transform.x = new Float32Array([100, 300, 520, 40, 700, 260]);
  Transform.y = new Float32Array([100, 300, 80, 410, 520, 600]);
  Transform.z = new Float32Array([0, 0, 12, 0, 0, 0]);
  Transform.rotC = new Float32Array([1, 0, 1, 1, 0.6, 1]);
  Transform.rotS = new Float32Array([0, 1, 0, 0, 0.8, 0]);
  Collider.visualRange = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    LightEmitter.active[i] = 1;
    LightEmitter.brightness[i] = 1;
    LightEmitter.resetCone(i);
    LightEmitter.radius[i] = 120 + 40 * i;
    LightEmitter.color[i] = 0x203040 * (i + 1);
  }
  LightEmitter.elevation[2] = 30;
  new LightEmitter(1).coneAngle = Math.PI / 3;
}

/**
 * A copy of Pixi's worker whose light pass is a uniform object: its camera, canvas and light data texture as the pass
 * keeps them, the uploads counted (columns sent), `visible` the lights in view.
 */
async function pixiLights(visible, lastLive = -1) {
  const px = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  px.lightingEnabled = true;
  px._groundScaleY = 0.5;
  px._groundInvScaleY = 2;
  px.maxLights = MAX_LIGHTS;
  px._renderZoom = 1.25;
  px._renderCameraX = 10;
  px._renderCameraY = 20;
  px._renderCameraRot = 0;
  px.canvasWidth = 800;
  px.canvasHeight = 600;
  px._sunMapOn = false;
  const l = px.lighting;
  l.lightDataFloats = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS)).fill(7);
  l.lightDataLive = lastLive;
  l.lightDataSource = {};
  l.lightConeCosSeen = new Float32Array(0);
  l.visibleLightsAll = visible.map((entityId) => ({ entityId, distSq: 0 }));
  l.visibleLightsAllCount = visible.length;
  const uploads = [];
  l._uploadLightDataTexture = (columns) => {
    uploads.push({ columns, data: l.lightDataFloats.slice() });
    return true;
  };
  const cameras = [];
  l._stampLightCamera = (u, x, y, zoom) => cameras.push([x, y, zoom]);
  l.applyLightingViewport = (w, h) => cameras.push([w, h]);
  l.lightingShader = { resources: { uniforms: { uniforms: { uConeCount: -1 }, update() {} } } };
  return { px, l, uploads, cameras };
}

test('LW-7: the light data packed apart from the pass\'s uniforms is updateLighting\'s, bit for bit; nothing goes up before the uniforms', async () => {
  lights();
  for (const [visible, lastLive] of [[[0, 1, 2, 3, 4, 5], -1], [[2, 1], 5], [[4, 0, 1], 3]]) {
    const whole = await pixiLights(visible, lastLive);
    whole.l.updateLighting(false);
    const halves = await pixiLights(visible, lastLive);
    halves.l.prepareLightData();
    assert.equal(halves.uploads.length, 0, 'packed: nothing sent up');
    assert.equal(halves.cameras.length, 0, 'nor the camera');
    assert.equal(halves.l.lightingShader.resources.uniforms.uniforms.uConeCount, -1, 'nor a uniform');
    assert.equal(halves.l.lightsPacked, visible.length);
    halves.l.writeLightPassUniforms(true);
    assert.equal(whole.uploads.length, 1, 'updateLighting sends it up once');
    assert.equal(whole.uploads[0].data[0], Transform.x[visible.includes(1) ? 1 : visible[0]], 'the first slot\'s light');
    assert.deepEqual(halves.l.lightDataFloats, whole.l.lightDataFloats, `lights ${visible}: the light data`);
    assert.deepEqual(halves.uploads, whole.uploads, 'the same columns sent, with the same bytes');
    assert.deepEqual(halves.cameras, whole.cameras, 'the camera and the viewport');
    assert.equal(halves.l.lightDataLive, whole.l.lightDataLive);
    assert.equal(halves.l.lightingShader.resources.uniforms.uniforms.uConeCount,
      whole.l.lightingShader.resources.uniforms.uniforms.uConeCount, 'the cone lights');
    assert.equal(whole.l.lightingShader.resources.uniforms.uniforms.uConeCount, visible.includes(1) ? 1 : 0);
  }
});

test('LW-7: the lights\' cull grows by its margin on each side', async () => {
  lights();
  const { px, l } = await pixiLights([]);
  // The view: x 10..650, y 20..500 (800 x 600 at zoom 1.25); the lights from the query (no list of Pixi's).
  px.lighting.visibleLightsData = null;
  const savedQuery = Query.queryActiveEntities;
  Query.queryActiveEntities = () => Uint32Array.of(0, 3, 5);
  try {
    // Lights 0 (reach 120), 3 (240) and 5 (320), each moved out of the view.
    Transform.x[3] = 10 - 240 - 20; // its reach ends 20 px left of the view
    Transform.y[5] = 500 + 320 + 40; // 40 px below it
    Transform.x[0] = 650 + 120 + 10; // 10 px right of it
    const ids = () => Array.from({ length: l.visibleLightsAllCount }, (_, i) => l.visibleLightsAll[i].entityId).sort();
    l.computeVisibleLights();
    assert.deepEqual(ids(), [], 'none in view');
    l.computeVisibleLights(32);
    assert.deepEqual(ids(), [0, 3], 'the two within 32 px');
    l.computeVisibleLights(48);
    assert.deepEqual(ids(), [0, 3, 5]);
  } finally {
    Query.queryActiveEntities = savedQuery;
  }
});

/** The light slots Pixi holds (lightSlotAcquire's bits on the state line): 0 for none. */
const heldBits = (lightState) => (Atomics.load(lightState, 0) >> 1) & 3;

/** The golden scene's camera for its frame k (shadowSceneWorkers' publish), `jump` px further right. */
const sceneCamera = (k, jump = 0) => [1, -40 + 6 * k + jump, -20 + 3 * k, 0];

/**
 * A copy of Pixi's worker on the scene's light slots (bound as _initRenderQueue binds them) that draws with its real
 * frame (update: the early part, the light tick, the slot's take and give back) and its passes stubbed, each logged with
 * what it reads: the maps (and the lamps' tiles) the light slot's header, camera and stamp lights, or the copy kept of
 * them, and whether Pixi held the slot then; the sprites the queue frame. Its take of the queue runs `wait()` (what
 * happens elsewhere meanwhile), which returns the queue frame the frame takes (its camera: `cameraOf(frame)`).
 */
async function pixiFrames({ m, caps }, wait, cameraOf) {
  const px = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  const at = m.layout.lightSlots;
  px._lightEmpty = emptyLightSlotViews(caps);
  px._lightKept = keptLightSlotViews(caps);
  px._lightSlotViews = [createLightSlotViews(m.buffer, caps, at.aByte), createLightSlotViews(m.buffer, caps, at.bByte)];
  px._lightState = new Int32Array(m.buffer, at.stateByte, LIGHT_STATE_WORDS);
  px._lightRead = px._lightEmpty;
  px._lightTaken = 0;
  px._lightRowsFrame = 0;
  px._lightRowsAge = 0;
  px._lightMapsSerial = -1;
  px._lightMapFrames = 0;
  px._lightRowsOld = 0;
  px.lightingEnabled = true;
  px.shadowsEnabled = true;
  px._lampMapOn = true;
  px._facesUsed = true;
  px.decalsEnabled = false;
  px._injectedDeltaTime = 0;
  px.collectDetailedStats = false;
  px.renderQueueSync = new Int32Array(4);
  px._deferredRenderQueueRelease = 0;
  px._cameraInitialized = true;
  px.canvasWidth = 800;
  px.canvasHeight = 600;
  const log = [];
  const held = () => heldBits(px._lightState);
  const reads = (step) => {
    const slot = px._lightRead;
    const n = slot.header[LIGHT_HDR_STAMP_LIGHTS];
    log.push({
      step, held: held(), kept: slot === px._lightKept, rows: slot.header[LIGHT_HDR_FRAME], header: Array.from(slot.header),
      camera: Array.from(slot.camera), lights: Array.from(slot.stampLightIds.subarray(0, n)),
    });
  };
  const camera = (frame) => {
    const c = cameraOf(frame);
    px._renderZoom = c[0];
    px._renderCameraX = c[1];
    px._renderCameraY = c[2];
    px._renderCameraRot = c[3];
  };
  px.lightTick = new PixiLightTick(px);
  px.gpuIsAvailable = () => true;
  px.presentationIsActive = () => true;
  px.rememberDeltaTime = () => {};
  px._framePacer = { enabled: false };
  px.consumeNextRenderQueue = function takeQueue() {
    log.push({ step: 'queue', held: held() });
    this.lastReadFrame = wait();
    return true;
  };
  px.renderQuality = { frame() {} };
  px.ensureCameraBeforeFirstFrame = () => {};
  px.updateCameraTransform = () => camera(px.lastReadFrame);
  px.particleLayers = { update() {} };
  px.syncLayerAlphaFromSharedState = () => {};
  px.syncLayerPresentationFromSharedState = () => {};
  px.shouldDrawFrameLockedPasses = () => true;
  px.syncLayerResolutionFromSharedState = () => {};
  px.uploadTextureLookupIfNeeded = () => {};
  px.shadowMaps = { drawsEarly: () => true };
  px.lampMap = { readTiles: () => reads('tiles') };
  px.lighting = {
    lightingShader: {},
    lightingRT: null,
    lightPrepared: false,
    prepareLightEarly() {
      this.lightPrepared = true;
      log.push({ step: 'prepare', held: held() });
    },
    drawFrameLights(light, maps, prepared) {
      log.push({ step: 'lights', maps, prepared });
      if (maps) px.lampMap.readTiles();
    },
    renderLightingToTexture() {},
  };
  px.drawFrameSprites = () => log.push({ step: 'sprites', frame: px.lastReadFrame });
  px.drawFrameShadows = (drawMaps, early, again) => {
    if (drawMaps) reads(early ? 'maps-early' : again ? 'maps-again' : 'maps');
  };
  px.drawFrameCustomLayers = () => {};
  px.glowLayer = { draw() {} };
  px.applyLayerVisibility = () => {};
  px.presentStage = () => {};
  /** One frame: its log (the order rule checked: no maps from rows newer than the queue frame its sprites draw). */
  const frame = (drawn) => {
    camera(drawn);
    px.lastReadFrame = drawn;
    log.length = 0;
    px.update(16.67, 1, false);
    const out = log.slice();
    const sprites = out.find((e) => e.step === 'sprites').frame;
    for (const e of out) {
      if (e.step.startsWith('maps')) assert.ok(e.rows <= sprites, `maps from queue frame ${e.rows} drawn with frame ${sprites}`);
    }
    assert.equal(out.find((e) => e.step === 'queue').held, 0, 'nothing held while Pixi takes the queue');
    assert.equal(held(), 0, 'nothing held after the frame');
    return out;
  };
  return { px, frame };
}

/** A frame's steps, in order, with the light slot's rows frame each map or tiles read took. */
const steps = (log) => log.map((e) => (e.rows === undefined ? e.step : `${e.step}:${e.rows}${e.held ? '' : e.kept ? ' kept' : ' free'}`));

test('LW-7: Pixi gives the light slot back before it takes the queue: the lighting worker packs twice meanwhile, none held', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, slots, lightState } = w;
  // The worker is one instance a process: its counts run on from the scene before.
  const heldBefore = lighting.packsHeld;
  try {
    // The worker packed queue frame R; Pixi drew R + 1 (pre-render one frame ahead of the worker).
    const R = w.publish(0);
    stepLightingFree(lighting);
    w.publish(1);
    const read = newestLightSlot(slots, lightState).index;
    const serial = lightSlotSerial(Atomics.load(lightState, 0));
    let packs = 0;
    const { px, frame } = await pixiFrames(w, () => {
      // While Pixi takes the queue and draws: two queue frames published, each packed at the worker's next step.
      for (const k of [2, 3]) {
        w.publish(k);
        stepLightingFree(lighting);
        packs++;
      }
      return R + 2;
    }, (f) => sceneCamera(f - R));
    const log = frame(R + 1);
    assert.deepEqual(steps(log), [`tiles:${R}`, `maps-early:${R}`, 'prepare', 'queue', 'lights', 'sprites'],
      'the maps from the slot before the queue; after it, the light data packed then and the sprites');
    assert.equal(log.find((e) => e.step === 'lights').prepared, true);
    assert.equal(packs, 2);
    assert.equal(lightSlotSerial(Atomics.load(lightState, 0)), serial + 2, 'both packs published');
    assert.equal(lighting.packsHeld - heldBefore, 0, 'none skipped for a slot Pixi held');
    assert.equal(slots[read].header[LIGHT_HDR_FRAME], R + 3, 'the slot Pixi read was written again while Pixi drew');
    assert.equal(px.lightTick.mapsLate, 0);
    assert.equal(px._lightMapFrames, 1);
    // The same two packs while the slot is held (LW-6 held it to the frame's end): the second waits.
    px._takeLightSlot();
    for (const k of [4, 5]) {
      w.publish(k);
      stepLightingFree(lighting);
    }
    px._giveLightSlotBack();
    assert.equal(lighting.packsHeld - heldBefore, 1, 'a hold to the frame\'s end costs the worker its second pack');
  } finally {
    w.close();
  }
});

test('LW-7: the order rule on the real workers: no maps from rows newer than the queue frame drawn; a camera jump draws the maps again from the copy kept', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, slots, lightState } = w;
  // The worker is one instance a process: its counts run on from the scene before.
  const heldBefore = lighting.packsHeld;
  try {
    const R = w.publish(0);
    stepLightingFree(lighting);
    w.publish(1);
    stepLightingFree(lighting);
    let during = () => {};
    let takes = R;
    const jumpAt = 8;
    const { px, frame } = await pixiFrames(w, () => {
      during();
      return takes;
    }, (f) => sceneCamera(f - R, f - R >= jumpAt ? 100 : 0));
    const step = (k) => {
      w.publish(k, { camera: sceneCamera(k, k >= jumpAt ? 100 : 0) });
      stepLightingFree(lighting);
    };
    // Rows R + 1, from the frame after the one drawn last (R): drawn before the queue is taken (LW-8: R + 1 is out, and the
    // queue brings it or a newer one).
    takes = R + 1;
    assert.deepEqual(steps(frame(R)), [`tiles:${R + 1}`, `maps-early:${R + 1}`, 'prepare', 'queue', 'lights', 'sprites']);
    // No new pack: the same rows again, after the queue (as LW-6), and the one packed meanwhile is the one drawn.
    w.publish(2);
    during = () => stepLightingFree(lighting);
    takes = R + 2;
    assert.deepEqual(steps(frame(R + 1)), ['queue', 'lights', `tiles:${R + 2}`, 'sprites', `maps:${R + 2}`]);
    // No new pack before the queue, and one packed meanwhile from rows newer than the queue frame it takes (R + 4
    // with R + 3): the pack before it, the rows it drew last, again after the queue (N-726).
    w.publish(3);
    during = () => {
      w.publish(4);
      stepLightingFree(lighting);
    };
    takes = R + 3;
    assert.deepEqual(steps(frame(R + 2)), ['queue', 'lights', `tiles:${R + 2}`, 'sprites', `maps:${R + 2}`]);
    during = () => {};
    takes = R + 4;
    assert.deepEqual(steps(frame(R + 3)), [`tiles:${R + 4}`, `maps-early:${R + 4}`, 'prepare', 'queue', 'lights', 'sprites']);
    // The worker behind Pixi: rows R + 5 drawn with queue frame R + 6; then rows R + 6, no newer than the frame drawn
    // last; both before the queue.
    step(5);
    w.publish(6);
    takes = R + 6;
    assert.deepEqual(steps(frame(R + 4)), [`tiles:${R + 5}`, `maps-early:${R + 5}`, 'prepare', 'queue', 'lights', 'sprites']);
    stepLightingFree(lighting);
    during = () => step(7);
    takes = R + 7;
    assert.deepEqual(steps(frame(R + 6)), [`tiles:${R + 6}`, `maps-early:${R + 6}`, 'prepare', 'queue', 'lights', 'sprites']);
    // A camera jump (100 px) between the frame drawn last and the one the queue brings: the maps drawn early (rows
    // R + 7) are drawn again after the sprites from the copy of the slot kept when it went back, without a take, while
    // the worker has written that slot again (R + 9).
    const readAt = newestLightSlot(slots, lightState).index;
    during = () => {
      step(8);
      step(9);
    };
    takes = R + 9;
    const log = frame(R + 7);
    assert.deepEqual(steps(log), [
      `tiles:${R + 7}`, `maps-early:${R + 7}`, 'prepare', 'queue', 'lights', `tiles:${R + 7} kept`, 'sprites',
      `maps-again:${R + 7} kept`,
    ]);
    assert.equal(slots[readAt].header[LIGHT_HDR_FRAME], R + 9, 'the slot read early holds the worker\'s newer rows');
    const early = log.find((e) => e.step === 'maps-early');
    const again = log.find((e) => e.step === 'maps-again');
    assert.deepEqual(again.header, early.header, 'the header kept');
    assert.deepEqual(again.camera, early.camera, 'its camera');
    assert.deepEqual(again.lights, early.lights, 'its stamp lights');
    assert.equal(lighting.packsHeld - heldBefore, 0, 'none skipped for a slot Pixi held');
    assert.equal(px.lightTick.mapsLate, 3, 'after the sprites: no fresh pack before the queue (twice), and the jump');
  } finally {
    w.close();
  }
});

test('N-726: a renderer slower than pre-render, two queue frames packed past the last one drawn at every frame, draws the maps of each frame from its own rows', async () => {
  const w = await shadowSceneWorkers();
  const { lighting } = w;
  // The worker is one instance a process: its counts run on from the scene before.
  const heldBefore = lighting.packsHeld;
  try {
    const R = w.publish(0);
    stepLightingFree(lighting);
    w.publish(1);
    stepLightingFree(lighting);
    let takes = R + 1;
    const { px, frame } = await pixiFrames(w, () => takes, (f) => sceneCamera(f - R));
    for (let k = 1; k <= 12; k++) {
      // Pixi drew R + k - 1 and gave it back: pre-render publishes R + k + 1, as far as its backpressure goes, and the
      // worker packs it before Pixi's next frame.
      w.publish(k + 1);
      stepLightingFree(lighting);
      takes = R + k;
      assert.deepEqual(steps(frame(R + k - 1)), [`tiles:${R + k}`, `maps-early:${R + k}`, 'prepare', 'queue', 'lights', 'sprites'], `frame ${k}`);
      assert.equal(px._lightRowsAge, 0);
    }
    assert.equal(px._lightMapFrames, 12, 'maps at every frame');
    assert.equal(px.lightTick.mapsLate, 0);
    assert.equal(lighting.packsHeld - heldBefore, 0, 'none skipped for a slot Pixi held');
  } finally {
    w.close();
  }
});

test('N-726: at lighting.updateInterval 2, a camera jump under a renderer slower than pre-render: its maps on the next frame, and every second one from then on', async () => {
  // The jump forces a frame of both halves, which asks the worker for a pack out of turn: from there the newest slot is a
  // frame too new at every maps' frame, and refusing it forced the next one, for as long as the renderer was slower.
  for (const jumpAt of [13, 14]) {
    const w = await shadowSceneWorkers();
    const { lighting } = w;
    try {
      LightingControl.updateInterval = 2;
      const camera = (k) => sceneCamera(k, k >= jumpAt ? 400 : 0);
      const publish = (k) => {
        w.publish(k, { camera: camera(k) });
        stepLightingFree(lighting);
      };
      const R = w.publish(0);
      stepLightingFree(lighting);
      publish(1);
      let takes = R;
      const { px, frame } = await pixiFrames(w, () => takes, (f) => camera(f - R));
      px.lighting.lightingRT = {};
      let rows = 0; // the queue frame the maps on the screen were made from
      const maps = [];
      for (let k = 1; k <= 26; k++) {
        publish(k + 1);
        takes = R + k;
        const drawn = frame(R + k - 1).filter((e) => e.step.startsWith('maps'));
        if (drawn.length > 0) {
          rows = drawn[drawn.length - 1].rows;
          maps.push(k);
        }
        if (k > jumpAt) assert.ok(rows >= R + jumpAt, `jump at ${jumpAt}, frame ${k}: maps from rows ${rows - R}, before the jump`);
      }
      const after = maps.filter((k) => k > jumpAt);
      for (let i = 1; i < after.length; i++) assert.equal(after[i] - after[i - 1], 2, `maps every second frame: ${after}`);
    } finally {
      w.close();
    }
  }
});
