// The 3D world view of the debug UI (src/core/debug/rendering/world3d*.js): the lines of a known box, card, footprint and
// light worked out by the pure geometry functions and read back without a canvas, then the same through the renderer on
// real columns. The conventions are the engine's: a floor offset lands at (x, y · floorScaleY), a volume's heights and a
// card's are screen px, a light's elevation is px of height times heightScaleY.
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { MeshGeometry } from '../../src/core/meshGeometry.js';
import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { SpriteRenderer, resetSpriteLookups } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { VolumeShadowCaster } from '../../src/components/volumeShadowCaster.js';
import { Layer } from '../../src/core/layer.js';
import { SpriteSheetRegistry, SPRITE_STATE_NONE } from '../../src/core/spriteSheetRegistry.js';
import { noteEntityType } from '../../src/core/entityTypes.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { clockNow } from '../../src/util/animationClock.js';
import { DEFAULT_LAYERS, LAYER_KIND, VOLUME_LAYER, VOLUME_LAYER_Z } from '../../src/util/configDefaults.js';
import { VIEW_FLOATS, setProjectionView } from '../../src/core/debug/rendering/debugProjection.js';
import { SegmentBuffer } from '../../src/core/debug/rendering/world3dSegments.js';
import { FrameCache, readFrameInfo } from '../../src/core/debug/rendering/world3dFrames.js';
import {
  CARD, pushCard, pushEllipse, pushFootprint, pushHeight, pushLathe, pushLight, pushStandingQuad, pushSunRay, pushVolume,
} from '../../src/core/debug/rendering/world3dGeometry.js';
import { LATHE_PROFILE_FLOATS, LATHE_RINGS } from '../../src/render/latheProfile.js';
import {
  LATHE_POSE_ANCHOR_X, LATHE_POSE_ANCHOR_Y, LATHE_POSE_FLOATS, LATHE_POSE_HEIGHT, LATHE_POSE_SCALE_X, LATHE_POSE_SCALE_Y,
  LATHE_POSE_X, LATHE_POSE_Y, LATHE_POSE_Z, LATHE_SEGMENTS,
} from '../../src/render/latheShadowMap.js';

const CANVAS = { width: 800, height: 600 };

/** A frame's camera: the world point at the canvas's top left, the zoom, and the camera's two scales. */
function viewOf({ x = 0, y = 0, zoom = 1, floorScaleY = 1, heightScaleY = 1 } = {}) {
  const view = new Float64Array(VIEW_FLOATS);
  setProjectionView(view, { x, y }, zoom, CANVAS, floorScaleY, heightScaleY);
  return view;
}

/** The segments a buffer holds, rounded to a hundredth of a px: [x0, y0, x1, y1]. */
function linesOf(seg) {
  const out = [];
  for (let k = 0; k < seg.count; k++) {
    const at = k * 4;
    out.push([0, 1, 2, 3].map((j) => Math.round(seg.data[at + j] * 100) / 100));
  }
  return out;
}

/** Whether the lines hold the segment a to b, in either direction. */
function hasLine(lines, x0, y0, x1, y1) {
  return lines.some(
    (l) => (near(l[0], x0) && near(l[1], y0) && near(l[2], x1) && near(l[3], y1)) || (near(l[0], x1) && near(l[1], y1) && near(l[2], x0) && near(l[3], y0)),
  );
}

function near(a, b) {
  return Math.abs(a - b) < 0.02;
}

/** The distinct end points of the lines, as "x,y". */
function pointsOf(lines) {
  const set = new Set();
  for (const l of lines) {
    set.add(`${l[0]},${l[1]}`);
    set.add(`${l[2]},${l[3]}`);
  }
  return set;
}

function recordingContext() {
  const calls = [];
  return {
    calls,
    set strokeStyle(v) { calls.push(`style ${v}`); },
    beginPath() { calls.push('begin'); },
    moveTo() { calls.push('move'); },
    lineTo() { calls.push('line'); },
    stroke() { calls.push('stroke'); },
  };
}

test('a segment buffer grows when a frame needs more, keeps its lines, and strokes them as one path', () => {
  const seg = new SegmentBuffer('red', 2);
  for (let k = 0; k < 5; k++) seg.line(k, k, k + 1, k + 1);
  assert.equal(seg.count, 5);
  assert.ok(seg.data.length >= 20);
  assert.deepEqual(linesOf(seg)[4], [4, 4, 5, 5]);
  const ctx = recordingContext();
  seg.stroke(ctx);
  assert.deepEqual(ctx.calls.filter((c) => c === 'begin' || c === 'stroke'), ['begin', 'stroke'], 'one path, one stroke');
  assert.equal(ctx.calls.filter((c) => c === 'line').length, 5);
  seg.clear();
  const idle = recordingContext();
  seg.stroke(idle);
  assert.deepEqual(idle.calls, [], 'an empty buffer does not touch the context');
  const size = seg.data.length;
  for (let k = 0; k < 5; k++) seg.line(0, 0, 1, 1);
  assert.equal(seg.data.length, size, 'a steady frame grows nothing');
});

test('the camera and the zoom place a standing quad: canvas px from world px', () => {
  const seg = new SegmentBuffer('x');
  pushStandingQuad(seg, viewOf({ x: 50, y: 20, zoom: 2 }), 100, 120, 140, 120, 30);
  const lines = linesOf(seg);
  assert.equal(lines.length, 4);
  assert.ok(hasLine(lines, 100, 200, 180, 200), 'its floor edge');
  assert.ok(hasLine(lines, 100, 140, 180, 140), 'its top edge, 30 px up is 60 px at zoom 2');
  assert.ok(hasLine(lines, 100, 200, 100, 140), 'a side');
});

