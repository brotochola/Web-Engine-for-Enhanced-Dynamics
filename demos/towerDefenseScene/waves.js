// waves.js: who comes in each wave, how many and how tough. For ever: no last wave, no bosses. No engine here:
// demos/tests/towerDefenseScene.test.js runs it.

import { KIND } from '../survivorsScene/waves.js';

export { COP_CHARACTERS, KIND } from '../survivorsScene/waves.js';

/** By KIND: health, px/s, what it pays, what the barn loses when it gets in, how far a hit throws it. */
export const COPS = Object.freeze([
  { name: 'beat cops', health: 4, speed: 60, pays: 1, harm: 1, push: 1 },
  { name: 'fast ones', health: 5.5, speed: 96, pays: 1.5, harm: 1, push: 0.8 },
  { name: 'riot police', health: 22, speed: 50, pays: 4, harm: 2, push: 0.3 },
]);

/** The barn's health. */
export const BARN_HEALTH = 500;
/** The second road opens at this wave. */
export const SECOND_ROAD = 9;
/** No road takes more than this many a second: past it they would come in on top of one another. */
export const ROAD_PER_SECOND = 115;

/** Now and then a wave is all of one kind. */
const SPECIAL = Object.freeze({
  5: { kind: KIND.FAST, more: 0.9, text: 'A charge: all of them running.' },
  0: { kind: KIND.RIOT, more: 0.42, text: 'The riot police.' },
});

/** Wave `n` (from 1): { count, seconds, perSecond (the most the roads let in), tough, road2, kind, text }. `kind` -1: a mix (kindOf). */
export function waveOf(n) {
  const special = n >= 5 ? SPECIAL[n % 10] : undefined;
  const count = Math.round(45 * 1.31 ** (n - 1) * (special?.more ?? 1));
  // The share that takes the second road: half of them, some waves after it opens.
  const road2 = n >= SECOND_ROAD ? Math.min(0.5, 0.25 + 0.04 * (n - SECOND_ROAD)) : 0;
  const perSecond = ROAD_PER_SECOND / (1 - road2);
  return {
    count,
    // Half a minute of them at most, or as long as the road takes to let them in.
    seconds: Math.max(Math.min(30, 9 + count / 30), count / perSecond),
    perSecond,
    tough: toughness(n),
    road2,
    kind: special ? special.kind : -1,
    text: special?.text ?? (n === SECOND_ROAD ? 'They found the short way in from the west.' : ''),
  };
}

/** A cop's health, times its kind's: tougher for ever. */
export function toughness(n) {
  return 1 + 0.05 * (n - 1) + 0.013 * (n - 1) ** 2;
}

/** The kind of the next cop of a mixed wave: the fast ones from the third, the riot police from the seventh. */
export function kindOf(n, roll) {
  const riot = n < 7 ? 0 : Math.min(0.32, 0.05 + (n - 7) * 0.03);
  const fast = n < 3 ? 0 : Math.min(0.45, 0.12 + (n - 3) * 0.04);
  return roll < riot ? KIND.RIOT : roll < riot + fast ? KIND.FAST : KIND.BEAT;
}

/** What a kill pays, times its kind's: less as they come in thousands. */
export const payOf = (n) => 1 / (1 + 0.08 * (n - 1));
/** What is paid for getting through to wave `n`. */
export const bonusOf = (n) => 40 + 15 * n;
/** Seconds from the end of one wave's arrival to the next; before the first; and before the first of a siege begun later. */
export const REST_S = 13;
export const FIRST_S = 30;
export const LATER_S = 90;
/** The waves the title lets one begin at. */
export const BEGINNINGS = Object.freeze([1, 10, 20]);
/** Money to start with; and about what a player has been paid by wave `n`. */
export const PURSE = 300;
export function earnedBy(n) {
  let sum = PURSE;
  for (let w = 1; w < n; w++) sum += waveOf(w).count * 1.5 * payOf(w) + bonusOf(w);
  return Math.round(sum);
}
