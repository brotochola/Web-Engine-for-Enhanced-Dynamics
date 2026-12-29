/** fixedOwnerStressScene's entities: the walkers, and the fighters, walls and coins of the arena. */
import { ARENA, MARGIN, RADIUS, REMINT, SPEED, STAY, TICK, WALKER_POOL, WORLD } from './knobs.js';
import {
  COIN_HEARD, COIN_TAKERS, FAR_COLUMNS, FAR_NUMBERS, FAR_ROWS, HOOK, REST, T, TOTALS, Tally, addTotal, beginHook, endHook, framedAt, here, wholeMs,
} from './tally.js';

const { GameObject, Component, Transform, RigidBody, Collider, SpriteRenderer, CollisionListener, enums, rng } = WEED;
const { ShapeType } = enums;

export class Walk extends Component {
  static ARRAY_SCHEMA = { step: Float32Array };
}

/** Walks to and fro along x; not drawn, no body. One tick reads and writes the entity's own columns, as a game's does. */
function walk(i, ticks, row) {
  const { step } = Walk;
  const next = Transform.x[i] + step[i];
  if (next < 0 || next > WORLD) step[i] = -step[i];
  else Transform.setX(i, next);
  ticks[row + i]++;
}

export class Walker extends GameObject {
  static components = [Walk];

  static onSpawned(i) {
    Walk.step[i] = 0.5 + (i & 7) * 0.25;
  }
}
const walkerRow = () => here * WALKER_POOL - Walker.startIndex;
if (TICK) {
  Walker.prototype.tick = function tick() {
    walk(this.index, Tally.ticks, walkerRow());
  };
} else {
  Walker.tickAll = function tickAll(list, count) {
    const { ticks } = Tally;
    const row = walkerRow();
    for (let k = 0; k < count; k++) walk(list[k], ticks, row);
  };
}

/** A contact's two sides add and take away the same number: a sum that is not zero says one side was not told. */
function contactNumber(a, b) {
  const low = a < b ? a : b;
  const high = a < b ? b : a;
  const number = Math.imul(low, 73856093) ^ Math.imul(high, 19349663);
  return a === low ? number : -number;
}

/** Lives for the whole run (a ghost may die before it is told of a contact). */
const isVeteran = (i) => i >= Fighter.startIndex && i < Fighter.endIndex && Tally.veteranSlot[i - Fighter.startIndex] === 1;

/** How fast it has gone of late: as fast as now, or as it set off, which another contact since may have taken from it. */
const speedOf = (i) => Math.max(SPEED, Math.sqrt(RigidBody.vx[i] * RigidBody.vx[i] + RigidBody.vy[i] * RigidBody.vy[i]));

/** Two that touched a few frames ago are nearer than this. */
const FAR = 200;
/** What the ages of a contact below leave out, in ms: the physics step that found it, and the last frame's hooks. */
const EARLIER = 50;

/**
 * Whether a ghost that is told of a contact with a veteran cannot be the one that touched it: the two are further apart
 * than they can have gone, at their speeds, since this worker last took its contacts (a contact it is told now came after
 * that) or since the ghost was born, the later of the two. A worker held up for a third of a second tells contacts of
 * two that are FAR by then: those are counted and written down too, with their ages. Nor is it a stranger when another
 * worker gave the slot to the next ghost after the engine looked: those are counted apart.
 */
