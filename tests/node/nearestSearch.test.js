import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import { NeighborAggregates } from '../../src/core/neighborAggregates.js';
import { resolveNeighborAggregates } from '../../src/util/neighborAggregatesSpec.js';
import { NearestSearch } from '../../src/workers/nearestSearch.js';
import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';
import { setActiveList } from '../bench/workerHarness.mjs';

// E-724: `nearest` of an entity whose neighbour list was cut at maxNeighbors is searched apart. What it says is what looking at
// every entity of the type within its visualRange says: the search alone on crowds, edges and places out of the world, then in
// the real SpatialWorker.

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** The `count` nearest to `e` of the living in [lo, lo + span) that its range reaches, nearest first. */
function nearestByAll(e, { poses, active, colliderActive, spriteActive, range }, lo, span, count) {
  const found = [];
  for (let j = lo; j < lo + span; j++) {
    if (j === e || !active[j] || !(colliderActive[j] || spriteActive[j])) continue;
    const dx = poses[j * 4] - poses[e * 4];
    const dy = poses[j * 4 + 1] - poses[e * 4 + 1];
    const reach = range[e] + poses[j * 4 + 2];
    if (dx * dx + dy * dy < reach * reach) found.push({ j, dSq: Math.fround(dx * dx + dy * dy) });
  }
  return found.sort((a, b) => a.dSq - b.dSq).slice(0, count);
}

function sameRow(e, out, expected, label) {
  assert.equal(out.nearestCount[e], expected.length, `${label}: how many`);
  const base = e * out.nearestSlots;
  const names = new Set(expected.map(({ j }) => j));
  const lastSq = expected.length > 0 ? expected[expected.length - 1].dSq : 0;
  const seen = new Set();
  expected.forEach(({ dSq }, k) => {
    const got = out.nearestDistanceSq[base + k];
    assert.equal(got, dSq, `${label}: distance ${k}`);
    seen.add(out.nearestIndex[base + k]);
    // Of two at one distance either may come first: the last may be another at the same distance.
    if (got !== lastSq) assert.ok(names.has(out.nearestIndex[base + k]), `${label}: who ${k}`);
  });
  assert.equal(seen.size, expected.length, `${label}: nobody twice`);
}

test('the nearest of those whose list was cut are those that looking at everybody in range finds', () => {
  class Red {}
  class Blue {
    static neighborAggregates = { nearest: { ofType: Red, count: 5 } };
  }
  class Lone {
    static neighborAggregates = { separation: {}, nearest: { ofType: Lone } };
  }
  class Any {
    static neighborAggregates = { nearest: { count: 16 } };
  }
  const n = 1460;
  const spec = resolveNeighborAggregates([
    { class: Red, startIndex: 0, count: 700 },
    { class: Blue, startIndex: 700, count: 500 },
    { class: Lone, startIndex: 1200, count: 200 },
    { class: Any, startIndex: 1400, count: 60 },
  ]);
  const wanted = [[spec.classes[0], 0, 700], [spec.classes[1], 1200, 200], [spec.classes[2], 0, n]];
  for (const [seed, width, height, spread] of [[1, 3000, 2000, 1], [2, 900, 900, 1], [3, 60000, 40000, 0.03], [4, 120, 90, 1], [5, 30000, 12, 0.1]]) {
    const random = lcg(seed);
    const flags = (share) => Uint8Array.from({ length: n }, () => (random() < share ? 1 : 0));
    const classOf = new Uint8Array(n);
    spec.classes.forEach((c, k) => classOf.fill(k + 1, c.startIndex, c.endIndex));
    const world = {
      classOf, active: flags(0.9), colliderActive: flags(0.9), spriteActive: flags(0.5), life: new Uint16Array(n), poses: new Float32Array(n * 4),
      // Each its own, some none, one that sees the whole world.
      range: Float32Array.from({ length: n }, (_, i) => (i === 700 ? 90000 : random() < 0.05 ? 0 : 20 + random() * 280)), refreshPose() {},
    };
    for (let i = 0; i < n; i++) {
      // A twentieth out of the world, some on one spot.
      const out = random() < 0.05 ? 1.4 : 1;
      world.poses[i * 4] = random() < 0.04 ? width / 2 : (random() * out - (out - 1) / 2) * width * spread;
      world.poses[i * 4 + 1] = random() < 0.04 ? height / 2 : (random() * out - (out - 1) / 2) * height * spread;
      world.poses[i * 4 + 2] = random() < 0.02 ? 60 : random() * 9;
    }
    world.poses[5 * 4] = NaN;
    const out = {
      nearestSlots: spec.nearestSlots, nearestIndex: new Int32Array(n * 16), nearestDistanceSq: new Float32Array(n * 16), nearestCount: new Uint16Array(n).fill(77),
    };
    const cutOf = flags(0.7);
    const rebuilt = Uint16Array.from({ length: n }, (_, i) => n - 1 - i).filter((i) => world.active[i]);
    const before = classOf.slice();
    const search = new NearestSearch(spec, n, width, height);
    const cut = rebuilt.filter((e) => cutOf[e] && e >= 700);
    assert.equal(search.take(rebuilt, rebuilt.length, cutOf, classOf), cut.length);
    for (const e of cut) assert.equal(classOf[e], spec.classes[before[e] - 1].cutConfig, 'the publish leaves its nearest alone');
    search.run(world, out);
    assert.deepEqual(classOf, before, 'its class byte is back');
    let found = 0;
    for (const [c, lo, span] of wanted) {
      for (let e = c.startIndex; e < c.endIndex; e++) {
        if (!world.active[e] || !cutOf[e]) {
          assert.equal(out.nearestCount[e], 77, 'whoever was not asked for is not touched');
          continue;
        }
        const expected = nearestByAll(e, world, lo, span, c.nearK);
        sameRow(e, out, expected, `world ${seed}, entity ${e}`);
        found += expected.length;
      }
    }
    assert.ok(found > 300, `world ${seed}: ${found} found`);
  }
});

