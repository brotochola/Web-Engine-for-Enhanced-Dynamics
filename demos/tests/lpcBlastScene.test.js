import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import '../../tests/helpers/registerWebRoot.mjs';

// The LPC Blast demo (demos/lpcBlastScene): the 12 people it loads (demos/lpc/), the body parts a burst throws (their
// atlas frames and where they start on the body, from the real files), the actions it plays, each part's spin and
// life past its landing (the particle worker stamps it turned as it lands), and the blood. The flight, the push and the
// stains are seen in Chromium.

const WEED = (await import('../../src/index.js')).default;
const { lpcPieceAsset, pieceSheetJson, LPC_DIRECTIONS } = await import('../../src/core/animationClips.js');
const { decodeLpc } = await import('../../src/core/lpcFile.js');
const { AdobeAnimRegistry } = await import('../../src/core/adobeAnimRegistry.js');
const { ParticleEmitter } = await import('../../src/core/particleEmitter.js');
const { Decal } = await import('../../src/core/decal.js');
const { resetWarnOnce } = await import('../../src/util/dxWarn.js');
const { checkFirstInstance } = await import('../../src/core/debug/devChecks.js');
const { FRAME_MS, blownParts, burstIntoGibs, framesUntilLanding } = await import('../../demos/lpcBlastScene/gore.js');
const { LPC_PEOPLE, LpcBlastScene, pickPeople } = await import('../../demos/lpcBlastScene/lpcBlastScene.js');

/** The actions the scene plays on a person. */
const ACTIONS_PLAYED = ['idle', 'walk', 'blast_launch', 'blast_fly', 'blast_land'];

/** Each of the 12 people as the engine reads them: name -> { doc, asset }. */
const PEOPLE = new Map();
for (const name of LPC_PEOPLE) {
  const { doc } = await decodeLpc(readFileSync(new URL(`../lpc/${name}.lpc`, import.meta.url)));
  PEOPLE.set(name, { doc, asset: lpcPieceAsset(name, doc) });
}

/** The 12 registered as the scene's assets while `run` runs (blownParts reads the registry, as in a worker). */
async function withPeople(run) {
  for (const [name, { asset }] of PEOPLE) AdobeAnimRegistry.register(name, asset);
  try {
    return await run();
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
  }
}

test('the crowd mixes the 12 people of demos/lpc, a man and a woman in turn', () => {
  assert.equal(LPC_PEOPLE.length, 12);
  LPC_PEOPLE.forEach((name, k) => assert.match(name, k % 2 === 0 ? /^male_0[1-6]$/ : /^female_0[1-6]$/));
  const all = Object.fromEntries(LPC_PEOPLE.map((name) => [name, `/demos/lpc/${name}.lpc`]));
  assert.deepEqual(pickPeople(null), all);
  assert.deepEqual(pickPeople('nobody'), all);
  assert.deepEqual(pickPeople('female_03, male_06'), {
    female_03: '/demos/lpc/female_03.lpc',
    male_06: '/demos/lpc/male_06.lpc',
  });
  // No ?people= here: the scene loads all 12.
  assert.deepEqual(LpcBlastScene.assets.LpcCharacters, all);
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
  // female_04 facing left: a head of two pieces.
  const burst = (kick) => {
    emits.length = 0;
    stamps.length = 0;
    const where = { x: 500, y: 400, character: 'female_04', direction: 'left' };
    return burstIntoGibs({ ...where, kickX: kick, kickY: 0, gibKick: 500 });
  };
  try {
    await withPeople(() => {
      const atThreshold = burst(500);
      const parts = emits.filter((cfg) => cfg.texture.startsWith('female_04_part_blown_left_'));
      assert.equal(parts.length, blownParts('female_04', 'left').length);
      assert.ok(parts.some((cfg) => cfg.texture === 'female_04_part_blown_left_head_1'), 'both pieces of the head fly');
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
    });
  } finally {
    ParticleEmitter.emit = saved.emit;
    Decal.stamp = saved.stamp;
  }
});
