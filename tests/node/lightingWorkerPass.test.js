// LW-6 (docs/internal/LIGHTING_WORKER_PLAN.md): the lighting worker packs the shadows from the newest render-queue slot
// pre-render published, on its own schedule, and pre-render does no light work. On the real pre-render and lighting
// workers in Node, on LW-2's golden scene and memory (tests/helpers/lightPassShadowFrames.mjs shadowSceneWorkers), and
// Pixi's real light-slot take (pixiWorker.js _takeLightSlot / _giveLightSlotBack) on a copy of its worker:
// - the slot carries the light pass's inputs, and the worker packs with them;
// - free running, the step after a publish packs it, and Pixi drawing two frames later reads it (age 2), at
//   lighting.updateInterval's schedule (the queue frame + 2);
// - two publishes between two steps: the newest is packed, once;
// - LW-8: on its own loop the worker steps on each publish (a wait on the ready word), not on the display's frame: at
//   lighting.updateInterval 2 no scheduled frame is missed; a publish during a step is stepped on at once; a pause lets
//   go of the wait, and a resume makes one loop, not two;
// - a slot pre-render begins to rewrite while the worker reads it: the pack is thrown away, counted and owed, and the
//   newest light frame stands;
// - Pixi's request word forces a pack off the schedule, once;
// - pre-render's frames write no region the lighting worker owns, and the worker's steps write only those;
// - the steps add no field to the worker; the scene's end lets go of everything it bound.
// LW-3's held slot (skipped, counted, never written) and the schedule's skipped frames are lightPassGolden.test.js'.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { LightingControl } from '../../src/core/lightingControl.js';
import { RENDER_QUEUE_SYNC_BEGUN } from '../../src/render/renderQueueLayout.js';
import {
  LIGHT_HDR_FRAME, LIGHT_SLOT_WRITTEN, LIGHT_STATE_WORDS, createLightSlotViews, emptyLightSlotViews, lightSlotSerial,
} from '../../src/render/lightSlots.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { shadowSceneWorkers } from '../helpers/lightPassShadowFrames.mjs';
import { newestLightSlot, stepLighting, stepLightingFree } from '../helpers/lightingWorkerBoot.mjs';

/** A copy of Pixi's worker with the scene's light slots bound as its _initRenderQueue binds them. */
async function pixiOn({ m, caps }) {
  const px = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  const at = m.layout.lightSlots;
  px._lightEmpty = emptyLightSlotViews(caps);
  px._lightSlotViews = [createLightSlotViews(m.buffer, caps, at.aByte), createLightSlotViews(m.buffer, caps, at.bByte)];
  px._lightState = new Int32Array(m.buffer, at.stateByte, LIGHT_STATE_WORDS);
  px._lightRead = px._lightEmpty;
  px._lightTaken = 0;
  px._lightRowsAge = 0;
  return px;
}

/** Pixi's frame on queue frame `frame`: the light slot it takes at the frame's start (given back at its end). */
function pixiReads(px, frame) {
  px.lastReadFrame = frame;
  px._takeLightSlot();
  const read = { frame: px._lightRead.header[LIGHT_HDR_FRAME], age: px._lightRowsAge };
  px._giveLightSlotBack();
  return read;
}

/** The light slots' publish count. */
const published = ({ lightState }) => lightSlotSerial(Atomics.load(lightState, 0));

/** A light slot's bytes (its header, camera and rows), copied. */
function slotBytes({ m }, which) {
  const at = m.layout.lightSlots;
  return new Uint8Array(m.buffer, which === 0 ? at.aByte : at.bByte, at.bytes).slice();
}

/** Whether the pack would pack queue frame `frame` in lockstep at `interval` with nothing forcing it. */
function scheduled(lighting, frame, interval) {
  const input = lighting._shadowPack.input;
  input.frame = frame;
  input.interval = interval;
  input.force = false;
  return lighting._shadowPack.due();
}

