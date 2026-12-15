// LW-6 (LIGHTING_WORKER_PLAN.md): VisibleLights (src/render/visibleLights.js), the list of lights in view as code of its
// own, makes the list pre-render's _collectVisibleLights made, element for element, on the same frames. Pre-render no
// longer makes it (Pixi and the lighting worker run the class): its method, copied line for line, is the oracle
// (tests/reference/collectVisibleLightsJs.mjs), run on the real pre-render worker's frame (initialized with LightEmitter
// and FlashComponent, as a scene with lights has them), and the class runs on the same components and camera, once with
// the screen bounds pre-render made for the frame and once making them itself (as Pixi and the lighting worker do).
// Then the margin (Pixi's LIGHT_FOLLOW_MAX_PX), against a reference of the rule written here, and the class's shape
// after its frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { VisibleLights } from '../../src/render/visibleLights.js';
import { Transform } from '../../src/components/transform.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { FlashComponent } from '../../src/components/flashComponent.js';
import { Query } from '../../src/core/query.js';
import { calculateCameraScreenBounds, screenBoundsToWorldBounds } from '../../src/util/utils.js';
import { bindPoseColumns, coreComponentData, initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { mulberry32 } from '../bench/benchMath.js';
import { PreRenderLightList } from '../reference/collectVisibleLightsJs.mjs';

const N = 640; // entities
const CAP = 48; // lighting.maxLights: the list holds [count, 48 ids]
const CANVAS_W = 1280; // initWorker's canvas
const CANVAS_H = 720;
const CULLING_RATIO = 0.1; // preRender.cullingRatio (its default)
const LABEL = '[PRE_RENDER]';

/** Pre-render's list as its method made it (the oracle): made anew at each boot. */
let oracle = new PreRenderLightList(CAP, [LightEmitter]);

/** Pre-render, initialized for a scene with lights and flashes. */
async function bootPreRender() {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  await initWorker(pre, {
    config: {
      worldWidth: 4000,
      worldHeight: 3000,
      lighting: { enabled: true, walls: false, maxLights: CAP, shadows: false },
      preRender: { cullingRatio: CULLING_RATIO },
    },
    globalEntityCount: N,
    buffers: {
      componentData: {
        ...coreComponentData(N),
        LightEmitter: new SharedArrayBuffer(LightEmitter.getBufferSize(N)),
        FlashComponent: new SharedArrayBuffer(FlashComponent.getBufferSize(N)),
      },
    },
  });
  bindPoseColumns(N);
  // A new oracle a boot: a cap warning an earlier test said is said again here.
  oracle = new PreRenderLightList(CAP, [LightEmitter]);
  return pre;
}

/** A VisibleLights bound as pre-render's list was: its cap, its query, its culling ratio. */
function boundLike(pre, cap = CAP) {
  const lights = new VisibleLights();
  lights.bind({ cap, query: oracle._queryLightEmitter, cullingRatio: pre.cullingRatio, warnLabel: LABEL });
  return lights;
}

/** Every light column back to "no light", every entity at the origin, unturned. */
function clearLights() {
  for (const k of ['x', 'y', 'rotS']) Transform[k].fill(0);
  Transform.rotC.fill(1);
  for (const k of ['active', 'radius', 'brightness', 'offsetX', 'offsetY']) LightEmitter[k].fill(0);
  FlashComponent.active.fill(0);
}

/** One light: entity e at (x, y) turned by `angle`, its reach r, its offset, brightness, whether a flash or off. */
function light(e, x, y, r, { ox = 0, oy = 0, angle = 0, brightness = 1, flash = false, on = true } = {}) {
  Transform.x[e] = x;
  Transform.y[e] = y;
  Transform.rotC[e] = Math.cos(angle);
  Transform.rotS[e] = Math.sin(angle);
  LightEmitter.active[e] = on ? 1 : 0;
  LightEmitter.radius[e] = r;
  LightEmitter.brightness[e] = brightness;
  LightEmitter.offsetX[e] = ox;
  LightEmitter.offsetY[e] = oy;
  FlashComponent.active[e] = flash ? 1 : 0;
}

/** Query.queryActiveEntities and queryPublishedFrame answer `state.ids` and `state.published` while fn runs. */
async function withQuery(state, fn) {
  const savedActive = Query.queryActiveEntities;
  const savedFrame = Query.queryPublishedFrame;
  Query.queryActiveEntities = () => state.ids;
  Query.queryPublishedFrame = () => state.published;
  try {
    return await fn();
  } finally {
    Query.queryActiveEntities = savedActive;
    Query.queryPublishedFrame = savedFrame;
  }
}

/**
 * Pre-render's frame camera, as latchCamera and resetFrameCounters leave it: `cam` [zoom, x, y, rot], or no camera
 * (cameraData null: the zoom and place are not read, the rotation is). `boundsValid` false: a frame whose bounds were
 * not made yet (pre-render's method made them, and the oracle does).
 */
function setCamera(pre, cam, hasCamera, boundsValid = true) {
  pre.cameraData = hasCamera ? new Float32Array(8) : null;
  pre._frameCameraZoom = cam[0];
  pre._frameCameraX = cam[1];
  pre._frameCameraY = cam[2];
  pre._frameCameraRot = cam[3];
  pre.resetFrameCounters();
  if (!boundsValid) pre._frameCameraBoundsValid = false;
}

/**
 * Pre-render's list and the class's on the frame set up: the oracle, then `lights` given pre-render's bounds
 * (when it has them for the frame) and `own` making them. Asserts the three alike and returns the entities.
 */
function runBoth(pre, lights, own, label, margin = 0) {
  const camera = Float64Array.of(pre._frameCameraZoom, pre._frameCameraX, pre._frameCameraY, pre._frameCameraRot);
  const hasCamera = pre.cameraData !== null;
  const bounds = pre._frameCameraBoundsValid ? pre._cameraBounds : null;
  oracle.collect(pre);
  const want = Array.from(oracle.visibleLightsData.subarray(0, 1 + oracle.visibleLightsData[0]));
  const out = new Uint32Array(oracle.visibleLightsData.length);
  const n = lights.collect(out, camera, pre.canvasWidth, pre.canvasHeight, hasCamera, bounds, margin);
  assert.equal(n, out[0], `${label}: collect returns the count`);
  assert.deepEqual(Array.from(out.subarray(0, 1 + n)), want, `${label}: given pre-render's bounds`);
  out.fill(0xdead);
  const m = own.collect(out, camera, pre.canvasWidth, pre.canvasHeight, hasCamera, null, margin);
  assert.deepEqual(Array.from(out.subarray(0, 1 + m)), want, `${label}: making its bounds`);
  return want.slice(1);
}

// ---------------------------------------------------------------------------------------------------------------------
// Random frames: lights in and out of view, turned with offsets, flashes, off, dark, of no reach; cameras zoomed, turned,
// absent; lists under the cap and over it.

/** Frame k's lights and camera, from rng. Returns the query's ids, whether it published, and the camera. */
function randomFrame(rng) {
  clearLights();
  const hasCamera = rng() < 0.8;
  const zoom = [0.5, 0.75, 1, 1.6, 2.5][(rng() * 5) | 0];
  const cam = [zoom, (rng() - 0.5) * 2000, (rng() - 0.5) * 1500, rng() < 0.5 ? 0 : (rng() - 0.5) * 2 * Math.PI];
  // Where the frame's lights go: around the view (its world box, unturned), half a view past each side.
  const z = hasCamera ? zoom : 1;
  const left = hasCamera ? cam[1] : 0;
  const top = hasCamera ? cam[2] : 0;
  const w = CANVAS_W / z;
  const h = CANVAS_H / z;
  const count = [0, 5, 30, 90, 250, 600][(rng() * 6) | 0];
  const ids = new Uint32Array(count);
  const pool = Array.from({ length: N }, (_, i) => i);
  for (let i = 0; i < count; i++) {
    const j = i + ((rng() * (N - i)) | 0);
    [pool[i], pool[j]] = [pool[j], pool[i]];
    ids[i] = pool[i];
  }
  for (let i = 0; i < count; i++) {
    const e = ids[i];
    const r = rng();
    const radius = r < 0.04 ? 0 : r < 0.06 ? -5 : r < 0.07 ? NaN : 5 + rng() * 250;
    light(e, left - 0.6 * w + rng() * 2.2 * w, top - 0.6 * h + rng() * 2.2 * h, radius, {
      ox: rng() < 0.4 ? (rng() - 0.5) * 300 : 0,
      oy: rng() < 0.4 ? (rng() - 0.5) * 300 : 0,
      angle: rng() < 0.6 ? rng() * 2 * Math.PI : 0,
      brightness: rng() < 0.05 ? 0 : 0.2 + rng(),
      flash: rng() < 0.25,
      on: rng() > 0.08,
    });
    // Ties: the y of a light before it (the y order's), or its place too (the nearest-first order's), now and then.
    if (i > 0 && rng() < 0.15) Transform.y[e] = Transform.y[ids[(rng() * i) | 0]];
    if (i > 0 && rng() < 0.05) {
      const o = ids[(rng() * i) | 0];
      Transform.x[e] = Transform.x[o];
      Transform.y[e] = Transform.y[o];
      LightEmitter.offsetX[e] = LightEmitter.offsetX[o];
      LightEmitter.offsetY[e] = LightEmitter.offsetY[o];
      Transform.rotC[e] = Transform.rotC[o];
      Transform.rotS[e] = Transform.rotS[o];
    }
    if (rng() < 0.01) Transform.y[e] = NaN;
  }
  return { ids, published: rng() < 0.03 ? -1 : 1, cam, hasCamera, boundsValid: rng() > 0.15 };
}

test('LW-6: VisibleLights makes pre-render\'s list of lights in view, element for element, on 400 random frames', async () => {
  const pre = await bootPreRender();
  const lights = boundLike(pre);
  const own = boundLike(pre);
  // The same lights with room for all: how many were in view (over the cap or not).
  const all = boundLike(pre, N);
  const allOut = new Uint32Array(N + 1);
  const rng = mulberry32(0x1e6);
  const seen = { over: 0, under: 0, turned: 0, noCamera: 0, madeHere: 0, flashes: 0, empty: 0, grown: 0 };
  const warns = [];
  const warn = console.warn;
  const state = { ids: new Uint32Array(0), published: 1 };
  try {
    await withQuery(state, async () => {
      for (let k = 0; k < 400; k++) {
        const f = randomFrame(rng);
        state.ids = f.ids;
        state.published = f.published;
        setCamera(pre, f.cam, f.hasCamera, f.boundsValid);
        const inView = all.collect(allOut, Float64Array.from(f.cam), CANVAS_W, CANVAS_H, f.hasCamera, null, 0);
        console.warn = (m) => warns.push([k, m]);
        const list = runBoth(pre, lights, own, `frame ${k}`);
        console.warn = warn;
        if (inView > CAP) {
          seen.over++;
          assert.equal(list.length, CAP, `frame ${k}: a full list`);
        } else {
          seen.under++;
          assert.deepEqual(list, Array.from(allOut.subarray(1, 1 + inView)), `frame ${k}: every light in view`);
        }
        if (f.hasCamera && f.cam[3] !== 0) seen.turned++;
        if (!f.hasCamera) seen.noCamera++;
        if (f.hasCamera && !f.boundsValid) seen.madeHere++;
        if (list.some((e) => FlashComponent.active[e] === 1)) seen.flashes++;
        if (list.length === 0) seen.empty++;
        if (f.ids.length > CAP) seen.grown++;
      }
    });
  } finally {
    console.warn = warn;
  }
  for (const [what, n] of Object.entries(seen)) assert.ok(n >= 5, `${what}: ${n} frames`);
  assert.ok(lights._persist.length >= 600 && lights._nearDist.length === Transform.x.length, 'the lists grew as pre-render\'s');  // The full list is said once by each: the oracle (pre-render's method), then the two classes, on the first full frame.
  const message = `${LABEL} visible light list full (${CAP}). Increase lighting.maxLights or reduce visible lights.`;
  assert.equal(warns.length, 3, warns.map((w) => w[1]).join('\n'));
  assert.ok(warns.every(([k, m]) => k === warns[0][0] && m === message), JSON.stringify(warns));
});

test('LW-6: VisibleLights culls, cuts and orders as pre-render on hand-made frames', async () => {
  const pre = await bootPreRender();
  const lights = boundLike(pre);
  const own = boundLike(pre);
  const state = { ids: new Uint32Array(0), published: 1 };
  const warn = console.warn;
  console.warn = () => {};
  try {
    await withQuery(state, async () => {
      // No camera: the view is the canvas and its margin, [-128, 1408] x [-72, 792] (a camera's zoom and place unread).
      clearLights();
      light(0, -178, 300, 50); // its reach touches the left edge: kept
      light(1, -178.5, 300, 50); // half a px short of it
      light(2, 600, 300, 80, { brightness: 0 }); // E-531: a dark light takes no slot
      light(3, 600, 300, 0); // no reach
      light(4, 600, 300, 80, { on: false }); // switched off
      light(5, 2000, 100, 50, { ox: 1400, angle: Math.PI }); // its entity off screen, its light (turned back) in view
      light(6, 600, 300, 50, { ox: 1400 }); // its entity in view, its light far off
      light(7, 700, 200, 40, { flash: true }); // a flash
      state.ids = Uint32Array.of(7, 6, 5, 4, 3, 2, 1, 0);
      setCamera(pre, [2, 900, 900, 0], false);
      assert.deepEqual(runBoth(pre, lights, own, 'no camera'), [5, 7, 0]);
      // The same lights through a camera at 900, 900 zoomed in: none in view.
      setCamera(pre, [2, 900, 900, 0], true);
      assert.deepEqual(runBoth(pre, lights, own, 'camera'), []);

      // A turned camera sees the box around its turned canvas: a light at x -170 is in it at 45 degrees, not at 0.
      clearLights();
      light(0, -170, 360, 10);
      light(1, 640, 360, 10);
      state.ids = Uint32Array.of(0, 1);
      setCamera(pre, [1, 0, 0, 0], true);
      assert.deepEqual(runBoth(pre, lights, own, 'camera unturned'), [1]);
      setCamera(pre, [1, 0, 0, Math.PI / 4], true);
      assert.deepEqual(runBoth(pre, lights, own, 'camera turned'), [0, 1]);
      setCamera(pre, [1, 0, 0, Math.PI / 4], true, false);
      assert.deepEqual(runBoth(pre, lights, own, 'camera turned, bounds made in the call'), [0, 1]);

      // Over the cap: the persistent lights first, all 40; then the 8 flashes nearest the view's centre (640, 360)
      // (N-151), whatever their height on the screen; then the y order.
      clearLights();
      const ids = [];
      for (let i = 0; i < 40; i++) {
        light(i, 640 + 15 * i, 100 + ((i * 7) % 40) * 15, 20);
        ids.push(i);
      }
      for (let i = 0; i < 20; i++) {
        const e = 100 + i;
        light(e, 640 - 10 * ((i * 7) % 20), 360, 20, { flash: true }); // distances 0, 70, 140, ... in another order
        ids.push(e);
      }
      state.ids = Uint32Array.from(ids.reverse());
      setCamera(pre, [1, 0, 0, 0], true);
      const full = runBoth(pre, lights, own, 'over the cap');
      const nearFlashes = Array.from({ length: 20 }, (_, i) => 100 + i).filter((e) => (((e - 100) * 7) % 20) < 8);
      const kept = [...Array.from({ length: 40 }, (_, i) => i), ...nearFlashes];
      assert.deepEqual([...full].sort((a, b) => a - b), kept.sort((a, b) => a - b));
      assert.deepEqual(full, [...full].sort((a, b) => Transform.y[a] - Transform.y[b] || full.indexOf(a) - full.indexOf(b)));

      // The query not published yet: no lights.
      state.published = -1;
      assert.deepEqual(runBoth(pre, lights, own, 'not published'), []);
      state.published = 1;
      // No FlashComponent in the scene: every light is persistent.
      const flashActive = FlashComponent.active;
      FlashComponent.active = null;
      try {
        const noFlash = runBoth(pre, lights, own, 'no flashes');
        assert.equal(noFlash.length, CAP);
        assert.ok(noFlash.some((e) => e >= 100), 'the flashes compete as persistent lights');
      } finally {
        FlashComponent.active = flashActive;
      }
      // No LightEmitter in the scene: none.
      const lightActive = LightEmitter.active;
      LightEmitter.active = null;
      try {
        assert.deepEqual(runBoth(pre, lights, own, 'no LightEmitter'), []);
      } finally {
        LightEmitter.active = lightActive;
      }
    });
  } finally {
    console.warn = warn;
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The margin: the rule written out here (cull with the view grown by the margin, persistent before flashes when full,
// nearest the grown view's centre first, then the y order, stable), checked on pre-render's frames at margin 0 first.

function referenceList(ids, cap, cam, hasCamera, margin) {
  const sb = calculateCameraScreenBounds(
    hasCamera ? cam[0] : 1, hasCamera ? cam[1] : 0, hasCamera ? cam[2] : 0, CANVAS_W, CANVAS_H, CULLING_RATIO, {}, cam[3]
  );
  const wb = screenBoundsToWorldBounds(sb, margin, margin, {});
  const persist = [];
  const flash = [];
  const at = (e) => [
    Transform.x[e] + LightEmitter.offsetX[e] * Transform.rotC[e] - LightEmitter.offsetY[e] * Transform.rotS[e],
    Transform.y[e] + LightEmitter.offsetX[e] * Transform.rotS[e] + LightEmitter.offsetY[e] * Transform.rotC[e],
  ];
  for (const e of ids) {
    const r = LightEmitter.radius[e];
    if (!LightEmitter.active[e] || !(r > 0) || LightEmitter.brightness[e] === 0) continue;
    const [x, y] = at(e);
    if (x + r < wb.minX || x - r > wb.maxX || y + r < wb.minY || y - r > wb.maxY) continue;
    (FlashComponent.active[e] === 1 ? flash : persist).push(e);
  }
  let list = [...persist, ...flash];
  if (list.length > cap) {
    const cx = (wb.minX + wb.maxX) * 0.5;
    const cy = (wb.minY + wb.maxY) * 0.5;
    const near = new Map();
    for (const e of list) {
      const [x, y] = at(e);
      near.set(e, Math.fround((x - cx) * (x - cx) + (y - cy) * (y - cy)));
    }
    const byNear = (a, b) => near.get(a) - near.get(b) || a - b;
    persist.sort(byNear);
    flash.sort(byNear);
    list = [...persist.slice(0, cap), ...flash.slice(0, Math.max(0, cap - persist.length))];
  }
  return list.sort((a, b) => Math.sign(Transform.y[a] - Transform.y[b])); // stable: ties keep the order above
}

test('LW-6: a margin takes the lights just outside the view, and keeps the cut and the order', async () => {
  const pre = await bootPreRender();
  const lights = boundLike(pre);
  const own = boundLike(pre);
  const out = new Uint32Array(CAP + 1);
  const state = { ids: new Uint32Array(0), published: 1 };
  const warn = console.warn;
  console.warn = () => {};
  try {
    await withQuery(state, async () => {
      // No camera: [-128, 1408] x [-72, 792]; a margin of 32 px grows it to [-160, 1440] x [-104, 824].
      clearLights();
      light(0, -158, 300, 20); // 10 px short of the view, inside the margin
      light(1, -188, 200, 20); // 40 px short: past the margin too
      light(2, 700, 828, 20); // 16 px below the view, inside the margin
      light(3, 700, 400, 20, { flash: true }); // in view
      // Its entity past the margin, its light (the offset turned a quarter: 50 px left) 10 px inside it.
      light(4, 1500, 100, 20, { oy: 50, angle: Math.PI / 2 });
      state.ids = Uint32Array.of(0, 1, 2, 3, 4);
      const cam = Float64Array.of(1, 0, 0, 0);
      lights.collect(out, cam, CANVAS_W, CANVAS_H, false, null, 0);
      assert.deepEqual(Array.from(out.subarray(1, 1 + out[0])), [3]);
      lights.collect(out, cam, CANVAS_W, CANVAS_H, false, null, 32);
      assert.deepEqual(Array.from(out.subarray(1, 1 + out[0])), [4, 0, 3, 2]);

      // Random frames (no NaN): at margin 0 the reference is pre-render's list; at 32 and 200 px it is the class's.
      const rng = mulberry32(0x6a7);
      let over = 0;
      let wider = 0;
      for (let k = 0; k < 150; k++) {
        const f = randomFrame(rng);
        for (const e of f.ids) if (Number.isNaN(Transform.y[e])) Transform.y[e] = 0;
        state.ids = f.ids;
        state.published = 1;
        setCamera(pre, f.cam, f.hasCamera, f.boundsValid);
        const at0 = runBoth(pre, lights, own, `frame ${k}`);
        assert.deepEqual(at0, referenceList(f.ids, CAP, f.cam, f.hasCamera, 0), `frame ${k}: the reference at margin 0`);
        for (const margin of [32, 200]) {
          const n = own.collect(out, Float64Array.from(f.cam), CANVAS_W, CANVAS_H, f.hasCamera, null, margin);
          const want = referenceList(f.ids, CAP, f.cam, f.hasCamera, margin);
          assert.deepEqual(Array.from(out.subarray(1, 1 + n)), want, `frame ${k}, margin ${margin}`);
          if (n === CAP) over++;
          if (n > at0.length) wider++;
        }
      }
      assert.ok(over >= 20 && wider >= 20, `full lists ${over}, lists the margin made longer ${wider}`);
    });
  } finally {
    console.warn = warn;
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The shape (CLAUDE.md's engine code rules; lightPassShape.test.js holds the light pass's classes to the same): after
// bind and frames that grow its lists and cut a full one, the fields a fresh instance has, in its order, every typed
// array of the class it was born with (none born null: E-71), every field holding a fraction born a double (E-350).
// The lint checks the source too (weed/fields-in-constructor covers the file).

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

/** `used` against `born` (a fresh instance), as lightPassShape.test.js checks. Returns the problems, by field. */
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

test('LW-6: VisibleLights keeps its constructor\'s shape through bind, growth, a full list and a margin', async () => {
  const born = new VisibleLights();
  const pre = await bootPreRender();
  const lights = boundLike(pre);
  const out = new Uint32Array(CAP + 1);
  const rng = mulberry32(0x5ba9e);
  const state = { ids: new Uint32Array(0), published: 1 };
  const warn = console.warn;
  console.warn = () => {};
  let full = 0;
  try {
    await withQuery(state, async () => {
      for (let k = 0; k < 60; k++) {
        const f = randomFrame(rng);
        state.ids = f.ids;
        state.published = f.published;
        const n = lights.collect(out, Float64Array.from(f.cam), CANVAS_W, CANVAS_H, f.hasCamera, null, k % 2 ? 32.5 : 0);
        if (n === CAP) full++;
      }
    });
  } finally {
    console.warn = warn;
  }
  assert.ok(full > 0 && lights._warnedCap, 'a full list was cut');
  assert.ok(lights._persist.length > CAP && lights._nearDist.length === Transform.x.length, 'the lists grew');
  assert.ok(!Number.isInteger(lights._cullingRatio) && !Number.isInteger(lights._worldBounds.minX), 'fractions');
  assert.deepEqual([
    ...shapeProblems('VisibleLights', born, lights),
    ...shapeProblems('VisibleLights._screenBounds', born._screenBounds, lights._screenBounds),
    ...shapeProblems('VisibleLights._worldBounds', born._worldBounds, lights._worldBounds),
  ], []);
});
