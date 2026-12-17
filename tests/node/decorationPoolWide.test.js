// E-129: the decoration pool sizes its slot ids from decoration.maxDecorations. On a scene's shared buffers
// (createSceneSharedBuffers, tests/helpers/poolScene.mjs):
// - at 65 535 decorations: the 16-bit buffers it always had (free list, active list, the spatial hash, the attachment
//   table), views of Uint16Array, the spatial hash's 0xffff;
// - at 200 000 decorations: FL4, u32 lists, links and table, 0xffffffff; every slot spawns once, the spatial hash
//   finds, moves and drops decorations past 65 535, attachments name them, despawns keep the active list right;
// - past MAX_POOL_SLOTS the scene refuses the pool.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { DecorationSpatial } from '../../src/core/decorationSpatial.js';
import { popFl4, popU16 } from '../../src/util/atomicFreeList.js';
import { MAX_POOL_SLOTS } from '../../src/util/poolSlotWidth.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const D = DecorationComponent;
test('at 65 535 decorations the pool keeps the 16-bit buffers and links', () => {
  const n = 65535;
  const scene = buildPoolScene({ decorations: n, maxAttached: 4, world: [4096, 4096] });
  const b = scene.buffers;
  const cells = 32 * 32;
  assert.equal(b.decorationFreeList.byteLength, n * 2);
  assert.equal(b.decorationFreeListTop.byteLength, 8);
  assert.equal(b.activeDecorationsData.byteLength, (1 + n) * 2);
  assert.equal(b.decorationSpatialHead.byteLength, cells * 2);
  assert.equal(b.decorationSpatialNext.byteLength, n * 2);
  assert.equal(b.decorationSpatialPrev.byteLength, n * 2);
  assert.equal(b.attachedDecorationIndices.byteLength, 16 * 4 * 2);
  assert.ok(DecorationPool.freeList instanceof Uint16Array && DecorationPool._popSlot === popU16);
  assert.ok(DecorationPool.activeDecorationsData instanceof Uint16Array);
  assert.ok(DecorationPool._attachedDecorationIndices instanceof Uint16Array);
  assert.ok(DecorationSpatial.head instanceof Uint16Array && DecorationSpatial.next instanceof Uint16Array);
  assert.equal(DecorationSpatial.empty, 0xffff);
  assert.ok(DecorationSpatial.head.every((v) => v === 0xffff), 'the hash starts empty');
});

test('200 000 decorations: 32-bit slots through the pool, the hash and attachments', () => {
  const n = 200000;
  const scene = buildPoolScene({ decorations: n, maxAttached: 4, world: [8192, 8192] });
  const b = scene.buffers;
  assert.equal(b.decorationFreeList.byteLength, n * 4);
  assert.equal(b.decorationFreeListTop.byteLength, 16);
  assert.equal(b.activeDecorationsData.byteLength, (1 + n) * 4);
  assert.equal(b.decorationSpatialNext.byteLength, n * 4);
  assert.equal(b.attachedDecorationIndices.byteLength, 16 * 4 * 4);
  assert.ok(DecorationPool.freeList instanceof Uint32Array && DecorationPool._popSlot === popFl4);
  assert.ok(DecorationPool.activeDecorationsData instanceof Uint32Array);
  assert.equal(DecorationSpatial.empty, 0xffffffff);
  assert.ok(DecorationSpatial.head instanceof Uint32Array && DecorationSpatial.head.every((v) => v === 0xffffffff));

  // Every slot once.
  const r = mulberry32(0x129d0);
  const seen = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    const i = DecorationPool.spawn({ x: r() * 8000, y: r() * 8000, sway: true, swaySkew: k % 3 === 0, swayAmplitude: 0.02 + r() * 0.05, swayFrequency: 1 + r() * 2 });
    assert.ok(i >= 0 && !seen[i], `spawn ${k}: slot ${i}`);
    seen[i] = 1;
  }
  assert.equal(DecorationPool.getActiveCount(), n);
  assert.equal(DecorationPool.spawn({ x: 1, y: 1 }) < 0, true, 'the pool is full');
  // The hash: a decoration past 65 535 is found where it stands, moved, and gone once despawned.
  const far = 199999;
  const out = new Uint32Array(256);
  const near = (x, y) => Array.from(out.subarray(0, DecorationSpatial.queryCircle(x, y, 1, out)));
  const [fx, fy] = [D.x[far], D.y[far]];
  assert.ok(near(fx, fy).includes(far), 'queryCircle finds slot 199 999');
  DecorationSpatial.move(far, 10, 10);
  assert.ok(near(10, 10).includes(far) && !near(fx, fy).includes(far), 'moved');
  // Attachments name slots past 65 535.
  assert.ok(DecorationPool.pushAttached(3, 150000) && DecorationPool.pushAttached(3, 70000));
  assert.equal(DecorationPool.getAttachedDecorationIndex(3, 0), 150000);
  DecorationPool.removeAttached(3, 150000);
  assert.equal(DecorationPool.getAttachedDecorationIndex(3, 0), 70000);
  // Despawn every third slot, and slot 199 999: the hash drops it, the active list keeps the rest, each once.
  for (let i = 0; i < n; i += 3) assert.ok(DecorationPool.despawn(i), `despawn ${i}`);
  assert.ok(DecorationPool.despawn(far));
  assert.ok(!near(10, 10).includes(far), 'a despawned decoration leaves the hash');
  const live = n - Math.ceil(n / 3) - 1;
  assert.equal(DecorationPool.getActiveCount(), live);
  const list = DecorationPool.activeDecorationsData;
  const inList = new Uint8Array(n);
  for (let k = 1; k <= list[0]; k++) inList[list[k]]++;
  for (let i = 0; i < n; i++) assert.equal(inList[i], i % 3 === 0 || i === far ? 0 : 1, `slot ${i} in the active list`);

});

