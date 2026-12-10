// An Adobe character nobody anchored stands on its clip's 0,0 in Animate, in every clip it plays: the anchor is a
// fraction of the clip's box, and each clip has a box of its own. The first clip's fractions were kept for the rest,
// so a change of clip moved the character (the demos' blue character: 15 px sideways and 12 down from idle to jump).
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { EntityIdArray } from '../../src/util/entityIdWidth.js';

const N = 8;
const A = AdobeAnimComponent;

class Hero extends GameObject {
  static components = [AdobeAnimComponent];
}

/** Two clips, each with its box about the 0,0: [minX, minY, maxX, maxY]. */
const BOXES = { idle: [-100, -300, 100, 0], jump: [-100, -600, 300, 200] };

function registerHero() {
  AdobeAnimRegistry.clearForSceneUnload();
  const boxes = Object.values(BOXES);
  const side = (k) => Float32Array.from(boxes, (box) => box[k]);
  AdobeAnimRegistry.register('hero', {
    clipNames: Object.keys(BOXES),
    clipNameToId: { idle: 0, jump: 1 },
    clipFrameCount: Uint16Array.of(10, 10),
    clipFrameRate: Float32Array.of(24, 24),
    clipBoundsMinX: side(0),
    clipBoundsMinY: side(1),
    clipBoundsMaxX: side(2),
    clipBoundsMaxY: side(3),
    clipBoundsHalfW: new Float32Array(2),
    clipBoundsHalfH: new Float32Array(2),
    assetBoundsMinX: -100,
    assetBoundsMinY: -600,
    assetBoundsMaxX: 300,
    assetBoundsMaxY: 200,
  });
}

/** A logic worker with a pool of Heroes, and one spawned. */
async function spawnHero() {
  const scene = buildPoolScene({ entities: N });
  A.initializeArrays(new SharedArrayBuffer(A.getBufferSize(N)), N);
  registerHero();
  // The pose fields live in the physics buffers in a scene.
  for (const field of ['x', 'y', 'rotation']) Transform[field] = new Float32Array(N);
  const lw = await loadWorker('logicWorker.js', 'logicWorker');
  lw.config = scene.config;
  lw.globalEntityCount = N;
  lw.gameObjects = new Array(N).fill(null);
  globalThis.self.Hero = Hero;
  lw.registeredClasses = [{ name: 'Hero', poolSize: N, startIndex: 0, endIndex: N - 1, entityType: 0 }];
  Hero._activeList = new (EntityIdArray())(1 + N);
  await quietly(() => lw.createGameObjectInstances());
  Hero.freeListTop = new Int32Array(new SharedArrayBuffer(8));
  Hero.freeList = new (EntityIdArray())(N);
  resetFreeList(Hero.freeListTop, Hero.freeList, N, 1);
  return Hero.spawn({});
}

/** Where the entity's point falls in the clip's own space, in px: 0,0 is the clip's origin. */
function pointInClip(hero, clipName) {
  const [minX, minY, maxX, maxY] = BOXES[clipName];
  const point = [minX + (maxX - minX) * A.anchorX[hero.index], minY + (maxY - minY) * A.anchorY[hero.index]];
  return point.map((v) => Math.round(v * 1000) / 1000 + 0);
}

test('with no anchor set the entity stands on the clip\'s 0,0, in every clip', { concurrency: false }, async () => {
  const hero = await spawnHero();
  hero.adobeAnimComponent.setAsset('hero', 'idle');
  assert.deepEqual(pointInClip(hero, 'idle'), [0, 0]);
  assert.deepEqual([A.boundsHalfW[hero.index], A.boundsHalfH[hero.index]], [100, 300]);
  hero.adobeAnimComponent.play('jump');
  assert.deepEqual(pointInClip(hero, 'jump'), [0, 0]);
  assert.deepEqual([A.boundsHalfW[hero.index], A.boundsHalfH[hero.index]], [300, 600]);
  hero.adobeAnimComponent.setAsset('hero', 'idle', { alpha: 0.5 });
  assert.deepEqual(pointInClip(hero, 'idle'), [0, 0]);
});

test('an anchor the game sets is kept, on its own axis, until it sets another or the slot spawns again', { concurrency: false }, async () => {
  const hero = await spawnHero();
  const i = hero.index;
  hero.adobeAnimComponent.setAsset('hero', 'idle', { anchorY: 0.75 });
  hero.adobeAnimComponent.play('jump');
  assert.equal(A.anchorY[i], 0.75, 'setAsset\'s');
  assert.equal(pointInClip(hero, 'jump')[0], 0, 'the x nobody set follows the clip');
  hero.adobeAnimComponent.anchorX = 0.5;
  hero.adobeAnimComponent.play('idle');
  hero.adobeAnimComponent.play('jump');
  assert.equal(A.anchorX[i], 0.5, 'the setter\'s');
  hero.despawn();
  // The whole pool, so the slot comes up again.
  const again = Array.from({ length: N }, () => Hero.spawn({})).find((h) => h?.index === i);
  again.adobeAnimComponent.setAsset('hero', 'jump');
  assert.deepEqual(pointInClip(again, 'jump'), [0, 0]);
});
