// effects.js: what is seen when things hit: the lasers (particles in a line, as Destructible Terrain's), blood, fire,
// smoke, and the blasts with their dead.

import { bigBlast } from '../bigBlastScene/bigBlast.js';
import { flatten } from './crops.js';
import { COPS_MASK, FLOOR_Y, HEIGHT_Y, QUERY_BIT } from './params.js';

const { BLEND_MODES, Box2d, Decal, Flash, Grid, LAYER_KIND, ParticleEmitter, SoundManager, Time, Transform, rng } = WEED;

const TAU = Math.PI * 2;
/** The glowing things' layer: over the light, so they shine by night. */
export const GLOW = 'glow';
/** For the scene's config.layers: the glow, and the blood among the people. */
export const effectLayers = {
  [GLOW]: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 32768, zIndex: 4.5, blendMode: BLEND_MODES.ADD },
  blood: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 131072, zIndex: 3.2, sortWithEntities: true },
};

// ---- the lasers ----

/** One beam: its places, count and colours are written before each emit (an emit reads them at the call). */
const BEAM = {
  flat: true,
  x: 0, y: 0, toX: 0, toY: 0,
  vx: { min: -14, max: 14 },
  vy: { min: -14, max: 14 },
  count: 0,
  texture: '_whiteCircle',
  gravity: -90,
  lifespan: { min: 110, max: 280 },
  scale: { from: { min: 0.5, max: 0.8 }, to: { min: 0.9, max: 1.3 } },
  tint: { min: 0, max: 0 },
  alpha: { from: { min: 0.1, max: 0.24 }, to: 0 },
  lightRadius: 60,
  layer: GLOW,
};
/** Its white-hot middle. */
const CORE = {
  flat: true,
  x: 0, y: 0, toX: 0, toY: 0,
  count: 0,
  texture: '_whiteCircle',
  gravity: 0,
  lifespan: { min: 50, max: 110 },
  scale: { from: { min: 0.24, max: 0.34 }, to: 0.1 },
  tint: 0xffffff,
  alpha: { from: 0.75, to: 0 },
  layer: GLOW,
};
/** The sparks where a beam ends or burns someone. */
const spark = (low, high) => ParticleEmitter.define({
  flat: true,
  count: { min: 3, max: 6 },
  angleXY: { min: 0, max: TAU },
  speed: { min: 40, max: 190 },
  gravity: 200,
  lifespan: { min: 80, max: 220 },
  scale: { from: { min: 0.3, max: 0.7 }, to: 0.1 },
  texture: '_whiteCircle',
  tint: { min: low, max: high },
  alpha: { from: { min: 0.5, max: 0.95 }, to: 0 },
  lightRadius: 50,
  layer: GLOW,
});
export const BLUE = { low: 0x1ec8ff, high: 0x6ef0ff, sparks: spark(0xaaffff, 0xffffff) };
export const RED = { low: 0xff2a3c, high: 0xff7a5a, sparks: spark(0xff9a8a, 0xffffff) };
export const GREEN = { low: 0x3cff6a, high: 0xb0ff60, sparks: spark(0xc0ffb0, 0xffffff) };
export const VIOLET = { low: 0xa04cff, high: 0xf07cff, sparks: spark(0xe0b0ff, 0xffffff) };

/**
 * A beam drawn from (x0, y0) to (x1, y1), screen px at the height it flies (the caller lifts it), `width` its half width.
 * `thick` 0 to 1: how full of particles. `held`: a beam that is drawn again every frame, whose particles go out at once, so
 * it turns with a short trail.
 */
export function drawBeam(x0, y0, x1, y1, width, colour, thick = 1, held = false) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const length = Math.sqrt(dx * dx + dy * dy);
  BEAM.x = CORE.x = x0;
  BEAM.y = CORE.y = y0;
  BEAM.toX = CORE.toX = x1;
  BEAM.toY = CORE.toY = y1;
  const size = width / 5;
  BEAM.count = Math.max(4, Math.ceil(length * 0.55 * thick));
  BEAM.scale.from.min = 0.5 * size;
  BEAM.scale.from.max = 0.9 * size;
  BEAM.scale.to.min = 0.9 * size;
  BEAM.scale.to.max = 1.5 * size;
  BEAM.lifespan.min = held ? 30 : 110;
  BEAM.lifespan.max = held ? 130 : 280;
  CORE.lifespan.min = held ? 17 : 50;
  CORE.lifespan.max = held ? 34 : 110;
  BEAM.tint.min = colour.low;
  BEAM.tint.max = colour.high;
  ParticleEmitter.emit(BEAM);
  CORE.count = Math.max(3, Math.ceil(length * 0.4 * thick));
  CORE.scale.from.min = 0.24 * size;
  CORE.scale.from.max = 0.36 * size;
  ParticleEmitter.emit(CORE);
}

