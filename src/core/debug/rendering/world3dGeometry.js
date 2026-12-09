// world3dGeometry.js — the lines of the 3D world view, worked out from columns and one frame's camera. Pure: each function
// writes segments in canvas px into a SegmentBuffer and allocates nothing in steady state, so a test checks a known box,
// card, footprint or light without a canvas. world3dDebugRenderer.js reads the columns and calls them.
//
// The engine's conventions, which these follow:
// - world px: an entity's x, y are where its floor point is drawn. A floor offset (dx, dy) from it lands at
//   (x + dx, y + dy · floorScaleY) (meshUvFill.vert.glsl). "Floor space" is that with y undone (y / floorScaleY): a light's
//   direction and a card's foot are worked out there (instancedSpriteShadow.vert.glsl).
// - heights rise on the screen. A volume's heights (MeshGeometry's U column) and a card's are screen px, a px of picture;
//   a light's elevation is px of height, which rise heightScaleY px each.

import {
  VIEW_CAM_X, VIEW_CAM_Y, VIEW_FLOOR_SCALE_Y, VIEW_HEIGHT, VIEW_HEIGHT_SCALE_Y, VIEW_WIDTH, VIEW_ZOOM, projectFloorPoints,
} from './debugProjection.js';
import { BASE_ELLIPSE, BASE_RENDER } from './world3dFrames.js';
import { LATHE_PROFILE_FLOATS } from '../../../render/latheProfile.js';
import { LATHE_SEGMENTS, lathePoint } from '../../../render/latheShadowMap.js';

const ELLIPSE_STEPS = 24;
const ELLIPSE_COS = new Float64Array(ELLIPSE_STEPS + 1);
const ELLIPSE_SIN = new Float64Array(ELLIPSE_STEPS + 1);
for (let k = 0; k <= ELLIPSE_STEPS; k++) {
  ELLIPSE_COS[k] = Math.cos((k * Math.PI * 2) / ELLIPSE_STEPS);
  ELLIPSE_SIN[k] = Math.sin((k * Math.PI * 2) / ELLIPSE_STEPS);
}

// An ellipse a few px wide takes every 3rd or 2nd point of the 24 (8 or 12 sides, the same table): a view of eleven thousand
// small bases drew 280 000 segments a frame at 24 each, and none of that detail shows.
const ELLIPSE_COARSE_PX = 6;
const ELLIPSE_MEDIUM_PX = 16;

/** The diamond on a lamp that casts shadows, and the sun ray's arrow head, in canvas px. */
const MARK_PX = 4;
const ARROW_PX = 8;

let _sx = new Float32Array(64);
let _sy = new Float32Array(64);

// DX-LATHE: the unit lathe's segments round a ring (latheMesh's), a ring's points before and now, and a point's place.
const LATHE_COS = new Float64Array(LATHE_SEGMENTS + 1);
const LATHE_SIN = new Float64Array(LATHE_SEGMENTS + 1);
for (let k = 0; k <= LATHE_SEGMENTS; k++) {
  LATHE_COS[k] = Math.cos((k * Math.PI * 2) / LATHE_SEGMENTS);
  LATHE_SIN[k] = Math.sin((k * Math.PI * 2) / LATHE_SEGMENTS);
}
/** Every how many segments a meridian runs up the rings. */
const LATHE_MERIDIAN_STEP = 4;
const _ringX = new Float64Array(LATHE_SEGMENTS + 1);
const _ringY = new Float64Array(LATHE_SEGMENTS + 1);
const _latheAt = new Float64Array(5);

/**
 * An ellipse on the floor (or raised): centre in world px, radii in world px (the y one already times floorScaleY).
 * @param {import('./world3dSegments.js').SegmentBuffer} seg
 * @param {Float64Array} view
 * @param {number} raise screen px up from the centre
 */
export function pushEllipse(seg, view, cx, cy, rx, ry, raise) {
  const zoom = view[VIEW_ZOOM];
  const x0 = (cx - view[VIEW_CAM_X]) * zoom;
  const y0 = (cy - raise - view[VIEW_CAM_Y]) * zoom;
  const rxk = rx * zoom;
  const ryk = ry * zoom;
  const reach = rxk > ryk ? rxk : ryk;
  const stride = reach < ELLIPSE_COARSE_PX ? 3 : reach < ELLIPSE_MEDIUM_PX ? 2 : 1;
  let px = x0 + rxk;
  let py = y0;
  for (let k = stride; k <= ELLIPSE_STEPS; k += stride) {
    const qx = x0 + ELLIPSE_COS[k] * rxk;
    const qy = y0 + ELLIPSE_SIN[k] * ryk;
    seg.line(px, py, qx, qy);
    px = qx;
    py = qy;
  }
}

