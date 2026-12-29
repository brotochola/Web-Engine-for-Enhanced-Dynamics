import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { bindCollect, castShadows, collectMemory, fillCasters, useFrameSizes } from '../bench/preRenderCollectKernel.mjs';
import { collectVisibleEntitiesJs } from '../reference/preRenderCollectJs.mjs';
import { Query } from '../../src/core/query.js';
import { Layer } from '../../src/core/layer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import {
  bindStaticSceneryGen,
  bindStaticTypes,
  staticBlocks,
  staticSceneryBytes,
  staticSceneryChangedAt,
  staticSceneryGen,
} from '../../src/core/staticScenery.js';
import { StaticSceneryGrid } from '../../src/render/staticSceneryGrid.js';
import { spriteCullReach } from '../../src/util/spriteCullReach.js';

// E-127. Static scenery culled through pre-render's grid (staticSceneryGrid.js) must leave the collectors exactly as
// the linear cull leaves them: the same sprites, in the same order, with the same rows, through the JS collect and
// the kernel, at every zoom and rotation. The grid only chooses which static entities the collect tests.

const N = 3000;
// Two moving types and two static ones; the ranges do not start or end on a 32-entity word.
const CLASSES = [
  { entityType: 0, startIndex: 0, endIndex: 1200, isStatic: false },
  { entityType: 1, startIndex: 1200, endIndex: 2000, isStatic: true },
  { entityType: 2, startIndex: 2000, endIndex: 2013, isStatic: false },
  { entityType: 3, startIndex: 2013, endIndex: 3000, isStatic: true },
];
const WORLD = { worldWidth: 4000, worldHeight: 2600 };

function fill(m, seed) {
  const rng = mulberry32(seed);
  const v = m.views;
  for (let i = 0; i < N; i++) {
    v.tActive[i] = rng() < 0.92 ? 1 : 0;
    // Some outside the world on every side: the grid keeps them in its edge cells.
    v.x[i] = (rng() - 0.15) * WORLD.worldWidth * 1.3;
    v.y[i] = (rng() - 0.15) * WORLD.worldHeight * 1.3;
    v.rotC[i] = Math.cos(rng() * 6.3);
    v.rotS[i] = Math.sin(rng() * 6.3);
    v.sActive[i] = rng() < 0.95 ? 1 : 0;
    v.sVisible[i] = rng() < 0.95 ? 1 : 0;
    // A few large ones, a few with no bounds (their visual range is the extent), most small.
    const big = rng() < 0.02;
    v.halfW[i] = rng() < 0.05 ? 0 : big ? 300 + rng() * 300 : rng() * 40;
    v.halfH[i] = rng() < 0.05 ? 0 : big ? 200 : rng() * 40;
    v.sheet[i] = rng() < 0.03 ? 0 : 1 + ((rng() * 3) | 0);
    if (v.visualRange) v.visualRange[i] = rng() < 0.5 ? 0 : rng() * 150;
    // N-140: the grid widens by the largest reach from an anchor.
    const anchor = [[0.5, 0.5], [0.5, 1], [0, 1], [1, 0], [0.45, 0.95]][(rng() * 5) | 0];
    v.anchorX[i] = anchor[0];
    v.anchorY[i] = anchor[1];
    v.scaleX[i] = 1;
    v.scaleY[i] = 1;
    if (v.mask) v.mask[i] = 0;
    v.rb[i] = 0;
  }
  // The collect's memory has no entity types; the counter's per-entity check reads them.
  Transform.entityType = new Uint8Array(N);
  for (const c of CLASSES) for (let i = c.startIndex; i < c.endIndex; i++) Transform.entityType[i] = c.entityType;
}

