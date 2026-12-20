import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';

// The Misty Field demo (demos/mistyFieldScene): the carpet of mist is all laid, once, in a layer nothing else writes
// (a layer forgets its oldest calls as new ones come). How it looks is seen in Chromium.

const WEED = (await import('../../src/index.js')).default;
const { ParticleEmitter, seededRandom } = WEED;

// The presets mist.js defines when it loads, by id: an emitPreset call is read as its preset's config.
const presetConfigs = [];
const define = ParticleEmitter.define;
ParticleEmitter.define = (cfg) => presetConfigs.push(structuredClone(cfg)) - 1;
let mist;
try {
  mist = await import('../../demos/mistyFieldScene/mist.js');
} finally {
  ParticleEmitter.define = define;
}

/** Every emit `emit` makes, literal or preset, as the config it emits. */
function callsOf(emit) {
  const saved = { emit: ParticleEmitter.emit, emitPreset: ParticleEmitter.emitPreset };
  const calls = [];
  ParticleEmitter.emit = (cfg) => calls.push(structuredClone(cfg));
  ParticleEmitter.emitPreset = (preset) => calls.push(presetConfigs[preset]);
  try {
    emit();
  } finally {
    Object.assign(ParticleEmitter, saved);
  }
  return calls;
}

const carpetCalls = (count) => callsOf(() => mist.layMistCarpet(seededRandom(5), count, 4200, 2800));

test('the carpet has about the puffs asked for, they outlast any look at it, and its layer holds them all', () => {
  const calls = carpetCalls(24000);
  const puffs = calls.reduce((sum, cfg) => sum + cfg.count, 0);
  assert.ok(puffs > 23000 && puffs <= 24000, `${puffs} puffs`);
  assert.ok(calls.every((cfg) => cfg.lifespan > 3600000));
  const counts = calls.map((cfg) => cfg.count);
  assert.ok(Math.max(...counts) > 3 * Math.min(...counts), 'thicker in some places than in others');
  const [layer] = new Set(calls.map((cfg) => cfg.layer));
  assert.ok(mist.mistLayers(24000)[layer].maxParticlesPerThread >= puffs);
});

test('nothing but the carpet is written in the carpet\'s layer', () => {
  const [carpetLayer] = new Set(carpetCalls(1000).map((cfg) => cfg.layer));
  const layers = mist.mistLayers(1000);
  const others = callsOf(() => {
    mist.driftMist(5, 4200, 2800);
    mist.breathe(10, 10, 30, 0);
    mist.stirMist(10, 10);
    for (let k = 0; k < 20; k++) mist.feedFire(10, 10);
    mist.lightFireflies(8, 4200, 2800);
  });
  assert.ok(others.length > 20);
  for (const { layer, lifespan } of others) {
    assert.notEqual(layer, carpetLayer);
    assert.ok(layers[layer], layer);
    assert.ok(lifespan.max < 60000);
  }
});
