// gore.js – what is left of an LPC character a blast was too strong for: its body parts thrown along the blast's push,
// a lot of blood, and the stains all of it leaves on the ground.
//
// Every .lpc character carries its body cut into loose parts (`parts.blown` in the file: head, chest, hips, upper arms,
// forearms, thighs, shins, per direction; sideways the far arm is hidden). Each part is a frame of the atlas of its own
// name, `${character}_part_blown_${direction}_${fragment}`: a particle can draw it, and the decal stamp can stamp it.
//
// Everything here is a CPU particle with height (ParticleEmitter.emit): it starts in the air (z < 0 is up), falls with
// gravity, may bounce, and when it lands for good (`stayOnTheFloor`) the particle worker stamps it into the decals and
// frees it, turned as it was drawn when it landed. So the parts and the blood stay on the ground as stains, like
// Blastforge's debris, each part at the angle its spin left it.
//
// The engine draws these particles and stamps them, but cannot be asked where a particle is (no read-back) nor have one
// particle leave others behind (no trails). The blood trails work around that: each flying part is thrown together
// with a few dozen drops on the same heading, slower. They fly in a line behind the part and land in a line behind
// where it lands: a streak of drops along its path.
//
// Units are the particle system's: px per frame at 60 fps, px/frame² for gravity, degrees, milliseconds.

import WEED from '/src/index.js';

const { ParticleEmitter, Decal, AdobeAnimRegistry, mixTint } = WEED;

const FPS = 60;
export const FRAME_MS = 1000 / FPS;
/** Gravity on parts and blood, px/frame² (720 px/s²): a part thrown up at 4 px/frame is back down in under a second. */
export const GORE_GRAVITY = 0.2;
/** A particle's lifespan is a Uint16 of ms. */
const MAX_LIFESPAN_MS = 65535;

// Parts
/** A part leaves at this share of the kick the blast gave the body (px/s): parts fly less far than a thrown body. */
const PART_SPEED_SHARE = 0.35;
/** The fastest a part leaves, px/s, so a huge blast does not throw them out of the view. */
const MAX_PART_SPEED = 700;
/** Parts fan out up to this far either side of the kick's heading, radians. */
const PART_FAN = 0.55;
/** How much a part's place on the body turns its heading, per px off the middle: the left arm goes further left. */
const PART_SPREAD_FROM_BODY = 0.03;
/** One bounce, low: parts tumble once and stay. */
const PART_BOUNCES = 1;
const PART_BOUNCINESS = 0.3;
const PART_BOUNCE_FRICTION = 0.45;
/** How fast a part spins, degrees per ms, either way: one to three turns a second. */
const PART_SPIN_MIN = 0.36;
const PART_SPIN_MAX = 1.08;
/** Lifespan past the landing a part is given, ms: room for a slower frame rate, which lands it a little later. */
const LIFESPAN_MARGIN_MS = 3000;

// Blood
/** A built-in 8×8 white disc, tinted red. Small drops look like pixel art at the camera's zoom. */
const DROP_TEXTURE = '_whiteCircle';
/** A built-in 64×64 white disc with a soft edge: the pool under the body. */
const POOL_TEXTURE = '_whiteCircle_64x64';
/** Blood colors: each drop picks one between these, channel by channel. */
const BLOOD_RED = { min: 0x5c0000, max: 0xb01410 };
const POOL_DARK = 0x3e0000;
const POOL_LIGHT = 0x6a0606;
/** Drops at a kick just past the threshold; a stronger kick scales them up to GORE_SCALE_MAX times. */
const MIST_DROPS = 220; // every way, from the whole body
const SPRAY_DROPS = 360; // along the kick
const BIG_SPLATS = 40; // fat drops that fall close and leave the big stains
const TRAIL_DROPS_PER_PART = 40;
const POOL_STAMPS = 8;
const GORE_SCALE_MAX = 3;

// ---------------------------------------------------------------------------------------------------------------------
// The parts of a character
// ---------------------------------------------------------------------------------------------------------------------

const partsCache = new Map(); // `${character}/${direction}` -> pieces
const warnedWithoutParts = new Set();