test('LW-6: a queue slot carries the light pass\'s inputs, and the worker packs with them', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, worker: pre, slots, lightState } = w;
  try {
    const camera = [0.8, 120.5, -33.25, 0.2];
    const R = w.publish(0, { camera, pieces: 3 });
    stepLighting(lighting);
    const input = lighting._shadowPack.input;
    assert.deepEqual(Array.from(input.camera), camera, 'the camera pre-render built the frame with, in doubles');
    assert.deepEqual(Array.from(input.canvas), [pre.canvasWidth, pre.canvasHeight], 'its canvas');
    assert.equal(input.pieces, true, 'its emit left piece roots to the GPU');
    const newest = newestLightSlot(slots, lightState);
    assert.equal(newest.frame, R, 'the light frame is the queue frame\'s');
    assert.deepEqual(Array.from(newest.slot.camera), camera, 'and carries its camera');
    const R1 = w.publish(1, { camera: [1, 3, 4, 0] });
    stepLighting(lighting);
    assert.equal(R1, R + 1);
    assert.equal(input.pieces, false, 'no roots');
    assert.deepEqual(Array.from(newestLightSlot(slots, lightState).slot.camera), [1, 3, 4, 0]);
  } finally {
    w.close();
  }
});

test('LW-6: free running, the step after a publish packs it for the frame Pixi draws two later (age 2), at the interval\'s schedule', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, slots, lightState } = w;
  const px = await pixiOn(w);
  try {
    let k = 0;
    for (; k < 4; k++) {
      const R = w.publish(k);
      stepLightingFree(lighting);
      assert.equal(newestLightSlot(slots, lightState).frame, R, `queue frame ${R}: packed at the step after its publish`);
      assert.deepEqual(pixiReads(px, R + 2), { frame: R, age: 2 }, `Pixi's frame ${R + 2} reads it, two frames old`);
    }
    // lighting.updateInterval 3: the schedule's frame is the queue frame + 2 (the frame Pixi draws the rows on), so the
    // worker packs queue frame R when R + 2 is a multiple of 3 (and at its first step at the new interval).
    LightingControl.updateInterval = 3;
    let packs = 0;
    let multiples = 0;
    for (let first = true; k < 14; k++, first = false) {
      const before = published(w);
      const R = w.publish(k);
      stepLightingFree(lighting);
      const packed = published(w) === before + 1;
      assert.equal(packed, first || (R + 2) % 3 === 0, `queue frame ${R}: packed on its turn only`);
      if (packed) packs++;
      if ((R + 2) % 3 === 0) {
        multiples++;
        assert.deepEqual(pixiReads(px, R + 2), { frame: R, age: 2 }, `Pixi's maps' frame ${R + 2} reads queue frame ${R}`);
      }
    }
    assert.ok(packs >= 3 && multiples >= 3, `${packs} packs, ${multiples} maps' frames`);
    assert.equal(lighting.packsForced + lighting.packsDropped + lighting.packsHeld, 0, 'none forced, dropped or held');
  } finally {
    w.close();
  }
});

test('LW-6: two publishes between two steps: the step packs the newest, once', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, slots, lightState } = w;
  try {
    w.publish(0);
    stepLighting(lighting);
    const before = published(w);
    const R0 = w.publish(1, { camera: [1, 10, 20, 0] });
    const R1 = w.publish(2, { camera: [1.25, 30, 40, 0] });
    assert.equal(R1, R0 + 1);
    stepLighting(lighting);
    assert.equal(published(w), before + 1, 'one pack');
    const newest = newestLightSlot(slots, lightState);
    assert.equal(newest.frame, R1, 'from the newest publish');
    assert.deepEqual(Array.from(newest.slot.camera), [1.25, 30, 40, 0], 'with its camera');
    // A step with no publish since: nothing.
    const state = Atomics.load(lightState, 0);
    stepLighting(lighting);
    assert.equal(Atomics.load(lightState, 0), state, 'no new queue frame: no pack');
  } finally {
    w.close();
  }
});

/** Until `done()` holds (the worker's wait wakes it in a task of its own), 2 s at most. */
async function until(done) {
  for (let t = performance.now(); !done(); ) {
    assert.ok(performance.now() - t < 2000, 'the worker did not step');
    await new Promise((r) => setTimeout(r, 1));
  }
}

/** Some tasks' time: a step that would come has come. */
const settle = () => new Promise((r) => setTimeout(r, 20));

