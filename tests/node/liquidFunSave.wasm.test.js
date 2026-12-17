/**
 * The liquid saved and loaded: the physics worker's own save code (weedjsPost.js, physicsApi.js) over the shipped WASM,
 * through the whole file format, into another world.
 *
 * - A particle with a lifespan dies when it would have, and a fading one goes on from the alpha it had. A save held no
 *   lifespans, so such a particle lived for ever after a load, opaque.
 * - A save of a liquid world with no particles left clears the liquid the loading scene's create() made. It wrote no
 *   section, so the load left that liquid.
 * - Each particle keeps its own viscous scale. A save held the groups' only, so a scale set on single particles
 *   (LiquidFun.setViscousScale) was lost, and one set on some of a group's became the group's.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { packLiquidFunSnapshot } from '../../src/core/save/liquidFunSave.js';
import { bindLiquidFunRender } from '../../src/render/liquidFunRender.js';
import { SAVE_MAGIC, encodeSave, decodeSave } from '../../src/core/save/entitySaveSnapshot.js';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { loadPhysicsWorker } from '../helpers/physicsWorkerVm.mjs';
import { bootLiquidFunWorker } from '../helpers/physicsWorkerBodies.mjs';

const MAX = 1000;

/**
 * A liquid world without gravity: the physics worker whole on the shipped WASM (physicsWorkerVm.mjs), its save and
 * load as the scene's save calls them (weedjsSnapshotLiquidFun, weedjsRestoreLiquidFun), its particles read from its
 * heap. Every call that sends LiquidFun a command binds this realm to the world first.
 */
function makeWorld() {
  const w = bootLiquidFunWorker({ maxCount: MAX });
  const heap = w.ready.liquidFunHeap;
  const count = () => new Int32Array(heap.sab, heap.countByteOffset, 1)[0];
  const render = bindLiquidFunRender(w.init.buffers.liquidFunRender, MAX);
  /** A 60 px box of particles at x, `life` seconds long (0: for ever), of colour `color`, made at the next step. */
  const box = (x, color, life = 0, fade = 0, viscous = 1) => {
    w.use();
    LiquidFun.createParticleBox({
      posX: x, posY: 1000, halfWidth: 30, halfHeight: 30, color, viscousScale: viscous, trackGroup: true,
      lifespan: life > 0 ? life * 1000 : undefined, fadeToAlpha0: fade > 0,
    });
  };
  /** The id of the group around x. */
  const groupAt = (x) => {
    w.use();
    return LiquidFun.getGroups().find((g) => Math.abs(g.x - x) < 40).id;
  };
  /** Every particle's viscous scale, in order. */
  const scales = () => [...new Float32Array(heap.sab, heap.viscousScaleByteOffset, count())];
  /** How many particles of each colour are left, and the alpha of each colour's first. */
  const look = () => {
    const n = count();
    const colors = new Uint32Array(heap.sab, heap.colorByteOffset, n);
    const alphas = new Float32Array(heap.sab, heap.alphaByteOffset, n);
    const out = {};
    for (let i = 0; i < n; i++) (out[colors[i].toString(16)] ??= { count: 0, alpha: alphas[i] }).count++;
    return out;
  };
  /** Whether a step tells the renderer the alphas move (its statics epoch goes up with no particle made). */
  const fading = () => {
    const before = Atomics.load(render.staticsEpoch, 0);
    w.step();
    return Atomics.load(render.staticsEpoch, 0) !== before;
  };
  return {
    w, box, groupAt, scales, look, fading, count, render,
    step: () => w.step(),
    // Cloned as the worker's message to the scene is, into this realm.
    snapshot: () => structuredClone(w.context.weedjsSnapshotLiquidFun()),
    restore: (saved) => structuredClone(w.context.weedjsRestoreLiquidFun(saved)),
  };
}

/** What a load hands the worker: the snapshot packed, written to a file and read. */
async function throughTheFile(snapshot) {
  const file = await encodeSave({
    magic: SAVE_MAGIC, sceneName: 'Liquid', camera: null, sun: null, entities: [], joints: [],
    liquidFun: packLiquidFunSnapshot(snapshot),
  });
  return (await decodeSave(file)).liquidFun;
}

const FOREVER = 0xff0000ff;
const FADING = 0xffff0000;
const OPAQUE = 0xff00ff00;