test('an ellipse has its radii in world px: x as it is, y as the caller gives it', () => {
  const seg = new SegmentBuffer('x');
  pushEllipse(seg, viewOf(), 300, 300, 100, 50, 0);
  const points = pointsOf(linesOf(seg));
  assert.ok(points.has('400,300'), 'east');
  assert.ok(points.has('300,350'), 'south, the y radius down');
  assert.ok(points.has('200,300'), 'west');
  assert.ok(points.has('300,250'), 'north');
  assert.equal(seg.count, 24);
});

test('a small ellipse has fewer sides and still closes on its start', () => {
  for (const [radius, sides] of [[3, 8], [10, 12], [20, 24]]) {
    const seg = new SegmentBuffer('x');
    pushEllipse(seg, viewOf(), 300, 300, radius, radius, 0);
    assert.equal(seg.count, sides, 'radius ' + radius + ' px');
    const lines = linesOf(seg);
    assert.deepEqual(lines[lines.length - 1].slice(2), lines[0].slice(0, 2), 'the last side ends where the first starts');
  }
  const seg = new SegmentBuffer('x');
  pushEllipse(seg, viewOf({ zoom: 0.25 }), 300, 300, 40, 40, 0);
  assert.equal(seg.count, 12, 'the size on screen decides: 40 world px at zoom 0.25 is 10 px');
});

// ---- volumes ----------------------------------------------------------------------------------------------------

const ENTITIES = 6;

function setupVolumes() {
  MeshGeometry.reset();
  MeshGeometry.initializeArrays(new SharedArrayBuffer(MeshGeometry.getBufferSize(256, 1024, ENTITIES)), 256, 1024, ENTITIES);
  MeshRenderer.initializeArrays(new SharedArrayBuffer(MeshRenderer.getBufferSize(ENTITIES)), ENTITIES);
  VolumeShadowCaster.initializeArrays(new SharedArrayBuffer(VolumeShadowCaster.getBufferSize(ENTITIES)), ENTITIES);
  VolumeShadowCaster.defaultFloorScaleY = 1;
  Layer.initializeFromConfig({ [VOLUME_LAYER]: { kind: LAYER_KIND.MESH, zIndex: VOLUME_LAYER_Z, sunProjected: true, volumeFloor: true } }, DEFAULT_LAYERS);
}

/** What pushVolume reads of entity i's volume, drawn at a pose. */
function drawVolume(seg, view, i, px, py, c, s, lift = 0) {
  const base = MeshGeometry.vertOffset[i];
  return pushVolume(
    seg, view, px, py, c, s, VolumeShadowCaster.floorScaleY[i],
    MeshGeometry.vertexX, MeshGeometry.vertexY, MeshGeometry.uvU, base, MeshGeometry.vertCount[i],
    MeshGeometry.indices, MeshGeometry.indexOffset[i], MeshGeometry.indexCount[i], lift,
  );
}

test('a box volume: its floor ring, its roof ring raised by its height, and an edge up each corner', () => {
  setupVolumes();
  VolumeShadowCaster.setBox(1, true, 40, 20, 30);
  const seg = new SegmentBuffer('x');
  assert.equal(drawVolume(seg, viewOf(), 1, 100, 100, 1, 0), true);
  const lines = linesOf(seg);
  assert.equal(lines.length, 30, 'ten triangles: two for the roof, eight for the four sides');
  assert.deepEqual([...pointsOf(lines)].sort(), [
    '120,110', '120,60', '120,80', '120,90', '80,110', '80,60', '80,80', '80,90',
  ].sort(), 'eight corners: the floor at y 90 and 110, the roof 30 px up');
  assert.ok(hasLine(lines, 80, 90, 120, 90), 'floor ring');
  assert.ok(hasLine(lines, 80, 60, 120, 60), 'roof ring');
  assert.ok(hasLine(lines, 80, 90, 80, 60), 'a vertical edge');
  assert.ok(hasLine(lines, 120, 110, 120, 80), 'another');
});

test('a volume on an entity at a height (DX-WORLD3D 1g) stands that many screen px higher, floor ring and roof alike', () => {
  setupVolumes();
  VolumeShadowCaster.setBox(1, true, 40, 20, 30);
  const seg = new SegmentBuffer('x');
  assert.equal(drawVolume(seg, viewOf(), 1, 100, 100, 1, 0, 25), true);
  const lines = linesOf(seg);
  assert.deepEqual([...pointsOf(lines)].sort(), [
    '120,85', '120,35', '120,55', '120,65', '80,85', '80,35', '80,55', '80,65',
  ].sort(), 'the floor ring at y 65 and 85, the roof 30 px over it');
});

test('a volume lands where its shader puts it: turned along the floor, y times the floor scale, then raised', () => {
  setupVolumes();
  VolumeShadowCaster.setBox(1, true, 40, 20, 30, { floorScaleY: 0.5 });
  const seg = new SegmentBuffer('x');
  // Turned a quarter: the 40 long side runs down the screen, drawn half as tall by the floor.
  drawVolume(seg, viewOf({ floorScaleY: 0.5 }), 1, 100, 100, 0, 1);
  const points = pointsOf(linesOf(seg));
  assert.ok(points.has('90,90') && points.has('110,90') && points.has('90,110') && points.has('110,110'), `floor: ${[...points]}`);
  assert.ok(points.has('90,60') && points.has('110,80'), 'the roof, 30 px up');
  assert.equal(points.size, 8);
});

test('a volume off the canvas writes nothing, and one whose floor is under it but whose roof is on it is kept', () => {
  setupVolumes();
  VolumeShadowCaster.setBox(1, true, 40, 20, 90);
  const seg = new SegmentBuffer('x');
  assert.equal(drawVolume(seg, viewOf(), 1, 5000, 5000, 1, 0), false);
  assert.equal(seg.count, 0);
  // Its floor (y 640 to 660) is below the 600 px canvas; its roof, 90 px up (550 to 570), is on it.
  assert.equal(drawVolume(seg, viewOf(), 1, 100, 650, 1, 0), true);
  assert.ok(seg.count > 0);
});

// ---- cards ------------------------------------------------------------------------------------------------------

