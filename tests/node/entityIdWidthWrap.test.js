import test from 'node:test';
import assert from 'node:assert/strict';

import { collisionPairKey, collisionPairUnpack } from '../../src/util/utils.js';
import {
  bindEntityIdWidth,
  entityIdNone,
  maxEntitiesForWidth,
  MAX_ENTITIES_U16,
  MAX_ENTITIES_U32,
  packPair,
} from '../../src/util/entityIdWidth.js';
import { packSpatialPairStamp, packSpatialPairStamp16 } from '../reference/spatialGather.mjs';
import { Joint } from '../../src/core/joint.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { decorationNoParent } from '../../src/core/decorationPool.js';
import { resetFreeList, popU16, resetU16, popEntity, resetEntity } from '../../src/util/atomicFreeList.js';
import { popFreeIndex, pushFreeIndex } from '../helpers/freeList.mjs';
import { SharedAtomicPool } from '../../src/core/sharedAtomicPool.js';
import { computeBufferSize, createViews } from '../../src/render/renderQueueLayout.js';
import { validateSceneSharedBufferConfig } from '../../src/util/sceneSharedBuffers.js';
import { Grid } from '../../src/core/grid.js';
import { decodeBinarySaveBody, encodeBinarySaveBody } from '../../src/core/save/binarySaveCodec.js';
import {
  IDS,
  pair0,
  pair1,
  pair3Cantor,
  unpackPair0,
  unpackPair1,
  unpackPair3Cantor,
  resetFl0,
  popFl0,
  pushFl0,
  resetFl1,
  popFl1,
  pushFl1,
  resetFl2,
  popFl2,
  pushFl2,
  resetFl4,
  popFl4,
  pushFl4,
  writeNeighbor,
  readNeighbor,
  setNeighborCount,
  gridCellByteSize,
  gridGetBase,
} from '../bench/entityIdEncodings.mjs';

function makeValidationScene(totalEntityCount, entityIdWidth, extra = {}) {
  const count = totalEntityCount;
  return {
    totalEntityCount: count,
    nextComponentId: 3,
    registeredClasses: [{ class: class WrapEntity {}, startIndex: 0, count }],
    config: {
      entityIdWidth,
      worldWidth: extra.worldWidth ?? 1024,
      worldHeight: extra.worldHeight ?? 1024,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticlesPerThread: 0 },
      decoration: { maxDecorations: 0 },
      bullet: { maxBullets: 0 },
      physics: { maxJoints: 0, enabled: false },
      spatial: {
        cellSize: extra.cellSize ?? 1024,
        maxNeighbors: 0,
        maxEntitiesPerCell: 8,
        rowsPerBlock: 1,
        numberOfSpatialWorkers: 0,
      },
      lighting: { enabled: false, maxLights: 0, shadows: false },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: 8 },
      layers: {},
    },
    buffers: { componentData: {} },
    views: {},
    camera: { zoom: 1, x: 0, y: 0 },
    inputBufferSize: 1,
    keyMap: {},
    updateKeyboardBuffer() {},
  };
}

test('PAIR0 wraps 65536 onto 0; PAIR1/3 roundtrip campaign ids', () => {
  const scratch = { a: 0, b: 0 };
  assert.equal(pair0(65536, 65537), pair0(0, 1));
  assert.equal(collisionPairKey(65536, 65537), collisionPairKey(0, 1));
  collisionPairUnpack(collisionPairKey(65536, 65537), scratch);
  assert.equal(scratch.a, 0);
  assert.equal(scratch.b, 1);

  const seen1 = new Set();
  const seen3 = new Set();
  for (let i = 0; i < IDS.length; i++) {
    for (let j = 0; j < IDS.length; j++) {
      if (IDS[i] >= IDS[j]) continue;
      const minE = Math.min(IDS[i], IDS[j]);
      const maxE = Math.max(IDS[i], IDS[j]);
      const k1 = pair1(minE, maxE);
      unpackPair1(k1, scratch);
      assert.equal(scratch.a, minE);
      assert.equal(scratch.b, maxE);
      assert.equal(seen1.has(k1), false);
      seen1.add(k1);
      const k3 = pair3Cantor(minE, maxE);
      unpackPair3Cantor(k3, scratch);
      assert.equal(scratch.a, minE);
      assert.equal(scratch.b, maxE);
      assert.equal(seen3.has(k3), false);
      seen3.add(k3);
    }
  }
});

