import test from 'node:test';
import assert from 'node:assert/strict';

import { bindBullets, bulletWorld } from '../bench/bulletTickKernel.mjs';
import { BulletComponent } from '../../src/components/bulletComponent.js';
import { Transform } from '../../src/components/transform.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { bulletTickJs } from '../reference/bulletTickJs.mjs';
import { Layer } from '../../src/core/layer.js';
import { IMPACT_FLOATS, bindImpactRing, createImpactRing, drainImpacts, publishImpacts } from '../../src/util/impactRing.js';

// A bullet in flight names its shooter by its entity index, which a despawn gives to the next spawn. Of a shooter that
// died, the bullet flew through whatever took its slot, and onGotShot heard that newcomer as the one who fired. The
// bullet keeps the shooter's life: once it moved, the newcomer is hit like anyone, and the impact has no owner (-1).

const SIZE = { bullets: 4, entities: 4, cols: 8, rows: 8, cellSize: 128, perCell: 8, impacts: 4 };
const CIRCLE = 1;
const SHOOTER = 1;
const TARGET = 2;
const SHOOTER_TYPE = 7;

/** Two circles, the shooter's slot at x 300 and another at 340, and a bullet of the shooter's flying right from 270. */
function world() {
  const w = bulletWorld(SIZE);
  const v = w.views;
  for (const [e, x] of [[SHOOTER, 300], [TARGET, 340]]) {
    v.tActive[e] = v.cActive[e] = 1;
    v.tX[e] = x;
    v.tY[e] = 300;
    v.tRotC[e] = 1;
    v.cShape[e] = CIRCLE;
    v.cRadius[e] = 10;
    w.insert(e, x, 300, 12);
  }
  v.tLife.set([0, 70001, 5, 0]);
  v.bActive[0] = 1;
  v.bX[0] = 270;
  v.bY[0] = 300;
  v.bRotC[0] = 1;
  v.bVx[0] = v.bSpeed[0] = 6000;
  v.bDamage[0] = 3;
  v.bOwner[0] = SHOOTER;
  v.bOwnerLife[0] = 70001 & 0xffff;
  v.bShooter[0] = SHOOTER_TYPE;
  return w;
}

/** The impact a logic worker reads, as { entity, owner, type, life }, from one tick of that world. */
async function shoot(kernel, prepare) {
  const realReturn = BulletPool.returnToPool;
  BulletPool.returnToPool = () => {};
  try {
    const w = world();
    prepare(w.views);
    BulletPool._wasm = kernel ? await bindBullets(w) : null;
    const header = new Int32Array(2);
    const impacts = new Float32Array(SIZE.impacts * IMPACT_FLOATS);
    const args = [1, new Uint16Array(SIZE.bullets + 1), header, impacts, SIZE.impacts];
    if (kernel) BulletPool.tick(...args);
    else bulletTickJs(...args);
    assert.equal(header[0], 1, 'one impact');
    const ring = createImpactRing(SIZE.impacts);
    bindImpactRing(ring);
    publishImpacts(impacts, header[0], Transform.life);
    let told = null;
    drainImpacts(new Int32Array(ring), 0, (d) => {
      told = { entity: d[0], owner: d[4], type: d[5] & 0xff, life: d[5] >>> 8 };
    });
    return told;
  } finally {
    BulletPool.returnToPool = realReturn;
    BulletPool._wasm = null;
  }
}

for (const kernel of [false, true]) {
  const by = kernel ? 'the kernel' : 'the JS tick';
  test(`${by}: a live shooter's bullet passes it and names it`, async () => {
    assert.deepEqual(await shoot(kernel, () => {}), { entity: TARGET, owner: SHOOTER, type: SHOOTER_TYPE, life: 5 });
  });

  test(`${by}: the entity in a dead shooter's slot is hit, by no one`, async () => {
    const hit = await shoot(kernel, (v) => { v.tLife[SHOOTER]++; });
    assert.deepEqual(hit, { entity: SHOOTER, owner: -1, type: SHOOTER_TYPE, life: 70002 & 0xffff });
  });

  test(`${by}: a dead shooter whose slot is empty is told as no one`, async () => {
    const hit = await shoot(kernel, (v) => {
      v.tLife[SHOOTER]++;
      v.tActive[SHOOTER] = 0;
    });
    assert.deepEqual(hit, { entity: TARGET, owner: -1, type: SHOOTER_TYPE, life: 5 });
  });

  test(`${by}: a bullet of no one's hits with owner -1`, async () => {
    const hit = await shoot(kernel, (v) => {
      v.bOwner[0] = -1;
      v.bOwnerLife[0] = 0;
    });
    assert.deepEqual(hit, { entity: SHOOTER, owner: -1, type: SHOOTER_TYPE, life: 70001 & 0xffff });
  });
}

test('a spawn keeps its shooter\'s life', () => {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  BulletComponent.initializeArrays(new SharedArrayBuffer(BulletComponent.getBufferSize(4)), 4);
  Transform.life = new Int32Array([9, 70001]);
  const realAcquire = BulletPool.acquireIndex;
  let next = 0;
  BulletPool.acquireIndex = () => next++;
  try {
    const shot = { x: 0, y: 0, vx: 60, vy: 0, damage: 1 };
    BulletPool.spawn({ ...shot, ownerId: 1 });
    BulletPool.spawn({ ...shot, ownerId: -1 });
    assert.deepEqual(Array.from(BulletComponent.ownerLife.subarray(0, 2)), [70001 & 0xffff, 0]);
  } finally {
    BulletPool.acquireIndex = realAcquire;
  }
});
