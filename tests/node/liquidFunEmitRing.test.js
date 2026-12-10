/**
 * An emission is several commands of the physics ring (its spacing and tint, its lifespan, its layers, its user data,
 * then the create that takes them). The ring is every thread's: the commands of two emissions made at once may not mix,
 * and one the full ring cannot hold is left out whole.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { bindCommandRing, createCommandRingSab, drainCommandRing, enqueueSetAwake } from '../../src/box2d/box2dCommandRing.js';
import { LiquidFun } from '../../src/core/liquidFun.js';

/** The emission of one writer: every value says whose it is. */
function emitAs(writer) {
  LiquidFun.createParticleCircle({
    posX: writer, posY: 0, radius: 8, tint: writer, userData: writer, lifespan: writer * 1000,
    scale: writer, lightRadius: writer * 10,
  });
  LiquidFun.createParticle({ x: writer, y: 0, userData: writer });
}

/** What physics takes for each create, as weedjsPost.js reads it: the settings since the last create. */
function drainEmissions(sab) {
  const taken = [];
  let set = {};
  const take = (kind, x) => {
    taken.push({ kind, x, ...set });
    set = {};
  };
  drainCommandRing(new Int32Array(sab), new Float32Array(sab), {
    setLiquidFunEmit: (packed, spacing, strength, tint) => { set.tint = tint; },
    setLiquidFunLifespan: (min) => { set.life = min; },
    setLiquidFunScale: (min) => { set.scale = min; },
    setLiquidFunLight: (intensity) => { set.light = intensity; },
    setLiquidFunPayload: (userData) => { set.userData = userData; },
    createParticleGroupCircle: (systemId, x) => take('circle', x),
    createParticle: (flags, x) => take('one', x),
  });
  return taken;
}

const expected = (kind, x) => (kind === 'circle'
  ? { kind, x, tint: x, life: x, scale: x, light: x * x, userData: x }
  : { kind, x, userData: x });

if (!isMainThread) {
  const { sab, gate, writer, count } = workerData;
  bindCommandRing(sab);
  parentPort.postMessage('ready');
  Atomics.wait(new Int32Array(gate), 0, 0);
  for (let i = 0; i < count; i++) emitAs(writer);
  parentPort.close();
} else {
  test('two threads emitting at once: each create takes its own settings', async () => {
    const count = 2000;
    const sab = createCommandRingSab(2 * count * 10);
    const gate = new SharedArrayBuffer(4);
    const workers = [1, 2].map((writer) => new Worker(fileURLToPath(import.meta.url), { workerData: { sab, gate, writer, count } }));
    const ended = workers.map((w) => new Promise((resolve, reject) => {
      w.on('exit', resolve);
      w.on('error', reject);
    }));
    await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
    Atomics.store(new Int32Array(gate), 0, 1);
    Atomics.notify(new Int32Array(gate), 0);
    await Promise.all(ended);

    const taken = drainEmissions(sab);
    assert.equal(taken.length, 2 * count * 2);
    let mixed = 0;
    for (const t of taken) {
      try {
        assert.deepEqual(t, expected(t.kind, t.x));
      } catch {
        mixed++;
      }
    }
    assert.equal(mixed, 0, `${mixed} of ${taken.length} creates took another emission's settings`);
  });

  test('an emission the ring has no room for is left out whole, and the next one keeps its own', () => {
    const sab = createCommandRingSab(64);
    bindCommandRing(sab);
    for (let i = 0; i < 60; i++) enqueueSetAwake(i, true);
    emitAs(1); // four slots left: its circle needs seven, its single particle two
    const first = drainEmissions(sab);
    assert.deepEqual(first, [expected('one', 1)]);

    emitAs(2);
    assert.deepEqual(drainEmissions(sab), [expected('circle', 2), expected('one', 2)]);
    bindCommandRing(null);
  });
}