export function drawSparks(x, y, height, colour) {
  ParticleEmitter.emitPreset(colour.sparks, x, y - height * HEIGHT_Y, 0);
}

/** The orbital laser's column, from the sky down to (x, y), and its ring of light on the floor. */
const RING = {
  flat: true,
  count: 0,
  x: 0, y: 0,
  angleXY: { min: 0, max: TAU },
  speed: { min: 60, max: 150 },
  drag: 4,
  gravity: 0,
  lifespan: { min: 180, max: 420 },
  texture: '_whiteCircle',
  scale: { from: { min: 0.6, max: 1.2 }, to: 0.1 },
  tint: { min: VIOLET.low, max: VIOLET.high },
  alpha: { from: 0.7, to: 0 },
  lightRadius: 60,
  layer: GLOW,
};
export function drawOrbital(x, y, radius) {
  drawBeam(x, y - 620, x, y, radius * 0.55, VIOLET, 1.4);
  RING.x = x;
  RING.y = y;
  RING.count = 26;
  ParticleEmitter.emit(RING);
  Flash.spawnPreset(ORBITAL_FLASH, x, y, 20);
}
const ORBITAL_FLASH = Flash.define({ lifespan: 170, color: 0xc070ff, radius: 330, glow: 0.35, elevation: 40 });

// ---- blood ----

/** The blood's layer: single drops, sorted among the people, many of them. */
export const BLOOD = 'blood';
const WHITE_PX = 8; // the built-in white square's side
/** One size of drop: a square of `px` pixels, thrown fast and narrow (out) or slower and wide (back). */
const drops = (px, out) => ParticleEmitter.define({
  texture: '_white',
  layer: BLOOD,
  spread: out ? 0.42 : 0.7,
  speed: out ? { min: 40, max: 470 } : { min: 20, max: 260 },
  z: { min: -7, max: 7 },
  vz: out ? { min: -20, max: 230 } : { min: 10, max: 190 },
  gravity: 760,
  drag: 0.4,
  lifespan: 2200,
  scale: px / WHITE_PX,
  tint: { min: 0x6e0006, max: 0xe0181c },
  alpha: { min: 0.85, max: 1 },
  stayOnTheFloor: true,
});
/** 1 × 1, 2 × 2 and 3 × 3 pixels, and the share of the drops each is. */
const SIZES = [1, 2, 3].map((px) => ({ out: drops(px, true), back: drops(px, false) }));
const SHARES = [0.5, 0.32, 0.18];
/** What goes on along the shot; the rest comes back out of the wound it went in by. */
const THROUGH = 0.64;
/** Drops a frame each worker throws in full: past them, a wound bleeds the least one does. */
const DROPS_A_FRAME = 9000;
let dropsFrame = -1;
let dropsLeft = 0;

/** How much one wound bleeds: 100 to 1 000 drops, as often little as much. */
export const LEAST_BLOOD = 100;
export const MOST_BLOOD = 1000;

/**
 * A wound at (x, y), `height` px up, by something that went through along (ux, uy), a unit vector: `count` drops, on along
 * it and back the way it came.
 */
export function bleed(x, y, height, ux, uy, count) {
  const now = Time.simNowMs;
  if (now !== dropsFrame) {
    dropsFrame = now;
    dropsLeft = DROPS_A_FRAME;
  }
  const n = dropsLeft >= count ? count : Math.min(count, LEAST_BLOOD);
  dropsLeft -= n;
  for (let k = 0; k < SIZES.length; k++) {
    const of = n * SHARES[k];
    const out = Math.round(of * THROUGH);
    if (out > 0) ParticleEmitter.emitPreset(SIZES[k].out, x + ux * 3, y + uy * 3, height, out, ux, uy);
    const back = Math.round(of) - out;
    if (back > 0) ParticleEmitter.emitPreset(SIZES[k].back, x - ux * 3, y - uy * 3, height, back, -ux, -uy);
  }
}

