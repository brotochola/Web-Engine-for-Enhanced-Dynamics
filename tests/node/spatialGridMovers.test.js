import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

// E-126: the spatial grid rewritten for the entities that changed (SpatialWorker._rebuildMovedRows)
// must leave the bytes the full rebuild (rebuildOwnedRows) leaves, frame after frame: the cells
// (and their bytes past the count), poses, owned lists and cell counts, and so the neighbour rows,
// candidates and markers the gather and the publish write from them. One scripted world
// (tests/helpers/spatialGridMoversWorker.mjs): three workers, every shape, sprites without a body,
// a cell over its cap and one at it, spawns, despawns, pooled respawns, collider switches (one
// before physics lists the body), reshapes, NaN poses, a -0 pose, a Y that rounds to the next row
// in float32, bodies falling asleep and waking and changing cell and owner, phases where most
// bodies move, a lost publish, a header read mid-publish, frames physics does not step. Each run is
// its own thread (Grid is static state).

const OFF = 1;
const AUTO = 0; // E-503: by the two paths' timed costs
const FORCE = 2;
const FIXED = 3; // by the moved fraction alone, so the path does not hang on the clock
// E-503: the timed choice with its retime and probe intervals short, so 90 frames take every transition.
const TIMED = { mode: AUTO, retimeEvery: 5, probeEvery: 7 };

function run(workerData) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('../helpers/spatialGridMoversWorker.mjs', import.meta.url), { workerData });
    w.once('message', (m) => {
      w.terminate();
      resolve(m);
    });
    w.once('error', reject);
  });
}

function firstDiff(a, b) {
  return a.sums.findIndex((s, i) => s !== b.sums[i]);
}

function transitions(path) {
  let toFull = 0;
  let toMovers = 0;
  for (let f = 1; f < path.length; f++) {
    if (path[f - 1] === 1 && path[f] === 0) toFull++;
    if (path[f - 1] === 0 && path[f] === 1) toMovers++;
  }
  return { toFull, toMovers };
}

test('the grid rewritten for what changed is the full rebuild, byte for byte (fixed, timed and forced)', async () => {
  const [base, auto, forced, timed] = await Promise.all([run({ mode: OFF }), run({ mode: FIXED }), run({ mode: FORCE }), run(TIMED)]);
  assert.ok(base.paths.every((p) => p.every((v) => v === 0)), 'mode 1 rebuilds every frame');
  assert.ok(base.overfull === 0, 'mode 1 latches nothing');

  assert.equal(firstDiff(base, auto), -1, `auto differs from the full rebuild from frame ${firstDiff(base, auto)}`);
  assert.equal(firstDiff(base, forced), -1, `forced differs from the full rebuild from frame ${firstDiff(base, forced)}`);
  assert.equal(firstDiff(base, timed), -1, `timed differs from the full rebuild from frame ${firstDiff(base, timed)}`);
  // The timed choice took both paths (its retimes and probes among them), whichever the clock found cheaper.
  for (const path of timed.paths) {
    const { toFull, toMovers } = transitions(path);
    assert.ok(toFull >= 2 && toMovers >= 2, `timed switched to the rebuild ${toFull}× and back ${toMovers}×`);
  }

  // The switch ran both ways in auto: the moved share crosses the threshold up and down.
  for (const path of auto.paths) {
    const movers = path.reduce((s, v) => s + v, 0);
    assert.ok(movers >= path.length / 3, `auto rewrote ${movers} of ${path.length} frames`);
    const { toFull, toMovers } = transitions(path);
    assert.ok(toFull >= 2 && toMovers >= 2, `auto switched to the rebuild ${toFull}× and back ${toMovers}×`);
  }
  // Forced: the rewrite on most frames, the rebuild on the ones it gives up (the lost publish, the
  // header mid-publish, a held entity leaving the cell over its cap) and the latch after each.
  for (const path of forced.paths) {
    const movers = path.reduce((s, v) => s + v, 0);
    assert.ok(movers >= path.length * 0.6, `forced rewrote ${movers} of ${path.length} frames`);
    assert.ok(movers < path.length - 1, 'forced gave up at least once');
  }
  assert.ok(forced.overfull > 0, 'some cell held more entities than its cap');
});

// E-266: without a physics worker the rewrite finds what changed itself: the entities that no longer cover the cells they
// were binned in, and the pose of the ones that do. The same world, its poses changed by the script, no list bound or
// published.
test('without a physics list the rewrite finds what changed itself, byte for byte (fixed, timed and forced)', async () => {
  const [base, auto, forced, timed] = await Promise.all([
    run({ mode: OFF, noPhysics: true }),
    run({ mode: FIXED, noPhysics: true }),
    run({ mode: FORCE, noPhysics: true }),
    run({ ...TIMED, noPhysics: true }),
  ]);
  assert.equal(firstDiff(base, timed), -1, `timed differs from the full rebuild from frame ${firstDiff(base, timed)}`);
  assert.equal(firstDiff(base, auto), -1, `auto differs from the full rebuild from frame ${firstDiff(base, auto)}`);
  assert.equal(firstDiff(base, forced), -1, `forced differs from the full rebuild from frame ${firstDiff(base, forced)}`);
  for (const path of forced.paths) {
    const movers = path.reduce((s, v) => s + v, 0);
    assert.ok(movers >= path.length * 0.6, `forced rewrote ${movers} of ${path.length} frames`);
  }
  for (const path of auto.paths) {
    const movers = path.reduce((s, v) => s + v, 0);
    assert.ok(movers >= path.length / 3, `auto rewrote ${movers} of ${path.length} frames`);
  }
});

