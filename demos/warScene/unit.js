// unit.js: what a soldier, a vehicle and a building have in common: a side, health, orders; how they are hurt, and whom they
// aim at.

import { BASE_MASK, MEN_MASK, STEEL_MASK } from './params.js';
import { onKnobs } from './knobs.js';
import { War } from './war.js';
import { ARMOR, ARMORS, RANKS, VERSUS } from './units.js';

const { Component, GameObject, Network, SpriteRenderer, Transform, rng } = WEED;

/** What one has been told to do. */
export const ORDER = Object.freeze({
  /** Nothing: it guards its place, and comes back to it. */
  GUARD: 0,
  /** Goes there and looks at nobody. */
  MOVE: 1,
  /** Goes there and fights whoever is on the way. */
  HUNT: 2,
  /** Goes for one target. */
  ATTACK: 3,
  /** Fights from where it stands, and does not move. */
  HOLD: 4,
  /** A worker's: brings what node `askAim` has. */
  GATHER: 5,
  /** Gets into the vehicle `askAim`. */
  BOARD: 6,
});

/**
 * What the other page of a war for two (room.js) is told of a unit besides where it is: from these it makes what is seen and heard
 * of it, by itself (each class's tickAllOnAllScreens). What only the host thinks with does not go.
 */
export const TOLD = Object.freeze(['alive', 'health', 'full', 'cause', 'rank', 'order', 'aim', 'target']);

/** What killed it: how it falls. */
export const CAUSE = Object.freeze({ SHOT: 0, BLAST: 1, FIRE: 2, BOLT: 3, CRUSH: 4 });

export class Unit extends Component {
  static ARRAY_SCHEMA = {
    /** 0 dead, 1 alive; 2 inside a vehicle: nobody sees it, hurts it or commands it. */
    alive: Uint8Array,
    /** Its way (nav.js): thoughts left on its field, and the side it goes round things by (its sign), for how long. */
    onField: Uint8Array,
    round: Int8Array,
    /** Thoughts in a row that no field led there: something shuts the way. */
    lost: Uint8Array,
    /** Its rank (units.js, RANKS), and the seconds it has fought. */
    rank: Uint8Array,
    fought: Float32Array,
    side: Uint8Array,
    kind: Uint8Array, // SOLDIERS, then VEHICLES, then BUILDINGS
    armor: Uint8Array, // ARMOR
    /** The page's: 1 when it is selected. */
    chosen: Uint8Array,
    /** The group (1 to 9) it was put in last; 0: none. */
    group: Uint8Array,
    /** An order the page gives: it writes the ask* columns, then adds one to `ask`; the unit takes it and copies the count. */
    ask: Uint8Array,
    done: Uint8Array,
    askOrder: Uint8Array,
    askAim: Int32Array,
    askX: Float32Array, // its own place there
    askY: Float32Array,
    askViaX: Float32Array, // the order's place: one flow field for everyone it was given to
    askViaY: Float32Array,
    order: Uint8Array,
    aim: Int32Array,
    goalX: Float32Array,
    goalY: Float32Array,
    viaX: Float32Array,
    viaY: Float32Array,
    /** Whom it fights now, -1 for nobody. */
    target: Int32Array,
    /** Its health now and at its best, in hundredths (hundredths, hurt, mend). */
    health: Int32Array,
    full: Int32Array,
    /** The push of what hurt it since its last tick, px/s, and what it was. */
    kickX: Float32Array,
    kickY: Float32Array,
    cause: Uint8Array,
    flashMs: Float32Array,
    /** 1: it has a health bar over it (marks.js). */
    bars: Uint8Array,
    /** How far from its middle it is hit, px. */
    radius: Float32Array,
    /** Of one that is gone and keeps its place (leave): ms till that is another's. */
    goneMs: Float32Array,
    /** The health it was last seen with, on a page that is told it. */
    was: Int32Array,
  };
}

const VS = Float32Array.from(VERSUS.flat());
onKnobs(() => VS.set(VERSUS.flat()));

/** `points` of health as the columns keep it. */
export const hundredths = (points) => Math.round(points * 100);

/**
 * Hurts `i` with `arm` (units.js's ARM), from any logic worker. (kickX, kickY), px/s, pushes a soldier, and throws it if it
 * dies.
 *
 * Two workers may hit it in the same instant. With `health[i] -= damage` both would read the same health, and one hit would
 * be lost; Atomics.sub reads and writes in one step, so both count. It takes whole numbers only: hence the hundredths. The
 * push is a plain +=: nobody sees one that is lost.
 *
 * It is the one place where anybody is hurt, and only the host does it: so on the other page the same shots, blasts and fires are
 * made as here, to be seen and heard, and decide nothing.
 */
