// DX-PRISM: an isometric sprite read as the prism it shows (src/core/atlas/prismInference.js), on pictures drawn here from
// known solids: each solid's corners projected as the camera draws them (x along the screen, a floor px of depth
// floorScaleY px down, a px of height heightScaleY px up) and every pixel whose centre the silhouette covers made opaque.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { LEVEL_DEGREES, PRISM_TOLERANCE, inferPrism, prismMapsFor } from '../../src/core/atlas/prismInference.js';
import { FOOTPRINT_MAX_VERTICES, readFootprint } from '../../src/render/frameBase.js';
import { footprintNorthY } from '../reference/shaderReads.mjs';
import { HEIGHT_UNITS, readHeights, readNormals } from '../../src/render/spriteMaps.js';

const CAM = { floorScaleY: 0.5, heightScaleY: 0.75 };
const SPEC = { anchorX: 0.5, anchorY: 1, ...CAM };

/** A transparent region of a sheet, readImagePixels' shape. */
const region = (width, height, x = 0, y = 0) => ({ data: new Uint8ClampedArray(width * height * 4), x, y, width, height });

/** The convex hull of 2D points (Andrew's monotone chain), counter-clockwise on the screen's y-down axes. */
function hull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (const q of p.slice().reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Whether (x, y) lies inside a polygon (even-odd). */
function inside(poly, x, y) {
  let hit = false;
  for (let k = 0, l = poly.length - 1; k < poly.length; l = k++) {
    const [ax, ay] = poly[k];
    const [bx, by] = poly[l];
    if ((ay > y) !== (by > y) && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) hit = !hit;
  }
  return hit;
}

/**
 * Draws a convex solid into `pixels`: its floor polygon (floor px around the anchor, y towards the camera) raised to
 * `height` px, plus any extra 3D points (a roof's ridge), the anchor at screen (ax, ay) of the sheet.
 */
function drawSolid(pixels, floor, height, ax, ay, extra = []) {
  const pts = [];
  for (const [x, y] of floor) {
    pts.push([ax + x, ay + y * CAM.floorScaleY]);
    pts.push([ax + x, ay + y * CAM.floorScaleY - height * CAM.heightScaleY]);
  }
  for (const [x, y, z] of extra) pts.push([ax + x, ay + y * CAM.floorScaleY - z * CAM.heightScaleY]);
  const outline = hull(pts);
  for (let j = 0; j < pixels.height; j++) {
    for (let i = 0; i < pixels.width; i++) {
      if (inside(outline, pixels.x + i + 0.5, pixels.y + j + 0.5)) pixels.data[(j * pixels.width + i) * 4 + 3] = 255;
    }
  }
}

/** The distance from (x, y) to a closed polygon's boundary. */
function toOutline(poly, x, y) {
  let best = Infinity;
  for (let k = 0; k < poly.length; k++) {
    const [ax, ay] = poly[k];
    const [bx, by] = poly[(k + 1) % poly.length];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.sqrt((ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2));
  }
  return best;
}

/** Every corner of `truth` has an inferred vertex near it, and every inferred vertex lies near the true outline. */
function assertFootprint(found, truth, tolerance) {
  assert.ok(found.length >= 3 && found.length <= FOOTPRINT_MAX_VERTICES, `${found.length} vertices`);
  for (const [x, y] of truth) {
    const near = Math.min(...found.map(([fx, fy]) => Math.sqrt((fx - x) ** 2 + (fy - y) ** 2)));
    assert.ok(near <= tolerance, `corner (${x}, ${y}) is ${near.toFixed(2)} px from the nearest inferred vertex`);
  }
  for (const [x, y] of found) {
    const d = toOutline(truth, x, y);
    assert.ok(d <= tolerance, `inferred (${x.toFixed(1)}, ${y.toFixed(1)}) is ${d.toFixed(2)} px off the true outline`);
  }
}

/** The camera's normal (y up) of a floor normal (y towards the camera, z up), faceMap.frag.glsl's turn backwards. */
function cameraNormal(fx, fy, fz) {
  const len = Math.sqrt(CAM.floorScaleY ** 2 + CAM.heightScaleY ** 2);
  const s = CAM.floorScaleY / len;
  const c = CAM.heightScaleY / len;
  return [fx, fz * c - fy * s, fy * c + fz * s];
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// A square floor plan turned 45 degrees (a diamond on the floor, 2:1 on the screen), its front corner on the anchor at the
// frame's bottom centre: 40 px from the centre to each corner, 32 px high (24 screen rows of wall).
const A = 40;
const Z = 32;
const DIAMOND = [[-A, -A], [0, 0], [A, -A], [0, -2 * A]];
const W = 96;
const H = 72;

function diamondFrame() {
  const pixels = region(W, H);
  drawSolid(pixels, DIAMOND, Z, W / 2, H);
  return pixels;
}

test('an isometric box gives its footprint around the anchor, its height, and few vertices', () => {
  const pixels = diamondFrame();
  const prism = inferPrism(pixels, { x: 0, y: 0, w: W, h: H }, null, SPEC);
  assert.ok(prism !== null);
  // The wall's 24 rows, read at the outer columns to a row.
  assert.ok(Math.abs(prism.height - Z) <= 1.5 / CAM.heightScaleY, `height ${prism.height}`);
  // A floor px of depth is two screen rows here: a row's step is two px of y.
  assertFootprint(prism.footprint, DIAMOND, 2.5);
  assert.ok(prism.footprint.length <= 8, `a box keeps its corners and drops its stairs (${prism.footprint.length})`);
  // It is a footprint as a sheet's json gives it, and the columns' sweep ends at its north corner over the anchor.
  assert.deepEqual(readFootprint(prism.footprint), prism.footprint);
  assert.ok(Math.abs(footprintNorthY(prism.footprint, 0) + 2 * A) <= 2.5);
  assert.ok(Math.abs(footprintNorthY(prism.footprint, -A / 2) + 1.5 * A) <= 2.5);
});

test('a longer box turned the other way: each side of its plan where it is', () => {
  // 50 px along one diagonal, 20 along the other.
  const plan = [[-20, -20], [0, 0], [50, -50], [30, -70]];
  const pixels = region(90, 80);
  drawSolid(pixels, plan, 24, 30, 80);
  const prism = inferPrism(pixels, { x: 0, y: 0, w: 90, h: 80 }, null, { ...SPEC, anchorX: 30 / 90 });
  assert.ok(prism !== null);
  assert.ok(Math.abs(prism.height - 24) <= 1.5 / CAM.heightScaleY);
  assertFootprint(prism.footprint, plan, 2.5);
});

test('the maps: the roof flat at the wall\'s height facing up, each wall rising from the floor and facing out', () => {
  const pixels = diamondFrame();
  const maps = prismMapsFor(pixels);
  const prism = inferPrism(pixels, { x: 0, y: 0, w: W, h: H }, null, SPEC, maps);
  const heights = readHeights(maps.heights.data, W, H);
  const normals = readNormals(maps.normals.data, W, H);
  const at = (sx, sy) => Math.floor(sy) * W + Math.floor(sx);
  // The screen point of a floor point (x, y) at height z.
  const screen = (x, y, z) => [W / 2 + x, H + y * CAM.floorScaleY - z * CAM.heightScaleY];
  const normalAt = (p) => [normals[p * 3], normals[p * 3 + 1], normals[p * 3 + 2]];
  // The roof's middle.
  const roof = at(...screen(0, -A, Z));
  assert.ok(Math.abs(heights[roof] - prism.height) < 1 / HEIGHT_UNITS, 'the roof is the wall\'s height');
  assert.ok(dot(normalAt(roof), cameraNormal(0, 0, 1)) > 0.999);
  // The middle of the south-west wall and of the south-east one, half way up.
  const sw = at(...screen(-A / 2, -A / 2, Z / 2));
  const se = at(...screen(A / 2, -A / 2, Z / 2));
  for (const p of [sw, se]) assert.ok(Math.abs(heights[p] - Z / 2) <= 1.5 / CAM.heightScaleY, `wall height ${heights[p]}`);
  assert.ok(dot(normalAt(sw), cameraNormal(-Math.SQRT1_2, Math.SQRT1_2, 0)) > 0.99, `${normalAt(sw)}`);
  assert.ok(dot(normalAt(se), cameraNormal(Math.SQRT1_2, Math.SQRT1_2, 0)) > 0.99, `${normalAt(se)}`);
  // A wall pixel just over the floor is near 0; the pixels outside the picture are left with no map.
  const foot = at(W / 2 - A / 2, screen(-A / 2, -A / 2, 0)[1] - 1);
  assert.ok(heights[foot] < 2 / CAM.heightScaleY);
  assert.equal(maps.heights.data[3], 0);
  assert.equal(maps.normals.data[3], 0);
});

test('a frame on a sheet: the scan reads the frame\'s rectangle of the region, the maps go to its own place', () => {
  // Two frames side by side in a region read from (10, 5) of the sheet; the box is in the second.
  const sheet = region(2 * W, H, 10, 5);
  const frame = { x: 10 + W, y: 5, w: W, h: H };
  drawSolid(sheet, DIAMOND, Z, frame.x + W / 2, frame.y + H);
  const maps = prismMapsFor(sheet);
  const prism = inferPrism(sheet, frame, null, SPEC, maps);
  const alone = inferPrism(diamondFrame(), { x: 0, y: 0, w: W, h: H }, null, SPEC);
  assert.deepEqual(prism, alone);
  // The first frame's half of the twins is untouched; the second's holds the box's heights where its pixels are.
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) assert.equal(maps.heights.data[(j * 2 * W + i) * 4 + 3], 0);
  }
  const own = region(W, H);
  inferPrism(diamondFrame(), { x: 0, y: 0, w: W, h: H }, null, SPEC, { heights: own, normals: region(W, H) });
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const a = (j * 2 * W + W + i) * 4;
      const b = (j * W + i) * 4;
      assert.deepEqual([maps.heights.data[a], maps.heights.data[a + 1]], [own.data[b], own.data[b + 1]]);
    }
  }
});

