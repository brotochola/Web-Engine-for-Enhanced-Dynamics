import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import '../../tests/helpers/registerWebRoot.mjs';

// The LPC Blast demo (demos/lpcBlastScene): the people it loads (demos/img/lpc), only with the actions it plays, the
// body parts a burst throws (their atlas frames and where they start on the body, from the real files), each part's spin
// and life past its landing (the particle worker stamps it turned as it lands, after the blood), the guts (pink, a burst
// only) and the blood and their heading, a burst in the air, the red bleeding in flight, on landing and on hits, and the
// knobs' defaults against the blasts' kicks. The flight, the push, the hits, the light and the stains are seen in Chromium.

const WEED = (await import('../../src/index.js')).default;
const { lpcPieceAsset, pieceSheetJson, LPC_DIRECTIONS } = await import('../../src/core/animationClips.js');
const { decodeLpc } = await import('../../src/core/lpcFile.js');
const { AdobeAnimRegistry } = await import('../../src/core/adobeAnimRegistry.js');
const { ParticleEmitter } = await import('../../src/core/particleEmitter.js');
const { Decal } = await import('../../src/core/decal.js');
const { resetWarnOnce } = await import('../../src/util/dxWarn.js');
const { checkFirstInstance } = await import('../../src/core/debug/devChecks.js');
const {
  BLOOD_DARK, BLOOD_RED, FRAME_MS, GUTS_PINK, GUTS_RED, blownParts, bleedInFlight, bleedOnHit, bleedOnLanding,
  burstIntoGibs, framesUntilLanding,
} = await import('../../demos/lpcBlastScene/gore.js');
const {
  ACTIONS_PLAYED, DEFAULT_PEOPLE, EXCLUDED_ACTIONS, KNOBS, LPC_PEOPLE, LpcBlastScene, PRESET_LIST, Person, blastRadiusOf,
  coreKickOf, pickPeople,
} = await import('../../demos/lpcBlastScene/lpcBlastScene.js');

/** The scene's default people as the engine reads them, with the actions it plays only: name -> { doc, asset }. */
const PEOPLE = new Map();
for (const name of DEFAULT_PEOPLE) {
  const { doc } = await decodeLpc(readFileSync(new URL(`../img/lpc/${name}.lpc`, import.meta.url)));
  PEOPLE.set(name, { doc, asset: lpcPieceAsset(name, doc, EXCLUDED_ACTIONS) });
}

/** The people registered as the scene's assets while `run` runs (blownParts reads the registry, as in a worker). */
async function withPeople(run) {
  for (const [name, { asset }] of PEOPLE) AdobeAnimRegistry.register(name, asset);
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

test('the knobs\' defaults: a grenade throws the people at its core and bursts nobody; a mega blast bursts them', () => {
  const kickOf = (key) => coreKickOf(blastRadiusOf(PRESET_LIST.find((p) => p.name.toLowerCase().startsWith(key)), 1));
  const { fallKick, flyKick, burstKick, toughnessSpread } = Object.fromEntries(Object.entries(KNOBS).map(([k, v]) => [k, v.value]));
  const toughest = 1 + toughnessSpread;
  const weakest = 1 - toughnessSpread;
  assert.ok(fallKick < flyKick && flyKick < burstKick);
  assert.ok(kickOf('grenade') >= flyKick * toughest, 'a grenade throws even the toughest at its core');
  assert.ok(kickOf('grenade') < burstKick * weakest, 'and bursts not even the weakest');
  assert.ok(kickOf('mega') >= burstKick * toughest, 'a mega blast bursts everyone at its core');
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
        assert.deepEqual(parts, fromFile.map(({ texture, x, y }) => ({ texture, x, y })));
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

test('framesUntilLanding steps a particle as the particle worker does: fall, bounce, land', () => {
  // From 10 px up, at rest: z = -10 + 0.1 k (k + 1) reaches the floor on frame 10, which lands it on frame 11.
  assert.equal(framesUntilLanding(-10, 0, 0.2, 0, 0.5), 11);
  // A rebound weaker than two frames of gravity is a landing; a stronger one flies again.
  assert.equal(framesUntilLanding(-10, 0, 0.2, 1, 0.1), 11);
  assert.ok(framesUntilLanding(-10, 0, 0.2, 1, 0.5) > 11);
  // Thrown up, it rises first.
  assert.ok(framesUntilLanding(-10, -4, 0.2, 0, 0) > 40);
});

/** Runs `run({ emits, stamps })` with ParticleEmitter.emit and Decal.stamp caught (each config copied as emitted). */
async function catchGore(run) {
  const emits = [];
  const stamps = [];
  const saved = { emit: ParticleEmitter.emit, stamp: Decal.stamp };
  ParticleEmitter.emit = (cfg) => {
    emits.push(structuredClone(cfg));
    return cfg.count;
  };
  Decal.stamp = (cfg) => {
    stamps.push({ ...cfg });
    return 1;
  };
  try {
    await run({ emits, stamps });
  } finally {
    ParticleEmitter.emit = saved.emit;
    Decal.stamp = saved.stamp;
  }
}

const topOf = (cfg) => (typeof cfg.z === 'number' ? cfg.z : cfg.z.max);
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
      const drops = emits.filter((cfg) => cfg.texture === '_whiteCircle' && typeof cfg.z !== 'number');
      assert.ok(drops.length > 0);
      const lastDrop = Math.max(...drops.map((cfg) => framesUntilLanding(cfg.z.min, cfg.vz.min, cfg.gravity, 0, 0)));
      for (const part of parts) {
        const landing = framesUntilLanding(part.z, part.vz, part.gravity, part.bounces, part.bounciness);
        assert.ok(part.lifespan > landing * FRAME_MS && part.lifespan <= 65535, `${part.texture} lives past its landing`);
        assert.ok(landing > lastDrop, `${part.texture} lands on frame ${landing}, after the blood (${lastDrop})`);
        assert.deepEqual(part.rotation, { min: 0, max: 360 }, `${part.texture} starts at any angle`);
        const spin = Math.abs(part.angularVelocity);
        assert.ok(spin >= 0.36 && spin <= 1.08, `${part.texture} spins one to three turns a second (${part.angularVelocity} deg/ms)`);
        assert.ok(part.vx > 0, `${part.texture} flies along the kick (+x)`);
      }
      for (const cfg of emits) {
        assert.equal(cfg.stayOnTheFloor, true);
        assert.ok(topOf(cfg) < 0, `${cfg.texture} starts in the air`);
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
      burst(500, -40);
      const inAir = emits.map(topOf);
      assert.equal(inAir.length, onGround.length);
      // (within 1 px: on the ground a part is started at least 1 px up, so a heighted particle is in the air)
      inAir.forEach((z, k) => assert.ok(Math.abs(z - (onGround[k] - 40)) <= 1, `emit ${k}: ${onGround[k]} -> ${z}`));
    });
  });
});

