import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import { NeighborAggregates } from '../../src/core/neighborAggregates.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { resolveNeighborAggregates } from '../../src/util/neighborAggregatesSpec.js';
import { createSpatialPublishMemory } from '../../src/util/spatialPublishMemory.js';
import { NearestSearch } from '../../src/workers/nearestSearch.js';
import { bindSpatialNearest } from '../../src/workers/spatialPublishClient.js';
import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';
import { setActiveList } from '../bench/workerHarness.mjs';

// E-724: `nearest` of an entity whose neighbour list was cut at maxNeighbors is searched apart. What it says is what looking at
// every entity of the type within its visualRange says: the search alone on crowds, edges and places out of the world, then in
// the real SpatialWorker. And so for a type with `list: false`, whose lists end where its separation does.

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

/** The spatial grid over `world`: each living entity in every cell its box touches, out of the world in the edge's. */
function binned(world, n, cellSize, columns, rows, cells, cellBytes, idBytes = 2) {
  const cellOf = (v, most) => Math.min(most - 1, Math.max(0, (v / cellSize) | 0));
  for (let e = 0; e < n; e++) {
    if (!world.active[e] || !(world.colliderActive[e] || world.spriteActive[e])) continue;
    const [x, y, half] = world.poses.subarray(e * 4, e * 4 + 3);
    for (let row = cellOf(y - half, rows); row <= cellOf(y + half, rows); row++) {
      for (let column = cellOf(x - half, columns); column <= cellOf(x + half, columns); column++) {
        const at = (row * columns + column) * cellBytes;
        const count = cells.getUint8(at);
        assert.ok(count < 255, 'the cell holds them');
        if (idBytes === 4) cells.setUint32(at + 4 + count * 4, e, true);
        else cells.setUint16(at + 4 + count * 2, e, true);
        cells.setUint8(at, count + 1);
      }
    }
  }
}

