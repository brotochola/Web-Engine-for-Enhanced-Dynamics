// N-734: a frame keeps bullet.maxImpactsPerFrame impacts, and a bullet that hit past them was gone without its own: of a
// volley of 500 at a cap of 64, 436 shots did nothing. Now it waits where it was and hits a frame later. The real misc
// worker on a scene's buffers, and a real logic worker that reads its ring and runs onGotShot.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { bootBulletWorker, buildBulletScene } from '../helpers/bulletWorker.mjs';
import { BulletComponent } from '../../src/components/bulletComponent.js';
import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Grid } from '../../src/core/grid.js';
import { Scene } from '../../src/core/scene.js';
import { createBulletEnds } from '../../src/util/bulletEnds.js';
import { GPU_ENDS } from '../../src/util/gpuParticleLayout.js';
import { bindImpactRing } from '../../src/util/impactRing.js';

const TARGET = 3;
const X = 1000;
const Y = 1000;
const RADIUS = 50;
const CIRCLE = 1;
const SPEED = 3000;

/**
 * A scene of `bullets` bullets with one circle in it, its misc worker, and a logic worker on the same impacts. `frame()`
 * is a frame of the bullets and then one of logic; `shots` is every onGotShot, as [damage, x].
 */
async function range(bullets, maxImpactsPerFrame) {
  const scene = buildBulletScene(bullets, { maxImpactsPerFrame, engineBlock: true });
  const misc = await bootBulletWorker(scene);
  GpuParticles.bulletEnds = createBulletEnds(bullets);
  Transform.active[TARGET] = Collider.active[TARGET] = 1;
  Transform.x[TARGET] = X;
  Transform.y[TARGET] = Y;
  Transform.rotC[TARGET] = 1;
  Collider.shapeType[TARGET] = CIRCLE;
  Collider.radius[TARGET] = RADIUS;
  // The cells its box is in, as the spatial worker lists it.
  for (let y = Y - RADIUS; y <= Y + RADIUS; y += RADIUS) {
    for (let x = X - RADIUS; x <= X + RADIUS; x += 2 * RADIUS) Grid.addEntityToCell(Grid.getCellIndex(x, y), TARGET);
  }

  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  const cap = scene.config.bullet.maxImpactsPerFrame;
  logic._impactRing = bindImpactRing(scene.buffers.impactBuffer, cap);
  logic._impactData = logic._impactRing.data;
  logic._impactMask = logic._impactRing.mask;
  logic._impactRead = 0;
  logic.workerIndex = 0;
  logic.totalLogicWorkers = 1;
  logic.gotShotMethodByType[0] = 1;
  const shots = [];
  logic.gameObjects = [];
  logic.gameObjects[TARGET] = { onGotShot: (damage, x) => shots.push([damage, x]) };
  return {
    misc,
    shots,
    frame() {
      misc.tickAllBullets(1000 / 60, 1);
      logic._pollImpacts();
    },
  };
}

/** `count` bullets in a row before the circle, all at its near side within their first step: damage k + 1 the k-th. */
function volley(count) {
  const slots = [];
  for (let k = 0; k < count; k++) {
    slots.push(BulletPool.spawn({ x: X - RADIUS - 5 - (k % 40), y: Y, vx: SPEED, vy: 0, damage: k + 1, ownerId: -1 }));
  }
  return slots;
}

/** Runs `body` and returns what it warned of the cap (the scene has no layer of particles to draw a bullet in either). */
async function warnings(body) {
  const said = [];
  const { warn } = console;
  console.warn = (message) => said.push(String(message));
  try {
    await body();
  } finally {
    console.warn = warn;
  }
  return said.filter((message) => message.includes('maxImpactsPerFrame'));
}

test('the cap a scene does not set is a quarter of its bullets, 64 to 4 096, and one it sets is its own', () => {
  const capOf = (bullet) => {
    class Range extends Scene {
      static config = { worldWidth: 2000, worldHeight: 2000, ...(bullet && { bullet }) };
    }
    return new Range({}).config.bullet.maxImpactsPerFrame;
  };
  const ofPools = [100, 256, 258, 2048, 16384, 200000].map((maxBullets) => capOf({ maxBullets }));
  assert.deepEqual(ofPools, [64, 64, 65, 512, 4096, 4096]);
  assert.equal(capOf(undefined), 64, 'a scene with no bullets');
  assert.deepEqual([0, 3, 9000].map((maxImpactsPerFrame) => capOf({ maxBullets: 2048, maxImpactsPerFrame })), [0, 3, 9000]);
});

