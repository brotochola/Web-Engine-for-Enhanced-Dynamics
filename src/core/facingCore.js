// DX-LPCFACING (docs/internal/LPC_FACING_PLAN.md): where an entity looks, and which of its drawn directions is nearest.
// DirectionalSprite and LpcAnimComponent both face this way, so the code is here, once. Each component holds the facing
// columns (FACING_COLUMNS and DIRECTION_COLUMNS of facingColumns.js, in its ARRAY_SCHEMA) under its own class, where its
// readers already find them (pre-render reads DirectionalSprite's for the frame a light sees); each function here takes
// the class whose columns it reads and writes, `C`. What a component does with the direction (a sheet's animation and
// flip, an action's clip) stays its own.
//
// Who writes what: the game writes facing, facingFrom and turnMargin. resolveFacing writes directionIndex, and facing,
// aimX, aimY, lastX and lastY while the facing follows the velocity or the rotation. The logic worker's pass after the
// ticks writes notified.

import { RigidBody } from '../components/rigidBody.js';
import { Transform } from '../components/transform.js';
import { FACING_FROM, FACING_MIN_SPEED, NO_DIRECTION } from './facingColumns.js';
import { SETTER_ARGS, SETTER_ARGS64 } from './setterArgs.js';
import { PICK_ARGS, pickDirectionArgs } from './spriteDirections.js';

const FACING_FROM_NAMES = Object.freeze(['manual', 'velocity', 'rotation']);
/** Without a body: the step (px a frame) under which an entity keeps the facing it had (FACING_MIN_SPEED's test). */
const FACING_MIN_STEP = 0.05;

/** A spawned slot's facing: south (π/2, at the camera), written by hand, the default margin, no direction yet. */
export function resetFacing(C, i) {
  C.facing[i] = Math.PI / 2;
  C.facingFrom[i] = FACING_FROM.MANUAL;
  C.turnMargin[i] = Number.NaN;
  C.aimX[i] = 0;
  C.aimY[i] = 0;
  C.directionIndex[i] = NO_DIRECTION;
  C.notified[i] = NO_DIRECTION;
  C.lastX[i] = Transform.x ? Transform.x[i] : 0;
  C.lastY[i] = Transform.y ? Transform.y[i] : 0;
}

/** Entity i's `facing`: where it looks, in world radians; with a source, the source's last vector. */
export function facingOf(C, i) {
  if (C.facingFrom[i] !== FACING_FROM.MANUAL) {
    const x = C.aimX[i];
    const y = C.aimY[i];
    if (x !== 0 || y !== 0) return Math.atan2(y, x);
  }
  return C.facing[i];
}

/** Entity i's `facingFrom` by name. */
export function facingFromName(C, i) {
  return FACING_FROM_NAMES[C.facingFrom[i]] || 'manual';
}

/**
 * E-533: entity i's `facingFrom`: 'manual', 'velocity', 'rotation' or a FACING_FROM value; anything else throws, naming
 * `owner` (the component). The pose delta starts again from here.
 * @returns {boolean} whether the source changed (the caller resolves then)
 */
export function writeFacingFrom(C, i, source, owner) {
  const k = typeof source === 'number' ? source | 0 : FACING_FROM_NAMES.indexOf(source);
  if (!(k >= 0 && k < FACING_FROM_NAMES.length)) {
    throw new Error(`${owner}.facingFrom: '${source}' is not one of ${FACING_FROM_NAMES.join(', ')}`);
  }
  // E-363: the source it already has (Predator's FSM sets 'velocity' again in each state's onEnter): nothing to
  // resolve, and the position delta keeps running (a reset stalled a facing from positions for a frame).
  if (C.facingFrom[i] === k) return false;
  // Where it looks now, in the column (written at its last turn) and not as the old source's vector: a manual facing
  // starts from it, and so does one by velocity that stands.
  C.facing[i] = facingOf(C, i);
  C.aimX[i] = 0;
  C.aimY[i] = 0;
  C.facingFrom[i] = k;
  C.lastX[i] = Transform.x[i];
  C.lastY[i] = Transform.y[i];
  return true;
}

/** Entity i's `turnMargin` as set; a negative or NaN margin is the default (TURN_MARGIN_SHARE of a step). */
export function writeTurnMargin(C, i, radians) {
  const v = +radians;
  C.turnMargin[i] = v >= 0 ? v : Number.NaN;
}

/** Entity i's `turnMargin` as read: its own, or table `t`'s default (0 without directions). */
export function turnMarginOf(C, i, t) {
  const m = C.turnMargin[i];
  if (m === m) return m;
  return t !== null && t.count > 0 ? t.margin : 0;
}

/**
 * E-533: a manual facing, its radians in SETTER_ARGS[0] (as the column holds them, so no call boxes them); NaN changes
 * nothing.
 * @returns {boolean} whether it changed (the caller resolves then)
 */