test('PAIR uniqueness: 50k pairs in the 300k range', () => {
  const seen = new Set();
  let n = 0;
  for (let a = 200000; n < 50000; a++) {
    const b = a + 17;
    if (b > 299999) break;
    const key = pair1(a, b);
    assert.equal(seen.has(key), false);
    seen.add(key);
    n++;
  }
  assert.equal(n, 50000);
  assert.equal(pair0(200000, 200017), pair0(200000 & 0xffff, 200017 & 0xffff));
});

test('FL0 local+1 wraps at pool 70000; FL1 and FL2 do not', () => {
  const n = 70000;
  const top0 = new Int32Array(new SharedArrayBuffer(8));
  const links0 = new Uint16Array(new SharedArrayBuffer(n * 2));
  resetFl0(top0, links0, n, 1);
  const first0 = popFl0(top0, links0);
  assert.notEqual(first0, n - 1, 'FL0 must not pop 69999 from a u16 link/head');

  const top1 = new Int32Array(new SharedArrayBuffer(16));
  const links1 = new Uint32Array(new SharedArrayBuffer(n * 4));
  resetFl1(top1, links1, n, 1);
  const first1 = popFl1(top1, links1);
  assert.equal(first1, n - 1);
  pushFl1(top1, links1, first1);
  assert.equal(popFl1(top1, links1), n - 1);

  const idx2 = new Int32Array(new SharedArrayBuffer(8));
  const tag2 = new Int32Array(new SharedArrayBuffer(4));
  const links2 = new Uint32Array(new SharedArrayBuffer(n * 4));
  resetFl2(idx2, tag2, links2, n, 1);
  const first2 = popFl2(idx2, tag2, links2);
  assert.equal(first2, n - 1);
  pushFl2(idx2, tag2, links2, first2);
  assert.equal(popFl2(idx2, tag2, links2), n - 1);
});

test('FL1 pop/push/batch-equivalent at 300000', () => {
  const n = 300000;
  const top = new Int32Array(new SharedArrayBuffer(16));
  const links = new Uint32Array(new SharedArrayBuffer(n * 4));
  resetFl1(top, links, n, 1);
  const got = [];
  for (let i = 0; i < 5; i++) got.push(popFl1(top, links));
  assert.deepEqual(got, [299999, 299998, 299997, 299996, 299995]);
  for (let i = got.length - 1; i >= 0; i--) pushFl1(top, links, got[i]);
  assert.equal(popFl1(top, links), got[0]);
});

test('production u32 free list (FL4) pops 499999', () => {
  const n = 500000;
  const top = new Int32Array(new SharedArrayBuffer(16));
  const links = new Uint32Array(new SharedArrayBuffer(n * 4));
  resetFreeList(top, links, n, 1);
  const first = popFreeIndex(top, links);
  assert.equal(first, 499999);
  pushFreeIndex(top, links, first);
  assert.equal(popFreeIndex(top, links), 499999);
});

test('FL4 19+13 pops 499999 and does not alias', () => {
  const n = 500000;
  const top = new Int32Array(new SharedArrayBuffer(8));
  const links = new Uint32Array(new SharedArrayBuffer(n * 4));
  resetFl4(top, links, n, 1);
  const first = popFl4(top, links);
  assert.equal(first, 499999);
  pushFl4(top, links, first);
  assert.equal(popFl4(top, links), 499999);
});