test('500 bullets that land in one frame at a cap of 64 are 500 onGotShot, eight frames long', async () => {
  const { shots, frame } = await range(500, 64);
  const said = await warnings(() => {
    const slots = volley(500);
    const landed = [];
    for (let f = 0; f < 8; f++) {
      const before = shots.length;
      frame();
      landed.push(shots.length - before);
      // One that waits is where it was fired, and has not moved.
      for (const i of slots) {
        if (BulletComponent.active[i]) assert.equal(BulletComponent.x[i], BulletComponent.startX[i], `frame ${f}: a bullet that waits`);
      }
    }
    assert.deepEqual(landed, [64, 64, 64, 64, 64, 64, 64, 52]);
    assert.equal(new Set(shots.map(([damage]) => damage)).size, 500, 'each bullet once');
    assert.ok(shots.every(([, x]) => Math.abs(x - (X - RADIUS)) < 0.01), 'each at the near side of the circle');
    frame();
    assert.equal(shots.length, 500, 'and no more');
    assert.ok(slots.every((i) => !BulletComponent.active[i]), 'every bullet is back in its pool');
  });
  assert.equal(said.length, 1, 'said once');
  assert.match(said[0], /64 bullets hit in one frame.*waits.*Raise bullet\.maxImpactsPerFrame/);
});

test('a bullet that waited ends, for the GPU, where it hit: its place along its flight, not the frames it waited', async () => {
  const { frame } = await range(200, 64);
  await warnings(() => {
    const slots = volley(200);
    const generations = slots.map((i) => BulletComponent.generation[i]);
    for (let f = 0; f < 4; f++) frame();
    const { table, tableFloats } = BulletPool._ends;
    slots.forEach((i, k) => {
      const at = i * GPU_ENDS.WORDS;
      assert.equal(table[at + GPU_ENDS.GENERATION], generations[k], `bullet ${k} ended`);
      const ms = ((5 + (k % 40)) / SPEED) * 1000;
      assert.ok(Math.abs(tableFloats[at + GPU_ENDS.END_F] - ms) < 0.01, `bullet ${k}: ${tableFloats[at + GPU_ENDS.END_F]} ms, not ${ms}`);
    });
  });
});

test('a bullet that waits hits what is there when its turn comes: nobody, once the target has gone', async () => {
  const { shots, frame } = await range(100, 64);
  await warnings(() => {
    const slots = volley(100);
    frame();
    assert.equal(shots.length, 64);
    Transform.active[TARGET] = 0; // the 64 killed it
    frame();
    assert.equal(shots.length, 64);
    const flying = slots.filter((i) => BulletComponent.active[i]);
    assert.equal(flying.length, 36, 'the rest fly on');
    for (const i of flying) assert.equal(BulletComponent.x[i], BulletComponent.startX[i] + SPEED / 60);
  });
});

test('one that waits and is despawned is gone: it hits nobody', async () => {
  const { shots, frame } = await range(100, 64);
  await warnings(() => {
    const slots = volley(100);
    frame();
    const waiting = slots.filter((i) => BulletComponent.active[i]);
    for (const i of waiting) BulletComponent.despawnAsked[i] = 1; // BulletPool.despawn, from a logic worker
    frame();
    assert.equal(shots.length, 64);
    assert.ok(slots.every((i) => !BulletComponent.active[i]));
  });
});

test('a cap of 0: a bullet ends where it hits, and nobody is told', async () => {
  const { shots, frame } = await range(100, 0);
  const said = await warnings(() => {
    const slots = volley(100);
    frame();
    assert.equal(shots.length, 0);
    assert.ok(slots.every((i) => !BulletComponent.active[i]), 'every bullet ended');
    assert.ok(slots.every((i) => Math.abs(BulletComponent.x[i] - (X - RADIUS)) < 0.01), 'at the near side of the circle');
  });
  assert.deepEqual(said, []);
});