/** What drips from someone falling. */
export const DRIP = ParticleEmitter.define({
  texture: '_white',
  layer: BLOOD,
  angleXY: { min: 0, max: TAU },
  speed: { min: 4, max: 40 },
  vz: { min: 0, max: 70 },
  gravity: 760,
  lifespan: 1200,
  scale: { min: 1 / WHITE_PX, max: 3 / WHITE_PX },
  tint: { min: 0x6e0006, max: 0xe0181c },
  stayOnTheFloor: true,
});

const POOL = { texture: '_whiteCircle_64x64', x: 0, y: 0, scaleX: 1, scaleY: 1, tint: 0x5a060a, alpha: 0.8 };
/** The pool a body lies in: a few dark stains, one over another. */
export function bloodPool(x, y, size) {
  for (let k = 0; k < 4; k++) {
    const wide = (0.1 + rng() * 0.26) * size * 1.5;
    POOL.x = x + (rng() - 0.5) * 20;
    POOL.y = y + (rng() - 0.5) * 11;
    POOL.scaleX = wide;
    POOL.scaleY = wide * 0.62;
    POOL.tint = k < 2 ? 0x46040a : 0x7a0a10;
    Decal.stamp(POOL);
  }
}

// ---- fire and smoke ----

export const FLAMES = ParticleEmitter.define({
  texture: 'smoke',
  angleXY: { min: 0, max: TAU },
  speed: { min: 2, max: 14 },
  vz: { min: 25, max: 78 },
  gravity: -20,
  lifespan: { min: 250, max: 680 },
  scale: { from: { min: 0.09, max: 0.19 }, to: 0.02 },
  tint: { min: 0xff5a00, max: 0xffc040 },
  alpha: { from: { min: 0.7, max: 1 }, to: 0 },
  lightRadius: 60,
  unshaded: true,
});
/** The flamethrower's stream (Buenos Aires: el juego's), and the glow on the floor under it. */
export const JET_CORE = ParticleEmitter.define({
  texture: 'smoke',
  layer: GLOW,
  spread: 0.07,
  speed: { min: 260, max: 340 },
  vz: { min: 0, max: 8 },
  lifespan: { min: 160, max: 280 },
  rotation: { min: 0, max: TAU },
  scale: { from: { min: 0.025, max: 0.04 }, to: { min: 0.1, max: 0.15 } },
  tint: { from: 0xfff6d0, to: 0xffa030 },
  alpha: { from: 1, to: 0 },
});
export const JET = ParticleEmitter.define({
  texture: 'smoke',
  layer: GLOW,
  spread: 0.17,
  speed: { min: 200, max: 310 },
  vz: { min: 0, max: 18 },
  gravity: -40,
  rotation: { min: 0, max: TAU },
  lifespan: { min: 280, max: 460 },
  scale: { from: { min: 0.05, max: 0.08 }, to: { min: 0.24, max: 0.36 } },
  tint: { from: 0xffc050, to: 0xa01800 },
  alpha: { from: 0.85, to: 0 },
});
export const JET_LIGHT = ParticleEmitter.define({
  texture: 'smoke',
  layer: GLOW,
  spread: 0.12,
  speed: { min: 180, max: 280 },
  lifespan: { min: 260, max: 400 },
  scale: { from: 0.06, to: 0.2 },
  tint: { from: 0xffd070, to: 0xff4010 },
  alpha: { from: 0.7, to: 0 },
  lightRadius: { min: 80, max: 130 },
});
export const ROCKET_SMOKE = ParticleEmitter.define({
  texture: 'smoke',
  spread: 0.5,
  speed: { min: 5, max: 25 },
  vz: { min: 2, max: 14 },
  gravity: 0,
  lifespan: { min: 500, max: 1000 },
  scale: { from: { min: 0.08, max: 0.14 }, to: { min: 0.3, max: 0.45 } },
  tint: { min: 0x8a8a8a, max: 0xd0d0d0 },
  alpha: { from: { min: 0.35, max: 0.55 }, to: 0 },
});
export const ROCKET_FLAME = ParticleEmitter.define({
  texture: 'smoke',
  layer: GLOW,
  spread: 0.3,
  speed: { min: 20, max: 60 },
  vz: 0,
  gravity: 0,
  lifespan: { min: 60, max: 160 },
  scale: { from: { min: 0.05, max: 0.09 }, to: 0.02 },
  tint: { min: 0xff8a20, max: 0xffe080 },
  alpha: { from: 1, to: 0 },
  lightRadius: 90,
});
/** The tear gas round the hero: low, slow, greenish. */
export const GAS = {
  texture: 'smokePuff',
  count: 1,
  x: 0, y: 0,
  z: { min: 2, max: 16 },
  vx: { min: -14, max: 14 },
  vy: { min: -8, max: 8 },
  vz: { min: 1, max: 9 },
  drag: 0.8,
  gravity: 0,
  rotation: { min: 0, max: TAU },
  lifespan: { min: 900, max: 1700 },
  scale: { from: { min: 0.2, max: 0.35 }, to: { min: 0.5, max: 0.8 } },
  tint: { min: 0xb8cc8a, max: 0xe6eecb },
  alpha: { from: { min: 0.1, max: 0.2 }, to: 0 },
  layer: 'vapour',
};
export const MUZZLE = Flash.define({ lifespan: 34, color: 0xffaa30, radius: 210, glow: 0 });

