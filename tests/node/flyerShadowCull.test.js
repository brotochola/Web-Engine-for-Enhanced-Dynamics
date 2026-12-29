import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { bindCollect, collectMemory, rootComponent, useFrameSizes } from '../bench/preRenderCollectKernel.mjs';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { Layer } from '../../src/core/layer.js';
import { Query } from '../../src/core/query.js';
import { Sun } from '../../src/core/sun.js';
import { LAND } from '../../src/workers/preRenderCollectClient.js';
import { sunMapTerms, towardsSunInFloor } from '../../src/render/sunShadowMap.js';

// The caster rows come from the render queue's rows, and the collect culled a sprite by where it stands and where it is drawn:
// past the view's margin it was left out, and its shadow, which lands as far as it is high times the sun's length (or away from a
// lamp), went out with it in the middle of the view: a flyer's (Transform.z), and a tree's under a low sun. Pre-render's worker
// and its kernel.

const N = 400;
const W = 1280;
const H = 720;

async function scene({ camera = undefined, zoom = 1, rot = 0 } = {}) {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  Sun.initialize(new SharedArrayBuffer(Sun.BYTE_LENGTH));
  Sun.shadowMaxLengthRatio = 2;
  Sun.intensity = 1;
  Sun.shadowAlpha = 0.6;
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const m = collectMemory(pre, N, N);
  const v = m.views;
  v.tActive.fill(1);
  v.rotC.fill(1);
  v.sheet.fill(1);
  v.halfW.fill(24);
  v.halfH.fill(24);
  v.anchorX.fill(0.5);
  v.anchorY.fill(1);
  v.casts.fill(1);
  v.castH.fill(1);
  v.castAnchorX.fill(NaN);
  v.castAnchorY.fill(NaN);
  v.sVisible.fill(1);
  // Off everywhere but where a test puts them.
  v.sActive.fill(0);
  Object.assign(pre, {
    config: { camera },
    cameraData: {},
    _querySpriteRenderer: null,
    _queryLightEmitter: null,
    canvasWidth: W,
    canvasHeight: H,
    cullingRatio: 0.1,
    _skipCullMode: 0,
    skipCull: false,
    _frameCameraZoom: zoom,
    _frameCameraX: 0,
    _frameCameraY: 0,
    _frameCameraRot: rot,
    renderQueueEnabled: true,
    _entitySortY: false,
    _collectEntityGlow: () => {},
    _poseX: null,
    _rbActive: null,
    _collectWasm: await bindCollect(m),
    shadowsEnabled: true,
    gpuQueueCaps: { maxSun: N },
  });
  /** This frame's collected entities, as update() collects them. */
  const collect = () => {
    pre._renderableCount = 0;
    pre._customLayerCollectors = {};
    pre._findShadowReach();
    pre.collectVisibleEntities();
    return Array.from(v.oIndex.subarray(0, pre._renderableCount));
  };
  const put = (i, x, y, z) => {
    v.sActive[i] = 1;
    v.x[i] = x;
    v.y[i] = y;
    v.z[i] = z;
  };
  return { pre, m, v, collect, put };
}

/** The shadows' shift a px of height in world px on the screen, as the sun's map lands them. */
function sunShift(floorScaleY) {
  const towards = new Float32Array(4);
  towardsSunInFloor(Sun.elevation, Sun.shadowDirX, Sun.shadowDirY, floorScaleY, towards);
  const terms = sunMapTerms(towards, new Float32Array(6), Sun.shadowMaxLengthRatio);
  return [-terms[0], -terms[1] * floorScaleY];
}

