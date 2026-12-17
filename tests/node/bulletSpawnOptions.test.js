import test from 'node:test';
import assert from 'node:assert/strict';

import { BulletComponent } from '../../src/components/bulletComponent.js';
import { Transform } from '../../src/components/transform.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { Layer } from '../../src/core/layer.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { installAtlas } from '../helpers/atlas.mjs';

import { BULLET_ENDS, bindBulletEnds, createBulletEnds } from '../../src/util/bulletEnds.js';
import { GPU_ENDS } from '../../src/util/gpuParticleLayout.js';

// BulletPool.spawn, a one-off shot from literal keys (a preset's and the shot's own), and how a bullet ends: a despawn on
// the misc worker frees its slot at once and tells the GPU; one from another thread is asked for and done at that
// worker's next tick (BulletPool._findAsked, then _endFound), as a bullet past its lifespan's reach is (_findSpent).

const COLUMNS = Object.keys(BulletComponent.ARRAY_SCHEMA);
const columnsAt = (i) => COLUMNS.map((key) => [key, BulletComponent[key][i]]);

function setupPool(count, ends = true) {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  BulletComponent.initializeArrays(new SharedArrayBuffer(BulletComponent.getBufferSize(count)), count);
  BulletComponent.bulletCount = count;
  const freeList = new Uint16Array(new SharedArrayBuffer(count * 2));
  const top = new Int32Array(new SharedArrayBuffer(8));
  resetFreeList(top, freeList, count, 1);
  BulletPool.reset();
  BulletPool.initialize(count);
  BulletPool.initializeFreeList(freeList.buffer, top.buffer);
  if (ends) BulletPool._ends = bindBulletEnds(createBulletEnds(count));
  installAtlas({ animations: { _empty: 1, brick: 1, fire: 1, sand: 1, dust: 1, tracer: 1, smoke: 1, spark: 1, glow: 1, slug: 1 } });
}

/** Console warnings and errors (missing textures, layers) counted, not printed. */
function quietConsole() {
  const saved = { warn: console.warn, error: console.error };
  const said = [];
  console.warn = (...args) => said.push(['warn', String(args[0])]);
  console.error = (...args) => said.push(['error', String(args[0])]);
  return {
    said,
    restore() {
      console.warn = saved.warn;
      console.error = saved.error;
    },
  };
}

test('a full pool returns -1 with one warning and leaves the taken slots as they are', () => {
  setupPool(2);
  const quiet = quietConsole();
  try {
    const a = BulletPool.spawn({ x: 1, y: 1, vx: 10, vy: 0, damage: 1, ownerId: 0 });
    const b = BulletPool.spawn({ x: 2, y: 2, vx: 10, vy: 0, damage: 1, ownerId: 0 });
    const before = [columnsAt(a), columnsAt(b)];
    assert.equal(BulletPool.spawn({ x: 3, y: 3, vx: 10, vy: 0, damage: 1, ownerId: 0 }), -1);
    assert.equal(BulletPool.spawn({ x: 4, y: 4, vx: 10, vy: 0, damage: 1, ownerId: 0 }), -1);
    assert.deepEqual([columnsAt(a), columnsAt(b)], before);
    assert.equal(quiet.said.filter(([, m]) => m.includes('pool exhausted')).length, 1);
    BulletPool.despawn(a);
    assert.equal(BulletPool.spawn({ x: 5, y: 5, vx: 10, vy: 0, damage: 1, ownerId: 0 }), a, 'the freed slot spawns');
    assert.equal(BulletComponent.x[a], 5);
  } finally {
    quiet.restore();
    BulletPool.reset();
    Layer.reset();
  }
});

test('spawn() reuses one preset for every one-off shot, its keys written again each time', () => {
  setupPool(4);
  try {
    const before = BulletPool.define({});
    for (let k = 0; k < 10; k++) BulletPool.despawn(BulletPool.spawn({ x: k, y: 0, vx: 10, vy: 0, damage: k, lifespan: 100 + k }));
    const after = BulletPool.define({});
    assert.ok(after - before <= 2, `ten one-off shots took ${after - before - 1} presets`);
    const i = BulletPool.spawn({ x: 0, y: 0, z: 3, vx: 0, vy: 50, damage: 4, lifespan: 200 });
    assert.equal(BulletComponent.damage[i], 4);
    assert.equal(BulletComponent.reach[i], 10);
  } finally {
    BulletPool.reset();
    Layer.reset();
  }
});

