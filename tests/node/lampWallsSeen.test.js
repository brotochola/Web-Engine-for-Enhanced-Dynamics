// LW-6 (docs/internal/LIGHTING_WORKER_PLAN.md): Pixi makes its own list of lights in view, and the lighting worker its
// own for the walls' sweep, a frame or two apart. With walls, a lamp the newest sweep did not look at has no rows yet,
// and drawn without them it would light through every wall: Pixi holds it dark until a sweep has looked at it. The
// sweep publishes the lamps it looked at beside its rows (lampWallRow.js writeSeenLamps: the buffer's seen list, whose
// serial is the rows'), and Pixi's list keeps only those (PixiLighting.holdUnsweptLamps). On the real lighting worker's
// sweep (tests/helpers/visibilityWired.mjs) and Pixi's real list (pixiWorker.js _collectVisibleLights):
// - each sweep's buffer carries the lamps it was given, every row's lamp among them;
// - with walls, a lamp no sweep looked at yet is held out of Pixi's list, then drawn once a sweep lists it; without walls
//   nothing is held;
// - a sweep whose poses physics rewrote while it ran publishes nothing (its lamps stay held), is counted and owed, and
//   the next step sweeps off the schedule.
import test from 'node:test';
import assert from 'node:assert/strict';

import { LightEmitter } from '../../src/components/lightEmitter.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { LightingControl } from '../../src/core/lightingControl.js';
import { Query } from '../../src/core/query.js';
import { VisibleLights } from '../../src/render/visibleLights.js';
import { newestWallRows, wallRowsLayout } from '../../src/render/visibility/lampWallRow.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { WORLD_H, WORLD_W, bootWalls, makeScene, runFrame, writeFrame } from '../helpers/visibilityWired.mjs';

const SCENE = { lights: 8, boxes: 50, circles: 16, polygons: 8, rings: 1 };
const MAX_VERTS = 512; // bootWalls' default

/** The two rows' buffers as Pixi reads them: each one's header (its sweep's serial) and seen list. */
function rowViews(rowSabs, layout) {
  return rowSabs.map((sab) => ({
    header: new Int32Array(sab, 0, layout.headerInts),
    seen: new Int32Array(sab, layout.seenByte, layout.seenInts),
  }));
}

/** A buffer's seen list as an array of entities. */
const seenOf = (view) => Array.from(view.seen.subarray(1, 1 + view.seen[0]));

/** A [count, id...] list's ids, sorted. */
const idsOf = (list) => Array.from(list.subarray(1, 1 + list[0])).sort((a, b) => a - b);

/** The scene's lights (the first entities), each lit (brightness 1: writeFrame leaves it). */
function lightIds(scene) {
  const ids = Uint32Array.from({ length: scene.lights }, (_, i) => i);
  for (const id of ids) LightEmitter.brightness[id] = 1;
  return ids;
}

/** The lights' query as Pixi's and the worker's lists read it, answering `ids()`; returns the put-back. */
function stubLightQuery(ids) {
  const savedActive = Query.queryActiveEntities;
  const savedFrame = Query.queryPublishedFrame;
  Query.queryActiveEntities = () => ids();
  Query.queryPublishedFrame = () => 1;
  return () => {
    Query.queryActiveEntities = savedActive;
    Query.queryPublishedFrame = savedFrame;
  };
}

/**
 * A copy of Pixi's worker reading the scene's rows (PixiLighting.initWallRows on the init data's two buffers) with its
 * own list of lights bound as its init binds it, no camera (zoom 1 at 0, 0), its canvas the world.
 */
async function pixiOnRows(boot) {
  const px = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  px._useWebGpu = false;
  px.lighting.initWallRows({
    maxLights: boot.scene.lights, maxPolygonVertices: MAX_VERTS, rowsA: boot.rowSabs[0], rowsB: boot.rowSabs[1],
  });
  px._visibleLights = new VisibleLights();
  px._visibleLights.bind({ cap: boot.scene.lights, query: [LightEmitter], cullingRatio: 0, warnLabel: '[RENDERER]' });
  px.lighting.visibleLightsData = new Uint32Array(boot.scene.lights + 1);
  px._lightCamera = new Float64Array(4);
  px.cameraData = null;
  px.canvasWidth = WORLD_W;
  px.canvasHeight = WORLD_H;
  return px;
}

