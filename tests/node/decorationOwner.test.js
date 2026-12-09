import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildPoolScene } from '../helpers/poolScene.mjs';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { GBUF_FOOT_NONE, writeGbufWords } from '../../src/render/gbufWord.js';

// N-273: a decoration can name the entity it is part of (a house's walls and roofs). Its rows then carry that entity's
// G-buffer id, so the light pass takes its pixels as the entity's and the entity's own shadow volume leaves them lit.
// N-505: on keyed frames (all of them) a decoration row's key is its pool slot past the entities (E-188).

test('N-273: spawn and spawnMany keep the owner (an entity index or a GameObject), and a reused slot drops it', () => {
  buildPoolScene({ decorations: 8 });
  const D = DecorationComponent;
  const wall = DecorationPool.spawn({ x: 1, y: 2, owner: 5 });
  assert.equal(D.owner[wall], 6, 'entity 5, kept as 6');
  const byObject = DecorationPool.spawn({ x: 1, y: 2, owner: { index: 0 } });
  assert.equal(D.owner[byObject], 1, 'a GameObject gives its index');
  const loose = DecorationPool.spawn({ x: 1, y: 2 });
  assert.equal(D.owner[loose], 0, 'no owner');
  assert.ok(DecorationPool.despawn(wall));
  const next = DecorationPool.spawn({ x: 3, y: 3 });
  assert.equal(next, wall, 'the test needs the slot back');
  assert.equal(D.owner[next], 0, 'the slot does not keep the last owner');

  const out = new Int32Array(3);
  assert.equal(DecorationPool.spawnMany({ x: [1, 2, 3], y: 0, owner: 7, out }), 3);
  assert.deepEqual([...out].map((i) => D.owner[i]), [8, 8, 8], 'one owner for them all');
  buildPoolScene({ decorations: 8 });
  assert.equal(DecorationPool.spawnMany({ x: [1, 2, 3], y: 0, owner: [2, null, 4], out }), 3);
  assert.deepEqual([...out].map((i) => D.owner[i]), [3, 0, 5], 'one owner each');
});

test('N-273, N-505: a keyed decoration row with an owner carries the owner\'s id alone; one without, or past the entities, none', () => {
  const entities = 70000;
  const flags = new Uint8Array(entities).fill(63);
  const selfShadow = new Uint8Array(entities).fill(3);
  const owner = new Uint32Array([0, 1, 65536, 70001, 9]);
  // Rows: an entity's sprite (flag bits on its key), decorations 0 to 4 (keys past the entities, one marked changed),
  // a key past the decorations (a LiquidFun particle's) and none.
  const keys = new Uint32Array([3 | 0x80000000, entities, entities + 1, (entities + 2) | 0x80000000, entities + 3,
    entities + 4, entities + 5, 0xffffffff]);
  const out = new Float32Array(keys.length * 3);
  writeGbufWords(out, keys.length, null, keys, entities, flags, selfShadow, null, owner);
  const words = [];
  const feet = [];
  for (let k = 0; k < keys.length; k++) {
    words.push(out[3 * k]);
    feet.push(out[3 * k + 2]);
  }
  const sprite = 4 + 63 * 65536 + 3 * 4194304;
  // Decoration 0 has none; 1 is entity 0's; 2 entity 65535's, id 1 past the wrap; 3 past the entities; 4 entity 8's.
  assert.deepEqual(words, [sprite, 0, 1, 1, 0, 9, 0, 0], 'the owner\'s id ((entity % 65535) + 1), no flags');
  // Every row on its own foot in the words: an owned decoration's is its painter's, its row's depth foot code.
  assert.deepEqual(feet, new Array(keys.length).fill(GBUF_FOOT_NONE));
  writeGbufWords(out, keys.length, null, keys, entities, flags, selfShadow, null, null);
  assert.equal(out[3 * 2], 0, 'without the column a decoration is no entity');
});