test('a particle saved halfway through its life dies on time after the load, its fade going on from where it was', async () => {
  const played = makeWorld();
  played.box(1000, FOREVER);
  played.box(1200, FADING, 1, 1);
  played.box(1400, OPAQUE, 1, 0);
  for (let s = 0; s < 30; s++) played.step();
  const saved = await throughTheFile(played.snapshot());
  const atSave = played.look();
  assert.ok(Math.abs(atSave.ffff0000.alpha - 0.5) < 0.02, `half faded at the save: ${atSave.ffff0000.alpha}`);
  const asPlayed = [];
  for (let s = 0; s < 40; s++) {
    played.step();
    asPlayed.push(played.look());
  }
  const forever = asPlayed[39].ff0000ff.count;
  assert.deepEqual(asPlayed[39], { ff0000ff: { count: forever, alpha: 1 } }, 'without a load, both are dead by then');

  const loaded = makeWorld();
  assert.deepEqual(loaded.restore(saved), { ok: true, count: saved.count });
  assert.deepEqual(loaded.look(), atSave, 'before any step, each alpha is the saved one');
  assert.equal(loaded.fading(), true, 'and the renderer is told the alphas move');
  assert.deepEqual(loaded.look(), asPlayed[0], '1 step after the load');
  for (let s = 1; s < 40; s++) {
    loaded.step();
    assert.deepEqual(loaded.look(), asPlayed[s], `${s + 1} steps after the load`);
  }
});

test('particles without a lifespan stay after a load, and none is taken for a fading one', async () => {
  const played = makeWorld();
  played.box(1000, FOREVER);
  played.step();
  const saved = await throughTheFile(played.snapshot());
  assert.ok(saved.count > 10);

  const loaded = makeWorld();
  loaded.restore(saved);
  assert.equal(loaded.fading(), false);
  for (let s = 0; s < 300; s++) loaded.step();
  assert.deepEqual(loaded.look(), { ff0000ff: { count: saved.count, alpha: 1 } });
});

test('each particle keeps its own viscous scale, and its group keeps the one it was made with', async () => {
  const played = makeWorld();
  played.box(1000, FOREVER);
  played.step();
  const loose = played.count();
  played.box(1300, OPAQUE, 0, 0, 8);
  played.step();
  const thick = played.groupAt(1300);
  played.w.use();
  LiquidFun.setViscousScale(2, 3);
  LiquidFun.setViscousScaleRange(loose, loose + 4, 0.5);
  played.step();
  const atSave = played.scales();
  assert.deepEqual([atSave[1], atSave[2], atSave[loose], atSave[loose + 4]], [1, 3, 0.5, 8]);
  const saved = await throughTheFile(played.snapshot());

  const loaded = makeWorld();
  loaded.restore(saved);
  assert.deepEqual(loaded.scales(), atSave);
  assert.equal(loaded.snapshot().groups.viscousScale[thick], 8);

  const plain = makeWorld();
  plain.box(1000, FOREVER);
  plain.step();
  const plainSave = await throughTheFile(plain.snapshot());
  assert.equal(plainSave.viscousScale, null, 'all at the default: no column in the save');
  loaded.restore(plainSave);
  assert.deepEqual(loaded.scales(), new Array(loose).fill(1), 'and a load of it takes every particle back to it');
});

test('each particle is drawn after the load as it was painted', async () => {
  const COLUMNS = ['tint', 'textureId', 'scaleX', 'scaleY', 'baseAlpha', 'rotC', 'rotS', 'layerMask'];
  const played = makeWorld();
  played.box(1000, FOREVER);
  played.step();
  const painted = played.render;
  COLUMNS.forEach((name, k) => painted[name].forEach((_, i, column) => { column[i] = (i % 50) * (k + 1) + 1; }));
  const saved = await throughTheFile(played.snapshot());

  const loaded = makeWorld();
  assert.equal(loaded.restore(saved).ok, true);
  const views = loaded.render;
  assert.equal(views.count[0], saved.count);
  for (const name of COLUMNS) {
    assert.deepEqual(views[name].slice(0, saved.count), painted[name].slice(0, saved.count), name);
  }
});

test('a save of a world whose liquid is all gone leaves none after the load, whatever create() made', async () => {
  const played = makeWorld();
  played.box(1000, OPAQUE, 0.1);
  for (let s = 0; s < 10; s++) played.step();
  assert.deepEqual(played.look(), {}, 'every particle has died');
  const saved = await throughTheFile(played.snapshot());
  assert.equal(saved.count, 0);

  const loaded = makeWorld();
  loaded.box(1000, FOREVER);
  loaded.box(1200, FADING, 1, 1);
  loaded.step();
  assert.ok(loaded.count() > 20);
  assert.deepEqual(loaded.restore(saved), { ok: true, count: 0 });
  assert.deepEqual(loaded.look(), {});
  assert.equal(loaded.fading(), false);
  for (let s = 0; s < 5; s++) loaded.step();
  assert.deepEqual(loaded.look(), {});
  loaded.box(1000, OPAQUE);
  loaded.step();
  assert.ok(loaded.look().ff00ff00.count > 10, 'and the world takes new liquid');
});

test('no physics world: no liquid section', async () => {
  assert.equal(loadPhysicsWorker().context.weedjsSnapshotLiquidFun(), null);
  assert.equal(await throughTheFile(null), null);
});