/** A frame of a picture 32 wide and 64 tall, as the atlas json gives it, with a base when `base` says one. */
function frameJson(base, extra = {}) {
  return {
    spriteSourceSize: { x: 0, y: 0, w: 32, h: 64 },
    sourceSize: { w: 32, h: 64 },
    ...(base ? { base } : {}),
    ...extra,
  };
}

/** The caster's columns for a card: a sprite at (200, 300), the sun due south of it (towards the camera). */
function cardArgs(over = {}) {
  const a = new Float64Array(CARD.FLOATS);
  a[CARD.PX] = 200;
  a[CARD.PY] = 300;
  a[CARD.SCALE_X] = 1;
  a[CARD.SCALE_Y] = 1;
  a[CARD.ANCHOR_X] = 0.5;
  a[CARD.ANCHOR_Y] = 1;
  a[CARD.HEIGHT] = 1;
  a[CARD.TO_X] = 0;
  a[CARD.TO_Y] = 1;
  a[CARD.PERP_X] = 1;
  a[CARD.PERP_Y] = 0;
  for (const [key, value] of Object.entries(over)) a[CARD[key]] = value;
  return a;
}

test('a card: a quad as wide as the picture across the light, on the sprite\'s lowest row, as tall as the picture', () => {
  const seg = new SegmentBuffer('x');
  const bases = new SegmentBuffer('x');
  pushCard(seg, bases, viewOf(), readFrameInfo(frameJson(null)), cardArgs());
  const lines = linesOf(seg);
  assert.equal(lines.length, 4);
  assert.ok(hasLine(lines, 184, 300, 216, 300), 'its foot, 32 wide about the anchor column');
  assert.ok(hasLine(lines, 184, 236, 216, 236), 'its top, 64 px up');
  assert.equal(bases.count, 0, 'a frame with no base has no ellipse');
});

test('a card does not shrink with the floor: a floor px is drawn floorScaleY tall, a picture px is not', () => {
  const seg = new SegmentBuffer('x');
  pushCard(seg, new SegmentBuffer('x'), viewOf({ floorScaleY: 0.5 }), readFrameInfo(frameJson(null)), cardArgs());
  assert.ok(hasLine(linesOf(seg), 184, 236, 216, 236));
});

test('a card with anchorY other than 1 stands on the anchor row, its heights still counted from the lowest row (N-530)', () => {
  const seg = new SegmentBuffer('x');
  // The anchor at the picture's middle: the entity's y is the middle row, 32 px above the lowest.
  pushCard(seg, new SegmentBuffer('x'), viewOf(), readFrameInfo(frameJson(null)), cardArgs({ ANCHOR_Y: 0.5 }));
  const lines = linesOf(seg);
  assert.ok(hasLine(lines, 184, 300, 216, 300), 'its foot on the entity');
  assert.ok(hasLine(lines, 184, 236, 216, 236), 'its top 64 px up: the pedestal below the anchor counts');
});

test('an ellipse base: the ellipse on the floor, the card on its edge towards the light', () => {
  const seg = new SegmentBuffer('x');
  const bases = new SegmentBuffer('x');
  // Feet 10 px across (ry 0.6 of it), centred on the picture's column 16: one radius north of the lowest row.
  pushCard(seg, bases, viewOf(), readFrameInfo(frameJson({ cx: 16, rx: 10, ry: 6 })), cardArgs());
  const ring = pointsOf(linesOf(bases));
  assert.ok(ring.has('210,294') && ring.has('190,294') && ring.has('200,300') && ring.has('200,288'), `ring ${[...ring]}`);
  // The light is due south: the card stands on the ellipse's south edge, y 300, as the lowest row would put it.
  assert.ok(hasLine(linesOf(seg), 184, 300, 216, 300));
  const sun = new SegmentBuffer('x');
  // A light due east instead: the card stands on the east edge and runs north to south.
  pushCard(sun, new SegmentBuffer('x'), viewOf(), readFrameInfo(frameJson({ cx: 16, rx: 10, ry: 6 })), cardArgs({ TO_X: 1, TO_Y: 0, PERP_X: 0, PERP_Y: -1 }));
  assert.ok(hasLine(linesOf(sun), 210, 310, 210, 278), `east edge: ${JSON.stringify(linesOf(sun))}`);
});

test('ShadowCaster.baseRadius replaces the measured radius, the ellipse\'s shape kept', () => {
  const bases = new SegmentBuffer('x');
  pushCard(new SegmentBuffer('x'), bases, viewOf(), readFrameInfo(frameJson({ cx: 16, rx: 10, ry: 6 })), cardArgs({ BASE_RADIUS: 20 }));
  const ring = pointsOf(linesOf(bases));
  assert.ok(ring.has('220,288') && ring.has('180,288'), `radius 20 across: ${[...ring]}`);
  assert.ok(ring.has('200,300') && ring.has('200,276'), 'twice as tall too: 12 px of y radius');
});

test('a render stands on its contact row, and rises by the share of a row that is height', () => {
  const seg = new SegmentBuffer('x');
  // The contact in row 60 (centre 60.5), 3.5 px above the lowest; half a px of height a row, at heightScaleY 1.
  pushCard(seg, new SegmentBuffer('x'), viewOf(), readFrameInfo(frameJson({ contact: 60, heightPerRow: 0.5, card: true })), cardArgs());
  const lines = linesOf(seg);
  assert.ok(hasLine(lines, 184, 296.5, 216, 296.5), 'its foot on the contact, towards the light');
  assert.ok(hasLine(lines, 184, 266.25, 216, 266.25), 'its top: 60.5 rows, half of each height');
});

test('a card turned to a lamp east of it stands across that line', () => {
  const seg = new SegmentBuffer('x');
  pushCard(seg, new SegmentBuffer('x'), viewOf(), readFrameInfo(frameJson(null)), cardArgs({ TO_X: 1, TO_Y: 0, PERP_X: 0, PERP_Y: -1 }));
  // Its columns run north: the left edge (x - 16) is south of the foot.
  assert.ok(hasLine(linesOf(seg), 200, 316, 200, 284));
});