test('GRID0 truncates id 70000; GRID1 stores it', () => {
  const mec = 4;
  const cell0 = new ArrayBuffer(gridCellByteSize(mec, 2));
  const counts0 = new Uint8Array(cell0);
  const ents0 = new Uint16Array(cell0);
  counts0[0] = 1;
  ents0[gridGetBase(0, gridCellByteSize(mec, 2), 2)] = 70000;
  assert.equal(ents0[gridGetBase(0, gridCellByteSize(mec, 2), 2)], 4464);

  const cell1 = new ArrayBuffer(gridCellByteSize(mec, 4));
  const counts1 = new Uint8Array(cell1);
  const ents1 = new Uint32Array(cell1);
  counts1[0] = 1;
  ents1[gridGetBase(0, gridCellByteSize(mec, 4), 4)] = 70000;
  assert.equal(ents1[gridGetBase(0, gridCellByteSize(mec, 4), 4)], 70000);
});

test('NBR0 truncates neighbor 70000; NBR1 keeps it', () => {
  const stride = 4;
  const u16 = new Uint16Array(stride);
  setNeighborCount(u16, stride, 0, 1);
  writeNeighbor(u16, stride, 0, 0, 70000);
  assert.equal(readNeighbor(u16, stride, 0, 0), 4464);

  const u32 = new Uint32Array(stride);
  setNeighborCount(u32, stride, 0, 1);
  writeNeighbor(u32, stride, 0, 0, 70000);
  assert.equal(readNeighbor(u32, stride, 0, 0), 70000);
});

test('query snapshot Uint16 wraps 70000; Uint32 does not', () => {
  const snap16 = new Uint16Array(4);
  snap16[0] = 1;
  snap16[1] = 70000;
  assert.equal(snap16[1], 4464);
  const snap32 = new Uint32Array(4);
  snap32[0] = 1;
  snap32[1] = 70000;
  assert.equal(snap32[1], 70000);
});

test('production Grid u16 truncates addEntityToCell(70000)', () => {
  Grid.reset();
  Grid.initialize(
    {
      gridBuffer: new SharedArrayBuffer(4 + 8 * 2),
      neighborBuffer: new SharedArrayBuffer((1 + 4) * 2),
    },
    { cellSize: 64, gridWidth: 1, gridHeight: 1, maxEntitiesPerCell: 8, maxNeighbors: 4 },
  );
  assert.equal(Grid.addEntityToCell(0, 70000), true);
  assert.equal(Grid.getCellEntity(0, 0), 4464);
  Grid.setNeighbor(0, 0, 70000);
  assert.equal(Grid.getNeighbor(0, 0), 4464);
  Grid.reset();
});

test('joint-style u16 pack aliases entityB 65536 to 0', () => {
  const entityA = 10;
  const entityB = 65536;
  const packed = (entityA << 16) | (entityB & 0xffff);
  assert.equal(packed >>> 16, 10);
  assert.equal(packed & 0xffff, 0);
  const wide = pair1(entityA, entityB);
  const out = { a: 0, b: 0 };
  unpackPair1(wide, out);
  assert.equal(out.a, 10);
  assert.equal(out.b, 65536);
});

test('validateSceneSharedBufferConfig: past 65535 only with entityIdWidth 32, up to 1 048 575', () => {
  assert.throws(
    () => validateSceneSharedBufferConfig(makeValidationScene(65536, 16)),
    /totalEntityCount must be an integer in \[0, 65535\]/,
  );
  assert.throws(
    () => validateSceneSharedBufferConfig(makeValidationScene(300000, 16)),
    /totalEntityCount must be an integer in \[0, 65535\]/,
  );
  assert.doesNotThrow(() => validateSceneSharedBufferConfig(makeValidationScene(300000, 32)));
  assert.doesNotThrow(() => validateSceneSharedBufferConfig(makeValidationScene(500000, 32)));
  // DX-ENT1M: 2^20 - 1, FL4's index and the spatial stamp's id bits (500 000 before).
  assert.doesNotThrow(() => validateSceneSharedBufferConfig(makeValidationScene(1048575, 32)));
  assert.throws(
    () => validateSceneSharedBufferConfig(makeValidationScene(1048576, 32)),
    /totalEntityCount must be an integer in \[0, 1048575\]/,
  );
  assert.equal(maxEntitiesForWidth(16), MAX_ENTITIES_U16);
  assert.equal(maxEntitiesForWidth(32), MAX_ENTITIES_U32);
  assert.equal(MAX_ENTITIES_U32, 1048575);
});

