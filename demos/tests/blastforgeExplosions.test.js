import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';

// The Blastforge demo's explode(): every preset's GPU emits (fire, smoke, dust, embers) are accepted by GpuParticles
// with finite values, a few dozen calls per blast, and none says where it sorts: the renderer sorts each pixel by the
// floor place (x, y) of the particle it shows. The puffs that rise, and the embers, are heighted particles; the rest
// stay flat on the floor. They must also be drawn where the explosions drew them before they had heights, when the rise
// was a move in y: the tests below write that old model out and compare it, particle by particle, with the one the
// vertex shader's JS twin evaluates, the particles drawn from their calls as the shader draws them. The CPU pieces and
// shake are counted, not run; the scorch lands on the ground's picture, and the light and shockwave in the ground's and
// the field's slots. The draw is checked in Chromium.

const { GpuParticles } = await import('../../src/core/gpuParticles.js');
const { Layer } = await import('../../src/core/layer.js');
const { ParticleEmitter } = await import('../../src/core/particleEmitter.js');
const { Decal } = await import('../../src/core/decal.js');
const { Camera } = await import('../../src/core/camera.js');
const { CLOCK_BYTES, Time } = await import('../../src/core/timeScale.js');
const { seededRandom } = await import('../../src/util/utils.js');
const { SharedResource } = await import('../../src/core/sharedResource.js');
const { SpriteSheetRegistry } = await import('../../src/core/spriteSheetRegistry.js');
const { installAtlas } = await import('../../tests/helpers/atlas.mjs');
const { BLEND_MODES, LAYER_KIND } = await import('../../src/util/configDefaults.js');
const {
  GPU_CALL, GPU_CALL_PARTICLES, GPU_CALL_WORDS, GPU_FLAG, GPU_FRAME_MS, GPU_RECORD_FLOATS, GPU_REC, GPU_RING,
} = await import('../../src/util/gpuParticleLayout.js');
const { gpuParticleRecords } = await import('../../src/util/gpuParticleRecord.js');
const { evaluateGpuParticle } = await import('../../tests/reference/gpuParticleEval.mjs');
const { FIELD_LAYER, PIECES_LAYER, explode, explosionLayers, updateExplosions } = await import('../../demos/blastforgeScene/explosions.js');
const { PRESETS } = await import('../../demos/blastforgeScene/explosionPresets.js');
const { GROUND_LAYER, ScorchMap, groundLayer, resetBlastEffects, scorchSchema } = await import('../../demos/blastforgeScene/blastGround.js');

const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };
/** Where the old, flat version of each call is written, to be compared with the new one. */
const FLAT_LAYER = 'explosionFlatTwin';
const FPS = 60;

function setup({ flatTwin = false } = {}) {
  const layers = {
    ...explosionLayers({ pixelZoom: 3, palette: PRESETS.grenade.palette }),
    [GROUND_LAYER]: groundLayer({ worldWidth: 2048, worldHeight: 1536 }),
  };
  if (flatTwin) {
    const logicOnly = { main: 0, logic: 1, particle: 0 };
    layers[FLAT_LAYER] = { kind: LAYER_KIND.GPU_PARTICLES, zIndex: 9, maxParticles: 131072, gpuRings: logicOnly };
  }
  // The textures the blasts name, as the scene's atlas has them.
  installAtlas({
    animations: { explosionGlow: 1, _whiteCircle: 1 },
    frames: { explosionGlow: { w: 64, h: 64 }, _whiteCircle: { w: 8, h: 8 } },
  });
  const scorchLayout = scorchSchema(2048, 1536);
  ScorchMap.initialize(new SharedArrayBuffer(SharedResource.getBufferSize(scorchLayout)), scorchLayout);
  resetBlastEffects();
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_INS);
  Layer.resolveSharedTextures(); // the ground's scorch picture, as the scene allocates it
  GpuParticles.initializeFromConfig(layers, 1);
  GpuParticles.writerSlot = 1; // the logic worker's ring, as the Detonator emits
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  globalThis.rng = seededRandom(9, 'blastforge');
  const calls = [];
  const pairs = []; // with a flat twin: where each call's rows are, and where its old version's are
  const cpu = { emit: 0, stamp: 0, shake: 0 };
  const saved = { emitGpu: ParticleEmitter.emitGpu, emit: ParticleEmitter.emit, stamp: Decal.stamp, shake: Camera.shake };
  ParticleEmitter.emitGpu = (cfg) => {
    calls.push(structuredClone(cfg));
    // (The sparks and the debris fall to the floor: they were never flat.)
    if (!flatTwin || cfg.gravity > 0) return saved.emitGpu.call(ParticleEmitter, cfg);
    const row = callRowsOf(cfg.layer);
    const generator = globalThis.rng._state;
    const generatorBefore = generator[0];
    const count = saved.emitGpu.call(ParticleEmitter, cfg);
    // The old call draws from the same generator state: the same seeds, so its particles are the same ones.
    generator[0] = generatorBefore;
    const flatRow = callRowsOf(FLAT_LAYER);
    assert.equal(saved.emitGpu.call(ParticleEmitter, flatConfigOf(cfg)), count);
    pairs.push({ cfg: calls[calls.length - 1], layer: cfg.layer, row, flatRow, count });
    return count;
  };
  ParticleEmitter.emit = () => cpu.emit++;
  Decal.stamp = () => cpu.stamp++;
  Camera.shake = () => cpu.shake++;
  return {
    calls,
    pairs,
    cpu,
    restore() {
      Object.assign(ParticleEmitter, { emitGpu: saved.emitGpu, emit: saved.emit });
      Decal.stamp = saved.stamp;
      Camera.shake = saved.shake;
      SpriteSheetRegistry.clearForSceneUnload();
      GpuParticles.reset();
      ScorchMap.reset();
      Layer.reset();
      Time.unbind();
    },
  };
}

