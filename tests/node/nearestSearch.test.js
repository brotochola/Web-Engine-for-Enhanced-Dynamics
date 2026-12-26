import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import { NeighborAggregates } from '../../src/core/neighborAggregates.js';
import { resolveNeighborAggregates } from '../../src/util/neighborAggregatesSpec.js';
import { NearestSearch } from '../../src/workers/nearestSearch.js';
import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';

// E-724: `nearest.reach` finds the nearest of a type apart from the neighbour list. What it writes is what looking at every
// entity of the type gives: the search alone on crowds, edges and places out of the world, then in the real SpatialWorker.

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** The squared distances (float32) of the `count` nearest to `e` of the living in [lo, lo + span), nearest first. */
function nearestByAll(e, { poses, active, colliderActive }, lo, span, count, reach) {
  const found = [];
  for (let j = lo; j < lo + span; j++) {
    if (j === e || !active[j] || !colliderActive[j]) continue;
    const dx = poses[j * 4] - poses[e * 4];
    const dy = poses[j * 4 + 1] - poses[e * 4 + 1];
    const dSq = Math.fround(dx * dx + dy * dy);
    if (dSq < reach * reach) found.push({ j, dSq });
  }
  return found.sort((a, b) => a.dSq - b.dSq).slice(0, count);
}

function sameRow(e, out, expected, label) {
  assert.equal(out.nearestCount[e], expected.length, `${label}: how many`);
  const base = e * out.nearestSlots;
  const seen = new Set();
  expected.forEach(({ dSq }, k) => {
    assert.equal(out.nearestDistanceSq[base + k], dSq, `${label}: distance ${k}`);
    seen.add(out.nearestIndex[base + k]);
  });
  assert.equal(seen.size, expected.length, `${label}: nobody twice`);
  // Of two at one distance either may come first: the last may be another at the same distance.
  const names = new Set(expected.map(({ j }) => j));
  const lastSq = expected.length > 0 ? expected[expected.length - 1].dSq : 0;
  for (let k = 0; k < expected.length; k++) {
    if (out.nearestDistanceSq[base + k] !== lastSq) assert.ok(names.has(out.nearestIndex[base + k]), `${label}: who ${k}`);
  }
}

test('the nearest within a reach are those that looking at everybody finds', () => {
  class Red {}
  class Blue {
    static neighborAggregates = { nearest: { ofType: Red, count: 5, reach: 260 } };
  }
  class Lone {
    static neighborAggregates = { nearest: { ofType: Lone, reach: 90 } };
  }
  class Any {
    static neighborAggregates = { nearest: { count: 16, reach: 140 } };
  }
  const regs = [
    { class: Red, startIndex: 0, count: 700 },
    { class: Blue, startIndex: 700, count: 500 },
    { class: Lone, startIndex: 1200, count: 200 },
    { class: Any, startIndex: 1400, count: 60 },
  ];
  const n = 1460;
  const spec = resolveNeighborAggregates(regs);
  const classOf = new Uint8Array(n);
  spec.classes.forEach((c, k) => classOf.fill(k + 1, c.startIndex, c.endIndex));
  const owned = Uint16Array.from({ length: n }, (_, i) => i);
  for (const [seed, width, height, spread] of [[1, 3000, 2000, 1], [2, 900, 900, 1], [3, 60000, 40000, 0.03], [4, 120, 90, 1]]) {
    const random = lcg(seed);
    const world = {
      owned, ownedCount: n, classOf, interval: 1, life: new Uint16Array(n), poses: new Float32Array(n * 4),
      active: Uint8Array.from({ length: n }, () => (random() < 0.9 ? 1 : 0)), colliderActive: Uint8Array.from({ length: n }, () => (random() < 0.95 ? 1 : 0)),
    };
    for (let i = 0; i < n; i++) {
      // A twentieth out of the world, some on one spot.
      const out = random() < 0.05 ? 1.4 : 1;
      world.poses[i * 4] = random() < 0.04 ? width / 2 : (random() * out - (out - 1) / 2) * width * spread;
      world.poses[i * 4 + 1] = random() < 0.04 ? height / 2 : (random() * out - (out - 1) / 2) * height * spread;
    }
    world.poses[5 * 4] = NaN;
    const out = { nearestSlots: spec.nearestSlots, nearestIndex: new Int32Array(n * 16), nearestDistanceSq: new Float32Array(n * 16), nearestCount: new Uint16Array(n) };
    new NearestSearch(spec, n, width, height).run(world, out);
    let found = 0;
    for (const [c, lo, span] of [[spec.classes[0], 0, 700], [spec.classes[1], 1200, 200], [spec.classes[2], 0, n]]) {
      for (let e = c.startIndex; e < c.endIndex; e++) {
        if (!world.active[e]) continue;
        const expected = nearestByAll(e, world, lo, span, c.nearK, c.nearReach);
        sameRow(e, out, expected, `world ${seed}, entity ${e}`);
        found += expected.length;
      }
    }
    assert.ok(found > 300, `world ${seed}: ${found} found`);
  }
});

