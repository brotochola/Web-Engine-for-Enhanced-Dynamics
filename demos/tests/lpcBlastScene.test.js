import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import '../../tests/helpers/registerWebRoot.mjs';

// The LPC Blast demo (demos/lpcBlastScene): the people it loads (demos/img/lpc), only with the actions it plays, the
// body parts a burst throws (their atlas frames and where they start on the body, from the real files), each part's
// spin (the particle worker stamps it turned as it lands, after the blood), the guts (pink, a burst only) and the blood
// and their heading, a burst in the air, the red bleeding in flight, on landing and on hits, the gore layer (every emit
// goes into it with a lifespan past its flight, and its ring holds 300 people bursting at once) and the knobs' defaults
// against the blasts' kicks. The flight, the push, the hits, the light and the stains are seen in Chromium.

const WEED = (await import('../../src/index.js')).default;
const { lpcPieceAsset, pieceSheetJson, LPC_DIRECTIONS } = await import('../../src/core/animationClips.js');
const { decodeLpc } = await import('../../src/core/lpcFile.js');
const { AdobeAnimRegistry } = await import('../../src/core/adobeAnimRegistry.js');
const { ParticleEmitChain, ParticleEmitter } = await import('../../src/core/particleEmitter.js');
const { ARG_SPEED_FACTOR, ARG_VZ, EMIT_ARGS, clearEmitArgs, takeChain } = await import('../../src/core/emitArgs.js');
const { Decal } = await import('../../src/core/decal.js');
const { resetWarnOnce } = await import('../../src/util/dxWarn.js');
const { checkFirstInstance } = await import('../../src/core/debug/devChecks.js');
const { LAYER_KIND } = await import('../../src/util/configDefaults.js');
const { GPU_FRAME_MS, gpuLayerLayout, gpuRingCapacity } =
  await import('../../src/util/gpuParticleLayout.js');
const { PX_S, PX_S2 } = await import('../../tests/helpers/particleUnits.mjs');

/** A frame of the GPU's particles (framesUntilLanding steps them), ms. */
const FRAME_MS = GPU_FRAME_MS;

/** The config of each preset the gore defines, by its id: catchGore() reads what a burst throws from them. */
const PRESET_CONFIGS = new Map();
const define = ParticleEmitter.define;
ParticleEmitter.define = function keepConfig(config) {
  const id = define.call(this, config);
  PRESET_CONFIGS.set(id, config);
  return id;
};

const {
  BLOOD_DARK, BLOOD_RED, GORE_LAYER, GORE_LIFESPAN_MS, GUTS_PINK, GUTS_RED, blownParts, bleedInFlight,
  bleedOnHit, bleedOnLanding, burstIntoGibs,
} = await import('../../demos/lpcBlastScene/gore.js');
const {
  ACTIONS_PLAYED, DEFAULT_PEOPLE, EXCLUDED_ACTIONS, GORE_MAX_PARTICLES, GORE_PARTICLES_PER_BODY, GORE_PEOPLE_AT_ONCE,
  KNOBS, LPC_PEOPLE, LpcBlastScene, PRESET_LIST, Person, blastRadiusOf, coreKickOf, pickPeople,
} = await import('../../demos/lpcBlastScene/lpcBlastScene.js');

/** These people as the engine reads them, with the actions the scene plays only: name -> { doc, asset }. */
async function loadPeople(names) {
  const people = new Map();
  for (const name of names) {
    const { doc } = await decodeLpc(readFileSync(new URL(`../img/lpc/${name}.lpc`, import.meta.url)));
    people.set(name, { doc, asset: lpcPieceAsset(name, doc, EXCLUDED_ACTIONS) });
  }
  return people;
}

/** The scene's default people. */
const PEOPLE = await loadPeople(DEFAULT_PEOPLE);

/** `people` registered as the scene's assets while `run` runs (blownParts reads the registry, as in a worker). */
async function withPeople(run, people = PEOPLE) {
  for (const [name, { asset }] of people) AdobeAnimRegistry.register(name, asset);
  try {
    return await run();
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
  }
}