test('LW-8: on its own loop the worker steps on each publish: no scheduled frame missed, a publish during a step taken at once, one loop after a pause', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, slots, lightState } = w;
  const update = lighting.update;
  try {
    LightingControl.updateInterval = 2;
    lighting._injectedDeltaTime = 0;
    lighting.isPaused = false;
    lighting.scheduleNextFrame();
    let k = 0;
    for (; k < 8; k++) {
      const steps = lighting.frameNumber;
      const R = w.publish(k);
      await until(() => lighting._lastFrame === R);
      assert.equal(lighting.frameNumber, steps + 1, `queue frame ${R}: one step`);
      if ((R + 2) % 2 === 0) assert.equal(newestLightSlot(slots, lightState).frame, R, `queue frame ${R}: packed on its turn`);
    }
    // A publish while the worker steps: the wait it arms after the step finds it, and it steps again at once.
    let during = 0;
    lighting.update = function (...args) {
      update.apply(this, args);
      if (during === 0) during = w.publish(k++);
    };
    const R = w.publish(k++);
    await until(() => during !== 0 && lighting._lastFrame === during);
    assert.equal(during, R + 1, 'the publish made during the step is stepped on');
    lighting.update = update;
    // A pause: no step on a publish. The resume steps once, then one step a publish (the wait from before the pause
    // does nothing: two loops would step twice).
    lighting.pause();
    const paused = lighting.frameNumber;
    const P = w.publish(k++);
    await settle();
    assert.equal(lighting.frameNumber, paused, 'paused: no step');
    lighting.resume();
    assert.equal(lighting._lastFrame, P, 'the resume steps on the publish made during the pause');
    const resumed = lighting.frameNumber;
    for (let i = 0; i < 3; i++) {
      const Q = w.publish(k++);
      await until(() => lighting._lastFrame === Q);
      await settle();
      assert.equal(lighting.frameNumber, resumed + i + 1, `publish ${i + 1} after the resume: one step`);
    }
  } finally {
    lighting.update = update;
    lighting.pause();
    w.close();
  }
});

test('LW-6: a slot pre-render begins to rewrite while the worker reads it: the pack is thrown away, counted and owed', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, worker: pre, slots, lightState } = w;
  const sync = pre.renderQueueSync;
  const pack = lighting._shadowPack;
  try {
    const R0 = w.publish(0);
    stepLighting(lighting);
    const dropped = lighting.packsDropped;
    // Late: pre-render begins queue frame R1 + 2 (which rewrites R1's slot) while the scan reads R1's rows.
    const R1 = w.publish(1);
    let scans = 0;
    pack.pack = function packTorn() {
      scans++;
      const res = Object.getPrototypeOf(this).pack.call(this);
      Atomics.store(sync, RENDER_QUEUE_SYNC_BEGUN, R1 + 2);
      return res;
    };
    const state = Atomics.load(lightState, 0);
    const newest = newestLightSlot(slots, lightState);
    const bytes = slotBytes(w, newest.index);
    try {
      stepLighting(lighting);
    } finally {
      delete pack.pack;
    }
    assert.equal(scans, 1, 'the scan ran');
    assert.equal(lighting.packsDropped, dropped + 1, 'thrown away, counted (LIGHTING_STATS.PACKS_DROPPED)');
    assert.equal(Atomics.load(lightState, 0), state | LIGHT_SLOT_WRITTEN, 'nothing published; the slot it wrote into is no pack\'s');
    assert.equal(newestLightSlot(slots, lightState).frame, R0, 'the last light frame stands');
    assert.deepEqual(slotBytes(w, newest.index), bytes, 'its slot as it was');
    assert.equal(lighting._packOwed, true, 'owed');
    // The next frame packs (pre-render's frame stores the frame it begins again).
    const R2 = w.publish(2);
    stepLighting(lighting);
    assert.equal(newestLightSlot(slots, lightState).frame, R2);
    assert.equal(lighting._packOwed, false);
    // Early: pre-render began R3 + 2 before the step read R3's inputs: no scan at all.
    const R3 = w.publish(3);
    Atomics.store(sync, RENDER_QUEUE_SYNC_BEGUN, R3 + 2);
    scans = 0;
    pack.pack = function packCounted() {
      scans++;
      return Object.getPrototypeOf(this).pack.call(this);
    };
    const state3 = Atomics.load(lightState, 0);
    try {
      stepLighting(lighting);
    } finally {
      delete pack.pack;
    }
    assert.equal(scans, 0, 'torn before the scan: none');
    assert.equal(lighting.packsDropped, dropped + 2);
    assert.equal(Atomics.load(lightState, 0), state3, 'nothing published');
    assert.equal(lighting._packOwed, true);
    const R4 = w.publish(4);
    stepLighting(lighting);
    assert.equal(newestLightSlot(slots, lightState).frame, R4, 'the next step packs');
    assert.equal(lighting.packsDropped, dropped + 2, 'counted once each');
  } finally {
    w.close();
  }
});

