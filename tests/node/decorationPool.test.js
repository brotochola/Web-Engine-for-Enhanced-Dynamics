import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { DecorationSpatial } from '../../src/core/decorationSpatial.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { installAtlas } from '../helpers/atlas.mjs';

function assertApprox(actual, expected, epsilon = 0.00001) {
  assert.ok(Math.abs(actual - expected) <= epsilon, `expected ${actual} to be close to ${expected}`);
}

function setupDecorationPool(count, spatial = { cellSize: 100, gridWidth: 10, gridHeight: 10 }) {
  const previousComponentState = {};
  for (const key of Object.keys(DecorationComponent.ARRAY_SCHEMA)) {
    previousComponentState[key] = DecorationComponent[key];
  }
  previousComponentState.decorationCount = DecorationComponent.decorationCount;

  const componentBuffer = new SharedArrayBuffer(DecorationComponent.getBufferSize(count));
  DecorationComponent.initializeArrays(componentBuffer, count);
  DecorationComponent.decorationCount = count;

  // Treiber-stack free list: links buffer + [head, count] header
  const freeListBuffer = new SharedArrayBuffer(count * Uint16Array.BYTES_PER_ELEMENT);
  const freeList = new Uint16Array(freeListBuffer);

  const freeListTopBuffer = new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT);
  resetFreeList(new Int32Array(freeListTopBuffer), freeList, count, 1);

  const activeListBuffer = new SharedArrayBuffer((1 + count) * Uint16Array.BYTES_PER_ELEMENT);
  const activeListLockBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);

  const totalCells = spatial.gridWidth * spatial.gridHeight;
  const headBuf = new SharedArrayBuffer(totalCells * Uint16Array.BYTES_PER_ELEMENT);
  const nextBuf = new SharedArrayBuffer(count * Uint16Array.BYTES_PER_ELEMENT);
  const prevBuf = new SharedArrayBuffer(count * Uint16Array.BYTES_PER_ELEMENT);
  const cellOfBuf = new SharedArrayBuffer(count * Int32Array.BYTES_PER_ELEMENT);
  const lockBuf = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);

  DecorationPool.reset();
  DecorationPool.initialize(count);
  DecorationPool.initializeFreeList(freeListBuffer, freeListTopBuffer);
  DecorationPool.initializeActiveList(activeListBuffer, activeListLockBuffer);
  // Four entities that can hold four attached decorations each.
  DecorationPool.initializeAttachmentSlots(new SharedArrayBuffer(4), new SharedArrayBuffer(16 * Uint16Array.BYTES_PER_ELEMENT), 4, 4);
  DecorationSpatial.initialize(
    { head: headBuf, next: nextBuf, prev: prevBuf, cellOf: cellOfBuf, lock: lockBuf },
    { ...spatial, maxDecorations: count },
    true
  );

  return () => {
    DecorationPool.reset();
    for (const [key, value] of Object.entries(previousComponentState)) {
      DecorationComponent[key] = value;
    }
  };
}

function queryContains(out, count, index) {
  for (let i = 0; i < count; i++) {
    if (out[i] === index) return true;
  }
  return false;
}

test('DecorationPool publishes stable active-list snapshots', { concurrency: false }, () => {
  const restore = setupDecorationPool(3);
  const snapshot = new Uint16Array(3);

  try {
    const first = DecorationPool.spawn({});
    const second = DecorationPool.spawn({});

    assert.equal(DecorationPool.copyActiveSnapshot(snapshot), 2);
    assert.deepEqual(Array.from(snapshot.subarray(0, 2)), [first, second]);

    DecorationPool.despawn(first);

    assert.equal(DecorationPool.copyActiveSnapshot(snapshot), 1);
    assert.deepEqual(Array.from(snapshot.subarray(0, 1)), [second]);
  } finally {
    restore();
  }
});

