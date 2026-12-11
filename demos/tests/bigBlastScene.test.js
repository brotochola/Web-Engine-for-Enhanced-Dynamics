import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';

// The Big Blast demo (demos/bigBlastScene): a blast throws exactly the particles asked for, in a number of calls that does
// not grow with them, each with a height, and its layers hold a blast of their whole capacity. How it looks is seen in Chromium.

const WEED = (await import('../../src/index.js')).default;
const { ParticleEmitter, Decal } = WEED;
const { bigBlast, bigBlastLayers } = await import('../../demos/bigBlastScene/bigBlast.js');

/** The emitGpu calls of one blast. */
function callsOf(particles, radius = 240) {
  const saved = { emitGpu: ParticleEmitter.emitGpu, stamp: Decal.stamp };
  const calls = [];
  ParticleEmitter.emitGpu = (cfg) => calls.push(structuredClone(cfg));
  Decal.stamp = () => 1;
  try {
    bigBlast(1000, 800, { particles, radius });
  } finally {
    Object.assign(ParticleEmitter, { emitGpu: saved.emitGpu });
    Object.assign(Decal, { stamp: saved.stamp });
  }
  return calls;
}

const thrownIn = (calls) => {
  const perLayer = {};
  for (const { layer, count } of calls) perLayer[layer] = (perLayer[layer] ?? 0) + count;
  return perLayer;
};

test('a blast throws the particles asked for, whatever their number, in a few hundred calls', () => {
  for (const particles of [1000, 200000, 2 ** 21]) {
    const calls = callsOf(particles);
    const thrown = calls.reduce((sum, cfg) => sum + cfg.count, 0);
    assert.ok(Math.abs(thrown - particles) <= 3, `${particles} asked, ${thrown} thrown`); // each part rounds
    assert.ok(calls.length < 300, `${calls.length} calls`);
    for (const cfg of calls) assert.ok(Number.isInteger(cfg.count) && cfg.count > 0);
  }
});

test('every particle but the glow on the floor has a height, so it sorts by its place on the floor', () => {
  const flat = callsOf(20000).filter((cfg) => cfg.heighted !== true);
  assert.deepEqual(flat.map((cfg) => cfg.count), [1]);
});

test('more particles are drawn smaller, not over more of the screen', () => {
  const puffsOf = (particles) => callsOf(particles).find((cfg) => cfg.layer === 'blastSmoke').scale.to;
  const few = puffsOf(50000);
  const many = puffsOf(800000);
  assert.ok(Math.abs(few / many - 4) < 0.1, 'sixteen times the puffs, a quarter as wide');
});

test('the layers hold one blast of all they hold, and sort with the entities', () => {
  const most = 2 ** 21;
  const layers = bigBlastLayers(most);
  for (const [name, count] of Object.entries(thrownIn(callsOf(most)))) {
    assert.ok(layers[name].maxParticles >= count - 1, `${name}: ${count} thrown, ${layers[name].maxParticles} held`);
    assert.equal(layers[name].sortWithEntities, true);
  }
});