const NEAREST = (c) => ({
  Civilian: { separation: { ofType: c.Soldier, floor: 10 }, nearest: { ofType: c.Soldier, count: 4 } },
  Soldier: { nearest: { ofType: c.Civilian } },
});

/** The real workers over a crowd, with lists of `maxNeighbors`; `check` holds the rows of those cut to looking at everybody. */
async function crowd({ workers = 1, maxNeighbors, neighborTickInterval = 1, still = true }) {
  const k = await setupSpatialKernel({ n: 3000, workers, types: 'predator', aggregates: NEAREST, still, spatial: { neighborTickInterval, maxNeighbors } });
  const [civilian, soldier] = ['Civilian', 'Soldier'].map((name) => k.aggregates.classes.find((t) => t.name === name));
  const world = {
    poses: k.workers[0].entityPosData, active: Transform.active, colliderActive: Collider.active, spriteActive: SpriteRenderer.active, range: Collider.visualRange,
  };
  const check = (label) => {
    let found = 0;
    let cut = 0;
    for (const [who, whom] of [[civilian, soldier], [soldier, civilian]]) {
      for (let e = who.startIndex; e < who.endIndex; e++) {
        if (!Transform.active[e] || !(Collider.visualRange[e] > 0)) continue;
        if (!k.workers.some((w) => w._neighborCandidateTruncated[e] !== 0)) continue;
        const expected = nearestByAll(e, world, whom.startIndex, whom.endIndex - whom.startIndex, who.nearK);
        sameRow(e, NeighborAggregates, expected, `${label}, entity ${e}`);
        found += expected.length;
        cut++;
      }
    }
    return { found, cut };
  };
  const frames = (count) => {
    for (let f = 0; f < count; f++) k.frame();
  };
  return { k, civilian, soldier, check, frames };
}

for (const workers of [1, 3]) {
  test(`the spatial worker finds the nearest of those whose list is cut (${workers})`, async () => {
    const whole = await crowd({ workers, maxNeighbors: 1024 });
    whole.frames(3);
    assert.equal(whole.check('lists that fit').cut, 0);
    for (const w of whole.k.workers) assert.ok(w._nearest.squares.every((s) => s.start.length === 0), 'nothing is searched apart');

    const short = await crowd({ workers, maxNeighbors: 6 });
    short.frames(3);
    const some = short.check('lists cut at 6');
    assert.ok(some.cut > 300 && some.found > 500, `${some.cut} cut, ${some.found} found`);
    for (let e = 0; e < 3000; e++) assert.ok(Grid.getNeighborCount(e) <= 6);

    // The range is each entity's own, and 0 is off.
    const { civilian } = short;
    for (let e = civilian.startIndex; e < civilian.endIndex; e++) Collider.visualRange[e] = e % 3 === 0 ? 0 : 60 + (e % 7) * 40;
    short.frames(3);
    short.check('other ranges');
    for (let e = civilian.startIndex; e < civilian.endIndex; e += 3 - (e % 3)) assert.equal(NeighborAggregates.nearestCount[e], 0, 'no visualRange, nobody');
  });
}

