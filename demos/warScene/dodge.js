// dodge.js: how soldiers get by one another. Box2D keeps their bodies apart; here each one looks at who is just ahead of it, a few
// times a second, and steps aside before they touch, as people do in a street:
//
//   who comes the other way    both keep to their right and turn a shoulder, so two crowds that meet go through each other
//   who goes the same way      behind it, at its pace
//   who stands                 round it, by the side with more room; one of its own that has nothing to do steps aside
//   everybody stands           it goes round by the end of the line when it sees one, or waits, and does not push
//   a tank that stands         round its nearer end; and what is left of one, the same
//
// Nobody is pushed from here: what comes out is a way and a pace (soldier.js walks them).

import { MEN_MASK, QUERY_BIT, STEEL_MASK, WRECK_MASK } from './params.js';
import { isFree } from './nav.js';
import { Man } from './soldier.js';
import { CROWD } from './tuning.js';
import { ORDER, Unit } from './unit.js';
import { FIRST_VEHICLE, HULL_RADIUS, VEHICLES } from './units.js';
import { Wheels } from './vehicle.js';
import { WreckState, isWreck } from './wreck.js';

const { Grid, RigidBody, Transform, rng } = WEED;

/** It looks at a circle of so many px, before its feet. */
const LOOKS = 19;
/** Two bodies side by side, px: nearer to its line than this, somebody is in its way. */
const WIDTH = 13;
/** From here on it no longer minds, px. */
const FAR = 2 * LOOKS;
const ALL = MEN_MASK[0] | MEN_MASK[1] | STEEL_MASK[0] | STEEL_MASK[1] | WRECK_MASK;
/** Half a hull's length and width, px (vehicle.js). */
const HULL_LONG = 44;
const HULL_WIDE = 17;

const _near = new Int32Array(96);
const _way = new Float64Array(2);

/** What the last look found. */
export const seen = {
  /** The way to take, a unit vector, and the share of its pace. */
  wayX: 0,
  wayY: 0,
  pace: 1,
  /** Somebody that was sent where it is going stands already there, before it. */
  arrived: false,
  /** Somebody comes the other way, on its line. */
  comes: false,
  /** Those that stand leave no way through. */
  shut: false,
};

/** One of its own that stands about and has nothing to do. */
const idle = (j, side) => Unit.side[j] === side && Man.fights[j] === 0 && (Unit.order[j] !== ORDER.GATHER || Man.phase[j] !== 1) && Unit.order[j] !== ORDER.HOLD;

/** Asks `j` to step to the side `to` (1 its right, -1 its left) of whoever goes along (wx, wy), for `ms`. */
export function ask(j, wx, wy, to, ms = CROWD.yieldMs) {
  Man.yieldX[j] = -wy * to;
  Man.yieldY[j] = wx * to;
  Man.yieldMs[j] = ms;
}