/**
 * The loose parts of `character` facing `direction`: each piece's atlas frame and where it rests, its centre from the
 * feet (px, y down: negative is up the body). The engine reads them from the .lpc file into the character's asset
 * (AdobeAnimRegistry.getAsset(name).lpcParts, on every thread), though the guide and the types do not list that field
 * yet. The pieces differ by character (one or two for the head, say), so they are not guessed: a character without
 * them bursts into blood alone, with one warning.
 * @param {string} character the LpcCharacters asset name
 * @param {'up'|'left'|'down'|'right'} direction
 * @returns {{ texture: string, x: number, y: number }[]}
 */
export function blownParts(character, direction) {
  const key = `${character}/${direction}`;
  let pieces = partsCache.get(key);
  if (pieces !== undefined) return pieces;
  pieces = [];
  const fromFile = AdobeAnimRegistry.getAsset(character)?.lpcParts?.blown?.[direction];
  if (fromFile) {
    for (const fragmentPieces of Object.values(fromFile)) {
      for (const piece of fragmentPieces) pieces.push({ texture: piece.texture, x: piece.x, y: piece.y });
    }
  } else if (!warnedWithoutParts.has(character)) {
    warnedWithoutParts.add(character);
    console.warn(`lpcBlastScene: ${character} has no parts.blown facing ${direction}: it bursts into blood alone`);
  }
  partsCache.set(key, pieces);
  return pieces;
}

// ---------------------------------------------------------------------------------------------------------------------
// When a part lands
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The frame (at 60 fps) on which a heighted particle lands for good, stepped as the particle worker steps it
 * (wasm/particleIntegrate.c, its heighted pass): gravity first, then it moves while in the air (z < 0); on the floor,
 * falling, it bounces while it has bounces and the rebound beats two frames of gravity, else it lands.
 * @param {number} z height, px (negative is up)
 * @param {number} vz px/frame (negative is up)
 * @param {number} gravity px/frame²
 * @param {number} bounces
 * @param {number} bounciness
 * @returns {number}
 */
export function framesUntilLanding(z, vz, gravity, bounces, bounciness) {
  const minRebound = gravity > 0.025 ? gravity * 2 : 0.05;
  for (let frame = 1; frame < 10000; frame++) {
    vz += gravity;
    if (z < 0) {
      z += vz;
      continue;
    }
    if (bounces > 0 && vz > 0 && vz * bounciness > minRebound) {
      bounces--;
      vz = -vz * bounciness;
      z = vz;
      continue;
    }
    return frame;
  }
  return 10000;
}

// ---------------------------------------------------------------------------------------------------------------------
// The burst
// ---------------------------------------------------------------------------------------------------------------------

// emit() copies the fields it reads, so each kind of particle has one config object, reused for every emit.
const partConfig = {
  count: 1,
  texture: '',
  x: 0,
  y: 0,
  z: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  gravity: GORE_GRAVITY,
  lifespan: 1000,
  rotation: { min: 0, max: 360 },
  angularVelocity: 0,
  bounces: PART_BOUNCES,
  bounciness: PART_BOUNCINESS,
  bounceFriction: PART_BOUNCE_FRICTION,
  stayOnTheFloor: true,
};

const trailConfig = {
  count: TRAIL_DROPS_PER_PART,
  texture: DROP_TEXTURE,
  x: 0,
  y: 0,
  z: 0,
  dirX: 1,
  dirY: 0,
  spread: 0.08,
  speed: { min: 0, max: 0 },
  vz: { min: 0, max: 0 },
  gravity: GORE_GRAVITY,
  lifespan: 5000,
  scale: { min: 0.2, max: 0.55 },
  tint: BLOOD_RED,
  alpha: { min: 0.85, max: 1 },
  stayOnTheFloor: true,
};

// Where on the body each kind of drop starts, px above the feet (negative is up).
const MIST_Z = Object.freeze({ min: -34, max: -8 });
const SPRAY_Z = Object.freeze({ min: -30, max: -10 });
const SPLAT_Z = Object.freeze({ min: -26, max: -12 });

