// DX-LPCFACING: the facing core's data (its code is facingCore.js): the columns DirectionalSprite's and
// LpcAnimComponent's schemas spread, the constants, and facingTable, which the components call at load. Apart because a
// class body reads them while facingCore.js may still be loading: facingCore.js imports RigidBody, whose imports come
// back to both components. This module imports only spriteDirections.js, which imports nothing, so it is whole first.

import { angleDistance } from './spriteDirections.js';

/** Where `facing` comes from, each frame. */
export const FACING_FROM = Object.freeze({ MANUAL: 0, VELOCITY: 1, ROTATION: 2 });

/** No direction drawn (directionIndex), or none told to the game yet (notified): a table has at most 65 535 directions. */
export const NO_DIRECTION = 65535;

/** Under this speed (px/s with a body; px a frame from the pose without one) an entity keeps the facing it had. */
export const FACING_MIN_SPEED = 4;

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
