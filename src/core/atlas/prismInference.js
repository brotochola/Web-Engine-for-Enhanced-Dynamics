// DX-PRISM (item 3 of the world3d plan): an isometric sprite read as the prism it shows, at atlas build, so it casts and
// takes light as a solid with no numbers typed by hand. Nothing here draws: the result feeds the path a DX-SHADOW3D render
// already has (its height and normal maps on the atlas's twin page, its footprint in meta.footprints), and every pass that
// reads a render's maps and footprint (the sun's and the lamps' columns, the G-buffer, the debug view's solids) applies.
//
// What a picture drawn in the camera's projection gives:
// - its bottom contour B(x) (one past each column's lowest opaque row) is the front of its footprint, where its walls meet
//   the floor, from its lowest column (the front corner) out to the two columns where the floor ends (floorCorner): an
//   eave, a cornice or an awning juts out past the walls, and its column's bottom jumps up off the floor's line onto a
//   short run of opaque pixels, so it is drawn but not read as wall;
// - those two corner columns are vertical edges: their opaque rows, top to bottom, are the wall's height on the screen
//   (the smaller of the two, so a roof is never pushed above the art), H screen px, H / heightScaleY px of height;
// - the back edge is the front edge turned half a turn about the plan's centre (the midpoint of the two corners), as on a
//   box, a cylinder or any plan symmetric about its centre, unless the top contour T(x), H above where the roof's back
//   edge stands, lies nearer the front there (a notch seen from the top): a ridge, a chimney or a cornice that rises above
//   the walls cannot push the plan north.
// Seen front-on (N-571), a wall facing the camera, the silhouette is a rectangle: the columns that give the wall's height hold
// the roof's depth too, and nothing in the outline tells one from the other. When either side of the bottom contour, from
// the front corner out to its floor corner, is level or nearly so (LEVEL_DEGREES), nothing is inferred: the result says
// frontOn and the sheet's loader warns, naming the frame.
// Limits (the guide documents them): a pitched roof is cut flat at the eaves; an L-shaped plan fills its notch. A
// hand-made volume (setBox, addLevel, setHull) stays the exact tool.
//
// Load time only, a frame at a time: one row-major pass over the frame's alpha, a pass up each column from its bottom, the
// outline simplified, and (with maps) a pass writing the opaque pixels' heights and normals. The scratch arrays are this
// module's, grown to the widest frame and reused for every frame of every sheet; nothing is allocated per column or pixel.

import { FOOTPRINT_MAX_VERTICES } from '../../render/frameBase.js';
import { HEIGHT_MAX, HEIGHT_UNITS } from '../../render/spriteMaps.js';

/** A pixel is part of the picture when its alpha passes this: the base's and the twin page's opaque test (opaqueMask). */
const OPAQUE_ALPHA = 127;

/**
 * Douglas-Peucker keeps simplifying the outline while a sample lies farther than this from it (screen px): a 2:1 edge's
 * pixel steps are half a px off its line, so a box keeps its corners and drops its stairs.
 */
export const PRISM_TOLERANCE = 1;

/**
 * Walking out from the front corner, a column whose bottom rises more than this (screen px, plus twice the floor edge's
 * slope so far) above the last floor column's, onto an unbroken opaque run under OVERHANG_RUN_SHARE of the longest run of
 * the floor columns walked, is an overhang: the floor ended at the column before. A pilaster or a plinth that stands proud
 * of the wall rises off the line too, but on a whole wall's run. (The longest run, not the last column's: a wall's outer
 * columns are its outline, often half transparent, whose runs break.)
 */
const OVERHANG_RISE = 4;
const OVERHANG_RUN_SHARE = 0.5;

/**
 * A side of the bottom contour (the front corner out to a floor corner) is level when its floor edge turns less than this
 * from the screen's x axis: its rise is within LEVEL_SLACK px of what that angle gives over its columns. A 10 x 3 m house
 * (Node, 2026-12-12, the 2:1 camera and the barn's) read 1 to 3 degrees off front-on came out 69 to 86 % of its area and up
 * to 30 % too high; from 4 to 86 degrees, 85 to 101 % and within 14 %; 0 and 90 gave no prism or a wrong one (N-571,
 * FOOTPRINT_COLLIDER_PLAN.md).
 */