// Nearly everything moves every frame, a few px, so most entities stay in their cells and only their pose is due. The
// world's events (spawns, reshapes, collider switches, NaN poses, full cells) run as before.
test('a crowd that moves inside its cells is rewritten byte for byte (one to four workers, random worlds)', async () => {
  const runs = [];
  for (const [workers, speed, seed] of [[1, 4, 1], [2, 4, 2], [3, 1, 3], [4, 12, 4], [2, 400, 5]]) {
    const world = { workers, speed, seed, share: 0.95, noPhysics: true };
    runs.push(Promise.all([run({ ...world, mode: OFF }), run({ ...world, mode: AUTO }), run({ ...world, mode: FORCE })]).then((r) => [world, r]));
  }
  for (const [world, [base, auto, forced]] of await Promise.all(runs)) {
    const name = `${world.workers} workers, ${world.speed} px`;
    assert.equal(firstDiff(base, auto), -1, `${name}: auto differs from the full rebuild from frame ${firstDiff(base, auto)}`);
    assert.equal(firstDiff(base, forced), -1, `${name}: forced differs from the full rebuild from frame ${firstDiff(base, forced)}`);
    assert.deepEqual(forced.overflow, base.overflow, `${name}: the entries past the caps`);
    const rewrites = forced.paths[0].reduce((sum, v) => sum + v, 0);
    assert.ok(rewrites >= 50, `${name}: rewrote ${rewrites} of 90 frames`);
    if (world.speed > 100) continue;
    const due = forced.changed.flatMap((n, f) => (n < 0 ? [] : [n / forced.active[f]]));
    assert.ok(due.reduce((sum, v) => sum + v, 0) / due.length < 0.15, `${name}: few entities had cell work`);
  }
});

test('the same crowd listed by physics is rewritten byte for byte', async () => {
  const world = { workers: 3, speed: 4, seed: 6, share: 0.95 };
  const [base, forced] = await Promise.all([run({ ...world, mode: OFF }), run({ ...world, mode: FORCE })]);
  assert.equal(firstDiff(base, forced), -1, `forced differs from the full rebuild from frame ${firstDiff(base, forced)}`);
});

const SCAN_MUTANTS = {
  identity: [],
  // Miss an entity that lost its collider.
  lostCollider: [['if (colliderActive[i] !== 0) {', 'if (true) {']],
  // Compare the first cell only, so one that grew over more cells is missed.
  extent: [['            (c1 < 0 ? 0 : c1 > maxCol ? maxCol : c1) === range[r4 + 1] &&\n', '']],
  // Do not write the pose of an entity that kept its cells.
  pose: [['              entityPosData[r4 + 1] = posY;\n', '']],
  // Nor its new half extent.
  halfExtent: [['              entityPosData[r4 + 2] = maxHalfExtent;\n', '']],
  // Take one that comes to this worker's rows for another's still.
  arrival: [['if (row > maxRowBB) {', 'if (true) {']],
  // Miss a home row that changed owner while the cells stayed (a box over the edge of two workers' rows).
  homeRow: [['ownsHome === ((s & MV_OWNED) !== 0)', 'true']],
};

test('a mutant of the scan is caught, the unedited variant is not', async () => {
  const names = Object.keys(SCAN_MUTANTS);
  const [base, ...runs] = await Promise.all([
    run({ mode: OFF, noPhysics: true }),
    ...names.map((name) =>
      run({ mode: FORCE, noPhysics: true, patches: [{ method: '_scanColliderBounds', edits: SCAN_MUTANTS[name] }] }),
    ),
  ]);
  for (let m = 0; m < names.length; m++) {
    const diff = firstDiff(base, runs[m]);
    if (names[m] === 'identity') assert.equal(diff, -1, `the unedited scan differs from frame ${diff}: its scope is stale`);
    else assert.notEqual(diff, -1, `scan mutant ${names[m]} was not caught`);
  }
});

test('with detailed stats (the no-body count) the rewrite is the full rebuild', async () => {
  const [base, forced] = await Promise.all([run({ mode: OFF, detailed: true }), run({ mode: FORCE, detailed: true })]);
  assert.ok(base.noBody > 0, 'there are sprites without a body');
  assert.equal(firstDiff(base, forced), -1, `forced differs from the full rebuild from frame ${firstDiff(base, forced)}`);
});

