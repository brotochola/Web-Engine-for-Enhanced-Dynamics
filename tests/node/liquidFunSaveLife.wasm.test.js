/**
 * A LiquidFun particle with a lifespan, saved and loaded: it dies when it would have, and a fading one goes on from the
 * alpha it had. A save held no lifespans, so such a particle lived for ever after a load, opaque. The host's own save
 * code (weedjsPost.js, physicsApi.js) over the shipped WASM, through the whole file format, into another world.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { packLiquidFunSnapshot, unpackLiquidFunSnapshot } from '../../src/core/save/liquidFunSave.js';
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
  const host = new Function('world', `
    let liquidFunFading = false;
    const liquidFunViews = null, liquidFunGroupsViews = null, hostEntityCount = 0;
    const syncBodies = () => {}, drainCommands = () => {};
    ${saveCode}
    return { snapshot: weedjsSnapshotLiquidFun, restore: weedjsRestoreLiquidFun, fading: () => liquidFunFading };
  `)(world);
  /** A 60 px box of particles at x, `life` seconds long (0: for ever), of colour `color`. */
  const box = (x, color, life = 0, fade = 0) => world.createParticleGroupBox(
    x, 0, 30, 30, 0, 0, 0.5, life, life, fade, 1, 0, 0, 0, 0, 0, 0, color,
  );
  /** How many particles of each colour are left, and the alpha of each colour's first. */
  const look = () => {
    const n = world.getParticleCount();
    const colors = new Uint32Array(memory.buffer, world.getParticleColorByteOffset(), n);
    const alphas = new Float32Array(memory.buffer, world.getParticleAlphaByteOffset(), n);
    const out = {};
    for (let i = 0; i < n; i++) (out[colors[i].toString(16)] ??= { count: 0, alpha: alphas[i] }).count++;
    return out;
  };
  return { world, host, box, look };
}

/** What a load hands the host: the snapshot packed, written to a file, read and unpacked. */
async function throughTheFile(snapshot) {
  const file = await encodeSave({
    magic: SAVE_MAGIC, sceneName: 'Liquid', camera: null, sun: null, entities: [], joints: [],
    liquidFun: packLiquidFunSnapshot(snapshot),
  });
  return unpackLiquidFunSnapshot((await decodeSave(file)).liquidFun);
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