test('a flyer past the view whose sun shadow lands in it is collected, and one on the floor is culled as before', async () => {
  const { pre, v, collect, put } = await scene();
  Sun.enabled = true;
  Sun.elevation = Math.PI / 4;
  // The sun in the west: shadows to the east, 1 px a px of height.
  Sun.angle = Math.PI;
  put(3, -300, 360, 400);
  put(4, -300, 360, 0);
  put(5, -300, 360, 100);
  assert.deepEqual(collect(), [3], 'z 400: its shadow at x 100; on the floor, or z 100 (x -152 at most): none in the view');
  assert.ok(Math.abs(pre._land[0] - 1) < 1e-5 && Math.abs(pre._land[1]) < 1e-5, `the sun's shift (${pre._land})`);
  v.casts[3] = 0;
  assert.deepEqual(collect(), [], 'a sprite that casts nothing is not kept for its shadow');
  v.casts[3] = 1;
  Sun.angle = 0;
  assert.deepEqual(collect(), [], 'the sun in the east lands it further west');
  Sun.angle = Math.PI;
  Sun.enabled = false;
  assert.deepEqual(collect(), [], 'no sun, no lamp');
  Sun.enabled = true;
  pre.shadowsEnabled = false;
  assert.deepEqual(collect(), [], 'a scene without shadows');
  pre.shadowsEnabled = true;
  // The sun's map draws nothing without the sun's light or its shadows' strength.
  Sun.intensity = 0;
  assert.deepEqual(collect(), [], 'a sun that gives no light');
  Sun.intensity = 1;
  Sun.shadowAlpha = 0;
  assert.deepEqual(collect(), [], 'shadows that take no light');
  Sun.shadowAlpha = 0.6;
  assert.deepEqual(collect(), [3]);
});

// Whatever the sun and the camera: every caster whose shadow's foot falls in the view is collected, found from the sun
// map's own landing (sunMapTerms), not from the numbers the collect uses.
test('every flyer whose sun shadow falls in the view is collected: any sun, a foreshortened floor, a turned camera', async () => {
  const cameras = [{ zoom: 1 }, { zoom: 0.6, camera: { pitch: 0.82 } }, { zoom: 1.4, rot: 0.7, camera: { pitch: Math.PI / 3 } }, { camera: { pitch: Math.PI / 2 }, rot: -2 }];
  let kept = 0;
  let past = 0;
  for (const c of cameras) {
    const s = await scene(c);
    const floorScaleY = c.camera?.pitch ? Math.sin(c.camera.pitch) : 1;
    const zoom = c.zoom ?? 1;
    const rot = c.rot ?? 0;
    const rng = mulberry32(0xf17);
    Sun.enabled = true;
    for (let round = 0; round < 12; round++) {
      Sun.elevation = ((5 + rng() * 80) * Math.PI) / 180;
      Sun.angle = rng() * Math.PI * 2;
      for (let i = 0; i < N; i++) s.put(i, (rng() - 0.5) * 5000, (rng() - 0.5) * 4000, rng() * 1200);
      const got = new Set(s.collect());
      const [kx, ky] = sunShift(floorScaleY);
      for (let i = 0; i < N; i++) {
        // The shadow's foot on the screen, the camera turned about the view's middle.
        const dx = (s.v.x[i] + kx * s.v.z[i]) * zoom - W / 2;
        const dy = (s.v.y[i] + ky * s.v.z[i]) * zoom - H / 2;
        const x = Math.cos(rot) * dx - Math.sin(rot) * dy;
        const y = Math.sin(rot) * dx + Math.cos(rot) * dy;
        if (Math.abs(x) > W / 2 || Math.abs(y) > H / 2) continue;
        assert.ok(got.has(i), `entity ${i} at (${s.v.x[i]}, ${s.v.y[i]}) z ${s.v.z[i]}: its shadow falls in the view`);
        kept++;
        // Its own floor point past the margin and its reach: kept for the shadow alone.
        if (rot === 0 && Math.abs(x - kx * s.v.z[i] * zoom) > W / 2 + 190) past++;
      }
    }
  }
  assert.ok(kept > 500 && past > 50, `${kept} shadows fell in the view, ${past} of flyers out of it`);
});