export const LEVEL_DEGREES = 3;
const LEVEL_SLOPE = Math.tan((LEVEL_DEGREES * Math.PI) / 180);
/** A level edge's raster: half a row, so one stair on a short side still reads level. */
const LEVEL_SLACK = 0.5;

// Each column's first opaque row and one past its last (-1: an empty column), the frame's own px.
let _top = new Int32Array(256);
let _bottom = new Int32Array(256);
// Each column's unbroken opaque run up from its bottom (rows).
let _run = new Int32Array(256);
// The outline's samples on the screen (frame px): the left corner, the front edge left to right, the right corner, the back
// edge right to left.
let _outX = new Float32Array(1024);
let _outY = new Float32Array(1024);
// Each column's wall normal as a normal map's three bytes.
let _wall = new Uint8Array(768);
// The outline's kept samples, in order (Douglas-Peucker's budget: the footprint texture's vertices).
const _kept = new Int32Array(FOOTPRINT_MAX_VERTICES);

/** Grows the scratch arrays for a frame `w` px wide. */
function growScratch(w) {
  if (_top.length >= w) return;
  const n = Math.max(w, _top.length * 2);
  _top = new Int32Array(n);
  _bottom = new Int32Array(n);
  _run = new Int32Array(n);
  _outX = new Float32Array(2 * n + 4);
  _outY = new Float32Array(2 * n + 4);
  _wall = new Uint8Array(3 * n);
}

/**
 * Twin buffers for a sheet's inferred maps, the same region of it as `pixels` (readImagePixels' shape: { data, x, y, width,
 * height }), all transparent: inferPrism writes each frame's heights and normals at the frame's own place. Each is a
 * region of pixels as cutPixels reads them, so the twin page's path takes them where it reads a sheet's map images. The
 * caller drops both once the twin page is painted (they hold no other reference).
 * @param {{ x: number, y: number, width: number, height: number }} pixels
 * @returns {{ heights: { data: Uint8ClampedArray, x: number, y: number, width: number, height: number },
 *   normals: { data: Uint8ClampedArray, x: number, y: number, width: number, height: number } }}
 */
export function prismMapsFor(pixels) {
  const { x, y, width, height } = pixels;
  return {
    heights: { data: new Uint8ClampedArray(width * height * 4), x, y, width, height },
    normals: { data: new Uint8ClampedArray(width * height * 4), x, y, width, height },
  };
}

/**
 * N-570: the floorScaleY of the camera a picture was drawn for, read from its footprint's front corner, taken to be square:
 * if its two floor edges fall a and b screen px a px of width (from the front corner out to the leftmost and the rightmost
 * corner), a square corner turned any way gives a * b = floorScaleY². The footprint is in floor px read with `floorScaleY`
 * (inferPrism's), so the reading does not depend on it. NaN when the plan has no front corner below both side corners (a
 * round plan reads something, a plan without a square corner a wrong number: it is a check, not a camera).
 * @param {Array<[number, number]>} footprint
 * @param {number} floorScaleY the floor its y is in
 * @returns {number}
 */
export function floorScaleFromCorner(footprint, floorScaleY) {
  const n = footprint.length;
  if (n < 3) return NaN;
  let frontY = -Infinity;
  let left = 0;
  let right = 0;
  for (let k = 0; k < n; k++) {
    const [x, y] = footprint[k];
    if (y * floorScaleY > frontY) frontY = y * floorScaleY;
    if (x < footprint[left][0]) left = k;
    if (x > footprint[right][0]) right = k;
  }
  // The front corner: the lowest vertices on the screen (a level run of the contour, within half a px), at their middle.
  let sum = 0;
  let count = 0;
  for (const [x, y] of footprint) {
    if (y * floorScaleY >= frontY - 0.5) {
      sum += x;
      count++;
    }
  }
  const frontX = sum / count;
  const [lx, ly] = footprint[left];
  const [rx, ry] = footprint[right];
  const a = (frontY - ly * floorScaleY) / (frontX - lx);
  const b = (frontY - ry * floorScaleY) / (rx - frontX);
  return a > 0 && b > 0 && frontX > lx && rx > frontX ? Math.sqrt(a * b) : NaN;
}