test('the people are demos/img/lpc\'s 47; the crowd mixes 6 men, 6 women and the police by default', () => {
  const index = JSON.parse(readFileSync(new URL('../img/lpc/index.json', import.meta.url), 'utf8'));
  assert.deepEqual(LPC_PEOPLE, index.characters.map((file) => file.replace(/\.lpc$/, '')));
  assert.deepEqual(DEFAULT_PEOPLE, ['m01', 'w01', 'm02', 'w02', 'm03', 'w03', 'm04', 'w04', 'm05', 'w05', 'm06', 'w06',
    'police-man', 'police-woman', 'police-classic-man', 'police-classic-woman']);
  const entry = (name) => ({ url: `/demos/img/lpc/${name}.lpc`, excludedActions: EXCLUDED_ACTIONS });
  const byDefault = Object.fromEntries(DEFAULT_PEOPLE.map((name) => [name, entry(name)]));
  assert.deepEqual(pickPeople(null), byDefault);
  assert.deepEqual(pickPeople('nobody'), byDefault);
  assert.deepEqual(Object.keys(pickPeople('all')), LPC_PEOPLE);
  assert.deepEqual(pickPeople('w03, police-man'), { w03: entry('w03'), 'police-man': entry('police-man') });
  // No ?people= here: the scene loads the default people.
  assert.deepEqual(LpcBlastScene.assets.LpcCharacters, byDefault);
});

test('each person loads the actions the scene plays and no other: excludedActions names all the rest of its file', () => {
  const saved = console.warn;
  const lines = [];
  console.warn = (...a) => lines.push(a.join(' '));
  try {
    resetWarnOnce();
    for (const [name, { doc, asset }] of PEOPLE) {
      const fileActions = Object.keys(doc.actions);
      assert.deepEqual([...fileActions].sort(), [...ACTIONS_PLAYED, ...EXCLUDED_ACTIONS].sort(), `${name}: every action listed`);
      assert.deepEqual([...asset.lpcActions].sort(), [...ACTIONS_PLAYED].sort(), `${name} plays what the scene plays`);
      // get_up starts kneeling (the generator leaves the lying frame out: the fall before it ends there).
      assert.equal(doc.actions.get_up.directions.down[0].f, 'hurt_4', name);
    }
  } finally {
    console.warn = saved;
  }
  assert.deepEqual(lines, [], 'no name of excludedActions is missing from a file');
});

test('the knobs\' defaults (the owner\'s): a grenade bursts the people at its core, and the knobs sit in their ranges', () => {
  const kickOf = (key) => coreKickOf(blastRadiusOf(PRESET_LIST.find((p) => p.name.toLowerCase().startsWith(key)), 1));
  const { fallKick, flyKick, burstKick, toughnessSpread } = Object.fromEntries(Object.entries(KNOBS).map(([k, v]) => [k, v.value]));
  const toughest = 1 + toughnessSpread;
  assert.ok(fallKick < flyKick && flyKick < burstKick);
  assert.ok(kickOf('grenade') >= burstKick * toughest, 'a grenade bursts even the toughest at its core');
  for (const knob of Object.values(KNOBS)) assert.ok(knob.value >= knob.min && knob.value <= knob.max, knob.label);
});

test('the scene builds with no warning, and no field of its entities hides an accessor', () => {
  const saved = { warn: console.warn, error: console.error };
  const lines = [];
  console.warn = (...a) => lines.push(`W ${a.join(' ')}`);
  console.error = (...a) => lines.push(`E ${a.join(' ')}`);
  try {
    resetWarnOnce();
    const scene = new LpcBlastScene({});
    for (const r of scene.registeredClasses) {
      if (r.count > 0) checkFirstInstance(new r.class(r.startIndex, scene.config, null, { page: true }));
    }
    assert.ok(scene.registeredClasses.some((r) => r.class.name === 'Person' && r.count > 0));
  } finally {
    Object.assign(console, saved);
  }
  assert.deepEqual(lines, []);
  assert.equal(typeof WEED.Box2d.explode, 'function');
});

