import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { isStillPointType, staticSceneryBytes, staticBlocks } from '../../src/core/staticScenery.js';
import { bindStillPoints } from '../../src/workers/stillPoints.js';
import { runSceneResets } from '../../src/util/sceneReset.js';
import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';

// E-720: the entities of a `static isStatic` type that only a sprite puts in the spatial grid stay in their cells, and a
// spatial worker looks at one again only when it changed. tests/helpers/stillPointsWorker.mjs runs one scripted world with
// the types saying so and not: births and deaths on most frames (all of the still ones at once too), slots used again
// within a frame, still ones moved, shown and hidden, NaN places, places outside the world, cells past their cap, rows
// changing owner, a static type with a collider that is reshaped with no mark. The two must agree on every frame: each
// cell's ids, the poses, each neighbour row in its order, the entries past the caps, the sprites without a body.

const OFF = 1; // the grid rebuilt on every frame
const AUTO = 0;
const FORCE = 2; // rewritten for what moved whenever it can be (E-126)
const FIXED = 3;

function run(workerData) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('../helpers/stillPointsWorker.mjs', import.meta.url), { workerData });
    w.once('message', (m) => {
      w.terminate();
      resolve(m);
    });
    w.once('error', reject);
  });
}

function firstDiff(a, b) {
  for (let f = 0; f < a.sums.length; f++) {
    for (const key of Object.keys(a.sums[f])) if (a.sums[f][key] !== b.sums[f][key]) return `${key} on frame ${f}`;
  }
  return null;
}

const sum = (list) => list.reduce((s, v) => s + v, 0);

// S still points, M others (B with a body), C a static type with a collider, N a type the grid never holds, in id order.
const WORLDS = [
  // The still ones before the rest, after it, on both sides, and between two others.
  { layout: 'SM', workers: 1, idWidth: 32 },
  { layout: 'SM', workers: 2 },
  { layout: 'MS', workers: 1 },
  { layout: 'MS', workers: 3, idWidth: 32 },
  { layout: 'SMS', workers: 2 },
  { layout: 'MSM', workers: 1, idWidth: 32 },
  { layout: 'MSM', workers: 4 },
  { layout: 'NSMSCSMN', workers: 2, idWidth: 32 },
  { layout: 'SB', workers: 1, physics: true },
  { layout: 'BSCB', workers: 3, physics: true, idWidth: 32 },
];

for (const world of WORLDS) {
  const name = `${world.layout}, ${world.workers} worker${world.workers > 1 ? 's' : ''}, ${world.idWidth ?? 16}-bit ids`;
  test(`still points kept in their cells: the grid and the lists of a world looked at whole (${name})`, async () => {
    let rewrites = 0;
    for (const [k, mode] of [OFF, AUTO, FORCE, FIXED].entries()) {
      // Cells past their cap, and none: a rewrite gives up in a full one.
      const roomy = mode === FORCE;
      const w = { ...world, mode, seed: 11 + k, cap: roomy ? 60 : 6, crowd: roomy ? 0 : 0.33, movers: roomy ? 0.1 : 0.5 };
      const [whole, kept] = await Promise.all([run({ ...w, still: false }), run(w)]);
      assert.ok(whole.kept.every((v) => !v) && kept.kept.every(Boolean));
      assert.equal(firstDiff(whole, kept), null, `mode ${mode}`);
      assert.equal(sum(whole.sums.map((s) => s.overflow)) > 0, !roomy);
      assert.ok(sum(kept.processed) < sum(whole.processed), 'the still ones are not walked');
      if (world.workers > 1) assert.ok(new Set(kept.rows).size > 1, 'rows changed owner');
      rewrites += sum(kept.paths);
    }
    assert.ok(rewrites > 40, `the rewrite ran too (${rewrites} frames)`);
  });
}

test('one linked to a parent moves with no mark: its workers go back to looking at every entity', async () => {
  const world = { layout: 'SM', workers: 2, seed: 5, link: true };
  const [whole, kept] = await Promise.all([run({ ...world, still: false }), run(world)]);
  assert.ok(kept.kept.every(Boolean) && kept.keptAtEnd.every((v) => !v));
  assert.equal(firstDiff(whole, kept), null);
});

