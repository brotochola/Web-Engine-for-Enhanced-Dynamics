import test from 'node:test';
import assert from 'node:assert/strict';
import { Decal, STAMP_OUT } from '../../src/core/decal.js';
import { enqueueStamp } from '../helpers/enqueueStamp.mjs';

test('Decal.stamp returns 0 when stamp ring is unbound', { concurrency: false }, () => {
  Decal.bindStampRing(null);
  assert.equal(Decal.isStampRingBound(), false);
  assert.equal(Decal.stamp({ x: 1, y: 2, texture: 'blood' }), 0);
});

test('a stamp in the ring reaches the drain as it was written', { concurrency: false }, () => {
  const sab = Decal.createStampRingSab(64);
  Decal.bindStampRing(sab);
  assert.equal(Decal.isStampRingBound(), true);
  assert.equal(enqueueStamp(128, 128, 1, 8, 8, 0xffffff, 1, 0), true);

  let drained = 0;
  const n = Decal.drainStampRing((tint, textureId, blendMode) => {
    drained++;
    const [x, y, scaleX, scaleY, alpha, rotC, rotS] = STAMP_OUT;
    assert.deepEqual([x, y, tint, scaleX, scaleY, textureId, alpha, blendMode, rotC, rotS], [128, 128, 0xffffff, 8, 8, 1, 1, 0, 1, 0]);
  });
  assert.equal(n, 1);
  assert.equal(drained, 1);
  assert.equal(Decal.drainStampRing(() => assert.fail('the ring is empty')), 0);
  Decal.bindStampRing(null);
});

test('Decal.stamp only queues: from any thread, nothing is applied where it is called', { concurrency: false }, () => {
  Decal.bindStampRing(Decal.createStampRingSab(64));
  assert.equal(Decal.stamp({ x: 128, y: 128, scale: 8, tint: 0xffffff, alpha: 1 }), 1);
  assert.equal(Decal.stamp({ x: 5, y: 6, count: 3 }), 3);
  assert.equal(Decal.drainStampRing(() => {}), 4);
  Decal.bindStampRing(null);
});

test('the floor has no CPU copy: the readers and the local apply are gone', () => {
  for (const name of ['getColor', 'bindAtlas', 'bindStampApply']) {
    assert.equal(Decal[name], undefined, `Decal.${name} is gone`);
  }
});

// E-108. Decal.stamp resolves plain numbers without the scratch op objects and enqueues its doubles
// through a module array; the ring must carry what the config said, numbers and ranges alike.
test('Decal.stamp enqueues each field as configured', { concurrency: false }, () => {
  Decal.bindStampRing(Decal.createStampRingSab(64));
  const f32 = (v) => Math.fround(v);
  assert.equal(Decal.stamp({ x: 10.25, y: 20.5, scaleX: 1.5, scaleY: 0.75, tint: 0x336699, alpha: 0.3, blendMode: 1 }), 1);
  assert.equal(Decal.stamp({ x: 7.1, y: 8.2, scale: 2.2, alpha: { min: 0.5, max: 0.5 } }), 1);
  assert.equal(Decal.stamp({ x: 1, y: 2 }), 1);
  const got = [];
  Decal.drainStampRing((tint, textureId, blendMode) => {
    const [x, y, scaleX, scaleY, alpha] = STAMP_OUT;
    got.push({ x, y, tint, scaleX, scaleY, alpha, blendMode });
  });
  assert.deepEqual(got, [
    { x: f32(10.25), y: f32(20.5), tint: 0x336699, scaleX: f32(1.5), scaleY: f32(0.75), alpha: f32(0.3), blendMode: 1 },
    { x: f32(7.1), y: f32(8.2), tint: 0xffffff, scaleX: f32(2.2), scaleY: f32(2.2), alpha: f32(0.5), blendMode: 0 },
    { x: 1, y: 2, tint: 0xffffff, scaleX: 1, scaleY: 1, alpha: 1, blendMode: 0 },
  ]);
  Decal.bindStampRing(null);
});

// E-351: the particle worker drains with its stampParticleToTile and itself (thisArg) instead of a closure a frame.
test('Decal.drainStampRing calls onStamp with thisArg as this, each stamp as enqueued', { concurrency: false }, () => {
  Decal.bindStampRing(Decal.createStampRingSab(16));
  assert.equal(enqueueStamp(10.5, 20.25, 3, 1.5, 2, 0x80ff00, 0.5, 1), true);
  assert.equal(enqueueStamp(7, 8, 4, 1, 1, 0xffffff, 1, 0), true);
  const worker = {
    stamps: [],
    stamp(tint, textureId, blendMode) {
      const [x, y, scaleX, scaleY, alpha] = STAMP_OUT;
      this.stamps.push([x, y, tint, scaleX, scaleY, textureId, alpha, blendMode]);
    },
  };
  assert.equal(Decal.drainStampRing(worker.stamp, worker), 2);
  assert.deepEqual(worker.stamps, [
    [10.5, 20.25, 0x80ff00, 1.5, 2, 3, 0.5, 1],
    [7, 8, 0xffffff, 1, 1, 4, 1, 0],
  ]);
  assert.equal(Decal.drainStampRing(worker.stamp, worker), 0, 'drained');
  Decal.bindStampRing(null);
});