function cannotHaveTouched(ghost, veteran) {
  const dx = Transform.x[ghost] - Transform.x[veteran];
  const dy = Transform.y[ghost] - Transform.y[veteran];
  const apart = Math.sqrt(dx * dx + dy * dy);
  const sinceFrame = performance.now() - framedAt;
  const age = (wholeMs() - Tally.bornAt[ghost - Fighter.startIndex]) | 0;
  const speeds = speedOf(ghost) + speedOf(veteran);
  const most = 2 * RADIUS + (speeds * (Math.min(sinceFrame, age) + EARLIER)) / 1000;
  const tooFar = apart > most;
  const bornSince = tooFar && bornSinceTheLook(ghost, veteran);
  if (bornSince) addTotal(T.BORN_SINCE_LOOK, 1);
  if (tooFar || apart > FAR) {
    const n = Tally.totals[here * TOTALS + T.FAR_CONTACTS];
    if (n < FAR_ROWS) {
      const row = (here * FAR_ROWS + n) * FAR_COLUMNS;
      Tally.farContacts[row + FAR_NUMBERS.APART] = apart;
      Tally.farContacts[row + FAR_NUMBERS.MOST] = most;
      Tally.farContacts[row + FAR_NUMBERS.SINCE_FRAME] = sinceFrame;
      Tally.farContacts[row + FAR_NUMBERS.AGE] = age;
      Tally.farContacts[row + FAR_NUMBERS.SPEEDS] = speeds;
      Tally.farContacts[row + FAR_NUMBERS.BORN_SINCE] = bornSince ? 1 : 0;
    }
    addTotal(T.FAR_CONTACTS, 1);
  }
  return tooFar && !bornSince;
}

/**
 * Whether the ghost there now was born after the engine looked, just before this hook, that the one it tells was alive.
 * The Churner of any worker may end a ghost at any moment: a thread that loses its core between the look and the hook
 * finds the next ghost in the slot. The pair keeps the generation the engine saw.
 */
function bornSinceTheLook(ghost, veteran) {
  const worker = self.logicWorker;
  const slot = worker._pairFind(Math.min(ghost, veteran), Math.max(ghost, veteran));
  if (slot < 0) return false;
  const seen = ghost < veteran ? worker._pairGenMin[slot] : worker._pairGenMax[slot];
  return seen !== worker.bodyGeneration[ghost] >>> 0;
}

/** Bounces about the arena, is shot, collides, gets letters. Every hook is counted for its entity and its worker. */
export class Fighter extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer, CollisionListener];

  static onSpawned(i, { veteran = false } = {}) {
    const ghost = !veteran;
    Tally.veteranSlot[i - Fighter.startIndex] = veteran ? 1 : 0;
    Tally.bornAt[i - Fighter.startIndex] = wholeMs();
    Collider.setRadius(i, RADIUS);
    Collider.visualRange[i] = 0;
    Collider.setRestitution(i, 1);
    Collider.setFriction(i, 0);
    if (ghost) Collider.setIsTrigger(i, true);
    else Collider.setEnableHitEvents(i, true);
    RigidBody.setFixedRotation(i, true);
    push(i);
    SpriteRenderer.setSprite(i, 'ball');
    SpriteRenderer.setScale(i, (RADIUS * 2) / 14);
    SpriteRenderer.setAlpha(i, ghost ? 0.4 : 1);
  }

  static tickAll(list, count) {
    const first = Fighter.startIndex;
    const resting = Tally.phase[0] === REST;
    const { boss } = Tally;
    for (let r = 0; r < count; r++) {
      const i = list[r];
      const mark = beginHook(i - first);
      steer(i, resting);
      if (!resting) {
        boss[0] -= 1;
        Atomics.sub(boss, 16, 1);
      }
      endHook(HOOK.TICK, i - first, mark);
    }
    if (!resting) addTotal(T.BOSS_HITS, count);
  }

  static onGotShot(i) {
    const k = i - Fighter.startIndex;
    endHook(HOOK.SHOT, k, beginHook(k));
  }

  static onCollisionEnter(i, other) {
    const k = i - Fighter.startIndex;
    const mark = beginHook(k);
    if (GameObject.is(other, Coin)) hearCoin(other - Coin.startIndex, i);
    else if (isVeteran(other)) {
      if (isVeteran(i)) addTotal(T.ENTER_BALANCE, contactNumber(i, other));
      // The veteran did touch a ghost, but not this one: it was born since, in the slot of the one that did.
      else if (cannotHaveTouched(i, other)) addTotal(T.STRANGERS, 1);
    }
    endHook(HOOK.ENTER, k, mark);
  }

  static onCollisionHit(i, other) {
    const k = i - Fighter.startIndex;
    const mark = beginHook(k);
    if (isVeteran(i) && isVeteran(other)) addTotal(T.HIT_BALANCE, contactNumber(i, other));
    endHook(HOOK.HIT, k, mark);
  }

  static onCollisionExit(i, other) {
    const k = i - Fighter.startIndex;
    const mark = beginHook(k);
    if (isVeteran(i) && isVeteran(other)) addTotal(T.EXIT_BALANCE, contactNumber(i, other));
    endHook(HOOK.EXIT, k, mark);
  }

  static onMessage(i) {
    const k = i - Fighter.startIndex;
    endHook(HOOK.LETTER, k, beginHook(k));
  }
}
if (STAY) {
  Fighter.onCollisionStay = function onCollisionStay(i) {
    const k = i - Fighter.startIndex;
    endHook(HOOK.STAY, k, beginHook(k));
  };
}