// The characters of layers (.lpc, Adobe Animate) have a cull of their own, which knew no height at all: one in the
// air went as its floor point left the view, though it is drawn z x heightScaleY higher, and its shadow with it.
test('a character of layers in the air is collected where it is drawn and where its shadow lands', async () => {
  const { pre, m, v, put, collect } = await scene({ camera: { pitch: 0.82 } });
  const C = rootComponent(m);
  C.active.fill(1);
  C.renderVisible.fill(1);
  C.boundsHalfW.fill(30);
  C.boundsHalfH.fill(60);
  C.scaleX.fill(1);
  C.scaleY.fill(1);
  const ids = Uint16Array.of(0, 1, 2, 3, 4);
  Sun.enabled = true;
  Sun.elevation = Math.PI / 4;
  Sun.angle = Math.PI;
  put(0, 640, 360, 0);
  put(1, 640, H + 250, 0); // its feet past the bottom edge, on the floor
  put(2, 640, H + 250, 400); // and up: drawn 273 px higher, in the view
  put(3, -850, 360, 900); // past the left edge, its shadow at x 50
  put(4, -850, 360, 900); // the same, casting nothing
  v.casts[4] = 0;
  v.sActive.fill(0);
  assert.deepEqual(collect(), []);
  pre._collectPieceRoots(C, ids);
  assert.deepEqual(Array.from(v.oIndex.subarray(0, pre._renderableCount)), [0, 2, 3]);
});

test('every flyer whose lamp shadow falls in the view, within the lamp\'s reach, is collected', async () => {
  const LIGHTS = 3;
  const columns = {};
  for (const name of ['active', 'castShadows']) columns[name] = new Uint8Array(N);
  for (const name of ['radius', 'shadowRange', 'elevation', 'brightness', 'offsetX', 'offsetY']) columns[name] = new Float32Array(N);
  columns.brightness.fill(1);
  const before = Object.fromEntries(Object.keys(columns).map((name) => [name, LightEmitter[name]]));
  const realQuery = Query.queryActiveEntities;
  const ids = Uint16Array.from({ length: LIGHTS }, (_, i) => i);
  try {
    const s = await scene();
    Object.assign(LightEmitter, columns);
    s.pre._queryLightEmitter = [LightEmitter];
    Query.queryActiveEntities = (q) => (q === s.pre._queryLightEmitter ? ids : []);
    for (let l = 0; l < LIGHTS; l++) { columns.active[l] = 1; columns.castShadows[l] = 1; }
    Sun.enabled = false;
    const rng = mulberry32(0x1a3b);
    let kept = 0;
    let past = 0;
    for (let round = 0; round < 60; round++) {
      for (let l = 0; l < LIGHTS; l++) {
        // Beyond the view's left or right edge, so the shadows they throw into it start out of it.
        s.v.x[l] = l % 2 ? -900 + rng() * 600 : W + 300 + rng() * 600;
        s.v.y[l] = rng() * H;
        columns.radius[l] = 500 + rng() * 900;
        columns.shadowRange[l] = rng() < 0.5 ? 0 : 400 + rng() * 900;
        columns.elevation[l] = 40 + rng() * 400;
      }
      for (let i = LIGHTS; i < N; i++) s.put(i, -1200 + rng() * 3700, -1000 + rng() * 2700, rng() * 350);
      const got = new Set(s.collect());
      for (let l = 0; l < LIGHTS; l++) {
        const lx = s.v.x[l];
        const ly = s.v.y[l];
        const reach = Math.min(columns.radius[l], columns.shadowRange[l] || Infinity);
        for (let i = LIGHTS; i < N; i++) {
          const up = columns.elevation[l] / (columns.elevation[l] - s.v.z[i]);
          if (!(up > 0)) continue; // above the lamp: no shadow
          const x = lx + (s.v.x[i] - lx) * up;
          const y = ly + (s.v.y[i] - ly) * up;
          if (x < 0 || x > W || y < 0 || y > H || (x - lx) ** 2 + (y - ly) ** 2 > reach * reach) continue;
          assert.ok(got.has(i), `entity ${i} at (${s.v.x[i]}, ${s.v.y[i]}) z ${s.v.z[i]}: lamp ${l} lands it at (${x}, ${y})`);
          kept++;
          // Past the margin and the sprite's own reach, whatever its lift.
          if (s.v.x[i] < -190 || s.v.x[i] > W + 190) past++;
        }
      }
    }
    assert.ok(kept > 300 && past > 20, `${kept} lamp shadows in the view, ${past} from casters past its margin`);
  } finally {
    Object.assign(LightEmitter, before);
    Query.queryActiveEntities = realQuery;
  }
});