test('save codec stores the entity indices as u32 (70000 survives)', () => {
  const body = encodeBinarySaveBody({
    sceneName: 'Wrap',
    engineVersion: '0.0.0-test',
    camera: null,
    sun: null,
    entities: [{ typeName: 'WrapEntity', indices: Uint32Array.of(70000), components: [] }],
    joints: [],
  });
  const decoded = decodeBinarySaveBody(body);
  assert.equal(decoded.entities[0].indices[0], 70000);
});

test('packed joint leftover aliases; width 32 two-column stores 65536', () => {
  const packed = (10 << 16) | (65536 & 0xffff);
  assert.equal(packed & 0xffff, 0);

  bindEntityIdWidth(32);
  try {
    Joint.reset();
    const maxJoints = 4;
    const entityCount = 70000;
    const sab = new SharedArrayBuffer(Joint.getBufferSize(maxJoints, entityCount));
    Joint.initializeArrays(sab, maxJoints, entityCount);
    const freeListSab = new SharedArrayBuffer(maxJoints * 2);
    const freeListTopSab = new SharedArrayBuffer(8);
    resetFreeList(new Int32Array(freeListTopSab), new Uint16Array(freeListSab), maxJoints, 1);
    Joint.initialize(maxJoints);
    Joint.initializeFreeList(freeListSab, freeListTopSab);
    const idx = Joint.addDistance({ entityA: 10, entityB: 65536, length: 8 });
    assert.ok(idx >= 0);
    assert.equal(Joint.getEntityA(idx), 10);
    assert.equal(Joint.getEntityB(idx), 65536);
    assert.equal(Joint.hasBetween(10, 65536), true);
  } finally {
    Joint.reset();
    bindEntityIdWidth(16);
  }
});

test('decoration parent leftover: width 32 keeps parent 70000', () => {
  bindEntityIdWidth(32);
  try {
    const sab = new SharedArrayBuffer(DecorationComponent.getBufferSize(4));
    DecorationComponent.initializeArrays(sab, 4);
    DecorationComponent.parentEntityIndex[0] = 70000;
    assert.equal(DecorationComponent.parentEntityIndex[0], 70000);
    assert.equal(entityIdNone, 0xffffffff);
    assert.notEqual(decorationNoParent(), 0xffff);
  } finally {
    bindEntityIdWidth(16);
  }
});

test('fixture entity leftover: width 32 keeps entity 70000', () => {
  bindEntityIdWidth(32);
  try {
    ColliderFixture.reset();
    const n = 4;
    const entities = 70001;
    const sab = new SharedArrayBuffer(ColliderFixture.getBufferSize(n, entities));
    ColliderFixture.initializeArrays(sab, n, entities);
    ColliderFixture.entity[0] = 70000;
    assert.equal(ColliderFixture.entity[0], 70000);
  } finally {
    ColliderFixture.reset();
    bindEntityIdWidth(16);
  }
});

test('the pair key follows the bound width', () => {
  bindEntityIdWidth(16);
  assert.equal(collisionPairKey(1, 2), pair0(1, 2));
  bindEntityIdWidth(32);
  try {
    const key = collisionPairKey(65536, 65537);
    const out = { a: 0, b: 0 };
    collisionPairUnpack(key, out);
    assert.equal(out.a, 65536);
    assert.equal(out.b, 65537);
    assert.notEqual(key, pair0(0, 1));
    assert.equal(key, pair3Cantor(65536, 65537));
  } finally {
    bindEntityIdWidth(16);
  }
});

