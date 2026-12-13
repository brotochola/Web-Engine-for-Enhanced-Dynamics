#!/usr/bin/env node
// L1: QuerySystem publish + skip-if-unchanged + bitset AND scan (Wave F); publish_small_type_changed: one small
// type's list changed before each publish (E-343).
//
//   node tests/bench/querySystemMicrobench.mjs
//   node tests/bench/querySystemMicrobench.mjs --output tests/results/query-l1.json

import assert from 'node:assert/strict';

import {
  QuerySystem,
  calculateQueryResultsSABSize,
} from '../../src/core/querySystem.js';
import { GameObject } from '../../src/core/gameObject.js';
import { checksumInts, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

const args = parseArgs();
const OUTPUT = args.output ? String(args.output) : null;
// Predator publishes ~16.5k actives (2048 was the old default; --active 2048 for that regime).
const ACTIVE = Number(args.active ?? 16384);

class CompA {}
CompA.componentId = 0;
class CompB {}
CompB.componentId = 1;

class TypeA {}
class TypeB {}

// Per-type active lists live in a SharedArrayBuffer in the engine, like the snapshots.
function makeActiveList(ids) {
  const view = new Uint16Array(new SharedArrayBuffer(2 * (1 + ids.length)));
  view[0] = ids.length;
  view.set(ids, 1);
  return view;
}

const typeAIds = [];
const typeBIds = [];
for (let i = 0; i < ACTIVE; i++) {
  if ((i & 1) === 0) typeAIds.push(i);
  else typeBIds.push(i);
}
TypeA._activeList = makeActiveList(typeAIds);
TypeB._activeList = makeActiveList(typeBIds);

const querySystem = new QuerySystem();
querySystem.entityMetadata = [
  {
    entityType: 0,
    className: 'TypeA',
    entityClass: TypeA,
    componentMask: 3n,
    startIndex: 0,
    endIndex: ACTIVE,
    poolSize: ACTIVE,
  },
  {
    entityType: 1,
    className: 'TypeB',
    entityClass: TypeB,
    componentMask: 1n,
    startIndex: ACTIVE,
    endIndex: ACTIVE * 2,
    poolSize: ACTIVE,
  },
];
querySystem.precomputedQueries = [
  { name: 'CompA+CompB', queryMask: 3n, typeMask: 1n, resultOffset: 0 },
  { name: 'CompA', queryMask: 1n, typeMask: 3n, resultOffset: 0 },
];
querySystem.queryEntityCapacity = ACTIVE * 2;
querySystem.queryResultsSAB = new SharedArrayBuffer(
  calculateQueryResultsSABSize(querySystem.precomputedQueries.length, querySystem.queryEntityCapacity)
);
querySystem._initializeQueryResultViews();
GameObject.activeEntitiesData = new Uint16Array([0]);

querySystem.publishPrecomputedActiveQueries(1);
const publishedCount = Atomics.load(querySystem.queryResultViews[0].header, 1);
assert.equal(publishedCount, typeAIds.length);

querySystem.publishPrecomputedActiveQueries(2);
assert.equal(Atomics.load(querySystem.queryResultViews[0].header, 1), typeAIds.length);

function bitsetFromIds(ids, words) {
  words.fill(0);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    words[id >>> 5] |= 1 << (id & 31);
  }
}

const wordsA = new Uint32Array((ACTIVE + 31) >> 5);
const wordsB = new Uint32Array((ACTIVE + 31) >> 5);
bitsetFromIds(typeAIds, wordsA);
bitsetFromIds(typeAIds.concat(typeBIds), wordsB);

function andBitsToBuffer(a, b, out) {
  let n = 0;
  for (let w = 0; w < a.length; w++) {
    let bits = a[w] & b[w];
    const base = w << 5;
    while (bits) {
      const idx = 31 - Math.clz32(bits & -bits);
      out[n++] = base + idx;
      bits &= bits - 1;
    }
  }
  return n;
}

const bitOut = new Uint16Array(ACTIVE);
assert.equal(andBitsToBuffer(wordsA, wordsB, bitOut), typeAIds.length);

let lastCount = publishedCount;
function publishOrSkip(frame, force) {
  const count = TypeA._activeList[0];
  if (!force && count === lastCount) return 0;
  querySystem.publishPrecomputedActiveQueries(frame);
  lastCount = count;
  return 1;
}

assert.equal(publishOrSkip(3, false), 0);
assert.equal(publishOrSkip(4, true), 1);