/** Every number in a config (ranges included) is finite. */
function finite(cfg, where = '') {
  for (const [key, value] of Object.entries(cfg)) {
    if (typeof value === 'number') assert.ok(Number.isFinite(value), `${where}.${key} = ${value}`);
    else if (value && typeof value === 'object') finite(value, `${where}.${key}`);
  }
}

/** A vec4 uniform of a layer, as the renderer will read it. */
function uniformOf(layerName, name) {
  const layer = Layer.get(layerName);
  const entry = Layer._uniformMaps[layer.id][name];
  return Array.from(Layer._uniformFloats[layer.id].subarray(entry.offset, entry.offset + entry.size));
}

const ringOf = (layer) => GpuParticles.layerOf(layer).rings[1];
const particlesPublished = (layer) => Atomics.load(ringOf(layer).header, GPU_RING.PUBLISHED) >>> 0;
const callRowsOf = (layer) => Atomics.load(ringOf(layer).header, GPU_RING.CALLS) >>> 0;
/** Particle `i` of the call whose first row is `row`, drawn from its recipe as the shaders draw it (GPU_REC). */
function drawnOf(ring, row, i) {
  const rec = new Float32Array(GPU_RECORD_FLOATS);
  const callRow = (row + (i / GPU_CALL_PARTICLES | 0)) & (ring.callRows - 1);
  gpuParticleRecords(ring, callRow, i % GPU_CALL_PARTICLES, 1, rec, new Uint32Array(rec.buffer), 0);
  return rec;
}
const centerOf = (value) => (typeof value === 'number' ? value : (value.min + value.max) / 2);
const shifted = (value, by) => (typeof value === 'number' ? value + by : { min: value.min + by, max: value.max + by });
/** A drag in 1/s, or the middle of its range. */
const dragOf = (cfg) => centerOf(cfg.drag ?? 0);

// ---------------------------------------------------------------------------
// The old model
// ---------------------------------------------------------------------------

/**
 * What the explosions sent before they had heights, from the call they send now. Their particles were flat: gravity
 * pulled on y, so a rise was a move up the screen (negative y) and the sprite sat at its y. A height z, drawn z px
 * higher, is the same as starting z px lower on the screen, and a climb speed vz the same as moving up at vz. The two
 * places where the old code did that by hand: the ground fire's puffs were thrown up at their rise speed (vy =
 * -perFrame(rise)), and the smoke a flame leaves started 4 px up (y - 4).
 */