test('a trim scans only the visible part, with the same result; the scratch keeps nothing from a wider frame', () => {
  const pixels = diamondFrame();
  const frame = { x: 0, y: 0, w: W, h: H };
  const whole = inferPrism(pixels, frame, null, SPEC);
  // The box's bounding rectangle (a trim as getTrimBoundsInPixels gives it).
  assert.deepEqual(inferPrism(pixels, frame, { x: 8, y: 8, width: 80, height: 64 }, SPEC), whole);
  const wide = region(400, 120);
  drawSolid(wide, [[-150, -150], [0, 0], [150, -150], [0, -300]], 40, 200, 120);
  assert.ok(inferPrism(wide, { x: 0, y: 0, w: 400, h: 120 }, null, SPEC) !== null);
  assert.deepEqual(inferPrism(pixels, frame, null, SPEC), whole);
});

test('no prism: an empty frame, one column, a picture with no area', () => {
  const frame = { x: 0, y: 0, w: 16, h: 16 };
  assert.equal(inferPrism(region(16, 16), frame, null, SPEC), null);
  const column = region(16, 16);
  for (let j = 2; j < 14; j++) column.data[(j * 16 + 7) * 4 + 3] = 255;
  assert.equal(inferPrism(column, frame, null, SPEC), null);
  // A row of pixels: one row of wall, a line on the floor.
  const line = region(16, 16);
  for (let i = 2; i < 14; i++) line.data[(15 * 16 + i) * 4 + 3] = 255;
  assert.equal(inferPrism(line, frame, null, SPEC), null);
  // Faint pixels (alpha 127 or less) are not the picture.
  const faint = diamondFrame();
  for (let p = 3; p < faint.data.length; p += 4) faint.data[p] = faint.data[p] ? 100 : 0;
  assert.equal(inferPrism(faint, { x: 0, y: 0, w: W, h: H }, null, SPEC), null);
  assert.ok(PRISM_TOLERANCE > 0);
});