// E-343: Predator's shape for a population change: one small type (a Flash: no sprite) spawns or despawns, every
// other type stays. Its own system: a crowd type (the sprite and transform queries), the Flash type (the flash and
// transform queries); each publish follows one change of the Flash type's list (its version moves, as
// GameObject._typeListChanged moves it). The shipped publish recopies every query, the crowd's sprite query too.
class Crowd {}
class Flash {}
const FLASH = 32;
const churn = new QuerySystem();
{
  const crowdIds = [];
  for (let i = 0; i < ACTIVE; i++) crowdIds.push(i);
  const flashIds = [];
  for (let i = 0; i < FLASH; i++) flashIds.push(ACTIVE + i);
  Crowd._activeList = makeActiveList(crowdIds);
  Flash._activeList = makeActiveList(flashIds);
  churn.entityMetadata = [
    { entityType: 0, className: 'Crowd', entityClass: Crowd, componentMask: 3n, startIndex: 0, endIndex: ACTIVE, poolSize: ACTIVE },
    { entityType: 1, className: 'Flash', entityClass: Flash, componentMask: 5n, startIndex: ACTIVE, endIndex: ACTIVE + FLASH, poolSize: FLASH },
  ];
  churn.precomputedQueries = [
    { name: 'Transform', queryMask: 1n, typeMask: 3n, resultOffset: 0 },
    { name: 'SpriteRenderer', queryMask: 2n, typeMask: 1n, resultOffset: 0 },
    { name: 'FlashComponent', queryMask: 4n, typeMask: 2n, resultOffset: 0 },
  ];
  churn.queryEntityCapacity = ACTIVE + FLASH;
  churn.queryResultsSAB = new SharedArrayBuffer(
    calculateQueryResultsSABSize(churn.precomputedQueries.length, churn.queryEntityCapacity)
  );
  churn._initializeQueryResultViews();
}
const churnVersions = new Int32Array(new SharedArrayBuffer(4 * 2));

/** One Flash list change, then the publish. Returns the elements the queries now hold (the copy the readers see). */
function publishAfterFlashChange(frame) {
  Atomics.add(churnVersions, 1, 1);
  churn.publishPrecomputedActiveQueries(frame);
  let held = 0;
  for (const view of churn.queryResultViews) held += Atomics.load(view.header, 1);
  return held;
}

const cases = {
  publishSmallTypeChanged: (() => {
    const saved = GameObject.typeListVersions;
    GameObject.typeListVersions = churnVersions;
    try {
      assert.equal(publishAfterFlashChange(1), ACTIVE + FLASH + ACTIVE + FLASH);
      return timeIt('publish_small_type_changed', (iters) => {
        for (let i = 0; i < iters; i++) publishAfterFlashChange(i);
      }, { iterations: Number(args.publishIters ?? 800) });
    } finally {
      GameObject.typeListVersions = saved;
    }
  })(),
  publish: timeIt('publish_precomputed', (iters) => {
    for (let i = 0; i < iters; i++) querySystem.publishPrecomputedActiveQueries(i);
  }, { iterations: Number(args.publishIters ?? 800) }),
  skipPublish: timeIt('skip_unchanged', (iters) => {
    lastCount = TypeA._activeList[0];
    for (let i = 0; i < iters; i++) publishOrSkip(i, false);
  }, { iterations: Number(args.skipIters ?? 8000) }),
  bitsetAnd: timeIt('bitset_and_scan', (iters) => {
    for (let i = 0; i < iters; i++) andBitsToBuffer(wordsA, wordsB, bitOut);
  }, { iterations: Number(args.bitIters ?? 4000) }),
};

// Published ids of every query, in order: what readers of the snapshot see.
let checksum = 2166136261;
for (const view of querySystem.queryResultViews) {
  const snap = view.snapshots[Atomics.load(view.header, 0)];
  const count = Atomics.load(view.header, 1);
  checksum = Math.imul(checksum ^ checksumInts(snap.subarray(1, 1 + count), count), 16777619) >>> 0;
}

const report = {
  feature: 'query-system-publish',
  functions: ['QuerySystem.publishPrecomputedActiveQueries', 'copyActiveMatchesToBuffer', 'copyTypeActiveListToBuffer'],
  active: ACTIVE,
  publishedCount,
  checksum,
  cases,
};
if (OUTPUT) writeReport(OUTPUT, report);
void CompA;
void CompB;

if (args.campaign) {
  const { runListKernel } = await import('./entityIdWidthKernels.mjs');
  await runListKernel({
    output: args.campaignOut || 'tests/results/entity-id-width/kernel-list.json',
  });
}
