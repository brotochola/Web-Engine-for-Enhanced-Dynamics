// A scene's bullets and the real particle worker on them, for the tests of the pool and its tick: buildPoolScene without
// physics (the engine block is then a memory of the scene's own), the pose in it as Scene binds it, and the worker booted
// with what Scene sends for the bullets, its kernel bound.
import { createWeedPosePayload, initWeedPoseDefaults } from '../../src/box2d/box2dHotFields.js';
import { initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { buildPoolScene } from './poolScene.mjs';

/**
 * @param {number} bullets the pool's size
 * @param {object} [opts] buildPoolScene's others
 */
export function buildBulletScene(bullets, opts) {
  return buildPoolScene({ bullets, physics: false, ...opts });
}

/** What the particle worker's init takes for that scene's bullets (initWorker's options; a thread can be sent it). */
export function bulletWorkerInit(scene) {
  const b = scene.buffers;
  const { memory, layout, buffer } = scene.renderQueueMemory;
  const weedPose = createWeedPosePayload(scene.totalEntityCount, buffer, layout.collect.poseByte);
  initWeedPoseDefaults(weedPose);
  const { Transform, RigidBody, Collider, SpriteRenderer, BulletComponent } = b.componentData;
  return {
    config: scene.config,
    globalEntityCount: scene.totalEntityCount,
    buffers: {
      componentData: { Transform, RigidBody, Collider, SpriteRenderer, BulletComponent },
      componentDataByte: b.componentDataByte,
    },
    extra: {
      maxBullets: scene.config.bullet.maxBullets,
      bulletFreeList: b.bulletFreeList,
      bulletFreeListTop: b.bulletFreeListTop,
      activeBulletsData: b.activeBulletsData,
      visibleBulletsData: b.visibleBulletsData,
      impactBuffer: b.impactBuffer,
      weedPose,
      renderQueueMemory: memory,
      renderQueueLayout: layout,
    },
  };
}

export async function bootBulletWorker(scene) {
  const worker = await loadWorker('particleWorker.js', 'particleWorker');
  await initWorker(worker, bulletWorkerInit(scene));
  return worker;
}
