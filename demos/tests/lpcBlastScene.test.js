import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import '../../tests/helpers/registerWebRoot.mjs';

// The LPC Blast demo (demos/lpcBlastScene): the people it loads (demos/img/lpc), only with the actions it plays, the
// body parts a burst throws (their atlas frames and where they start on the body, from the real files), each part's spin
// and life past its landing (the particle worker stamps it turned as it lands), the blood, a burst in the air, and the
// knobs' defaults against the blasts' kicks. The flight, the push, the light and the stains are seen in Chromium.

const WEED = (await import('../../src/index.js')).default;
const { lpcPieceAsset, pieceSheetJson, LPC_DIRECTIONS } = await import('../../src/core/animationClips.js');
const { decodeLpc } = await import('../../src/core/lpcFile.js');
const { AdobeAnimRegistry } = await import('../../src/core/adobeAnimRegistry.js');
const { ParticleEmitter } = await import('../../src/core/particleEmitter.js');
const { Decal } = await import('../../src/core/decal.js');
const { resetWarnOnce } = await import('../../src/util/dxWarn.js');
const { checkFirstInstance } = await import('../../src/core/debug/devChecks.js');
const { FRAME_MS, blownParts, burstIntoGibs, framesUntilLanding } = await import('../../demos/lpcBlastScene/gore.js');
const {
  ACTIONS_PLAYED, DEFAULT_PEOPLE, EXCLUDED_ACTIONS, KNOBS, LPC_PEOPLE, LpcBlastScene, PRESET_LIST, blastRadiusOf, coreKickOf,
  pickPeople,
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

test('a burst: parts spin to land upright, the blood grows with the kick, a pool is stamped', async () => {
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
  // w01 facing left: a head of two pieces.
  const burst = (kick, z = 0) => {
    emits.length = 0;
    stamps.length = 0;
    const where = { x: 500, y: 400, z, character: 'w01', direction: 'left' };
    return burstIntoGibs({ ...where, kickX: kick, kickY: 0, gibKick: 500 });
  };
  try {
    await withPeople(() => {
      const atThreshold = burst(500);
      const parts = emits.filter((cfg) => cfg.texture.startsWith('w01_part_blown_left_'));
      assert.equal(parts.length, blownParts('w01', 'left').length);
      assert.ok(parts.some((cfg) => cfg.texture === 'w01_part_blown_left_head_1'), 'both pieces of the head fly');
      for (const part of parts) {
        const landingMs = framesUntilLanding(part.z, part.vz, part.gravity, part.bounces, part.bounciness) * FRAME_MS;
        assert.ok(part.lifespan > landingMs && part.lifespan <= 65535, `${part.texture} lives past its landing`);
        assert.deepEqual(part.rotation, { min: 0, max: 360 }, `${part.texture} starts at any angle`);
        const spin = Math.abs(part.angularVelocity);
        assert.ok(spin >= 0.36 && spin <= 1.08, `${part.texture} spins one to three turns a second (${part.angularVelocity} deg/ms)`);
        assert.ok(part.vx > 0, `${part.texture} flies along the kick (+x)`);
      }
      for (const cfg of emits) {
        assert.equal(cfg.stayOnTheFloor, true);
        const top = typeof cfg.z === 'number' ? cfg.z : cfg.z.max;
        assert.ok(top < 0, `${cfg.texture} starts in the air`);
      }
      assert.equal(stamps.length, 8);
      for (const stamp of stamps) assert.equal(stamp.texture, '_whiteCircle_64x64');
      assert.ok(atThreshold > 1000, `${atThreshold} particles at the threshold`);
      assert.ok(burst(1500) > atThreshold * 2, 'a kick 3 times the threshold throws more than twice the blood');
      // Burst in the air, 40 px up: every part and drop starts 40 px higher than on the ground.
      burst(500, 0);
      const onGround = emits.map((cfg) => (typeof cfg.z === 'number' ? cfg.z : cfg.z.max));
      burst(500, -40);
      const inAir = emits.map((cfg) => (typeof cfg.z === 'number' ? cfg.z : cfg.z.max));
      assert.equal(inAir.length, onGround.length);
      // (within 1 px: on the ground a part is started at least 1 px up, so a heighted particle is in the air)
      inAir.forEach((z, k) => assert.ok(Math.abs(z - (onGround[k] - 40)) <= 1, `emit ${k}: ${onGround[k]} -> ${z}`));
    });
  } finally {
    ParticleEmitter.emit = saved.emit;
    Decal.stamp = saved.stamp;
  }
});
