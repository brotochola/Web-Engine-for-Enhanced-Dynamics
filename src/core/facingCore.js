// DX-LPCFACING (docs/internal/LPC_FACING_PLAN.md): where an entity looks, and which of its drawn directions is nearest.
// DirectionalSprite and LpcAnimComponent both face this way, so the code is here, once. Each component holds the facing
// columns (FACING_COLUMNS and DIRECTION_COLUMNS in its ARRAY_SCHEMA) under its own class, where its readers already find
// them (pre-render reads DirectionalSprite's for the frame a light sees); each function here takes the class whose
// columns it reads and writes, `C`. What a component does with the direction (a sheet's animation and flip, an action's
// clip) stays its own.
//
// Who writes what: the game writes facing, facingFrom and turnMargin. resolveFacing writes directionIndex, and facing,
// aimX, aimY, lastX and lastY while the facing follows the velocity or the rotation. The logic worker's pass after the
// ticks writes notified.

import { RigidBody } from '../components/rigidBody.js';
import { Transform } from '../components/transform.js';
import { SETTER_ARGS, SETTER_ARGS64 } from './setterArgs.js';
import { PICK_ARGS, angleDistance, pickDirectionArgs } from './spriteDirections.js';

/** Where `facing` comes from, each frame. */
export const FACING_FROM = Object.freeze({ MANUAL: 0, VELOCITY: 1, ROTATION: 2 });
const FACING_FROM_NAMES = Object.freeze(['manual', 'velocity', 'rotation']);

/** No direction drawn (directionIndex), or none told to the game yet (notified): a table has at most 65 535 directions. */
export const NO_DIRECTION = 65535;

/** Under this speed (px/s with a body; px a frame from the pose without one) an entity keeps the facing it had. */
export const FACING_MIN_SPEED = 4;
const FACING_MIN_STEP = 0.05;
/** turnMargin's default: this share of the step between two directions. */
export const TURN_MARGIN_SHARE = 0.1;

/** Where the entity looks and how it turns: the columns the game writes (aimX and aimY: the source's last vector). */
export const FACING_COLUMNS = Object.freeze({
  facing: Float32Array, // radians in the world (y down: π/2 looks south, at the camera); with a source, at the last turn
  facingFrom: Uint8Array, // FACING_FROM
  aimX: Float32Array, // with 'velocity' or 'rotation': the vector the facing is, kept without an atan2 a frame
  aimY: Float32Array,
  turnMargin: Float32Array, // radians past the border before the direction changes; NaN = TURN_MARGIN_SHARE of a step
});

/** The direction drawn and what the resolver keeps between frames. */
export const DIRECTION_COLUMNS = Object.freeze({
  directionIndex: Uint16Array, // the direction drawn, NO_DIRECTION before the first
  notified: Uint16Array, // the direction onDirectionChanged last heard, NO_DIRECTION before the first
  lastX: Float32Array, // the pose at the last resolve: velocity for an entity without a body
  lastY: Float32Array,
});

/**
 * A direction table as resolveFacing reads it: the directions' world angles (`count` of them, from east, clockwise on the
 * screen; `uniform` when they are `step` apart from `start`), the default margin, and the keep test's terms. Every table
 * has this one shape, so the resolver's loads stay monomorphic whichever component it serves.
 * @param {ArrayLike<number>} angles
 * @param {boolean} uniform
 * @param {number} start
 * @param {number} step
 */
export function facingTable(angles, uniform, start, step) {
  const count = angles.length;
  const t = {
    count,
    uniform,
    start,
    step,
    angles: Float64Array.from(angles),
    margin: TURN_MARGIN_SHARE * ((Math.PI * 2) / count),
    cos: Float64Array.from(angles, Math.cos),
    sin: Float64Array.from(angles, Math.sin),
    // A heading stays in its direction while within half the gap to its nearer neighbour plus half the margin (the
    // margin is spent on both sides of a border): cos² of that, per direction, for the test without atan2; with the
    // default margin and with 0. A side 90° or wider does not hold the test: 2 (never kept that way).
    keepCos2: new Float64Array(count),
    keepCos2Zero: new Float64Array(count),
  };
  for (let k = 0; k < count; k++) {
    const prev = count > 1 ? angleDistance(t.angles[k], t.angles[(k + count - 1) % count]) : Math.PI * 2;
    const next = count > 1 ? angleDistance(t.angles[k], t.angles[(k + 1) % count]) : Math.PI * 2;
    const gap = (prev < next ? prev : next) * 0.5;
    const withMargin = gap + t.margin * 0.5;
    t.keepCos2[k] = withMargin < Math.PI * 0.5 ? Math.cos(withMargin) ** 2 : 2;
    t.keepCos2Zero[k] = gap < Math.PI * 0.5 ? Math.cos(gap) ** 2 : 2;
  }
  return t;
}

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
 * @returns {number} the direction to draw
 */
export function resolveFacing(C, t, i) {
  const count = t.count;
  const cur = C.directionIndex[i];
  const m = C.turnMargin[i];
  const from = C.facingFrom[i];
  let dir = cur;
  // E-388: pickDirection's doubles through PICK_ARGS (a double passed to a call TurboFan leaves out is boxed).
  PICK_ARGS[1] = m === m ? m : t.margin;
  if (from === FACING_FROM.MANUAL) {
    PICK_ARGS[0] = C.facing[i];
    dir = pickDirectionArgs(t, cur);
  } else {
    let vx;
    let vy;
    let moved = true;
    if (from === FACING_FROM.ROTATION) {
      vx = Transform.rotC[i];
      vy = Transform.rotS[i];
    } else if (RigidBody.active && RigidBody.active[i]) {
      vx = RigidBody.vx[i];
      vy = RigidBody.vy[i];
      moved = vx * vx + vy * vy > FACING_MIN_SPEED * FACING_MIN_SPEED;
    } else {
      const x = Transform.x[i];
      const y = Transform.y[i];
      vx = x - C.lastX[i];
      vy = y - C.lastY[i];
      C.lastX[i] = x;
      C.lastY[i] = y;
      moved = vx * vx + vy * vy > FACING_MIN_STEP * FACING_MIN_STEP;
    }
    if (moved) {
      C.aimX[i] = vx;
      C.aimY[i] = vy;
      // Still within the current direction: a dot product says so, without the angle (most frames of most entities).
      let kept = false;
      if (cur < count && (m !== m || m === 0)) {
        const dot = vx * t.cos[cur] + vy * t.sin[cur];
        kept = dot > 0 && dot * dot >= (vx * vx + vy * vy) * (m === 0 ? t.keepCos2Zero[cur] : t.keepCos2[cur]);
      }
      if (!kept) {
        const facing = Math.atan2(vy, vx);
        C.facing[i] = facing;
        PICK_ARGS[0] = facing;
        dir = pickDirectionArgs(t, cur);
      }
    } else if (cur >= count) {
      PICK_ARGS[0] = C.facing[i];
      dir = pickDirectionArgs(t, cur);
    }
  }
  if (dir !== cur) C.directionIndex[i] = dir;
  return dir;
}
