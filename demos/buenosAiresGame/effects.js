// The game's shots, blood and debris, defined once when this module loads (in every thread that imports it), fired with
// BulletPool.spawnPreset, Flash.spawnPreset and ParticleEmitter.emitPreset: nothing built per shot. Units: px/s, px/s²,
// radians, ms (the engine's since DX-APIUNITS).

const { BulletPool, Flash, ParticleEmitter, RigidBody, Transform, rng } = WEED;

const ALL_AROUND = { min: 0, max: Math.PI * 2 };
const ANY_TURN = { min: 0, max: Math.PI * 2 };

/** The player's gun: the engine's tracer, each shot 5 % faster or slower. One hit kills (Civil.onGotShot). */
export const PLAYER_BULLET = BulletPool.define({ damage: 1, lifespan: 900, speedFactor: { min: 0.95, max: 1.05 } });

/** The muzzle's flash: orange, 30 ms, no halo, from the gun's height. */
export const MUZZLE_FLASH = Flash.define({ lifespan: 30, color: 0xffaa00, radius: 260, glow: 0 });

// ---- blood ----

/** blood.png is this many px wide. */
const BLOOD_PX = 32;
/** A drop is 0.2 to 2 px across (no more than about 3 cm in the barrio's people's size: the owner's, 2026-12-14). */
export const DROP_SCALE = { min: 0.2 / BLOOD_PX, max: 2 / BLOOD_PX };
/** A death throws between these many drops. */
export const DEATH_DROPS = { min: 100, max: 500 };

/** A death's blood: fine drops of every size, thrown round the body and left on the floor (stains in the decals). */
export const DEATH_BLOOD = ParticleEmitter.define({
  texture: 'blood',
  angleXY: ALL_AROUND,
  speed: { min: 15, max: 140 },
  vz: { min: 0, max: 220 },
  lifespan: 1500,
  gravity: 540,
  scale: DROP_SCALE,
  rotation: ANY_TURN,
  alpha: { min: 0.55, max: 0.95 },
  tint: { min: 0x880000, max: 0xffffff },
  stayOnTheFloor: true,
});

/** A spray of fine drops out of the wound, the way the bullet went (the shot's direction per emit). */
export const BLOOD_SPRAY = ParticleEmitter.define({
  texture: '_whiteCircle',
  spread: 0.7,
  speed: { min: 40, max: 220 },
  vz: { min: 30, max: 200 },
  z: 18,
  lifespan: 1200,
  gravity: 700,
  scale: { min: 0.04, max: 0.12 },
  alpha: { min: 0.6, max: 1 },
  tint: { min: 0x5a0000, max: 0xa80c0c },
  stayOnTheFloor: true,
});

// ---- what a bullet hits ----

/** Sparks off metal (a car, a lamp post, a traffic light), back the way the shot came. */
export const METAL_SPARKS = ParticleEmitter.define({
  texture: '_whiteCircle',
  spread: 1.1,
  speed: { min: 120, max: 420 },
  vz: { min: 40, max: 260 },
  rotation: ANY_TURN,
  gravity: 1600,
  lifespan: { min: 120, max: 320 },
  scale: { min: 0.06, max: 0.18 },
  tint: { min: 0xffd000, max: 0xffffff },
  alpha: { min: 0.8, max: 1 },
  unshaded: true,
  despawnOnGroundContact: true,
});

/** A car's glass: light blue-white bits that fall and stay on the floor. */
export const GLASS_BITS = ParticleEmitter.define({
  texture: 'square',
  spread: 1.3,
  speed: { min: 30, max: 160 },
  vz: { min: 0, max: 160 },
  rotation: ANY_TURN,
  gravity: 900,
  lifespan: { min: 500, max: 900 },
  scale: { min: 0.05, max: 0.14 },
  tint: { min: 0xa8d8ff, max: 0xffffff },
  alpha: { min: 0.6, max: 0.95 },
  stayOnTheFloor: true,
});

/** Plaster off a wall: pale bits back the way the shot came, left on the floor. */
export const PLASTER_BITS = ParticleEmitter.define({
  texture: 'square',
  spread: 1.2,
  speed: { min: 40, max: 200 },
  vz: { min: 20, max: 200 },
  rotation: ANY_TURN,
  gravity: 1000,
  lifespan: { min: 500, max: 900 },
  scale: { min: 0.06, max: 0.22 },
  tint: { min: 0x8c8274, max: 0xe9dfcc },
  alpha: 1,
  stayOnTheFloor: true,
});

