// A shot that hits nothing: only a hit gave a bullet back to its pool, so every miss kept its slot for good and a game
// fell silent once maxBullets shots had missed. The real particle worker on a scene's buffers: a bullet that can hit
// nothing any more (past the world's edge and still going away, or at no position at all) gives its slot back, and
// the others stay until their lifespan (DX-GPUBULLETS).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BulletComponent } from '../../src/components/bulletComponent.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { Camera } from '../../src/core/camera.js';
import { bootBulletWorker, buildBulletScene } from '../helpers/bulletWorker.mjs';

const MAX = 32;

async function boot() {
  const scene = buildBulletScene(MAX);
  const worker = await bootBulletWorker(scene);
  const cam = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  Camera.initialize(cam, 800, 600);
  cam[0] = 1;
  cam[5] = 1;
  worker.canvasWidth = 800;
  worker.canvasHeight = 600;
  worker.cameraData = cam;
  const tick = (frames = 1) => {
    for (let f = 0; f < frames; f++) {
      worker._frameCamValid = false;
      worker.tickAllBullets(1000 / 60, 1);
    }
  };
  return { scene, worker, tick, W: scene.config.worldWidth, H: scene.config.worldHeight };
}

const shoot = (x, y, vx, vy) => BulletPool.spawn({ x, y, vx, vy, damage: 1, ownerId: 0 });

test('shots that miss do not use the pool up', async () => {
  const { worker, tick, W, H } = await boot();
  // Ten magazines, every way out of the world, each shot past the edge within a second.
  for (let round = 0; round < 10; round++) {
    for (let k = 0; k < MAX; k++) {
      const a = (k / MAX) * 2 * Math.PI;
      assert.ok(shoot(W / 2, H / 2, Math.cos(a) * 6000, Math.sin(a) * 6000) >= 0, `round ${round}, shot ${k}: the pool is full`);
    }
    tick(60);
    tick();
    assert.equal(worker.activeBulletsData[0], 0, `round ${round}`);
  }
});

test('a bullet with no position gives its slot back', async () => {
  const { tick } = await boot();
  const i = shoot(100, 100, NaN, NaN); // a direction normalised from 0, 0
  tick();
  assert.equal(BulletComponent.active[i], 0);
});

test('a bullet that can still hit stays until its lifespan\'s reach; one that cannot goes', async () => {
  const { tick, W, H } = await boot();
  // DX-GPUBULLETS: the GPU draws a bullet from its emit, so being on the screen keeps none: only what it can still hit.
  const kept = {
    'in the world, off the screen': shoot(W - 50, H - 50, -60, 0),
    'coming in from the right': shoot(W + 500, 100, -60, 0),
    'coming in from above': shoot(W - 100, -900, 0, 60),
  };
  const gone = {
    right: shoot(W + 500, 100, 60, 0),
    above: shoot(W - 100, -900, 60, -60),
    'past the edge, on the screen': shoot(-5, 300, -60, 0),
    'standing still (its reach is 0)': shoot(W + 500, 100, 0, 0),
  };
  tick(3);
  for (const [what, i] of Object.entries(kept)) assert.equal(BulletComponent.active[i], 1, what);
  for (const [what, i] of Object.entries(gone)) assert.equal(BulletComponent.active[i], 0, `gone: ${what}`);
  tick(61); // the default lifespan: 1000 ms
  for (const [what, i] of Object.entries(kept)) assert.equal(BulletComponent.active[i], 0, `its lifespan: ${what}`);
});
