/** fixedOwnerStressScene's drivers: one of each on every logic worker (pinned), so each load comes from all of them. */
import { BULLETS, CHURN, GHOST_DEATHS, LETTERS, LOGIC, PINS, QUERIES, SWAPPERS, SWAPS, VETERANS, WORLD } from './knobs.js';
import { PLAY, T, Tally, addTotal, beginFrame } from './tally.js';
import { Fighter, Walk, Walker, inArena } from './crowd.js';

const { GameObject, Transform, BulletPool, Query, rng } = WEED;

const BULLET_SPEED = 1500;
/** A worker's part of a load of `n` a frame. */
const share = (n) => Math.ceil(n / LOGIC);
const aVeteran = () => Tally.veterans[Math.floor(rng() * VETERANS)];
const inWorld = () => rng() * WORLD;

/** Its ticks are its worker's frames; it ticks before the others and tells this thread which worker it is. */
export class Clock extends GameObject {
  onSpawned({ worker = 0 } = {}) {
    this.worker = worker;
  }

  tick() {
    beginFrame(this.worker);
    addTotal(T.FRAMES, 1);
    if (Tally.phase[0] === PLAY) addTotal(T.PLAYED, 1);
  }
}

/**
 * Every frame, births and then as many deaths, among the walkers and among the ghosts. The births take the slots the last
 * frame's deaths left and the deaths leave others, so each frame's list has rows added and rows gone. Then ghosts that die
 * and leave their slot to the next one at once.
 */
export class Churner extends GameObject {
  onSpawned({ young = [], ghosts = [] } = {}) {
    this.young = young;
    this.ghosts = ghosts;
  }

  tick() {
    if (Tally.phase[0] !== PLAY) return;
    churn(Walker, this.young, share(CHURN), inWorld);
    churn(Fighter, this.ghosts, share(GHOST_DEATHS), inArena);
    swap(Fighter, this.ghosts, Math.ceil(SWAPS / SWAPPERS), inArena);
  }
}

/** The births' configs, written again for each: the frame's garbage is the engine's. */
const PLACE = { x: 0, y: 0 };
const PINNED = { x: 0, y: 0, forceProcessOnLogicWorker: 0 };

function churn(C, alive, count, place) {
  if (count === 0) return;
  let born = 0;
  for (; born < count; born++) {
    const pinned = PINS > 0 && rng() < PINS;
    const config = pinned ? PINNED : PLACE;
    config.x = place();
    config.y = place();
    if (pinned) config.forceProcessOnLogicWorker = Math.floor(rng() * LOGIC);
    const i = C.spawnIndex(config);
    if (i < 0) break;
    alive.push(i);
  }
  let dead = 0;
  for (; dead < count && alive.length > 0; dead++) {
    const at = Math.floor(rng() * alive.length);
    C.despawn(alive[at]);
    alive[at] = alive[alive.length - 1];
    alive.pop();
  }
  addTotal(T.BIRTHS, born);
  addTotal(T.DEATHS, dead);
}

/**
 * One dies and another is born somewhere else, as a game does it: in its slot, the last one the pool got back. (With several
 * logic workers a birth may go to another's part of the pool, where fewer are alive: SWAPPED counts those in the slot.)
 */
function swap(C, alive, count, place) {
  if (count === 0 || alive.length === 0) return;
  let swapped = 0;
  for (let k = 0; k < count; k++) {
    const at = Math.floor(rng() * alive.length);
    const dead = alive[at];
    C.despawn(dead);
    PLACE.x = place();
    PLACE.y = place();
    alive[at] = C.spawnIndex(PLACE);
    if (alive[at] === dead) swapped++;
  }
  addTotal(T.SWAPPED, swapped);
  addTotal(T.BIRTHS, count);
  addTotal(T.DEATHS, count);
}

/** Fires from the middle of a fighter, which its bullet hits at its first step (or, if that one has moved off, another). */
export class Gunner extends GameObject {
  tick() {
    if (Tally.phase[0] !== PLAY) return;
    let fired = 0;
    for (const shots = share(BULLETS); fired < shots; fired++) {
      const i = aVeteran();
      const angle = rng() * Math.PI * 2;
      const vx = Math.cos(angle) * BULLET_SPEED;
      const vy = Math.sin(angle) * BULLET_SPEED;
      if (BulletPool.spawnPreset(BulletPool.DEFAULT, Transform.x[i], Transform.y[i], 0, vx, vy, -1) < 0) break;
    }
    addTotal(T.FIRED, fired);
  }
}

export class Postman extends GameObject {
  tick() {
    if (Tally.phase[0] !== PLAY) return;
    let sent = 0;
    for (let k = share(LETTERS); k > 0; k--) if (Fighter.sendFast(k, aVeteran())) sent++;
    addTotal(T.SENT, sent);
  }
}

/** What this frame's lists were for the EarlyReader: the entities and a checksum of the walkers' list and the query's. */
const early = new Int32Array(4);
const late = new Int32Array(4);
const WALK = [Walk];

/** Walks the walkers' list and a query's whole, `?queries=` times. */
function readLists(into) {
  let torn = 0;
  for (let q = 0; q < QUERIES; q++) {
    const walkers = Walker.getAllActive();
    if (Walker.activeCount !== walkers.length || (walkers.length > 0 && Walker.getFirstActiveIndex() !== walkers[0])) torn++;
    torn += readList(walkers, Walker.startIndex, Walker.endIndex, into, 0);
    torn += readList(Query.query(WALK), Walker.startIndex, Walker.endIndex, into, 2);
  }
  if (torn > 0) addTotal(T.TORN_LISTS, torn);
}

/** 1 when the list does not go up from one entity to a later one, inside [first, end). */
function readList(list, first, end, into, at) {
  const count = list.length;
  let sum = 0;
  let last = first - 1;
  let torn = 0;
  for (let k = 0; k < count; k++) {
    const i = list[k];
    if (i <= last) torn = 1;
    last = i;
    sum = (Math.imul(sum, 31) + i) | 0;
  }
  if (last >= end) torn = 1;
  into[at] = count;
  into[at + 1] = sum;
  return torn;
}

/** Reads the lists before the walkers and the fighters tick. */
export class EarlyReader extends GameObject {
  tick() {
    readLists(early);
  }
}

/** Reads them again after every tick of the frame: they are the lists the frame began with. */
export class LateReader extends GameObject {
  tick() {
    readLists(late);
    let moved = 0;
    for (let k = 0; k < late.length; k++) if (early[k] !== late[k]) moved = 1;
    addTotal(T.MOVED_LISTS, moved);
  }
}
