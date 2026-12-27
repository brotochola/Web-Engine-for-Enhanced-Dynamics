import test from 'node:test';
import assert from 'node:assert/strict';

import { bindBullets, bulletWorld } from '../bench/bulletTickKernel.mjs';
import { BulletComponent } from '../../src/components/bulletComponent.js';
import { Transform } from '../../src/components/transform.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { bulletTickJs } from '../reference/bulletTickJs.mjs';
import { Layer } from '../../src/core/layer.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { bindImpactRing, createImpactRing, drainImpacts, publishImpacts } from '../../src/util/impactRing.js';

// A bullet in flight names its shooter by its entity index, which a despawn gives to the next spawn. Of a shooter that
// died, the bullet flew through whatever took its slot, and onGotShot heard that newcomer as the one who fired. The
// bullet keeps the shooter's life: once it moved, the newcomer is hit like anyone, and the impact has no owner (-1).

const SIZE = { bullets: 4, entities: 4, cols: 8, rows: 8, cellSize: 128, perCell: 8, impacts: 4 };
const CIRCLE = 1;
const SHOOTER = 1;
const TARGET = 2;
const SHOOTER_TYPE = 7;

/** Two circles, the shooter's slot at x 300 and another at 340, and a bullet of the shooter's flying right from 270. */
function world(idBytes) {
  const w = bulletWorld({ ...SIZE, idBytes });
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

/**
 * The impact a logic worker reads, as { entity, owner, type, life }, from one tick of that world. `then` runs after the
 * tick, before the misc worker tells its impacts.
 */
async function shoot(kernel, prepare, { idBytes = 2, then = () => {} } = {}) {
  const realReturn = BulletPool.returnToPool;
  BulletPool.returnToPool = () => {};
  try {
    const w = world(idBytes);
    prepare(w.views);
    BulletPool._wasm = kernel ? await bindBullets(w) : null;
    const args = [1, new Uint16Array(SIZE.bullets + 1), SIZE.impacts];
    const { impactWrite, impacts } = kernel ? BulletPool.tick(...args) : bulletTickJs(...args);
    assert.equal(impactWrite, 1, 'one impact');
    then(w.views);
    const ring = createImpactRing(SIZE.impacts);
    bindImpactRing(ring);
    publishImpacts(impacts, impactWrite);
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

  test(`${by}: a bullet of no one's hits with owner -1, at either id width`, async () => {
    for (const [width, idBytes] of [[16, 2], [32, 4]]) {
      bindEntityIdWidth(width);
      try {
        const hit = await shoot(kernel, (v) => {
          v.bOwner[0] = -1;
          v.bOwnerLife[0] = 0;
        }, { idBytes });
        assert.deepEqual(hit, { entity: SHOOTER, owner: -1, type: SHOOTER_TYPE, life: 70001 & 0xffff }, `${width}-bit ids`);
      } finally {
        bindEntityIdWidth(16);
      }
    }
  });

  test(`${by}: whoever is born in the target's slot before the hit is told is not the one it was for`, async () => {
    const hit = await shoot(kernel, () => {}, { then: (v) => { v.tLife[TARGET]++; } });
    assert.equal(hit.life, 5, 'the life it had when it was hit');
  });
}

test('a spawn keeps its shooter and its life, and one that is no entity is nobody', () => {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  BulletComponent.initializeArrays(new SharedArrayBuffer(BulletComponent.getBufferSize(4)), 4);
  Transform.life = new Int32Array([9, 70001]);
  Transform.entityType = new Uint8Array([3, 7]);
  const realAcquire = BulletPool.acquireIndex;
  let next = 0;
  BulletPool.acquireIndex = () => next++;
  try {
    const shot = { x: 0, y: 0, vx: 60, vy: 0, damage: 1 };
    const shooterOf = (ownerId) => {
      const i = BulletPool.spawn({ ...shot, ownerId });
      return [BulletComponent.ownerId[i], BulletComponent.ownerLife[i], BulletComponent.shooterEntityType[i]];
    };
    const nobody = [0xffff, 0, 0];
    assert.deepEqual([1, -1, 2, NaN].map(shooterOf), [[1, 70001 & 0xffff, 7], nobody, nobody, nobody]);
  } finally {
    BulletPool.acquireIndex = realAcquire;
  }
});