/** Pixi's list of lights for its frame now, sorted. */
function pixiLights(px) {
  px._collectVisibleLights();
  return idsOf(px.lighting.visibleLightsData);
}

test('LW-6: each sweep publishes beside its rows the lamps it looked at, every row\'s lamp among them', async () => {
  const scene = makeScene(0x5ee1, SCENE);
  const boot = await bootWalls(scene, { maxNeighbors: 256 });
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  try {
    const { driver } = boot;
    const layout = wallRowsLayout(scene.lights, MAX_VERTS);
    const views = rowViews(boot.rowSabs, layout);
    writeFrame(boot, 0);
    const all = Array.from(driver.visibleLightsData.subarray(1, 1 + driver.visibleLightsData[0]));
    assert.equal(all.length, scene.lights);
    driver.renderQueueFrame = 0;
    const first = runFrame(boot);
    const b0 = newestWallRows(views[0].header, views[1].header, layout.serialAt);
    assert.deepEqual(seenOf(views[b0]), all, 'the lamps it was given, in order');
    assert.ok(first.lamps.length > 0, 'some lamp has walls in its reach');
    for (const lamp of first.lamps) assert.ok(all.includes(lamp), `row lamp ${lamp} is in the list`);
    // The next sweep without one lamp: the other buffer, its own list; the first's list stays as it was.
    const dropped = all[2];
    const fewer = all.filter((l) => l !== dropped);
    driver.visibleLightsData[0] = fewer.length;
    driver.visibleLightsData.set(fewer, 1);
    driver.renderQueueFrame = 1;
    runFrame(boot);
    const b1 = newestWallRows(views[0].header, views[1].header, layout.serialAt);
    assert.equal(b1, 1 - b0, 'the other buffer');
    assert.deepEqual(seenOf(views[b1]), fewer);
    assert.deepEqual(seenOf(views[b0]), all, 'the older sweep\'s list as it was');
  } finally {
    LightingControl.unbind();
  }
});

test('LW-6: with walls, Pixi holds a lamp no sweep looked at yet out of its list, and draws it once a sweep lists it', async () => {
  const scene = makeScene(0x5ee2, SCENE);
  const boot = await bootWalls(scene, { maxNeighbors: 256 });
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  const lights = lightIds(scene);
  const restore = stubLightQuery(() => lights);
  try {
    const { driver } = boot;
    writeFrame(boot, 0);
    const px = await pixiOnRows(boot);
    const all = Array.from(lights);
    assert.equal(px.lighting.wallRowsOn, true);
    assert.deepEqual(pixiLights(px), [], 'before the first sweep every lamp is held');
    // A sweep that did not look at lamp `late` (it came into view after the worker's list was made).
    const late = all[5];
    const fewer = all.filter((l) => l !== late);
    driver.visibleLightsData[0] = fewer.length;
    driver.visibleLightsData.set(fewer, 1);
    driver.renderQueueFrame = 0;
    runFrame(boot);
    assert.deepEqual(pixiLights(px), fewer, 'the lamp no sweep looked at is held');
    // The next sweep looks at it.
    writeFrame(boot, 0.25);
    driver.renderQueueFrame = 1;
    runFrame(boot);
    assert.deepEqual(pixiLights(px), all, 'once swept, drawn');
    // Without walls nothing is held.
    px.lighting.wallRowsOn = false;
    writeFrame(boot, 0.5);
    driver.visibleLightsData[0] = 1;
    driver.renderQueueFrame = 2;
    runFrame(boot);
    assert.deepEqual(pixiLights(px), all, 'no walls: every lamp in view');
  } finally {
    restore();
    LightingControl.unbind();
  }
});

