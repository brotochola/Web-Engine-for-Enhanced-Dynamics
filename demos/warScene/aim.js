// aim.js: whom to fight: of the enemy's people near, and the vehicles and buildings in sight, the nearest this weapon can hurt.
// There are few of the last two, so they are looked through one by one.

import { BUILDINGS } from './buildings.js';
import { sees } from './fog.js';
import { CELL, MEN_MASK, QUERY_BIT, SOLID_MASK, WALL_MASK } from './params.js';
import { MOST_STEEL, Watch, steelNear } from './watch.js';
import { Unit, gapTo } from './unit.js';
import { gateAt } from './nav.js';
import { ARMOR, FIRST_BUILDING, FIRST_VEHICLE, MOST_REACH, VERSUS } from './units.js';
import { manInReach } from './arms.js';

const { Grid, NeighborAggregates, Ray, Transform, rng } = WEED;

/** The vehicles', the buildings' and the walls' classes: each puts itself here as it loads (vehicle.js, base.js, walls.js). */
export const ROLL = { vehicles: null, buildings: null, walls: null };

const isArmed = (i) => Unit.kind[i] >= FIRST_BUILDING && BUILDINGS[Unit.kind[i] - FIRST_BUILDING].weapon !== undefined;

const _hit = { blocked: false, entityIndex: -1, distance: 0 };
/** How wide it looks to each side of its line of fire, rad: nobody shoots past a comrade's ear. */
const EARS = [0, 0.065, -0.065];
/** How near a wall one has to be to shoot over it, px. */
const LEANS = 46;
const ANY_WALL = WALL_MASK[0] | WALL_MASK[1];
/** Where the last `barrier`'s bullet comes from: so many px along its line, past the walls its shooter stands at. */
export const line = { from: 0 };

/** Px from unit `i` along (ux, uy) to behind the walls that are nearer than `leans`: it shoots over those, unless one is `target`. */
function overWalls(i, x, y, ux, uy, target, leans) {
  let from = 0;
  for (let n = 0; n < 6; n++) {
    const { entityIndex } = Ray.linecastDir(x + ux * from, y + uy * from, ux, uy, leans - from, i, ANY_WALL, _hit);
    if (entityIndex < 0 || entityIndex === target) break;
    // Out by the side of its cell the line leaves by.
    const half = CELL / 2 + 1;
    const outX = ux === 0 ? Infinity : (Transform.x[entityIndex] + Math.sign(ux) * half - x) / ux;
    const outY = uy === 0 ? Infinity : (Transform.y[entityIndex] + Math.sign(uy) * half - y) / uy;
    from = Math.max(from + 1, Math.min(outX, outY));
    if (from >= leans) break;
  }
  return from;
}

/**
 * What a bullet of unit `i` for `target` might hit before any enemy: one of its own, a tree, a wall it does not stand at. -1:
 * nothing. `leans`: how near a wall it shoots over, px; line.from says where the bullet starts.
 */
export function barrier(i, target, leans = LEANS) {
  let x = Transform.x[i];
  let y = Transform.y[i];
  line.from = 0;
  const dx = Transform.x[target] - x;
  const dy = Transform.y[target] - y;
  let d = Math.sqrt(dx * dx + dy * dy);
  if (d < 1) return -1;
  const ux = dx / d;
  const uy = dy / d;
  if (ROLL.walls.activeCount > 0) {
    line.from = overWalls(i, x, y, ux, uy, target, Math.min(leans, d));
    x += ux * line.from;
    y += uy * line.from;
    d -= line.from;
    if (d < 1) return -1;
  }
  for (const ear of EARS) {
    // So narrow an angle is its own sine, and its cosine 1.
    const { entityIndex } = Ray.linecastDir(x, y, ux - uy * ear, uy + ux * ear, d, i, SOLID_MASK, _hit);
    if (entityIndex < 0 || entityIndex === target || (Unit.alive[entityIndex] === 1 && Unit.side[entityIndex] !== Unit.side[i])) continue;
    return entityIndex;
  }
  return -1;
}

/** Thoughts with no field that leads there before one takes it that a wall shuts the way. */
const LOST = 13;
/** Px before it that one looks for that wall. */
const SHUT = 130;
/**
 * The wall of the enemy's that shuts unit `i`'s way to (toX, toY), just before it; -1 for none. Or the gate: the navigation leads
 * through it, so it is looked for along (wayX, wayY), where the unit walks.
 */
export function shutBy(i, toX, toY, wayX, wayY) {
  if (ROLL.walls.activeCount === 0) return -1;
  const x = Transform.x[i];
  const y = Transform.y[i];
  const dx = toX - x;
  const dy = toY - y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d < 1) return -1;
  const stands = wayX === 0 && wayY === 0;
  for (let r = 14; r <= SHUT; r += 26) {
    const gate = gateAt(Unit.side[i], x + (stands ? dx / d : wayX) * r, y + (stands ? dy / d : wayY) * r);
    if (gate >= 0) return gate;
  }
  if (Unit.lost[i] < LOST) return -1;
  return Ray.linecastDir(x, y, dx / d, dy / d, Math.min(SHUT, d), i, WALL_MASK[1 - Unit.side[i]], _hit).entityIndex;
}

const _men = new Int32Array(4096);
/**
 * Fills _men with the enemy's people near unit `i` and says how many. The engine keeps the nearest of them for each soldier
 * (soldier.js, neighborAggregates); the vehicles and the towers, which are few, ask the grid.
 */
function menNear(i, x, y, side, sight) {
  if (Unit.kind[i] >= FIRST_VEHICLE) return Math.min(_men.length, Grid.overlapCircle(x, y, sight, _men, MEN_MASK[1 - side], QUERY_BIT));
  const count = NeighborAggregates.nearestCount[i];
  const from = NeighborAggregates.nearestOffset(i);
  for (let k = 0; k < count; k++) _men[k] = NeighborAggregates.nearestIndex[from + k];
  return count;
}

/** The enemy that unit `i` should fight with `weapon`, `sight` px away at most; -1 for none. */
export function pick(i, weapon, sight) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const side = Unit.side[i];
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
    const count = menNear(i, x, y, side, sight);
    for (let k = 0; k < count; k++) {
      const j = _men[k];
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
