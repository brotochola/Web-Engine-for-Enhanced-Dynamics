const {
  GameObject, BulletComponent, BulletPool, Collider, SharedResource, SpriteRenderer, Transform, enums,
} = WEED;

/** A number of the page's query, held between `least` and `most`; `fallback` when it is not there. */
function knob(name, fallback, least, most) {
  const asked = WEED.params?.get(name) ?? '';
  const n = asked === '' ? NaN : Number(asked);
  return Number.isFinite(n) ? Math.min(Math.max(n, least), most) : fallback;
}

/** The most bullets of a volley: a bullet's number travels in 16 bits (see VolleyDriver's _fire). */
const MOST_BULLETS = 65536;

export const BULLETS = Math.round(knob('bullets', 16384, 1, MOST_BULLETS));
/** null: no `hits` key at all, the plain bullet. */
export const HITS_SHARE = knob('hits', null, 0, 1);
export const PIERCE = Math.round(knob('pierce', 0, 0, 255));
/** Pixels a bullet flies in a frame of 1/60 s. */
export const STEP = knob('step', 96, 1, 1024);
/** The engine's own default for this many bullets, spelled out: a base whose default is another keeps the same number. */
export const CAP = Math.round(knob('cap', Math.min(4096, Math.max(64, Math.ceil(BULLETS / 4))), 1, MOST_BULLETS));
export const SWAY = knob('sway', 0, 0, 3.5);
export const DIES = knob('die', 0, 0, 1) === 1;
/** Steps the volley's starts are spread over. */
export const SPREAD = Math.round(knob('spread', 1, 1, 32));

// The crowd: rows of COLUMNS circles, their centres PITCH apart both ways: 16 in a grid cell of CELL_SIZE px.
export const COLUMNS = Math.round(knob('columns', 8, 1, 8));
export const PITCH = 32;
const RADIUS = 12;
export const CELL_SIZE = 128;
export const ROWS = Math.max(1, Math.round(knob('targets', 1024, COLUMNS, 8192) / COLUMNS));

const STOPS_BULLETS = 1;
const FLOWN_THROUGH = 2;

/** Whether the bullets hit who stands at `place` of a row: HITS_SHARE of the columns, evenly spread. */
function isHit(place) {
  const column = place % COLUMNS;
  return HITS_SHARE === null || Math.floor((column + 1) * HITS_SHARE) > Math.floor(column * HITS_SHARE);
}

/** Whether this engine's bullets take `hits` and `pierce` (E-725). Before them, define() throws on a key it does not know. */
export const TAKES_HITS_AND_PIERCE = (() => {
  try {
    BulletPool.define({ hits: [STOPS_BULLETS], pierce: 1 });
    return true;
  } catch {
    return false;
  }
})();

/**
 * By place along a row: 1 when a bullet of the volley must hit who stands there, once. As many places as columns; with
 * ?die=1, as far as a bullet must go to hit all it can, and its last one is the last it hits.
 */
const MUST_HIT = [];
for (let place = 0, left = TAKES_HITS_AND_PIERCE ? PIERCE + 1 : 1; DIES ? left > 0 : place < COLUMNS; place++) {
  const must = left > 0 && (!TAKES_HITS_AND_PIERCE || isHit(place));
  MUST_HIT.push(must ? 1 : 0);
  if (must) left--;
}
/** The places of a row, those that are empty as the volley leaves included. */
const PLACES = Math.max(COLUMNS, MUST_HIT.length);

if (DIES && (HITS_SHARE === 0 || BULLETS > ROWS || (TAKES_HITS_AND_PIERCE && MUST_HIT.length < 2 * COLUMNS))) {
  throw new Error(`?die=1 is for a bullet a row (?bullets=${BULLETS}, ${ROWS} rows), and a ?pierce= through two rows' worth of ?columns=${COLUMNS}`);
}

