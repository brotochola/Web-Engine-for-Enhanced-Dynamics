// waves.js: how the police come, by the minute of the run. More and more of them, for ever: no bosses. No engine here:
// demos/tests/survivorsScene.test.js runs it.

/** The kinds of cop, in the order CopState.kind keeps them. */
export const KIND = Object.freeze({ BEAT: 0, FAST: 1, RIOT: 2 });
export const KINDS = Object.freeze([
  // Two characters each, a man and a woman. speed: px/s; hits: health it takes a strike; push: how far a hit throws it.
  { characters: ['police-classic-man', 'police-classic-woman'], health: 10, speed: 50, hits: 5, xp: 1, radius: 4.6, push: 1 },
  { characters: ['police-man', 'police-woman'], health: 16, speed: 76, hits: 7, xp: 2, radius: 4.6, push: 0.8 },
  { characters: ['riot-man', 'riot-woman'], health: 65, speed: 43, hits: 11, xp: 6, radius: 5.4, push: 0.25 },
]);
/** Every cop's .lpc character; CopState.character is an index in it (two a kind). */
export const COP_CHARACTERS = KINDS.flatMap((kind) => kind.characters);

/** Cops up at once `minute` into the run, at most `cap`. By night there are more. */
export function copsWanted(minute, cap, night = 0) {
  const byDay = 34 + 36 * minute + 30 * (1.42 ** minute - 1);
  return Math.min(cap, Math.round(byDay * (1 + 0.3 * night)));
}

/** How many come a second while there are fewer than wanted: the crowd is whole again in about 7 seconds. */
export function copsPerSecond(wanted) {
  return Math.max(6, wanted / 7);
}

/** The kind of the next cop: the beat cops from the start, the fast ones from minute 2, the riot police from minute 6. */
export function pickKind(minute, roll) {
  const fast = minute < 2 ? 0 : Math.min(0.5, 0.08 + (minute - 2) * 0.05);
  const riot = minute < 6 ? 0 : Math.min(0.35, 0.03 + (minute - 6) * 0.025);
  if (roll < riot) return KIND.RIOT;
  return roll < riot + fast ? KIND.FAST : KIND.BEAT;
}

/** A cop's health, times its kind's: they get tougher for ever. */
export function toughness(minute) {
  return 1 + 0.16 * minute + 0.012 * minute * minute;
}

/** How hard they hit, times their kind's. */
export function strength(minute) {
  return 1 + 0.045 * minute;
}

/** The share of the fast cops that carry a pistol, from minute 4. */
export function gunShare(minute) {
  return minute < 4 ? 0 : Math.min(0.12, 0.03 + (minute - 4) * 0.01);
}

/** What happens now and then besides the crowd: a ring closing round the hero, a charge across the field. */
export const EVENT = Object.freeze({ RING: 0, CHARGE: 1 });
export const EVENT_EVERY_S = 75;
export function eventSize(minute, cap) {
  return Math.min(Math.round(cap * 0.12), Math.round(26 + 9 * minute));
}

/** Seconds as the clock on the screen shows them. */
export function clockText(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