test('spatial stamp 16 aliases 1 and 65537; the 20-bit stamp does not, nor 1 and 524 289', () => {
  assert.equal(packSpatialPairStamp16(5, 1), packSpatialPairStamp16(5, 65537));
  assert.notEqual(packSpatialPairStamp(5, 1), packSpatialPairStamp(5, 65537));
  assert.equal(packSpatialPairStamp(5, 299999) & 0x7ffff, 299999);
  // DX-ENT1M: 19 id bits aliased ids 2^19 apart; 20 tell every id up to 1 048 575 apart.
  assert.notEqual(packSpatialPairStamp(5, 1), packSpatialPairStamp(5, 524289));
  assert.equal(packSpatialPairStamp(5, 1048575) & 0xfffff, 1048575);
  assert.equal(packSpatialPairStamp(4095, 1048575), -1, 'the last frame and id: every bit set, an int32');
  assert.notEqual(packSpatialPairStamp(5, 1), packSpatialPairStamp(6, 1));

  function visits(pack, entityA, entityB, marker) {
    const stamped = pack(5, entityA);
    if (marker[0] === stamped) return false;
    marker[0] = stamped;
    return entityB === 7;
  }
  const oldMarker = new Uint32Array(1);
  assert.equal(visits(packSpatialPairStamp16, 1, 7, oldMarker), true);
  assert.equal(visits(packSpatialPairStamp16, 65537, 7, oldMarker), false);
  const neu = new Uint32Array(1);
  assert.equal(visits(packSpatialPairStamp, 1, 7, neu), true);
  assert.equal(visits(packSpatialPairStamp, 65537, 7, neu), true);
});

test('render queue has no entityIndex column', () => {
  // Uint32 widen measured headed bunny preRender 11.924 → 13.106 ms (+9.9%). Column removed: no reader in the tick.
  const n = 4;
  const sab = new SharedArrayBuffer(computeBufferSize(n));
  const views = createViews(sab, n);
  assert.equal(views.entityIndex, undefined);
});

test('width 32 slot pool stays Uint16 Treiber; entity popEntity is FL4', () => {
  bindEntityIdWidth(32);
  try {
    class SlotPool extends SharedAtomicPool {}
    SlotPool.poolName = 'SlotPoolHotpath';
    SlotPool.initialize(4);
    const links = new SharedArrayBuffer(4 * 2);
    const top = new SharedArrayBuffer(8);
    SlotPool.initializeFreeList(links, top);
    SlotPool.resetFreeListInterleaved(1);
    assert.ok(SlotPool.freeList instanceof Uint16Array);
    assert.equal(SlotPool.acquireIndex(), 3);
    assert.equal(popU16(SlotPool.freeListTop, SlotPool.freeList), 2);

    const n = 300000;
    const etop = new Int32Array(new SharedArrayBuffer(16));
    const elinks = new Uint32Array(new SharedArrayBuffer(n * 4));
    resetEntity(etop, elinks, n, 1);
    assert.equal(popEntity(etop, elinks), 299999);
    resetU16(new Int32Array(new SharedArrayBuffer(8)), new Uint16Array(new SharedArrayBuffer(8)), 4, 1);
  } finally {
    bindEntityIdWidth(16);
  }
});

// E-10 / E-26: at 16 bits a pair's key is an int32 (JS << is 32-bit signed), never a double, and the sign bit is used.
test('at 16-bit ids packPair keeps every key an int32, negative ones included', () => {
  bindEntityIdWidth(16);
  let sawNegative = false;
  for (const [a, b] of [[0, 1], [65535, 65535], [1, 65535], [65535, 0], [32768, 32768]]) {
    const k = packPair(a, b);
    assert.ok(Number.isInteger(k) && k >= -2147483648 && k <= 2147483647, `packPair(${a}, ${b}) = ${k} is not an int32`);
    if (k < 0) sawNegative = true;
  }
  assert.ok(sawNegative, 'no key used the sign bit');
});
