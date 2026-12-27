// How the people, the cars and the player keep their health (CivilState, DanoState, PartidaState): in whole numbers, WHOLE
// for one that is unhurt. Several logic workers may hurt the same one in the same instant (a blast and a bullet, two
// allies' fists). With `health[i] -= damage` both would read the same health, and one hit would be lost; Atomics.sub reads
// and writes in one step, so both count, and it takes whole numbers only.

/** The health of one that is unhurt: fine enough for what a fire takes from a car in one frame (some 390 of it). */
export const WHOLE = 1e6;

/** Takes `share` (0 to 1: of a whole health) of `health[i]`, from any thread. What is left of it: 0 or less, dead. */
export function takeHealth(health, i, share) {
  const taken = Math.round(share * WHOLE);
  return (Atomics.sub(health, i, taken) - taken) / WHOLE;
}

/** What is left of `health[i]`, 0 to 1. */
export const healthOf = (health, i) => Math.max(0, health[i]) / WHOLE;
