// war.js: the war's numbers, in shared memory: every thread reads them, and so does the page.
//
// In a war for two (room.js) the host's go to the other page by themselves: networkSync says which.
//
// Who writes what: the page the phase, who plays, the power and what is asked of the sky; any logic worker the mailboxes
// (`atomic`), which add up; the nodes' places the page, once, as the map is laid out.

import { MOST_VEHICLES, SIZE, WORLD_H, WORLD_W } from './params.js';
import { GOODS } from './units.js';

const { SharedResource } = WEED;

export const PHASE = Object.freeze({ TITLE: 0, PLAYING: 1, OVER: 2 });
/** Bombs asked for and not yet dropped, at most. */
export const ORDERS = 8;

export class War extends SharedResource {
  /** Not `eyes`, which is each page's own, nor `solids`: each page works out its own navigation. */
  static networkSync = [
    'phase', 'battle', 'round', 'won', 'stock', 'earned', 'power', 'seats', 'lostMen', 'lostSteel', 'lostBase', 'alarm', 'alarmX', 'alarmY',
    'asked', 'askKind', 'askSide', 'askX', 'askY',
  ];

  static schema = {
    phase: Uint8Array,
    /** 1: a battle with no bases. */
    battle: Uint8Array,
    /** Counts the wars. */
    round: Uint32Array,
    /** One more than the side that won, 0 while nobody has. */
    won: Uint8Array,
    /** GOODS of each side: stock[side * 4 + good]. */
    stock: { type: Int32Array, length: 2 * GOODS.length, atomic: true },
    /** All a side ever took in, by good. */
    earned: { type: Int32Array, length: 2 * GOODS.length, atomic: true },
    /** Power made and taken: [blue made, blue taken, red made, red taken]. */
    power: { type: Int32Array, length: 4 },
    /** The share of the damage each side takes: the level's (levels.js). */
    takes: { type: Float32Array, length: 2 },
    /** Who is inside each vehicle of the pool. */
    seats: { type: Int32Array, length: MOST_VEHICLES, atomic: true },
    /** What the page has its eyes on (marks.js): the soldier under the pointer, whether few are selected, the building, whose side. */
    eyes: { type: Int32Array, length: 4 },
    /** Soldiers, vehicles and buildings each side lost. */
    lostMen: { type: Int32Array, length: 2, atomic: true },
    lostSteel: { type: Int32Array, length: 2, atomic: true },
    lostBase: { type: Int32Array, length: 2, atomic: true },
    /** Something of a side was hurt: how many times, and where the last one was. */
    alarm: { type: Int32Array, length: 2, atomic: true },
    alarmX: { type: Float32Array, length: 2 },
    alarmY: { type: Float32Array, length: 2 },
    /** Something solid came or went: the navigation has to be worked out again. */
    solids: { type: Int32Array, atomic: true },
    /** The sky: which power, where and whose; `asked` counts them all, the director how many it has done. */
    asked: { type: Int32Array, atomic: true },
    askKind: { type: Uint8Array, length: ORDERS },
    askSide: { type: Uint8Array, length: ORDERS },
    askX: { type: Float32Array, length: ORDERS },
    askY: { type: Float32Array, length: ORDERS },
  };
}
export const playing = () => War.phase[0] === PHASE.PLAYING;

// ---- what can be harvested ----

export const MOST_NODES = 1600 * SIZE ** 2;

/** Every patch of a field, tree, gold deposit and oil seep. */
export class Nodes extends SharedResource {
  static networkSync = ['left'];

  static schema = {
    count: Uint32Array,
    good: { type: Uint8Array, length: MOST_NODES },
    x: { type: Float32Array, length: MOST_NODES },
    y: { type: Float32Array, length: MOST_NODES },
    /** How near one works at it, px. */
    reach: { type: Float32Array, length: MOST_NODES },
    left: { type: Int32Array, length: MOST_NODES, atomic: true },
    /** How many are at it or on their way. */
    hands: { type: Int32Array, length: MOST_NODES, atomic: true },
    /** The tree or the rock of it, -1 for none; the pump that stands on a seep. */
    entity: { type: Int32Array, length: MOST_NODES },
    /** What it starts with; and ms till a mown patch stands again (0: it stands). */
    full: { type: Int32Array, length: MOST_NODES },
    backMs: { type: Float32Array, length: MOST_NODES },
    /** Whether a side's workers left it for good: its last one could not get there. */
    plant: { type: Uint8Array, length: MOST_NODES },
  };
}

/**
 * The node of `good` best for one who stands at (x, y): the nearest, the crowded ones a little farther. `within` px. -1 for
 * none.
 */
export function nearestNode(good, x, y, within = Infinity, crowd = 4) {
  let best = -1;
  let least = within;
  const n = Nodes.count[0];
  const { good: goods, x: X, y: Y } = Nodes;
  for (let k = 0; k < n; k++) {
    if (goods[k] !== good || Nodes.left.view[k] <= 0) continue;
    const dx = X[k] - x;
    const dy = Y[k] - y;
    const d = Math.sqrt(dx * dx + dy * dy) + Math.max(0, Nodes.hands.view[k] - crowd + 1) * 60;
    if (d < least) {
      least = d;
      best = k;
    }
  }
  return best;
}

export const inWorld = (x, y, margin = 0) => x > margin && y > margin && x < WORLD_W - margin && y < WORLD_H - margin;