function camera(pre, { x, y, zoom, rot }) {
  pre.cameraData = {};
  pre._querySpriteRenderer = null;
  pre.canvasWidth = 1280;
  pre.canvasHeight = 720;
  pre.cullingRatio = 0.05;
  pre._skipCullMode = 0;
  pre.skipCull = false;
  pre._frameCameraZoom = zoom;
  pre._frameCameraX = x;
  pre._frameCameraY = y;
  pre._frameCameraRot = rot;
  pre.renderQueueEnabled = true;
  pre._entitySortY = false;
  pre._collectEntityGlow = () => {};
  pre._poseX = null;
  pre._rbActive = null;
  pre.config = { ...WORLD };
}

function reset(pre, m) {
  m.views.oY.fill(0);
  m.views.oType.fill(0);
  m.views.oIndex.fill(0);
  for (const a of [m.views.oX, m.views.oPy, m.views.oRc, m.views.oRs]) a.fill(0);
  pre._renderableCount = 0;
  pre.visibleEntitiesCount = 0;
  pre._renderQueueOverflowWarned = false;
  pre._customLayerCollectors = {};
}

function snapshot(pre, m) {
  const n = pre._renderableCount;
  const bits = (a) => Array.from(new Uint32Array(a.buffer, a.byteOffset, n));
  const v = m.views;
  return {
    n,
    visible: pre.visibleEntitiesCount,
    index: Array.from(v.oIndex.subarray(0, n)),
    y: bits(v.oY), x: bits(v.oX), py: bits(v.oPy), rc: bits(v.oRc), rs: bits(v.oRs),
  };
}

const CAMERAS = [
  { name: 'the middle, zoom 1', x: 1800, y: 1200, zoom: 1, rot: 0 },
  { name: 'zoomed out', x: 2000, y: 1300, zoom: 0.3, rot: 0 },
  { name: 'zoomed in', x: 700, y: 400, zoom: 2.5, rot: 0 },
  { name: 'turned', x: 1500, y: 900, zoom: 0.8, rot: 0.6 },
  { name: 'turned the other way, zoomed out', x: 2600, y: 1700, zoom: 0.45, rot: 2.2 },
  { name: 'past the world\'s corner', x: -900, y: -700, zoom: 1, rot: 0 },
  { name: 'far from everything', x: 90000, y: 90000, zoom: 1, rot: 0 },
];

function publishedList(v) {
  // The published sprite query: every active entity, ascending.
  const ids = [];
  for (let i = 0; i < N; i++) if (v.tActive[i]) ids.push(i);
  return Uint16Array.from(ids);
}