test('LW-6: Pixi\'s request word forces a pack off the schedule, and is taken once', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, slots, lightState } = w;
  try {
    LightingControl.updateInterval = 3;
    let k = 0;
    /** The next queue frame the schedule skips, published with the steps before it. */
    const publishOffSchedule = () => {
      for (;;) {
        const R = w.publish(k++);
        if (!scheduled(lighting, R, 3)) return R;
        stepLighting(lighting);
      }
    };
    w.publish(k++);
    stepLighting(lighting); // the first step at the interval packs
    const forced = lighting.packsForced;
    const R = publishOffSchedule();
    const before = published(w);
    LightingControl.requestLightPack();
    stepLighting(lighting);
    assert.equal(published(w), before + 1, 'asked for: packed');
    assert.equal(newestLightSlot(slots, lightState).frame, R);
    assert.equal(lighting.packsForced, forced + 1, 'counted (LIGHTING_STATS.PACKS_FORCED)');
    assert.equal(LightingControl.takeLightRequest(), false, 'the step took the request');
    publishOffSchedule();
    const after = published(w);
    stepLighting(lighting);
    assert.equal(published(w), after, 'no request: the schedule skips it');
    assert.equal(lighting.packsForced, forced + 1);
  } finally {
    w.close();
  }
});

/** The regions of `map` a writer whose owner names the lighting worker holds, as [name, byte, bytes]. */
function lightingRegions(map) {
  return Object.entries(map.regions).filter(([, r]) => r.bytes > 0 && r.owner.includes('lighting worker'))
    .map(([name, r]) => [name, r.byte, r.bytes]);
}

test('LW-6: pre-render\'s frames write no region the lighting worker owns, and the worker\'s steps write only those', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, m, map } = w;
  try {
    const regions = lightingRegions(map);
    const names = regions.map(([name]) => name);
    for (const name of ['lightState', 'lightSlotA', 'lightSlotB', 'lightPackTables', 'lightPackResults', 'keyedSun',
      'casterWays', 'stampLights', 'stampTable']) {
      assert.ok(names.includes(name), `${name} is the lighting worker's`);
    }
    // A step first, so every region holds what the worker wrote; then a pattern pre-render's frames must leave.
    w.publish(0);
    stepLighting(lighting);
    const all = new Uint8Array(m.buffer);
    const kept = regions.map(([, byte, bytes]) => all.slice(byte, byte + bytes));
    const PATTERN = 0xa7;
    for (const [, byte, bytes] of regions) all.fill(PATTERN, byte, byte + bytes);
    for (let k = 1; k <= 3; k++) w.publish(k);
    for (const [name, byte, bytes] of regions) {
      const at = all.subarray(byte, byte + bytes).findIndex((b) => b !== PATTERN);
      assert.equal(at, -1, `pre-render wrote ${name} at +${at}`);
    }
    regions.forEach(([, byte], i) => all.set(kept[i], byte));
    // The worker's steps: every byte they change lies in a region it owns.
    for (let k = 4; k <= 7; k++) {
      w.publish(k);
      const before = all.slice();
      stepLighting(lighting);
      const outside = [];
      for (let i = 0; i < all.length; i++) {
        if (all[i] === before[i]) continue;
        if (!regions.some(([, byte, bytes]) => i >= byte && i < byte + bytes)) {
          const region = Object.entries(map.regions).find(([, r]) => i >= r.byte && i < r.byte + r.bytes);
          outside.push(`${region ? region[0] : '?'}+${region ? i - region[1].byte : i}`);
          if (outside.length > 8) break;
        }
      }
      assert.deepEqual(outside, [], `frame ${k}: the worker wrote outside its regions`);
    }
  } finally {
    w.close();
  }
});

