// BulletPool.js - Static API for spawning bullets
// Bullets are NOT GameObjects - they use BulletComponent directly
// Straight-line movement, raycast collision (prev→next), no physics
//
// EXTENDS SharedAtomicPool for thread-safe free list management
//
// DX-GPUBULLETS: a bullet is drawn as a GPU particle, a call of one into the shooter's ring (GpuParticles._emitBullet):
// a streak that grows out of the muzzle, keeps its length in flight and drains into where it ended. The hit test stays on
// the CPU (the misc worker's tick, wasm/bulletTick.c, a ray from its last place to this one); the GPU is told only
// when a bullet ends, in the table of ends (bulletEnds.js): a hit, its lifespan, a despawn.

import { BulletComponent } from '../components/bulletComponent.js';
import { Transform } from '../components/transform.js';
import { Collider } from '../components/collider.js';
import { RigidBody } from '../components/rigidBody.js';
import { SharedAtomicPool } from './sharedAtomicPool.js';
import { ColliderFixture } from './colliderFixture.js';
import { ChainPoints } from './chainPoints.js';
import { Grid } from './grid.js';
import { writeBulletColumns } from './bulletTickClient.js';
import { ARG_X, ARG_Y, ARG_Z, EMIT_ARGS } from './emitArgs.js';
import { BULLET_SHOT, GpuParticles, SHOT } from './gpuParticles.js';
import { rngFill } from '../util/utils.js';
import { GPU_FRAME_MS } from '../util/gpuParticleLayout.js';
import { publishBulletEnds, writeBulletEnd } from '../util/bulletEnds.js';
import { onSceneReset } from '../util/sceneReset.js';

/** A preset's keys (the API of BulletPool.define): a bullet's rules, then its look. */
const PRESET_KEYS = Object.freeze([
  'damage', 'lifespan', 'speedFactor', 'hits', 'pierce', 'texture', 'streakMs', 'scale', 'alpha', 'tint', 'unshaded',
  'lightRadius', 'layer',
]);
const PRESET_KEY_SET = new Set(PRESET_KEYS);
/** spawn()'s keys besides a preset's: the shot's own. */
const SHOT_KEYS = new Set(['x', 'y', 'z', 'vx', 'vy', 'ownerId', 'shooterEntityType']);

/** The engine's bullet: Predator's tracer. */
const DEFAULTS = Object.freeze({ damage: 1, lifespan: 1000, streakMs: 100, texture: '_tracer' });

// A preset's numbers, by id: damage, lifespan (ms), the speed factor's low end and its span, the layers it hits (a mask),
// how many it goes through, the streak (ms), and the particle preset that draws it (ParticleEmitter's keys). Per thread,
// like every preset: each logic worker defines its own at module load.
const PRESET_STRIDE = 8;
const P = Object.freeze({ DAMAGE: 0, LIFESPAN: 1, SPEED_LOW: 2, SPEED_SPAN: 3, HITS: 4, PIERCE: 5, STREAK: 6, DRAWN_BY: 7 });
let presetRows = new Float64Array(PRESET_STRIDE * 8);
let presetCount = 0;
/** spawn()'s one-off shot: a preset written again each call, its id taken by the first. */
let literalPreset = -1;

// One shot's numbers from spawnPreset's front to its core (E-286, E-541: a double passed to a call TurboFan does not
// inline is boxed): x, y, z, vx, vy, ownerId, then a one-off shot's shooterEntityType (NaN: the owner's).
const SPAWN_IN = new Float64Array(7);
SPAWN_IN[6] = NaN;
const DRAWN = new Float64Array(1);

/** The particle keys that draw a preset (its look), from its own. */
function drawnBy(config, lifespan, streak) {
  return {
    layer: config.layer,
    texture: config.texture ?? DEFAULTS.texture,
    scale: config.scale,
    alpha: config.alpha,
    tint: config.tint,
    lightRadius: config.lightRadius,
    unshaded: config.unshaded ?? true,
    // Its life on the GPU: the flight, then the streak's drain into where it ended.
    lifespan: lifespan + streak,
    streakMs: streak > 0 ? streak : undefined,
    gravity: 0,
  };
}

