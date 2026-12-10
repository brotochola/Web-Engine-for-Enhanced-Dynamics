/**
 * The liquid saved and loaded: the host's own save code (weedjsPost.js, physicsApi.js) over the shipped WASM, through
 * the whole file format, into another world.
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
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { packLiquidFunSnapshot } from '../../src/core/save/liquidFunSave.js';
import { bindLiquidFunRender, liquidFunRenderByteSize } from '../../src/render/liquidFunRender.js';
import { SAVE_MAGIC, encodeSave, decodeSave } from '../../src/core/save/entitySaveSnapshot.js';

const read = (path) => readFileSync(new URL(`../../src/box2d/${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const apiSource = read('physicsApi.js');
const post = read('weedjsPost.js');
/** A function of weedjsPost.js, by name (its own indent closes it). */
function functionText(name) {
  const from = post.indexOf(`  function ${name}(`);
  assert.ok(from > 0, `${name} is missing`);
  return post.slice(from, post.indexOf('\n  }\n', from) + 5);
}
const saveCode = `${functionText('weedjsSnapshotLiquidFun')}\n${functionText('weedjsRestoreLiquidFun')}`;

const STEP = 1 / 60;

/** The host's save code on a world, with the particles' render columns or without. */
const makeHost = new Function('world', 'liquidFunViews = null', `
  let liquidFunFading = false, liquidFunPaintedHighWater = 0;
  const liquidFunGroupsViews = null, hostEntityCount = 0;
  const syncBodies = () => {}, drainCommands = () => {}, bumpLiquidFunStatics = () => {};
  ${saveCode}
  return { snapshot: weedjsSnapshotLiquidFun, restore: weedjsRestoreLiquidFun, fading: () => liquidFunFading };
`);

/** A liquid world without gravity, and the host's save code on it. */
function makeWorld() {
  const { memory, fn } = instantiateBox2dWasm([], { pages: 1024 });
  const Module = { cwrap: (name) => fn(name), HEAPF32: new Float32Array(memory.buffer), HEAP32: new Int32Array(memory.buffer) };
  Module._malloc = fn('malloc');
  Module._free = fn('free');
  const { PhysicsWorld } = new Function('Module', `${apiSource}\nreturn createPhysicsApi(Module);`)(Module);
  const world = new PhysicsWorld(0, 0, { lengthUnitsPerMeter: 100, numberOfPhysicsWorkers: 1 });
  world.bindBuffers(16, 0);
  world.createParticleSystem(10, 1000);
  const host = makeHost(world);
  /** A 60 px box of particles at x, `life` seconds long (0: for ever), of colour `color`. */
  const box = (x, color, life = 0, fade = 0, viscous = 1) => world.createParticleGroupBox(
    x, 0, 30, 30, 0, 0, 0.5, life, life, fade, viscous, 0, 0, 0, 0, 0, 0, color,
  );
  /** Every particle's viscous scale, in order. */
  const scales = () => [...new Float32Array(memory.buffer, world.getParticleViscousScaleByteOffset(), world.getParticleCount())];
  /** How many particles of each colour are left, and the alpha of each colour's first. */
  const look = () => {
    const n = world.getParticleCount();
    const colors = new Uint32Array(memory.buffer, world.getParticleColorByteOffset(), n);
    const alphas = new Float32Array(memory.buffer, world.getParticleAlphaByteOffset(), n);
    const out = {};
    for (let i = 0; i < n; i++) (out[colors[i].toString(16)] ??= { count: 0, alpha: alphas[i] }).count++;
    return out;
  };
  return { world, host, box, look, scales };
}

/** What a load hands the host: the snapshot packed, written to a file and read. */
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
  played.box(0, FOREVER);
  played.box(200, FADING, 1, 1);
  played.box(400, OPAQUE, 1, 0);
  for (let s = 0; s < 30; s++) played.world.step(STEP, 4);
  const saved = await throughTheFile(played.host.snapshot());
  const atSave = played.look();
  assert.ok(Math.abs(atSave.ffff0000.alpha - 0.5) < 0.02, `half faded at the save: ${atSave.ffff0000.alpha}`);
  const asPlayed = [];
  for (let s = 0; s < 40; s++) {
    played.world.step(STEP, 4);
    asPlayed.push(played.look());
  }
  const forever = asPlayed[39].ff0000ff.count;
  assert.deepEqual(asPlayed[39], { ff0000ff: { count: forever, alpha: 1 } }, 'without a load, both are dead by then');

  const loaded = makeWorld();
  assert.deepEqual(loaded.host.restore(saved), { ok: true, count: saved.count });
  assert.deepEqual(loaded.look(), atSave, 'before any step, each alpha is the saved one');
  assert.equal(loaded.host.fading(), true, 'and the renderer is told the alphas move');
  for (let s = 0; s < 40; s++) {
    loaded.world.step(STEP, 4);
    assert.deepEqual(loaded.look(), asPlayed[s], `${s + 1} steps after the load`);
  }
});