test('LW-6: a sweep whose poses physics rewrote while it ran publishes nothing, is counted and owed, and the next step sweeps', async () => {
  const scene = makeScene(0x5ee3, SCENE);
  const boot = await bootWalls(scene, { maxNeighbors: 256 });
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  const worker = boot.worker;
  const walls = worker._wallRows;
  const all = Array.from(lightIds(scene));
  let inView = all;
  const restore = stubLightQuery(() => Uint32Array.from(inView));
  // A physics publish the worker's poses latch (wallPoseLatch.js); no live body, so the sweep reads the Transform.
  const savedActive = RigidBody.active;
  RigidBody.active = new Uint8Array(0);
  const N = scene.entities;
  const poseSync = new Int32Array(new SharedArrayBuffer(4));
  const pose = () => ({ x: Transform.x, y: Transform.y, rotC: Transform.rotC, rotS: Transform.rotS });
  worker._poses.bind(poseSync, [pose(), pose()], N);
  Atomics.store(poseSync, 0, 1);
  let sweeps = 0;
  let tearOnce = false;
  walls._buildVisibilityPolygonsSwept = function sweepCounted(lights) {
    sweeps++;
    Object.getPrototypeOf(this)._buildVisibilityPolygonsSwept.call(this, lights);
    // Physics publishes twice while it runs: the buffer it latched may have been rewritten.
    if (tearOnce) Atomics.store(poseSync, 0, this._poses.latched + 2);
    tearOnce = false;
  };
  try {
    const layout = wallRowsLayout(scene.lights, MAX_VERTS);
    const views = rowViews(boot.rowSabs, layout);
    const newest = () => views[newestWallRows(views[0].header, views[1].header, layout.serialAt)];
    const input = worker._shadowPack.input;
    input.camera.set([1, 0, 0, 0]);
    input.canvas.set([WORLD_W, WORLD_H]);
    writeFrame(boot, 0);
    const px = await pixiOnRows(boot);
    const late = all[6];
    inView = all.filter((l) => l !== late);
    // Interval 3: queue frame 4 is its first sweep, 7 its next scheduled one.
    worker._sweepWalls(4, 4, 3, false, false);
    assert.equal(sweeps, 1);
    assert.deepEqual(seenOf(newest()).sort((a, b) => a - b), inView, 'the worker\'s own list of lights in view');
    const serial = newest().header[layout.serialAt];
    const dropped = worker.sweepsDropped;
    // The torn sweep looks at every lamp, `late` too, but publishes nothing.
    inView = all;
    tearOnce = true;
    worker._sweepWalls(7, 7, 3, false, false);
    assert.equal(sweeps, 2, 'it swept');
    assert.equal(newest().header[layout.serialAt], serial, 'nothing published');
    assert.equal(worker.sweepsDropped, dropped + 1, 'counted (LIGHTING_STATS.SWEEPS_DROPPED)');
    assert.equal(worker._sweepOwed, true, 'owed');
    assert.deepEqual(pixiLights(px), all.filter((l) => l !== late), 'Pixi still holds the lamp only the torn sweep saw');
    // Frame 8 is off the schedule; the owed sweep runs.
    worker._sweepWalls(8, 8, 3, false, false);
    assert.equal(sweeps, 3);
    assert.equal(newest().header[layout.serialAt], serial + 1, 'published');
    assert.equal(worker._sweepOwed, false);
    assert.deepEqual(pixiLights(px), all, 'and the lamp is drawn');
    worker._sweepWalls(9, 9, 3, false, false);
    assert.equal(sweeps, 3, 'nothing owed: the schedule skips frame 9');
    // A queue slot torn before the step read it: no sweep at all, counted and owed.
    worker._sweepWalls(10, 10, 3, false, true);
    assert.equal(sweeps, 3, 'torn inputs: no sweep');
    assert.equal(worker.sweepsDropped, dropped + 2);
    assert.equal(worker._sweepOwed, true);
    worker._sweepWalls(11, 11, 3, false, false);
    assert.equal(sweeps, 4, 'owed: swept off the schedule');
    assert.equal(newest().header[layout.serialAt], serial + 2);
  } finally {
    delete walls._buildVisibilityPolygonsSwept;
    RigidBody.active = savedActive;
    worker._poses.unbind();
    restore();
    LightingControl.unbind();
  }
});