test('stale Decoration facades cannot mutate recycled decoration slots', { concurrency: false }, () => {
  const restore = setupDecorationPool(1);

  try {
    const firstIndex = DecorationPool.spawn({ alpha: 0.8 });
    const staleFacade = Decoration.get(firstIndex);
    assert.equal(staleFacade.active, true);
    assertApprox(staleFacade.alpha, 0.8);

    DecorationPool.despawn(firstIndex);
    const recycledIndex = DecorationPool.spawn({ alpha: 0.4 });
    const currentFacade = Decoration.get(recycledIndex);

    assert.equal(recycledIndex, firstIndex);
    assert.equal(staleFacade.active, false);
    staleFacade.alpha = 0.1;

    assert.equal(currentFacade.active, true);
    assertApprox(currentFacade.alpha, 0.4);
    assertApprox(DecorationComponent.alpha[recycledIndex], 0.4);
  } finally {
    restore();
  }
});

test('Decoration.queryCircle finds world spawn and loses it after despawn', { concurrency: false }, () => {
  const restore = setupDecorationPool(4);
  const out = new Uint16Array(8);

  try {
    const idx = DecorationPool.spawn({ x: 150, y: 150 });
    assert.ok(idx >= 0);

    let n = Decoration.queryCircle(150, 150, 10, out);
    assert.equal(n, 1);
    assert.equal(out[0], idx);

    DecorationPool.despawn(idx);
    n = Decoration.queryCircle(150, 150, 10, out);
    assert.equal(n, 0);
  } finally {
    restore();
  }
});

test('parented decorations are not in the spatial hash', { concurrency: false }, () => {
  const restore = setupDecorationPool(4);
  const out = new Uint16Array(8);

  try {
    const idx = DecorationPool.spawn({ parent: 0, localX: 10, localY: 10, x: 200, y: 200 });
    assert.ok(idx >= 0);

    const n = Decoration.queryCircle(0, 0, 500, out);
    assert.equal(n, 0);
    assert.equal(DecorationSpatial.cellOf[idx], -1);
  } finally {
    restore();
  }
});

test('setPosition moves decoration across cells for queryCircle', { concurrency: false }, () => {
  const restore = setupDecorationPool(4);
  const out = new Uint16Array(8);

  try {
    const idx = DecorationPool.spawn({ x: 50, y: 50 });
    const deco = Decoration.get(idx);

    let n = Decoration.queryCircle(50, 50, 5, out);
    assert.equal(n, 1);
    assert.equal(out[0], idx);

    deco.setPosition(550, 550);
    assertApprox(deco.x, 550);
    assertApprox(deco.y, 550);

    n = Decoration.queryCircle(50, 50, 5, out);
    assert.equal(n, 0);

    n = Decoration.queryCircle(550, 550, 5, out);
    assert.equal(n, 1);
    assert.equal(out[0], idx);
  } finally {
    restore();
  }
});

test('queryCircle caps results to out.length', { concurrency: false }, () => {
  const restore = setupDecorationPool(8);
  const out = new Uint16Array(2);

  try {
    const a = DecorationPool.spawn({ x: 100, y: 100 });
    const b = DecorationPool.spawn({ x: 105, y: 100 });
    const c = DecorationPool.spawn({ x: 110, y: 100 });
    assert.ok(a >= 0 && b >= 0 && c >= 0);

    const n = Decoration.queryCircle(105, 100, 50, out);
    assert.equal(n, 2);
    assert.ok(queryContains(out, n, a) || queryContains(out, n, b) || queryContains(out, n, c));
  } finally {
    restore();
  }
});

test('Decoration.spawn and DecorationPool.spawn share the same pool indices', { concurrency: false }, () => {
  const restore = setupDecorationPool(4);
  try {
    const viaFacade = Decoration.spawn({ x: 10, y: 20 });
    const viaPool = DecorationPool.spawn({ x: 30, y: 40 });
    assert.ok(viaFacade >= 0);
    assert.ok(viaPool >= 0);
    assert.notEqual(viaFacade, viaPool);
    Decoration.despawn(viaFacade);
    const recycled = Decoration.spawn({ x: 1, y: 1 });
    assert.equal(recycled, viaFacade);
  } finally {
    restore();
  }
});

