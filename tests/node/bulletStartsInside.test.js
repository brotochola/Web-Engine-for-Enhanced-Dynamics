import test from 'node:test';
import assert from 'node:assert/strict';

import { bindBullets, bulletWorld } from '../bench/bulletTickKernel.mjs';
import { BulletPool } from '../../src/core/bulletPool.js';
import { Ray } from '../../src/core/ray.js';
import { bulletTickJs } from '../reference/bulletTickJs.mjs';

// A bullet whose step starts inside a collider hits it where it is: a muzzle that reaches into an enemy at arm's length.
// Never a trigger: it blocks nothing, so a bullet flies through it, from inside or from outside (Predator's rally point,
// as wide as its squad, took every shot fired in it).
// It flew out of a circle's other side, and through a box longer than its step. In the kernel, and in the JS that checks
// it (tests/reference/bulletTickJs.mjs); a game's own ray still leaves the shape it starts in.

const SIZE = { bullets: 4, entities: 3, cols: 8, rows: 8, cellSize: 128, perCell: 8, impacts: 4 };
const CIRCLE = 1;
const BOX = 0;
const POLYGON = 2;
const TARGET = 1;
const ENEMY = 2;
const X = 300;
const Y = 300;

/** A world with one target at (X, Y) and bullet 0 at (x, y) flying along (c, s) at 600 px/s: 10 px a step. */
function world(target, [x, y, c = 1, s = 0], owner = 0) {
  const w = bulletWorld(SIZE);
  const v = w.views;
  v.tActive[TARGET] = v.cActive[TARGET] = 1;
  v.tX[TARGET] = X;
  v.tY[TARGET] = Y;
  const turn = target.turn ?? 0;
  v.tRotC[TARGET] = Math.cos(turn);
  v.tRotS[TARGET] = Math.sin(turn);
  v.cShape[TARGET] = target.shape;
  v.cRadius[TARGET] = target.radius ?? 0;
  v.cWidth[TARGET] = target.width ?? 0;
  v.cHeight[TARGET] = target.height ?? 0;
  v.cOffX[TARGET] = target.offsetX ?? 0;
  v.cTrigger[TARGET] = target.trigger ? 1 : 0;
  if (target.polygon) {
    const sides = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
    const normals = [[0, 1], [-1, 0], [0, -1], [1, 0]];
    v.cPolyCount[TARGET] = 4;
    for (let k = 0; k < 4; k++) {
      const at = TARGET * 8 + k;
      v.cPvx[at] = sides[k][0] * target.polygon;
      v.cPvy[at] = sides[k][1] * target.polygon;
      v.cPnx[at] = normals[k][0];
      v.cPny[at] = normals[k][1];
    }
  }
  w.insert(TARGET, X, Y, 90);
  if (target.enemyAt !== undefined) {
    v.tActive[ENEMY] = v.cActive[ENEMY] = 1;
    v.tX[ENEMY] = target.enemyAt;
    v.tY[ENEMY] = Y;
    v.tRotC[ENEMY] = 1;
    v.cShape[ENEMY] = CIRCLE;
    v.cRadius[ENEMY] = 10;
    w.insert(ENEMY, target.enemyAt, Y, 10);
  }
  v.bActive[0] = 1;
  v.bX[0] = x;
  v.bY[0] = y;
  v.bRotC[0] = c;
  v.bRotS[0] = s;
  v.bSpeed[0] = 600;
  v.bVx[0] = c * 600;
  v.bVy[0] = s * 600;
  v.bDamage[0] = 3;
  v.bOwner[0] = owner;
  return w;
}

/** One tick by the JS and one by the kernel, from the same start: the impact each wrote, or null. */
async function shoot(target, from, owner) {
  const realReturn = BulletPool.returnToPool;
  BulletPool.returnToPool = () => {};
  try {
    const results = [];
    for (const kernel of [false, true]) {
      const w = world(target, from, owner);
      BulletPool._wasm = kernel ? await bindBullets(w) : null;
      const header = new Int32Array(2);
      const impacts = new Float32Array(SIZE.impacts * 6);
      const args = [1, new Uint16Array(SIZE.bullets + 1), header, impacts, SIZE.impacts];
      if (kernel) BulletPool.tick(...args);
      else bulletTickJs(...args);
      results.push(header[0] === 0 ? null : [impacts[0], impacts[2], impacts[3]]);
    }
    assert.deepEqual(results[1], results[0], 'the kernel does as the JS');
    return results[0];
  } finally {
    BulletPool.returnToPool = realReturn;
    BulletPool._wasm = null;
  }
}

