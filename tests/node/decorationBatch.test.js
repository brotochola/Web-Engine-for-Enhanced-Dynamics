// E-650 step 3: spawnMany, despawnMany and an entity's attached decorations go as batches (their slots popped in one go,
// each lock taken once a chunk). Two runs of the same random game on fresh pools, one through the one-by-one calls
// (spawn, despawn, each attached one despawned alone) and one through the batches, must leave the pool bit-identical:
// the columns, the active list and its rows, the free list, the grid's links, the list header and the change ring's
// records. Both slot widths; chunks past 1 024; the pool running out mid-batch; ids not live, repeated and out of range.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationPool, decorationNoParent } from '../../src/core/decorationPool.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationSpatial } from '../../src/core/decorationSpatial.js';
import { seededRandom } from '../../src/util/utils.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
/** atomicFreeList.js's FL4 head: the index in its low 20 bits. */
const FL4_INDEX_MASK = (1 << 20) - 1;
import { buildPoolScene } from '../helpers/poolScene.mjs';

const D = DecorationComponent;
const PARENTS = 16;
const COLUMNS = ['x', 'y', 'scaleX', 'scaleY', 'rotC', 'rotS', 'alpha', 'tint', 'anchorX', 'anchorY', 'textureId', 'sway',
  'swayAmplitude', 'parentEntityIndex', 'localX', 'localY', 'active', 'generation', 'listPos', 'innerZ', 'sortOffsetY'];

function snapshot(scene) {
  const b = scene.buffers;
  const out = {};
  for (const c of COLUMNS) if (D[c]) out[c] = Array.from(D[c]);
  out.list = Array.from(DecorationPool.activeDecorationsData);
  out.header = Array.from(DecorationPool._activeListLock);
  out.ring = Array.from(DecorationPool._listRing);
  // The free list as its chain from the head (the head word's tag counts CAS operations: a batch pop is one).
  const wide = DecorationPool.maxCount > 65535;
  const mask = wide ? FL4_INDEX_MASK : 0xffff;
  const chain = [];
  for (let at = DecorationPool.freeListTop[0] & mask; at !== 0; at = (DecorationPool.freeList[at - 1] >>> 0) & mask) chain.push(at - 1);
  out.free = chain;
  out.freeCount = DecorationPool.getFreeCount();
  for (const k of ['head', 'next', 'prev', 'cellOf']) out[k] = Array.from(DecorationSpatial[k]);
  out.attachedCount = Array.from(new Int32Array(b.attachedDecorationCount.byteLength ? b.attachedDecorationCount : new SharedArrayBuffer(4)));
  return out;
}

/** A random game: bursts of spawns (some attached, some off the world), random victims, parents that go. */
function play(scene, batch, seed, n) {
  globalThis.rng = seededRandom(seed);
  const rnd = mulberry32(seed);
  const live = [];
  const spawnBurst = (count) => {
    const attached = rnd() < 0.3;
    const p = (rnd() * PARENTS) | 0;
    const config = attached
      ? { count, parent: p, localX: { min: -30, max: 30 }, localY: -5, sway: rnd() < 0.5 }
      : { count, x: { min: -200, max: 8200 }, y: { min: -200, max: 6200 }, sway: rnd() < 0.5, alpha: { min: 0.2, max: 1 } };
    let made = 0;
    // DX-GPUDECO: an attached burst stops where its parent's attachment row is full (the spawns list them there); a
    // spawn that returns -1 has said why (a full pool or a full row).
    if (batch) made = DecorationPool.spawnMany(config);
    else for (let k = 0; k < count; k++) { if (DecorationPool.spawn(config) < 0) break; made++; }
    // The slots it took are the list's last `made` rows.
    const data = DecorationPool.activeDecorationsData;
    for (let k = data[0] - made; k < data[0]; k++) live.push(data[1 + k]);
    if (attached) assert.ok(DecorationPool.getAttachedCount(p) <= 64, 'no more than its row');
  };
  const ids = new Int32Array(4096);
  for (let round = 0; round < 40; round++) {
    spawnBurst(1 + ((rnd() * (rnd() < 0.2 ? 2500 : 60)) | 0));
    // Victims, with a repeat, a dead one and one out of range among them.
    let m = (rnd() * Math.min(live.length, 1500)) | 0;
    for (let k = 0; k < m; k++) {
      const at = (rnd() * live.length) | 0;
      ids[k] = live[at];
      live[at] = live[live.length - 1];
      live.pop();
    }
    if (m > 2) {
      ids[m++] = ids[0];
      ids[m++] = -3;
      ids[m++] = n + 5;
    }
    let gone = 0;
    if (batch) gone = (round & 1) ? DecorationPool.despawnMany(ids, m) : Decoration.despawnMany(ids.subarray(0, m));
    else for (let k = 0; k < m; k++) if (ids[k] >= 0 && ids[k] < n && DecorationPool.despawn(ids[k])) gone++;
    // A parent goes: its decorations despawn together.
    if (rnd() < 0.3) {
      const p = (rnd() * PARENTS) | 0;
      DecorationPool.clearAttachedAndDespawnAll(p);
    }
    for (let k = live.length - 1; k >= 0; k--) if (D.active[live[k]] === 0) live.splice(k, 1);
    void gone;
  }
}