test('every person plays the scene actions and has blown parts, each an atlas frame of its own name', async () => {
  await withPeople(() => {
    for (const [name, { doc, asset }] of PEOPLE) {
      for (const action of ACTIONS_PLAYED) assert.ok(asset.lpcActions.includes(action), `${name} plays ${action}`);
      const sheet = pieceSheetJson(asset, doc.meta.size);
      for (const dir of LPC_DIRECTIONS) {
        const parts = blownParts(name, dir);
        const fromFile = Object.values(asset.lpcParts.blown[dir]).flat();
        assert.ok(parts.length >= 9, `${name} ${dir}: ${parts.length} parts`);
        assert.deepEqual(parts.map(({ texture, x, y }) => ({ texture, x, y })), fromFile.map(({ texture, x, y }) => ({ texture, x, y })));
        for (const part of parts) assert.equal(PRESET_CONFIGS.get(part.thrown).texture, part.texture, 'each has a preset that throws it');
        const head = `${name}_part_blown_${dir}_head`;
        assert.ok(parts.some((part) => part.texture.startsWith(head)), `${name} ${dir} loses its head`);
        for (const part of parts) {
          assert.ok(part.texture.startsWith(`${name}_part_blown_${dir}_`), part.texture);
          assert.ok(part.y < 0, `${part.texture} rests above the feet`);
          // The atlas name is the character's sheet and the part's animation (setSprite(name, 'part_blown_...')).
          const alias = part.texture.slice(name.length + 1);
          assert.ok(sheet.animations[alias]?.length === 1, `${part.texture} is a frame of the atlas`);
        }
      }
    }
  });
});

test('a character without blown parts bursts into blood alone, with one warning', () => {
  const saved = console.warn;
  const lines = [];
  console.warn = (...a) => lines.push(a.join(' '));
  try {
    assert.deepEqual(blownParts('ghost', 'down'), []);
    assert.deepEqual(blownParts('ghost', 'left'), []);
  } finally {
    console.warn = saved;
  }
  assert.equal(lines.length, 1);
  assert.match(lines[0], /ghost has no parts\.blown/);
});

/**
 * The frame (of GPU_FRAME_MS) on which a particle with height lands for good, a frame at a time: the rule its floor on
 * the GPU stands for (tests/reference/steppedParticles.mjs). Gravity first, then it moves while in the air (z > 0) or
 * rising; on the floor, falling, it bounces while it has bounces and the rebound beats two frames of gravity, else it
 * lands. It steps in the recipe's units: a config's px/s and px/s² come in divided by PX_S and PX_S2 (landingFrame).
 * @param {number} z height, px of height (positive up)
 * @param {number} vz px of height/frame (positive up)
 * @param {number} gravity px of height/frame², taken from vz
 * @param {number} bounces
 * @param {number} bounciness
 * @returns {number}
 */
function framesUntilLanding(z, vz, gravity, bounces, bounciness) {
  const minRebound = gravity > 0.025 ? gravity * 2 : 0.05;
  for (let frame = 1; frame < 10000; frame++) {
    vz -= gravity;
    if (z > 0 || vz > 0) {
      z += vz;
      continue;
    }
    if (bounces > 0 && vz < 0 && -vz * bounciness > minRebound) {
      bounces--;
      vz = -vz * bounciness;
      z = vz;
      continue;
    }
    return frame;
  }
  return 10000;
}

test('framesUntilLanding steps a particle: fall, bounce, land', () => {
  // From 10 px up, at rest: z = 10 - 0.1 k (k + 1) reaches the floor on frame 10, which lands it on frame 11.
  assert.equal(framesUntilLanding(10, 0, 0.2, 0, 0.5), 11);
  // A rebound weaker than two frames of gravity is a landing; a stronger one flies again.
  assert.equal(framesUntilLanding(10, 0, 0.2, 1, 0.1), 11);
  assert.ok(framesUntilLanding(10, 0, 0.2, 1, 0.5) > 11);
  // Thrown up, it rises first.
  assert.ok(framesUntilLanding(10, 4, 0.2, 0, 0) > 40);
});

/**
 * framesUntilLanding of a particle `z` px up thrown at `vz` px of height/s, with `gravity` px of height/s² (a config's
 * units): its frame of GPU_FRAME_MS.
 */
const landingFrame = (z, vz, gravity, bounces, bounciness) =>
  framesUntilLanding(z, vz / PX_S, gravity / PX_S2, bounces, bounciness);