/** A quad standing on the floor line a to b (world px), `raise` screen px tall. */
export function pushStandingQuad(seg, view, ax, ay, bx, by, raise) {
  const zoom = view[VIEW_ZOOM];
  const camX = view[VIEW_CAM_X];
  const camY = view[VIEW_CAM_Y];
  const x0 = (ax - camX) * zoom;
  const y0 = (ay - camY) * zoom;
  const x1 = (bx - camX) * zoom;
  const y1 = (by - camY) * zoom;
  const up = raise * zoom;
  seg.line(x0, y0, x1, y1);
  seg.line(x1, y1, x1, y1 - up);
  seg.line(x1, y1 - up, x0, y0 - up);
  seg.line(x0, y0 - up, x0, y0);
}

/**
 * A volume's mesh as wires: every edge of its triangles (the floor ring, the roof ring, the sides' edges and the roof's
 * and the sides' diagonals), each vertex at its floor point raised by its height. The floor point is where the volume's
 * shader places it: the entity's turn taken along the floor (its heading (floorScale · cos, sin), so a long side stays on
 * its path once the floor is flattened), then y times the floor scale.
 * @param {number} px the entity's pose
 * @param {number} floorScale VolumeShadowCaster.floorScaleY of the volume
 * @param {ArrayLike<number>} vx MeshGeometry.vertexX, with vy and vh (uvU, the heights) from `base` on
 * @param {ArrayLike<number>} indices MeshGeometry.indices, the volume's triangles from `iAt`, `indexN` of them
 * @param {number} [lift] DX-WORLD3D 1g: its owner's Transform.z x heightScaleY, screen px every vertex rises by
 * @returns {boolean} whether the volume reaches the canvas (nothing is written when it does not)
 */
export function pushVolume(seg, view, px, py, c, s, floorScale, vx, vy, vh, base, vertN, indices, iAt, indexN, lift = 0) {
  if (vertN < 3) return false;
  if (_sx.length < vertN) {
    let cap = _sx.length;
    while (cap < vertN) cap <<= 1;
    _sx = new Float32Array(cap);
    _sy = new Float32Array(cap);
  }
  const flatC = floorScale * c;
  const length = Math.sqrt(flatC * flatC + s * s);
  const headingC = length > 1e-9 ? flatC / length : 1;
  const headingS = length > 1e-9 ? s / length : 0;
  const zoom = view[VIEW_ZOOM];
  let tallest = 0;
  for (let v = 0; v < vertN; v++) {
    const h = vh[base + v];
    if (h > tallest) tallest = h;
  }
  if (!projectFloorPoints(vertN, vx, vy, base, px, py, headingC, headingS, view, 0, _sx, _sy, floorScale, (tallest + lift) * zoom)) return false;
  for (let v = 0; v < vertN; v++) _sy[v] -= (vh[base + v] + lift) * zoom;
  const triangles = (indexN / 3) | 0;
  for (let t = 0; t < triangles; t++) {
    const o = iAt + t * 3;
    const a = indices[o] | 0;
    const b = indices[o + 1] | 0;
    const d = indices[o + 2] | 0;
    if (a < 0 || b < 0 || d < 0 || a >= vertN || b >= vertN || d >= vertN) continue;
    seg.line(_sx[a], _sy[a], _sx[b], _sy[b]);
    seg.line(_sx[b], _sy[b], _sx[d], _sy[d]);
    seg.line(_sx[d], _sy[d], _sx[a], _sy[a]);
  }
  return true;
}

/**
 * A render's footprint: its outline on the floor, the same outline `raise` screen px up, and a line between each vertex's
 * two. The outline is in the frame's px around the sprite's anchor (y towards the camera), read as the shadow shaders do:
 * x times the sprite's x scale, y times its y scale (then floorScaleY, as any floor offset).
 * @param {number} px the sprite's anchor, world px
 * @param {ArrayLike<number>} poly x, y of each vertex
 * @param {number} n the vertex count
 */
