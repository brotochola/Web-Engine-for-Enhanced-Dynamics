// flames.js: fire made of particles that looks drawn. A tongue of flame is one particle that plays the eight pictures of its life
// (tools/flames.py): a drop that stretches, curls, leaves the ground and breaks. There are five of them, either way round, each of its own
// size and pace, so no two moments of a fire are the same.
//
//   the orange ones   behind
//   the yellow ones   smaller, before them. They are solid: where some of a color overlap they are one flame with one edge
//   a glow            soft and see-through, round them all; and embers and smoke
//
// A blast is the same with balls of fire, which open, go hollow and end as some curls; and a flamethrower throws tongues, tips ahead.
//
// All of it is called from the logic workers.

import { HEIGHT_Y } from './params.js';

const { PARTICLE_EASE, ParticleEmitter, rng } = WEED;

const IMG = '/demos/warScene/img/';
/** For the scene's static assets.spritesheets. */
export const flameSheets = { flames: { json: `${IMG}flames.json`, png: `${IMG}flames.png` } };

const TONGUES = 5;
/** The misty field's layers (mist.js). Solid colors go in one that covers: in one that adds, the overlaps would burn white. */
const SOLID_LAYER = 'vapour';
const GLOW_LAYER = 'sparks';
const SMOKE_LAYER = 'mistBanks'; // what lasts
const EMBER_LAYER = 'glow';
const ANY_TURN = { min: 0, max: Math.PI * 2 };
/** Px from the middle of a tongue's picture down to its foot. */
const FOOT = 34;

const LIFE = [0, 1, 2, 3, 4, 5, 6, 7];
/** One preset for each of the `count` animations of a name: a preset has one animation. */
const drawn = (name, count, look) => Array.from({ length: count }, (_, k) => ParticleEmitter.define({
  layer: SOLID_LAYER, unshaded: true, spritesheet: 'flames', animation: `${name}_${k}`, frame: LIFE, gravity: 0, ...look,
}));
const tongues = (look) => drawn('flame', TONGUES, look);
const anyOf = (presets) => presets[Math.floor(rng() * presets.length)];
const ORANGE = { scale: 0.53, defines: tongues({
  x: { min: -6, max: 6 }, vx: { min: -5, max: 9 }, vz: { min: 8, max: 34 }, lifespan: { min: 460, max: 900 }, rotation: { min: -0.24, max: 0.24 },
  scaleX: { min: 0.42, max: 0.68 }, scaleY: { min: 0.38, max: 0.68 }, tint: { from: 0xff8420, to: 0xe04c10 },
}) };
const YELLOW = { scale: 0.34, defines: tongues({
  x: { min: -5, max: 5 }, vx: { min: -4, max: 7 }, vz: { min: 4, max: 24 }, lifespan: { min: 340, max: 640 }, rotation: { min: -0.2, max: 0.2 },
  scaleX: { min: 0.28, max: 0.44 }, scaleY: { min: 0.26, max: 0.44 }, tint: { from: 0xfff4b0, to: 0xffc840 },
}) };
/** Px of floor that the yellow ones stand before the orange. */
const BEFORE = 7;
const GLOW = ParticleEmitter.define({
  layer: GLOW_LAYER, unshaded: true, texture: 'smokePuff', x: { min: -6, max: 6 }, z: { min: 4, max: 18 }, vz: { min: 14, max: 40 }, gravity: 0,
  lifespan: { min: 320, max: 620 }, rotation: ANY_TURN, scale: { from: { min: 0.34, max: 0.54 }, to: 0.2 },
  tint: { from: 0xff8a2c, to: 0xc02c04 }, alpha: { from: 0.3, to: 0, ease: PARTICLE_EASE.QUAD_IN },
});

/** Black at its foot, grey as it opens. The wind takes it to the right. */
export const SMOKE = ParticleEmitter.define({
  layer: SMOKE_LAYER, texture: 'smokePuff', x: { min: -9, max: 9 }, y: { min: -3, max: 3 }, z: { min: 6, max: 18 }, vx: { min: 3, max: 20 },
  vz: { min: 32, max: 60 }, gravity: 0, lifespan: { min: 3200, max: 6000 }, rotation: ANY_TURN, angularVelocity: { min: -0.35, max: 0.35 },
  scale: { from: { min: 0.1, max: 0.18 }, to: { min: 0.75, max: 1.2 } }, tint: { from: 0x1a1613, to: 0x5a5652 }, alpha: { from: 0.42, to: 0 },
});
/** Sparks that a fire lets go of, and that a blast leaves in the air. */
export const EMBERS = ParticleEmitter.define({
  layer: EMBER_LAYER, texture: '_white', x: { min: -12, max: 12 }, y: { min: -5, max: 5 }, angleXY: ANY_TURN, speed: { min: 6, max: 110 },
  vz: { min: 60, max: 280 }, gravity: 110, drag: 0.9, lifespan: { min: 700, max: 2300 }, scale: { min: 0.1, max: 0.22 },
  tint: { from: 0xffd878, to: 0xff3000 }, alpha: { from: 1, to: 0, ease: PARTICLE_EASE.QUAD_IN },
});

