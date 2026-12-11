import WEED from '/src/index.js';

const { GameObject, Ray, Transform, Collider, RigidBody, Box2d } = WEED;

const CASTS_PER_TICK = 3072;
const SINGLE_CASTS_PER_TICK = 8;
const PAIR_COUNT = 1024;
const LONG_RAY_COUNT = 512;
const WORLD_W = 4000;
const WORLD_H = 3000;
const MARGIN = 64;

/**
 * Fires a fixed mix of casts each tick against static obstacles.
 * backend: 'weedjs' (default) uses Ray.*; 'box2d' uses sync Box2d.castRayClosest SAB.
 * Workload is seeded/cyclic so RAYCAST_MS stays comparable across runs.
 */
export class RayStressDriver extends GameObject {
  static components = [];

  onSpawned({ seed = 0xc0de1234, backend = 'weedjs', singleCasts = SINGLE_CASTS_PER_TICK, casts = CASTS_PER_TICK, kind = '' } = {}) {
    this._singleCasts = singleCasts | 0;
    this._casts = casts > 0 ? casts | 0 : CASTS_PER_TICK;
    this._kind = kind;
    this.x = -10000;
    this.y = -10000;
    this._seed = seed >>> 0;
    this._backend = backend === 'box2d' || backend === 'box2d-single' ? backend : 'weedjs';
    this._cursor = 0;
    this._sink = 0;
    this._ready = false;
    this._indices = null;
    this._pairs = new Uint32Array(PAIR_COUNT * 2);
    this._longRays = new Float32Array(LONG_RAY_COUNT * 4);
    this._rayOut = {
      hit: false,
      entityIndex: -1,
      fraction: 0,
      hitX: 0,
      hitY: 0,
    };
    this._batchRays = new Float32Array(this._casts * 4);
    this._batchEnt = new Int32Array(this._casts);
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

  _ensureWorkload() {
    if (this._ready) return true;
    const active = [];
    const len = Transform.active.length;
    const hasStatic = RigidBody.static != null;
    for (let i = 0; i < len; i++) {
      if (!(Transform.active[i] && Collider.active[i])) continue;
      // Prefer static RigidBody obstacles; fall back to any collider if schema missing.
      if (hasStatic && !RigidBody.static[i]) continue;
      active.push(i);
    }
    if (active.length < 2) return false;

    this._indices = new Uint32Array(active);
    const n = this._indices.length;
    const rng = this._mulberry32(this._seed);
    for (let i = 0; i < this._pairs.length; i++) {
      this._pairs[i] = this._indices[(rng() * n) | 0];
    }
    for (let i = 0; i < this._longRays.length; i += 4) {
      this._longRays[i] = MARGIN + rng() * (WORLD_W - 2 * MARGIN);
      this._longRays[i + 1] = MARGIN + rng() * (WORLD_H - 2 * MARGIN);
      this._longRays[i + 2] = MARGIN + rng() * (WORLD_W - 2 * MARGIN);
      this._longRays[i + 3] = MARGIN + rng() * (WORLD_H - 2 * MARGIN);
    }
    this._ready = true;
    return true;
  }

  _box2dClosest(ox, oy, ex, ey) {
    const out = this._rayOut;
    Box2d.castRayClosest(ox, oy, ex - ox, ey - oy, out);
    return out.hit ? out.entityIndex : -1;
  }

  _tickWeedjs(pairs, rays, cursor, half) {
    let sink = this._sink;
    for (let i = 0; i < half; i++) {
      const k = ((cursor + i) % PAIR_COUNT) * 2;
      const a = pairs[k];
      const b = pairs[k + 1];
      if (Ray.hasLineOfSight(a, b)) sink++;
      const los = Ray.linecastBetweenEntities(a, b);
      if (los.blocked) sink++;
    }
    for (let i = 0; i < half; i++) {
      const k = ((cursor + i) % LONG_RAY_COUNT) * 4;
      sink += Ray.cast(rays[k], rays[k + 1], rays[k + 2], rays[k + 3]);
      const hits = Ray.castAll(
        rays[k],
        rays[k + 1],
        rays[k + 2],
        rays[k + 3],
        Infinity,
        4,
      );
      sink += hits.length;
    }
    this._sink = sink;
  }

  /** Every cast of the tick of one kind, so a change to that call is not diluted by the other three. */
  _tickOneKind(kind, pairs, rays, cursor, casts) {
    let sink = this._sink;
    if (kind === 'sight') {
      for (let i = 0; i < casts; i++) {
        const k = ((cursor + i) % PAIR_COUNT) * 2;
        if (Ray.hasLineOfSight(pairs[k], pairs[k + 1])) sink++;
      }
    } else if (kind === 'linecast') {
      for (let i = 0; i < casts; i++) {
        const k = ((cursor + i) % PAIR_COUNT) * 2;
        if (Ray.linecastBetweenEntities(pairs[k], pairs[k + 1]).blocked) sink++;
      }
    } else if (kind === 'cast') {
      for (let i = 0; i < casts; i++) {
        const k = ((cursor + i) % LONG_RAY_COUNT) * 4;
        sink += Ray.cast(rays[k], rays[k + 1], rays[k + 2], rays[k + 3]);
      }
    } else if (kind === 'castAll') {
      for (let i = 0; i < casts; i++) {
        const k = ((cursor + i) % LONG_RAY_COUNT) * 4;
        sink += Ray.castAll(rays[k], rays[k + 1], rays[k + 2], rays[k + 3], Infinity, 4).length;
      }
    } else {
      throw new Error(`rayStress: unknown ?kind=${kind} (sight, linecast, cast or castAll)`);
    }
    this._sink = sink;
  }

  _tickBox2d(pairs, rays, cursor, half) {
    const batch = this._batchRays;
    const ent = this._batchEnt;
    let n = 0;
    for (let i = 0; i < half; i++) {
      const k = ((cursor + i) % PAIR_COUNT) * 2;
      const a = pairs[k];
      const b = pairs[k + 1];
      const ax = Transform.x[a];
      const ay = Transform.y[a];
      const bx = Transform.x[b];
      const by = Transform.y[b];
      const o = n * 4;
      batch[o] = ax;
      batch[o + 1] = ay;
      batch[o + 2] = bx - ax;
      batch[o + 3] = by - ay;
      n++;
      batch[o + 4] = ax;
      batch[o + 5] = ay;
      batch[o + 6] = bx - ax;
      batch[o + 7] = by - ay;
      n++;
    }
    const pairN = n;
    for (let i = 0; i < half; i++) {
      const k = ((cursor + i) % LONG_RAY_COUNT) * 4;
      const ox = rays[k];
      const oy = rays[k + 1];
      const o = n * 4;
      batch[o] = ox;
      batch[o + 1] = oy;
      batch[o + 2] = rays[k + 2] - ox;
      batch[o + 3] = rays[k + 3] - oy;
      n++;
      batch[o + 4] = ox;
      batch[o + 5] = oy;
      batch[o + 6] = rays[k + 2] - ox;
      batch[o + 7] = rays[k + 3] - oy;
      n++;
    }
    Box2d.castRayClosestBatch(n, batch, ent);
    let sink = this._sink;
    for (let i = 0; i < pairN; i += 2) {
      if (ent[i] === -1) sink++;
      if (ent[i + 1] !== -1) sink++;
    }
    for (let i = pairN; i < n; i += 2) {
      sink += ent[i];
      if (ent[i + 1] !== -1) sink++;
    }
    this._sink = sink;
  }

  // The gameplay shape: a few sync casts per tick, each its own round trip
  // (review N-24 / E-56: the batch scene never exercises a single cast).
  _tickBox2dSingle(pairs, cursor) {
    let sink = this._sink;
    for (let i = 0; i < this._singleCasts; i++) {
      const k = ((cursor + i) % PAIR_COUNT) * 2;
      const a = pairs[k];
      const b = pairs[k + 1];
      if (this._box2dClosest(Transform.x[a], Transform.y[a], Transform.x[b], Transform.y[b]) !== -1) sink++;
    }
    this._sink = sink;
  }

  tick() {
    if (!this._ensureWorkload()) return;

    const pairs = this._pairs;
    const rays = this._longRays;
    const cursor = this._cursor;
    const half = this._casts >> 2;

    if (this._backend === 'box2d-single') {
      this._tickBox2dSingle(pairs, cursor);
    } else if (this._backend === 'box2d') {
      this._tickBox2d(pairs, rays, cursor, half);
    } else if (this._kind) {
      this._tickOneKind(this._kind, pairs, rays, cursor, this._casts);
    } else {
      this._tickWeedjs(pairs, rays, cursor, half);
    }

    this._cursor = (cursor + half) % PAIR_COUNT;
  }
}