test('only a lamp past the view whose light meets it, of an entity the drawn frame has (N-701), makes the collect keep more', async () => {
  const columns = {};
  for (const name of ['active', 'castShadows']) columns[name] = new Uint8Array(N);
  for (const name of ['radius', 'shadowRange', 'elevation', 'brightness', 'offsetX', 'offsetY']) columns[name] = new Float32Array(N);
  columns.brightness.fill(1);
  const before = Object.fromEntries(Object.keys(columns).map((name) => [name, LightEmitter[name]]));
  const realQuery = Query.queryActiveEntities;
  try {
    const s = await scene();
    Object.assign(LightEmitter, columns);
    s.pre._queryLightEmitter = [LightEmitter];
    Query.queryActiveEntities = (q) => (q === s.pre._queryLightEmitter ? Uint16Array.of(0) : []);
    Sun.enabled = false;
    columns.active[0] = 1;
    columns.castShadows[0] = 1;
    columns.radius[0] = 800;
    columns.elevation[0] = 100;
    s.v.x[0] = -332; // 300 px past the view and what the camera may move
    s.v.y[0] = 360;
    const reach = () => {
      s.pre._findShadowReach();
      return [s.pre._shadowsLand, s.pre._land[LAND.LAMP_K], s.pre._land[LAND.LAMP_REACH]];
    };
    assert.deepEqual(reach(), [true, 8, 300], 'in the drawn frame: it throws a shadow as far into the view as it is past it');
    s.v.tActive[0] = 0; // the held frame's copy: the lamp's entity not in it
    assert.deepEqual(reach(), [false, 0, 0], 'not in the drawn frame: nothing');
    s.v.tActive[0] = 1;
    // A lamp in the view throws what is past it farther out, and one whose light does not meet the view throws nothing in it.
    for (const [what, x] of [['in the view', 40], ['at its edge', -32], ['its light short of it', -840]]) {
      s.v.x[0] = x;
      assert.deepEqual(reach(), [false, 0, 0], what);
    }
    s.v.x[0] = -332;
    columns.brightness[0] = 0;
    assert.deepEqual(reach(), [false, 0, 0], 'a lamp that gives no light');
  } finally {
    Object.assign(LightEmitter, before);
    Query.queryActiveEntities = realQuery;
  }
});

/** Where a caster's point `up` px high over the floor point (x, y) lands by the sun, in canvas px from the view's middle. */
function landed(c, x, y, up) {
  const floorScaleY = c.camera?.pitch ? Math.sin(c.camera.pitch) : 1;
  const [kx, ky] = sunShift(floorScaleY);
  const zoom = c.zoom ?? 1;
  const dx = (x + kx * up) * zoom - W / 2;
  const dy = (y + ky * up) * zoom - H / 2;
  const rot = c.rot ?? 0;
  return [Math.cos(rot) * dx - Math.sin(rot) * dy, Math.sin(rot) * dx + Math.cos(rot) * dy];
}

