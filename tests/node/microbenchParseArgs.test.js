import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseArgs, pickNamed } from '../bench/microbenchHelpers.mjs';

// N-231: the bench tools' argument parser turned an all-digit git sha into a number, which lost its leading zero and
// named another revision (runPredatorAbab --vs 09443713 reached git as 9443713).
test('parseArgs keeps a value with a leading zero a string, and numbers numbers', () => {
  const a = parseArgs(['--vs', '09443713', '--pairs', '4', '--zero', '0', '--half', '0.5', '--neg', '-3', '--big', '12345678', '--flag']);
  assert.equal(a.vs, '09443713');
  assert.equal(a.pairs, 4);
  assert.equal(a.zero, 0);
  assert.equal(a.half, 0.5);
  assert.equal(a.neg, -3);
  assert.equal(a.big, 12345678);
  assert.equal(a.flag, true);
});

// 2026-12-11: kernelAb's --both-args "--variant wasm" was read as two flags, so both sides ran the kernel's default variant
// and the job read a tie.
test('parseArgs takes a value that starts with -- after an equals sign', () => {
  const a = parseArgs(['--both-args=--variant wasm --case bunny', '--a=09443713', '--rounds=5', '--empty=', '--last']);
  assert.equal(a['both-args'], '--variant wasm --case bunny');
  assert.equal(a.a, '09443713');
  assert.equal(a.rounds, 5);
  assert.equal(a.empty, '');
  assert.equal(a.last, true);
});

// 2026-12-19: a second --query replaced the first, so a sitting ran its scene without the first pair.
test('parseArgs keeps every --query, joined with &, and the last of any other key', () => {
  const a = parseArgs(['--query', 'parents=6000', '--query', 'children=8', '--query-a=x=1', '--query-a', 'y=2', '--pairs', '4', '--pairs', '6']);
  assert.equal(a.query, 'parents=6000&children=8');
  assert.equal(a['query-a'], 'x=1&y=2');
  assert.equal(a.pairs, 6);
  assert.equal(parseArgs(['--query', 'k=v']).query, 'k=v');
});

test('pickNamed takes what --only names, and a name nobody has is an error', () => {
  const scenes = [{ id: 'balls' }, { id: 'boids' }, { id: 'predator' }];
  const id = (s) => s.id;
  assert.deepEqual(pickNamed(scenes, undefined, id), scenes);
  assert.deepEqual(pickNamed(scenes, [], id), scenes);
  assert.deepEqual(pickNamed(scenes, 'predator, balls', id).map(id), ['balls', 'predator']);
  assert.deepEqual(pickNamed(scenes, ['boids'], id).map(id), ['boids']);
  assert.deepEqual(pickNamed(['a', 'b'], 'b'), ['b']);
  assert.throws(() => pickNamed(scenes, 'balls,boid', id), /nothing here is named boid$/);
  // `--only` with nothing after it.
  assert.throws(() => pickNamed(scenes, true, id), /named true/);
});