test('limit (documented): an L keeps the arm its front edge draws, the back edge turned from it', () => {
  // The corner on the west, one arm to the north-east, the other to the south-east: the front edge is the south-east arm's,
  // and the back edge, that edge turned about the plan's centre, is that arm's back too; the north-east arm rises behind
  // it as roof would, so it is drawn but not cast. Nothing outside the arms is taken.
  const arm = (dx, dy) => [[-60, -40], [-60 + 70 * dx, -40 + 70 * dy], [-60 + 70 * dx + 20 * dy, -40 + 70 * dy - 20 * dx],
    [-60 + 20 * dy, -40 - 20 * dx]];
  const r = Math.SQRT1_2;
  const ne = arm(r, -r);
  const se = arm(r, r);
  const pixels = region(120, 110);
  drawSolid(pixels, ne, 20, 60, 100);
  drawSolid(pixels, se, 20, 60, 100);
  const prism = inferPrism(pixels, { x: 0, y: 0, w: 120, h: 110 }, null, { ...SPEC, anchorX: 0.5, anchorY: 100 / 110 });
  assert.ok(prism !== null);
  assert.ok(Math.abs(prism.height - 20) <= 1.5 / CAM.heightScaleY);
  assertFootprint(prism.footprint, se, 2.5);
  const notch = [-60 + 45, -40];
  assert.ok(!inside(ne, ...notch) && !inside(se, ...notch));
  assert.ok(!inside(prism.footprint, ...notch), 'the notch stays out');
});