test('spawnMany takes one value per decoration from arrays, and reports their pool indices', { concurrency: false }, () => {
  const restore = setupDecorationPool(4);
  installAtlas({ animations: { rock: 1, grass1: 1, grass2: 1 } });
  const C = DecorationComponent;
  try {
    const out = new Int32Array(3).fill(-1);
    const spawned = Decoration.spawnMany({
      x: [10, 50, 90],
      y: new Float64Array([40, 42, 44]),
      texture: ['grass2', 'rock', 'grass2'],
      scaleX: [1, 1.5, 0.5],
      scaleY: 2,
      rotation: [0, Math.PI / 2, 0],
      alpha: [1, 0.5, 0.25],
      tint: [0xff0000, 0x00ff00, 0x0000ff],
      anchorY: 1,
      out,
    });
    assert.equal(spawned, 3, 'count defaults to the arrays’ length');
    const read = (i) => [C.x[i], C.y[i], C.textureId[i], C.scaleX[i], C.scaleY[i], C.alpha[i], C.tint[i], C.anchorY[i]];
    assert.deepEqual(read(out[0]), [10, 40, 2, 1, 2, 1, 0xff0000, 1]);
    assert.deepEqual(read(out[1]), [50, 42, 0, 1.5, 2, 0.5, 0x00ff00, 1]);
    assert.deepEqual(read(out[2]), [90, 44, 2, 0.5, 2, 0.25, 0x0000ff, 1]);
    assertApprox(C.rotS[out[1]], 1);
    assert.equal(new Set(out).size, 3);

    const more = new Int32Array(3).fill(-1);
    assert.equal(DecorationPool.spawnMany({ x: [1, 2, 3], y: [1, 2, 3], out: more }), 1, 'the pool had room for one');
    assert.ok(more[0] >= 0);
    assert.deepEqual([...more.subarray(1)], [-1, -1], 'out has only the spawned ones');
    assert.equal(DecorationPool.spawnMany({ count: 2, x: 5, y: 5 }), 0, 'and the plain path still stops at a full pool');
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
    restore();
  }
});

/** Run `fn` with console.warn collected; returns the warnings. */
function collectWarnings(fn) {
  const warnings = [];
  const warn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  try {
    fn();
  } finally {
    console.warn = warn;
  }
  return warnings;
}

test('addDecoration past maxAttachedDecorationsPerEntity returns -1 without spending a slot, and says so once', { concurrency: false }, () => {
  buildPoolScene({ decorations: 16, maxAttached: 2 });
  class Casa extends GameObject {}
  const casa = Object.create(Casa.prototype);
  casa.index = 4;
  const add = () => casa.addDecoration(null, 0, -10, 1, 1, 0);
  try {
    let refused = [];
    const warnings = collectWarnings(() => {
      assert.ok(add() >= 0);
      assert.ok(add() >= 0);
      const active = DecorationPool.getActiveCount();
      refused = [add(), add()];
      assert.equal(DecorationPool.getActiveCount(), active, 'no pool slot spent on a refused one');
    });
    assert.deepEqual(refused, [-1, -1]);
    assert.equal(DecorationPool.getAttachedCount(4), 2);
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0], /Casa\.addDecoration returned -1: entity 4 has 2 attached decorations/);
    assert.match(warnings[0], /maxAttachedDecorationsPerEntity/);
  } finally {
    DecorationPool.reset();
  }
});