const lowest = (value) => (typeof value === 'number' ? value : value.min);
/** A key's highest value: the number itself, or a range's top. */
const highest = (value) => (typeof value === 'number' ? value : value.max);
const rangeOf = (value, change) => ({ min: change(lowest(value)), max: change(highest(value)) });

/**
 * The config a preset's emit amounts to: its own, at the place, the heading, the count and the overrides the emit gives,
 * in a config's units (a chain's vz is px/frame in EMIT_ARGS, where takeChain leaves it: back to px/s).
 * @returns {object}
 */
function asEmitted(preset, x, y, z, count, dirX, dirY) {
  const config = PRESET_CONFIGS.get(preset);
  const at = (key, place) => rangeOf(config[key] ?? 0, (v) => v + place);
  const speed = rangeOf(config.speed, (v) => v * EMIT_ARGS[ARG_SPEED_FACTOR]);
  const vz = Number.isNaN(EMIT_ARGS[ARG_VZ]) ? config.vz : EMIT_ARGS[ARG_VZ] * PX_S;
  return { ...config, x: at('x', x), y: at('y', y), z: at('z', z), count, dirX, dirY, speed, vz };
}

/** Runs `run({ emits, stamps })` with the emits and Decal.stamp caught: every emit as the config it amounts to. */
async function catchGore(run) {
  const emits = [];
  const stamps = [];
  const saved = {
    emit: ParticleEmitter.emit, emitPreset: ParticleEmitter.emitPreset, chainEmitPreset: ParticleEmitChain.emitPreset, stamp: Decal.stamp,
  };
  ParticleEmitter.emit = (cfg) => {
    emits.push(structuredClone(cfg));
    return cfg.count;
  };
  ParticleEmitter.emitPreset = (preset, x, y, z, count, dirX, dirY) => {
    emits.push(asEmitted(preset, x, y, z, count, dirX, dirY));
    clearEmitArgs();
    return count;
  };
  // A with* chain's emit: its overrides are this emit's.
  ParticleEmitChain.emitPreset = (...args) => {
    takeChain();
    return ParticleEmitter.emitPreset(...args);
  };
  Decal.stamp = (cfg) => {
    stamps.push({ ...cfg });
    return 1;
  };
  try {
    await run({ emits, stamps });
  } finally {
    ParticleEmitter.emit = saved.emit;
    ParticleEmitter.emitPreset = saved.emitPreset;
    ParticleEmitChain.emitPreset = saved.chainEmitPreset;
    Decal.stamp = saved.stamp;
  }
}

const topOf = (cfg) => highest(cfg.z);
const sameTint = (cfg, tone) => cfg.tint?.min === tone.min && cfg.tint?.max === tone.max;
/** Whether an emit is red blood: all a person bleeding (in flight, landing, on a hit) shows. Pink is guts. */
const isRed = (cfg) => sameTint(cfg, BLOOD_RED) || sameTint(cfg, BLOOD_DARK);
/** Whether an emit is a burst's blood and pulped guts (the parts are not tinted; the bits of guts have their tones). */
const isBlood = (cfg) => isRed(cfg) || sameTint(cfg, GUTS_RED);