/** `count` tongues of `kind` with their feet about (x, y), `z` px up. */
function lick({ defines, scale }, x, y, z, size, count) {
  ParticleEmitter.withScaleFactor(size).withFlip(rng() < 0.5, false).emitPreset(anyOf(defines), x, y, z + (FOOT * scale * size) / HEIGHT_Y, count);
}

/** A moment of a fire at (x, y), `z` px up: called every 40 ms or so, or with a larger `count` less often, it is one flame, some 40 px high for a `size` of 1. */
export function feedFlames(x, y, z, size, count = 1) {
  lick(ORANGE, x, y, z, size, count);
  if (rng() < 0.8) lick(YELLOW, x, y + BEFORE, z + BEFORE / HEIGHT_Y, size, count);
  if (rng() < 0.7) ParticleEmitter.withScaleFactor(size).emitPreset(GLOW, x, y + BEFORE + 1, z + (BEFORE + 1) / HEIGHT_Y, 1);
}

/** A moment of a fire that stands by itself: its flames, a puff of smoke in `smoke` of them, and an ember now and then. */
export function feedFire(x, y, z, size, smoke, count = 1) {
  feedFlames(x, y, z, size, count);
  if (rng() < smoke) ParticleEmitter.withScaleFactor(size).emitPreset(SMOKE, x, y, z + 26 * size, 1);
  if (rng() < 0.04) ParticleEmitter.emitPreset(EMBERS, x, y, z + 12 * size, 2);
}

const TRAIL = { scale: 0.5, defines: tongues({
  x: { min: -2, max: 2 }, vz: { min: 0, max: 16 }, lifespan: { min: 180, max: 420 }, rotation: { min: -0.5, max: 0.5 },
  scale: { min: 0.36, max: 0.62 }, tint: { from: 0xffd050, to: 0xe04c10, ease: PARTICLE_EASE.QUAD_OUT },
}) };

/** Behind whatever flies burning, a frame of it: yellow by it and red farther back. */
export function trailFlames(x, y, z, size) {
  lick(TRAIL, x, y, z, size, 1);
}

// ---- a blast ----

const BALLS = 3;
/** Px from the middle of a ball's picture to its edge, once it is open. */
const BALL_RADIUS = 33;
/** A ball is drawn no larger than this many times its picture: a wider blast has more of them. */
const LARGEST_BALL = 1.5;
const balls = (look) => drawn('ball', BALLS, { rotation: ANY_TURN, vx: { min: -8, max: 12 }, vz: { min: 10, max: 46 }, ...look });
const FADES = PARTICLE_EASE.QUAD_IN;
const times = (min, max, slow) => ({ min: min * slow, max: max * slow });
/** From the back to the front, each smaller than the one behind it: orange that ends dark, yellow, and white for a moment. */
const blast = (slow) => [
  { size: 1, nearer: 0, share: 1, defines: balls({ delay: times(0, 110, slow), lifespan: times(440, 820, slow), scale: { min: 0.8, max: 1.15 }, tint: { from: 0xff8a20, to: 0x9a2c0c, ease: FADES } }) },
  { size: 0.68, nearer: BEFORE, share: 0.8, defines: balls({ delay: times(0, 120, slow), lifespan: times(400, 700, slow), scale: { min: 0.8, max: 1.1 }, tint: { from: 0xffd458, to: 0xf0701a, ease: FADES } }) },
  { size: 0.42, nearer: BEFORE * 2, share: 0.5, defines: balls({ delay: times(0, 60, slow), lifespan: times(220, 380, slow), scale: { min: 0.8, max: 1.1 }, tint: { from: 0xffffff, to: 0xffe070 } }) },
];
const BLAST = blast(1);
/** The great bomb's goes on for longer. */
const GREAT = 60;
const GREAT_BLAST = blast(1.6);
/** Tongues that a blast throws out, their tips ahead. */
const SPURT = tongues({
  faceDirection: true, rotation: { min: Math.PI / 2 - 0.3, max: Math.PI / 2 + 0.3 }, speed: { min: 40, max: 110 }, spread: 0.25, drag: 3, delay: { min: 0, max: 60 },
  lifespan: { min: 300, max: 560 }, scale: { min: 0.6, max: 1.1 }, tint: { from: 0xffa830, to: 0xb8380c },
});

