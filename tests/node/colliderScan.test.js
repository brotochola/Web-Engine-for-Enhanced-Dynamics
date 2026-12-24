import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { COLLIDER_SCAN_BYTES, COLLIDER_SCAN_FLOATS } from '../../src/util/colliderScanMemory.js';
import { COLLIDER_SCAN_MARK } from '../../src/workers/colliderScanClient.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';

// E-615: the scan that finds what moved without a physics worker (wasm/colliderScan.c, SpatialWorker._scanColliderBounds).
// tests/node/spatialGridMovers.test.js runs a whole world through it; here, what the kernel lists, and a write that lands
// between the kernel's read and the rewrite's.

const column = (name) => (['x', 'y', 'rotC', 'rotS'].includes(name) ? Transform : Collider)[name];
const setActive = (worker, ids) => worker.activeEntitiesData.set([ids.length, ...ids]);

test('the scan lists the entities whose columns differ from its copy, in the list\'s order, until their mark is cleared', async () => {
  const N = 203;
  const k = await setupSpatialKernel({ n: N, workers: 2, still: true, noPhysics: true });
  const { scan, tableByte, copies, list, out } = k.workers[1]._colliderScan;
  const rnd = mulberry32(0xe615);
  Collider.shapeType.fill(ShapeType.Circle);
  for (let i = 0; i < N; i += 29) Collider.shapeType[i] = i % 2 ? ShapeType.Polygon : ShapeType.Chain;
  // Runs of four and more, holes, and a tail shorter than four.
  const ids = [];
  for (let i = 0; i < N; i++) if (i < 40 || i % 11 !== 3) ids.push(i);
  list.set([ids.length, ...ids]);
  const run = (all) => Array.from(out.subarray(0, scan(tableByte, list.byteOffset + 4, ids.length, all)));
  const settle = () => { for (let i = 0; i < N; i++) copies.shapeType[i] &= ~COLLIDER_SCAN_MARK; };
  const curved = ids.filter((i) => Collider.shapeType[i] > ShapeType.Circle);

  assert.deepEqual(run(1), ids, 'all');
  assert.deepEqual(run(0), ids, 'marked: the copies are up to date and the caller has not settled them');
  settle();
  assert.deepEqual(run(0), curved, 'nothing moved: the polygons and chains alone');
  settle();

  const changes = [
    ...COLLIDER_SCAN_FLOATS.map((name) => [name, (v) => v + 1]),
    ['x', () => NaN], ['y', () => -0], ['radius', (v) => v + 1],
    ['active', (v) => v ^ 1], ['shapeType', () => ShapeType.Box],
  ];
  for (const [name, change] of changes) {
    const values = column(name);
    const want = new Set(curved);
    const picked = new Set(Array.from({ length: 9 }, () => (rnd() * N) | 0));
    for (const i of picked) {
      const before = values[i];
      values[i] = change(before);
      if (ids.includes(i) && !Object.is(values[i], before)) want.add(i);
    }
    if (name === 'shapeType') for (const i of curved) if (values[i] <= ShapeType.Circle) want.add(i);
    assert.deepEqual(run(0), [...want].sort((a, b) => a - b), name);
    for (const i of ids) {
      for (const c of COLLIDER_SCAN_FLOATS) assert.ok(Object.is(copies[c][i], column(c)[i]), `${name}: ${c} of ${i}`);
      for (const c of COLLIDER_SCAN_BYTES) assert.equal(copies[c][i] & ~COLLIDER_SCAN_MARK, column(c)[i], `${name}: ${c} of ${i}`);
    }
    settle();
  }
});

test('a pose another worker writes between the scan and the rewrite, and takes back, is not left in the grid', async () => {
  const N = 64;
  const k = await setupSpatialKernel({ n: N, workers: 1, still: true, noPhysics: true });
  const worker = k.workers[0];
  Collider.shapeType.fill(ShapeType.Circle);
  Collider.radius.fill(8);
  for (let i = 0; i < N; i++) {
    Transform.x[i] = 400 + (i % 8) * 400;
    Transform.y[i] = 400 + (i >> 3) * 400;
  }
  setActive(worker, Array.from({ length: N }, (_, i) => i));
  worker._gridMoversMode = 2; // the rewrite whenever the state allows it
  const xOf = (i) => worker.entityPosData[i * 4];
  const frame = () => { worker._rebuildGrid(); return worker._gridMoversThisFrame; };
  frame();
  assert.equal(frame(), 1);

  const { scan } = worker._colliderScan;
  const kernelThenWrite = (i, x) => {
    worker._colliderScan.scan = (...args) => { const found = scan(...args); Transform.x[i] = x; return found; };
    assert.equal(frame(), 1);
    worker._colliderScan.scan = scan;
  };
  // Seen moving to 500, binned at 900, back at 500 by the next scan.
  Transform.x[5] = 500;
  kernelThenWrite(5, 900);
  assert.equal(xOf(5), 900, 'the rewrite read the later write');
  Transform.x[5] = 500;
  assert.equal(frame(), 1);
  assert.equal(xOf(5), 500);

  // The same for an entity that joins the list this frame, whose columns the scan had already copied.
  setActive(worker, Array.from({ length: N }, (_, i) => i).filter((i) => i !== 9));
  assert.equal(frame(), 1);
  const home = Transform.x[9];
  setActive(worker, Array.from({ length: N }, (_, i) => i));
  kernelThenWrite(9, 1300);
  assert.equal(xOf(9), 1300);
  Transform.x[9] = home;
  assert.equal(frame(), 1);
  assert.equal(xOf(9), home);
});