const mistConfig = {
  count: MIST_DROPS,
  texture: DROP_TEXTURE,
  x: { min: 0, max: 0 },
  y: { min: 0, max: 0 },
  z: { ...MIST_Z }, // from the feet up to the head
  angleXY: { min: 0, max: 360 },
  speed: { min: 0, max: 0 },
  vz: { min: -3.8, max: -0.5 },
  gravity: GORE_GRAVITY,
  lifespan: 5000,
  scale: { min: 0.2, max: 0.6 },
  tint: BLOOD_RED,
  alpha: { min: 0.85, max: 1 },
  stayOnTheFloor: true,
};

const sprayConfig = {
  count: SPRAY_DROPS,
  texture: DROP_TEXTURE,
  x: { min: 0, max: 0 },
  y: { min: 0, max: 0 },
  z: { ...SPRAY_Z },
  dirX: 1,
  dirY: 0,
  spread: 0.6,
  speed: { min: 0, max: 0 },
  vz: { min: -4.5, max: -1 },
  gravity: GORE_GRAVITY,
  lifespan: 5000,
  scale: { min: 0.25, max: 0.75 },
  tint: BLOOD_RED,
  alpha: { min: 0.85, max: 1 },
  stayOnTheFloor: true,
};

const splatConfig = {
  count: BIG_SPLATS,
  texture: DROP_TEXTURE,
  x: { min: 0, max: 0 },
  y: { min: 0, max: 0 },
  z: { ...SPLAT_Z },
  angleXY: { min: 0, max: 360 },
  speed: { min: 0.1, max: 1.4 },
  vz: { min: -2.6, max: -0.8 },
  gravity: GORE_GRAVITY,
  lifespan: 5000,
  scale: { min: 0.9, max: 1.8 },
  tint: BLOOD_RED,
  alpha: { min: 0.9, max: 1 },
  stayOnTheFloor: true,
};

const poolStamp = { texture: POOL_TEXTURE, x: 0, y: 0, scaleX: 1, scaleY: 1, tint: POOL_DARK, alpha: 0.92 };

/**
 * A character bursts: its parts and its blood fly along the kick the blast gave its body, and land as stains.
 * @param {object} burst
 * @param {number} burst.x the character's feet, world px
 * @param {number} burst.y
 * @param {number} [burst.z] the feet's height above the ground when it bursts, px (negative is up: in the air)
 * @param {string} burst.character its LpcCharacters asset name
 * @param {'up'|'left'|'down'|'right'} burst.direction the way it faced (the parts are cut per direction)
 * @param {number} burst.kickX the velocity the blast gave its body, px/s (measured: see lpcBlastScene.js)
 * @param {number} burst.kickY
 * @param {number} burst.gibKick the kick past which characters burst, px/s: how far past it scales the gore
 * @returns {number} the particles emitted
 */
export function burstIntoGibs({ x, y, z = 0, character, direction, kickX, kickY, gibKick }) {
  const kick = Math.sqrt(kickX * kickX + kickY * kickY);
  // The heading of the kick: away from the blast, as Box2D pushed the body.
  const headingX = kick > 0 ? kickX / kick : 1;
  const headingY = kick > 0 ? kickY / kick : 0;
  // 1 at the threshold, more for a body blown far past it: more blood, faster.
  const gore = clamp(kick / Math.max(1, gibKick), 1, GORE_SCALE_MAX);
  const partSpeed = Math.min(MAX_PART_SPEED, kick * PART_SPEED_SHARE) / FPS;
  let emitted = 0;

  for (const piece of blownParts(character, direction)) {
    emitted += throwPart(piece, x, y, z, headingX, headingY, partSpeed, gore);
  }

  // A mist of blood every way from the whole body.
  const mist = mistConfig;
  mist.count = Math.round(MIST_DROPS * gore);
  setRange(mist.x, x, 5);
  setRange(mist.y, y, 3);
  liftRange(mist.z, MIST_Z, z);
  mist.speed.min = 0.3;
  mist.speed.max = 2.4 * Math.sqrt(gore);
  emitted += ParticleEmitter.emit(mist);

  // Most of it sprayed along the kick, as far as the parts go.
  const spray = sprayConfig;
  spray.count = Math.round(SPRAY_DROPS * gore);
  setRange(spray.x, x, 4);
  setRange(spray.y, y, 3);
  liftRange(spray.z, SPRAY_Z, z);
  spray.dirX = headingX;
  spray.dirY = headingY;
  spray.speed.min = partSpeed * 0.15;
  spray.speed.max = partSpeed * 1.1;
  emitted += ParticleEmitter.emit(spray);

  // Fat drops that fall close: the big stains around the body.
  const splats = splatConfig;
  splats.count = Math.round(BIG_SPLATS * gore);
  setRange(splats.x, x, 4);
  setRange(splats.y, y, 3);
  liftRange(splats.z, SPLAT_Z, z);
  emitted += ParticleEmitter.emit(splats);

  // The pool where the body stood: a few dark, wide, flattened stains, smeared a little toward the kick.
  for (let k = 0; k < POOL_STAMPS; k++) {
    const along = random(0, 10) * Math.sqrt(gore);
    poolStamp.x = x + headingX * along + random(-7, 7);
    poolStamp.y = y + headingY * along * 0.6 + random(-4, 4);
    poolStamp.scaleX = random(0.32, 0.56) * Math.sqrt(gore);
    poolStamp.scaleY = poolStamp.scaleX * 0.62; // the ground is seen at a slant: flatter than wide
    poolStamp.tint = mixTint(POOL_DARK, POOL_LIGHT, Math.random());
    Decal.stamp(poolStamp);
  }
  return emitted;
}

