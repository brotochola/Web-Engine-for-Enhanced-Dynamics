import test from 'node:test';
import assert from 'node:assert/strict';

import { BulletComponent } from '../../src/components/bulletComponent.js';
import { Transform } from '../../src/components/transform.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { Layer } from '../../src/core/layer.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { installAtlas } from '../helpers/atlas.mjs';
import { bindBulletEnds, createBulletEnds } from '../../src/util/bulletEnds.js';

// E-541: a bullet from a preset (BulletPool.define once, spawnPreset per shot) is the bullet spawn() writes from the
// preset's keys and the shot's: every column the tick reads. The shot's shooterEntityType is its owner's entity type, its
// damage the preset's (a weapon is a preset). DX-GPUBULLETS: a preset's keys are the bullet's rules and its particle
// look; the old sprite keys throw, each naming what took its place.

// The generation counts a slot's shots: two spawns in a row through the same slot differ in it by design. `through` is the
// tick's own, eight values a bullet: it clears them at the bullet's first hit.
const COLUMNS = Object.keys(BulletComponent.ARRAY_SCHEMA).filter((key) => key !== 'generation' && key !== 'through');
const columnsAt = (i) => COLUMNS.map((key) => [key, BulletComponent[key][i]]);
const ENTITIES = 16;

function setupPool(count) {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  BulletComponent.initializeArrays(new SharedArrayBuffer(BulletComponent.getBufferSize(count)), count);
  BulletComponent.bulletCount = count;
  const freeList = new Uint16Array(new SharedArrayBuffer(count * 2));
  const top = new Int32Array(new SharedArrayBuffer(8));
  resetFreeList(top, freeList, count);
  BulletPool.reset();
  BulletPool.initialize(count);
  BulletPool.initializeFreeList(freeList.buffer, top.buffer);
  // The misc worker's view: a despawn frees its slot at once.
  BulletPool._ends = bindBulletEnds(createBulletEnds(count));
  installAtlas({ animations: { _empty: 1, brick: 1, fire: 1, bullet: 1, sand: 1, tracer: 1 } });
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(ENTITIES)), ENTITIES);
  for (let e = 0; e < ENTITIES; e++) Transform.entityType[e] = (e * 3) % 7;
}

function quietConsole() {
  const saved = { warn: console.warn, error: console.error };
  console.warn = () => {};
  console.error = () => {};
  return () => {
    console.warn = saved.warn;
    console.error = saved.error;
  };
}

/** Preset looks: Predator's rifle, and every key. */
const LOOKS = [
  { damage: 0.66, speedFactor: 1.1 },
  {},
  { texture: 'tracer', scale: 0.5, alpha: 0.25, tint: 0xff0000, streakMs: 40, layer: 'decals', lifespan: 300 },
  { damage: 2.5, streakMs: 0, texture: 'bullet', unshaded: false },
  { lightRadius: 30, speedFactor: 0.5, lifespan: 5000 },
  { texture: 'nope' },
  { hits: [0, 5, 31] },
  { pierce: 3 },
];

test('a preset spawn writes every column spawn() writes from the same keys', () => {
  setupPool(8);
  const restore = quietConsole();
  try {
    const ids = LOOKS.map((look) => BulletPool.define(look));
    const r = mulberry32(0xe541);
    for (let k = 0; k < 200; k++) {
      const p = k % LOOKS.length;
      const shot = {
        x: r() * 4000, y: r() * 3000, z: r() * 40,
        vx: (r() - 0.5) * 3000, vy: (r() - 0.5) * 3000, ownerId: k % 4 === 0 ? -1 : k % ENTITIES,
      };
      const a = BulletPool.spawnPreset(ids[p], shot.x, shot.y, shot.z, shot.vx, shot.vy, shot.ownerId);
      assert.ok(a >= 0);
      const got = columnsAt(a);
      BulletPool.despawn(a);
      const literal = {
        ...LOOKS[p], ...shot,
        shooterEntityType: shot.ownerId >= 0 ? Transform.entityType[shot.ownerId] : 0,
      };
      const b = BulletPool.spawn(literal);
      assert.deepEqual(got, columnsAt(b), `look ${p}, shot ${k}`);
      BulletPool.despawn(b);
    }
  } finally {
    restore();
    BulletPool.reset();
    Layer.reset();
  }
});