// DX-GPUDECO (API 1): a spawn with a parent lists the decoration in its parent's attachment row itself (addDecoration no
// longer does it apart), so every attached decoration is in the table and despawns with its parent. Past the row it
// returns -1 with addDecoration's warning, before a pool slot is spent.
test('Decoration.spawn({ parent }) lists it in its parent\'s row; past the row -1, said once; it goes with its parent', { concurrency: false }, () => {
  buildPoolScene({ decorations: 16, maxAttached: 2, entities: 8 });
  try {
    let refused = [];
    let a = -1;
    let b = -1;
    const warnings = collectWarnings(() => {
      a = Decoration.spawn({ parent: 4, localX: 1, localY: 2 });
      b = DecorationPool.spawn({ parent: 4, localX: 3, localY: 4 });
      const active = DecorationPool.getActiveCount();
      refused = [Decoration.spawn({ parent: 4 }), Decoration.spawn({ parent: 4 })];
      assert.equal(DecorationPool.getActiveCount(), active, 'no pool slot spent on a refused one');
    });
    assert.ok(a >= 0 && b >= 0);
    assert.deepEqual(refused, [-1, -1]);
    assert.equal(DecorationPool.getAttachedCount(4), 2);
    assert.deepEqual([DecorationPool.getAttachedDecorationIndex(4, 0), DecorationPool.getAttachedDecorationIndex(4, 1)], [a, b]);
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0], /Decoration\.spawn\(\{ parent \}\) returned -1: entity 4 has 2 attached decorations/);

    // spawnMany takes what the row takes, says so, and lists each.
    DecorationPool._attachRefusedWarned = false;
    const more = collectWarnings(() => assert.equal(DecorationPool.spawnMany({ count: 5, parent: 5 }), 2));
    assert.equal(DecorationPool.getAttachedCount(5), 2);
    assert.equal(more.length, 1, more.join('\n'));
    assert.match(more[0], /Decoration\.spawnMany\(\{ parent \}\) spawned 2 of 5: entity 5 has 2 attached decorations/);
    assert.equal(collectWarnings(() => assert.equal(DecorationPool.spawnMany({ count: 3, parent: 5 }), 0)).length, 0, 'once');
    const many = [DecorationPool.getAttachedDecorationIndex(5, 0), DecorationPool.getAttachedDecorationIndex(5, 1)];
    assert.ok(many.every((i) => DecorationComponent.active[i] === 1 && DecorationComponent.parentEntityIndex[i] === 5));

    // A despawn takes it out of the row; the parent's end despawns the rest (GameObject._releaseSlotResources).
    assert.ok(Decoration.despawn(a));
    assert.equal(DecorationPool.getAttachedCount(4), 1);
    assert.equal(DecorationPool.getAttachedDecorationIndex(4, 0), b);
    DecorationPool.clearAttachedAndDespawnAll(4);
    DecorationPool.clearAttachedAndDespawnAll(5);
    assert.equal(DecorationComponent.active[b], 0, 'gone with its parent');
    assert.ok(many.every((i) => DecorationComponent.active[i] === 0), 'spawnMany\'s too');
    assert.equal(DecorationPool.getActiveCount(), 0);
  } finally {
    DecorationPool.reset();
  }
});

test('a scene asking for more than 255 attachments per entity gets 255, with a warning', () => {
  const run = (asked) => {
    const scene = { config: { decoration: { maxAttachedDecorationsPerEntity: asked } } };
    const warnings = collectWarnings(() => Scene.prototype._applyConfigDefaults.call(scene));
    return { got: scene.config.decoration.maxAttachedDecorationsPerEntity, warnings: warnings.filter((w) => w.includes('maxAttachedDecorationsPerEntity')) };
  };
  const big = run(300);
  assert.equal(big.got, 255);
  assert.equal(big.warnings.length, 1);
  assert.match(big.warnings[0], /is 300; an entity holds at most 255/);
  assert.deepEqual(run(128), { got: 128, warnings: [] });
  assert.deepEqual(run(0), { got: 1, warnings: [] });
});

// E-273: a despawn finds its row from DecorationComponent.listPos (the row plus 1). Through a churn of spawns and
// despawns the list holds exactly the live decorations and every live one's listPos points at its row; a column that
// disagrees with the list falls back to the walk.
test('the active list and listPos stay in step through a churn', { concurrency: false }, () => {
  const restore = setupDecorationPool(64);
  try {
    let seed = 0x273;
    const rnd = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 4294967296;
    };
    const live = new Set();
    const data = DecorationPool.activeDecorationsData;
    const listPos = DecorationComponent.listPos;
    for (let step = 0; step < 2000; step++) {
      if (live.size > 0 && (rnd() < 0.5 || live.size === 64)) {
        const pick = [...live][(rnd() * live.size) | 0];
        assert.equal(DecorationPool.despawn(pick), true);
        live.delete(pick);
        assert.equal(listPos[pick], 0);
      } else {
        const i = DecorationPool.spawn({});
        assert.ok(i >= 0);
        live.add(i);
      }
      const count = data[0];
      assert.equal(count, live.size);
      for (let r = 0; r < count; r++) assert.equal(listPos[data[1 + r]], r + 1, `row ${r}`);
    }
    // A stale column: the despawn walks the list and still removes the right one.
    const some = [...live][0];
    listPos[some] = 1 + data[0] + 5;
    assert.equal(DecorationPool.despawn(some), true);
    live.delete(some);
    assert.equal(data[0], live.size);
    for (let r = 0; r < data[0]; r++) assert.ok(live.has(data[1 + r]));
  } finally {
    restore();
  }
});