// ---- footprints, lights, the sun ---------------------------------------------------------------------------------

test('a footprint: its outline on the floor, again at its top height, and a line at each vertex', () => {
  const seg = new SegmentBuffer('x');
  const poly = Float32Array.of(-10, -5, 10, -5, 10, 5, -10, 5);
  pushFootprint(seg, viewOf({ floorScaleY: 0.5 }), 200, 300, 1, 1, poly, 4, 20);
  const lines = linesOf(seg);
  assert.equal(lines.length, 12);
  assert.ok(hasLine(lines, 190, 297.5, 210, 297.5), 'floor: y offsets times the floor scale');
  assert.ok(hasLine(lines, 190, 277.5, 210, 277.5), 'top: 20 px up');
  assert.ok(hasLine(lines, 210, 302.5, 210, 282.5), 'a vertex\'s line');
});

test('a footprint reads x by the sprite\'s x scale and y by the size of its y scale', () => {
  const seg = new SegmentBuffer('x');
  pushFootprint(seg, viewOf(), 200, 300, -2, -3, Float32Array.of(-10, -5, 10, -5, 10, 5), 3, 0);
  const points = pointsOf(linesOf(seg));
  assert.ok(points.has('220,285') && points.has('180,285') && points.has('180,315'), `${[...points]}`);
});

test('a light: its reach on the floor, a stem up its elevation, a diamond on one that casts shadows', () => {
  const view = viewOf({ floorScaleY: 0.5, heightScaleY: 0.5 });
  const casting = new SegmentBuffer('x');
  pushLight(casting, view, 300, 300, 100, 40, true);
  const lines = linesOf(casting);
  assert.equal(lines.length, 24 + 1 + 4);
  const ring = pointsOf(lines);
  assert.ok(ring.has('400,300') && ring.has('300,350') && ring.has('200,300'), 'reach 100 wide, 50 tall on the floor');
  assert.ok(hasLine(lines, 300, 300, 300, 280), '40 px of height rise 20 on the screen');
  assert.ok(ring.has('300,276') && ring.has('304,280'), 'the diamond on the stem\'s top');
  const plain = new SegmentBuffer('x');
  pushLight(plain, view, 300, 300, 100, 40, false);
  assert.equal(plain.count, 25, 'no diamond without castShadows');
});

test('a height: a cross on the floor under the entity and a stem up to where it is drawn (z x heightScaleY)', () => {
  const seg = new SegmentBuffer('x');
  pushHeight(seg, viewOf({ x: 100, zoom: 2, heightScaleY: 0.5 }), 300, 200, 60);
  const lines = linesOf(seg);
  assert.equal(lines.length, 3, 'the stem and the cross\'s two strokes');
  assert.ok(hasLine(lines, 400, 400, 400, 340), '60 px of height rise 30 px, 60 on the canvas at zoom 2');
  assert.ok(hasLine(lines, 396, 396, 404, 404) && hasLine(lines, 396, 404, 404, 396), 'the cross on the floor point');
});

/** A lathe profile (latheProfile.js's layout): a cylinder of `radius` about column `centre`, from row `bottom` up to `top`. */
function cylinderProfile(centre, radius, bottom, top) {
  const profile = new Array(LATHE_PROFILE_FLOATS).fill(0);
  profile[0] = LATHE_RINGS;
  profile[1] = bottom;
  profile[2] = top;
  for (let k = 0; k < LATHE_RINGS; k++) {
    profile[4 + 2 * k] = centre;
    profile[5 + 2 * k] = radius;
  }
  return profile;
}

/** A lathe caster's pose: on (x, y) at height z, scale 1, anchored on (0.5, 0.5) (its axis on its floor point), height 1. */
function lathePose(x, y, z = 0) {
  const pose = new Float32Array(LATHE_POSE_FLOATS);
  pose[LATHE_POSE_X] = x;
  pose[LATHE_POSE_Y] = y;
  pose[LATHE_POSE_Z] = z;
  pose[LATHE_POSE_SCALE_X] = 1;
  pose[LATHE_POSE_SCALE_Y] = 1;
  pose[LATHE_POSE_ANCHOR_X] = 0.5;
  pose[LATHE_POSE_ANCHOR_Y] = 0.5;
  pose[LATHE_POSE_HEIGHT] = 1;
  return pose;
}

test('DX-LATHE: a lathe is its rings round its axis, a meridian every 4 segments, the axis, raised by heightScaleY', () => {
  const frame = readFrameInfo({ spriteSourceSize: { x: 0, y: 0, w: 32, h: 64 }, sourceSize: { w: 32, h: 64 }, lathe: cylinderProfile(16, 8, 64, 0) });
  const seg = new SegmentBuffer('x');
  // floorScaleY 0.5, heightScaleY 0.75: a floor px is half a px tall on the screen, a px of height three quarters.
  const terms = new Float32Array([1 / 0.5, 0.75]);
  assert.equal(pushLathe(seg, viewOf({ floorScaleY: 0.5, heightScaleY: 0.75 }), frame, lathePose(200, 300, 10), terms), true);
  const rings = LATHE_RINGS * LATHE_SEGMENTS;
  const meridians = (LATHE_RINGS - 1) * (LATHE_SEGMENTS / 4);
  assert.equal(seg.count, rings + meridians + 1);
  const lines = linesOf(seg);
  // Ring 0, on the floor at z 10: radius 8 across, 4 tall (8 floor px at 0.5), 7.5 up (10 px of height at 0.75).
  assert.ok(hasLine(lines, 208, 292.5, 200 + 8 * Math.cos(Math.PI / 8), 292.5 + 4 * Math.sin(Math.PI / 8)), 'ring 0\'s first segment');
  // The top ring: the picture's 64 rows are 64 / 0.75 px of height, which rise 64 screen px; plus the z.
  assert.ok(hasLine(lines, 208, 228.5, 200 + 8 * Math.cos(Math.PI / 8), 228.5 + 4 * Math.sin(Math.PI / 8)), 'the top ring');
  assert.ok(hasLine(lines, 200, 292.5, 200, 228.5), 'the axis, centre to centre');
  assert.equal(pushLathe(seg, viewOf(), readFrameInfo({ spriteSourceSize: { x: 0, y: 0, w: 32, h: 64 }, sourceSize: { w: 32, h: 64 } }), lathePose(0, 0), terms), false, 'a frame with no profile casts nothing');
  const flat = lathePose(0, 0);
  flat[LATHE_POSE_HEIGHT] = 0;
  assert.equal(pushLathe(seg, viewOf(), frame, flat, terms), false, 'a height scale of 0 casts nothing');
  assert.equal(seg.count, rings + meridians + 1, 'nothing written when it does not cast');
});

