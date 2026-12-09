// debugProjection.js — what the debug canvas's world renderers share: the pose an entity is drawn at, and the
// projection of points in its frame onto the canvas. Moved out of meshDebugRenderer so world3dDebugRenderer reads the
// same pose and projects the same way, not a copy of it.
//
// One frame's camera lives in a Float64Array `view` (indices below), filled once a frame by each renderer, so a call
// takes one argument for it instead of seven numbers.

import { Transform } from '../../../components/transform.js';
import { RigidBody } from '../../../components/rigidBody.js';

export const VIEW_CAM_X = 0;
export const VIEW_CAM_Y = 1;
export const VIEW_ZOOM = 2;
export const VIEW_WIDTH = 3;
export const VIEW_HEIGHT = 4;
/** config.camera.floorScaleY: how tall a circle on the floor is drawn against its width (1 for a flat view). */
export const VIEW_FLOOR_SCALE_Y = 5;
/** config.camera.heightScaleY: screen px a px of height rises (0 for a view straight down or from the side). */
export const VIEW_HEIGHT_SCALE_Y = 6;
export const VIEW_FLOATS = 7;

const LIVE_SLACK_SQ = 48 * 48;

/**
 * Fills `view` for one frame. The canvas is `{ width, height }`; the scales default to a flat view (a floor drawn as
 * it is, heights that rise no px).
 * @param {Float64Array} view VIEW_FLOATS long
 * @param {{ x: number, y: number }} camera the world point at the canvas's top left
 * @param {number} zoom
 * @param {{ width: number, height: number }} canvas
 * @param {number} [floorScaleY]
 * @param {number} [heightScaleY]
 */
export function setProjectionView(view, camera, zoom, canvas, floorScaleY = 1, heightScaleY = 0) {
  view[VIEW_CAM_X] = camera.x;
  view[VIEW_CAM_Y] = camera.y;
  view[VIEW_ZOOM] = zoom;
  view[VIEW_WIDTH] = canvas.width;
  view[VIEW_HEIGHT] = canvas.height;
  view[VIEW_FLOOR_SCALE_Y] = floorScaleY;
  view[VIEW_HEIGHT_SCALE_Y] = heightScaleY;
}

/**
 * Entity i's x, y, cos, sin into `out`, as the MESH packer places it: static bodies, an unpublished pose and a stale
 * one use the live Transform; a moving body its published (display) pose.
 * @param {number} i
 * @param {{ x: Float32Array|null, y?: Float32Array|null, rotC?: Float32Array|null, rotS?: Float32Array|null }|null} pose
 * @param {Float32Array} out four floats
 */
export function readEntityPose(i, pose, out) {
  const liveX = Transform.x[i];
  const liveY = Transform.y[i];
  const liveC = Transform.rotC ? Transform.rotC[i] : 1;
  const liveS = Transform.rotS ? Transform.rotS[i] : 0;
  const rb = RigidBody.active;
  if (pose && pose.x && rb && rb[i]) {
    const pc = pose.rotC ? pose.rotC[i] : 0;
    const ps = pose.rotS ? pose.rotS[i] : 0;
    const published = pc * pc + ps * ps > 0.25;
    const dx = liveX - pose.x[i];
    const dy = liveY - (pose.y ? pose.y[i] : liveY);
    const stale = dx * dx + dy * dy > LIVE_SLACK_SQ;
    const isStatic = RigidBody.static && RigidBody.static[i];
    if (published && !isStatic && !stale) {
      out[0] = pose.x[i];
      out[1] = pose.y ? pose.y[i] : liveY;
      out[2] = pc;
      out[3] = ps;
      return;
    }
  }
  out[0] = liveX;
  out[1] = liveY;
  out[2] = liveC;
  out[3] = liveS;
}

/**
 * Points in an entity's frame onto the canvas: (px, py) the entity, (c, s) its turn, srcX/srcY[base + v] each point's
 * offset from it. `outset` pushes each point that many px further from the origin (the mesh fill's visual outset);
 * `ySquash` scales the turned y offset (a floor drawn floorScaleY tall; 1 leaves it); `rise` is how far above its floor
 * point anything drawn from these reaches on the screen, so a tall thing whose floor is just under the canvas is kept.
 * @returns {boolean} whether the points' box reaches the canvas
 */
export function projectFloorPoints(count, srcX, srcY, base, px, py, c, s, view, outset, outX, outY, ySquash, rise) {
  const camX = view[VIEW_CAM_X];
  const camY = view[VIEW_CAM_Y];
  const zoom = view[VIEW_ZOOM];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let v = 0; v < count; v++) {
    let lx = srcX[base + v];
    let ly = srcY[base + v];
    if (outset > 0) {
      // H-03: sqrt, not Math.hypot. Overflow is unreachable for world px.
      const len = Math.sqrt(lx * lx + ly * ly);
      if (len > 1e-6) {
        const k = 1 + outset / len;
        lx *= k;
        ly *= k;
      }
    }
    const x = (px + c * lx - s * ly - camX) * zoom;
    const y = (py + ySquash * (s * lx + c * ly) - camY) * zoom;
    outX[v] = x;
    outY[v] = y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxX >= 0 && minX <= view[VIEW_WIDTH] && maxY >= 0 && minY - rise <= view[VIEW_HEIGHT];
}