/** Looks at who is before soldier `i`, at (x, y), that wants to go along (wx, wy), a unit vector, at `pace` px/s: into `seen`. */
export function look(i, x, y, wx, wy, pace) {
  const side = Unit.side[i];
  const count = Math.min(_near.length, Grid.overlapCircle(x + wx * LOOKS, y + wy * LOOKS, LOOKS, _near, ALL, QUERY_BIT));
  let right = 0;
  let left = 0;
  let comes = 0;
  let stands = 0;
  let hull = 0;
  let ahead = Infinity;
  seen.arrived = false;
  for (let k = 0; k < count; k++) {
    const j = _near[k];
    const burnt = isWreck(j);
    if (j === i || (!burnt && Unit.alive[j] !== 1)) continue;
    const dx = Transform.x[j] - x;
    const dy = Transform.y[j] - y;
    const along = dx * wx + dy * wy;
    const across = dy * wx - dx * wy;
    if (burnt || Unit.kind[j] >= FIRST_VEHICLE) {
      // How wide it is from here, as it points.
      const turned = Math.abs(burnt ? WreckState.pointsS[j] * wx - WreckState.pointsC[j] * wy : Math.sin(Wheels.heading[j] - Math.atan2(wy, wx)));
      const size = burnt ? VEHICLES[WreckState.vehicle[j]].size : Unit.radius[j] / HULL_RADIUS;
      const half = (HULL_LONG * turned + HULL_WIDE * (1 - turned)) * size + 8;
      if (along > 0 && Math.abs(across) < half) hull = across > 0 ? -1 : 1;
      continue;
    }
    if (along < 2) continue;
    const d = Math.sqrt(dx * dx + dy * dy);
    const near = Math.min(1, (FAR - d) / (FAR - WIDTH));
    if (near <= 0) continue;
    const itsX = Man.wayX[j];
    const itsY = Man.wayY[j];
    const goes = itsX !== 0 || itsY !== 0;
    const with_ = itsX * wx + itsY * wy;
    if (!goes || with_ < 0.3) {
      if (across > 0) right += near;
      else left += near;
    }
    if (Math.abs(across) >= WIDTH) continue;
    if (goes) {
      if (with_ < -0.4) comes = Math.max(comes, near);
      else if (d < WIDTH + 5) ahead = Math.min(ahead, Math.max(0, RigidBody.vx[j] * wx + RigidBody.vy[j] * wy));
      continue;
    }
    stands = Math.max(stands, near);
    if (Unit.viaX[j] === Unit.viaX[i] && Unit.viaY[j] === Unit.viaY[i] && Unit.order[j] === ORDER.GUARD && Unit.side[j] === side && d < WIDTH + 7) seen.arrived = true;
    else if (idle(j, side)) ask(j, wx, wy, across > 0 ? 1 : -1);
  }
  let turn = 0;
  if (hull !== 0) turn = hull * CROWD.roundSteel;
  else if (comes > 0) turn = CROWD.toRight * comes;
  else if (stands > 0) {
    // By the side it began with, till the other is much better.
    const by = right - left;
    if (Math.abs(by) > 0.6) Man.aside[i] = by > 0 ? -1 : 1;
    turn = Man.aside[i] * CROWD.roundOne * (0.4 + 0.6 * stands);
  } else if (ahead < pace * 0.5) turn = Man.aside[i] * 0.4;
  seen.comes = comes > 0;
  seen.shut = hull === 0 && stands > 0.5 && right > CROWD.shut && left > CROWD.shut;
  seen.pace = ahead === Infinity ? 1 : Math.min(1, (ahead + CROWD.closes) / pace);
  if (turn !== 0 && !turned(x, y, wx, wy, turn)) {
    // A wall is there.
    if (comes > 0 || !turned(x, y, wx, wy, -turn)) {
      _way[0] = wx;
      _way[1] = wy;
    } else if (hull === 0) Man.aside[i] = -Man.aside[i];
  } else if (turn === 0) {
    _way[0] = wx;
    _way[1] = wy;
  }
  seen.wayX = _way[0];
  seen.wayY = _way[1];
}

/** (wx, wy) turned `turn` rad to its right into _way: whether there is floor that way. */
function turned(x, y, wx, wy, turn) {
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  _way[0] = wx * c - wy * s;
  _way[1] = wx * s + wy * c;
  return isFree(x + _way[0] * 20, y + _way[1] * 20);
}

/** Which end of a line that shuts the way along (wx, wy) is nearer: 1 to the right, -1 to the left, 0 when it sees none. */
export function openSide(x, y, wx, wy) {
  let best = 0;
  let least = Infinity;
  let most = 0;
  for (const to of rng() < 0.5 ? [1, -1] : [-1, 1]) {
    const ox = x + (-wy * to + wx * 0.3) * CROWD.flankPx;
    const oy = y + (wx * to + wy * 0.3) * CROWD.flankPx;
    const count = isFree(ox, oy) ? Grid.overlapCircle(ox, oy, 32, _near, MEN_MASK[0] | MEN_MASK[1], QUERY_BIT) : 99;
    if (count < least) {
      least = count;
      best = to;
    }
    most = Math.max(most, count);
  }
  return least < most * 0.7 && least < 14 ? best : 0;
}