export function writeFacingFromArgs(C, i) {
  const v = SETTER_ARGS[0];
  if (v !== v) return false;
  // E-363: the same facing again resolves to what is drawn (the column holds floats, and so does SETTER_ARGS).
  if (C.facing[i] === v && C.aimX[i] === 0 && C.aimY[i] === 0 && C.directionIndex[i] !== NO_DIRECTION) return false;
  C.facing[i] = v;
  C.aimX[i] = 0;
  C.aimY[i] = 0;
  return true;
}

/**
 * E-533: look at a point of the world, in SETTER_ARGS64[0] and [1] (doubles, as the atan2 takes them); the point it
 * stands on changes nothing.
 * @returns {boolean} whether it changed (the caller resolves then)
 */
export function writeLookAtFromArgs(C, i) {
  const dx = SETTER_ARGS64[0] - Transform.x[i];
  const dy = SETTER_ARGS64[1] - Transform.y[i];
  if (dx === 0 && dy === 0) return false;
  C.facing[i] = Math.atan2(dy, dx);
  return true;
}

/**
 * Entity i's direction to draw from table `t` (facingTable's, at least one direction): its facing brought up to date
 * from its source (FACING_FROM: the facing written, its rotation, its body's velocity or, without a body, its pose's
 * step), then the direction nearest it, the current one kept within the margin. Writes directionIndex when it changes.
 * The components' resolve calls it, then draws the direction.
 * N-548: here only what most entities do most frames: a moving body, or a rotation, within the direction it has. V8
 * inlines this much into each component's resolve, where `C` is a constant and its columns cost nothing to reach; with
 * the rest in it the pass took half as long again in a crowd. A turn, and the other sources, are calls.
 * @returns {number} the direction to draw
 */
export function resolveFacing(C, t, i) {
  const cur = C.directionIndex[i];
  const from = C.facingFrom[i];
  if (from === FACING_FROM.VELOCITY && RigidBody.active && RigidBody.active[i]) {
    const vx = RigidBody.vx[i];
    const vy = RigidBody.vy[i];
    if (!(vx * vx + vy * vy > FACING_MIN_SPEED * FACING_MIN_SPEED)) return keptOrPicked(C, t, i, cur);
    C.aimX[i] = vx;
    C.aimY[i] = vy;
  } else if (from === FACING_FROM.ROTATION) {
    C.aimX[i] = Transform.rotC[i];
    C.aimY[i] = Transform.rotS[i];
  } else if (from === FACING_FROM.MANUAL) {
    return pickFromFacing(C, t, i, cur);
  } else if (!stepsToAim(C, i)) {
    return keptOrPicked(C, t, i, cur);
  }
  return keepsDirection(C, t, i, cur) ? cur : turnToAim(C, t, i, cur);
}

/** The aim of an entity without a body that faces where it moves: its pose's step. False when it stands. */
function stepsToAim(C, i) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const dx = x - C.lastX[i];
  const dy = y - C.lastY[i];
  C.lastX[i] = x;
  C.lastY[i] = y;
  if (!(dx * dx + dy * dy > FACING_MIN_STEP * FACING_MIN_STEP)) return false;
  C.aimX[i] = dx;
  C.aimY[i] = dy;
  return true;
}

/** An entity that stands keeps its direction, or takes its facing's before it has one. */
function keptOrPicked(C, t, i, cur) {
  return cur < t.count ? cur : pickFromFacing(C, t, i, cur);
}

/** Whether entity i's aim is still within its direction `cur`: a dot product says so, without the angle. */
function keepsDirection(C, t, i, cur) {
  const m = C.turnMargin[i];
  if (cur >= t.count || !(m !== m || m === 0)) return false;
  const x = C.aimX[i];
  const y = C.aimY[i];
  const dot = x * t.cos[cur] + y * t.sin[cur];
  return dot > 0 && dot * dot >= (x * x + y * y) * (m === 0 ? t.keepCos2Zero[cur] : t.keepCos2[cur]);
}

/** Entity i faces along its aim: the direction to draw. */
function turnToAim(C, t, i, cur) {
  const facing = Math.atan2(C.aimY[i], C.aimX[i]);
  C.facing[i] = facing;
  PICK_ARGS[0] = facing;
  return pickFacing(C, t, i, cur);
}

/** The direction to draw for the facing entity i's column holds. */
function pickFromFacing(C, t, i, cur) {
  PICK_ARGS[0] = C.facing[i];
  return pickFacing(C, t, i, cur);
}

/** The direction nearest the facing in PICK_ARGS[0] (E-388: a double passed to a call TurboFan leaves out is boxed). */
function pickFacing(C, t, i, cur) {
  const m = C.turnMargin[i];
  PICK_ARGS[1] = m === m ? m : t.margin;
  const dir = pickDirectionArgs(t, cur);
  if (dir !== cur) C.directionIndex[i] = dir;
  return dir;
}