test('static scenery through the grid leaves the collectors as the linear cull does', async () => {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const realQuery = Query.queryActiveEntities;
  const warn = console.warn;
  console.warn = () => {};
  const genSab = new SharedArrayBuffer(staticSceneryBytes(CLASSES, N));
  try {
    const m = collectMemory(pre, N, N);
    fill(m, 2026);
    fillCasters(m, mulberry32(0xca57));
    m.views.frameW.fill(90);
    m.views.frameH.fill(160);
    useFrameSizes(pre, m);
    pre._staticGrid.bindFrameSizes(pre.frameWidth, pre.frameHeight);
    const ids = publishedList(m.views);
    Query.queryActiveEntities = () => ids;
    const kernel = await bindCollect(m);
    // The shipped collect on the kernel, or the JS one it replaced.
    const collect = (wasm) => {
      if (!wasm) return collectVisibleEntitiesJs(pre);
      pre._collectWasm = kernel;
      pre.collectVisibleEntities();
      pre._collectWasm = null;
    };
    bindStaticSceneryGen(genSab);
    bindStaticTypes(CLASSES);
    pre._staticBlocks = staticBlocks();
    Atomics.add(new Int32Array(genSab), 0, 1);

    // The length of the walk the grid gave the collect, -1 when the collect walked the published list.
    let walked = -1;
    const run = (cam, grid, wasm) => {
      camera(pre, cam);
      pre._staticGrid.bindTypes(grid ? CLASSES : [], N);
      const walk = pre._staticGrid.walk;
      walked = -1;
      pre._staticGrid.walk = function spy(...a) {
        walked = walk.apply(this, a);
        return walked;
      };
      reset(pre, m);
      collect(wasm);
      return snapshot(pre, m);
    };

    let shown = 0;
    // How many each kind of camera keeps for their shadows alone.
    const cast = { air: 0, floor: 0 };
    // The cells reach as far as the static scenery's shadows land: in the air (kites tied to a place, say), and standing.
    const casting = (kind, land) => CAMERAS.map((c) => ({ ...c, name: `${c.name}, shadows from the ${kind}`, kind, land }));
    for (const cam of [...CAMERAS, ...casting('air', [1.5, -0.6, 0.4, 900]), ...casting('floor', [-2, 1.1, 0, 0, 1.3, 20, 12]), ...casting('floor', [0, 0, 3, 700, 1, 20, 12])]) {
      for (let i = 0; i < N; i++) m.views.z[i] = cam.kind !== 'air' ? 0 : i % 9 === 0 ? 100 + (i % 5) * 150 : i % 31 === 0 ? -80 : 0;
      castShadows(pre, cam.land);
      for (const wasm of [false, true]) {
        const linear = run(cam, false, wasm);
        if (cam.land) {
          castShadows(pre);
          cast[cam.kind] += linear.n - run(cam, false, wasm).n;
          castShadows(pre, cam.land);
          run(cam, false, wasm);
        }
        assert.equal(walked, -1, 'no static type: the published list');
        const grid = run(cam, true, wasm);
        assert.ok(walked >= 0, `${cam.name}: the collect walked the grid's list`);
        // The view box is widened by the largest static half extent (600 here), so the share it keeps is larger
        // than the view's; still some static entities are left out wherever the view is.
        if (cam.zoom >= 1 && !cam.land) assert.ok(walked < ids.length, `${cam.name}: static entities left out (${walked} of ${ids.length})`);
        assert.deepEqual(grid, linear, `${cam.name} (${wasm ? 'kernel' : 'JS'})`);
        shown += linear.n;
      }
    }
    assert.ok(shown > 500, `the cameras show sprites (${shown})`);
    assert.ok(cast.air > 50 && cast.floor > 50, `some were kept for their shadow alone (${JSON.stringify(cast)})`);
    m.views.z.fill(0);
    castShadows(pre);

    // A static entity moved through the setters' counter is binned again where it went.
    const s = 1500;
    m.views.tActive[s] = 1;
    m.views.sActive[s] = 1;
    m.views.sVisible[s] = 1;
    m.views.sheet[s] = 1;
    m.views.halfW[s] = 10;
    m.views.halfH[s] = 10;
    const cam = CAMERAS[0];
    m.views.x[s] = 90000;
    m.views.y[s] = 90000;
    staticSceneryChangedAt(s);
    run(cam, true, false);
    m.views.x[s] = cam.x;
    m.views.y[s] = cam.y;
    staticSceneryChangedAt(s);
    const ids2 = publishedList(m.views);
    Query.queryActiveEntities = () => ids2;
    for (const wasm of [false, true]) {
      const linear = run(cam, false, wasm);
      // bindTypes forgets the cells: bin them, then move the entity and bump, as the setter would.
      pre._staticGrid.bindTypes(CLASSES, N);
      camera(pre, cam);
      m.views.x[s] = 90000;
      staticSceneryChangedAt(s);
      reset(pre, m);
      collect(false);
      m.views.x[s] = cam.x;
      staticSceneryChangedAt(s);
      reset(pre, m);
      collect(wasm);
      const moved = snapshot(pre, m);
      assert.ok(linear.index.includes(s), 'the moved entity is in view');
      assert.deepEqual(moved, linear, `a moved static entity (${wasm ? 'kernel' : 'JS'})`);
    }
  } finally {
    Query.queryActiveEntities = realQuery;
    console.warn = warn;
    bindStaticSceneryGen(null);
    bindStaticTypes(null);
    Layer.reset();
  }
});