test('a bullet that starts inside a circle hits it there, whichever side of the centre it is on', async () => {
  const circle = { shape: CIRCLE, radius: 20 };
  assert.deepEqual(await shoot(circle, [X - 5, Y]), [TARGET, X - 5, Y], 'before the centre');
  assert.deepEqual(await shoot(circle, [X + 5, Y]), [TARGET, X + 5, Y], 'past the centre');
  assert.deepEqual(await shoot({ ...circle, offsetX: 30 }, [X + 35, Y]), [TARGET, X + 35, Y], 'a circle off its entity');
  assert.equal(await shoot(circle, [X + 21, Y]), null, 'one that starts past it, flying away, does not');
  assert.deepEqual(await shoot(circle, [X - 25, Y]), [TARGET, X - 20, Y], 'one from outside hits its edge, as before');
});

test('a bullet that starts inside a box hits it there, however far the other side is', async () => {
  const box = { shape: BOX, width: 100, height: 40 };
  assert.deepEqual(await shoot(box, [X - 40, Y]), [TARGET, X - 40, Y], 'the far side is past the step');
  assert.deepEqual(await shoot(box, [X + 45, Y]), [TARGET, X + 45, Y], 'the far side is within the step');
  assert.deepEqual(await shoot({ ...box, turn: Math.PI / 2 }, [X, Y + 40]), [TARGET, X, Y + 40], 'a turned box');
  assert.equal(await shoot({ ...box, turn: Math.PI / 2 }, [X + 40, Y]), null, 'beside the turned box');
  assert.equal(await shoot(box, [X - 80, Y - 20]), null, 'along the line of an edge, before the box');
});

test('a bullet still leaves its own shooter alone', async () => {
  assert.equal(await shoot({ shape: CIRCLE, radius: 20 }, [X, Y], TARGET), null);
});

test('a bullet flies through a trigger, into it and out of it, and hits what is in there', async () => {
  const zones = {
    circle: { shape: CIRCLE, radius: 80, trigger: true },
    box: { shape: BOX, width: 160, height: 160, trigger: true },
    polygon: { shape: POLYGON, polygon: 80, trigger: true },
  };
  for (const [name, zone] of Object.entries(zones)) {
    assert.equal(await shoot(zone, [X, Y]), null, `${name}: in the middle of it`);
    assert.equal(await shoot(zone, [X + 75, Y]), null, `${name}: its step crosses the edge on the way out`);
    assert.deepEqual(await shoot({ ...zone, enemyAt: X + 35 }, [X + 20, Y]), [ENEMY, X + 25, Y], `${name}: an enemy in it`);
    assert.deepEqual(await shoot({ ...zone, enemyAt: X + 15 }, [X + 20, Y]), [ENEMY, X + 20, Y], `${name}: at arm's length`);
    assert.deepEqual(await shoot({ ...zone, trigger: false }, [X, Y]), [TARGET, X, Y], `${name}: a solid one takes it`);
    assert.equal(await shoot(zone, [X - 85, Y]), null, `${name}: from outside, its step crosses the edge on the way in`);
    assert.deepEqual(await shoot({ ...zone, enemyAt: X - 70 }, [X - 85, Y]), [ENEMY, X - 80, Y], `${name}: an enemy at its edge`);
    assert.deepEqual(await shoot({ ...zone, trigger: false }, [X - 85, Y]), [TARGET, X - 80, Y], `${name}: a solid one takes it`);
  }
});

test("a game's ray leaves the shape it starts in, a circle or a box, as Box2D's closest cast does (N-679)", () => {
  world({ shape: CIRCLE, radius: 20 }, [X, Y]);
  assert.equal(Ray.linecastDir(X, Y, 1, 0, 50).blocked, false);
  world({ shape: BOX, width: 60, height: 40 }, [X, Y]);
  assert.equal(Ray.linecastDir(X, Y, 1, 0, 50).blocked, false, 'not its far side: Box2D passes a shape it meets at 0');
  assert.deepEqual(Ray.castAll(X, Y, X + 50, Y).map((h) => [h.entityIndex, h.distance]), [[TARGET, 0]], 'castAll lists it at 0');
});