function checkKeys(config, what, own) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError(`BulletPool.${what}(config): config must be an object`);
  }
  for (const key of Object.keys(config)) {
    if (PRESET_KEY_SET.has(key) || (own && SHOT_KEYS.has(key))) continue;
    throw new TypeError(`BulletPool.${what}: "${key}" is not a preset key (${PRESET_KEYS.join(', ')}); a shot's own values are spawnPreset's arguments`);
  }
}

const EVERY_LAYER = 0xffffffff;
/** The kernel counts what a bullet can still go through in a byte. */
const MOST_PIERCED = 255;

/**
 * A preset's `hits`, a list of collision layers (Collider.setCollisionLayer's), as a mask with a bit for each. None given:
 * every layer. An empty list is no layer: a bullet that nothing stops.
 */
function hitsMask(hits) {
  if (hits === undefined || hits === null) return EVERY_LAYER;
  if (!Array.isArray(hits)) throw new TypeError(`BulletPool.define: hits must be a list of collision layers, got ${hits}`);
  let mask = 0;
  for (const layer of hits) {
    if (!Number.isInteger(layer) || layer < 0 || layer > 31) {
      throw new RangeError(`BulletPool.define: hits takes collision layers, whole numbers from 0 to 31, got ${layer}`);
    }
    mask |= 1 << layer;
  }
  return mask >>> 0;
}

/** Preset `id`'s row from `config`, and the particle preset that draws it. */
function writePreset(id, config) {
  const lifespan = config.lifespan ?? DEFAULTS.lifespan;
  const streak = config.streakMs ?? DEFAULTS.streakMs;
  if (!(lifespan > 0)) throw new RangeError(`BulletPool.define: lifespan must be more than 0 ms, got ${lifespan}`);
  if (!(streak >= 0)) throw new RangeError(`BulletPool.define: streakMs must be 0 or more, got ${streak}`);
  const hits = hitsMask(config.hits);
  const pierce = config.pierce ?? 0;
  if (!Number.isInteger(pierce) || pierce < 0 || pierce > MOST_PIERCED) {
    throw new RangeError(`BulletPool.define: pierce must be a whole number from 0 to ${MOST_PIERCED}, got ${pierce}`);
  }
  const factor = config.speedFactor ?? 1;
  const low = typeof factor === 'number' ? factor : Math.min(factor.min ?? 1, factor.max ?? 1);
  const high = typeof factor === 'number' ? factor : Math.max(factor.min ?? 1, factor.max ?? 1);
  if ((id + 1) * PRESET_STRIDE > presetRows.length) {
    const grown = new Float64Array(presetRows.length * 2);
    grown.set(presetRows);
    presetRows = grown;
  }
  const r = id * PRESET_STRIDE;
  presetRows[r + P.DAMAGE] = config.damage ?? DEFAULTS.damage;
  presetRows[r + P.LIFESPAN] = lifespan;
  presetRows[r + P.SPEED_LOW] = low;
  presetRows[r + P.SPEED_SPAN] = high - low;
  presetRows[r + P.HITS] = hits;
  presetRows[r + P.PIERCE] = pierce;
  presetRows[r + P.STREAK] = streak;
  const drawn = drawnBy(config, lifespan, streak);
  if (id < presetCount) GpuParticles._redefine(presetRows[r + P.DRAWN_BY], drawn); // spawn()'s, written again
  else presetRows[r + P.DRAWN_BY] = GpuParticles._define(drawn);
}