export function pushFootprint(seg, view, px, py, scaleX, scaleY, poly, n, raise) {
  if (n < 3) return;
  const zoom = view[VIEW_ZOOM];
  const camX = view[VIEW_CAM_X];
  const camY = view[VIEW_CAM_Y];
  const floorY = (scaleY < 0 ? -scaleY : scaleY) * view[VIEW_FLOOR_SCALE_Y];
  const up = raise * zoom;
  let prevX = (px + poly[(n - 1) * 2] * scaleX - camX) * zoom;
  let prevY = (py + poly[(n - 1) * 2 + 1] * floorY - camY) * zoom;
  for (let k = 0; k < n; k++) {
    const x = (px + poly[k * 2] * scaleX - camX) * zoom;
    const y = (py + poly[k * 2 + 1] * floorY - camY) * zoom;
    seg.line(prevX, prevY, x, y);
    seg.line(prevX, prevY - up, x, y - up);
    seg.line(x, y, x, y - up);
    prevX = x;
    prevY = y;
  }
}

/**
 * A light: its reach as an ellipse on the floor, a stem from its floor point up to its elevation, and on a lamp that casts
 * shadows a diamond at the top.
 * @param {number} x its floor point, world px
 * @param {number} radius px of reach on the floor
 * @param {number} elevation px of height; a px rises heightScaleY on the screen
 */
export function pushLight(seg, view, x, y, radius, elevation, castsShadows) {
  const zoom = view[VIEW_ZOOM];
  const rise = elevation * view[VIEW_HEIGHT_SCALE_Y];
  pushEllipse(seg, view, x, y, radius, radius * view[VIEW_FLOOR_SCALE_Y], 0);
  const cx = (x - view[VIEW_CAM_X]) * zoom;
  const cy = (y - view[VIEW_CAM_Y]) * zoom;
  const topY = cy - rise * zoom;
  seg.line(cx, cy, cx, topY);
  if (!castsShadows) return;
  seg.line(cx - MARK_PX, topY, cx, topY - MARK_PX);
  seg.line(cx, topY - MARK_PX, cx + MARK_PX, topY);
  seg.line(cx + MARK_PX, topY, cx, topY + MARK_PX);
  seg.line(cx, topY + MARK_PX, cx - MARK_PX, topY);
}

/**
 * Transform.z: a cross on the floor under an entity and a stem up to where it is drawn, z px of height above it
 * (heightScaleY screen px each; a negative z goes down).
 */
export function pushHeight(seg, view, x, y, z) {
  const zoom = view[VIEW_ZOOM];
  const cx = (x - view[VIEW_CAM_X]) * zoom;
  const cy = (y - view[VIEW_CAM_Y]) * zoom;
  seg.line(cx, cy, cx, cy - z * view[VIEW_HEIGHT_SCALE_Y] * zoom);
  seg.line(cx - MARK_PX, cy - MARK_PX, cx + MARK_PX, cy + MARK_PX);
  seg.line(cx - MARK_PX, cy + MARK_PX, cx + MARK_PX, cy - MARK_PX);
}

/**
 * The sun's direction as a ray from the middle of the canvas, with an arrow head at the sun's end.
 * @param {number} dirX towards the sun, in floor space (towardsSunInFloor's x, y, z)
 * @param {number} length canvas px
 */
export function pushSunRay(seg, view, dirX, dirY, dirZ, length) {
  const x0 = view[VIEW_WIDTH] * 0.5;
  const y0 = view[VIEW_HEIGHT] * 0.5;
  const dx = dirX * length;
  const dy = (dirY * view[VIEW_FLOOR_SCALE_Y] - dirZ * view[VIEW_HEIGHT_SCALE_Y]) * length;
  const x1 = x0 + dx;
  const y1 = y0 + dy;
  seg.line(x0, y0, x1, y1);
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1e-3) return;
  // The head: two strokes back from the tip, each half its length off the ray's line.
  const ux = (dx / len) * ARROW_PX;
  const uy = (dy / len) * ARROW_PX;
  seg.line(x1, y1, x1 - ux - uy * 0.5, y1 - uy + ux * 0.5);
  seg.line(x1, y1, x1 - ux + uy * 0.5, y1 - uy - ux * 0.5);
}

/**
 * What pushCard reads of a sprite caster, in a Float64Array of CARD.FLOATS (a double on a hot path lives in a typed
 * array: the renderer fills it for each entity, the function reads it).
 */
