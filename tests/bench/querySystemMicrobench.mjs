#!/usr/bin/env node
// L1: Query.queryActiveEntities. A thread's list of the living entities with some components (E-726, livingList.js):
// asked again in a frame, by a hoisted classes array and by a literal (E-265); in a frame with no birth or death; and in
// one where a small type had one (E-343), by the only logic worker (its lists of several types are put together from
// their types') and by any other thread (they are scans of their slots).
//
//   node tests/bench/querySystemMicrobench.mjs
//   node tests/bench/querySystemMicrobench.mjs --output tests/results/query-l1.json

import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { QuerySystem } from '../../src/core/querySystem.js';
import { GameObject } from '../../src/core/gameObject.js';
import { bindLivingLists, newLivingFrame } from '../../src/core/livingList.js';
import { checksumInts, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

const args = parseArgs();
const OUTPUT = args.output ? String(args.output) : null;
// Predator has ~16.5k entities alive (--active 2048 for a smaller game).
const ACTIVE = Number(args.active ?? 16384);
const FLASHES = 32;

const [Pose, Sprite, Flash] = [0, 1, 2].map((componentId) => Object.assign(class {}, { componentId }));

// A crowd with a sprite, and a small type (a flash: no sprite) that is born and dies.
const TYPES = [
  { entityType: 0, className: 'Crowd', componentMask: 3n, startIndex: 0, endIndex: ACTIVE, poolSize: ACTIVE },
  { entityType: 1, className: 'Flash', componentMask: 5n, startIndex: ACTIVE, endIndex: ACTIVE + FLASHES, poolSize: FLASHES },
];
const QUERIES = [[Pose], [Sprite], [Flash]];

/** @param {boolean} together LivingList.together: the only logic worker's lists */
function makeSystem(together) {
  bindLivingLists(TYPES, together);
  const system = new QuerySystem();
  system.entityMetadata = TYPES;
  for (const classes of QUERIES) system._declare(classes[0].name, system._generateQueryMask(classes));
  return system;
}

Transform.active = new Uint8Array(new SharedArrayBuffer(ACTIVE + FLASHES)).fill(1);
GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(8));

let system = makeSystem(false);
let sum = 0;

/** Every query asked once, `flashes` changed or not since the frame before. Returns the ids they hold. */
function frame(flashes) {
  if (flashes) Atomics.add(GameObject.typeListVersions, 1, 1);
  newLivingFrame();
  let held = 0;
  for (let q = 0; q < QUERIES.length; q++) held += system.queryActiveEntities(QUERIES[q]).length;
  return held;
}
const HELD = ACTIVE + FLASHES + ACTIVE + FLASHES;

const frames = (flashes) => (iters) => {
  for (let i = 0; i < iters; i++) sum += frame(flashes);
};
const cases = {
  read: timeIt('read', (iters) => {
    for (let i = 0; i < iters; i++) sum += system.queryActiveEntities(QUERIES[1]).length;
  }, { iterations: Number(args.readIters ?? 200000) }),
  readLiteral: timeIt('read_literal', (iters) => {
    for (let i = 0; i < iters; i++) sum += system.queryActiveEntities([Sprite]).length;
  }, { iterations: Number(args.readIters ?? 200000) }),
  frameUnchanged: timeIt('frame_unchanged', frames(false), { iterations: Number(args.frameIters ?? 100000) }),
  smallTypeChanged: timeIt('small_type_changed', frames(true), { iterations: Number(args.scanIters ?? 1000) }),
};
assert.equal(frame(true), HELD);
let checksum = 2166136261;
const fold = () => {
  for (const classes of QUERIES) {
    const ids = system.queryActiveEntities(classes);
    checksum = Math.imul(checksum ^ checksumInts(ids, ids.length), 16777619) >>> 0;
  }
};
fold();
system = makeSystem(true);
cases.smallTypeChangedAlone = timeIt('small_type_changed_alone', frames(true), { iterations: Number(args.scanIters ?? 1000) });
assert.equal(frame(true), HELD);
fold();
assert.ok(sum > 0);

const report = {
  feature: 'query-active-entities',
  functions: ['QuerySystem.queryActiveEntities', 'LivingList.look', 'listLive'],
  active: ACTIVE,
  checksum,
  cases,
};
if (OUTPUT) writeReport(OUTPUT, report);

if (args.campaign) {
  const { runListKernel } = await import('./entityIdWidthKernels.mjs');
  await runListKernel({
    output: args.campaignOut || 'tests/results/entity-id-width/kernel-list.json',
  });
}