test('the sun\'s ray leaves the middle of the canvas towards the sun, up the screen as it climbs', () => {
  const seg = new SegmentBuffer('x');
  pushSunRay(seg, viewOf({ heightScaleY: 1 }), 0, 0, 1, 100);
  const lines = linesOf(seg);
  assert.equal(lines.length, 3, 'the ray and two strokes of the head');
  assert.ok(hasLine(lines, 400, 300, 400, 200), 'overhead: straight up by the height scale');
  const low = new SegmentBuffer('x');
  pushSunRay(low, viewOf({ floorScaleY: 0.5 }), 1, 1, 0, 100);
  assert.ok(hasLine(linesOf(low), 400, 300, 500, 350), 'towards the south east on the floor, y times the floor scale');
});

// ---- frames -----------------------------------------------------------------------------------------------------

test('a frame\'s base, trim, sizes and footprint as the geometry reads them', () => {
  const ellipse = readFrameInfo(frameJson({ cx: 16, rx: 10, ry: 10 }));
  assert.equal(ellipse.baseKind, 1);
  assert.equal(ellipse.baseRound, true);
  assert.equal(ellipse.baseCx, 16);
  const feet = readFrameInfo(frameJson({ cx: 16, rx: 10, ry: 6 }));
  assert.equal(feet.baseRound, false);
  const render = readFrameInfo(frameJson({ contact: 60.5, heightPerRow: 0.25, card: true }, { footprint: [[-4, 0], [4, 0], [0, 6]] }));
  assert.equal(render.baseKind, 2);
  assert.equal(render.contactRow, 60.5, 'the centre of the contact\'s row');
  assert.equal(render.heightPerRow, 0.25);
  assert.equal(render.casts, true);
  assert.deepEqual([...render.footprint], [-4, 0, 4, 0, 0, 6]);
  const mapless = readFrameInfo(frameJson({ contact: 62.5, heightPerRow: -1, card: true, mapless: true }));
  assert.equal(mapless.heightPerRow, -1, 'every row is height');
  assert.equal(readFrameInfo({}).sizeW, 0, 'a frame with no sizes cannot be drawn');
  assert.equal(readFrameInfo(frameJson(null)).baseKind, 0);
});

const N = 8;

class Prop extends GameObject {
  static components = [SpriteRenderer];
}

function atlasWith(base) {
  const frame = (name, b) => ({ spriteSourceSize: { x: 0, y: 0, w: 16, h: 32 }, sourceSize: { w: 16, h: 32 }, ...(b ? { base: b } : {}) });
  const walk = ['civil1_walk_0', 'civil1_walk_1'];
  return {
    animations: { rock1: ['rock1'], civil1_walk: walk },
    frames: { rock1: frame('rock1', base), civil1_walk_0: frame('a', { cx: 8, rx: 4, ry: 4 }), civil1_walk_1: frame('b') },
    meta: {
      proxySheets: {
        civil1: {
          isProxy: true, targetSheet: 'bigAtlas', prefix: 'civil1_', animations: { walk: { originalName: 'walk', prefixedName: 'civil1_walk', index: 0 } },
          indexToName: { 0: 'walk' },
        },
      },
    },
  };
}

function installAtlas(json) {
  SpriteSheetRegistry.clearForSceneUnload();
  resetSpriteLookups();
  SpriteSheetRegistry.register('bigAtlas', json);
  SpriteSheetRegistry.registerProxy('civil1', { ...json.meta.proxySheets.civil1 });
}

before(() => {
  for (const C of [Transform, SpriteRenderer]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(N)), N);
  for (const k of ['x', 'y', 'rotation', 'rotC', 'rotS']) Transform[k] = new Float32Array(N);
  GameObject._assignComponentClassMap(Prop);
  GameObject.classByType[1] = Prop;
  noteEntityType(1, Prop);
});

beforeEach(() => Time.bind(new SharedArrayBuffer(CLOCK_BYTES)));
afterEach(() => Time.unbind());

function spawnProp(i) {
  Transform.entityType[i] = 1;
  SpriteRenderer.active[i] = 1;
  SpriteRenderer.spritesheetId[i] = 0;
  SpriteRenderer.animationState[i] = SPRITE_STATE_NONE;
  SpriteRenderer.isAnimated[i] = 0;
  SpriteRenderer.loop[i] = 1;
  SpriteRenderer.animationStart[i] = clockNow();
  return new Prop(i, {}, null, { page: true });
}