/**
 * The prism a frame of an isometric sheet shows: its footprint and height, and (with `maps`) its height and normal maps.
 * @param {{ data: Uint8ClampedArray|Uint8Array, x: number, y: number, width: number, height: number }} pixels the sheet's
 *   pixels the trim read (sourceFrames.js); outside them is transparent
 * @param {{ x: number, y: number, w: number, h: number }} frame the frame's untrimmed rectangle in the sheet
 * @param {{ x: number, y: number, width: number, height: number } | null} trim the frame's visible part, relative to it
 *   (frameScan.js scanFrames); null scans the whole frame
 * @param {{ anchorX: number, anchorY: number, floorScaleY: number, heightScaleY: number }} spec the anchor the entities
 *   draw the frame on (fractions of its untrimmed size: the footprint is around it, as readFootprint's) and the camera the
 *   art was drawn for (the sheet's artCamera, else the scene's)
 * @param {ReturnType<typeof prismMapsFor> | null} [maps] where the frame's maps go (the heightMap's 16 bits, R·256 + G in
 *   1/HEIGHT_UNITS px; the normalMap's RGB in the camera's space, y up), at its own place; null for none
 * @returns {{ footprint: Array<[number, number]>, height: number }
 *   | { footprint: null, height: number, frontOn: true } | null} the footprint in floor px around the anchor (y towards the
 *   camera, at most FOOTPRINT_MAX_VERTICES vertices) and the height (px of height); null when the frame shows no prism
 *   (empty, one column, no wall or no area); frontOn, with no footprint, height NaN and no maps written, when it is seen
 *   front-on (a side of its bottom contour level, LEVEL_DEGREES): its outline cannot tell the wall's height from the roof's
 *   depth
 */
export function inferPrism(pixels, frame, trim, spec, maps = null) {
  const w = frame.w | 0;
  const h = frame.h | 0;
  const g = spec.floorScaleY;
  const hs = spec.heightScaleY;
  if (w <= 1 || h <= 0 || !(g > 0) || !(hs > 0)) return null;
  growScratch(w);
  const top = _top;
  const bottom = _bottom;
  top.fill(-1, 0, w);
  bottom.fill(-1, 0, w);
  // The frame's origin in the read region, and the part of the scan that lies in it (outside it is transparent).
  const ox = frame.x - pixels.x;
  const oy = frame.y - pixels.y;
  const iw = pixels.width;
  const i0 = Math.max(trim ? trim.x : 0, -ox);
  const i1 = Math.min(trim ? trim.x + trim.width : w, iw - ox);
  const j0 = Math.max(trim ? trim.y : 0, -oy);
  const j1 = Math.min(trim ? trim.y + trim.height : h, pixels.height - oy);
  const data = pixels.data;
  for (let j = j0; j < j1; j++) {
    for (let i = i0, at = ((oy + j) * iw + ox + i0) * 4 + 3; i < i1; i++, at += 4) {
      if (data[at] > OPAQUE_ALPHA) {
        if (top[i] < 0) top[i] = j;
        bottom[i] = j + 1;
      }
    }
  }
  // The outer columns, and the front corner: the lowest column (the first of a level run).
  let left = -1;
  let right = -1;
  let front = -1;
  for (let i = i0; i < i1; i++) {
    if (top[i] < 0) continue;
    if (left < 0) left = i;
    right = i;
    if (front < 0 || bottom[i] > bottom[front]) front = i;
  }
  if (left < 0 || right <= left) return null;
  const run = _run;
  for (let i = left; i <= right; i++) {
    let r = 0;
    if (top[i] >= 0) {
      for (let j = bottom[i] - 1, at = ((oy + j) * iw + ox + i) * 4 + 3; j >= j0 && data[at] > OPAQUE_ALPHA; j--, at -= iw * 4) r++;
    }
    run[i] = r;
  }
  const cornerL = floorCorner(front, left, -1);
  const cornerR = floorCorner(front, right, 1);
  if (cornerR <= cornerL) return null;
  const wallRows = Math.min(bottom[cornerL] - top[cornerL], bottom[cornerR] - top[cornerR]);
  if (wallRows < 1) return null;
  // Front-on (N-571): a side of the bottom contour level, or no side at all (the front corner is a floor corner). A strip a
  // row high stays no prism.
  if (wallRows > 1 && (levelSide(front, cornerL, g) || levelSide(front, cornerR, g))) return { footprint: null, height: NaN, frontOn: true };
  // The back edge's column i is the front's column turn - i turned about the corners' midpoint (both lie between the corners,
  // where no column is empty), unless the top contour lies nearer the front there.
  const turn = cornerL + cornerR;
  const backSum = bottom[cornerL] + bottom[cornerR];

  // The outline on the screen: the corners at the corner columns' outer edges, where the front and back edges meet on the
  // floor; the front edge left to right, the back edge right to left.
  const outX = _outX;
  const outY = _outY;
  let n = 0;
  outX[n] = cornerL;
  outY[n++] = bottom[cornerL];
  for (let i = cornerL; i <= cornerR; i++) {
    outX[n] = i + 0.5;
    outY[n++] = bottom[i];
  }
  const split = n;
  outX[n] = cornerR + 1;
  outY[n++] = bottom[cornerR];
  for (let i = cornerR; i >= cornerL; i--) {
    outX[n] = i + 0.5;
    outY[n++] = Math.min(Math.max(top[i] + wallRows, backSum - bottom[turn - i]), bottom[i]);
  }
  const kept = simplifyOutline(n, split, FOOTPRINT_MAX_VERTICES, PRISM_TOLERANCE);

  // Twice its area on the screen (shoelace): a frame whose outline encloses under a px shows no prism.
  let area2 = 0;
  for (let k = 0; k < kept; k++) {
    const p = _kept[k];
    const q = _kept[k + 1 < kept ? k + 1 : 0];
    area2 += outX[p] * outY[q] - outX[q] * outY[p];
  }
  if (kept < 3 || Math.abs(area2) < 2) return null;
  // On the floor around the anchor: x from its column, y from its row over the floor's scale (towards the camera).
  const ax = spec.anchorX * w;
  const ay = spec.anchorY * h;
  const footprint = [];
  for (let k = 0; k < kept; k++) footprint.push([outX[_kept[k]] - ax, (outY[_kept[k]] - ay) / g]);
  if (maps !== null) writePrismMaps(frame, j0, j1, left, right, cornerL, cornerR, wallRows, split, g, hs, pixels, maps);
  return { footprint, height: wallRows / hs };
}

