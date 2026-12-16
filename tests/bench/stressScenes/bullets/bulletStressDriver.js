
const { GameObject, BulletPool } = WEED;

const DEFAULT_SPAWN_PER_TICK = 280;
const POSITION_SLOTS = 256;
const SPEED = 1500;
const WORLD_W = 4000;
const WORLD_H = 3000;
const MARGIN = 200;

/**
 * Fires a fixed-rate bullet burst from cycling origins toward random unit dirs.
 * Instance fields are per-worker: spawn/onSpawned only runs on logic0, so tick
 * lazy-inits from `this.index` + the class's spawnPerTick on the other logic workers.
 */
export class BulletStressDriver extends GameObject {
  static components = [];

  /**
   * Each driver's shots a tick: bulletStressScene's own config key (`bulletStress.spawnPerTick`, which its ?bullets=
   * scales), 280 without it. The config is the same on every logic worker, so the drivers whose tick lands on a worker
   * that did not run their onSpawned fire at the scene's rate too, not at this default.
   */
  static get spawnPerTick() {
    return GameObject.config?.bulletStress?.spawnPerTick ?? DEFAULT_SPAWN_PER_TICK;
  }

  onSpawned({ seed, spawnPerTick } = {}) {
    this.x = -10000;
    this.y = -10000;
    this._initScratch({
      seed: seed != null ? seed : this.index,
      spawnPerTick: spawnPerTick != null ? spawnPerTick : this.constructor.spawnPerTick,
    });
  }

  _initScratch({ seed, spawnPerTick } = {}) {
    if (this._positions) return;
    this._seed = (seed != null ? seed : this.index) >>> 0;
    this._spawnPerTick = (spawnPerTick != null ? spawnPerTick : this.constructor.spawnPerTick) | 0;
    this._cursor = 0;
    this._sink = 0;
    this._positions = new Float32Array(POSITION_SLOTS * 2);
    this._dirs = new Float32Array(POSITION_SLOTS * 2);
    const rng = this._mulberry32(this._seed);
    for (let i = 0; i < POSITION_SLOTS; i++) {
      this._positions[i * 2] = MARGIN + rng() * (WORLD_W - 2 * MARGIN);
      this._positions[i * 2 + 1] = MARGIN + rng() * (WORLD_H - 2 * MARGIN);
      const ang = rng() * Math.PI * 2;
      this._dirs[i * 2] = Math.cos(ang);
      this._dirs[i * 2 + 1] = Math.sin(ang);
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
    const positions = this._positions;
    const dirs = this._dirs;
    const ownerId = this.index;
    let cursor = this._cursor;
    let spawned = 0;
    for (let n = 0; n < this._spawnPerTick; n++) {
      const slot = cursor % POSITION_SLOTS;
      const i = BulletPool.spawnPreset(BulletPool.DEFAULT, positions[slot * 2], positions[slot * 2 + 1], 0,
        dirs[slot * 2] * SPEED, dirs[slot * 2 + 1] * SPEED, ownerId);
      if (i < 0) break;
      spawned++;
      cursor++;
    }
    this._cursor = cursor;
    this._sink += spawned;
  }
}

export class BulletStormDriver extends BulletStressDriver {
  /**
   * Each shooter's shots a tick: bulletStormScene's own config key (`bulletStorm.spawnPerTick`, its ?spawnPerTick=),
   * 80 without it. The config is the same on every logic worker, so the drivers whose tick lands on a worker that did
   * not run their onSpawned fire at the scene's rate too, not at a default.
   */
  static get spawnPerTick() {
    return GameObject.config?.bulletStorm?.spawnPerTick ?? 80;
  }
}
