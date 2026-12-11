import WEED from '/src/index.js';

const { GameObject, ParticleEmitter } = WEED;

const EMIT_PER_TICK = 11000;
const POSITION_SLOTS = 2048;
const WORLD_W = 4000;
const WORLD_H = 3000;
const MARGIN = 64;

// E-589: the emits of a shot in Predator (Person.shoot: demos/predatorScene/effectPresets.js), for ?shots=N. The same
// keys and values; the textures are the atlas's built-ins (this scene loads none), three names in the muzzle's list as
// Predator's has.
/** Two muzzle sprites a shot, one texture of three each, facing the shot. */
const MUZZLE_SPRITE = ParticleEmitter.define({
  count: 1,
  texture: ['_white', '_whiteCircle', '_whiteCircle_64x64'],
  scaleX: { min: 0.5, max: 1 },
  scaleY: { min: 0.5, max: 1 },
  alpha: { min: 0.5, max: 1 },
  faceDirection: true,
  gravity: 0,
  lifespan: 50,
});
/** 10 to 19 sparks a shot, along it within 10 degrees either side, each turned at random. */
const SHOT_SPARKS = ParticleEmitter.define({
  spread: (10 * Math.PI) / 180,
  speed: { min: 0.1, max: 10 },
  rotation: { min: 0, max: 360 },
  vz: { min: -5, max: 1 },
  gravity: 0.4,
  lifespan: { min: 33, max: 100 },
  scale: { min: 0.15, max: 0.5 },
  texture: '_whiteCircle',
  tint: { min: 0xffff00, max: 0xffffff },
  alpha: { min: 0.5, max: 0.8 },
  despawnOnGroundContact: true,
});
/** The muzzle's height, px (Transform.z's: positive up). */
const MUZZLE_Z = 34;

/**
 * Fixed-rate burst of flat particles. Scratch is per-worker: logic0 gets onSpawned,
 * other logic workers lazy-init in tick from `this.index` + static emitPerTick.
 * With `shots` > 0 (the scene's ?shots=N) each tick fires that many of Predator's shots instead: two muzzle sprites and
 * 10 to 19 sparks each, from cycling places and directions.
 */
export class ParticleEmitDriver extends GameObject {
  static components = [];
  static emitPerTick = EMIT_PER_TICK;
  static shots = 0;

  onSpawned({ seed, emitPerTick, shots } = {}) {
    this.x = -10000;
    this.y = -10000;
    this._initScratch({
      seed: seed != null ? seed : this.index,
      emitPerTick: emitPerTick != null ? emitPerTick : this.constructor.emitPerTick,
      shots: shots != null ? shots : this.constructor.shots,
    });
  }

  _initScratch({ seed, emitPerTick, shots } = {}) {
    if (this._positions) return;
    this._seed = (seed != null ? seed : this.index) >>> 0;
    this._emitPerTick = (emitPerTick != null ? emitPerTick : this.constructor.emitPerTick) | 0;
    this._shots = (shots != null ? shots : this.constructor.shots) | 0;
    this._cursor = 0;
    this._sink = 0;
    this._positions = new Float32Array(POSITION_SLOTS * 2);
    this._directions = new Float32Array(POSITION_SLOTS * 2);
    const rng = this._mulberry32(this._seed);
    this._rng = rng;
    for (let i = 0; i < this._positions.length; i += 2) {
      this._positions[i] = MARGIN + rng() * (WORLD_W - 2 * MARGIN);
      this._positions[i + 1] = MARGIN + rng() * (WORLD_H - 2 * MARGIN);
      const a = rng() * Math.PI * 2;
      this._directions[i] = Math.cos(a);
      this._directions[i + 1] = Math.sin(a);
    }
  }

  _mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  tick() {
    this._initScratch();
    if (this._shots > 0) {
      this._fireShots();
      return;
    }
    const positions = this._positions;
    const cursor = this._cursor;
    const k = (cursor % POSITION_SLOTS) * 2;
    const cx = positions[k];
    const cy = positions[k + 1];

    this._sink += ParticleEmitter.emit({
      flat: true,
      count: this._emitPerTick,
      x: { min: cx - 40, max: cx + 40 },
      y: { min: cy - 40, max: cy + 40 },
      vx: { min: -30, max: 30 },
      vy: { min: -30, max: 30 },
      lifespan: { min: 150, max: 400 },
      scale: { min: 0.4, max: 1 },
    });

    this._cursor = cursor + 1;
  }

  /** This tick's shots: each one Person.shoot's emits (its two muzzle sprites, then Person.shootingSparks). */
  _fireShots() {
    const positions = this._positions;
    const directions = this._directions;
    const rng = this._rng;
    let cursor = this._cursor;
    let sink = this._sink;
    for (let s = 0; s < this._shots; s++) {
      const k = (cursor % POSITION_SLOTS) * 2;
      const x = positions[k];
      const y = positions[k + 1];
      const dirX = directions[k];
      const dirY = directions[k + 1];
      sink += ParticleEmitter.emitPreset(MUZZLE_SPRITE, x, y + 1, MUZZLE_Z, 1, dirX, dirY);
      sink += ParticleEmitter.emitPreset(MUZZLE_SPRITE, x, y + 1, MUZZLE_Z, 1, dirX, dirY);
      sink += ParticleEmitter.emitPreset(SHOT_SPARKS, x, y + 1, MUZZLE_Z, Math.floor(rng() * 10) + 10, dirX, dirY);
      cursor++;
    }
    this._cursor = cursor;
    this._sink = sink;
  }
}

export class ParticleEmitDriver32 extends ParticleEmitDriver {
  static emitPerTick = 32;
}