const REACHES = (c) => ({
  Civilian: { separation: { ofType: c.Soldier, floor: 10 }, nearest: { ofType: c.Soldier, count: 4, reach: 330 } },
  Soldier: { nearest: { ofType: c.Civilian, reach: 420 } },
});

for (const workers of [1, 3]) {
  test(`the spatial worker writes them for the entities it owns, with a visualRange or without (${workers})`, async () => {
    const k = await setupSpatialKernel({ n: 3000, workers, types: 'predator', aggregates: REACHES, still: true, spatial: { neighborTickInterval: 1 } });
    for (let f = 0; f < 6; f++) k.frame();
    const [civilian, soldier] = ['Civilian', 'Soldier'].map((name) => k.aggregates.classes.find((t) => t.name === name));
    assert.equal(civilian.flags, 1, 'the publish does the separation alone');
    const world = { poses: k.workers[0].entityPosData, active: Transform.active, colliderActive: Collider.active };
    let bare = 0;
    let found = 0;
    const check = (label) => {
      for (const [who, whom] of [[civilian, soldier], [soldier, civilian]]) {
        for (let e = who.startIndex; e < who.endIndex; e++) {
          if (!Transform.active[e] || !Collider.active[e]) continue;
          const expected = nearestByAll(e, world, whom.startIndex, whom.endIndex - whom.startIndex, who.nearK, who.nearReach);
          sameRow(e, NeighborAggregates, expected, `${label}, entity ${e}`);
          found += expected.length;
          if (Collider.visualRange[e] === 0 && expected.length > 0) bare++;
        }
      }
    };
    check('all with a list');
    // Without a visualRange there is no list, and the nearest stand.
    for (let e = civilian.startIndex; e < civilian.endIndex; e++) Collider.visualRange[e] = 0;
    for (let f = 0; f < 3; f++) k.frame();
    check('no list');
    assert.ok(found > 500 && bare > 50, `${found} found, ${bare} with no list`);
    assert.equal(Grid.getNeighborCount(civilian.startIndex), 0);
  });
}

test('each entity is searched once in neighborTickInterval frames, and a new one at once', async () => {
  const k = await setupSpatialKernel({ n: 2000, workers: 1, types: 'predator', aggregates: REACHES, spatial: { neighborTickInterval: 5 } });
  for (let f = 0; f < 6; f++) k.frame();
  const { _nearest: nearest, _slotLife: life } = k.workers[0];
  const times = new Map();
  const frame = () => {
    k.frame();
    return nearest.askers.flatMap((a) => Array.from(a.list.subarray(0, a.due)));
  };
  for (let f = 0; f < 5; f++) for (const e of frame()) times.set(e, (times.get(e) ?? 0) + 1);
  assert.ok(times.size > 500);
  assert.deepEqual([...new Set(times.values())], [1]);
  const next = new Set(frame());
  const waits = [...times.keys()].find((e) => !next.has(e) && e % 5 !== [...next][0] % 5 && (e + 4) % 5 !== [...next][0] % 5);
  life[waits]++;
  assert.ok(frame().includes(waits), 'its slot is another\'s: it does not wait');
});

test('nearest.reach has to be a distance over 0', () => {
  class Red {}
  for (const reach of [0, -4, NaN, Infinity, '80']) {
    class Blue {
      static neighborAggregates = { nearest: { ofType: Red, reach } };
    }
    assert.throws(() => resolveNeighborAggregates([{ class: Red, startIndex: 0, count: 4 }, { class: Blue, startIndex: 4, count: 4 }]), /nearest\.reach must be/);
  }
});