/** The parts of the worker whose fields the shape check reads, by path. */
const PARTS = ['', '_shadowPack', '_shadowPack.input', '_visibleLights', '_wallRows', '_poses', '_queue'];

/** The fields of the worker and of its PARTS, by dotted path, as their kinds (a class's name, or typeof). */
function shapeOf(worker) {
  const kind = (v) => (v === null ? 'null' : typeof v === 'object' ? v.constructor?.name || 'Object' : typeof v);
  const out = {};
  for (const part of PARTS) {
    const obj = part === '' ? worker : part.split('.').reduce((o, k) => o[k], worker);
    for (const [k, v] of Object.entries(obj)) out[part === '' ? k : `${part}.${k}`] = kind(v);
  }
  return out;
}

test('LW-6: the worker\'s steps (packs, skips, a pack thrown away) add no field and keep each field\'s class', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, worker: pre } = w;
  try {
    w.publish(0);
    stepLighting(lighting);
    const shape = shapeOf(lighting);
    LightingControl.updateInterval = 2;
    for (let k = 1; k < 7; k++) {
      w.publish(k);
      if (k === 4) Atomics.store(pre.renderQueueSync, RENDER_QUEUE_SYNC_BEGUN, pre.renderQueueFrame + 2);
      stepLighting(lighting);
      stepLightingFree(lighting);
    }
    assert.ok(lighting.packsDropped > 0, 'a pack was thrown away');
    assert.deepEqual(shapeOf(lighting), shape);
  } finally {
    w.close();
  }
});

test('LW-6: the scene\'s end lets go of the queue, the slots, the passes and their kernels; a step after it does nothing', async () => {
  const w = await shadowSceneWorkers();
  const { lighting, m } = w;
  try {
    w.publish(0);
    stepLighting(lighting);
    const pack = lighting._shadowPack;
    const lights = lighting._visibleLights;
    assert.ok(lighting._queue.bound && lighting._shadowsOn && pack._stampWasm, 'bound to the scene');
    await lighting.releaseSceneResources();
    assert.equal(lighting._queue.bound, false, 'the queue');
    assert.equal(lighting._shadowsOn, false);
    assert.equal(lighting._wallsOn, false);
    assert.notEqual(lighting._shadowPack, pack, 'a new shadows\' pack: the kernels, regions and query go with the old');
    assert.notEqual(lighting._visibleLights, lights, 'a new list of lights: its query goes');
    assert.equal(lighting._lightSlotViews.every((v) => v.header.buffer !== m.buffer && v.caps === null), true,
      'the light slots (the empty slot\'s views)');
    assert.notEqual(lighting._lightState.buffer, m.buffer, 'the state line');
    assert.equal(lighting._wallRows._visSweep, null, 'the walls\' kernels');
    assert.equal(lighting._poses._sync.length, 0, 'the pose views');
    assert.deepEqual(viewsOn(lighting, m.buffer), [], 'no view on the scene\'s memory stays');
    const state = Atomics.load(w.lightState, 0);
    w.publish(1);
    stepLighting(lighting);
    assert.equal(Atomics.load(w.lightState, 0), state, 'a step after the release packs nothing');
  } finally {
    w.close();
  }
});

/**
 * The paths of the typed arrays held by `root` (its fields, theirs, to a depth of four; not its `self`) whose buffer is
 * `buffer`.
 */
function viewsOn(root, buffer) {
  const out = [];
  const seen = new WeakSet();
  const walk = (v, path, depth) => {
    if (v === null || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (ArrayBuffer.isView(v)) {
      if (v.buffer === buffer) out.push(path);
      return;
    }
    if (depth === 0 || v === globalThis) return;
    for (const [k, x] of Object.entries(v)) {
      // The worker's `self` (in Node the harness' global, which holds the other workers): not the worker's.
      if (k !== 'self') walk(x, `${path}.${k}`, depth - 1);
    }
  };
  walk(root, 'lighting', 4);
  return out;
}