/** Brick under the plaster: red-brown bits. */
export const BRICK_BITS = ParticleEmitter.define({
  texture: 'square',
  spread: 1.2,
  speed: { min: 40, max: 180 },
  vz: { min: 20, max: 180 },
  rotation: ANY_TURN,
  gravity: 1000,
  lifespan: { min: 500, max: 900 },
  scale: { min: 0.06, max: 0.2 },
  tint: { min: 0x6e2a1c, max: 0xc0603e },
  alpha: 1,
  stayOnTheFloor: true,
});

/** The dust of a hit on a wall: a few slow grey puffs that rise and fade. */
export const WALL_DUST = ParticleEmitter.define({
  texture: 'smoke',
  spread: 1.4,
  speed: { min: 6, max: 30 },
  vz: { min: 6, max: 24 },
  rotation: ANY_TURN,
  gravity: 0,
  lifespan: { min: 500, max: 1100 },
  scale: { min: 0.12, max: 0.3 },
  tint: { min: 0x9a9184, max: 0xcfc6b8 },
  alpha: { from: { min: 0.25, max: 0.45 }, to: 0 },
});

/** Bark and wood off a trunk, left on the floor. */
export const WOOD_CHIPS = ParticleEmitter.define({
  texture: 'square',
  spread: 1.3,
  speed: { min: 50, max: 220 },
  vz: { min: 40, max: 220 },
  rotation: ANY_TURN,
  gravity: 1100,
  lifespan: { min: 400, max: 800 },
  scale: { min: 0.05, max: 0.18 },
  tint: { min: 0x4a3728, max: 0xc4a484 },
  alpha: 1,
  stayOnTheFloor: true,
});

/** Leaves knocked off the crown: they drift down slowly, from high up. */
export const LEAVES = ParticleEmitter.define({
  texture: 'square',
  angleXY: ALL_AROUND,
  speed: { min: 5, max: 30 },
  z: { min: 40, max: 110 },
  vz: { min: -10, max: 10 },
  rotation: ANY_TURN,
  angularVelocity: { min: -4, max: 4 },
  gravity: 60,
  lifespan: { min: 1500, max: 3000 },
  scale: { min: 0.06, max: 0.14 },
  tint: { min: 0x2f5a1e, max: 0x8fbf4a },
  alpha: 1,
  stayOnTheFloor: true,
});

/** Grey bits off anything else (a bench, a bin, a post box). */
export const GREY_BITS = ParticleEmitter.define({
  texture: 'square',
  spread: 1.2,
  speed: { min: 40, max: 200 },
  vz: { min: 20, max: 200 },
  rotation: ANY_TURN,
  gravity: 1000,
  lifespan: { min: 400, max: 800 },
  scale: { min: 0.05, max: 0.16 },
  tint: { min: 0x3c3c3c, max: 0xb4b4b4 },
  alpha: 1,
  stayOnTheFloor: true,
});

/** The short flash of a hit on something hard, at the gun's height. */
export const HIT_FLASH = Flash.define({ lifespan: 20, color: 0xffe080, radius: 120, glow: 0, elevation: 20 });

/** The height a shot hits at (px over the floor): the gun's, give or take. */
const HIT_HEIGHT = 20;

/** Where the debris of a hit flies: back toward the shooter (a unit vector into _back; 0, 0 when there is none). */
const _back = { x: 0, y: 0 };
function backToShooter(hitX, hitY, ownerId) {
  _back.x = 0;
  _back.y = 0;
  if (!(ownerId >= 0) || Transform.active[ownerId] !== 1) return _back;
  const dx = Transform.x[ownerId] - hitX;
  const dy = Transform.y[ownerId] - hitY;
  const length = Math.sqrt(dx * dx + dy * dy);
  if (length > 0) {
    _back.x = dx / length;
    _back.y = dy / length;
  }
  return _back;
}

/** Debris with no shooter to fly back to goes straight up the screen's way: a direction is needed for a speed. */
const dirX = (v) => (v.x || v.y ? v.x : 0);
const dirY = (v) => (v.x || v.y ? v.y : -1);
const count = (least, more) => least + Math.floor(rng() * more);

/** A bullet in a wall: plaster, sometimes brick, and dust. */
export function hitWall(hitX, hitY, ownerId) {
  const back = backToShooter(hitX, hitY, ownerId);
  const z = HIT_HEIGHT + rng() * 10;
  ParticleEmitter.emitPreset(PLASTER_BITS, hitX, hitY, z, count(6, 6), dirX(back), dirY(back));
  if (rng() < 0.5) ParticleEmitter.emitPreset(BRICK_BITS, hitX, hitY, z, count(2, 4), dirX(back), dirY(back));
  ParticleEmitter.emitPreset(WALL_DUST, hitX, hitY, z, count(2, 2), dirX(back), dirY(back));
}

