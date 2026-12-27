// DX-GPUDECO, contract C3: two words of the decoration pool's list header that pre-render reads for the parents list.
// - PARENTS_EPOCH (word 8) moves each time an entity's attached count goes from 0 to 1 or drops to 0 (the entities that
//   have attached decorations changed), and only then: pre-render builds its list of the parents again when it moves.
// - ATTACHED_REACH (word 9) is the largest |local| plus own reach of any attached decoration since the last despawnAll,
//   raised at spawn and when the local, size, anchor, offset or shear changes: a parent's cull grows by it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Decoration } from '../../src/core/decoration.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { DECORATION_ATTACHED_REACH, DECORATION_PARENTS_EPOCH } from '../../src/core/decorationSpatial.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

/** A texture 200 x 600 px (bigAtlas animation 0), for the decorations' own reach. */
function withTree(fn) {
  installAtlas({ animations: { tree: 1 }, frames: { tree: { w: 200, h: 600 } } });
  try {
    return fn();
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
  }
}

test('C3: the words are 8 and 9 of the 16-word list header', () => {
  assert.equal(DECORATION_PARENTS_EPOCH, 8);
  assert.equal(DECORATION_ATTACHED_REACH, 9);
  const scene = buildPoolScene({ decorations: 64, maxAttached: 4, entities: 16 });
  assert.equal(scene.buffers.activeDecorationsLock.byteLength, 64);
  assert.equal(DecorationPool.parentsEpoch(), 0);
  assert.equal(DecorationPool.attachedReach(), 0);
});

test('C3: the parents epoch moves when an entity gets its first attached decoration or loses its last, and only then', () => {
  buildPoolScene({ decorations: 64, maxAttached: 4, entities: 16 });
  const header = DecorationPool._activeListLock;
  const epoch = () => DecorationPool.parentsEpoch();
  assert.equal(epoch(), header[DECORATION_PARENTS_EPOCH]);
  const e0 = epoch();

  assert.ok(DecorationPool.pushAttached(3, 10));
  assert.equal(epoch(), e0 + 1, '0 -> 1: a new parent');
  assert.ok(DecorationPool.pushAttached(3, 11));
  assert.ok(DecorationPool.pushAttached(3, 12));
  assert.equal(epoch(), e0 + 1, '1 -> 2 -> 3: the same parents');
  assert.ok(DecorationPool.pushAttached(5, 13));
  assert.equal(epoch(), e0 + 2, 'a second parent');

  DecorationPool.removeAttached(3, 11);
  DecorationPool.removeAttached(3, 10);
  assert.equal(epoch(), e0 + 2, '3 -> 1: still a parent');
  DecorationPool.removeAttached(3, 40);
  assert.equal(epoch(), e0 + 2, 'one it does not hold: nothing');
  DecorationPool.removeAttached(3, 12);
  assert.equal(DecorationPool.getAttachedCount(3), 0);
  assert.equal(epoch(), e0 + 3, '1 -> 0: a parent no more');

  DecorationPool.clearAttachedAndDespawnAll(7);
  assert.equal(epoch(), e0 + 3, 'an entity with none: nothing');
  DecorationPool.clearAttachedAndDespawnAll(5);
  assert.equal(epoch(), e0 + 4, 'its decorations gone with it');

  assert.ok(DecorationPool.pushAttached(9, 14));
  const before = epoch();
  DecorationPool.despawnAll();
  assert.ok(epoch() > before, 'despawnAll: no parent left');
  assert.equal(DecorationPool.getAttachedCount(9), 0);
});

test('C3: the attached reach is the largest |local| plus own reach of an attached decoration, raised and never lowered', () =>
  withTree(() => {
    buildPoolScene({ decorations: 64, maxAttached: 4, entities: 16 });
    // Anchored at its foot, scale 1: its own reach is its frame's far corner, sqrt(100² + 600²), up to a whole px.
    const own = Math.ceil(Math.sqrt(100 * 100 + 600 * 600));
    const world = Decoration.spawn({ x: 100, y: 100, texture: 'tree' });
    assert.ok(world >= 0);
    Decoration.setScale(world, 50);
    assert.equal(DecorationPool.attachedReach(), 0, 'a world-owned decoration leaves it');

    const branch = Decoration.spawn({ parent: 2, localX: 30, localY: -40, texture: 'tree' });
    assert.ok(branch >= 0);
    assert.equal(DecorationPool.attachedReach(), Math.ceil(50 + own), 'spawned: |local| plus its own');
    assert.equal(DecorationPool._activeListLock[DECORATION_ATTACHED_REACH], DecorationPool.attachedReach());

    Decoration.setLocalPosition(branch, 300, -400);
    assert.equal(DecorationPool.attachedReach(), Math.ceil(500 + own), 'a farther local raises it (statics)');
    Decoration.get(branch).localX = 600;
    assert.equal(DecorationPool.attachedReach(), Math.ceil(Math.sqrt(600 * 600 + 400 * 400) + own), '(the facade)');
    Decoration.setLocalX(branch, 0);
    Decoration.setLocalY(branch, 0);
    assert.equal(DecorationPool.attachedReach(), Math.ceil(Math.sqrt(600 * 600 + 400 * 400) + own), 'a nearer one never lowers it');
    const reached = DecorationPool.attachedReach();
    Decoration.get(branch).scaleY = 3; // 1 800 px tall from its foot
    assert.equal(DecorationPool.attachedReach(), Math.max(reached, Math.ceil(Math.sqrt(100 * 100 + 1800 * 1800))), 'its size raises it too');
    Decoration.setSkew(branch, 1, 0);
    assert.equal(DecorationPool.attachedReach(), Math.ceil(Math.sqrt(1900 * 1900 + 1800 * 1800)), 'and its shear');

    DecorationPool.despawnAll();
    assert.equal(DecorationPool.attachedReach(), 0, 'despawnAll: no attached decoration, no reach');
  }));

test('C3: an attached decoration whose texture size is not known here reaches its local', () => {
  buildPoolScene({ decorations: 64, maxAttached: 4, entities: 16 });
  const dot = Decoration.spawn({ parent: 4, localX: 3000, localY: 4000 });
  assert.ok(dot >= 0);
  assert.equal(DecorationPool.decorationReach(dot), -1);
  assert.equal(DecorationPool.attachedReach(), 5000);
});