// E-721. The grid brought up to date from the blocks that were marked holds what a grid made from every entity holds.
function gridWorld(count, classes, seed) {
  const rng = mulberry32(seed);
  const names = ['x', 'y', 'z', 'active', 'entityType'];
  const sprite = ['boundsHalfW', 'boundsHalfH', 'anchorX', 'anchorY', 'scaleX', 'scaleY'];
  const caster = ['heightMultiplier', 'textureScaleX', 'textureScaleY', 'textureAnchorX', 'textureAnchorY'];
  const saved = [names.map((k) => Transform[k]), sprite.map((k) => SpriteRenderer[k])];
  const savedCaster = { ...ShadowCaster };
  for (const k of ['x', 'y', 'z']) Transform[k] = new Float32Array(count);
  Transform.active = new Uint8Array(count);
  Transform.entityType = new Uint8Array(count);
  for (const c of classes) Transform.entityType.fill(c.entityType, c.startIndex, c.endIndex);
  for (const k of sprite) SpriteRenderer[k] = new Float32Array(count).fill(0.5);
  for (const k of caster) ShadowCaster[k] = new Float32Array(count).fill(1);
  ShadowCaster.active = new Uint8Array(count);
  ShadowCaster.textureId = new Uint32Array(count);
  bindStaticSceneryGen(new SharedArrayBuffer(staticSceneryBytes(classes, count)));
  bindStaticTypes(classes);
  const grid = new StaticSceneryGrid();
  grid.bindTypes(classes, count);
  const FRAME_W = Uint16Array.of(40, 300);
  const FRAME_H = Uint16Array.of(500, 70);
  grid.bindFrameSizes(FRAME_W, FRAME_H);
  const looked = { blocks: 0, builds: 0 };
  const { _moveBlock: move, _build: build } = grid;
  grid._moveBlock = function spy(b) {
    looked.blocks++;
    move.call(this, b);
  };
  grid._build = function spy(w, h) {
    looked.builds++;
    build.call(this, w, h);
  };
  const heightScaleY = 0.5;
  const update = () => {
    looked.blocks = 0;
    looked.builds = 0;
    grid.update(staticSceneryGen(), staticBlocks(), WORLD.worldWidth, WORLD.worldHeight, heightScaleY);
  };
  const place = (i, x = (rng() - 0.1) * WORLD.worldWidth * 1.2, y = (rng() - 0.1) * WORLD.worldHeight * 1.2) => {
    Transform.x[i] = x;
    Transform.y[i] = y;
    Transform.active[i] = 1;
    staticSceneryChangedAt(i);
  };
  const statics = [];
  for (const c of classes) if (c.isStatic) for (let i = c.startIndex; i < c.endIndex; i++) statics.push(i);
  const at = (v, max) => Math.min(max - 1, Math.max(0, Math.floor(v * grid.invCell)));
  /** The grid against every static entity, one by one. */
  const check = (what) => {
    const { x, y, z, active } = Transform;
    const live = statics.filter((i) => active[i] !== 0);
    assert.equal(grid.binned, live.length, `${what}: binned`);
    const reach = (i) => spriteCullReach(SpriteRenderer.boundsHalfW[i], SpriteRenderer.boundsHalfH[i], SpriteRenderer.anchorX[i],
      SpriteRenderer.anchorY[i], 0) + Math.abs(z[i]) * heightScaleY;
    assert.equal(grid.maxHalf, live.reduce((m, i) => Math.max(m, reach(i)), 0), `${what}: the largest half extent`);
    // The casters: their tops, 1 / heightScaleY px of height a px drawn, how deep they stand, and how far their pictures reach.
    const casters = live.filter((i) => ShadowCaster.active[i] !== 0);
    const own = (i) => ShadowCaster.textureId[i] - 1;
    const tall = (i) => Math.max(2 * SpriteRenderer.boundsHalfH[i], own(i) < 0 ? 0 : FRAME_H[own(i)]) / heightScaleY;
    // Its own frame stands on its anchor (1, 1): its diagonal.
    const span = (i) => Math.max(reach(i) - Math.abs(z[i]) * heightScaleY, own(i) < 0 ? 0 : spriteCullReach(FRAME_W[own(i)] / 2, FRAME_H[own(i)] / 2, 1, 1, 0));
    const most = (of) => casters.reduce((m, i) => Math.max(m, of(i)), 0);
    assert.equal(grid.maxTop, most((i) => z[i] + tall(i)), `${what}: the highest top`);
    assert.equal(grid.maxDeep, most((i) => -z[i]), `${what}: the deepest`);
    assert.ok(Math.abs(grid.maxCast - most(span)) < 1e-3, `${what}: the farthest reach (${grid.maxCast}, ${most(span)})`);
    const moving = [];
    for (let i = 0; i < count; i++) if (active[i] !== 0 && !statics.includes(i)) moving.push(i);
    const published = Uint16Array.from([...moving, ...live].sort((a, b) => a - b));
    for (let k = 0; k < 4; k++) {
      const x0 = k === 0 ? -1e6 : (rng() - 0.2) * WORLD.worldWidth * 1.4;
      const y0 = k === 0 ? -1e6 : (rng() - 0.2) * WORLD.worldHeight * 1.4;
      const x1 = k === 0 ? 1e6 : x0 + rng() * 900;
      const y1 = k === 0 ? 1e6 : y0 + rng() * 900;
      const inBox = (i) => {
        const c = at(x[i], grid.cols);
        const r = at(y[i], grid.rows);
        return c >= at(x0, grid.cols) && c <= at(x1, grid.cols) && r >= at(y0, grid.rows) && r <= at(y1, grid.rows);
      };
      const want = [...moving, ...live.filter(inBox)].sort((a, b) => a - b);
      const n = grid.walk(published, published.length, x0, y0, x1, y1);
      assert.deepEqual([...grid.list.subarray(0, n)], want, `${what}: box ${k}`);
    }
  };
  const end = () => {
    names.forEach((k, j) => { Transform[k] = saved[0][j]; });
    sprite.forEach((k, j) => { SpriteRenderer[k] = saved[1][j]; });
    Object.assign(ShadowCaster, savedCaster);
    bindStaticSceneryGen(null);
    bindStaticTypes(null);
  };
  return { rng, grid, looked, update, place, check, statics, end };
}

