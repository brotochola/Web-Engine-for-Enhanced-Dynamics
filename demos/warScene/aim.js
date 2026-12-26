// aim.js: whom to fight: of the people the scout of the place names, and the vehicles and buildings in sight, the nearest this
// weapon can hurt. There are few of the last two, so they are looked through one by one.

import { BUILDINGS } from './buildings.js';
import { sees } from './fog.js';
import { SOLID_MASK } from './params.js';
import { MOST_STEEL, NAMED, Watch, scoutFor, steelNear } from './scouts.js';
import { Unit, gapTo } from './unit.js';
import { ARMOR, FIRST_BUILDING, MOST_REACH, VERSUS } from './units.js';
import { manInReach } from './arms.js';

const { NeighborAggregates, Ray, Transform, rng } = WEED;

/** The vehicles' and the buildings' classes: each puts itself here as it loads (vehicle.js, base.js). */
export const ROLL = { vehicles: null, buildings: null };

const isArmed = (i) => Unit.kind[i] >= FIRST_BUILDING && BUILDINGS[Unit.kind[i] - FIRST_BUILDING].weapon !== undefined;

const _hit = { blocked: false, entityIndex: -1, distance: 0 };
/** How wide it looks to each side of its line of fire, rad: nobody shoots past a comrade's ear. */
const EARS = [0, 0.065, -0.065];
/** What a bullet of unit `i` for `target` might hit before any enemy: one of its own, a tree, a wall. -1: nothing. */
export function barrier(i, target) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const dx = Transform.x[target] - x;
  const dy = Transform.y[target] - y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d < 1) return -1;
  const ux = dx / d;
  const uy = dy / d;
  for (const ear of EARS) {
    // So narrow an angle is its own sine, and its cosine 1.
    const { entityIndex } = Ray.linecastDir(x, y, ux - uy * ear, uy + ux * ear, d, i, SOLID_MASK, _hit);
    if (entityIndex < 0 || entityIndex === target || (Unit.alive[entityIndex] === 1 && Unit.side[entityIndex] !== Unit.side[i])) continue;
    return entityIndex;
  }
  return -1;
}

/** The enemy that one of `side` at (x, y) should fight with `weapon`, `sight` px away at most; -1 for none. */
export function pick(x, y, side, weapon, sight) {
  const vs = VERSUS[weapon.arm];
  const nearest = weapon.least ?? 0;
  let best = -1;
  let least = Infinity;
  const far = sight > MOST_REACH + 60;
  if (far) {
    // It reaches farther than it sees: somebody else has to see for it.
    best = manInReach(x, y, sight, side, nearest);
    if (best >= 0 && !sees(side, Transform.x[best], Transform.y[best])) best = -1;
    // Long arms look for what does not run first.
    if (best >= 0) least = (gapTo(best, x, y) * 1.6) / vs[ARMOR.MAN];
  } else {
    const scout = scoutFor(side, x, y);
    if (scout >= 0) {
      const n = NeighborAggregates.nearestCount[scout];
      const from = NeighborAggregates.nearestOffset(scout);
      for (let k = 0; k < n && k < NAMED; k++) {
        const j = NeighborAggregates.nearestIndex[from + k];
        if (Unit.alive[j] !== 1) continue;
        const dx = Transform.x[j] - x;
        const dy = Transform.y[j] - y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > sight || d < nearest) continue;
        // Not all at the first of them: a rank spreads its fire.
        const worth = (d * (0.7 + rng() * 0.6)) / vs[ARMOR.MAN];
        if (worth < least) {
          least = worth;
          best = j;
        }
      }
    }
  }
  if (!far && !steelNear(side, x, y)) return best;
  const { steelCount, steelList } = Watch;
  const from = (1 - side) * MOST_STEEL;
  const to = from + steelCount[1 - side];
  for (let k = from; k < to; k++) {
    const j = steelList[k];
    const dx = Transform.x[j] - x;
    const dy = Transform.y[j] - y;
    const reach = sight + Unit.radius[j];
    const d2 = dx * dx + dy * dy;
    if (d2 > reach * reach || Unit.alive[j] !== 1 || Unit.side[j] === side || (far && !sees(side, Transform.x[j], Transform.y[j]))) continue;
    const d = Math.sqrt(d2) - Unit.radius[j];
    if (d < nearest) continue;
    const armor = Unit.armor[j];
    // Walls come last, but those that shoot.
    const worth = ((d + 30) * (0.8 + rng() * 0.4) * (armor === ARMOR.BASE && !isArmed(j) ? 4 : 1)) / vs[armor];
    if (worth < least) {
      least = worth;
      best = j;
    }
  }
  return best;
}