test('a despawn from another thread is asked for, and the misc worker\'s next tick ends it where it is', () => {
  setupPool(4, false);
  try {
    const i = BulletPool.spawnPreset(BulletPool.DEFAULT, 100, 50, 0, 1000, 0, -1);
    BulletPool.despawn(i);
    assert.equal(BulletComponent.active[i], 1, 'no table of ends here: the slot stays until the misc worker frees it');
    assert.equal(BulletComponent.despawnAsked[i], 1);
    // The misc worker: it moved 30 px, then ends what was asked for.
    const ends = bindBulletEnds(createBulletEnds(4));
    BulletPool._ends = ends;
    BulletComponent.x[i] = 130;
    const live = new Uint16Array([1, i]);
    assert.equal(BulletPool._endFound(BulletPool._findAsked(live)), 1);
    assert.equal(BulletComponent.active[i], 0);
    BulletPool.publishEnds();
    assert.equal(Atomics.load(ends.header, BULLET_ENDS.WRITTEN), 1);
    const at = i * GPU_ENDS.WORDS;
    assert.equal(ends.table[at + GPU_ENDS.GENERATION], BulletComponent.generation[i]);
    assert.ok(Math.abs(ends.tableFloats[at + GPU_ENDS.END_F] - 30) < 1e-4, 'ended 30 ms after its birth (30 px at 1000 px/s)');
    assert.equal(ends.ring[0], i);
    // The slot is free again: the next shot takes it, a generation on.
    const g = BulletComponent.generation[i];
    assert.equal(BulletPool.spawnPreset(BulletPool.DEFAULT, 0, 0, 0, 1, 0, -1), i);
    assert.equal(BulletComponent.generation[i], g + 1);
    assert.equal(BulletComponent.despawnAsked[i], 0);
  } finally {
    BulletPool.reset();
    Layer.reset();
  }
});

test('a bullet past its lifespan\'s reach ends there; one short of it flies on', () => {
  setupPool(4);
  try {
    const id = BulletPool.define({ lifespan: 500 });
    const a = BulletPool.spawnPreset(id, 0, 0, 0, 0, 200, -1);
    const b = BulletPool.spawnPreset(id, 0, 0, 0, 0, 200, -1);
    BulletComponent.y[a] = 100.5;
    BulletComponent.y[b] = 99;
    const live = new Uint16Array([2, a, b]);
    assert.equal(BulletPool._endFound(BulletPool._findAsked(live)), 0, 'the pass before the tick ends only despawns');
    assert.equal(BulletPool._endFound(BulletPool._findSpent(live)), 1);
    assert.deepEqual([BulletComponent.active[a], BulletComponent.active[b]], [0, 1]);
    const at = a * GPU_ENDS.WORDS;
    assert.ok(Math.abs(BulletPool._ends.tableFloats[at + GPU_ENDS.END_F] - 502.5) < 1e-3);
  } finally {
    BulletPool.reset();
    Layer.reset();
  }
});

test('the find passes keep the ends in the list\'s order, and the scene\'s reset lets their slots go', () => {
  setupPool(8);
  try {
    const id = BulletPool.define({ lifespan: 500 });
    const shots = [0, 1, 2, 3, 4, 5].map(() => BulletPool.spawnPreset(id, 0, 0, 0, 0, 200, -1));
    // Every other one past its reach (100 px at 200 px/s for 500 ms), listed backwards.
    for (let k = 0; k < shots.length; k++) BulletComponent.y[shots[k]] = k % 2 === 0 ? 101 : 50;
    const live = new Uint16Array([shots.length, ...shots.slice().reverse()]);
    const count = BulletPool._findSpent(live);
    assert.equal(count, 3);
    assert.deepEqual([...BulletPool._found.subarray(0, count)], [shots[4], shots[2], shots[0]]);
    assert.equal(BulletPool._endFound(count), 3);
    assert.deepEqual(shots.map((i) => BulletComponent.active[i]), [0, 1, 0, 1, 0, 1]);
    // Past the world's edge and going away, or at no position: gone; the rest stay.
    BulletComponent.x[shots[1]] = -5;
    BulletComponent.vx[shots[1]] = -1;
    BulletComponent.x[shots[3]] = NaN;
    const still = new Uint16Array([3, shots[1], shots[3], shots[5]]);
    assert.equal(BulletPool._endFound(BulletPool._findGone(still, 3, 1000, 1000)), 2);
    assert.deepEqual(shots.map((i) => BulletComponent.active[i]), [0, 0, 0, 0, 0, 1]);
    assert.equal(BulletPool._found.length, 8, 'made at the pool\'s size where the passes run');
    BulletPool.reset();
    assert.equal(BulletPool._found.length, 0);
  } finally {
    BulletPool.reset();
    Layer.reset();
  }
});