test('a move inside its cell is a pose alone: written, the generation moved, a later write seen, no cell work', async () => {
  const N = 64;
  const k = await setupSpatialKernel({ n: N, workers: 1, still: true, noPhysics: true });
  const worker = k.workers[0];
  Collider.shapeType.fill(ShapeType.Circle);
  Collider.radius.fill(8);
  for (let i = 0; i < N; i++) {
    Transform.x[i] = 448 + (i % 8) * 384;
    Transform.y[i] = 448 + (i >> 3) * 384;
    // Half of them without a collider: points, which the kernel does not list.
    Collider.active[i] = i & 1;
    SpriteRenderer.active[i] = 1;
  }
  setActive(worker, Array.from({ length: N }, (_, i) => i));
  worker._gridMoversMode = 2;
  const cellSize = worker.cellSize;
  const frame = () => {
    worker._poseChanged = false;
    worker._mvDirtyIds.fill(-1);
    worker._rebuildGrid();
    assert.equal(worker._gridMoversThisFrame, 1);
    return { moved: worker._poseChanged, due: worker._mvDirtyIds.indexOf(-1) };
  };
  worker._rebuildGrid();
  frame();
  assert.deepEqual(frame(), { moved: false, due: 0 }, 'still');
  const poseOf = (i) => [worker.entityPosData[i * 4], worker.entityPosData[i * 4 + 1]];
  for (const i of [20, 21]) {
    const x = Transform.x[i];
    assert.equal((x + 3) / cellSize | 0, x / cellSize | 0);
    Transform.x[i] = x + 3;
    Transform.y[i] += 2;
    assert.deepEqual(frame(), { moved: true, due: 0 }, `${i} inside its cell`);
    assert.deepEqual(poseOf(i), [Transform.x[i], Transform.y[i]]);
    assert.deepEqual(frame(), { moved: false, due: 0 }, `${i} still again`);
    Transform.x[i] = x + cellSize;
    assert.deepEqual(frame(), { moved: true, due: 1 }, `${i} to the next cell`);
    frame();
  }

  // Another worker's write between the kernel's read and the pose's: the frame keeps what it read, the next one sees it.
  const { scan } = worker._colliderScan;
  const x = Transform.x[33];
  Transform.x[33] = x + 1;
  worker._colliderScan.scan = (...args) => { const found = scan(...args); Transform.x[33] = x + 5; return found; };
  frame();
  worker._colliderScan.scan = scan;
  assert.equal(poseOf(33)[0], x + 1);
  frame();
  assert.equal(poseOf(33)[0], x + 5);
});

test('without a list the rewrite holds while few move, a crowd is rebuilt, and the rewrite comes back after it', async () => {
  const N = 1000;
  for (const workers of [1, 2]) {
    const k = await setupSpatialKernel({ n: N, workers, still: true, noPhysics: true });
    const { cellSize, gridWidth, gridHeight } = k.workers[0];
    Collider.shapeType.fill(ShapeType.Circle);
    Collider.radius.fill(0);
    for (let i = 0; i < N; i++) {
      // Mid-cell, so a few px keep it there.
      Transform.x[i] = ((i % (gridWidth - 2)) + 1.5) * cellSize;
      Transform.y[i] = ((i % (gridHeight - 2)) + 1.5) * cellSize;
      Collider.active[i] = i & 1;
      SpriteRenderer.active[i] = 1;
    }
    setActive(k.workers[0], Array.from({ length: N }, (_, i) => i));
    for (const worker of k.workers) worker._gridMoversMode = 0;
    // The first `crossing` of the `movers` go a cell over, the others stay in theirs; every other frame, back.
    const run = (frames, movers, crossing) => {
      let rewrites = 0;
      for (let f = 0; f < frames; f++) {
        for (let i = 0; i < movers; i++) Transform.x[i] += (f % 2 ? -1 : 1) * (i < crossing ? cellSize : 5);
        for (const worker of k.workers) worker._rebuildGrid();
        rewrites += k.workers[0]._gridMoversThisFrame;
      }
      return rewrites;
    };
    run(2, 0, 0);
    assert.equal(run(20, 60, 30), 20, `${workers} workers: few moved, whatever their cells`);
    const crowd = run(300, N, 0);
    assert.ok(crowd < 15, `${workers} workers: all moved: the rebuild, with a try now and then (${crowd} rewrites of 300)`);
    run(130, 60, 0);
    assert.equal(run(50, 60, 0), 50, `${workers} workers: the crowd still, the rewrite again`);
  }
});
