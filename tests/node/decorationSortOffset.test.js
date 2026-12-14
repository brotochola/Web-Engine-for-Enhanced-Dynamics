// DX-DECOSORT: a decoration's sortOffsetY moves the y it sorts at, not the y it is drawn or culled at. A house in
// Conurbano-weed is one entity whose wall is attached pieces, each sorted at its column's base. Where a decoration sorts
// (its y plus sortOffsetY, or its parent's key plus sortOffsetY and innerZ) is the GPU path's merge
// (decorationStreamMerge.test.js); here, the API keeps the value.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { GameObject } from '../../src/core/gameObject.js';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const D = DecorationComponent;

test('spawn, spawnMany, addDecoration and the facade keep sortOffsetY; it is 0 by default', () => {
  buildPoolScene({ decorations: 64, maxAttached: 4 });
  const plain = DecorationPool.spawn({ x: 10, y: 20 });
  assert.equal(D.sortOffsetY[plain], 0);
  const world = Decoration.spawn({ x: 10, y: 20, sortOffsetY: 12.5 });
  assert.equal(D.sortOffsetY[world], 12.5);
  const kid = DecorationPool.spawn({ parent: 3, localY: -300, sortOffsetY: 300 });
  assert.equal(D.sortOffsetY[kid], 300);
  assert.equal(D.y[kid], 0, 'an attached decoration still waits for its parent to place it');

  // spawnMany: one value for all of them, or one per decoration.
  const each = new Int32Array(3).fill(-1);
  assert.equal(Decoration.spawnMany({ x: [1, 2, 3], y: [4, 5, 6], sortOffsetY: [5, -5, 0.5], out: each }), 3);
  assert.deepEqual([...each].map((i) => D.sortOffsetY[i]), [5, -5, 0.5]);
  const same = new Int32Array(2).fill(-1);
  assert.equal(Decoration.spawnMany({ x: [1, 2], y: [1, 2], sortOffsetY: 7, out: same }), 2);
  assert.deepEqual([...same].map((i) => D.sortOffsetY[i]), [7, 7]);

  // addDecoration hands its extra fields to spawn.
  const piece = GameObject.prototype.addDecoration.call({ index: 5 }, null, 0, -300, 1, 1, 0, { sortOffsetY: 300 });
  assert.ok(piece >= 0);
  assert.equal(D.sortOffsetY[piece], 300);
  assert.equal(D.localY[piece], -300);
  assert.equal(DecorationPool.getAttachedCount(5), 1);

  // The facade reads and writes it; one kept past a despawn leaves the slot's next decoration alone.
  const facade = Decoration.get(world);
  assert.equal(facade.sortOffsetY, 12.5);
  facade.sortOffsetY = -9;
  assert.equal(D.sortOffsetY[world], -9);
  Decoration.despawn(world);
  assert.equal(facade.sortOffsetY, 0);
  const next = DecorationPool.spawn({ x: 1, y: 1 });
  assert.equal(next, world, 'the free list hands the slot back');
  facade.sortOffsetY = 99;
  assert.equal(D.sortOffsetY[next], 0);
});
