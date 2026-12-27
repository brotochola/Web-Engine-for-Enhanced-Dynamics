// What GitHub's deoptScenes task reads of V8's logs (tests/bench/ci/deoptScenes.mjs): the places of the engine a worker keeps
// leaving its optimized code at, and in which scenes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { deoptTable } from '../bench/ci/collect.mjs';
import { deoptPlaces, sceneDeopts } from '../bench/ci/deoptScenes.mjs';

const at = (ms, where, reason) => `code-deopt,${ms * 1000},128,0x7ff600001000,-1,3210,deopt-eager,<http://127.0.0.1:4173${where}>,${reason}`;
const CALL = 'Insufficient type feedback for call';
const LIST = '/src/box2d/box2dMovedBodies.js:189:5';

test('the places one worker left, how often, and how often in the measured window', () => {
  const log = [
    'v8-version,16,0,1,2,0',
    at(100, LIST, CALL), at(200, LIST, CALL), at(300, LIST, 'wrong map'),
    at(400, '/src/util/eventRing.js:120:3', 'prepare for on stack replacement (OSR)'),
    at(500, '/demos/boidsScene/boid.js:10:3', CALL),
    at(9000, LIST, CALL),
  ].join('\n');
  assert.deepEqual([...deoptPlaces(log, { from: 7e6, to: 12e6 })], [[`${LIST} | ${CALL}`, [3, 1]], [`${LIST} | wrong map`, [1, 0]]]);
});

test('a scene lists what one worker did often enough: five workers once each is five start-ups', () => {
  const worker = (...rows) => new Map(rows);
  const rows = sceneDeopts([
    worker([`${LIST} | ${CALL}`, [4, 0]], ['/src/a.js:1:1 | overflow', [1, 0]]),
    worker([`${LIST} | ${CALL}`, [9, 7]], ['/src/a.js:1:1 | overflow', [1, 0]]),
    worker(['/src/a.js:1:1 | overflow', [2, 0]]),
  ], 3, (where) => `the line at ${where}`);
  assert.deepEqual(rows, [{ where: LIST, reason: CALL, line: `the line at ${LIST}`, most: 9, late: 7, workers: 2 }]);
});

test('one table of every job: a place once, with all its scenes, the most common first', () => {
  const row = (where, most) => ({ where, reason: CALL, line: 'x', most, late: 0, workers: 1 });
  const table = deoptTable([
    { rows: [{ scene: 'balls', deopts: [row('/src/a.js:1:1', 30), row(LIST, 4)] }, { scene: 'broken', error: 'exit 1' }] },
    { rows: [{ scene: 'boids', deopts: [row(LIST, 5)] }] },
  ]);
  assert.deepEqual(table.map((r) => [r.where, r.most, r.scenes]), [[LIST, 5, ['balls', 'boids']], ['/src/a.js:1:1', 30, ['balls']]]);
});

test('the jobs that plan a request and join its results check out tests/bench/ci alone: they import nothing from outside it', () => {
  const ci = path.resolve(import.meta.dirname, '../bench/ci');
  const seen = new Set();
  const outside = [];
  const follow = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (path.dirname(file) !== ci) return outside.push(path.relative(ci, file));
    for (const [, spec] of fs.readFileSync(file, 'utf8').matchAll(/^import [^;]*?from '(\.[^']+)';/gm)) follow(path.resolve(ci, spec));
  };
  for (const job of ['plan.mjs', 'collect.mjs']) follow(path.join(ci, job));
  assert.deepEqual(outside, []);
});