// ---- the blasts ----

const BLAST_FLASH = Flash.define({ lifespan: 170, color: 0xffa040, radius: 560, glow: 0.5, elevation: 30 });
/** A blast hurts this many of its fireball's radii out, and its push reaches this many. */
export const BLAST_REACH = 2.6;
const PUSH_REACH = 3.6;
const IMPULSE_PER_LENGTH = 2200;
/** Particles a blast throws for a fireball of 20 px, and what all the blasts of a tenth of a second may throw. */
const BLAST_PARTICLES = 620;
const PARTICLE_BUDGET = 5200;
const _near = new Int32Array(4096);
let budgetUntil = 0;
let budget = 0;

/**
 * A blast at (x, y): the fire, the light, the push on every body, the plants flattened, and `hurt(cop, damage, kickX,
 * kickY)` for each cop in reach (all of the damage out to the fireball, less past it). From a logic worker. `bodies` false:
 * a scene without physics (Hold the Barn), whose cops only take the kick.
 */
export function blast(x, y, radius, damage, hurt, bodies = true) {
  const now = Time.simNowMs;
  if (now > budgetUntil) {
    budgetUntil = now + 100;
    budget = PARTICLE_BUDGET;
  }
  // Many at once share the particles: each is coarser, none is missing.
  const wanted = Math.round(BLAST_PARTICLES * Math.min(3, (radius / 20) ** 1.4));
  const particles = Math.max(90, Math.min(wanted, budget));
  budget -= particles;
  bigBlast(x, y, { particles, radius });
  Flash.spawnPreset(BLAST_FLASH, x, y, 20);
  if (particles > 200) SoundManager.play('explosion', x, y);
  flatten(x, y, radius * 1.9, false);
  flatten(x, y, radius * 0.9, true);
  if (bodies) Box2d.explode({ x, y, radius: radius * PUSH_REACH, impulsePerLength: IMPULSE_PER_LENGTH, maskBits: COPS_MASK });
  const reach = radius * BLAST_REACH;
  const count = Math.min(_near.length, Grid.overlapCircle(x, y, reach, _near, COPS_MASK, QUERY_BIT));
  for (let k = 0; k < count; k++) {
    const i = _near[k];
    const dx = Transform.x[i] - x;
    const dy = Transform.y[i] - y;
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    const share = 1 - Math.max(0, distance - radius) / (reach - radius + 6);
    if (share <= 0) continue;
    const kick = 300 + 420 * share;
    hurt(i, damage * (0.35 + 0.65 * share), (dx / distance) * kick, (dy / distance) * kick);
  }
}

// ---- the bodies ----

/**
 * A dead character left lying on the floor for good, as Buenos Aires' (civil.js's stampLyingBody): its parts stamped
 * along (fallX, fallY), a unit vector on the floor. `pieces`: gore.js's blownParts of it.
 */
export function stampBody(pieces, x, y, fallX, fallY, size, tint) {
  const rotation = Math.atan2(fallY * FLOOR_Y, fallX) + Math.PI / 2;
  let top = 0;
  for (const piece of pieces) if (piece.y < top) top = piece.y;
  for (const piece of pieces) {
    const along = (top / 2 - piece.y) * size;
    const across = piece.x * size;
    BODY.texture = piece.texture;
    BODY.x = x + fallX * along - fallY * across;
    BODY.y = y + (fallY * along + fallX * across) * FLOOR_Y;
    BODY.scaleX = BODY.scaleY = size;
    BODY.rotation = rotation;
    BODY.tint = tint;
    Decal.stamp(BODY);
  }
}
const BODY = { texture: '', x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, tint: 0xffffff };