test('the nearest of those whose list was cut are those that looking at everybody in range finds', async () => {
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
  class Listless {
    static neighborAggregates = { list: false, separation: { radius: 9 }, nearest: { ofType: Red, count: 3 } };
  }
  const n = 1560;
  const spec = resolveNeighborAggregates([
    { class: Red, startIndex: 0, count: 700 },
    { class: Blue, startIndex: 700, count: 500 },
    { class: Lone, startIndex: 1200, count: 200 },
    { class: Any, startIndex: 1400, count: 60 },
    { class: Listless, startIndex: 1460, count: 100 },
  ]);
  const wanted = [[spec.classes[0], 0, 700], [spec.classes[1], 1200, 200], [spec.classes[2], 0, n], [spec.classes[3], 0, 700]];
  for (const [seed, width, height, spread, cellSize] of [
    [1, 3000, 2000, 1, 64], [2, 900, 900, 1, 30], [3, 60000, 40000, 0.03, 128], [4, 120, 90, 1, 8], [5, 30000, 12, 0.1, 16],
  ]) {
    const random = lcg(seed);
    const flags = (share) => Uint8Array.from({ length: n }, () => (random() < share ? 1 : 0));
    const classOf = new Uint8Array(n);
    spec.classes.forEach((c, k) => classOf.fill(k + 1, c.startIndex, c.endIndex));
    const world = {
      classOf, active: flags(0.9), colliderActive: flags(0.9), spriteActive: flags(0.5), life: new Uint16Array(n), poses: new Float32Array(n * 4),
      // Each its own, some none, one that sees the whole world.
      range: Float32Array.from({ length: n }, (_, i) => (i === 700 ? 90000 : i === 1201 ? Infinity : i === 1202 ? NaN : random() < 0.05 ? 0 : 20 + random() * 280)), refreshPose() {},
    };
    for (let i = 0; i < n; i++) {
      // A twentieth out of the world, some on one spot.
      const out = random() < 0.05 ? 1.4 : 1;
      world.poses[i * 4] = random() < 0.04 ? width / 2 : (random() * out - (out - 1) / 2) * width * spread;
      world.poses[i * 4 + 1] = random() < 0.04 ? height / 2 : (random() * out - (out - 1) / 2) * height * spread;
      world.poses[i * 4 + 2] = random() < 0.02 ? 60 : random() * 9;
    }
    world.poses[5 * 4] = NaN;
    const grid = { gridWidth: Math.ceil(width / cellSize), gridHeight: Math.ceil(height / cellSize), cellSize };
    const cellByteSize = 4 + 255 * 2;
    const memory = createSpatialPublishMemory(n, 4, 1, { totalCells: grid.gridWidth * grid.gridHeight, cellByteSize }, null, spec);
    const { buffer, aggregates } = memory;
    new Float32Array(buffer, memory.posByte, n * 4).set(world.poses);
    binned(world, n, cellSize, grid.gridWidth, grid.gridHeight, new DataView(buffer, memory.gridByte), cellByteSize);
    const out = {
      nearestSlots: spec.nearestSlots,
      nearestIndex: new Int32Array(buffer, aggregates.nearestIndexByte, n * 16),
      nearestDistanceSq: new Float32Array(buffer, aggregates.nearestDistanceSqByte, n * 16),
      nearestCount: new Uint16Array(buffer, aggregates.nearestCountByte, n).fill(77),
    };
    const kernel = { ...await bindSpatialNearest(memory.memory, memory, 0, n), cellByteSize, cellIdStride: cellByteSize / 2, cellHeaderIds: 2 };
    const cutOf = flags(0.7);
    const rebuilt = Uint16Array.from({ length: n }, (_, i) => n - 1 - i).filter((i) => world.active[i]);
    const before = classOf.slice();
    const search = new NearestSearch(aggregates, n, kernel, grid);
    const taken = rebuilt.filter((e) => (cutOf[e] && e >= 700) || e >= 1460);
    // A list that ended early says nothing of how far its entity looks.
    const listRange = new Float32Array(buffer, memory.rangeByte, n);
    for (let e = 0; e < n; e++) listRange[e] = e >= 1460 ? 9 : world.range[e];
    assert.equal(search.take(rebuilt, rebuilt.length, cutOf, classOf), taken.length);
    for (const e of taken) if (e < 1460) assert.equal(classOf[e], spec.classes[before[e] - 1].cutConfig, 'the publish leaves its nearest alone');
    search.run({ ...world, range: listRange, visualRange: world.range });
    assert.deepEqual(classOf, before, 'its class byte is back');
    let found = 0;
    for (const [c, lo, span] of wanted) {
      for (let e = c.startIndex; e < c.endIndex; e++) {
        if (!world.active[e] || (!cutOf[e] && e < 1460)) {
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

for (const [ids, idBytes] of [['16-bit', 2], ['32-bit', 4]]) {
  test(`a crowd that moves, searched more times than its map has stamps, with room for few copies (${ids} ids)`, async (t) => {
    bindEntityIdWidth(idBytes * 8);
    t.after(() => bindEntityIdWidth(16));
    class Red {}
    class Blue {
      static neighborAggregates = { list: false, separation: { radius: 9 }, nearest: { ofType: Red, count: 7 } };
    }
    // An odd first slot and an odd last one.
    const n = 401;
    const spec = resolveNeighborAggregates([{ class: Blue, startIndex: 0, count: 201 }, { class: Red, startIndex: 201, count: 200 }]);
    const [cellSize, gridWidth, gridHeight, cellByteSize] = [20, 21, 17, 4 + 256 * idBytes];
    const memory = createSpatialPublishMemory(n, 4, 1, { totalCells: gridWidth * gridHeight, cellByteSize }, null, spec);
    const { buffer, aggregates } = memory;
    const kernel = {
      ...await bindSpatialNearest(memory.memory, memory, 0, n), cellByteSize, cellIdStride: cellByteSize / idBytes, cellHeaderIds: 4 / idBytes,
      // The 200 wanted, in some 80 cells, take four times this: a search begins its copies again and again.
      mostFours: 20,
    };
    const search = new NearestSearch(aggregates, n, kernel, { cellSize, gridWidth, gridHeight });
    const random = lcg(idBytes);
    const ones = new Uint8Array(n).fill(1);
    const poses = new Float32Array(buffer, memory.posByte, n * 4);
    const refreshed = [];
    const world = {
      classOf: Uint8Array.from({ length: n }, (_, e) => (e < 201 ? 1 : 0)), active: ones, colliderActive: ones, spriteActive: ones, poses,
      life: new Uint16Array(n), range: new Float32Array(n).fill(90), refreshPose: (e) => refreshed.push(e),
    };
    const out = {
      nearestSlots: spec.nearestSlots,
      nearestIndex: new Int32Array(buffer, aggregates.nearestIndexByte, n * 7),
      nearestDistanceSq: new Float32Array(buffer, aggregates.nearestDistanceSqByte, n * 7),
      nearestCount: new Uint16Array(buffer, aggregates.nearestCountByte, n),
    };
    const blues = Array.from({ length: 201 }, (_, e) => e);
    let found = 0;
    for (let frame = 0; frame < 280; frame++) {
      // They come and go, so cells marked long ago hold nobody now.
      const middle = 210 + 200 * Math.sin(frame / 9);
      for (let e = 0; e < n; e++) {
        poses[e * 4] = e < 201 ? random() * 420 : middle + random() * 90 - 45;
        poses[e * 4 + 1] = random() * 340;
        poses[e * 4 + 2] = 5;
      }
      new Uint8Array(buffer, memory.gridByte, gridWidth * gridHeight * cellByteSize).fill(0);
      binned(world, n, cellSize, gridWidth, gridHeight, new DataView(buffer, memory.gridByte), cellByteSize, idBytes);
      refreshed.length = 0;
      if (frame > 0) for (const e of [201, 300, 400]) world.life[e]++;
      search.take(blues, blues.length, new Uint8Array(n), world.classOf);
      search.run({ ...world, range: new Float32Array(buffer, memory.rangeByte, n), visualRange: world.range });
      assert.deepEqual(refreshed.filter((e) => e >= 201), frame > 0 ? [201, 300, 400] : Array.from({ length: 200 }, (_, k) => 201 + k), 'the new in their slots');
      if (frame % 20 !== 0 && frame < 250) continue;
      for (const e of blues) {
        const expected = nearestByAll(e, world, 201, 200, 7);
        sameRow(e, out, expected, `frame ${frame}, entity ${e}`);
        found += expected.length;
      }
    }
    assert.ok(found > 5000, `${found} found`);
  });
}

const NEAREST = (c) => ({
  Civilian: { separation: { ofType: c.Soldier, floor: 10 }, nearest: { ofType: c.Soldier, count: 4 } },
  Soldier: { nearest: { ofType: c.Civilian } },
});

/** The real workers over a crowd, with lists of `maxNeighbors`; `check` holds the rows of those cut to looking at everybody. */
async function crowd({ workers = 1, maxNeighbors, neighborTickInterval = 1, still = true, aggregates = NEAREST }) {
  const k = await setupSpatialKernel({ n: 3000, workers, types: 'predator', aggregates, still, spatial: { neighborTickInterval, maxNeighbors } });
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
        if (who.listReach === Infinity && !k.workers.some((w) => w._neighborCandidateTruncated[e] !== 0)) continue;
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
    for (const w of whole.k.workers) assert.ok(w._nearest.wanted.every((type) => type.stamp === 0), 'nothing is searched apart');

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
  const search = w._searchNearest;
  let between = null;
  w._searchNearest = function () {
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

/** The same with the lists given up: the separation has a radius, so it sums the same with either. */
const APART = 70;
const ASKS = (list) => (c) => ({
  Civilian: { list, separation: { radius: APART, floor: 10, falloff: 'linear', ofType: c.Soldier }, nearest: { ofType: c.Soldier, count: 4 } },
  Soldier: { list, nearest: { ofType: c.Civilian } },
});

for (const workers of [1, 3]) {
  test(`list: false: the same separation and the same nearest, from lists as long as the separation's radius (${workers})`, async () => {
    // With one worker everybody moves, so with the kernel's skin some lists stand while others come near. Several see each other's a
    // frame late.
    const told = async (list) => {
      const { civilian, soldier, frames, check } = await crowd({ workers, maxNeighbors: 1024, still: workers > 1, aggregates: ASKS(list) });
      // Past neighborReuseMaxFrames (30): the first lists, from before the other workers had placed theirs, are gone.
      frames(40);
      // Each nearest against looking at everybody: a list that fits is not, it may miss one on the diagonal (N-728).
      const { found, cut } = check(`list: ${list}`);
      const A = NeighborAggregates;
      const looks = (e) => Transform.active[e] !== 0 && Collider.visualRange[e] > 0;
      const said = { found, searched: cut, far: 0, separation: [] };
      for (let e = civilian.startIndex; e < soldier.endIndex; e++) {
        if (!looks(e)) continue;
        const reach = e < civilian.endIndex ? APART : 0;
        for (let k = 0; k < Grid.getNeighborCount(e); k++) {
          const j = Grid.getNeighbor(e, k);
          if (Math.sqrt((Transform.x[j] - Transform.x[e]) ** 2 + (Transform.y[j] - Transform.y[e]) ** 2) > reach + Collider.radius[j] + 0.01) said.far++;
        }
        if (e < civilian.endIndex) said.separation.push([A.separationCount[e], A.separationX[e], A.separationY[e]]);
      }
      return said;
    };
    const kept = await told(true);
    const without = await told(false);
    assert.equal(kept.searched, 0, 'a list that fits says it all');
    assert.ok(kept.far > 10000, 'and holds the whole visualRange');
    assert.equal(without.far, 0, 'nobody past what the separation sums');
    assert.ok(without.searched > 1000 && without.found > 1500, `${without.searched} searched, ${without.found} found`);
    assert.ok(without.separation.some(([count]) => count > 0));
    without.separation.forEach(([count, x, y], k) => {
      assert.equal(count, kept.separation[k][0]);
      assert.ok(Math.abs(x - kept.separation[k][1]) < 1e-6 && Math.abs(y - kept.separation[k][2]) < 1e-6, `separation ${k}`);
    });
  });
}

test('list: false: a row stands till its schedule, with nobody in its list too', async () => {
  const { k, civilian, soldier } = await crowd({ maxNeighbors: 1024, neighborTickInterval: 15, still: false, aggregates: ASKS(false) });
  const [w] = k.workers;
  k.listRates(24);
  const looking = [];
  for (let e = civilian.startIndex; e < soldier.endIndex; e++) if (Collider.visualRange[e] > 0) looking.push(e);
  const alone = looking.filter((e) => Grid.getNeighborCount(e) === 0 && NeighborAggregates.nearestCount[e] > 0);
  assert.ok(alone.length > 200, `${alone.length} see somebody and touch nobody`);
  let searched = 0;
  const take = w._takeNearest;
  w._takeNearest = function (rebuilds) {
    take.call(this, rebuilds);
    searched += this._nearestDue;
  };
  for (let f = 0; f < 24; f++) k.frame();
  assert.ok(searched / 24 < looking.length / 10, `${(searched / 24).toFixed(0)} of ${looking.length} searched a frame`);
  assert.ok(searched > looking.length / 2, 'and everybody in its turn');
});

test('list: false: a light keeps the list its shadows are cast from', async () => {
  const { k, civilian, frames, check } = await crowd({ maxNeighbors: 1024, aggregates: ASKS(false) });
  LightEmitter.initializeArrays(new SharedArrayBuffer(LightEmitter.getBufferSize(k.n)), k.n);
  try {
    const [w] = k.workers;
    w._raycastLights = true;
    const lights = [];
    for (let e = civilian.startIndex; e < civilian.endIndex; e++) if (Collider.visualRange[e] > 0) lights.push(e);
    lights.forEach((e, at) => {
      LightEmitter.active[e] = at % 3 === 0 ? 0 : 1;
      LightEmitter.castShadows[e] = at % 3 === 1 ? 0 : 1;
      LightEmitter.radius[e] = 300;
    });
    frames(3);
    const far = [0, 0, 0];
    lights.forEach((e, at) => {
      for (let s = 0; s < Grid.getNeighborCount(e); s++) {
        const j = Grid.getNeighbor(e, s);
        if (Math.sqrt((Transform.x[j] - Transform.x[e]) ** 2 + (Transform.y[j] - Transform.y[e]) ** 2) > APART + Collider.radius[j] + 0.01) far[at % 3]++;
      }
    });
    assert.deepEqual([far[0], far[1]], [0, 0], 'no light, or one with no shadows');
    assert.ok(far[2] > 1000, `${far[2]} past the separation's radius`);
    check('and its nearest are right');
  } finally {
    LightEmitter.clearArrays();
  }
});

test('list: false takes one config, and only shortens what it can', () => {
  class Foe {}
  const reach = (cfg) => {
    class One {
      static neighborAggregates = cfg;
    }
    const [c] = resolveNeighborAggregates([{ class: One, startIndex: 0, count: 5 }, { class: Foe, startIndex: 5, count: 5 }]).classes;
    return [c.listReach, c.cutConfig];
  };
  assert.deepEqual(reach({ list: false, separation: { radius: 15 }, nearest: { ofType: Foe } }), [15, 0]);
  assert.deepEqual(reach({ list: false, nearest: { ofType: Foe } }), [0, 0]);
  assert.deepEqual(reach({ list: false, separation: { radius: 15 } }), [15, 0]);
  // These sum the whole visualRange: the list goes on.
  assert.deepEqual(reach({ list: false, separation: {}, nearest: {} }), [Infinity, 2]);
  assert.deepEqual(reach({ list: false, cohesion: {}, nearest: {} }), [Infinity, 2]);
  assert.deepEqual(reach({ list: true, separation: { radius: 15 }, nearest: {} }), [Infinity, 2]);
});