test('a thrown person bleeds as it flies: about 70 drops a second from its chest, slower than its body', async () => {
  await catchGore(({ emits }) => {
    const flight = { x: 100, y: 200, z: -30, vx: 300, vy: -60, vz: -200, dtMs: FRAME_MS };
    let drops = 0;
    for (let frame = 0; frame < 600; frame++) drops += bleedInFlight(flight); // 10 s at 60 fps
    assert.ok(drops > 600 && drops < 800, `${drops} drops in 10 s`);
    for (const cfg of emits) {
      assert.equal(cfg.stayOnTheFloor, true);
      assert.ok(cfg.z.max < flight.z, 'from above its feet');
      // 300 px/s is 5 px/frame: the drops keep its heading, slower, so they fall behind it.
      assert.ok(cfg.vx.min > 0 && cfg.vx.max < 5, `vx ${cfg.vx.min}..${cfg.vx.max}`);
      assert.ok(isRed(cfg), 'red, never pink: pink is guts');
    }
    assert.equal(bleedInFlight({ ...flight, amount: 0 }), 0, 'the panel\'s Blood at 0: none');
  });
});

test('a landing splashes blood along the slide, the harder the more, and leaves a small pool', async () => {
  await catchGore(({ emits, stamps }) => {
    const soft = bleedOnLanding({ x: 0, y: 0, vx: 200, vy: 0, impactSpeed: 150 });
    assert.ok(soft > 0);
    for (const cfg of emits) {
      assert.ok(cfg.dirX > 0.99, 'along the slide (+x)');
      assert.ok(cfg.z.max < 0, 'in the air');
      assert.ok(isRed(cfg), 'red, never pink: pink is guts');
    }
    assert.equal(stamps.length, 2);
    const hard = bleedOnLanding({ x: 0, y: 0, vx: 200, vy: 0, impactSpeed: 600 });
    assert.ok(hard > soft * 3, `${soft} drops on a soft landing, ${hard} on a hard one`);
  });
});

test('a hard hit sprays blood at the contact toward what was hit, the harder the more', async () => {
  await catchGore(({ emits }) => {
    const hit = { x: 10, y: 20, z: -12, nx: 0, ny: 1, threshold: 220 };
    const atThreshold = bleedOnHit({ ...hit, speed: 220 });
    assert.ok(atThreshold > 0);
    for (const cfg of emits) {
      assert.deepEqual([cfg.dirX, cfg.dirY], [0, 1], 'toward what it hit');
      assert.ok(cfg.x.min <= hit.x && cfg.x.max >= hit.x && cfg.y.min <= hit.y && cfg.y.max >= hit.y, 'at the contact');
      assert.ok(cfg.z.max < hit.z, 'from above its feet');
      assert.ok(isRed(cfg), 'red, never pink: pink is guts');
    }
    assert.ok(bleedOnHit({ ...hit, speed: 660 }) > atThreshold * 2, 'three times as fast sprays over twice as much');
  });
});

test('people listen for hard hits; Box2D reports every hit the panel\'s bleeding speed can ask for', () => {
  assert.ok(Person.components.includes(WEED.CollisionListener));
  assert.ok(LpcBlastScene.config.physics.hitEventThreshold <= KNOBS.bleedHitSpeed.min);
});