export class BulletPool extends SharedAtomicPool {
  static poolName = 'BulletPool';
  // E-129: 32-bit slot ids past 65 535 bullets.
  static slotIdsFromMax = true;
  static _warnedPoolExhausted = false;
  static _tickResult = { activeCount: 0, impactWrite: 0, impacts: new Float32Array(0) };
  /** W19: the bullet tick kernel (bulletTickClient.js), bound by the misc worker on the engine block. */
  static _wasm = null;
  /** DX-GPUBULLETS: the table of ends (bindBulletEnds), bound where it is written: the misc worker. Null elsewhere. */
  static _ends = null;
  /** The slots a find pass found (_findAsked, _findGone, _findSpent): the pool's size, made in the misc worker. */
  static _found = new Uint32Array(0);
  /** The engine's bullet, every default: Predator's tracer. */
  static DEFAULT = 0;

  static get maxBullets() {
    return this.maxCount;
  }

  static initialize(maxBullets) {
    super.initialize(maxBullets);
    this._warnedPoolExhausted = false;
  }

  /**
   * A bullet preset, defined once (at module load, per thread), for spawnPreset: a weapon. Its keys: damage (1), lifespan
   * (ms it flies when it hits nothing, 1000), speedFactor (each shot's speed times a number drawn from it, 1), hits (the
   * collision layers of what it hits, a list: it flies through the rest; every layer), pierce (how many it hits and goes
   * through before the one that stops it, 0; a wall always does), texture ('_tracer', a name or a list), streakMs (100; 0:
   * the picture at its own size, facing its flight), scale, alpha, tint, unshaded (true), lightRadius and layer (the
   * entities'), the one it is drawn in. An unknown key throws.
   * @param {Object} config
   * @returns {number} the preset's id
   */
  static define(config) {
    checkKeys(config, 'define', false);
    const id = presetCount;
    writePreset(id, config);
    presetCount = id + 1;
    return id;
  }

  /**
   * A bullet from a preset, with what varies per shot; nothing allocated. A front small enough for V8 to inline whatever
   * its caller's budget (E-541): it writes the doubles into SPAWN_IN and calls the core with the preset's id.
   * @param {number} preset - BulletPool.define's id (BulletPool.DEFAULT: the engine's)
   * @param {number} x - the muzzle's x
   * @param {number} y - the muzzle's y: the floor's place under it, what the bullet's ray and sort take
   * @param {number} z - the muzzle's height above the floor, px, positive up (as particles and Transform.z)
   * @param {number} vx - velocity x (px/s)
   * @param {number} vy - velocity y (px/s)
   * @param {number} ownerId - the shooter's entity index (its entity type is read from it), or -1
   * @returns {number} the bullet's index, or -1 when the pool is full
   */
  static spawnPreset(preset, x, y, z, vx, vy, ownerId) {
    const f = this._spawnArgs;
    f[0] = x;
    f[1] = y;
    f[2] = z;
    f[3] = vx;
    f[4] = vy;
    f[5] = ownerId;
    return this._spawnIn(preset);
  }

  /** SPAWN_IN, read by spawnPreset through the class (a bundle's module slots do not widen its operands). */
  static _spawnArgs = SPAWN_IN;

  /**
   * A one-off shot: a preset's keys and the shot's own (x, y, z, vx, vy, ownerId, shooterEntityType: the owner's when not
   * given). A weapon that fires often is a preset (define, spawnPreset): this writes its look again each call.
   * @param {Object} config
   * @returns {number} the bullet's index, or -1 when the pool is full
   */
  static spawn(config) {
    checkKeys(config, 'spawn', true);
    if (literalPreset < 0) {
      literalPreset = presetCount;
      writePreset(literalPreset, config);
      presetCount++;
    } else {
      writePreset(literalPreset, config);
    }
    const f = SPAWN_IN;
    f[0] = config.x;
    f[1] = config.y;
    f[2] = config.z ?? 0;
    f[3] = config.vx;
    f[4] = config.vy;
    f[5] = config.ownerId ?? -1;
    f[6] = config.shooterEntityType ?? NaN;
    return this._spawnIn(literalPreset);
  }