test('limit (documented): a pitched roof is cut flat at the eaves, and its ridge leaves the back edge where the walls\' is', () => {
  // The diamond's walls 24 px high, a ridge from its south corner to its north one 16 px over them.
  const eaves = 24;
  const rise = 16;
  const pixels = region(W, 84);
  drawSolid(pixels, DIAMOND, eaves, W / 2, 84, [[0, 0, eaves + rise], [0, -2 * A, eaves + rise]]);
  const prism = inferPrism(pixels, { x: 0, y: 0, w: W, h: 84 }, null, SPEC);
  assert.ok(Math.abs(prism.height - eaves) <= 1.5 / CAM.heightScaleY, `the eaves' height, not the ridge's (${prism.height})`);
  assertFootprint(prism.footprint, DIAMOND, 2.5);
});

/** A slab: a floor polygon (around the anchor) from `bottom` to `top` px of height, as drawSolid draws a solid. */
function drawSlab(pixels, floor, bottom, top, ax, ay) {
  const pts = [];
  for (const [x, y] of floor) {
    pts.push([ax + x, ay + y * CAM.floorScaleY - bottom * CAM.heightScaleY]);
    pts.push([ax + x, ay + y * CAM.floorScaleY - top * CAM.heightScaleY]);
  }
  const outline = hull(pts);
  for (let j = 0; j < pixels.height; j++) {
    for (let i = 0; i < pixels.width; i++) {
      if (inside(outline, pixels.x + i + 0.5, pixels.y + j + 0.5)) pixels.data[(j * pixels.width + i) * 4 + 3] = 255;
    }
  }
}

test('overhangs are drawn, not read as walls: a cornice wider than the walls, an awning, a plinth proud of the corner', () => {
  // The diamond's walls 32 px high under a cornice 6 px wider each way (its top 4 px), an awning jutting 14 px out of the
  // south-west wall halfway up, and a plinth 4 px proud of the south corner, 3 px high: the walls' footprint and height.
  const pixels = region(W + 40, H + 20);
  const ax = (W + 40) / 2;
  const ay = H + 10;
  drawSolid(pixels, DIAMOND, Z, ax, ay);
  const c = A + 6;
  drawSlab(pixels, [[-c, -A], [0, 6], [c, -A], [0, -2 * A - 6]], Z - 4, Z, ax, ay);
  drawSlab(pixels, [[-A - 14, -A - 4], [-A + 6, -A - 4 + 20], [-A + 10, -A + 16], [-A - 10, -A - 8]], 14, 17, ax, ay);
  drawSolid(pixels, [[-6, -4], [0, 4], [6, -4], [0, -10]], 3, ax, ay);
  const prism = inferPrism(pixels, { x: 0, y: 0, w: W + 40, h: H + 20 }, null, { ...SPEC, anchorX: 0.5, anchorY: ay / (H + 20) });
  assert.ok(prism !== null);
  // The walls' height, plus at most the cornice's top seen over the corner column (6 floor px further back).
  const corniceTop = (6 * CAM.floorScaleY) / CAM.heightScaleY;
  assert.ok(prism.height >= Z - 1 && prism.height <= Z + corniceTop + 1.5 / CAM.heightScaleY, `the walls' height (${prism.height})`);
  // The corners where they are (the plinth is a step in the front edge at the south corner, within its tolerance).
  for (const [x, y] of [[-A, -A], [A, -A], [0, -2 * A]]) {
    const near = Math.min(...prism.footprint.map(([fx, fy]) => Math.sqrt((fx - x) ** 2 + (fy - y) ** 2)));
    assert.ok(near <= 3, `corner (${x}, ${y}) is ${near.toFixed(2)} px from the nearest inferred vertex`);
  }
  for (const [x, y] of prism.footprint) assert.ok(toOutline(DIAMOND, x, y) <= 9, `(${x.toFixed(1)}, ${y.toFixed(1)}) near the walls`);
});