// Along a row: SPREAD steps where the bullets start, one and a half of empty flight, the row, and one step more past it,
// where the lifespan of a bullet that was not stopped ends it.
const RUN_UP = 1.5 * STEP;
const ROW_LENGTH = PLACES * PITCH;
const FLIGHT = SPREAD * STEP + RUN_UP + ROW_LENGTH + STEP;
const REACH = RUN_UP + SPREAD * STEP + ROW_LENGTH + STEP / 2;
const MARGIN = 128;
export const WORLD_H = ROWS * PITCH + 2 * MARGIN;
/** As wide as the view of a world this tall, the crowd in its middle. */
export const WORLD_W = Math.ceil(Math.max(FLIGHT + 2 * MARGIN, (WORLD_H * 16) / 9));
/**
 * The first place of every row: half a PITCH from the border of a grid cell, so nobody is in two cells, nor goes from one to
 * the next as the crowd sways. While the spatial worker writes a cell that gains somebody, the last one there is out of every
 * ray's reach (the cell's count comes at the end of its pass): a miss of the grid's, which would count here as a hit lost.
 */
const FIRST_X = Math.round(((WORLD_W - FLIGHT) / 2 + SPREAD * STEP + RUN_UP) / CELL_SIZE) * CELL_SIZE + PITCH / 2;
const START_X = FIRST_X - PITCH / 2 - RUN_UP - SPREAD * STEP;
const FIRST_Y = MARGIN + PITCH / 2;
const SPEED = STEP * 60;

/** Where entity i stands: its place along its row, and its row. */
const placeOf = (i) => Math.round((Transform.x[i] - FIRST_X) / PITCH);
const rowOf = (i) => Math.round((Transform.y[i] - FIRST_Y) / PITCH);

const ROUND = BulletPool.define({
  lifespan: (REACH / SPEED) * 1000,
  streakMs: 30,
  ...(TAKES_HITS_AND_PIERCE && HITS_SHARE !== null ? { hits: [STOPS_BULLETS] } : {}),
  ...(TAKES_HITS_AND_PIERCE && PIERCE > 0 ? { pierce: PIERCE } : {}),
});

export const LOGIC_WORKERS = 2;
/** Of a logic worker's words in VolleyStats.heard: a cache line apart from the next worker's. */
const HEARD_STRIDE = 16;
const HEARD = Object.freeze({ HITS: 0, LATE: 1, ASTRAY: 2, DEATHS: 3, SAME_SLOT: 4 });
/** Words of VolleyStats.counts, the driver's, over every volley that is over. */
export const COUNT = Object.freeze({
  VOLLEYS: 0, EXPECTED: 1, HITS: 2, LOST: 3, TWICE: 4, WRONG: 5, FRAMES: 6, WORST_FRAMES: 7, UNFIRED: 8, HALF_WAY: 9, WORDS: 10,
});

/**
 * marks[bullet * PLACES + place]: how many times who stood there, in the bullet's row, heard it, this volley. A target's
 * onGotShot runs on one logic worker, so each byte has one writer; the driver reads and clears them between volleys.
 */
export class VolleyStats extends SharedResource {}

export const VOLLEY_STATS_SCHEMA = {
  marks: { type: Uint8Array, length: BULLETS * PLACES },
  heard: { type: Float64Array, length: LOGIC_WORKERS * HEARD_STRIDE },
  volley: Int32Array,
  counts: { type: Float64Array, length: COUNT.WORDS },
};

/** The count `what` (HEARD) of every logic worker. */
export function heard(what) {
  let sum = 0;
  for (let w = 0; w < LOGIC_WORKERS; w++) sum += VolleyStats.heard[w * HEARD_STRIDE + what];
  return sum;
}

/** One of the crowd: a circle that marks who hit it. Static hooks: no instance is made to tick or to be shot. */
export class VolleyTarget extends GameObject {
  static components = [Collider, SpriteRenderer];

  onSpawned({ row, place }) {
    this.x = FIRST_X + place * PITCH;
    this.y = FIRST_Y + row * PITCH;
    this.collider.shapeType = enums.ShapeType.Circle;
    this.collider.radius = RADIUS;
    this.collider.collisionLayer = isHit(place) ? STOPS_BULLETS : FLOWN_THROUGH;
    this.setSprite('ball');
    this.setAnchor(0.5, 0.5);
    this.setScale((RADIUS * 2) / 14);
    if (!isHit(place)) this.setAlpha(0.3);
  }