// DX-DECO1M: a million decorations. FL4's 20-bit index hands out every slot once (19 bits stopped at 524 287); the
// hash finds, moves and drops slots past 2^19; freed slots come back.
test('1 000 000 decorations: every slot once through FL4\'s 20-bit index and the hash past 2^19', () => {
  const n = 1000000;
  const scene = buildPoolScene({ decorations: n, maxAttached: 4, world: [16384, 16384] });
  assert.ok(DecorationPool.freeList instanceof Uint32Array && DecorationPool._popSlot === popFl4);
  const r = mulberry32(0xdec01);
  const seen = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    const i = DecorationPool.spawn({ x: r() * 16000, y: r() * 16000 });
    if (!(i >= 0 && !seen[i])) assert.fail(`spawn ${k}: slot ${i}`);
    seen[i] = 1;
  }
  assert.equal(DecorationPool.getActiveCount(), n);
  assert.equal(DecorationPool.spawn({ x: 1, y: 1 }) < 0, true, 'the pool is full');
  const out = new Uint32Array(256);
  const near = (x, y) => Array.from(out.subarray(0, DecorationSpatial.queryCircle(x, y, 1, out)));
  for (const slot of [524287, 524288, 999999]) {
    assert.ok(near(D.x[slot], D.y[slot]).includes(slot), `queryCircle finds slot ${slot}`);
  }
  DecorationSpatial.move(999999, 10, 10);
  assert.ok(near(10, 10).includes(999999), 'moved');
  // Free the top 1000 slots and slot 524 288; the next spawns take exactly those back.
  const freed = [524288];
  for (let i = n - 1000; i < n; i++) freed.push(i);
  for (const i of freed) assert.ok(DecorationPool.despawn(i), `despawn ${i}`);
  assert.ok(!near(10, 10).includes(999999), 'a despawned decoration leaves the hash');
  const again = [];
  for (let k = 0; k < freed.length; k++) again.push(DecorationPool.spawn({ x: 20, y: 20 }));
  assert.deepEqual(again.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), freed.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.equal(DecorationPool.spawn({ x: 1, y: 1 }) < 0, true, 'full again');
});

test('the scene refuses a decoration pool past MAX_POOL_SLOTS', () => {
  assert.throws(() => buildPoolScene({ decorations: MAX_POOL_SLOTS + 1 }), /decoration\.maxDecorations must be an integer in \[0, 1048575\]/);
});