/** Whether the bottom contour from the front corner to `corner` is level or nearly so (LEVEL_DEGREES), or has no columns. */
function levelSide(front, corner, g) {
  const run = Math.abs(corner - front);
  return _bottom[front] - _bottom[corner] <= LEVEL_SLACK + LEVEL_SLOPE * g * run;
}

/**
 * The last floor column walking out from the front corner towards `end` (step 1 or -1): the walk stops at an empty column,
 * or at an overhang (OVERHANG_RISE): a column whose bottom rises off the floor's line onto a short opaque run.
 */
function floorCorner(front, end, step) {
  const bottom = _bottom;
  const run = _run;
  let corner = front;
  let longest = run[front];
  for (let i = front + step; i !== end + step; i += step) {
    if (bottom[i] < 0) break;
    const slope = (bottom[front] - bottom[corner]) / Math.max(1, Math.abs(corner - front));
    if (bottom[corner] - bottom[i] > OVERHANG_RISE + 2 * slope && run[i] < OVERHANG_RUN_SHARE * longest) break;
    corner = i;
    if (run[i] > longest) longest = run[i];
  }
  return corner;
}

/**
 * Douglas-Peucker on the closed outline (_outX, _outY: n samples, the front edge from 0 to `split`), top-down with a budget:
 * from its two corners, the sample farthest from the kept outline joins it until none lies past `tolerance` or
 * `maxVertices` are kept. Leaves the kept samples' indices in order in _kept; returns how many.
 */