// A variant of _rebuildMovedRows compiled from its own source (tests/bench/methodVariant.mjs). With
// no edit it must match: that proves the variant's scope. With one edit it must not: the test sees it.
const OVERFLOW_ANCHOR = 'if (total > maxPerCell ? heldLeaves !== 0 : heldLeaves !== leaves[cell]) return false;';
const MUTANTS = {
  identity: [],
  // Forget that a cell over its cap holds only the first maxEntitiesPerCell.
  overflow: [[OVERFLOW_ANCHOR, 'if (total <= maxPerCell && heldLeaves !== leaves[cell]) return false;']],
  // Do not count the entities that join a cell, so a cell over its cap looks complete.
  trueCount: [['const nextTotal = total - leaves[cell] + joins;', 'const nextTotal = total - leaves[cell];']],
  // Leave out one whose home row changed owner while its cells stayed.
  sameCells: [['        s === (ns | MV_IN_GRID)\n', '        true\n']],
  // Append a cell's joins in the order they came, not by id.
  joinOrder: [['while (at >= 0 && joinId[at] < i) {', 'while (false) {']],
  // Keep the owned list when an entity enters or leaves it.
  ownedList: [['if (ownedChanged) {', 'if (false) {']],
  // The home row from the double Y, not the float32 one findNeighbors reads back.
  homeRow: [['let homeRow = (Math.fround(posY) * invCellSize) | 0;', 'let homeRow = (posY * invCellSize) | 0;']],
};
// The entities without a collider, by _scanLoose.
const LOOSE_MUTANTS = {
  identity: [],
  // Compare a sprite's bin position with ===, so 0 and -0 look alike.
  signOfZero: [
    ['(px !== lx ? px === px || lx === lx : px === 0 && 1 / px !== 1 / lx)', '(px !== lx && (px === px || lx === lx))'],
  ],
  // Miss a sprite that gets a collider before physics lists its body.
  looseCollider: [['colliderActive[e] === 0 && ', '']],
  // Miss one shown or hidden.
  sprite: [['(spriteRendererActive[e] !== 0) === ((s & MV_SPRITE) !== 0)', 'true']],
  // Take a NaN position's cell for cell 0.
  nan: [['(s & MV_IN_GRID) !== 0 && px === px && py === py', '(s & MV_IN_GRID) !== 0']],
  // Do not write the pose of one that kept its cell.
  pose: [['                entityPosData[r4] = px;\n', '']],
  // Take one that comes to this worker's rows for another's still.
  arrival: [['if ((s & (MV_HERE | MV_OWNED)) === 0 && colliderActive[e] === 0) {', 'if ((s & (MV_HERE | MV_OWNED)) === 0) { continue;']],
  // Miss one that changed column, or row.
  column: [['(c < 0 ? 0 : c > maxCol ? maxCol : c) === range[r4]', 'true']],
  row: [['row === range[r4 + 2] && ', '']],
};

for (const [method, mutants] of [['_rebuildMovedRows', MUTANTS], ['_scanLoose', LOOSE_MUTANTS]]) test(`a mutant of ${method} is caught, the unedited variant is not`, async () => {
  const names = Object.keys(mutants);
  const [base, ...runs] = await Promise.all([
    run({ mode: OFF }),
    ...names.map((name) => run({ mode: FORCE, patches: [{ method, edits: mutants[name] }] })),
  ]);
  for (let m = 0; m < names.length; m++) {
    const diff = firstDiff(base, runs[m]);
    if (names[m] === 'identity') assert.equal(diff, -1, `the unedited variant differs from frame ${diff}: its scope is stale`);
    else assert.notEqual(diff, -1, `mutant ${names[m]} was not caught`);
  }
});

// N-325: entities past maxEntitiesPerCell are in no cell and in nobody's neighbour list, and nothing counted them. Every
// grid pass now counts them (SPATIAL_STATS.CELL_OVERFLOW): the rewrite's running count is the full rebuild's, frame by
// frame, and the movers state's own per-cell totals say the same wherever it is seeded.
test("the entries past each cell's cap are counted alike by the full rebuild and the rewrite", async () => {
  const [base, forced, auto] = await Promise.all([run({ mode: OFF }), run({ mode: FORCE }), run({ mode: FIXED })]);
  assert.ok(base.overflow.some((n) => n > 0), 'the scripted world puts entities past a cap');
  assert.deepEqual(forced.overflow, base.overflow, 'forced rewrite: the same count every frame');
  assert.deepEqual(auto.overflow, base.overflow, 'auto: the same count every frame');
  const seeded = forced.overflowFromTrue.map((n, f) => [n, forced.overflow[f]]).filter(([n]) => n >= 0);
  assert.ok(seeded.length > 0);
  for (const [fromTrue, counted] of seeded) assert.equal(counted, fromTrue);
  assert.equal(base.overflowStat, base.overflowLast, 'reportFPS publishes it');
});