export function hurt(i, damage, arm, kickX, kickY, cause) {
  if (Unit.alive[i] !== 1 || !Network.isHost) return;
  const armor = Unit.armor[i];
  Atomics.sub(Unit.health, i, hundredths(damage * VS[arm * ARMORS + armor] * War.takes[Unit.side[i]]));
  Unit.kickX[i] += kickX;
  Unit.kickY[i] += kickY;
  Unit.cause[i] = cause;
  Unit.flashMs[i] = 90;
  // A soldier's cry is one of many; a building's, always.
  if (armor === ARMOR.MAN && rng() > 0.04) return;
  const side = Unit.side[i];
  War.alarmX[side] = Transform.x[i];
  War.alarmY[side] = Transform.y[i];
  War.alarm.add(1, side);
}

/** Gives `i` `points` of its health back, up to its best: from any logic worker. */
export function mend(i, points) {
  if (!Network.isHost) return;
  const lacks = Unit.full[i] - Unit.health[i];
  if (lacks > 0) Atomics.add(Unit.health, i, Math.min(lacks, hundredths(points)));
}

export const isEnemy = (i, side) => i >= 0 && Unit.alive[i] === 1 && Unit.side[i] !== side;

/** From (x, y) to the edge of `i`, px. */
export function gapTo(i, x, y) {
  const dx = Transform.x[i] - x;
  const dy = Transform.y[i] - y;
  return Math.sqrt(dx * dx + dy * dy) - Unit.radius[i];
}

/** Whose masks an attack of `side` looks for. */
export const foesOf = (side) => ({ men: MEN_MASK[1 - side], steel: STEEL_MASK[1 - side], base: BASE_MASK[1 - side] });

/** Gives unit `i` an order, from the page. */
export function tell(i, order, x, y, viaX = x, viaY = y, aim = -1) {
  Unit.askOrder[i] = order;
  Unit.askAim[i] = aim;
  Unit.askX[i] = x;
  Unit.askY[i] = y;
  Unit.askViaX[i] = viaX;
  Unit.askViaY[i] = viaY;
  Unit.ask[i]++;
}

/** Takes what the page asked for. Returns true when it was new. */
export function listen(i) {
  if (Unit.ask[i] === Unit.done[i]) return false;
  Unit.done[i] = Unit.ask[i];
  Unit.order[i] = Unit.askOrder[i];
  Unit.aim[i] = Unit.askAim[i];
  Unit.goalX[i] = Unit.askX[i];
  Unit.goalY[i] = Unit.askY[i];
  Unit.viaX[i] = Unit.askViaX[i];
  Unit.viaY[i] = Unit.askViaY[i];
  Unit.target[i] = -1;
  return true;
}

/** A pool slot's columns as new, for onSpawned. */
export function enlist(i, side, kind, armor, health, radius, rank = 0) {
  Unit.side[i] = side;
  Unit.kind[i] = kind;
  Unit.armor[i] = armor;
  Unit.health[i] = Unit.full[i] = hundredths(health);
  Unit.radius[i] = radius;
  Unit.chosen[i] = Unit.group[i] = 0;
  Unit.order[i] = ORDER.GUARD;
  Unit.aim[i] = Unit.target[i] = -1;
  Unit.goalX[i] = Unit.viaX[i] = Transform.x[i];
  Unit.goalY[i] = Unit.viaY[i] = Transform.y[i];
  Unit.kickX[i] = Unit.kickY[i] = Unit.flashMs[i] = 0;
  Unit.cause[i] = CAUSE.SHOT;
  Unit.rank[i] = rank;
  Unit.fought[i] = RANKS[rank].after;
  Unit.onField[i] = Unit.round[i] = Unit.lost[i] = 0;
  Unit.done[i] = Unit.ask[i];
  Unit.goneMs[i] = 0;
  Unit.was[i] = 0;
  Unit.alive[i] = 1;
}

/** Ms that the place of one who is gone is kept while there is another page: time for it to hear that it died, and to see it. */
const KEPT_MS = 900;

/**
 * `i` is no more: what was seen of its end is done. With nobody else to tell, its place is another's at once. In a war for two the
 * host keeps it for a moment, out of sight; and on the other page it is only out of sight, till the host says that it is gone.
 */
export function leave(i) {
  if (Network.isHost && Network.playerIds.length === 1) {
    GameObject.despawn(i);
    return;
  }
  Unit.goneMs[i] = KEPT_MS;
  SpriteRenderer.setVisible(i, false);
}

/** The host's, each tick of one that is not alive: its place is another's when it is time. */
export function leaves(i, ms) {
  if (Unit.goneMs[i] > 0 && (Unit.goneMs[i] -= ms) <= 0) GameObject.despawn(i);
}

/** On a page that is told: whether `i` was hurt since the last time. */
export function wasHurt(i) {
  const health = Unit.health[i];
  const less = health < Unit.was[i];
  Unit.was[i] = health;
  return less;
}

/** It has fired for `ms` more: those that live through enough of it are worth more. Returns whether it rose. */
export function learn(i, ms) {
  if (!Network.isHost) return false;
  const fought = Unit.fought[i] + ms * 0.001;
  Unit.fought[i] = fought;
  const next = RANKS[Unit.rank[i] + 1];
  if (next === undefined || fought < next.after) return false;
  Unit.rank[i]++;
  // And a little of what it had lost.
  mend(i, (Unit.full[i] / 100) * 0.35);
  return true;
}
