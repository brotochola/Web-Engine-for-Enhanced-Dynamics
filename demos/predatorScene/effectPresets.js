// Predator's particle and flash presets (E-538). Each effect a game object fires again and again is defined once, when
// this module loads (in every thread that imports it: each logic worker has its own), and fired with
// ParticleEmitter.emitPreset / Flash.spawnPreset and what varies per shot. A preset emit makes no garbage: no config
// object, no {min, max} objects, no texture name built per shot. What a call site draws itself (a count, a height, a
// burst's vz or flip, a fire's fade) it passes per emit. Heights are px and vertical speeds (vz) px/s, positive up, as
// Transform.z; speeds are px/s, gravities px/s² and angles radians.
const { BulletPool, Flash, ParticleEmitter } = WEED;

/** Any heading on the floor, in radians. */
const ALL_AROUND = { min: 0, max: Math.PI * 2 };
/** Any turn of the sprite, in radians. */
const ANY_TURN = { min: 0, max: Math.PI * 2 };

// ---------------------------------------------------------------------------------------------------------------------
// People (person.js)
// ---------------------------------------------------------------------------------------------------------------------

/** A muzzle sprite, one of three, facing the shot (the shot's direction per emit), for 50 ms. Two per shot. */
export const MUZZLE_SPRITE = ParticleEmitter.define({
  count: 1,
  texture: ['muzzle1', 'muzzle2', 'muzzle3'],
  scaleX: { min: 0.5, max: 1 },
  scaleY: { min: 0.5, max: 1 },
  alpha: { min: 0.5, max: 1 },
  faceDirection: true,
  gravity: 0,
  lifespan: 50,
});

// The weapons' bullets (E-541), one preset a weapon (Person.WEAPONS names its own): the engine's tracer (DX-GPUBULLETS)
// and the weapon's damage, each shot 10 % faster or slower so a squad's tracers do not fly in step. The shot passes its
// place, the muzzle's height, its velocity and its shooter.
const VARIED_SPEED = { min: 0.9, max: 1.1 };
export const PISTOL_BULLET = BulletPool.define({ damage: 0.66, speedFactor: VARIED_SPEED });
export const MACHINE_GUN_BULLET = BulletPool.define({ damage: 0.2, speedFactor: VARIED_SPEED });

/** The muzzle's flash: orange, 18 ms, no halo; spawned at the gun's height (person.js passes it as z), which casts its shadows. */
export const MUZZLE_FLASH = Flash.define({ lifespan: 18, color: 0xffaa00, radius: 1000, glow: 0 });

/** A shot's sparks, thrown along it (its direction per emit) within 10 degrees either side; gone when they land. */
export const SHOT_SPARKS = ParticleEmitter.define({
  spread: (10 * Math.PI) / 180,
  speed: { min: 6, max: 600 },
  rotation: ANY_TURN,
  vz: { min: -300, max: 60 },
  gravity: 1440,
  lifespan: { min: 33, max: 100 },
  scale: { min: 0.15, max: 0.5 },
  texture: '_whiteCircle',
  tint: { min: 0xffff00, max: 0xffffff },
  alpha: { min: 0.5, max: 0.8 },
  despawnOnGroundContact: true,
});

/** A wound's blood (as many drops as the damage, per emit), left on the floor. */
export const WOUND_BLOOD = ParticleEmitter.define({
  texture: 'blood',
  angleXY: ALL_AROUND,
  speed: { min: 42, max: 100 },
  vz: { min: 0, max: 240 },
  lifespan: 2000,
  gravity: 792,
  scale: { min: 0.12, max: 0.3 },
  alpha: { min: 0.66, max: 0.95 },
  tint: { min: 0xaaaaaa, max: 0xffffff },
  stayOnTheFloor: true,
});

/** The blood of a death, left on the floor. */
export const DEATH_BLOOD = ParticleEmitter.define({
  texture: 'blood',
  angleXY: ALL_AROUND,
  speed: { min: 42, max: 120 },
  vz: { min: 0, max: 240 },
  lifespan: 2000,
  gravity: 540,
  scale: { min: 0.1, max: 0.2 },
  alpha: { min: 0.4, max: 0.9 },
  tint: { min: 0xaaaaaa, max: 0xffffff },
  stayOnTheFloor: true,
});

/** The player's muzzle flash (player.js), 35 px up as it is drawn. */
export const PLAYER_MUZZLE_FLASH = Flash.define({ lifespan: 17, color: 0xffbb11, radius: 1581, glow: 0.5, elevation: 35 });

// ---------------------------------------------------------------------------------------------------------------------
// Fire and explosions (fire.js, explosion.js)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A fire's square sparks, floating up: a burst's vz per emit (withVz), its scale and alpha fading with the fire
 * (withScaleFactor and withAlphaFactor of its fade).
 */
export const FIRE_SPARKS = ParticleEmitter.define({
  angleXY: ALL_AROUND,
  speed: { min: 0, max: 60 },
  gravity: -360,
  lifespan: { min: 200, max: 500 },
  scale: 0.25,
  texture: 'square',
  tint: { min: 0xffff00, max: 0xffbb00 },
  alpha: { min: 0.8, max: 1 },
});