/**
 * The fireball of a blast at (x, y), `radius` px: balls of fire over one another that open, go hollow and are some curls, with tongues all
 * round, and embers. For bigBlast's `fire`: bigBlast draws the rest, its smoke, its dirt and the burnt floor.
 */
export function drawnBlast(x, y, radius) {
  const lumps = Math.max(3, Math.min(18, Math.round(2 + radius / 8)));
  const size = Math.min(LARGEST_BALL, (radius * 0.62) / BALL_RADIUS);
  const middle = radius * 0.45; // px up
  const start = rng() * Math.PI * 2;
  for (const { size: part, nearer, share, defines } of radius < GREAT ? BLAST : GREAT_BLAST) {
    const n = Math.ceil(lumps * share);
    for (let k = 0; k < n; k++) {
      // As the seeds of a sunflower: evenly over a circle seen from the front, the first in its middle.
      const angle = start + k * 2.4;
      const away = radius * 0.62 * part * Math.sqrt(k / n);
      const up = middle + Math.sin(angle) * away * 0.85;
      // Lower than the floor is nearer, on it.
      ParticleEmitter.withScaleFactor(size * (k === 0 ? 1.15 * part : part))
        .emitPreset(anyOf(defines), x + Math.cos(angle) * away, y + nearer + Math.max(0, -up), (Math.max(0, up) + nearer) / HEIGHT_Y, 1);
    }
  }
  ParticleEmitter.withSpeedFactor(Math.min(1, radius / 45)).emitPreset(EMBERS, x, y, middle / HEIGHT_Y, Math.round(radius / 3));
  const spurts = Math.min(16, Math.round(5 + radius / 8));
  for (let k = 0; k < spurts; k++) {
    // More of them up than down: down there is the floor.
    const angle = -Math.PI / 2 + ((k + rng()) / spurts - 0.5) * 4.4;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    ParticleEmitter.withScaleFactor(size * 0.8).withSpeedFactor(radius / 22).withFlip(rng() < 0.5, false)
      .emitPreset(anyOf(SPURT), x + c * radius * 0.6, y, Math.max(0, middle - s * radius * 0.5) / HEIGHT_Y, 1, c, s);
  }
}

// ---- a flamethrower ----

/** They fly with their tips ahead, and grow. */
const jet = (look) => tongues({ faceDirection: true, spread: 0.1, ...look });
const JET_ORANGE = jet({
  rotation: { min: Math.PI / 2 - 0.35, max: Math.PI / 2 + 0.35 }, speed: { min: 170, max: 260 }, vz: { min: -4, max: 16 }, lifespan: { min: 280, max: 460 },
  scale: { from: { min: 0.16, max: 0.24 }, to: { min: 0.6, max: 0.95 } }, tint: { from: 0xffa428, to: 0xd43a08 },
});
const JET_YELLOW = jet({
  rotation: { min: Math.PI / 2 - 0.2, max: Math.PI / 2 + 0.2 }, speed: { min: 190, max: 270 }, vz: { min: -4, max: 8 }, lifespan: { min: 200, max: 320 },
  scale: { from: { min: 0.14, max: 0.18 }, to: { min: 0.34, max: 0.5 } }, tint: { from: 0xfffbe0, to: 0xffc030 },
});
const JET_GLOW = ParticleEmitter.define({
  layer: GLOW_LAYER, unshaded: true, texture: 'smokePuff', spread: 0.12, speed: { min: 160, max: 230 }, gravity: 0, lifespan: { min: 240, max: 420 }, rotation: ANY_TURN,
  scale: { from: 0.12, to: { min: 0.45, max: 0.7 } }, tint: { from: 0xff9a30, to: 0xc02c04 }, alpha: { from: 0.4, to: 0 },
});

/** A frame of a flamethrower's jet from (x, y), `z` px up, along (ux, uy), a unit vector. */
export function throwFlames(x, y, z, ux, uy) {
  ParticleEmitter.withFlip(rng() < 0.5, false).emitPreset(anyOf(JET_ORANGE), x, y, z, 1, ux, uy);
  ParticleEmitter.withFlip(rng() < 0.5, false).emitPreset(anyOf(JET_YELLOW), x, y + BEFORE, z + BEFORE / HEIGHT_Y, 1, ux, uy);
  if (rng() < 0.4) ParticleEmitter.emitPreset(JET_GLOW, x, y + BEFORE + 1, z + (BEFORE + 1) / HEIGHT_Y, 1, ux, uy);
}