  /**
   * The core of every spawn: the slot, the CPU's columns (what the tick reads) and the GPU's emit.
   * @private
   */
  static _spawnIn(preset) {
    if (!(preset >= 0 && preset < presetCount)) {
      throw new RangeError(`BulletPool.spawnPreset: ${preset} is not a preset (BulletPool.define returns one)`);
    }
    const i = this.acquireIndex();
    if (i < 0) {
      if (!this._warnedPoolExhausted) {
        this._warnedPoolExhausted = true;
        console.warn(`BulletPool.spawn: pool exhausted (maxBullets=${this.maxCount}). Increase bullet.maxBullets.`);
      }
      return -1;
    }
    const f = SPAWN_IN;
    const rows = presetRows;
    const r = preset * PRESET_STRIDE;
    const px = f[0];
    const py = f[1];
    let factor = rows[r + P.SPEED_LOW];
    if (rows[r + P.SPEED_SPAN] !== 0) {
      rngFill(DRAWN, 0, 1);
      factor += DRAWN[0] * rows[r + P.SPEED_SPAN];
    }
    const pvx = f[3] * factor;
    const pvy = f[4] * factor;
    const owner = f[5];
    const bc = BulletComponent;
    bc.x[i] = px;
    bc.y[i] = py;
    bc.startX[i] = px;
    bc.startY[i] = py;
    bc.prevX[i] = px;
    bc.prevY[i] = py;
    bc.vx[i] = pvx;
    bc.vy[i] = pvy;
    bc.damage[i] = rows[r + P.DAMAGE];
    // An owner that is no entity is nobody: the tick reads the life of whoever it says.
    const lives = Transform.life;
    const owned = owner >= 0 && lives && owner < lives.length;
    bc.ownerId[i] = owned ? owner : -1;
    bc.ownerLife[i] = owned ? lives[owner] : 0;
    const given = f[6];
    f[6] = NaN; // spawn() writes it for its one shot; spawnPreset never does
    bc.shooterEntityType[i] = given === given ? given : owned ? Transform.entityType[owner] : 0;
    bc.hits[i] = rows[r + P.HITS];
    bc.pierce[i] = rows[r + P.PIERCE];
    const speedSq = pvx * pvx + pvy * pvy;
    let speed = 0;
    if (speedSq > 1e-12) {
      speed = Math.sqrt(speedSq);
      bc.bulletRotC[i] = pvx / speed;
      bc.bulletRotS[i] = pvy / speed;
    } else {
      bc.bulletRotC[i] = 1;
      bc.bulletRotS[i] = 0;
    }
    bc.speed[i] = speed;
    const lifespan = rows[r + P.LIFESPAN];
    bc.reach[i] = speed * lifespan * 0.001;
    const generation = (bc.generation[i] + 1) >>> 0;
    bc.generation[i] = generation;
    bc.despawnAsked[i] = 0;
    bc.active[i] = 1;

    // The GPU's: a call of one particle, its velocity in px a frame of the particles' clock.
    const a = EMIT_ARGS;
    a[ARG_X] = px;
    a[ARG_Y] = py;
    a[ARG_Z] = f[2];
    const shot = BULLET_SHOT;
    shot[SHOT.VX] = pvx * (GPU_FRAME_MS * 0.001);
    shot[SHOT.VY] = pvy * (GPU_FRAME_MS * 0.001);
    shot[SHOT.SLOT] = i;
    shot[SHOT.GENERATION] = generation;
    shot[SHOT.LIFESPAN] = lifespan;
    shot[SHOT.STREAK] = rows[r + P.STREAK];
    if (GpuParticles.writerSlot >= 0) GpuParticles._emitBullet(rows[r + P.DRAWN_BY]);
    return i;
  }

  /**
   * End bullet `i` now: it hits nothing more, and the GPU drains its streak from where it is. From the misc worker
   * at once; from any other thread at the misc worker's next tick (despawnAsked).
   */
  static despawn(i) {
    if (i < 0 || i >= this.maxCount) return;
    const bc = BulletComponent;
    if (bc.active[i] === 0) return;
    if (this._ends === null) {
      bc.despawnAsked[i] = 1;
      return;
    }
    this._end(i, bc.x[i], bc.y[i]);
    bc.active[i] = 0;
    this.returnToPool(i);
  }