function simplifyOutline(n, split, maxVertices, tolerance) {
  const outX = _outX;
  const outY = _outY;
  const limit = tolerance * tolerance;
  _kept[0] = 0;
  _kept[1] = split;
  let m = 2;
  while (m < maxVertices) {
    let best = -1;
    let bestSlot = -1;
    let bestD = limit;
    for (let s = 0; s < m; s++) {
      const a = _kept[s];
      // The last stretch closes the outline back to sample 0.
      const b = s + 1 < m ? _kept[s + 1] : n;
      const bi = b < n ? b : 0;
      const ax = outX[a];
      const ay = outY[a];
      const dx = outX[bi] - ax;
      const dy = outY[bi] - ay;
      const len2 = dx * dx + dy * dy;
      for (let p = a + 1; p < b; p++) {
        const px = outX[p] - ax;
        const py = outY[p] - ay;
        let t = len2 > 0 ? (px * dx + py * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = px - t * dx;
        const ey = py - t * dy;
        const d = ex * ex + ey * ey;
        if (d > bestD) {
          bestD = d;
          best = p;
          bestSlot = s + 1;
        }
      }
    }
    if (best < 0) break;
    for (let s = m; s > bestSlot; s--) _kept[s] = _kept[s - 1];
    _kept[bestSlot] = best;
    m++;
  }
  return m;
}

/** A unit normal's normal map bytes (spriteMaps.js readNormals' encoding: [-1, 1] over 0..255) at `at`. */
function putNormal(out, at, x, y, z) {
  out[at] = Math.round((x + 1) * 127.5);
  out[at + 1] = Math.round((y + 1) * 127.5);
  out[at + 2] = Math.round((z + 1) * 127.5);
}

/**
 * The frame's maps into `maps` at its place: each opaque pixel's height, min(H, B(x) - y) / heightScaleY (its walls rising
 * from the floor, its roof flat), and its normal in the camera's space (x right, y up, z out of the screen, as a sheet's
 * normal map): the roof faces up, a wall out from the simplified footprint's front edge under its column. A floor normal
 * (fx, fy towards the camera, fz up) is (fx, fz·c - fy·s, fy·c + fz·s) there, s and c the camera's pitch's sine and cosine
 * (floorScaleY and heightScaleY over their length): faceMap.frag.glsl turns it back the same way. An overhang's columns, out
 * past the corners, take the nearer corner's floor and wall.
 */
function writePrismMaps(frame, j0, j1, left, right, cornerL, cornerR, wallRows, split, g, hs, pixels, maps) {
  const len = Math.sqrt(g * g + hs * hs);
  const s = g / len;
  const c = hs / len;
  const outX = _outX;
  const outY = _outY;
  const wall = _wall;
  // Each column's wall faces out from the kept outline's front edge over it (its kept samples from 0 to the right corner,
  // `split`, left to right: dX > 0, so (-dY, dX) on the floor points towards the camera).
  let k = 0;
  for (let i = cornerL; i <= cornerR; i++) {
    const x = i + 0.5;
    while (_kept[k + 1] !== split && outX[_kept[k + 1]] < x) k++;
    const a = _kept[k];
    const b = _kept[k + 1];
    const dX = outX[b] - outX[a];
    const dY = (outY[b] - outY[a]) / g;
    const l = Math.sqrt(dX * dX + dY * dY) || 1;
    const fy = dX / l;
    putNormal(wall, i * 3, -dY / l, -fy * s, fy * c);
  }
  const heights = maps.heights.data;
  const normals = maps.normals.data;
  const mw = maps.heights.width;
  const mh = maps.heights.height;
  const mx = frame.x - maps.heights.x;
  const my = frame.y - maps.heights.y;
  const data = pixels.data;
  const iw = pixels.width;
  const ox = frame.x - pixels.x;
  const oy = frame.y - pixels.y;
  const bottom = _bottom;
  // The roof's height and normal bytes, once: the floor's up.
  const roofZ = Math.round(Math.min(wallRows / hs, HEIGHT_MAX) * HEIGHT_UNITS);
  const roofNy = Math.round((c + 1) * 127.5);
  const roofNz = Math.round((s + 1) * 127.5);
  for (let j = j0; j < j1; j++) {
    const ty = my + j;
    if (ty < 0 || ty >= mh) continue;
    for (let i = left, at = ((oy + j) * iw + ox + left) * 4 + 3; i <= right; i++, at += 4) {
      const tx = mx + i;
      if (data[at] <= OPAQUE_ALPHA || tx < 0 || tx >= mw) continue;
      const to = (ty * mw + tx) * 4;
      const col = i < cornerL ? cornerL : i > cornerR ? cornerR : i;
      const rows = bottom[col] - (j + 0.5);
      if (rows >= wallRows) {
        heights[to] = roofZ >> 8;
        heights[to + 1] = roofZ & 255;
        normals[to] = 128;
        normals[to + 1] = roofNy;
        normals[to + 2] = roofNz;
      } else {
        const z = Math.round(Math.min(Math.max(rows, 0) / hs, HEIGHT_MAX) * HEIGHT_UNITS);
        heights[to] = z >> 8;
        heights[to + 1] = z & 255;
        normals[to] = wall[col * 3];
        normals[to + 1] = wall[col * 3 + 1];
        normals[to + 2] = wall[col * 3 + 2];
      }
      heights[to + 3] = 255;
      normals[to + 3] = 255;
    }
  }
}