test('a burst: parts spin, land on top of the blood and stay in view; guts and blood fly along the push', async () => {
  await catchGore(async ({ emits, stamps }) => {
    // w01 facing left: a head of two pieces.
    const burst = (kick, z = 0, bloodAmount = 1) => {
      emits.length = 0;
      stamps.length = 0;
      const where = { x: 500, y: 400, z, character: 'w01', direction: 'left' };
      return burstIntoGibs({ ...where, kickX: kick, kickY: 0, gibKick: 500, bloodAmount });
    };
    await withPeople(() => {
      const atThreshold = burst(500);
      const parts = emits.filter((cfg) => cfg.texture.startsWith('w01_part_blown_left_'));
      assert.equal(parts.length, blownParts('w01', 'left').length);
      assert.ok(parts.some((cfg) => cfg.texture === 'w01_part_blown_left_head_1'), 'both pieces of the head fly');
      // The latest any burst drop (mist, spray, splats: a range of heights) can land: its highest start, highest throw.
      const trail = (cfg) => lowest(cfg.z) === highest(cfg.z);
      const drops = emits.filter((cfg) => cfg.texture === '_whiteCircle' && !trail(cfg));
      assert.ok(drops.length > 0);
      const lastDrop = Math.max(...drops.map((cfg) => landingFrame(cfg.z.max, cfg.vz.max, cfg.gravity, 0, 0)));
      for (const part of parts) {
        const landing = landingFrame(lowest(part.z), part.vz, part.gravity, part.bounces, part.bounciness);
        assert.ok(landing > lastDrop, `${part.texture} lands on frame ${landing}, after the blood (${lastDrop})`);
        assert.deepEqual(part.rotation, { min: 0, max: Math.PI * 2 }, `${part.texture} starts at any angle`);
        const { min, max } = part.angularVelocity;
        assert.equal(Math.sign(min), Math.sign(max), `${part.texture} spins one way`);
        const TURN = Math.PI * 2;
        for (const spin of [min, max]) assert.ok(Math.abs(spin) >= TURN && Math.abs(spin) <= 3 * TURN, `${part.texture} spins one to three turns a second (${spin} rad/s)`);
        assert.ok(part.speed.min > 0 && part.dirX > 0, `${part.texture} flies along the kick (+x)`);
      }
      for (const cfg of emits) {
        assert.equal(cfg.stayOnTheFloor, true);
        assert.ok(topOf(cfg) > 0, `${cfg.texture} starts in the air`);
        if (cfg.dirX !== undefined) assert.ok(cfg.dirX > 0, `${cfg.texture} heads along the kick (+x), away from the blast`);
      }
      // A burst's drops run from pink (pulped guts) to dark red; its bits of guts are light pink, most of them.
      const tints = emits.filter((cfg) => cfg.texture === '_whiteCircle').map((cfg) => cfg.tint);
      assert.ok(tints.some((t) => t.min === GUTS_RED.min) && tints.some((t) => t.max === BLOOD_DARK.max));
      const guts = emits.filter((cfg) => cfg.texture === '_white');
      assert.ok(guts.some((cfg) => sameTint(cfg, GUTS_PINK)), 'light pink bits of guts');
      assert.ok(guts.reduce((n, cfg) => n + cfg.count, 0) >= 30, 'some thirty bits of guts');
      assert.equal(stamps.length, 4);
      for (const stamp of stamps) assert.equal(stamp.texture, '_whiteCircle_64x64');
      // Enough to read as gore, not so much it buries the parts.
      assert.ok(atThreshold > 250 && atThreshold < 500, `${atThreshold} particles at the threshold`);
      assert.ok(burst(1000) > atThreshold * 1.5, 'a kick twice the threshold throws half as much again');
      // The panel's Blood at 0: the parts and the bits of guts, no blood, no pool.
      burst(500, 0, 0);
      assert.ok(emits.length > 0 && emits.every((cfg) => !isBlood(cfg)), 'no blood');
      assert.equal(stamps.length, 0);
      // Burst in the air, 40 px up: every part and drop starts 40 px higher than on the ground.
      burst(500, 0);
      const onGround = emits.map(topOf);
      burst(500, 40);
      const inAir = emits.map(topOf);
      assert.equal(inAir.length, onGround.length);
      // (within 1 px: on the ground a part is started at least 1 px up)
      inAir.forEach((z, k) => assert.ok(Math.abs(z - (onGround[k] + 40)) <= 1, `emit ${k}: ${onGround[k]} -> ${z}`));
    });
  });
});

test('a thrown person bleeds as it flies: about 70 drops a second from its chest, slower than its body', async () => {
  await catchGore(({ emits }) => {
    const flight = { x: 100, y: 200, z: 30, vx: 300, vy: -60, vz: 200, dtMs: FRAME_MS };
    let drops = 0;
    for (let frame = 0; frame < 600; frame++) drops += bleedInFlight(flight); // 10 s at 60 fps
    assert.ok(drops > 600 && drops < 800, `${drops} drops in 10 s`);
    for (const cfg of emits) {
      assert.equal(cfg.stayOnTheFloor, true);
      assert.ok(cfg.z.min > flight.z, 'from above its feet');
      // The drops keep its heading, slower than its 300 px/s, so they fall behind it.
      assert.ok(cfg.vx.min > 0 && cfg.vx.max < flight.vx, `vx ${cfg.vx.min}..${cfg.vx.max}`);
      assert.ok(isRed(cfg), 'red, never pink: pink is guts');
    }
    assert.equal(bleedInFlight({ ...flight, amount: 0 }), 0, 'the panel\'s Blood at 0: none');
  });
});