  static onGotShot(i, damage) {
    const mine = self.logicWorker.workerIndex * HEARD_STRIDE;
    const counts = VolleyStats.heard;
    counts[mine + HEARD.HITS]++;
    const shot = damage | 0;
    if (shot >>> 16 !== VolleyStats.volley[0]) {
      counts[mine + HEARD.LATE]++;
      return;
    }
    const bullet = shot & 0xffff;
    if (bullet % ROWS !== rowOf(i)) {
      counts[mine + HEARD.ASTRAY]++;
      return;
    }
    VolleyStats.marks[bullet * PLACES + placeOf(i)]++;
  }
}

/**
 * ?die=1: who is hit dies, and its slot is used again at once, by a new one that stands COLUMNS places ahead in the row:
 * the bullet that has just gone through the first must hit the second. Past the last place a bullet hits, the new one goes
 * back to the row's start, behind the bullet, and is there for the next volley.
 */
export class DyingVolleyTarget extends VolleyTarget {
  static onGotShot(i, damage) {
    VolleyTarget.onGotShot(i, damage);
    const row = rowOf(i);
    const place = placeOf(i);
    const next = place + COLUMNS < MUST_HIT.length ? place + COLUMNS : place % COLUMNS;
    DyingVolleyTarget.despawn(i);
    const reborn = DyingVolleyTarget.spawnIndex({ row, place: next });
    const mine = self.logicWorker.workerIndex * HEARD_STRIDE;
    VolleyStats.heard[mine + HEARD.DEATHS]++;
    if (reborn === i) VolleyStats.heard[mine + HEARD.SAME_SLOT]++;
  }
}

/** The sway's clock, a frame at a time (each logic worker has its own). */
let swayFrames = 0;

/** ?sway=: the crowd walks back and forth along its rows, so between two steps a target can come over a bullet. */
export class SwayingVolleyTarget extends VolleyTarget {
  static tickAll(list, n) {
    const x = Transform.x;
    swayFrames++;
    for (let e = 0; e < n; e++) {
      const i = list[e];
      const place = Math.round((x[i] - FIRST_X) / PITCH);
      Transform.setX(i, FIRST_X + place * PITCH + Math.sin(swayFrames * 0.35 + i * 1.7) * SWAY);
    }
  }
}

/** The bullets that have gone through somebody and did not move in their last frame: they wait half way for room. */
function waitingHalfWay() {
  const { active, pierce, x, prevX } = BulletComponent;
  let waiting = 0;
  for (let i = 0; i < BULLETS; i++) {
    if (active[i] === 1 && pierce[i] > 0xff && x[i] === prevX[i]) waiting++;
  }
  return waiting;
}

/** The driver's frames before the first volley: the crowd is in the grid by then. */
const BOOT_FRAMES = 30;
/** Frames with the pool empty and no hit told before a volley is over: the last hits reach every logic worker well within. */
const QUIET_FRAMES = 8;

/** Fires the volleys, one after the other, and counts each when it is over. On logic worker 0. */
export class VolleyDriver extends GameObject {
  static components = [];
  static forceProcessOnLogicWorker = 0;

  _frame = 0;
  _flying = false;
  _quietFrames = 0;
  _hitsBefore = 0;
  _firstHitAt = -1;
  _lastHitAt = -1;

  tick() {
    this._frame++;
    if (!this._flying) {
      if (this._frame > BOOT_FRAMES) this._fire();
      return;
    }
    const hits = heard(HEARD.HITS);
    const news = hits !== this._hitsBefore;
    if (news) {
      if (this._firstHitAt < 0) this._firstHitAt = this._frame;
      this._lastHitAt = this._frame;
      this._hitsBefore = hits;
    }
    this._quietFrames = news || BulletPool.getActiveCount() > 0 ? 0 : this._quietFrames + 1;
    if (TAKES_HITS_AND_PIERCE && PIERCE > 0) {
      const { counts } = VolleyStats;
      counts[COUNT.HALF_WAY] = Math.max(counts[COUNT.HALF_WAY], waitingHalfWay());
    }
    if (this._quietFrames >= QUIET_FRAMES) this._count();
  }