const MUTANTS = {
  identity: ['_join', []],
  // A birth goes to the end of its cell's list, whatever its id.
  order: ['_join', [['while (before > e) before = prev[before];', '']]],
  // The late ones are left where they were when the others before them grew or shrank.
  lateMoved: ['finish', [['else if (lateAt[cell] !== before) {', 'else if (lateAt[cell] === 0xffff) {']]],
  // A cell whose list changed keeps its old ids.
  changed: ['_recount', [['this.isChanged[cell] = 1;\n      this.changed[this.changedCount++] = cell;', '']]],
  // A row taken over is not written.
  taken: ['takeRow', [['this.anyTaken = true;', '']]],
  // The poses of the ones in another worker's rows are written here, and those here are not.
  pose: ['_lookAt', [['rowOwnership[row] === workerId && writePose(entityPosData, e, posX, posY)', 'false']]],
  // One whose sprite is off stays.
  hidden: ['_lookAt', [[' && shown[e] !== 0', '']]],
  // One hidden whole (entity.active) stays.
  inactive: ['_lookAt', [[' && active[e] === 1', '']]],
  // The ones past a cell's cap are not counted.
  cap: ['seed', [['return this.crowded === 0 ? 0 : this._pastCap(ownedRows, ownedRowCount, maxPerCell);', 'return 0;']]],
};

test('a mutant of the still points is caught, the unedited variant is not', async () => {
  // Shapes that reach each case: still ones on both sides of the others, two workers.
  const world = { layout: 'SMS', workers: 2, seed: 21 };
  const whole = await run({ ...world, still: false });
  for (const [name, [method, edits]] of Object.entries(MUTANTS)) {
    const mutant = await run({ ...world, patch: { method, edits } });
    const diff = firstDiff(whole, mutant);
    if (name === 'identity') assert.equal(diff, null, `the unedited variant differs: ${diff}`);
    else assert.notEqual(diff, null, `mutant ${name} was not caught`);
  }
});

const of = (startIndex, count, components, isStatic = false) => ({ startIndex, endIndex: startIndex + count, components, isStatic });

test('only a static type that a sprite alone puts in the grid has still points; a scene without static types has no blocks', () => {
  const sprite = ['Transform', 'SpriteRenderer', 'ShadowCaster'];
  assert.equal(isStillPointType(of(0, 9, sprite, true)), true);
  assert.equal(isStillPointType({ class: { isStatic: true }, components: [Transform, SpriteRenderer] }), true, 'as the scene holds it');
  assert.equal(isStillPointType(of(0, 9, sprite)), false);
  assert.equal(isStillPointType(of(0, 9, ['Transform'], true)), false);
  // Their shape, their place or their list may change with no mark.
  for (const C of [Collider, RigidBody, LightEmitter]) assert.equal(isStillPointType(of(0, 9, [...sprite, C.name], true)), false, C.name);

  const without = [of(0, 1000, sprite), of(1000, 64, [...sprite, 'Collider'], true)];
  assert.equal(staticSceneryBytes([of(0, 1000, sprite)], 1064), 4, 'the counter alone');
  assert.equal(staticSceneryBytes(without, 1064), 4 + 17 * 4, 'for pre-render, whatever the static type has (E-721)');
  assert.equal(bindStillPoints(without, new Int32Array(17), 1064, 8, 8, 32), null);
  const scene = [of(0, 1000, sprite, true), of(1000, 64, sprite)];
  assert.equal(staticSceneryBytes(scene, 1064), 4 + 17 * 4);
  assert.equal(bindStillPoints(scene, new Int32Array(0), 1064, 8, 8, 32), null, 'nobody marks them: a payload without the blocks');
  assert.notEqual(bindStillPoints(scene, new Int32Array(17), 1064, 8, 8, 32), null);
});

/** A worker's fields that StillPoints.look reads, over a world of `n` still points alive in a 4 by 4 grid. */
function lookingAt(n, blocks) {
  Transform.x = new Float32Array(n).map((_, i) => (i * 37) % 512);
  Transform.y = new Float32Array(n).map((_, i) => (i * 91) % 512);
  Transform.active = new Uint8Array(n).fill(1);
  Transform.links = new Int32Array(4);
  Transform.parent = new Uint16Array(n).fill(0xffff);
  Collider.offsetX = new Float32Array(n);
  Collider.offsetY = new Float32Array(n);
  SpriteRenderer.active = new Uint8Array(n).fill(1);
  const stills = bindStillPoints([of(0, n, ['SpriteRenderer'], true)], blocks, n, 4, 4, 200);
  const worker = {
    invCellSize: 1 / 128, rowOwnership: new Uint8Array(4), workerId: 0, entityPosData: new Float32Array(n * 4),
    _slotLife: new Uint16Array(n).fill(2), _poseChanged: false,
  };
  return { stills, worker };
}