test('the grid looks again only at the blocks that were marked, and holds what every static entity says', () => {
  for (const seed of [1, 2, 3]) {
    const w = gridWorld(1100, [
      { entityType: 0, startIndex: 0, endIndex: 90, isStatic: false },
      { entityType: 1, startIndex: 90, endIndex: 600, isStatic: true },
      { entityType: 2, startIndex: 600, endIndex: 613, isStatic: false },
      { entityType: 3, startIndex: 613, endIndex: 1100, isStatic: true },
    ], seed);
    const { rng, grid, looked, update, place, check, statics } = w;
    const pick = () => statics[(rng() * statics.length) | 0];
    const die = (i) => {
      Transform.active[i] = 0;
      staticSceneryChangedAt(i);
    };
    try {
      for (let i = 0; i < 1100; i++) if (rng() < 0.7) place(i);
      update();
      assert.equal(looked.builds, 1, 'the first time, all of them');
      check('built');
      update();
      assert.deepEqual(looked, { blocks: 0, builds: 0 }, 'nothing marked, nothing looked at');
      const one = pick();
      place(one);
      update();
      assert.deepEqual(looked, { blocks: 1, builds: 0 }, 'one spawned: its block');
      update();
      assert.deepEqual(looked, { blocks: 0, builds: 0 }, 'once');
      check('one');
      let linked = 0;
      for (let step = 0; step < 120; step++) {
        for (let k = (rng() * 12) | 0; k >= 0; k--) {
          const i = pick();
          const what = rng();
          if (what < 0.35) place(i);
          else if (what < 0.65) die(i);
          // Many in one place: a cell past its slots, its list, and back.
          else if (what < 0.8) place(i, 1000 + rng() * 40, 1000 + rng() * 40);
          else if (what < 0.9) {
            SpriteRenderer.boundsHalfW[i] = rng() * (rng() < 0.1 ? 700 : 60);
            staticSceneryChangedAt(i);
          } else if (what < 0.95) {
            Transform.z[i] = (rng() - 0.3) * 300;
            staticSceneryChangedAt(i);
          } else {
            ShadowCaster.active[i] = rng() < 0.7 ? 1 : 0;
            ShadowCaster.textureId[i] = (rng() * 3) | 0;
            staticSceneryChangedAt(i);
          }
        }
        update();
        assert.equal(looked.builds, 0);
        linked = Math.max(linked, grid.linked);
        check(`seed ${seed}, step ${step}`);
      }
      assert.ok(linked > 20, `some went on the cells' lists (${linked})`);
      statics.forEach(die);
      update();
      check('all dead');
      assert.equal(grid.linked, 0);
      statics.forEach((i) => place(i));
      update();
      check('all born again');
    } finally {
      w.end();
    }
  }
});