/** A bullet in metal and glass (a car): sparks, glass, a flash. */
export function hitCar(hitX, hitY, ownerId) {
  const back = backToShooter(hitX, hitY, ownerId);
  ParticleEmitter.emitPreset(METAL_SPARKS, hitX, hitY, HIT_HEIGHT, count(8, 8), dirX(back), dirY(back));
  if (rng() < 0.6) ParticleEmitter.emitPreset(GLASS_BITS, hitX, hitY, HIT_HEIGHT + 6, count(4, 6), dirX(back), dirY(back));
  Flash.spawnPreset(HIT_FLASH, hitX, hitY);
}

/** A bullet in a pole (a lamp post, a traffic light): sparks and a flash. */
export function hitMetal(hitX, hitY, ownerId) {
  const back = backToShooter(hitX, hitY, ownerId);
  ParticleEmitter.emitPreset(METAL_SPARKS, hitX, hitY, HIT_HEIGHT, count(8, 8), dirX(back), dirY(back));
  Flash.spawnPreset(HIT_FLASH, hitX, hitY);
}

/** A bullet in a tree: wood chips off the trunk, leaves from the crown. */
export function hitTree(hitX, hitY, ownerId) {
  const back = backToShooter(hitX, hitY, ownerId);
  ParticleEmitter.emitPreset(WOOD_CHIPS, hitX, hitY, HIT_HEIGHT, count(6, 6), dirX(back), dirY(back));
  ParticleEmitter.emitPreset(LEAVES, hitX, hitY, undefined, count(3, 5));
}

/** A bullet in anything else: grey bits and a few sparks. */
export function hitThing(hitX, hitY, ownerId) {
  const back = backToShooter(hitX, hitY, ownerId);
  ParticleEmitter.emitPreset(GREY_BITS, hitX, hitY, HIT_HEIGHT, count(5, 5), dirX(back), dirY(back));
  ParticleEmitter.emitPreset(METAL_SPARKS, hitX, hitY, HIT_HEIGHT, count(3, 4), dirX(back), dirY(back));
}

/** A person shot: a spray of fine drops out the far side, the way the bullet went. */
export function hitPerson(x, y, ownerId) {
  const back = backToShooter(x, y, ownerId);
  if (back.x || back.y) ParticleEmitter.emitPreset(BLOOD_SPRAY, x, y, undefined, count(18, 14), -back.x, -back.y);
}

// ---- a crash ----

/** A crash's sparks start sliding no slower than this (px/s, times the crash's share); faster crashes throw them faster. */
const CRASH_SPARKS_FROM = 40;
/** A spark a this many px/s of the crash over CRASH_SPARKS_FROM, up to CRASH_SPARKS_MAX. */
const CRASH_PX_PER_SPARK = 5;
const CRASH_SPARKS_MAX = 120;
/** A crash this fast or faster also flashes. */
const CRASH_FLASH_SPEED = 160;

/**
 * Car `index` crashed into `other` at `speed` px/s (how fast they met): sparks where they touched, more and faster the
 * faster the crash, sprayed the way the car went; a flash for a hard one. `reach`: how far the car's edge is from its
 * middle toward `other` (px). Nothing under CRASH_SPARKS_FROM.
 */
export function crashSparks(index, other, speed, reach) {
  if (!(speed > CRASH_SPARKS_FROM)) return;
  const x = Transform.x[index];
  const y = Transform.y[index];
  let dx = Transform.x[other] - x;
  let dy = Transform.y[other] - y;
  const distance = Math.sqrt(dx * dx + dy * dy) || 1;
  dx /= distance;
  dy /= distance;
  // Where they touched: the car's edge toward the other, not past half the way.
  const along = Math.min(reach, distance * 0.5);
  const hitX = x + dx * along;
  const hitY = y + dy * along;
  // Thrown the way the car went (its velocity), else back from what it hit.
  let wayX = RigidBody.vx[index];
  let wayY = RigidBody.vy[index];
  const moving = Math.sqrt(wayX * wayX + wayY * wayY);
  if (moving > 1) {
    wayX /= moving;
    wayY /= moving;
  } else {
    wayX = -dx;
    wayY = -dy;
  }
  const sparks = Math.min(CRASH_SPARKS_MAX, Math.round((speed - CRASH_SPARKS_FROM) / CRASH_PX_PER_SPARK) + 3);
  const fast = 0.6 + Math.min(2, speed / 350);
  ParticleEmitter.withSpeedFactor(fast).emitPreset(METAL_SPARKS, hitX, hitY, 8 + rng() * 8, sparks, wayX, wayY);
  if (speed >= CRASH_FLASH_SPEED) Flash.spawnPreset(HIT_FLASH, hitX, hitY);
}