  /**
   * The misc worker's: bullet `i` ended at (x, y), told to the GPU as ms after its birth (its distance from the
   * muzzle over its speed, so the drawn head stops there whatever the clocks did).
   * @private
   */
  static _end(i, x, y) {
    const ends = this._ends;
    if (ends === null) return;
    const bc = BulletComponent;
    const dx = x - bc.startX[i];
    const dy = y - bc.startY[i];
    const speed = bc.speed[i];
    const ms = speed > 0 ? (Math.sqrt(dx * dx + dy * dy) / speed) * 1000 : 0;
    writeBulletEnd(ends, i, bc.generation[i], ms);
  }

  // Ending bullets, the misc worker's, each frame: three passes find them, each over every live bullet, and _endFound
  // ends what one found. A pass writes each live bullet's slot to _found and keeps it (counts it) only when it ends, so
  // its loop has no rarely taken path, and the misc worker ends them from a function with no loop. An end in or after
  // the loop sat on code V8 had no feedback for, compiled before a bullet ended there: it left for the interpreter at
  // each end, and kept doing so in OSR code, which V8 keeps after a deopt outside its loop (322 times in
  // bulletStressScene's 14 s).

  /**
   * Over the live bullets (`activeData`, [count, index, ...]), before the tick: those another thread despawned since.
   * Returns how many, for _endFound. The list is not compacted: the tick builds it again.
   */
  static _findAsked(activeData) {
    const active = BulletComponent.active;
    const asked = BulletComponent.despawnAsked;
    const n = activeData[0];
    if (this._found.length < n) this._found = new Uint32Array(this.maxCount);
    const found = this._found;
    let count = 0;
    for (let k = 1; k <= n; k++) {
      const i = activeData[k];
      found[count] = i;
      count += active[i] !== 0 && asked[i] !== 0 ? 1 : 0;
    }
    return count;
  }

  /**
   * Over the tick's `count` live bullets in `activeData`: those that can hit nothing any more, past the edge (endX,
   * endY) and still going away, or at no position at all. Returns how many, for _endFound.
   */
  static _findGone(activeData, count, endX, endY) {
    const bc = BulletComponent;
    const x = bc.x;
    const y = bc.y;
    const vx = bc.vx;
    const vy = bc.vy;
    if (this._found.length < count) this._found = new Uint32Array(this.maxCount);
    const found = this._found;
    let gone = 0;
    for (let k = 1; k <= count; k++) {
      const i = activeData[k];
      const bx = x[i];
      const by = y[i];
      found[gone] = i;
      // The last two: a bullet at NaN, a direction normalised from 0, 0.
      gone +=
        (bx < 0 && vx[i] < 0) || (bx > endX && vx[i] > 0) || (by < 0 && vy[i] < 0) || (by > endY && vy[i] > 0) ||
        bx !== bx || by !== by
          ? 1
          : 0;
    }
    return gone;
  }

  /**
   * Over the live bullets (`activeData`, [count, index, ...]), after the tick and _findGone's ends: those past their
   * lifespan's reach, or a thread despawned since. Returns how many, for _endFound.
   */
  static _findSpent(activeData) {
    const bc = BulletComponent;
    const active = bc.active;
    const asked = bc.despawnAsked;
    const x = bc.x;
    const y = bc.y;
    const startX = bc.startX;
    const startY = bc.startY;
    const reach = bc.reach;
    const n = activeData[0];
    if (this._found.length < n) this._found = new Uint32Array(this.maxCount);
    const found = this._found;
    let count = 0;
    for (let k = 1; k <= n; k++) {
      const i = activeData[k];
      // _findGone's, this frame.
      if (active[i] === 0) continue;
      const dx = x[i] - startX[i];
      const dy = y[i] - startY[i];
      const r = reach[i];
      found[count] = i;
      count += asked[i] !== 0 || dx * dx + dy * dy >= r * r ? 1 : 0;
    }
    return count;
  }

