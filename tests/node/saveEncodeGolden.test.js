import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { collectSerializableEntities } from '../../src/core/save/entitySaveSnapshot.js';
import { encodeBinarySaveBody, decodeBinarySaveBody } from '../../src/core/save/binarySaveCodec.js';
import { savePopulation } from '../bench/saveEncodeMicrobench.mjs';
import { entityTable, tableField } from '../helpers/saveTable.mjs';

// The bytes a fixed population saves to: a change that means to keep the format must keep them.
// E-539 (format 6) saves the entities by columns, one table per type: the 24 entities' body went from 55 388 bytes
// (format 5: every value an f64 behind its field's name, entity by entity) to 16 988; size and hash re-taken. N-303
// CR-33 (format 9) dropped META's layout hint nothing read: 16 988 -> 16 982; size and hash re-taken. E-353:
// RigidBody.speed left ARRAY_SCHEMA (Box2D's state channel, derived, not saved): 16 982 -> 16 822; size and hash re-taken.
// DX-GPUANIM: SpriteRenderer.animationStart and animationRate, each sprite's animation clock (a load goes on from the saved
// sim time, so the anchor keeps its meaning): 16 822 -> 17 206; size and hash re-taken. DX-GPUANIM phase 2:
// SpriteRenderer.animationEndSeen, the play whose end onAnimationEnd told: 17 206 -> 17 398; size and hash re-taken.
// DX-ONEPATH decision 2 (format 10): SpriteRenderer.spritesheetId and animationState u16: 17 398 -> 17 462; size and hash
// re-taken. SpriteRenderer.animationFrame left ARRAY_SCHEMA (nothing wrote it since DX-GPUANIM; getAnimationFrame reads
// the clock): 17 462 -> 17 302; size and hash re-taken. DX-KINEMATIC: RigidBody.kinematic (a kinematic body loads as
// one): 17 302 -> 17 398; size and hash re-taken. DX-WORLD3D 1a: Transform.z and localZ (height above
// the floor, saved as x and y are): 17 398 -> 17 718; size and hash re-taken. N-664: Transform.isItOnScreen and
// SpriteRenderer.isItOnScreen left ARRAY_SCHEMA (no thread wrote them): 17 718 -> 17 462; size and hash re-taken.

function payloadOf(entities) {
  return {
    sceneName: 'Golden',
    engineVersion: '0',
    camera: null,
    sun: null,
    entities,
    joints: [],
  };
}

test('a fixed population saves to the same bytes as before', () => {
  const entities = collectSerializableEntities(savePopulation(24, 0x5a7e));
  const bytes = encodeBinarySaveBody(payloadOf(entities));
  assert.equal(bytes.length, 17462);
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '42b3471bcb226c6daef2c39f2cdbbab33bb61c7677d8e882000057def0e7de70',
  );
});

test('more distinct names than the name cache holds still round-trip', () => {
  const fields = {};
  for (let i = 0; i < 5000; i++) fields[`field${i}`] = Float64Array.of(i * 0.5, i * 0.25);
  const entities = [entityTable('Wide', [3, 4], { Wide: { fingerprint: 7, fields } })];
  const back = decodeBinarySaveBody(encodeBinarySaveBody(payloadOf(entities)));
  assert.equal(back.entities.length, 1);
  assert.deepEqual([...back.entities[0].indices], [3, 4]);
  assert.equal(back.entities[0].components[0].fingerprint, 7);
  for (let i = 0; i < 5000; i++) {
    assert.deepEqual([...tableField(back.entities[0], 'Wide', `field${i}`)], [i * 0.5, i * 0.25]);
  }
});