test('a birth or a death costs its block of ids and its cell, not the other still ones', () => {
  const n = 6400;
  const blocks = new Int32Array(100);
  const { stills, worker } = lookingAt(n, blocks);
  let looked = 0;
  const lookAt = stills._lookAt;
  stills._lookAt = function (start, end, w) {
    looked += end - start;
    return lookAt.call(this, start, end, w);
  };
  stills.look(worker);
  assert.equal(looked, n, 'the first time, all of them');
  assert.equal(worker._poseChanged, true);
  stills.changedCount = 0;
  stills.isChanged.fill(0);

  looked = 0;
  worker._poseChanged = false;
  stills.look(worker);
  assert.equal(looked, 0, 'nothing changed');
  worker._slotLife[700] = 4;
  Atomics.add(blocks, 700 >> 6, 1);
  stills.look(worker);
  assert.equal(looked, 64);
  assert.equal(stills.changedCount, 1, 'one cell to write');
  assert.equal(worker._poseChanged, false, 'the others are where they were');
  assert.equal(stills.shown, n - 1);
});

test('what changes a still point marks its block: spawns, despawns, moves, shows and links, by any road', async () => {
  class Bush extends GameObject {
    static components = [SpriteRenderer];
    static isStatic = true;
  }
  class Walker extends GameObject {
    static components = [SpriteRenderer];
  }
  const { logic } = await buildSaveWorld([{ class: Bush, pool: 200, live: 150 }, { class: Walker, pool: 80, live: 80 }]);
  const blocks = staticBlocks();
  assert.equal(blocks.length, 5);
  const marks = (what) => {
    const before = blocks.slice();
    what();
    return [...blocks].flatMap((v, b) => (v !== before[b] ? [b] : []));
  };
  const bush = GameObject.get(130);
  const born = [];
  assert.deepEqual(marks(() => born.push(GameObject._spawnAt(Bush, { x: 5, y: 6, _hotRestore: true }, -1, false))), [born[0] >> 6]);
  assert.deepEqual(marks(() => Bush.despawn(born[0])), [born[0] >> 6]);
  assert.deepEqual(marks(() => { bush.x += 3; }), [2]);
  assert.deepEqual(marks(() => { bush.y += 3; }), [2]);
  assert.deepEqual(marks(() => bush.setPosition(40, 50)), [2]);
  assert.deepEqual(marks(() => Transform.setX(3, 77)), [0]);
  assert.deepEqual(marks(() => Transform.moveBy(70, 1, 1)), [1]);
  assert.deepEqual(marks(() => { bush.spriteRenderer.active = 0; }), [2]);
  assert.equal(SpriteRenderer.active[130], 0);
  assert.deepEqual(marks(() => { bush.spriteRenderer.active = 1; }), [2]);
  assert.deepEqual(marks(() => Transform.writeLink(5, 210, Transform.life[210])), [0]);
  // E-721: pre-render's grid has its extent and its height too.
  assert.deepEqual(marks(() => { bush.z += 4; }), [2]);
  assert.deepEqual(marks(() => SpriteRenderer.setAnchor(130, 0.2, 0.9)), [2]);
  // Its turn is in neither; nor is what does not change anything.
  assert.deepEqual(marks(() => {
    bush.rotation += 1;
    bush.x = bush.x;
    SpriteRenderer.setAnchor(130, 0.2, 0.9);
    SpriteRenderer.setAlpha(130, 0.5);
  }), []);
  assert.deepEqual(marks(() => {
    const walker = GameObject.get(230);
    walker.x += 9;
    walker.spriteRenderer.active = 0;
    walker.despawn();
  }), [], 'a type that is not static');
  const alive = [...new Set(liveIndicesOf(Bush).map((i) => i >> 6))];
  assert.ok(alive.length > 2);
  assert.deepEqual(marks(() => Bush.despawnAll()), alive);
  logic.processListUpdates();
});

test('the end of a scene lets the still points go: the blocks with the module state, the lists with the worker', async () => {
  const still = { ...of(0, 300, ['Transform', 'SpriteRenderer'], true), name: 'Bush', poolSize: 300, entityType: 0, engineProvided: true };
  // The save world's page (above) hears no spatial worker.
  globalThis.self.postMessage = () => {};
  const first = await setupSpatialKernel({ n: 300, workers: 1, classes: [still] });
  const [worker] = first.workers;
  assert.equal(staticBlocks().length, 5);
  assert.notEqual(worker._stills, null);
  runSceneResets();
  assert.equal(staticBlocks().length, 0);
  // A worker kept for the next scene is a new instance (AbstractWorker._resetForNextScene).
  assert.equal(new worker.constructor(globalThis.self)._stills, null);
  const second = await setupSpatialKernel({ n: 300, workers: 1, classes: [{ ...still, isStatic: false }] });
  assert.equal(second.workers[0]._stills, null, 'and a scene without them keeps none');
});