/** The one-by-one attached despawn, as clearAttachedAndDespawnAll did before E-650 step 3. */
function clearAttachedOneByOne(p) {
  const countArr = DecorationPool._attachedDecorationCount;
  const idxArr = DecorationPool._attachedDecorationIndices;
  const maxA = DecorationPool._maxAttachedPerEntity;
  const row = p * maxA;
  const c = countArr[p];
  countArr[p] = 0;
  // DX-GPUDECO: a parent no more (the parents epoch, as the batch moves it).
  if (c > 0) DecorationPool._countParentsChange();
  for (let k = 0; k < c; k++) {
    const d = idxArr[row + k];
    idxArr[row + k] = 0;
    D.parentEntityIndex[d] = decorationNoParent();
    DecorationPool._despawnDecorationCore(d, true);
  }
}

for (const n of [6000, 70000]) {
  test(`${n} slots: the batches leave the pool as the one-by-one calls do, bit for bit`, () => {
    const warn = console.warn;
    const warned = [];
    console.warn = (m) => warned.push(m);
    try {
      const a = buildPoolScene({ decorations: n, maxAttached: 64, entities: PARENTS, world: [8000, 6000] });
      const batched = DecorationPool.clearAttachedAndDespawnAll;
      DecorationPool.clearAttachedAndDespawnAll = clearAttachedOneByOne;
      try {
        play(a, false, 0x650 + n, n);
      } finally {
        DecorationPool.clearAttachedAndDespawnAll = batched;
      }
      const want = snapshot(a);
      const warnsOne = warned.length;
      const b = buildPoolScene({ decorations: n, maxAttached: 64, entities: PARENTS, world: [8000, 6000] });
      play(b, true, 0x650 + n, n);
      const got = snapshot(b);
      assert.ok(want.list[0] > 0, 'decorations left');
      for (const k of Object.keys(want)) assert.deepEqual(got[k], want[k], `${k}`);
      assert.equal(warned.length - warnsOne, warnsOne, 'the same pool-full warnings');
    } finally {
      console.warn = warn;
    }
  });
}

test('spawnMany fills the pool in chunks and stops where it runs out; despawnMany skips what is not live', () => {
  const warn = console.warn;
  const warned = [];
  console.warn = (m) => warned.push(m);
  try {
    buildPoolScene({ decorations: 3000, world: [4000, 3000] });
    globalThis.rng = seededRandom(1);
    assert.equal(DecorationPool.spawnMany({ count: 5000, x: { min: 0, max: 4000 }, y: { min: 0, max: 3000 } }), 3000);
    assert.equal(warned.filter((m) => /No free slots/.test(m)).length, 1, 'one warning');
    assert.equal(DecorationPool.activeDecorationsData[0], 3000);
    const all = Array.from(DecorationPool.activeDecorationsData.subarray(1, 3001));
    assert.equal(DecorationPool.despawnMany([all[0], all[0], -1, 3000, NaN]), 1, 'one live id, the rest skipped');
    assert.equal(DecorationPool.despawnMany(all, 0), 0);
    assert.equal(Decoration.despawnMany(all), 2999);
    assert.equal(DecorationPool.activeDecorationsData[0], 0);
    assert.equal(DecorationPool.getFreeCount(), 3000, 'every slot back');
    for (let c = 0; c < DecorationSpatial.totalCells; c++) assert.equal(DecorationSpatial.head[c], DecorationSpatial.empty);
  } finally {
    console.warn = warn;
  }
});