function flatConfigOf(cfg) {
  const flat = { ...cfg, layer: FLAT_LAYER };
  delete flat.heighted;
  delete flat.z;
  delete flat.vz;
  if (cfg.vz !== undefined) {
    assert.equal(typeof cfg.vz, 'number', 'a climb speed that is a range has no single old vy');
    flat.vy = (cfg.vy ?? 0) - cfg.vz;
  }
  if (cfg.z !== undefined) {
    assert.equal(typeof cfg.z, 'number', 'a start height that is a range has no single old y');
    flat.y = shifted(cfg.y, -cfg.z);
  }
  return flat;
}

/**
 * Ages of a particle's life, as fractions, where the two models are compared: its first frame, the opening where heat
 * and rise are fastest, the middle and its last frames.
 */
const LIFE_FRACTIONS = [0, 0.02, 0.1, 0.25, 0.5, 0.75, 0.98];
/**
 * How far apart two places may be, px. The particles are float32: near 1 000 px two numbers are 6e-5 apart at best, and
 * the flame smoke's start (y - 4 against y with z = 4) differs by one such step. A wrong sign, unit or missing term
 * moves a particle by whole pixels, a thousand times more; the layers draw one texel per pixel at the finest.
 */
const SAME_PLACE_PX = 1e-3;
/** Drawn fields the change leaves alone: the same numbers were drawn, so they are equal in both. */
const UNCHANGED_FIELDS = [
  GPU_REC.X0, GPU_REC.VX, GPU_REC.DRAG, GPU_REC.GRAVITY, GPU_REC.BIRTH, GPU_REC.LIFE, GPU_REC.ALPHA_FROM,
  GPU_REC.SCALE_X_FROM,
];

/**
 * Compares every particle of every call with its flat twin. Returns what it saw, so a test can tell it did not
 * compare nothing.
 */
