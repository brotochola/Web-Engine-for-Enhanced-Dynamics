/**
 * What fixedOwnerStressScene counts. Each logic worker counts in cells that only it writes, so no count is lost however
 * many workers run one entity's code, and the page adds them up. `busy` and `mark` are the other way round on purpose:
 * one cell a fighter for every worker, where two of its hooks at the same moment show.
 */
import { COINS, FIGHTER_POOL, LOGIC, WALKER_POOL, WORK } from './knobs.js';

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
  STRANGERS: 14, // contacts told to a fighter that was nowhere near
};

/** Tally.phase: in REST nothing new is born, killed, fired, sent or moved, so what is under way lands. */
export const PLAY = 0;
export const REST = 1;

/** The most fighters that touch one coin before it is gone, of those recorded. */
export const COIN_HEARD = 4;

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
    /** Of each coin: the fighter its own hook named (index + 1), and the fighters whose hook named it. */
    taker: { type: Int32Array, length: Math.max(1, COINS) },
    heard: { type: Int32Array, length: Math.max(1, COINS * COIN_HEARD) },
    heardCount: { type: Int32Array, length: Math.max(1, COINS) },
  };
}

/** This thread's logic worker, as its Clock tells it every frame (0 before the first one). */
export let here = 0;
export function setWorker(worker) {
  here = worker;
}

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