test('the frame cache finds an entity\'s frame through its sheet and animation, and drops its records with the atlas json', () => {
  const json = atlasWith({ cx: 8, rx: 5, ry: 5 });
  installAtlas(json);
  const cache = new FrameCache();
  const tree = spawnProp(0);
  tree.setSprite('rock1');
  const first = cache.frameOf(0, json);
  assert.equal(first.baseKind, 1);
  assert.equal(first.baseRx, 5);
  assert.equal(cache.frameOf(0, json), first, 'the same record the next frame: no lookup by name');

  const walker = spawnProp(1);
  walker.setSpritesheet('civil1');
  walker.setAnimation('walk');
  assert.equal(cache.frameOf(1, json).baseRx, 4, 'frame 0 of the walk, whose base is its own');

  const rebuilt = atlasWith({ cx: 8, rx: 9, ry: 9 });
  installAtlas(rebuilt);
  assert.equal(cache.frameOf(0, rebuilt).baseRx, 9, 'a new atlas json: the old records are gone');

  cache.release();
  assert.equal(cache.frameOf(0, rebuilt).baseRx, 9, 'released, it reads again');
  SpriteRenderer.spritesheetId[2] = 0;
  assert.equal(cache.frameOf(2, rebuilt), null, 'no sprite, no frame');
});

// ---- the renderer, on real columns ------------------------------------------------------------------------------

import { DebugFlags } from '../../src/core/debug/debugFlags.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { CAST_KIND, ShadowCaster } from '../../src/components/shadowCaster.js';
import { Sun } from '../../src/core/sun.js';
import { World3dDebugRenderer } from '../../src/core/debug/rendering/world3dDebugRenderer.js';
import { WORLD_3D_LAYERS } from '../../src/core/debug/debugFlags.js';

/** A context that keeps each stroke: the colour it was drawn in and its lines. */
test('DX-LATHE: a frame\'s lathe profile is read as it comes, and a caster\'s frame of its own is found by its texture id', () => {
  const profile = cylinderProfile(8, 3, 32, 4);
  assert.deepEqual(Array.from(readFrameInfo({ spriteSourceSize: { x: 0, y: 0, w: 16, h: 32 }, sourceSize: { w: 16, h: 32 }, lathe: profile }).lathe), profile);
  assert.equal(readFrameInfo({ spriteSourceSize: { x: 0, y: 0, w: 16, h: 32 }, sourceSize: { w: 16, h: 32 }, lathe: [1, 2] }).lathe.length, 0, 'not a profile');
  // A third animation after civil1_walk's two frames: its first global frame id is 3, as setSprite({ frame }) writes it.
  const json = atlasWith(null);
  json.animations.treeSilhouette = ['treeSilhouette'];
  json.frames.treeSilhouette = { spriteSourceSize: { x: 2, y: 1, w: 20, h: 40 }, sourceSize: { w: 24, h: 48 }, lathe: profile };
  installAtlas(json);
  ShadowCaster.initializeArrays(new SharedArrayBuffer(ShadowCaster.getBufferSize(N)), N);
  try {
    const cache = new FrameCache();
    new ShadowCaster(5).setSprite({ frame: 'treeSilhouette' });
    const own = cache.ownFrameOf(ShadowCaster.textureId[5], json);
    assert.ok(own !== null);
    assert.deepEqual([own.sizeW, own.sizeH, own.trimX, own.lathe.length], [24, 48, 2, LATHE_PROFILE_FLOATS]);
    assert.equal(cache.ownFrameOf(ShadowCaster.textureId[5], json), own, 'kept by id');
    assert.equal(cache.ownFrameOf(999, json), null, 'no animation starts there');
    cache.release();
    assert.equal(cache._byOwnId.size, 0);
  } finally {
    ShadowCaster.clearArrays();
  }
});

function strokeRecorder() {
  const strokes = [];
  let style = '';
  let path = [];
  return {
    strokes,
    set strokeStyle(v) { style = v; },
    set lineWidth(v) {},
    beginPath() { path = []; },
    moveTo(x, y) { path.push([x, y]); },
    lineTo(x, y) { path[path.length - 1].push(x, y); },
    stroke() { strokes.push({ style, lines: path.map((l) => l.map((v) => Math.round(v * 100) / 100)) }); },
  };
}

const STYLE_BY_NAME = {
  volumes: 'rgba(170, 130, 255, 0.95)',
  solids: 'rgba(255, 140, 90, 0.95)',
  cards: 'rgba(255, 255, 255, 0.95)',
  bases: 'rgba(255, 255, 255, 0.45)',
  lamps: 'rgba(255, 230, 90, 0.95)',
  sun: 'rgba(255, 170, 40, 1)',
  lathes: 'rgba(120, 255, 140, 0.9)',
};

function strokeOf(ctx, name) {
  return ctx.strokes.find((s) => s.style === STYLE_BY_NAME[name]);
}

/**
 * A scene with a box volume (entity 1), a tree (2: a sprite with an ellipse base, casting a card), a lamp (3) and the sun due
 * south of everything, on a flat camera at the origin.
 */
function world3dScene() {
  setupVolumes();
  const json = atlasWith({ cx: 16, rx: 10, ry: 6 });
  json.frames.rock1.spriteSourceSize = { x: 0, y: 0, w: 32, h: 64 };
  json.frames.rock1.sourceSize = { w: 32, h: 64 };
  installAtlas(json);
  Transform.active.fill(0);
  SpriteRenderer.active.fill(0);
  Transform.rotC.fill(1);
  Transform.rotS.fill(0);
  ShadowCaster.initializeArrays(new SharedArrayBuffer(ShadowCaster.getBufferSize(N)), N);
  LightEmitter.initializeArrays(new SharedArrayBuffer(LightEmitter.getBufferSize(N)), N);

  Transform.active[1] = 1;
  Transform.x[1] = 100;
  Transform.y[1] = 100;
  VolumeShadowCaster.setBox(1, true, 40, 20, 30);

  const tree = spawnProp(2);
  tree.setSprite('rock1');
  Transform.active[2] = 1;
  Transform.x[2] = 200;
  Transform.y[2] = 300;
  SpriteRenderer.scaleX[2] = 1;
  SpriteRenderer.scaleY[2] = 1;
  SpriteRenderer.anchorX[2] = 0.5;
  SpriteRenderer.anchorY[2] = 1;
  SpriteRenderer.boundsHalfW[2] = 16;
  SpriteRenderer.boundsHalfH[2] = 32;
  SpriteRenderer.renderVisible[2] = 1;
  ShadowCaster.active[2] = 1;
  ShadowCaster.heightMultiplier[2] = 1;
  ShadowCaster.opacity[2] = 1;

  Transform.active[3] = 1;
  Transform.x[3] = 300;
  Transform.y[3] = 300;
  LightEmitter.active[3] = 1;
  LightEmitter.radius[3] = 100;
  LightEmitter.elevation[3] = 40;
  LightEmitter.castShadows[3] = 1;
  LightEmitter.offsetX[3] = 0;
  LightEmitter.offsetY[3] = 0;

  Sun.initialize(new SharedArrayBuffer(Sun.BYTE_LENGTH));
  Sun.enabled = true;
  // 90 is south (down the screen): its shadows point north.
  Sun.angle = 90;
  Sun.elevation = 30;
  Sun.shadowMaxLengthRatio = 10;
  return { config: { camera: { floorScaleY: 1, heightScaleY: 1 } }, bigAtlasJson: json };
}