// The owner's case (Red Harvest's video, 2026-12-29): a tree whose sprite is its trunk and whose shadow is its crown's, under a
// sunset: the sprite left the view's margin with the shadow still a third of the way in, and came back with all of it at once.
test('a caster on the floor is collected while its shadow, from its foot to its top, falls in the view: any sun, any camera', async () => {
  const cameras = [{ zoom: 1 }, { zoom: 0.6, camera: { pitch: 0.82 } }, { zoom: 1.4, rot: 0.7, camera: { pitch: Math.PI / 3 } }, { camera: { pitch: Math.PI / 2 }, rot: -2 }];
  let past = 0;
  let kept = 0;
  let queued = 0;
  for (const c of cameras) {
    const s = await scene(c);
    const { v } = s;
    useFrameSizes(s.pre, s.m);
    v.frameW.fill(120);
    v.frameH.fill(260);
    v.scaleX.fill(1);
    v.scaleY.fill(1);
    const heightScaleY = c.camera?.pitch ? Math.cos(c.camera.pitch) : 0;
    const pxTall = heightScaleY > 1e-6 ? 1 / heightScaleY : 1;
    const rng = mulberry32(0x7ee);
    Sun.enabled = true;
    for (let round = 0; round < 12; round++) {
      Sun.elevation = ((5 + rng() * 60) * Math.PI) / 180;
      Sun.angle = rng() * Math.PI * 2;
      for (let i = 0; i < N; i++) {
        s.put(i, (rng() - 0.5) * 5000, (rng() - 0.5) * 4000, 0);
        // One in two casts a frame taller than its sprite (48 px): 260 px at half its size, or at its own.
        v.castFrame[i] = i % 2 ? 1 + (i % 64) : 0;
        v.castScaleY[i] = i % 4 === 1 ? 0.5 : 0;
      }
      const got = new Set(s.collect());
      queued += got.size;
      for (let i = 0; i < N; i++) {
        const tall = (i % 2 ? (i % 4 === 1 ? 130 : 260) : 48) * pxTall;
        // Some point of the line its foot and its top cast is on the screen.
        let seen = false;
        for (let k = 0; k <= 16 && !seen; k++) {
          const [x, y] = landed(c, v.x[i], v.y[i], (tall * k) / 16);
          seen = Math.abs(x) <= W / 2 && Math.abs(y) <= H / 2;
        }
        if (!seen) continue;
        assert.ok(got.has(i), `entity ${i} at (${v.x[i]}, ${v.y[i]}): its shadow falls in the view`);
        kept++;
        const [x, y] = landed(c, v.x[i], v.y[i], 0);
        const zoom = c.zoom ?? 1;
        const margin = 0.1 * Math.min(zoom, 1);
        if (Math.abs(x) > W * (0.5 + margin) + 54 * zoom || Math.abs(y) > H * (0.5 + margin) + 54 * zoom) past++;
      }
    }
  }
  assert.ok(kept > 500 && past > 30, `${kept} shadows fell in the view, ${past} of casters the cull leaves out`);
  assert.ok(queued < kept * 2.2, `few more than those: ${queued} collected`);
});

test('a caster that comes into the view is collected before its shadow does, and what casts none, or a shorter one, is not kept', async () => {
  const s = await scene({ camera: { pitch: Math.PI / 4 } });
  const { v, collect, put } = s;
  Sun.enabled = true;
  Sun.elevation = Math.PI / 6;
  Sun.angle = Math.PI; // to the east, 1.73 px a px of height
  v.halfH.fill(100); // 200 px drawn, 283 px high: its shadow 490 px long
  const inView = (x) => {
    put(7, x, 360, 0);
    return collect().includes(7);
  };
  assert.equal(inView(-480), true, 'the tip of its shadow at x 10');
  assert.equal(inView(-900), false, 'at x -410');
  v.castH[7] = 0.25;
  assert.equal(inView(-480), false, 'a quarter as high');
  v.castH[7] = 0;
  assert.equal(inView(-480), false, 'no height, no shadow');
  v.castH[7] = 1;
  v.casts[7] = 0;
  assert.equal(inView(-480), false, 'it casts nothing');
  v.casts[7] = 1;
  Sun.elevation = Math.PI / 2;
  assert.equal(inView(-480), false, 'the sun overhead');
});

test('a character of layers on the floor is collected while its shadow falls in the view', async () => {
  const { pre, m, v, put, collect } = await scene({ camera: { pitch: Math.PI / 4 } });
  const C = rootComponent(m);
  C.active.fill(1);
  C.renderVisible.fill(1);
  C.boundsHalfW.fill(30);
  C.boundsHalfH.fill(100);
  C.scaleX.fill(1);
  C.scaleY.fill(1);
  Sun.enabled = true;
  Sun.elevation = Math.PI / 6;
  Sun.angle = Math.PI;
  put(0, -230, 360, 0); // 141 px high, its shadow 245 px long: its tip at x 15
  put(1, -480, 360, 0); // at x -235
  put(2, -230, 360, 0);
  v.casts[2] = 0;
  v.sActive.fill(0);
  assert.deepEqual(collect(), []);
  pre.cullingRatio = 0;
  pre._findShadowReach();
  pre._collectPieceRoots(C, Uint16Array.of(0, 1, 2));
  assert.deepEqual(Array.from(v.oIndex.subarray(0, pre._renderableCount)), [0]);
});