test('a shot\'s columns: its speed times the preset\'s factor, its reach the lifespan\'s, a new generation per shot', () => {
  setupPool(2);
  try {
    const id = BulletPool.define({ damage: 0.5, speedFactor: 2, lifespan: 250 });
    const i = BulletPool.spawnPreset(id, 10, 20, 7, 300, -400, 3);
    const bc = BulletComponent;
    assert.deepEqual([bc.x[i], bc.y[i], bc.startX[i], bc.startY[i], bc.vx[i], bc.vy[i]], [10, 20, 10, 20, 600, -800]);
    assert.equal(bc.speed[i], 1000);
    assert.equal(bc.reach[i], 250);
    assert.equal(bc.damage[i], 0.5);
    assert.equal(bc.ownerId[i], 3);
    assert.equal(bc.shooterEntityType[i], Transform.entityType[3]);
    const g = bc.generation[i];
    BulletPool.despawn(i);
    const j = BulletPool.spawnPreset(id, 0, 0, 0, 1, 0, -1);
    assert.equal(j, i, 'the freed slot is taken again');
    assert.equal(bc.generation[j], g + 1);
    assert.equal(bc.shooterEntityType[j], 0, 'no owner: type 0 (a one-off shot\'s type does not stay)');
  } finally {
    BulletPool.reset();
    Layer.reset();
  }
});

test('a key that is not a preset key throws and lists the preset keys', () => {
  for (const key of ['trailWidth', 'anchorX', 'rotation', 'offsetY', 'layers', 'onHit']) {
    assert.throws(() => BulletPool.define({ [key]: 1 }), new RegExp(`^TypeError: BulletPool.define: "${key}" is not a preset key \\(damage, lifespan, `));
    assert.throws(() => BulletPool.spawn({ x: 0, y: 0, vx: 1, vy: 0, [key]: 1 }), new RegExp(`"${key}" is not a preset key`));
  }
  assert.throws(() => BulletPool.define({ lifespan: 0 }), RangeError);
  assert.throws(() => BulletPool.define({ streakMs: -1 }), RangeError);
});

test('hits is a list of collision layers: every one without it, none when it is empty, and nothing else', () => {
  setupPool(4);
  const mask = (config) => BulletComponent.hits[BulletPool.spawnPreset(BulletPool.define(config), 0, 0, 0, 10, 0, -1)];
  try {
    assert.equal(mask({}), 0xffffffff);
    assert.equal(mask({ hits: [31, 0, 3, 3] }), 0x80000009);
    assert.equal(mask({ hits: [] }), 0);
    assert.equal(BulletComponent.hits[BulletPool.spawn({ x: 0, y: 0, vx: 1, vy: 0, hits: [2] })], 4, 'a one-off shot takes it too');
    for (const hits of [4, 0b110, 'WALL', { 0: 2 }, new Uint8Array([2])]) {
      assert.throws(() => BulletPool.define({ hits }), /^TypeError: BulletPool\.define: hits must be a list of collision layers, got/);
    }
    for (const layer of [-1, 32, 1.5, NaN, '2', undefined, null]) {
      assert.throws(() => BulletPool.define({ hits: [1, layer] }), /^RangeError: BulletPool\.define: hits takes collision layers, whole numbers from 0 to 31, got/);
    }
  } finally {
    BulletPool.reset();
    Layer.reset();
  }
});

test('pierce is how many it goes through, a whole number from 0 to 255, and a slot used again starts with its own', () => {
  setupPool(1);
  const pierceOf = (config) => {
    const i = BulletPool.spawnPreset(BulletPool.define(config), 0, 0, 0, 10, 0, -1);
    const pierce = BulletComponent.pierce[i];
    BulletComponent.pierce[i] = 0x100 | 7; // it went through some
    BulletPool.despawn(i);
    return pierce;
  };
  try {
    assert.deepEqual([{}, { pierce: 0 }, { pierce: 2 }, { pierce: 255 }, {}].map(pierceOf), [0, 0, 2, 255, 0]);
    for (const pierce of [-1, 256, 1.5, NaN, Infinity, '2', true]) {
      assert.throws(() => BulletPool.define({ pierce }), /^RangeError: BulletPool\.define: pierce must be a whole number from 0 to 255, got/);
    }
  } finally {
    BulletPool.reset();
    Layer.reset();
  }
});

test('a preset takes only the look\'s keys, and an id define did not return throws', () => {
  setupPool(2);
  assert.throws(() => BulletPool.define({ texture: 'bullet', ownerId: 2 }), /"ownerId" is not a preset key/);
  assert.throws(() => BulletPool.define({ vx: 1 }), /is not a preset key/);
  assert.throws(() => BulletPool.define(null), TypeError);
  const id = BulletPool.define({ texture: 'bullet' });
  assert.throws(() => BulletPool.spawnPreset(id + 1000, 0, 0, 0, 1, 0, 0), RangeError);
  assert.throws(() => BulletPool.spawnPreset(-5, 0, 0, 0, 1, 0, 0), RangeError);
  BulletPool.reset();
  Layer.reset();
});

test('a full pool returns -1 from a preset spawn too', () => {
  setupPool(1);
  const restore = quietConsole();
  try {
    const id = BulletPool.define({ texture: 'bullet' });
    assert.ok(BulletPool.spawnPreset(id, 1, 1, 0, 10, 0, 0) >= 0);
    assert.equal(BulletPool.spawnPreset(id, 2, 2, 0, 10, 0, 0), -1);
  } finally {
    restore();
    BulletPool.reset();
    Layer.reset();
  }
});