  /**
   * The whole volley in this frame: BULLETS bullets, the n-th along row n % ROWS, over SPREAD steps of starts, the last
   * ones ahead. They are the last to be told of too (a frame's room goes to the lowest slots), so with a spread they are
   * half way through their rows when the others arrive and take it all.
   */
  _fire() {
    const volley = (VolleyStats.volley[0] + 1) & 0xff;
    VolleyStats.volley[0] = volley;
    const damage = BulletComponent.damage;
    let unfired = 0;
    for (let n = 0; n < BULLETS; n++) {
      // Two spreads of n over 0..1, the same every volley: along the step, and across the target.
      const along = ((n * 0x9e37) & 0xffff) / 0x10000;
      const across = ((n * 0x6d2b) & 0xffff) / 0x10000;
      const x = START_X + (along + (SPREAD - 1) * (n / BULLETS)) * STEP;
      const y = FIRST_Y + (n % ROWS) * PITCH + (across * 2 - 1) * 0.7 * RADIUS;
      const i = BulletPool.spawnPreset(ROUND, x, y, 0, SPEED, 0, this.index);
      // Who hit whom: the damage a target hears is the bullet's number, with the volley's above it (24 bits, which a
      // float32 holds exactly). No bullet lands before its second step, so the number is there in time.
      if (i >= 0) damage[i] = volley * 0x10000 + n;
      else unfired++;
    }
    VolleyStats.counts[COUNT.UNFIRED] += unfired;
    this._flying = true;
    this._quietFrames = 0;
    this._firstHitAt = -1;
    this._lastHitAt = -1;
  }

  /** The volley that is over: every bullet's marks against the places it had to hit somebody at. */
  _count() {
    const { marks, counts } = VolleyStats;
    let expected = 0;
    let hits = 0;
    let lost = 0;
    let twice = 0;
    let wrong = 0;
    for (let m = 0; m < marks.length; m++) {
      const times = marks[m];
      const must = MUST_HIT[m % PLACES] ?? 0;
      expected += must;
      hits += times;
      if (must === 0) wrong += times;
      else if (times === 0) lost++;
      else twice += times - 1;
    }
    marks.fill(0);
    const frames = this._firstHitAt < 0 ? 0 : this._lastHitAt - this._firstHitAt + 1;
    counts[COUNT.EXPECTED] += expected;
    counts[COUNT.HITS] += hits;
    counts[COUNT.LOST] += lost;
    counts[COUNT.TWICE] += twice;
    counts[COUNT.WRONG] += wrong;
    counts[COUNT.FRAMES] += frames;
    if (frames > counts[COUNT.WORST_FRAMES]) counts[COUNT.WORST_FRAMES] = frames;
    counts[COUNT.VOLLEYS]++;
    this._flying = false;
  }
}

/** What the scene's probe tells (bulletVolleyCheck.mjs reads it): the volleys that are over, added up. */
export function volleyReport() {
  const c = VolleyStats.counts;
  const volleys = c[COUNT.VOLLEYS];
  return {
    takesHitsAndPierce: TAKES_HITS_AND_PIERCE,
    volleys,
    expected: c[COUNT.EXPECTED],
    hits: c[COUNT.HITS],
    lost: c[COUNT.LOST],
    twice: c[COUNT.TWICE],
    wrong: c[COUNT.WRONG],
    astray: heard(HEARD.ASTRAY),
    late: heard(HEARD.LATE),
    unfired: c[COUNT.UNFIRED],
    deaths: heard(HEARD.DEATHS),
    sameSlot: heard(HEARD.SAME_SLOT),
    mostHalfWay: c[COUNT.HALF_WAY],
    framesToLand: volleys > 0 ? c[COUNT.FRAMES] / volleys : 0,
    worstFramesToLand: c[COUNT.WORST_FRAMES],
  };
}
