#!/usr/bin/env node
// Kernel: the SAB spawn ring's push, drain and merge into the active list.
//
//   node tests/bench/spawnCommandRingMicrobench.mjs
//   pnpm bench:micro:spawn-ring

import assert from 'node:assert/strict';

import { mergeSortedIntoActiveList } from '../../src/util/gameObjectActiveState.js';
import {
  createSpawnCommandRingSab,
  bindSpawnCommandRing,
  tryPushSpawn,
  drainSpawnCommands,
} from '../../src/util/spawnCommandRing.js';
import { parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

const args = parseArgs();
const OUTPUT = args.output ? String(args.output) : null;
const N = Number(args.n ?? 2048);

const sab = createSpawnCommandRingSab(N);
bindSpawnCommandRing(sab);
const incoming = new Uint16Array(N);
const list = new Uint16Array(1 + N);
const mergeScratch = new Uint16Array(1 + N);

let checksum = 0;

function ringPushDrainMerge(iters) {
  for (let r = 0; r < iters; r++) {
    let k = 0;
    let xor = 0;
    for (let i = 0; i < N; i++) {
      if (!tryPushSpawn(1, i, i, i)) throw new Error('ring overflow');
    }
    drainSpawnCommands((_kind, _typeId, entityIndex) => {
      incoming[k++] = entityIndex;
      xor ^= entityIndex;
    });
    mergeSortedIntoActiveList(list, incoming, k, mergeScratch);
    checksum += xor + (list[0] | 0);
  }
}

ringPushDrainMerge(1);
assert.ok(checksum !== 0);

const cases = {
  ringPushDrainMerge: timeIt('ring_push_drain_merge', ringPushDrainMerge, {
    iterations: Number(args.iters ?? 40),
  }),
};

const report = {
  feature: 'spawn-command-ring',
  n: N,
  checksum,
  cases,
};
if (OUTPUT) writeReport(OUTPUT, report);
console.log(
  `ring push, drain, merge of ${N}: ${cases.ringPushDrainMerge.opsPerSec.toFixed(0)} ops/s (checksum ${checksum})`,
);

bindSpawnCommandRing(null);