test('a landing splashes blood along the slide, the harder the more, and leaves a small pool', async () => {
  await catchGore(({ emits, stamps }) => {
    // Impact speeds in px of height a second: 200 and 800 are 150 and 600 screen px/s on LPC Blast's camera.
    const soft = bleedOnLanding({ x: 0, y: 0, vx: 200, vy: 0, impactSpeed: 200 });
    assert.ok(soft > 0);
    for (const cfg of emits) {
      assert.ok(cfg.dirX > 0.99, 'along the slide (+x)');
      assert.ok(cfg.z.min > 0, 'in the air');
      assert.ok(isRed(cfg), 'red, never pink: pink is guts');
    }
    assert.equal(stamps.length, 2);
    const hard = bleedOnLanding({ x: 0, y: 0, vx: 200, vy: 0, impactSpeed: 800 });
    assert.ok(hard > soft * 3, `${soft} drops on a soft landing, ${hard} on a hard one`);
  });
});

test('a hard hit sprays blood at the contact toward what was hit, the harder the more', async () => {
  await catchGore(({ emits }) => {
    const hit = { x: 10, y: 20, z: 12, nx: 0, ny: 1, threshold: 220 };
    const atThreshold = bleedOnHit({ ...hit, speed: 220 });
    assert.ok(atThreshold > 0);
    for (const cfg of emits) {
      assert.deepEqual([cfg.dirX, cfg.dirY], [0, 1], 'toward what it hit');
      assert.ok(cfg.x.min <= hit.x && cfg.x.max >= hit.x && cfg.y.min <= hit.y && cfg.y.max >= hit.y, 'at the contact');
      assert.ok(cfg.z.min > hit.z, 'from above its feet');
      assert.ok(isRed(cfg), 'red, never pink: pink is guts');
    }
    assert.ok(bleedOnHit({ ...hit, speed: 660 }) > atThreshold * 2, 'three times as fast sprays over twice as much');
  });
});

test('every gore emit has a height, goes into the gore layer, stays on the floor and outlives its flight', async () => {
  // A particle still in the air when its life ends is never stamped, so the one lifespan must cover every flight. The
  // engine ends a call that stays on the floor with its last flight, so it costs nothing to make it long. The people: one
  // thrown by a blast at the panel's defaults, launching and at the top of its flight; thrown by two blasts, going up;
  // and one far higher than any blast throws a person (the vertical speeds here are px/s).
  const launchVz = KNOBS.liftPerKick.value * KNOBS.burstKick.value * (1 + KNOBS.toughnessSpread.value);
  const topOfFlight = launchVz ** 2 / (2 * KNOBS.gravityZ.value);
  const people = [
    { z: 0, vz: launchVz },
    { z: topOfFlight, vz: 0 },
    { z: topOfFlight, vz: 2 * launchVz },
    { z: 10 * topOfFlight, vz: 0 },
  ];
  const blood = KNOBS.bloodAmount.max;
  await catchGore(async ({ emits }) => {
    await withPeople(() => {
      for (const person of people) {
        // A burst of the most gore (a kick twice the threshold) at the panel's most Blood, from this height.
        const where = { x: 500, y: 400, z: person.z, character: 'w01', direction: 'left' };
        burstIntoGibs({ ...where, kickX: 1000, kickY: 0, gibKick: 500, bloodAmount: blood });
        bleedInFlight({ x: 100, y: 200, ...person, vx: 300, vy: -60, dtMs: 1000, amount: blood });
        bleedOnHit({ x: 10, y: 20, z: person.z, nx: 0, ny: 1, speed: 2000, threshold: 220, amount: blood });
      }
      // A hard landing: the hardest splash.
      bleedOnLanding({ x: 0, y: 0, vx: 200, vy: 0, impactSpeed: 2000, amount: blood });
    });
    // DX-GPUDECALS: it is stamped on the frame it lands and gone the next, so it must still be alive one frame past it.
    const stampMs = FRAME_MS;
    assert.ok(emits.length > 0);
    for (const cfg of emits) {
      const what = `${cfg.texture} from ${topOf(cfg).toFixed(0)} px up`;
      assert.equal(cfg.layer, GORE_LAYER, what);
      assert.notEqual(cfg.flat, true, what);
      assert.equal(cfg.stayOnTheFloor, true, what);
      assert.equal(cfg.lifespan, GORE_LIFESPAN_MS, `${what}: one lifespan for all`);
      const { gravity, bounces = 0, bounciness = 0 } = cfg;
      const landing = landingFrame(topOf(cfg), highest(cfg.vz), gravity, bounces, bounciness);
      const needed = landing * FRAME_MS + stampMs;
      assert.ok(cfg.lifespan >= needed, `${what} lands on frame ${landing}: needs ${needed} ms, lives ${cfg.lifespan}`);
    }
  });
});