test('particles without a lifespan stay after a load, and none is taken for a fading one', async () => {
  const played = makeWorld();
  played.box(0, FOREVER);
  played.world.step(STEP, 4);
  const saved = await throughTheFile(played.host.snapshot());
  assert.ok(saved.count > 10);

  const loaded = makeWorld();
  loaded.host.restore(saved);
  assert.equal(loaded.host.fading(), false);
  for (let s = 0; s < 300; s++) loaded.world.step(STEP, 4);
  assert.deepEqual(loaded.look(), { ff0000ff: { count: saved.count, alpha: 1 } });
});

test('each particle keeps its own viscous scale, and its group keeps the one it was made with', async () => {
  const played = makeWorld();
  played.box(0, FOREVER);
  const loose = played.world.getParticleCount();
  const thick = played.box(200, OPAQUE, 0, 0, 8);
  played.world.setParticleViscousScale(2, 3);
  played.world.setParticleViscousScaleRange(loose, loose + 4, 0.5);
  const atSave = played.scales();
  assert.deepEqual([atSave[1], atSave[2], atSave[loose], atSave[loose + 4]], [1, 3, 0.5, 8]);
  const snapshot = played.host.snapshot();
  const saved = await throughTheFile(snapshot);

  const loaded = makeWorld();
  loaded.host.restore(saved);
  assert.deepEqual(loaded.scales(), atSave);
  assert.equal(loaded.host.snapshot().groups.viscousScale[thick], 8);

  const plain = makeWorld();
  plain.box(0, FOREVER);
  const plainSave = await throughTheFile(plain.host.snapshot());
  assert.equal(plainSave.viscousScale, null, 'all at the default: no column in the save');
  loaded.host.restore(plainSave);
  assert.deepEqual(loaded.scales(), new Array(loose).fill(1), 'and a load of it takes every particle back to it');
});

test('each particle is drawn after the load as it was painted', async () => {
  const COLUMNS = ['tint', 'textureId', 'scaleX', 'scaleY', 'baseAlpha', 'rotC', 'rotS', 'layerMask'];
  const makeViews = () => bindLiquidFunRender(new SharedArrayBuffer(liquidFunRenderByteSize(1000)), 1000);
  const played = makeWorld();
  played.box(0, FOREVER);
  const painted = makeViews();
  COLUMNS.forEach((name, k) => painted[name].forEach((_, i, column) => { column[i] = (i % 50) * (k + 1) + 1; }));
  const saved = await throughTheFile(makeHost(played.world, painted).snapshot());

  const loaded = makeWorld();
  const views = makeViews();
  assert.equal(makeHost(loaded.world, views).restore(saved).ok, true);
  assert.equal(views.count[0], saved.count);
  for (const name of COLUMNS) {
    assert.deepEqual(views[name].slice(0, saved.count), painted[name].slice(0, saved.count), name);
  }
});

test('a save of a world whose liquid is all gone leaves none after the load, whatever create() made', async () => {
  const played = makeWorld();
  played.box(0, OPAQUE, 0.1);
  for (let s = 0; s < 10; s++) played.world.step(STEP, 4);
  assert.deepEqual(played.look(), {}, 'every particle has died');
  const saved = await throughTheFile(played.host.snapshot());
  assert.equal(saved.count, 0);

  const loaded = makeWorld();
  loaded.box(0, FOREVER);
  loaded.box(200, FADING, 1, 1);
  assert.ok(loaded.world.getParticleCount() > 20);
  assert.deepEqual(loaded.host.restore(saved), { ok: true, count: 0 });
  assert.deepEqual(loaded.look(), {});
  assert.equal(loaded.host.fading(), false);
  for (let s = 0; s < 5; s++) loaded.world.step(STEP, 4);
  assert.deepEqual(loaded.look(), {});
  loaded.box(0, OPAQUE);
  loaded.world.step(STEP, 4);
  assert.ok(loaded.look().ff00ff00.count > 10, 'and the world takes new liquid');
});

test('no physics world: no liquid section', async () => {
  assert.equal(makeHost(null).snapshot(), null);
  assert.equal(await throughTheFile(null), null);
});
