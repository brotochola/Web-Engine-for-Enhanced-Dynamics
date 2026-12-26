// farm.js: what is yours, in shared memory: the bag, the coins, your strength, the hour you get up. The worker where everything
// lives writes it. The page draws it, and asks for things through a short queue (ask); and the worker tells the page what
// happened, for its sounds and its words, through another (tell).

import { COINS } from './params.js';
import { AXE, CAN, HOE, LENS, POUCH, SCYTHE, isTool } from './items.js';

const { SharedResource } = WEED;

export const HOTBAR = 10;
export const SLOTS = 30;
const QUEUE = 64;
const FIELDS = 5;

/** What there is going on. */
export const [WAITING, PLAYING, ASLEEP] = [0, 1, 2];
export const ENERGY_MOST = 100;

export class Farm extends SharedResource {
  static schema = {
    phase: { type: Uint8Array, length: 1 },
    held: { type: Uint8Array, length: 1 }, // 1: a panel is open, and time waits
    settled: { type: Float32Array, length: 1 }, // 0 to 1: how much of the valley has its plants
    late: { type: Uint8Array, length: 1 }, // 1: one fell asleep where one stood
    stick: { type: Float32Array, length: 2 }, // where a thumb pushes, on a phone
    press: { type: Uint8Array, length: 1 }, // 1: its other button is down
    who: { type: Uint8Array, length: 1 }, // of PEOPLE (farmer.js)
    home: { type: Int32Array, length: 1 }, // the plot in front of the door
    coins: { type: Int32Array, length: 1 },
    energy: { type: Float32Array, length: 1 },
    water: { type: Int32Array, length: 1 }, // left in the can
    levels: { type: Uint8Array, length: 16 }, // of each tool
    hand: { type: Uint8Array, length: 1 }, // the slot in use
    aim: { type: Int32Array, length: 1 }, // the plot it would be used on, or -1
    near: { type: Uint8Array, length: 1 }, // the thing one is by, plus 1 (place.js)
    at: { type: Float32Array, length: 2 },
    // The bag:
    item: { type: Uint8Array, length: SLOTS },
    many: { type: Int32Array, length: SLOTS },
    grade: { type: Uint8Array, length: SLOTS },
    strain: { type: Uint8Array, length: SLOTS }, // whose seed (strains.js)
    worth: { type: Float32Array, length: SLOTS }, // of all there are in it
    // What rots in the heap, and what will be of it at the next dawn:
    heap: { type: Int32Array, length: 1 },
    ready: { type: Int32Array, length: 1 },
    // Counts, since the start:
    picked: { type: Int32Array, length: 1 },
    gold: { type: Int32Array, length: 1 },
    tilled: { type: Int32Array, length: 1 },
    sown: { type: Int32Array, length: 1 },
    asks: { type: Float64Array, length: QUEUE * FIELDS },
    asked: { type: Int32Array, mailbox: true },
    done: { type: Int32Array, mailbox: true },
    news: { type: Float64Array, length: QUEUE * FIELDS },
    told: { type: Int32Array, mailbox: true },
  };
}

/** What the page can ask for, and what the worker tells. */
export const [GIVE, TAKE, SWAP, PAY, SLEEP, WAKE, EAT, ROT, BURN, TAKE_HEAP, LEVEL, SAPLING, ADOPT] = Array.from({ length: 13 }, (_, k) => k + 1);
export const [PICKED, TILLED, WATERED, SOWN, CUT, CHOPPED, FELLED, TIRED, NO_WATER, FILLED, FULL, OPEN, SPREAD, STRAIN, NOT_HERE, PLACED, DAWN_CAME, LATE, ATE, FLEECED, RAID] =
  Array.from({ length: 21 }, (_, k) => k + 1);

function push(ring, head, values) {
  const at = (head.load() % QUEUE) * FIELDS;
  for (let k = 0; k < FIELDS; k++) ring[at + k] = values[k] ?? 0;
  head.add(1);
}
/** From the page. */
export const ask = (...values) => push(Farm.asks, Farm.asked, values);
/** From the worker. */
export const tell = (...values) => push(Farm.news, Farm.told, values);

/** Calls `each` with what came in a queue since `from`; returns up to where. */
export function read(ring, head, from, each) {
  const now = head.load();
  // Too much came since: only the last of it is still there.
  for (let k = Math.max(from, now - QUEUE); k < now; k++) {
    const at = (k % QUEUE) * FIELDS;
    each(ring[at], ring[at + 1], ring[at + 2], ring[at + 3], ring[at + 4]);
  }
  return now;
}

/** Puts some of a thing in the bag, with those like it. Returns how many did not fit. */
export function give(item, many = 1, { grade = 0, strain = 0, worth = 0 } = {}) {
  const { item: items, many: count, grade: grades, strain: strains, worth: worths } = Farm;
  let slot = -1;
  for (let k = 0; k < SLOTS; k++) {
    if (items[k] === item && count[k] > 0 && grades[k] === grade && strains[k] === strain && !isTool(item)) {
      slot = k;
      break;
    }
    if (slot < 0 && count[k] === 0) slot = k;
  }
  if (slot < 0) return many;
  if (count[slot] === 0) worths[slot] = 0;
  items[slot] = item;
  grades[slot] = grade;
  strains[slot] = strain;
  count[slot] += many;
  worths[slot] += worth;
  return 0;
}

/** Takes some out of a slot. Returns what they are worth. */
export function takeFrom(slot, many = 1) {
  const { many: count, worth, item } = Farm;
  const some = Math.min(many, count[slot]);
  if (some <= 0) return 0;
  const value = (worth[slot] / count[slot]) * some;
  worth[slot] -= value;
  count[slot] -= some;
  if (count[slot] === 0) {
    item[slot] = 0;
    worth[slot] = 0;
  }
  return value;
}

export const countOf = (item) => Farm.item.reduce((sum, one, k) => sum + (one === item ? Farm.many[k] : 0), 0);
export const itemInHand = () => (Farm.many[Farm.hand[0]] > 0 ? Farm.item[Farm.hand[0]] : 0);

/** What one starts with. */
export function startBag() {
  Farm.coins[0] = COINS;
  Farm.energy[0] = ENERGY_MOST;
  Farm.water[0] = 30;
  Farm.hand[0] = 0;
  for (const key of ['item', 'many', 'grade', 'strain', 'worth', 'levels', 'heap', 'ready', 'picked', 'gold', 'tilled', 'sown']) Farm[key].fill(0);
  for (const tool of [HOE, CAN, SCYTHE, AXE, POUCH, LENS]) give(tool);
}