test('the cells are built again once the static entities are many more, many fewer or mostly on lists', () => {
  const w = gridWorld(6000, [{ entityType: 0, startIndex: 0, endIndex: 6000, isStatic: true }], 9);
  const { grid, looked, update, place, check } = w;
  try {
    update();
    assert.equal(grid.cols * grid.rows, 1, 'an empty world: one cell');
    for (let i = 0; i < 200; i++) place(i);
    update();
    assert.equal(looked.builds, 0, 'a few: on its list');
    for (let i = 200; i < 3000; i++) place(i);
    update();
    assert.equal(looked.builds, 1);
    assert.ok(grid.cols * grid.rows > 200, 'cells for as many as there are');
    check('many more');
    // All of them to one corner: the counts are the same, the lists are long.
    for (let i = 0; i < 3000; i++) place(i, i % 50, i % 60);
    update();
    assert.equal(looked.builds, 1);
    assert.equal(grid.linked, 0);
    check('in a corner');
    for (let i = 300; i < 3000; i++) {
      Transform.active[i] = 0;
      staticSceneryChangedAt(i);
    }
    update();
    assert.equal(looked.builds, 1);
    check('many fewer');
    // Another tilt of the camera: every half extent has its height in it.
    grid.update(staticSceneryGen(), staticBlocks(), WORLD.worldWidth, WORLD.worldHeight, 0.8);
    assert.equal(looked.builds, 2);
  } finally {
    w.end();
  }
});

test('the static counter moves for static entities only', () => {
  const sab = new SharedArrayBuffer(4);
  bindStaticSceneryGen(sab);
  bindStaticTypes([{ entityType: 0, isStatic: false }, { entityType: 1, class: { isStatic: true } }]);
  Transform.entityType = new Uint8Array([0, 1, 1, 0]);
  try {
    const g0 = staticSceneryGen();
    staticSceneryChangedAt(0);
    staticSceneryChangedAt(3);
    assert.equal(staticSceneryGen(), g0, 'moving types do not move it');
    staticSceneryChangedAt(1);
    staticSceneryChangedAt(2);
    assert.equal(staticSceneryGen(), g0 + 2, 'static ones do');
    bindStaticTypes([{ entityType: 0 }, { entityType: 1 }]);
    staticSceneryChangedAt(1);
    assert.equal(staticSceneryGen(), g0 + 2, 'a scene with no static type never moves it');
  } finally {
    bindStaticSceneryGen(null);
    bindStaticTypes(null);
  }
});
