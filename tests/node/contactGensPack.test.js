import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BOX2D_CONTACT_KIND, begin, createContactWorker, end, publishContactEvent } from '../bench/contactFlowHarness.mjs';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** Engine store after Hyp 6: two uint32 maps, never BigInt, never Float64. */
function setGens(genAMap, genBMap, key, genA, genB) {
  genAMap.set(key, genA >>> 0);
  genBMap.set(key, genB >>> 0);
}

function gensMatch(genAMap, genBMap, key, genA, genB) {
  const storedA = genAMap.get(key);
  if (storedA === undefined) return false;
  return storedA === (genA >>> 0) && genBMap.get(key) === (genB >>> 0);
}

test('two uint32 maps roundtrip gen pairs without BigInt', () => {
  const genA = new Map();
  const genB = new Map();
  const pairs = [
    [0, 0],
    [1, 2],
    [0xffffffff, 0],
    [0, 0xffffffff],
    [0xabcddcba, 0x12345678],
  ];
  for (let i = 0; i < pairs.length; i++) {
    const [a, b] = pairs[i];
    const key = i + 1;
    setGens(genA, genB, key, a, b);
    assert.equal(gensMatch(genA, genB, key, a, b), true);
    assert.equal(gensMatch(genA, genB, key, a, b ^ 1), false);
  }
});

test('two uint32 maps distinguish swapped gens', () => {
  const genA = new Map();
  const genB = new Map();
  setGens(genA, genB, 7, 3, 9);
  assert.equal(gensMatch(genA, genB, 7, 9, 3), false);
  assert.equal(gensMatch(genA, genB, 7, 3, 9), true);
});

test('logicWorker contact gens are two uint32 columns, not BigInt or packed floats, over the whole uint32 range', async () => {
  const log = [];
  const { worker, gen } = await createContactWorker({ n: 4, workerIndex: 0, totalWorkers: 1, log });
  // Body generations past 2^31 (negative as the int32 the ring carries): stored as uint32, they match again.
  gen[1] = 0xfffffffe | 0;
  gen[2] = 0x80000001 | 0;
  begin(1, 2, gen);
  worker.processCollisionCallbacks();
  assert.deepEqual(log.sort(), ['enter 1 2', 'enter 2 1']);
  log.length = 0;
  // Box2D's order of the two bodies may change: the gens are read as (min, max).
  end(2, 1, gen);
  worker.processCollisionCallbacks();
  assert.deepEqual(log.sort(), ['exit 1 2', 'exit 2 1']);
  // Swapped gens are another pair's: no exit.
  begin(1, 2, gen);
  worker.processCollisionCallbacks();
  log.length = 0;
  publishContactEvent(BOX2D_CONTACT_KIND.CONTACT_END, 1, 2, gen[2], gen[1]);
  worker.processCollisionCallbacks();
  assert.deepEqual(log, []);
  for (const column of [worker._pairGenMin, worker._pairGenMax]) assert.equal(column.constructor, Uint32Array);
});

test('ContactDrainStressScene bodies use CollisionListener', () => {
  const scene = fs.readFileSync(
    path.join(root, 'tests/bench/stressScenes/contactDrainStressScene.js'),
    'utf8'
  );
  const body = fs.readFileSync(
    path.join(root, 'tests/bench/stressScenes/contactDrain/contactDrainBody.js'),
    'utf8'
  );
  assert.match(scene, /seed:/);
  assert.match(scene, /ContactDrainBody/);
  assert.match(body, /CollisionListener/);
  assert.match(body, /onCollisionEnter/);
  assert.match(body, /onCollisionStay/);
  assert.match(body, /onCollisionExit/);
});
