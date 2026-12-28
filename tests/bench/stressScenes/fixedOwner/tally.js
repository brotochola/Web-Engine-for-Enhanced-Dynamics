/**
 * What fixedOwnerStressScene counts. Each logic worker counts in cells that only it writes, so no count is lost however
 * many workers run one entity's code, and the page adds them up. `busy` and `mark` are the other way round on purpose:
 * one cell a fighter for every worker, where two of its hooks at the same moment show.
 */
import { COINS, FIGHTER_POOL, LOGIC, REMINT, VETERANS, WALKER_POOL, WORK } from './knobs.js';

const { SharedResource } = WEED;

/** The hooks counted for each fighter. */
export const HOOK = { TICK: 0, SHOT: 1, ENTER: 2, STAY: 3, EXIT: 4, LETTER: 5, HIT: 6 };
export const HOOKS = 7;

/** Each worker's own totals, TOTALS words a worker (two cache lines). */
export const TOTALS = 32;
export const T = {
  FRAMES: 0,
  BIRTHS: 1,
  DEATHS: 2,
  FIRED: 3,
  WALL_SHOTS: 4,
  SENT: 5,
  AT_ONCE: 6, // hooks that began while another of the same fighter ran
  ENTER_BALANCE: 7, // zero when both fighters of every contact were told of it
  EXIT_BALANCE: 8,
  TORN_LISTS: 9, // a list out of order, or with an entity of another type
  MOVED_LISTS: 10, // a list that was another one at the end of the frame
  BOSS_HITS: 11,
  PLAYED: 12, // the frames of FRAMES in PLAY
  HIT_BALANCE: 13,
  STRANGERS: 14, // contacts told to a fighter that cannot have been there
  FAR_CONTACTS: 15, // contacts told to a fighter that is FAR from the other by now
  SWAPPED: 16, // ghosts born, at once, in the slot of the one that died
  BORN_SINCE_LOOK: 17, // contacts told to a ghost born after the engine looked who lives, just before its hook
};

/** Of each worker's first FAR_ROWS far contacts, the numbers that say whether the two can have touched (crowd.js). */
export const FAR_ROWS = 16;
export const FAR_NUMBERS = { APART: 0, MOST: 1, SINCE_FRAME: 2, AGE: 3, SPEEDS: 4, BORN_SINCE: 5 };
export const FAR_COLUMNS = 8;

/** Tally.phase: in REST nothing new is born, killed, fired, sent or moved, so what is under way lands. */
export const PLAY = 0;
export const REST = 1;

/** Of each coin's slot, how many takers and how many fighters that touched it are recorded: with ?remint=1, of all its lives. */
export const COIN_TAKERS = REMINT ? 256 : 1;
export const COIN_HEARD = REMINT ? 512 : 4;

export class Tally extends SharedResource {
  static schema = {
    phase: { type: Int32Array, length: 16 },
    totals: { type: Int32Array, length: LOGIC * TOTALS },
    /** [worker][walker] ticks. */
    ticks: { type: Int32Array, length: LOGIC * WALKER_POOL },
    /** [worker][hook][fighter] calls. */
    hooks: { type: Int32Array, length: Math.max(1, LOGIC * HOOKS * FIGHTER_POOL) },
    /** Hooks of the fighter running now. */
    busy: { type: Int32Array, length: Math.max(1, FIGHTER_POOL) },
    /** One added by every hook, the way a game writes a column: read as it begins, written as it ends. */
    mark: { type: Int32Array, length: Math.max(1, FIGHTER_POOL) },
    /** Hits every fighter's tick gives one boss: [0] with a plain -=, [16] with Atomics.sub. */
    boss: { type: Int32Array, length: 32 },
    /** When each fighter was born, in ms (any thread's: whole ms since 1970, the low 32 bits). */
    bornAt: { type: Int32Array, length: Math.max(1, FIGHTER_POOL) },
    /** The fighters that live for the whole run, by index, and which slots theirs are. */
    veterans: { type: Int32Array, length: Math.max(1, VETERANS) },
    veteranSlot: { type: Uint8Array, length: Math.max(1, FIGHTER_POOL) },
    farContacts: { type: Float32Array, length: LOGIC * FAR_ROWS * FAR_COLUMNS },
    /** Of each coin: the fighters its own hook named (index + 1), and the fighters whose hook named it. */
    taker: { type: Int32Array, length: Math.max(1, COINS * COIN_TAKERS) },
    takerCount: { type: Int32Array, length: Math.max(1, COINS) },
    heard: { type: Int32Array, length: Math.max(1, COINS * COIN_HEARD) },
    heardCount: { type: Int32Array, length: Math.max(1, COINS) },
  };
}

/** What is true of those alive: a new count (scene.count) leaves it. */
export const OF_THE_LIVING = new Set(['bornAt', 'veterans', 'veteranSlot']);

/** This thread's logic worker, as its Clock tells it every frame (0 before the first one), and when that frame's ticks began. */
export let here = 0;
export let framedAt = 0;
export function beginFrame(worker) {
  here = worker;
  framedAt = performance.now();
}

/** The clock that every thread reads the same, for bornAt. */
export const wholeMs = () => (performance.timeOrigin + performance.now()) | 0;

export function addTotal(which, amount) {
  Tally.totals[here * TOTALS + which] += amount;
}

/** A hook of fighter slot `k` begins. Returns its mark, for endHook. */
export function beginHook(k) {
  if (Atomics.add(Tally.busy, k, 1) !== 0) addTotal(T.AT_ONCE, 1);
  return Tally.mark[k];
}

/** It ends: a hook of the same fighter that ran meanwhile loses its mark, as it would lose a hit. */
export function endHook(hook, k, mark) {
  Tally.hooks[(here * HOOKS + hook) * FIGHTER_POOL + k]++;
  Tally.mark[k] = mark + 1 + (WORK === 0 ? 0 : work());
  Atomics.sub(Tally.busy, k, 1);
}

/** `?work=` steps of arithmetic, whose answer is 0: what a game's own hook would do meanwhile. */
function work() {
  let x = here + 1;
  for (let k = 0; k < WORK; k++) x = (Math.imul(x, 1664525) + 1013904223) | 1;
  return x === 0 ? 1 : 0;
}