function compareWithFlat(pairs) {
  const seen = { particles: 0, worstPx: 0, highestLift: 0, risingParticles: 0 };
  const now = {};
  const flat = {};
  const bitsOf = (rec, field) => new Uint32Array(rec.buffer)[field];
  for (const { layer, row, flatRow, count, cfg } of pairs) {
    const ring = ringOf(layer);
    const twin = ringOf(FLAT_LAYER);
    for (let i = 0; i < count; i++) {
      const rec = drawnOf(ring, row, i);
      const old = drawnOf(twin, flatRow, i);
      const where = `${layer} call of ${cfg.count}, particle ${i}`;
      // The same numbers were drawn: what the change did not touch is equal.
      for (const field of UNCHANGED_FIELDS) assert.equal(rec[field], old[field], `${where}: field ${field}`);
      // The puffs that rise (and the embers) have heights; the others are as flat as they were.
      const heighted = (bitsOf(rec, GPU_REC.EASES_T) & GPU_FLAG.HEIGHTED) !== 0;
      assert.equal(heighted, cfg.heighted === true, where + ': heighted');
      assert.ok((bitsOf(old, GPU_REC.EASES_T) & GPU_FLAG.HEIGHTED) === 0, where + ': the old one is flat');
      // Nothing starts on the floor going down, or below it: the height only grows, so a landing never touches it.
      const z0 = rec[GPU_REC.Z0];
      const vz = rec[GPU_REC.VZ];
      const gravity = rec[GPU_REC.GRAVITY];
      assert.ok(z0 >= 0 && vz >= 0 && gravity <= 0, `${where}: z0 ${z0}, vz ${vz}, gravity ${gravity}`);
      if (gravity < 0 || vz > 0) seen.risingParticles++;

      const life = rec[GPU_REC.LIFE];
      for (const fraction of LIFE_FRACTIONS) {
        const age = fraction * life;
        evaluateGpuParticle(rec, 0, rec[GPU_REC.BIRTH] + age, now, 1);
        evaluateGpuParticle(old, 0, old[GPU_REC.BIRTH] + age, flat, 1);
        assert.ok(now.alive && flat.alive, `${where}: alive at ${fraction}`);
        const off = Math.max(Math.abs(now.x - flat.x), Math.abs(now.y - flat.y));
        if (off > seen.worstPx) seen.worstPx = off;
        assert.ok(
          off < SAME_PLACE_PX,
          `${where} at ${fraction} of its life: (${now.x}, ${now.y}) against the old (${flat.x}, ${flat.y})`
        );
        if (now.z > seen.highestLift) seen.highestLift = now.z;
      }
      seen.particles++;
    }
  }
  return seen;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

for (const [key, preset] of Object.entries(PRESETS)) {
  const title = `${preset.name}: GPU emits are finite, heighted when they rise, and say nothing of sorting`;
  test(title, { concurrency: false }, () => {
    const { calls, cpu, restore } = setup();
    try {
      explode(1000, 700, preset);
      assert.ok(calls.length > 0, 'something went off');
      assert.ok(calls.length < 220, `${calls.length} GPU emits for one blast`);
      for (const cfg of calls) {
        finite(cfg, key);
        assert.ok([FIELD_LAYER, PIECES_LAYER].includes(cfg.layer));
        // A puff that rises has a height (x, y: the floor place, z: the height); one that does not is flat on the floor.
        assert.equal(cfg.heighted, cfg.layer === PIECES_LAYER || cfg.gravity < 0, 'the puffs that rise are heighted');
        assert.ok(!('sortY' in cfg), 'the renderer sorts by the particles\' own floor place');
        const delay = cfg.delay?.min ?? cfg.delay ?? 0;
        assert.ok(delay >= 0);
      }
      const field = ringOf(FIELD_LAYER);
      const written = Atomics.load(field.header, GPU_RING.PUBLISHED);
      if (preset.fire + preset.smoke + preset.dust > 0) assert.ok(written > 0, 'field puffs written');
      // A blast's emits are call rows (a call of more than 4 096 puffs is several): at least one an emit, and the rows
      // hold every particle that was written.
      for (const layer of [FIELD_LAYER, PIECES_LAYER]) {
        const ring = ringOf(layer);
        const inLayer = calls.filter((c) => c.layer === layer).length;
        const rows = callRowsOf(layer);
        assert.ok(rows >= inLayer && (rows > 0 || inLayer === 0), `${layer}: ${rows} rows for ${inLayer} emits`);
        let held = 0;
        for (let r = 0; r < rows; r++) {
          const count = ring.callBits[r * GPU_CALL_WORDS + GPU_CALL.COUNT];
          assert.ok(count > 0, `${layer} row ${r} holds particles`);
          assert.ok(Number.isFinite(ring.calls[r * GPU_CALL_WORDS + GPU_CALL.END_F]), `${layer} row ${r} ends`);
          held += count;
        }
        assert.equal(held, particlesPublished(layer), `${layer}: the rows hold the particles`);
      }
      const thrown = (staying) => calls.filter((c) => c.bounces !== undefined && !!c.stayOnTheFloor === staying)
        .reduce((sum, c) => sum + c.count, 0);
      assert.equal(thrown(false), preset.sparks, 'every spark, fading on the floor');
      assert.equal(thrown(true), preset.debris, 'every chunk of debris, staying on it');
      assert.equal(cpu.emit, 0, 'no CPU particles');
      if (preset.scorch > 0) assert.ok(ScorchMap.cells.some((v) => v > 0), 'a scorch mark on the ground picture');
    } finally {
      restore();
    }
  });
}

test('the field and the pieces sort with the entities, and the pieces\' look can be placed', () => {
  const layers = explosionLayers({ pixelZoom: 2, palette: PRESETS.grenade.palette });
  assert.equal(layers[FIELD_LAYER].sortWithEntities, true);
  assert.equal(layers[PIECES_LAYER].sortWithEntities, true);
  // A sorted look layer places its pixels as they are blended: only 'normal' and 'add' add places up as colors.
  assert.ok([BLEND_MODES.NORMAL, BLEND_MODES.ADD].includes(layers[PIECES_LAYER].shader.containerBlend));
  assert.ok([BLEND_MODES.NORMAL, BLEND_MODES.ADD].includes(layers[FIELD_LAYER].shader.containerBlend));
  for (const [name, config] of Object.entries(layers)) assert.ok(!JSON.stringify(config).includes('sortY'), name);
});

for (const [key, preset] of Object.entries(PRESETS)) {
  test(`${preset.name}: every particle is drawn where the flat explosions drew it`, { concurrency: false }, () => {
    const { pairs, restore } = setup({ flatTwin: true });
    try {
      explode(1000, 700, preset, { wind: 30 });
      assert.ok(pairs.length > 0, 'something went off');
      const seen = compareWithFlat(pairs);
      assert.ok(seen.particles > 0);
      // Not a vacuous pass: the rise is in the height, which the screen place subtracts from the floor place.
      assert.ok(seen.risingParticles > 0 && seen.highestLift > 0.5, `${key}: nothing rose (${seen.highestLift} px)`);
    } finally {
      restore();
    }
  });
}

test('a preset with no rise (rise 0) is drawn where the flat one was', { concurrency: false }, () => {
  const { pairs, restore } = setup({ flatTwin: true });
  try {
    // The tuning panel's Rise speed goes down to 0: the fireball, smoke and dust then have no gravity to rise by, so
    // they are flat, and must keep moving along the floor as they did.
    explode(1000, 700, { ...PRESETS.fireball, rise: 0 }, { wind: 30 });
    const seen = compareWithFlat(pairs);
    assert.ok(seen.particles > 1000);
  } finally {
    restore();
  }
});

test('a bigger, windier, thinner blast is drawn where the flat one was', { concurrency: false }, () => {
  const { pairs, restore } = setup({ flatTwin: true });
  try {
    explode(1300, 400, PRESETS.napalm, { size: 1.7, amount: 0.4, wind: -60 });
    const seen = compareWithFlat(pairs);
    assert.ok(seen.particles > 100 && seen.highestLift > 0.5);
  } finally {
    restore();
  }
});

// Each kind of particle rises as it did: the steady rise speed of the old model, and where it started. These are the
// formulas of the explosions before they had heights, written out. A blast of one kind at a time, from a preset that
// has everything, so the calls of a kind are known.
const NOTHING = {
  fire: 0, smoke: 0, dust: 0, embers: 0, flames: 0, flameTime: 0, flash: 0, sparks: 0, debris: 0, secondary: 0,
};
const BLAST = { x: 1000, y: 700 };

/** The steady rise speed a call's particles settle at, px/s: gravity / drag, in the shader's units. */
function riseSpeedOf(cfg) {
  return (-cfg.gravity / ((dragOf(cfg) * GPU_FRAME_MS) / 1000)) * FPS;
}

function blastOf(only) {
  const { calls, restore } = setup();
  try {
    explode(BLAST.x, BLAST.y, { ...PRESETS.barrel, ...NOTHING, ...only });
    return calls;
  } finally {
    restore();
  }
}

function assertRisesAt(calls, risePxPerSecond, what) {
  assert.ok(calls.length > 0, `${what}: no emits`);
  for (const cfg of calls) {
    const [lowest, highest] = Array.isArray(risePxPerSecond) ? risePxPerSecond : [risePxPerSecond, risePxPerSecond];
    const speed = riseSpeedOf(cfg);
    const rises = `${what}: rises at ${speed} px/s, the old ones at ${lowest}-${highest}`;
    assert.ok(speed >= lowest * 0.999 && speed <= highest * 1.001, rises);
    assert.equal(cfg.heighted, true, `${what}: a puff that rises is heighted`);
    assert.ok(cfg.gravity <= 0, `${what}: gravity ${cfg.gravity} pulls it down`);
  }
}

test('each kind of particle rises at the speed it rose at before it had a height', { concurrency: false }, () => {
  const rise = PRESETS.barrel.rise;
  const fireball = blastOf({ fire: 2600 });
  assertRisesAt(fireball, rise * 0.45, 'fireball');
  assert.ok(fireball.every((cfg) => Math.abs(dragOf(cfg) - PRESETS.barrel.drag) < 1e-9), 'keeps its expansion drag');

  const smoke = blastOf({ smoke: 2000 });
  assertRisesAt(smoke, [rise * 0.7, rise * 1.4], 'smoke');
  assert.ok(smoke.every((cfg) => cfg.drag === 0.9));

  assertRisesAt(blastOf({ dust: 420 }), rise * 0.15, 'dust ring');
  assertRisesAt(blastOf({ embers: 150 }), rise * 1.2 + 6, 'embers');

  const flames = blastOf({ flames: 70, flameTime: 2.5 });
  const groundFire = flames.filter((cfg) => cfg.layer === FIELD_LAYER && cfg.drag === 2);
  const flameSmoke = flames.filter((cfg) => cfg.layer === FIELD_LAYER && cfg.drag === 1.5);
  const flameEmbers = flames.filter((cfg) => cfg.layer === PIECES_LAYER);
  assertRisesAt(groundFire, rise * 2.2 + 18, 'ground fire');
  assertRisesAt(flameSmoke, rise * 1.3 + 8, 'the smoke of a flame');
  assertRisesAt(flameEmbers, rise + 14, 'the embers of a flame');
  // Ground fire was thrown up at its rise speed, so it is already at it; it has no push along the floor in y.
  for (const cfg of groundFire) {
    assert.ok(Math.abs(cfg.vz * FPS - (rise * 2.2 + 18)) < 1e-6, 'thrown up at its rise speed');
    assert.equal(cfg.vy, undefined, 'and not along the floor');
  }
  // The smoke of a flame started 4 px higher than the flame: its floor place is the blast's.
  for (const cfg of flameSmoke) {
    assert.equal(cfg.z, 4);
    assert.equal(centerOf(cfg.y), BLAST.y, 'its floor place is not the 4 px up it was drawn at');
    assert.equal(cfg.vy, undefined);
  }
});

test('the opening flash does not move: no push, no rise, no pull; it is a flat puff', { concurrency: false }, () => {
  const flash = blastOf({ flash: 1.3 });
  assert.equal(flash.length, 1);
  const [cfg] = flash;
  assert.equal(cfg.count, 7);
  assert.equal(cfg.heighted, false, 'it does not rise, so it has no height (a heighted one is pulled down)');
  for (const key of ['gravity', 'vx', 'vy', 'vz', 'z', 'speed', 'drag']) assert.equal(cfg[key], undefined, key);
});

test('follow-up blasts go off in game time (updateExplosions), each at its place', { concurrency: false }, () => {
  const { calls, restore } = setup();
  try {
    updateExplosions(1e9); // follow-ups the preset tests left pending
    calls.length = 0;
    explode(500, 500, PRESETS.chain);
    const first = calls.length;
    updateExplosions(10);
    assert.equal(calls.length, first, 'not yet');
    updateExplosions(PRESETS.chain.secondaryDelay * PRESETS.chain.secondary * 1.5 * 1000);
    assert.ok(calls.length > first * 4, 'the chain went off');
    assert.ok(calls.every((cfg) => !('sortY' in cfg)), 'the follow-ups sort by their own particles');
    // Each blast opens with a flash of seven flat puffs, centered on it: the first one's on (500, 500), the follow-ups'
    // around it, further out than the first blast's own radius.
    const flashes = calls.filter((cfg) => cfg.layer === FIELD_LAYER && cfg.count === 7 && cfg.heighted === false);
    assert.equal(flashes.length, 1 + PRESETS.chain.secondary);
    const farFromFirst = PRESETS.chain.radius * 0.5;
    const away = flashes.filter((cfg) => Math.hypot(centerOf(cfg.x) - 500, centerOf(cfg.y) - 500) > farFromFirst);
    assert.equal(away.length, PRESETS.chain.secondary, 'every follow-up is somewhere else');
  } finally {
    restore();
  }
});

test('a blast lights the ground and the field, and bends both with its shockwave, for its life', { concurrency: false }, () => {
  const { restore } = setup();
  try {
    const preset = PRESETS.fireball;
    explode(1000, 700, preset);
    updateExplosions(16);
    for (const layer of [GROUND_LAYER, FIELD_LAYER]) {
      const [x, y, radius, intensity] = uniformOf(layer, 'uLight0');
      assert.deepEqual([x, y], [1000, 700], layer + ': the light at the blast');
      assert.ok(Math.abs(radius - preset.radius * 3.4 * Math.sqrt(preset.light)) < 1e-3 && intensity > 0.5, layer + ': lit');
      const wave = uniformOf(layer, 'uWave0');
      assert.ok(wave[2] > 0 && wave[3] > 0, layer + ': a shockwave ring');
    }
    assert.ok(uniformOf(GROUND_LAYER, 'uHeat0')[3] > 0, 'haze over the fireball');
    // The light lasts 1.5 fireLife + 0.25 s, the wave 0.55 + 0.2 s: both gone a few seconds of game time later.
    for (let i = 0; i < 300; i++) updateExplosions(16.67);
    assert.equal(uniformOf(GROUND_LAYER, 'uLight0')[3], 0, 'the light is out');
    assert.equal(uniformOf(FIELD_LAYER, 'uWave0')[3], 0, 'the wave has passed');
  } finally {
    restore();
  }
});