// The hook (sourceFrames.js prismSheet): a spritesheet entry with isometricPrism: true is read at atlas build, its maps made
// there and taken as a sheet's own (the twin page), its frames' footprints and contacts in the atlas json, as a render's.
async function buildPrismSheet(entry, options, pixels = diamondFrame()) {
  const { MemImage, memPng, packByName, withFetch, withMemCanvas } = await import('./startupAtlasFixtures.mjs');
  for (let p = 0; p < W * H; p++) if (pixels.data[p * 4 + 3] !== 0) pixels.data.fill(200, p * 4, p * 4 + 3);
  const { width, height } = pixels;
  const image = new MemImage(width, height, pixels.data);
  const json = { frames: { box: { frame: { x: 0, y: 0, w: width, h: height } } }, animations: { box: ['box'] } };
  const files = { '/iso.json': JSON.stringify(json), '/iso.png': memPng(image) };
  const assets = { spritesheets: { iso: { json: '/iso.json', png: '/iso.png', ...entry } } };
  const opts = { maxAtlasWidth: 512, maxAtlasHeight: 512, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0, ...options };
  return withMemCanvas(() => withFetch(files, () => packByName(assets, opts)));
}

test('an isometric sheet in the atlas: its frame gets the inferred footprint, a contact to stand on, and maps on the twin page', async () => {
  const packed = await buildPrismSheet({ isometricPrism: true }, { sceneFloorScaleY: CAM.floorScaleY, sceneHeightScaleY: CAM.heightScaleY });
  const frame = packed.json.frames.iso_box;
  assert.ok(Array.isArray(frame.footprint), 'a footprint in the json');
  assertFootprint(frame.footprint, DIAMOND, 2.5);
  assert.ok(frame.base.contact >= 0, 'it stands on its contact, as a render');
  assert.ok(packed.mapsTexels !== null && packed.json.meta.mapsSize.w > 0, 'the twin page holds its maps');
  const plain = await buildPrismSheet({}, { sceneFloorScaleY: CAM.floorScaleY, sceneHeightScaleY: CAM.heightScaleY });
  assert.equal(plain.json.frames.iso_box.footprint, undefined, 'without the option, a picture as before');
  assert.equal(plain.mapsTexels, null);
});

test('isometricPrism without a camera that shows height warns and leaves the sheet a picture', async () => {
  const seen = [];
  const warn = console.warn;
  console.warn = (m) => seen.push(String(m));
  try {
    const packed = await buildPrismSheet({ isometricPrism: true }, {});
    assert.equal(packed.json.frames.iso_box.footprint, undefined);
    const drawn = await buildPrismSheet({ isometricPrism: true, artCamera: { floorScaleY: CAM.floorScaleY, heightScaleY: CAM.heightScaleY } }, {});
    assert.ok(Array.isArray(drawn.json.frames.iso_box.footprint), 'its artCamera is enough');
  } finally {
    console.warn = warn;
  }
  assert.equal(seen.filter((m) => m.includes('isometricPrism needs a camera')).length, 1);
});

// N-571: a building seen front-on. A house of 10 x 3 m at 30 px a metre, walls of 3 m, turned `deg` degrees from the long
// wall facing the camera, its plan's centre on the anchor; (fx, fy) shifts it off the pixel grid.
const HOUSE_W = 340;
const HOUSE_H = 300;
function house(deg, fx = 0, fy = 0) {
  const t = (deg * Math.PI) / 180;
  const plan = [[-150, -45], [150, -45], [150, 45], [-150, 45]].map(([x, y]) => [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t)]);
  const pixels = region(HOUSE_W, HOUSE_H);
  const ax = HOUSE_W / 2 + fx;
  const ay = 200 + fy;
  drawSolid(pixels, plan, 90, ax, ay);
  return { pixels, plan, frame: { x: 0, y: 0, w: HOUSE_W, h: HOUSE_H }, spec: { ...SPEC, anchorX: ax / HOUSE_W, anchorY: ay / HOUSE_H } };
}