test('the gore layer is particles sorted with the entities, its ring big enough for 300 bursts', async () => {
  const scene = new LpcBlastScene({});
  const layer = scene.config.layers[GORE_LAYER];
  assert.equal(layer.kind, LAYER_KIND.PARTICLES);
  assert.equal(layer.sortWithEntities, true);
  assert.equal(scene.config.renderer.ySort, true, 'a layer sorted with the entities needs the entities to y-sort');
  // The most particles, and the most calls, a body throws, at the panel's default Blood and the most gore: every
  // person, facing every way.
  let mostParticles = 0;
  let mostCalls = 0;
  const everyone = await loadPeople(LPC_PEOPLE);
  await catchGore(async ({ emits }) => {
    await withPeople(() => {
      for (const name of everyone.keys()) {
        for (const direction of LPC_DIRECTIONS) {
          const where = { x: 500, y: 400, character: name, direction, kickX: 1000, kickY: 0, gibKick: 500 };
          const callsBefore = emits.length;
          const particles = burstIntoGibs({ ...where, bloodAmount: KNOBS.bloodAmount.value });
          mostParticles = Math.max(mostParticles, particles);
          mostCalls = Math.max(mostCalls, emits.length - callsBefore);
        }
      }
    }, everyone);
  });
  assert.equal(mostParticles, GORE_PARTICLES_PER_BODY, 'GORE_PARTICLES_PER_BODY is the most any body throws');
  // The people tick on one logic worker, whose ring is what a burst fills.
  assert.equal(scene.numberOfLogicWorkers, 1);
  const logicRing = gpuRingCapacity(layer.maxParticlesPerThread);
  const wanted = GORE_PEOPLE_AT_ONCE * GORE_PARTICLES_PER_BODY;
  assert.ok(logicRing >= wanted, `the ring draws ${logicRing} particles, ${GORE_PEOPLE_AT_ONCE} bodies are ${wanted}`);
  assert.ok(logicRing / 2 < wanted, 'and it is the next power of two, no larger');
  // A ring has a call row for every particle up to 8 192 and one every two after that, less the rows of its largest
  // call: the bursts' calls fit in them, or the writer would write over bodies still alive.
  const [{ readableCalls: rows }] = gpuLayerLayout([logicRing]).rings;
  assert.ok(GORE_PEOPLE_AT_ONCE * mostCalls <= rows, `${GORE_PEOPLE_AT_ONCE} bodies of ${mostCalls} calls, ${rows} call rows`);
  assert.equal(layer.maxParticlesPerThread, GORE_MAX_PARTICLES);
  assert.equal(scene.config.particle.maxParticlesPerThread, 0, 'none in the entities\' layer');
});

test('people listen for hard hits; Box2D reports every hit the panel\'s bleeding speed can ask for', () => {
  assert.ok(Person.components.includes(WEED.CollisionListener));
  assert.ok(LpcBlastScene.config.physics.hitEventThreshold <= KNOBS.bleedHitSpeed.min);
});