  /** The `count` bullets a pass found end, in its order: told to the GPU and freed. Returns `count`. */
  static _endFound(count) {
    const found = this._found;
    const bc = BulletComponent;
    for (let e = 0; e < count; e++) {
      const i = found[e];
      this._end(i, bc.x[i], bc.y[i]);
      bc.active[i] = 0;
      this.returnToPool(i);
    }
    return count;
  }

  /**
   * Advance every active bullet one step, in the kernel (wasm/bulletTick.c): move it, cast its step against the
   * colliders of the grid's cells it crosses, and write an impact and despawn it on a hit. A bullet that starts inside a
   * collider hits it there; one flies through a trigger, and through a collider of a layer it does not hit. One that hits
   * once the frame's impacts are full stays where it was, live, and hits a frame later. One with `pierce` left writes its
   * impact and goes on, in the same step. Writes activeData[0] = live count.
   *
   * @param {number} dtRatio
   * @param {Uint16Array|Uint32Array} activeData [count, index, ...], at the pool's slot width (E-129: u32 past 65 535)
   * @param {number} maxImpacts - the most a frame writes; 0: a bullet ends where it hits and nobody is told
   * @returns {{ activeCount: number, impactWrite: number, impacts: Float32Array }} the same object at every call; the
   *   frame's impacts are the first `impactWrite` records of `impacts` (util/impactRing.js), the kernel's own, until the next
   */
  static tick(dtRatio, activeData, maxImpacts) {
    const k = this._wasm;
    if (k === null || !writeBulletColumns(k, BulletComponent, Transform, Collider, Grid, ColliderFixture, ChainPoints, RigidBody)) {
      throw new Error('BulletPool.tick: the bullets, Transform, Collider and its fixtures and chain points must be in the engine block');
    }
    const res = k.results;
    res[0] = 1;
    res[1] = 0;
    res[2] = Math.min(maxImpacts, k.impactCap);
    res[3] = 0;
    k.tick(k.tableByte, this.maxCount, dtRatio * (1 / 60), Grid.invCellSize, Grid.cellSize, k.gridCols, k.gridRows,
      Grid.cellByteSize);
    // The kernel wrote in regions of its own: the slots that hit go back to the pool in the walk's order, the lists to
    // the buffers other workers read. No loop here: what follows one in its function costs V8 its code (E-668).
    const back = res[3];
    const activeCount = res[0] - 1;
    const impactWrite = res[1];
    if (this._ends !== null) this._tellEnds(k.returned, back);
    this.returnAllToPool(k.returned, back);
    if (activeCount > 0) activeData.set(k.activeOut.subarray(1, res[0]), 1);
    activeData[0] = activeCount;
    this._tickResult.activeCount = activeCount;
    this._tickResult.impactWrite = impactWrite;
    this._tickResult.impacts = k.impacts;
    return this._tickResult;
  }

  /**
   * _end for the first `count` of `slots`, bullets that hit, which the kernel left where they did. The loop is written
   * out: thousands land in one frame, and V8 would take a short one into tick, into its middle tier (N-735).
   */
  static _tellEnds(slots, count) {
    const { x, y, startX, startY, speed, generation } = BulletComponent;
    const ends = this._ends;
    for (let n = 0; n < count; n++) {
      const i = slots[n];
      const dx = x[i] - startX[i];
      const dy = y[i] - startY[i];
      const v = speed[i];
      writeBulletEnd(ends, i, generation[i], v > 0 ? (Math.sqrt(dx * dx + dy * dy) / v) * 1000 : 0);
    }
  }

  /** The ends written this frame, to the renderer (the misc worker, after its tick). */
  static publishEnds() {
    if (this._ends !== null) publishBulletEnds(this._ends);
  }

  static reset() {
    super.reset();
    this._wasm = null;
    this._ends = null;
    this._tickResult.impacts = new Float32Array(0);
    this._found = new Uint32Array(0);
    this._warnedPoolExhausted = false;
  }
}

onSceneReset(() => BulletPool.reset());

BulletPool.DEFAULT = BulletPool.define({});
