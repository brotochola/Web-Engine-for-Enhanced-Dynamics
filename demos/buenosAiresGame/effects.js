// The game's shots and blood, defined once when this module loads (in every thread that imports it), fired with
// BulletPool.spawnPreset, Flash.spawnPreset and ParticleEmitter.emitPreset: nothing built per shot.

const { BulletPool, Flash, ParticleEmitter } = WEED;

/** The player's gun: the engine's tracer, each shot 5 % faster or slower. One hit kills (Civil.onGotShot). */
export const PLAYER_BULLET = BulletPool.define({ damage: 1, lifespan: 900, speedFactor: { min: 0.95, max: 1.05 } });

/** The muzzle's flash: orange, 30 ms, no halo, from the gun's height. */
export const MUZZLE_FLASH = Flash.define({ lifespan: 30, color: 0xffaa00, radius: 260, glow: 0 });

/** A death's blood, thrown round the body and left on the floor (a stain in the decals). */
export const DEATH_BLOOD = ParticleEmitter.define({
  texture: 'blood',
  // px/s, px/s² and radians (the engine's units since DX-APIUNITS).
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 24, max: 96 },
  vz: { min: 0, max: 180 },
  lifespan: 1500,
  gravity: 540,
  scale: { min: 0.08, max: 0.18 },
  alpha: { min: 0.5, max: 0.9 },
  tint: { min: 0xaaaaaa, max: 0xffffff },
  stayOnTheFloor: true,
});