function drawWorld(renderer, flags, scene, ctx = strokeRecorder()) {
  renderer.draw(ctx, CANVAS, { x: 0, y: 0 }, 1, null, flags, scene);
  return ctx;
}

function flagsWith(layers) {
  return new DebugFlags(new SharedArrayBuffer(32)).showWorld3d(layers);
}

test('with no layer on the renderer draws nothing, and with one it draws that layer\'s lines in one stroke', () => {
  const scene = world3dScene();
  try {
    const renderer = new World3dDebugRenderer();
    assert.equal(drawWorld(renderer, flagsWith(false), scene).strokes.length, 0);

    const ctx = drawWorld(renderer, flagsWith('volumes'), scene);
    assert.equal(ctx.strokes.length, 1, 'one stroke for every volume');
    assert.equal(ctx.strokes[0].style, STYLE_BY_NAME.volumes);
    assert.equal(ctx.strokes[0].lines.length, 30);
    assert.ok(ctx.strokes[0].lines.some((l) => l[0] === 80 && l[1] === 90 && l[2] === 80 && l[3] === 60) || ctx.strokes[0].lines.some((l) => l[0] === 80 && l[1] === 60 && l[2] === 80 && l[3] === 90), 'the box at its pose: an edge up the corner (80, 90)');
  } finally {
    Sun.unbind();
  }
});

test('the cards layer draws the tree\'s card across the sun on its foot, and its base ellipse in a second colour', () => {
  const scene = world3dScene();
  try {
    const ctx = drawWorld(new World3dDebugRenderer(), flagsWith('cards'), scene);
    const card = strokeOf(ctx, 'cards');
    assert.equal(card.lines.length, 4);
    assert.ok(card.lines.some((l) => l[0] === 184 && l[1] === 300 && l[2] === 216 && l[3] === 300), 'a 32 wide foot at the south edge of the base');
    assert.ok(card.lines.some((l) => l[0] === 216 && l[1] === 236), 'as tall as the picture');
    assert.equal(strokeOf(ctx, 'bases').lines.length, 12, 'a base 10 px across is a 12-gon');
    assert.equal(ctx.strokes.length, 2, 'the volume and the lamp are other layers');
  } finally {
    Sun.unbind();
  }
});

test('a selected lamp turns the cards to it, and "selected only" draws the selected entity alone', () => {
  const scene = world3dScene();
  try {
    const renderer = new World3dDebugRenderer();
    const flags = flagsWith('cards');
    flags.setSelectedEntity(3);
    const toLamp = strokeOf(drawWorld(renderer, flags, scene), 'cards');
    // The lamp is east of the tree: the card stands on its base's east edge (x 210, the ellipse's centre at y 294), across
    // that line, running north to south.
    assert.ok(toLamp.lines.some((l) => l[0] === 210 && l[1] === 310 && l[2] === 210 && l[3] === 278), JSON.stringify(toLamp.lines));

    flags.showActiveOnly(true);
    assert.equal(drawWorld(renderer, flags, scene).strokes.length, 0, 'the selected one is the lamp: no card');
    flags.setSelectedEntity(2);
    assert.equal(strokeOf(drawWorld(renderer, flags, scene), 'cards').lines.length, 4, 'the tree alone');
  } finally {
    Sun.unbind();
  }
});

test('the lights layer draws each lamp\'s reach, stem and mark, and the sun\'s ray', () => {
  const scene = world3dScene();
  try {
    const ctx = drawWorld(new World3dDebugRenderer(), flagsWith('lights'), scene);
    const lamps = strokeOf(ctx, 'lamps');
    assert.equal(lamps.lines.length, 24 + 1 + 4);
    assert.ok(lamps.lines.some((l) => l[0] === 300 && l[1] === 300 && l[2] === 300 && l[3] === 260), 'a stem of 40 px of height at heightScaleY 1');
    const ray = strokeOf(ctx, 'sun');
    assert.equal(ray.lines.length, 3);
    // The sun due south, 30 degrees up: 120 px of ray run down the screen by cos 30 and up it by sin 30 (heightScaleY 1),
    // from the canvas's middle.
    assert.deepEqual(ray.lines[0], [400, 300, 400, 343.92]);
  } finally {
    Sun.unbind();
  }
});

test('what is off the canvas is skipped, and a scene without the camera keys draws as a classic one', () => {
  const scene = world3dScene();
  try {
    Transform.x[2] = 9000;
    Transform.x[3] = 9000;
    const ctx = drawWorld(new World3dDebugRenderer(), flagsWith(true), scene);
    assert.equal(strokeOf(ctx, 'cards'), undefined);
    assert.equal(strokeOf(ctx, 'lamps'), undefined);
    assert.ok(strokeOf(ctx, 'volumes'), 'the box is still there');
    // No camera at all: a floor as it is, heights as measured (cameraView.js).
    const bare = drawWorld(new World3dDebugRenderer(), flagsWith('volumes'), { ...scene, config: {} });
    assert.equal(strokeOf(bare, 'volumes').lines.length, 30);
  } finally {
    Sun.unbind();
  }
});