export const CARD = Object.freeze({
  /** the sprite's anchor, world px */
  PX: 0, PY: 1,
  /** SpriteRenderer.scaleX and scaleY, signed */
  SCALE_X: 2, SCALE_Y: 3,
  ANCHOR_X: 4, ANCHOR_Y: 5,
  /** ShadowCaster.anchorOffsetX and Y: the foot moved off the anchor, a share of the picture */
  OFFSET_X: 6, OFFSET_Y: 7,
  /** ShadowCaster.heightMultiplier */
  HEIGHT: 8,
  /** ShadowCaster.baseRadius (0: the measured one) */
  BASE_RADIUS: 9,
  /** 1: the card stands along the object (ShadowCaster orient 'fixed') */
  FIXED: 10,
  /** the unit floor-space direction towards the light (0, 0 straight overhead), and across it (never mirrored) */
  TO_X: 11, TO_Y: 12, PERP_X: 13, PERP_Y: 14,
  FLOATS: 15,
});

/**
 * How far a frame's picture rises on the screen above the row it stands on, before the caster's heightScale: its rows
 * above the lowest opaque one, or above a render's contact row, where only the share of a row that is height rises (the
 * rest is depth the card leans back by).
 * @param {import('./world3dFrames.js').FrameInfo} frame
 * @param {number} absScaleY the sprite's y scale, as a size
 * @param {number} heightScaleY the camera's
 * @returns {number} screen px
 */
export function frameRaise(frame, absScaleY, heightScaleY) {
  if (frame.baseKind !== BASE_RENDER) return frame.trimH * absScaleY;
  let share = 1;
  if (frame.heightPerRow >= 0) {
    share = frame.heightPerRow * heightScaleY;
    if (share > 1) share = 1;
  }
  return (frame.contactRow - frame.trimY) * absScaleY * share;
}

/**
 * A sprite caster's card for one light: the standing quad across the light's direction on the card's foot, up to the
 * frame's height, and for a frame whose base is an ellipse the ellipse on the floor (in `ellipses`). Where the foot is
 * follows instancedSpriteShadow.vert.glsl's sun card: anchorY other than 1 stands it on the anchor's row, else on the
 * frame's lowest row; an ellipse base puts it on the ellipse's edge towards the light; a render's contact on its contact
 * row. Not followed: a render drawn for another camera than the scene's (its art floor) and the frame's turn.
 * @param {import('./world3dSegments.js').SegmentBuffer} seg the quad
 * @param {import('./world3dSegments.js').SegmentBuffer} ellipses the base
 * @param {import('./world3dFrames.js').FrameInfo} frame
 * @param {Float64Array} a CARD.FLOATS of them, filled
 */
export function pushCard(seg, ellipses, view, frame, a) {
  const floor = view[VIEW_FLOOR_SCALE_Y];
  const scaleX = a[CARD.SCALE_X];
  const scaleY = a[CARD.SCALE_Y];
  const absX = scaleX < 0 ? -scaleX : scaleX;
  const absY = scaleY < 0 ? -scaleY : scaleY;
  const anchorY = a[CARD.ANCHOR_Y];
  const sizeW = frame.sizeW;
  const sizeH = frame.sizeH;
  const fixed = a[CARD.FIXED] !== 0;
  const toX = a[CARD.TO_X];
  const toY = a[CARD.TO_Y];
  const bottom = frame.trimY + frame.trimH;
  const atAnchor = Math.abs(anchorY - 1) >= 1e-3 && frame.baseKind !== BASE_RENDER && !fixed;
  const footRow = atAnchor ? anchorY * sizeH : bottom;
  // The foot in floor space and the picture's column over it: the anchor's own, moved by the shadow's anchor offset.
  const footShiftX = a[CARD.OFFSET_X] * sizeW * scaleX;
  const footShiftY = a[CARD.OFFSET_Y] * sizeH * scaleY;
  let footCol = (a[CARD.ANCHOR_X] + a[CARD.OFFSET_X]) * sizeW;
  let footX = a[CARD.PX] + footShiftX;
  let footY = (a[CARD.PY] + (footRow - anchorY * sizeH) * scaleY + footShiftY) / floor;
  if (fixed) {
    footX = a[CARD.PX];
    footY = a[CARD.PY] / floor;
    footCol = a[CARD.ANCHOR_X] * sizeW;
  } else if (frame.baseKind === BASE_ELLIPSE) {
    const radiusX = frame.baseRx * absX;
    let rx = radiusX;
    let ry = (frame.baseRound ? frame.baseRx : 0.6 * frame.baseRx) * absY;
    const radius = a[CARD.BASE_RADIUS];
    if (radius > 0) {
      ry = radiusX > 1e-3 ? (ry * radius) / radiusX : frame.baseRound ? radius : 0.6 * radius;
      rx = radius;
    }
    if (!atAnchor) {
      footCol = frame.baseCx + a[CARD.OFFSET_X] * sizeW;
      footX = a[CARD.PX] + (footCol - a[CARD.ANCHOR_X] * sizeW) * scaleX;
      footY -= ry;
    }
    pushEllipse(ellipses, view, footX, footY * floor, rx, ry * floor, 0);
    const reach = Math.sqrt(rx * rx * toX * toX + ry * ry * toY * toY);
    footX += toX * reach;
    footY += toY * reach;
  } else if (frame.baseKind === BASE_RENDER) {
    const reach = (frame.contactRow - anchorY * sizeH) * absY;
    footX = a[CARD.PX] + toX * reach;
    footY = a[CARD.PY] / floor + toY * reach;
  }
  const left = (frame.trimX - footCol) * scaleX;
  const right = (frame.trimX + frame.trimW - footCol) * scaleX;
  const perpX = a[CARD.PERP_X];
  const perpY = a[CARD.PERP_Y];
  pushStandingQuad(
    seg, view,
    footX + left * perpX, (footY + left * perpY) * floor,
    footX + right * perpX, (footY + right * perpY) * floor,
    frameRaise(frame, absY, view[VIEW_HEIGHT_SCALE_Y]) * a[CARD.HEIGHT],
  );
}