const areaOf = (poly) => Math.abs(poly.reduce((a, [x, y], k) => {
  const [u, v] = poly[(k + 1) % poly.length];
  return a + x * v - u * y;
}, 0)) / 2;

test('front-on (N-571): a wall facing the camera, or within LEVEL_DEGREES of it, gives no prism and says so, its maps left empty', () => {
  for (const deg of [0, 1, 2, 3, 87, 88, 89, 90]) {
    for (const [fx, fy] of [[0, 0], [0.3, 0.4], [0.7, 0.2]]) {
      const { pixels, frame, spec } = house(deg, fx, fy);
      const maps = prismMapsFor(pixels);
      const prism = inferPrism(pixels, frame, null, spec, maps);
      assert.ok(prism !== null && prism.frontOn === true, `${deg}° (${fx}, ${fy}): ${JSON.stringify(prism)}`);
      assert.equal(prism.footprint, null);
      assert.ok(Number.isNaN(prism.height));
      assert.ok(maps.heights.data.every((v) => v === 0) && maps.normals.data.every((v) => v === 0), `${deg}°: no maps`);
    }
  }
  assert.equal(LEVEL_DEGREES, 3);
});

test('front-on (N-571): the same house turned 4 to 86 degrees still reads its plan and walls', () => {
  for (const deg of [4, 5, 10, 30, 45, 60, 75, 85, 86]) {
    for (const [fx, fy] of [[0, 0], [0.3, 0.4], [0.7, 0.2]]) {
      const { pixels, plan, frame, spec } = house(deg, fx, fy);
      const prism = inferPrism(pixels, frame, null, spec);
      assert.ok(prism !== null && prism.frontOn === undefined, `${deg}° (${fx}, ${fy}) shows a prism`);
      const share = areaOf(prism.footprint) / areaOf(plan);
      assert.ok(share > 0.8 && share < 1.05, `${deg}° (${fx}, ${fy}): ${(share * 100).toFixed(0)} % of the plan`);
      assert.ok(Math.abs(prism.height - 90) < 0.15 * 90, `${deg}° (${fx}, ${fy}): ${prism.height.toFixed(1)} px high`);
    }
  }
});

test('front-on (N-571): an angled picture reads bit for bit what it read before the check (goldens from before it)', () => {
  // The diamond and the longer box above, inferred by the code before N-571 (2026-12-12).
  assert.deepEqual(inferPrism(diamondFrame(), { x: 0, y: 0, w: W, h: H }, null, SPEC),
    { footprint: [[-40, -40], [-0.5, 0], [40, -40], [0.5, -80]], height: 32 });
  const longer = region(90, 80);
  drawSolid(longer, [[-20, -20], [0, 0], [50, -50], [30, -70]], 24, 30, 80);
  assert.deepEqual(inferPrism(longer, { x: 0, y: 0, w: 90, h: 80 }, null, { ...SPEC, anchorX: 30 / 90 }),
    { footprint: [[-20, -20], [0.5, 0], [50, -50], [29.5, -70]], height: 24 });
});

test('front-on (N-571): an isometric sheet warns once, naming the frame and the way out, and the frame stays a picture', async () => {
  const seen = [];
  const warn = console.warn;
  console.warn = (m) => seen.push(String(m));
  let packed;
  let angled;
  try {
    const opts = { sceneFloorScaleY: CAM.floorScaleY, sceneHeightScaleY: CAM.heightScaleY };
    const front = house(0).pixels;
    for (let p = 0; p < front.width * front.height; p++) if (front.data[p * 4 + 3] !== 0) front.data.fill(200, p * 4, p * 4 + 3);
    packed = await buildPrismSheet({ isometricPrism: true }, opts, front);
    angled = await buildPrismSheet({ isometricPrism: true }, opts);
  } finally {
    console.warn = warn;
  }
  assert.equal(packed.json.frames.iso_box.footprint, undefined, 'no footprint read');
  assert.ok(Array.isArray(angled.json.frames.iso_box.footprint), 'an angled sheet as before');
  const frontOn = seen.filter((m) => m.includes('front-on'));
  assert.equal(frontOn.length, 1, seen.join('\n'));
  assert.match(frontOn[0], /spritesheet "iso"/);
  assert.match(frontOn[0], /"box"/);
  assert.match(frontOn[0], /setBox/);
});