/** One part, thrown along the kick and fanned out, spinning; and its trail of drops. */
function throwPart(piece, x, y, feetZ, headingX, headingY, partSpeed, gore) {
  // Its heading: the kick's, turned by up to PART_FAN either way and pushed out from the body's middle.
  const turn = (Math.random() + Math.random() - 1) * PART_FAN;
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  let dx = headingX * c - headingY * s + piece.x * PART_SPREAD_FROM_BODY;
  let dy = headingX * s + headingY * c;
  const length = Math.sqrt(dx * dx + dy * dy) || 1;
  dx /= length;
  dy /= length;
  const speed = partSpeed * random(0.55, 1.15);
  const vz = -random(2.4, 4.6) * Math.sqrt(gore);
  // It starts where it was on the body: on the ground under it (the feet's row), at its height above the feet (and the
  // feet's own, in the air). A heighted particle must start in the air (z < 0), or it counts as landed at once.
  const z = Math.min(-1, piece.y + feetZ);

  // It lives past its landing, where the particle worker stamps it: framesUntilLanding() steps it as the worker does.
  const landingMs = framesUntilLanding(z, vz, GORE_GRAVITY, PART_BOUNCES, PART_BOUNCINESS) * FRAME_MS;
  const lifespan = Math.min(MAX_LIFESPAN_MS, Math.round(landingMs + LIFESPAN_MARGIN_MS));

  const p = partConfig;
  p.texture = piece.texture;
  p.x = x + piece.x;
  p.y = y + random(-1.5, 1.5);
  p.z = z;
  p.vx = dx * speed;
  p.vy = dy * speed;
  p.vz = vz;
  p.lifespan = lifespan;
  p.angularVelocity = random(PART_SPIN_MIN, PART_SPIN_MAX) * (Math.random() < 0.5 ? -1 : 1);
  let emitted = ParticleEmitter.emit(p);

  // The trail: drops on the same heading, slower and lower, landing in a line behind the part.
  const t = trailConfig;
  t.count = Math.round(TRAIL_DROPS_PER_PART * Math.sqrt(gore));
  t.x = p.x;
  t.y = p.y;
  t.z = z;
  t.dirX = dx;
  t.dirY = dy;
  t.speed.min = speed * 0.2;
  t.speed.max = speed * 0.95;
  t.vz.min = vz; // vz is negative: min is the higher throw
  t.vz.max = vz * 0.5;
  emitted += ParticleEmitter.emit(t);
  return emitted;
}

function setRange(range, center, half) {
  range.min = center - half;
  range.max = center + half;
}

/** A drop kind's heights on the body (from the feet), lifted by the feet's height: in the air, the blood starts higher. */
function liftRange(range, onBody, feetZ) {
  range.min = onBody.min + feetZ;
  range.max = onBody.max + feetZ;
}

const random = (min, max) => min + (max - min) * Math.random();
const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