test('DX-LATHE: the lathes layer draws a lathe caster\'s lathe, and the cards layer no card for it', () => {
  const scene = world3dScene();
  try {
    scene.bigAtlasJson.frames.rock1.lathe = cylinderProfile(16, 8, 64, 0);
    ShadowCaster.sunKind[2] = CAST_KIND.LATHE;
    const renderer = new World3dDebugRenderer();
    const ctx = drawWorld(renderer, flagsWith(['lathes', 'cards']), scene);
    assert.equal(ctx.strokes.length, 1, 'no card: the lathe is what it casts');
    const lathe = strokeOf(ctx, 'lathes');
    assert.equal(lathe.lines.length, LATHE_RINGS * LATHE_SEGMENTS + (LATHE_RINGS - 1) * (LATHE_SEGMENTS / 4) + 1);
    // anchorY 1: its axis is the base's depth radius (0 in this profile) north of the lowest row, on the sprite's foot.
    assert.ok(hasLine(lathe.lines, 200, 300, 200, 236), 'its axis from the foot up the picture\'s 64 rows');
    ShadowCaster.sunKind[2] = CAST_KIND.SPRITE;
    ShadowCaster.lampKind[2] = CAST_KIND.LATHE;
    assert.equal(strokeOf(drawWorld(renderer, flagsWith('lathes'), scene), 'lathes').lines.length, lathe.lines.length, 'a lathe for the lamps alone is drawn too');
  } finally {
    Sun.unbind();
  }
});

test('a steady scene grows no buffer, the lathe and heights layers draw nothing with no lathe and nothing in the air, release drops the atlas records', () => {
  const scene = world3dScene();
  try {
    const renderer = new World3dDebugRenderer();
    const flags = flagsWith(true);
    drawWorld(renderer, flags, scene);
    const sizes = renderer._buffers.map((b) => b.data.length);
    const arrays = renderer._buffers.map((b) => b.data);
    for (let k = 0; k < 3; k++) drawWorld(renderer, flags, scene);
    assert.deepEqual(renderer._buffers.map((b) => b.data.length), sizes);
    renderer._buffers.forEach((b, k) => assert.equal(b.data, arrays[k], 'the same typed array: nothing allocated in a frame'));

    const extra = drawWorld(renderer, flagsWith(WORLD_3D_LAYERS.lathes | WORLD_3D_LAYERS.heights), scene);
    assert.equal(extra.strokes.length, 0);

    assert.notEqual(renderer._frames._json, null);
    renderer.release();
    assert.equal(renderer._frames._json, null);
  } finally {
    Sun.unbind();
  }
});

test('with the sun off the cards have nothing to turn to and the ray is not drawn', () => {
  const scene = world3dScene();
  try {
    Sun.enabled = false;
    const ctx = drawWorld(new World3dDebugRenderer(), flagsWith(['cards', 'lights']), scene);
    assert.equal(strokeOf(ctx, 'cards'), undefined);
    assert.equal(strokeOf(ctx, 'sun'), undefined);
    assert.ok(strokeOf(ctx, 'lamps'), 'the lamps do not need it');
  } finally {
    Sun.unbind();
  }
});

// ---- the panel's row --------------------------------------------------------------------------------------------

import { VisualAidsPanel } from '../../src/core/debug/panels/visualAidsPanel.js';

class PanelElement {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.style = {};
    this.textContent = '';
    this.title = '';
    this.className = '';
    const classes = new Set();
    this.classList = {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => {
        if (on) classes.add(c);
        else classes.delete(c);
      },
    };
  }

  appendChild(node) {
    this.children.push(node);
    return node;
  }
}

test('the 3D world row has a toggle for each layer the view draws; each flips its own bit and leaves the rest', () => {
  globalThis.document = { createElement: (tag) => new PanelElement(tag) };
  try {
    const flags = new DebugFlags(new SharedArrayBuffer(32));
    let loops = 0;
    const panel = new VisualAidsPanel({ debugFlags: flags, caps: {}, canvas: { syncLoop: () => loops++ } });
    panel.create();
    const toggles = panel.elements.world3dToggles;
    assert.deepEqual(Object.keys(toggles), ['volumes', 'cards', 'solids', 'lathes', 'lights', 'heights']);
    assert.deepEqual(Object.keys(toggles).sort(), Object.keys(WORLD_3D_LAYERS).sort(), 'a toggle for every layer');
    for (const layer of Object.keys(toggles)) assert.ok(toggles[layer].title.length > 20, `${layer} says what it draws`);

    toggles.cards.onclick();
    toggles.lights.onclick();
    assert.equal(flags.getWorld3dLayers(), WORLD_3D_LAYERS.cards | WORLD_3D_LAYERS.lights);
    assert.equal(toggles.cards.classList.contains('active'), true);
    assert.equal(toggles.volumes.classList.contains('active'), false);
    assert.equal(loops, 2, 'the canvas loop follows each change');

    toggles.cards.onclick();
    assert.equal(flags.getWorld3dLayers(), WORLD_3D_LAYERS.lights);
    assert.equal(toggles.cards.classList.contains('active'), false);

    // Another thing turning the layers off (the Off button, disableAll) shows in the row at the next updateState.
    flags.disableAll();
    panel.updateState();
    assert.equal(toggles.lights.classList.contains('active'), false);

    // Code turning every layer on (a scene's own panel: debugFlags.showWorld3d(true)) shows at the open panel's next tick.
    flags.showWorld3d(true);
    panel.update();
    for (const layer of Object.keys(toggles)) assert.equal(toggles[layer].classList.contains('active'), true, `${layer} on`);
  } finally {
    delete globalThis.document;
  }
});