test('the lists built before the start have them too', async () => {
  const { k, check } = await crowd({ maxNeighbors: 6 });
  for (const w of k.workers) w.primeGrid();
  for (const w of k.workers) w.primeNeighbors();
  assert.ok(check('primed').cut > 300);
});

test('no frame shows "nobody" while the search has not come', async () => {
  const { k, civilian, frames } = await crowd({ maxNeighbors: 6 });
  frames(3);
  const [w] = k.workers;
  const before = NeighborAggregates.nearestCount.slice();
  const search = w._searchCutNearest;
  let between = null;
  w._searchCutNearest = function () {
    between = NeighborAggregates.nearestCount.slice();
    search.call(this);
  };
  frames(1);
  assert.ok(before.subarray(civilian.startIndex, civilian.endIndex).some((n) => n > 0));
  assert.deepEqual(between, before);
});

for (const workers of [1, 3]) {
  for (const listed of [true, false]) {
    test(`who dies near and is spawned far off is not taken for near (${workers}, ${listed ? 'listed at once' : 'listed a frame later'})`, async () => {
      const { k, civilian, frames, check } = await crowd({ workers, maxNeighbors: 6 });
      frames(3);
      const [w] = k.workers;
      const list = w.activeEntitiesData;
      const everybody = Array.from(list.subarray(1, 1 + list[0]));
      const dead = new Set();
      for (let e = civilian.startIndex; e < civilian.endIndex; e++) if (NeighborAggregates.nearestCount[e] > 0) dead.add(NeighborAggregates.nearestIndex[NeighborAggregates.nearestOffset(e)]);
      assert.ok(dead.size > 20);
      for (const i of dead) {
        Transform.active[i] = 0;
        Collider.active[i] = 0;
        w._slotLife[i]++;
      }
      setActiveList(list.buffer, everybody.filter((i) => !dead.has(i)));
      frames(3);
      check('they are dead');
      // Alive at once, and in the list the grid is built from now or with logic 0's next frame.
      for (const i of dead) {
        Transform.x[i] = k.cfg.worldWidth - 5;
        Transform.y[i] = k.cfg.worldHeight - 5;
        Transform.active[i] = 1;
        Collider.active[i] = 1;
        w._slotLife[i]++;
      }
      if (listed) setActiveList(list.buffer, everybody);
      for (let f = 0; f < 3; f++) {
        frames(1);
        let looked = 0;
        for (let e = civilian.startIndex; e < civilian.endIndex; e++) {
          // A list that was not cut may hold a dead one until its next refresh, as ever.
          if (!k.workers.some((each) => each._neighborCandidateTruncated[e] !== 0)) continue;
          looked++;
          for (let s = 0; s < NeighborAggregates.nearestCount[e]; s++) {
            const j = NeighborAggregates.nearestIndex[NeighborAggregates.nearestOffset(e) + s];
            const d = Math.sqrt((Transform.x[j] - Transform.x[e]) ** 2 + (Transform.y[j] - Transform.y[e]) ** 2);
            assert.ok(d < Collider.visualRange[e] + Collider.radius[j] + 0.01, `frame ${f}: entity ${e} names ${j}, ${d.toFixed(0)} px away`);
          }
        }
        assert.ok(looked > 200, `${looked} cut`);
        if (!listed && f === 0) setActiveList(list.buffer, everybody);
      }
      check('they are elsewhere');
    });
  }
}

test('a type with a nearest takes two of the 255 configs', () => {
  const types = (count) => Array.from({ length: count }, (_, k) => ({ class: class {
    static neighborAggregates = { nearest: {} };
  }, startIndex: k, count: 1 }));
  const spec = resolveNeighborAggregates(types(127));
  assert.deepEqual([spec.classes[0].cutConfig, spec.classes[126].cutConfig], [128, 254]);
  assert.throws(() => resolveNeighborAggregates(types(128)), /at most 255/);
});