/**
 * A smoke puff, a fire's or an explosion's: a burst's vz and flip per emit (withVz, withFlip); a fire's smoke is
 * scaled by its size and fade, and fades with it (withScaleFactor, withAlphaFactor).
 */
export const SMOKE = ParticleEmitter.define({
  angleXY: ALL_AROUND,
  speed: { min: 0, max: 60 },
  gravity: 0,
  rotation: ANY_TURN,
  lifespan: { min: 500, max: 2000 },
  scale: { min: 1, max: 3 },
  texture: 'smoke',
  tint: { min: 0xaaaaaa, max: 0x666666 },
  alpha: { from: { min: 0.15, max: 0.3 }, to: 0 },
});

/** An explosion's square sparks, fast (a burst's vz per emit). */
export const EXPLOSION_SPARKS = ParticleEmitter.define({
  angleXY: ALL_AROUND,
  speed: { min: 600, max: 1200 },
  rotation: ANY_TURN,
  gravity: 2160,
  lifespan: { min: 100, max: 300 },
  scale: { min: 0.25, max: 0.5 },
  texture: 'square',
  tint: { min: 0xffff00, max: 0xffbb00 },
  alpha: { min: 0.8, max: 1 },
  stayOnTheFloor: false,
});

// ---------------------------------------------------------------------------------------------------------------------
// Hits on things (barrel.js, rock.js, house.js, tallLight.js, tree.js, lootable.js)
// ---------------------------------------------------------------------------------------------------------------------

/** Sparks off a barrel's metal, as fast as the barrel is wide (withSpeedFactor of its radius), a hit's vz per emit. */
export const BARREL_SPARKS = ParticleEmitter.define({
  angleXY: ALL_AROUND,
  speed: { min: 12, max: 24 },
  rotation: ANY_TURN,
  gravity: 2160,
  lifespan: { min: 100, max: 300 },
  scale: { min: 0.15, max: 0.5 },
  texture: '_whiteCircle',
  tint: { min: 0xffff00, max: 0xffbb00 },
  alpha: { min: 0.8, max: 1 },
  stayOnTheFloor: false,
  despawnOnGroundContact: true,
});

/** A barrel's spark of light: its strength drawn per hit gives its reach and halo (withRadius, withGlow); 20 px up. */
export const BARREL_FLASH = Flash.define({ lifespan: 18, color: 0xffee00, elevation: 20 });

/** Sparks off a rock (a hit's vz per emit). */
export const ROCK_SPARKS = ParticleEmitter.define({
  angleXY: ALL_AROUND,
  speed: { min: 120, max: 240 },
  rotation: ANY_TURN,
  gravity: 2160,
  lifespan: { min: 100, max: 300 },
  scale: { min: 0.15, max: 0.5 },
  texture: '_whiteCircle',
  tint: { min: 0xffff00, max: 0xffbb00 },
  alpha: { min: 0.8, max: 1 },
  stayOnTheFloor: false,
  despawnOnGroundContact: true,
});

/** Yellow chips off a wall or a lamp post (as many as the damage, per emit). */
export const WALL_CHIPS = ParticleEmitter.define({
  texture: 'square',
  angleXY: ALL_AROUND,
  speed: { min: 90, max: 240 },
  vz: { min: -360, max: -120 },
  lifespan: { min: 400, max: 800 },
  gravity: 1260,
  scale: { min: 0.15, max: 0.4 },
  alpha: { min: 0.7, max: 1 },
  tint: { min: 0xffff00, max: 0xffffff },
  rotation: ANY_TURN,
  stayOnTheFloor: false,
  despawnOnGroundContact: true,
});

/** The short flash of a hit on a wall or a lamp post, 20 px up. */
export const WALL_HIT_FLASH = Flash.define({ lifespan: 18, color: 0xffee00, radius: 707, glow: 0.1, elevation: 20 });

/** Bark and wood chips off a tree (a hit's vz per emit), left on the floor. */
export const TREE_CHIPS = ParticleEmitter.define({
  angleXY: ALL_AROUND,
  speed: { min: 120, max: 480 },
  rotation: ANY_TURN,
  gravity: 2160,
  lifespan: { min: 100, max: 300 },
  scale: { min: 0.15, max: 1 },
  texture: '_whiteCircle',
  tint: { min: 0x4a3728, max: 0xc4a484 },
  alpha: 1,
  stayOnTheFloor: true,
});

/** Square sparks off something hard, as fast as it is wide (withSpeedFactor of its radius), a hit's vz per emit. */
export const HARD_HIT_SPARKS = ParticleEmitter.define({
  angleXY: ALL_AROUND,
  speed: { min: 6, max: 12 },
  rotation: ANY_TURN,
  gravity: 2160,
  lifespan: { min: 100, max: 300 },
  scale: { min: 0.25, max: 0.5 },
  texture: 'square',
  tint: { min: 0xffff00, max: 0xffbb00 },
  alpha: { min: 0.8, max: 1 },
  stayOnTheFloor: false,
});