/** Off in a direction of its own at SPEED. */
function push(i) {
  const angle = rng() * Math.PI * 2;
  RigidBody.setVelocity(i, Math.cos(angle) * SPEED, Math.sin(angle) * SPEED);
}

/** Keeps a fighter moving inside the arena (no wall holds a ghost), or stops it at REST. */
function steer(i, resting) {
  const vx = RigidBody.vx[i];
  const vy = RigidBody.vy[i];
  if (resting) {
    if (vx !== 0 || vy !== 0) RigidBody.setVelocity(i, 0, 0);
    return;
  }
  if (vx * vx + vy * vy < (SPEED * SPEED) / 4) push(i);
  const x = Transform.x[i];
  const y = Transform.y[i];
  if ((x < MARGIN && vx < 0) || (x > MARGIN + ARENA && vx > 0)) RigidBody.setVelocity(i, -vx, vy);
  else if ((y < MARGIN && vy < 0) || (y > MARGIN + ARENA && vy > 0)) RigidBody.setVelocity(i, vx, -vy);
}

/** The arena's four walls. A bullet that no fighter stopped ends in one, and is counted. */
export class Wall extends GameObject {
  static components = [RigidBody, Collider];

  static onSpawned(i, { width = 10, height = 10 } = {}) {
    RigidBody.setStatic(i, true);
    Collider.setShapeType(i, ShapeType.Box);
    Collider.setSize(i, width, height);
    Collider.visualRange[i] = 0;
    Collider.setRestitution(i, 1);
  }

  static onGotShot() {
    addTotal(T.WALL_SHOTS, 1);
  }
}

export const inArena = () => MARGIN + 20 + rng() * (ARENA - 40);
/** Where the next coin is born, written again for each. */
const PLACE = { x: 0, y: 0 };

/**
 * Ends itself when a fighter touches it, so the fighter's own hook, on its worker, may run after the coin is gone, or, with
 * ?remint=1, when another coin has its slot already. The coin writes who took it and each fighter which coins it was told
 * of, for the page to compare.
 */
export class Coin extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer, CollisionListener];

  static onSpawned(i) {
    RigidBody.setStatic(i, true);
    Collider.setRadius(i, 3);
    Collider.visualRange[i] = 0;
    Collider.setIsTrigger(i, true);
    SpriteRenderer.setSprite(i, 'ball');
    SpriteRenderer.setScale(i, 6 / 14);
  }

  static onCollisionEnter(i, other) {
    if (!GameObject.is(other, Fighter)) return;
    const coin = i - Coin.startIndex;
    const n = Atomics.add(Tally.takerCount, coin, 1);
    if (n < COIN_TAKERS) Tally.taker[coin * COIN_TAKERS + n] = other + 1;
    Coin.despawn(i);
    if (!REMINT) return;
    PLACE.x = inArena();
    PLACE.y = inArena();
    Coin.spawnIndex(PLACE);
  }
}

function hearCoin(coin, fighter) {
  const n = Atomics.add(Tally.heardCount, coin, 1);
  if (n < COIN_HEARD) Tally.heard[coin * COIN_HEARD + n] = fighter + 1;
}