/**
 * A lathe caster's lathe (DX-LATHE): its rings, a meridian every few segments and its axis, each point where the lathe
 * programs place it (latheShadowMap.js lathePoint, which they mirror): on the floor at its x, y (y times floorScaleY),
 * raised heightScaleY screen px a px of its height.
 * @param {import('./world3dSegments.js').SegmentBuffer} seg
 * @param {import('./world3dFrames.js').FrameInfo} frame the frame it casts, with its profile
 * @param {Float32Array} pose LATHE_POSE_FLOATS (latheShadowMap.js), filled by the renderer
 * @param {Float32Array} terms 1 / floorScaleY, heightScaleY
 * @returns {boolean} whether it drew (a frame with no profile, or a height scale of 0, casts nothing)
 */
export function pushLathe(seg, view, frame, pose, terms) {
  const profile = frame.lathe;
  if (profile.length < LATHE_PROFILE_FLOATS || !(profile[0] > 1.5)) return false;
  const rings = profile[0] | 0;
  const zoom = view[VIEW_ZOOM];
  const camX = view[VIEW_CAM_X];
  const camY = view[VIEW_CAM_Y];
  const floor = view[VIEW_FLOOR_SCALE_Y];
  const rise = view[VIEW_HEIGHT_SCALE_Y];
  const p = _latheAt;
  for (let k = 0; k < rings; k++) {
    for (let s = 0; s <= LATHE_SEGMENTS; s++) {
      if (!lathePoint(pose, profile, 0, frame.sizeW, frame.sizeH, k, LATHE_COS[s], LATHE_SIN[s], terms, p)) return false;
      const x = (p[0] - camX) * zoom;
      const y = (p[1] * floor - p[2] * rise - camY) * zoom;
      // _ringX[s - 1] is this ring's last point already; _ringX[s] is still the ring below's.
      if (s > 0) seg.line(_ringX[s - 1], _ringY[s - 1], x, y);
      if (k > 0 && s < LATHE_SEGMENTS && s % LATHE_MERIDIAN_STEP === 0) seg.line(_ringX[s], _ringY[s], x, y);
      _ringX[s] = x;
      _ringY[s] = y;
    }
  }
  lathePoint(pose, profile, 0, frame.sizeW, frame.sizeH, 0, 0, 0, terms, p);
  const bx = (p[0] - camX) * zoom;
  const by = (p[1] * floor - p[2] * rise - camY) * zoom;
  lathePoint(pose, profile, 0, frame.sizeW, frame.sizeH, rings - 1, 0, 0, terms, p);
  seg.line(bx, by, (p[0] - camX) * zoom, (p[1] * floor - p[2] * rise - camY) * zoom);
  return true;
}
