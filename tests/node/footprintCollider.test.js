// DX-FOOTCOLLIDER (docs/internal/FOOTPRINT_COLLIDER_PLAN.md): collider.fitToFootprint() on the Isometric Prisms demo's three
// pictures packed as a scene packs them (isometricPrism: true, the inference on the real art), on a render's footprint from
// its json, on a 10 x 3 m house drawn here at several angles, and in the shipped Box2D: a body stops at the drawn wall.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { convexOutline, footprintToLocal, twiceSignedArea } from '../../src/core/footprintCollider.js';
import { inferPrism } from '../../src/core/atlas/prismInference.js';
import { decodeAtlasFile, encodeAtlasFile } from '../../src/core/atlas/atlasFile.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { decodePng } from '../../demos/lightBenchScene/tools/png.mjs';
import { installAtlasJson, atlasJson } from '../helpers/atlas.mjs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';

const N = 4;
const DEMO = new URL('../../demos/isometricPrismScene/assets/', import.meta.url);
/** The demo's default camera (the barn's), the scene's: the other two pictures were drawn for others. */
const BARN_CAMERA = { floorScaleY: 0.7364193217154872, heightScaleY: 0.7516549042792687 };

function setupEntities() {
  for (const C of [Transform, SpriteRenderer, Collider, RigidBody]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(N)), N);
  for (let i = 0; i < N; i++) {
    SpriteRenderer.active[i] = 1;
    SpriteRenderer.scaleX[i] = 1;
    SpriteRenderer.scaleY[i] = 1;
    Collider.active[i] = 1;
    Collider.shapeType[i] = ShapeType.Box;
  }
}

/** Entity i shows animation `anim` of sheet `sheet` on anchor (ax, ay), scaled (sx, sy). */
function show(i, sheet, anim, ax, ay, sx = 1, sy = 1) {
  SpriteRenderer.spritesheetId[i] = SpriteSheetRegistry.spritesheetNameToId.get(sheet);
  SpriteRenderer.animationState[i] = SpriteSheetRegistry.getAnimationIndex(sheet, anim);
  SpriteRenderer.anchorX[i] = ax;
  SpriteRenderer.anchorY[i] = ay;
  SpriteRenderer.scaleX[i] = sx;
  SpriteRenderer.scaleY[i] = sy;
}

/** Entity i's polygon, x, y local px. */
function polygonOf(i) {
  const base = Collider.polyBase(i);
  const out = [];
  for (let k = 0; k < Collider.polyCount[i]; k++) out.push([Collider.polyVertexX[base + k], Collider.polyVertexY[base + k]]);
  return out;
}

/** How far (x, y) lies outside a convex polygon of positive winding (negative inside). */
function outside(poly, x, y) {
  let most = -Infinity;
  for (let k = 0; k < poly.length; k++) {
    const [ax, ay] = poly[k];
    const [bx, by] = poly[(k + 1) % poly.length];
    const len = Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2);
    most = Math.max(most, -((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / len);
  }
  return most;
}

const area = (poly) => twiceSignedArea(poly.flat(), poly.length) / 2;

/** Whether (x, y) lies inside or on a convex polygon of positive winding, within `slack` px. */
function insideConvex(poly, x, y, slack = 0.01) {
  for (let k = 0; k < poly.length; k++) {
    const [ax, ay] = poly[k];
    const [bx, by] = poly[(k + 1) % poly.length];
    const len = Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2);
    if (((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / len < -slack) return false;
  }
  return true;
}

/** The demo's three isometric sheets packed as the scene packs them, on the barn's camera, installed. */
async function packDemo() {
  const { MemImage, memPng, withFetch, withMemCanvas } = await import('./startupAtlasFixtures.mjs');
  const { buildBigAtlas } = await import('../../src/core/atlas/atlasBuild.js');
  const files = {};
  const spritesheets = {};
  for (const name of ['barn45', 'brickBuilding', 'cornerHouse']) {
    const { width, height, data } = decodePng(readFileSync(new URL(`${name}.png`, DEMO)));
    files[`/${name}.json`] = readFileSync(new URL(`${name}.json`, DEMO), 'utf8');
    files[`/${name}.png`] = memPng(new MemImage(width, height, new Uint8ClampedArray(data)));
    spritesheets[name] = { json: `/${name}.json`, png: `/${name}.png`, isometricPrism: true };
  }
  const options = {
    maxAtlasWidth: 2048, maxAtlasHeight: 2048, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0,
    sceneFloorScaleY: BARN_CAMERA.floorScaleY, sceneHeightScaleY: BARN_CAMERA.heightScaleY,
  };
  const packed = await withMemCanvas(() => withFetch(files, () => buildBigAtlas({ spritesheets }, options)));
  SpriteSheetRegistry.installAtlas(packed.atlas);
  return packed.atlas;
}

/** What the inference reads from a demo picture, as its test does (around its json's pivot, on its json's camera). */
function inferredDemo(name) {
  const { frames, meta } = JSON.parse(readFileSync(new URL(`${name}.json`, DEMO), 'utf8'));
  const { width, height, data } = decodePng(readFileSync(new URL(`${name}.png`, DEMO)));
  const spec = { anchorX: frames[name].pivot.x, anchorY: frames[name].pivot.y, ...meta.artCamera };
  const prism = inferPrism({ data, x: 0, y: 0, width, height }, { x: 0, y: 0, w: width, h: height }, null, spec);
  return { footprint: prism.footprint, pivot: frames[name].pivot, floor: meta.artCamera.floorScaleY, w: width, h: height };
}

test('convexOutline: a hull of positive winding either way round, no collinear vertex, at most 8 by the smallest loss', () => {
  const square = [0, 0, 10, 0, 10, 10, 0, 10];
  const ccw = convexOutline(square, 4);
  assert.ok(twiceSignedArea(ccw, 4) === 200);
  const cw = convexOutline([0, 0, 0, 10, 10, 10, 10, 0], 4);
  assert.equal(twiceSignedArea(cw, 4), 200);
  assert.equal(convexOutline([0, 0, 5, 0, 10, 0, 10, 10, 0, 10], 5).length, 8, 'the collinear point goes');
  assert.equal(convexOutline([0, 0, 5, 0, 10, 0], 3).length, 0, 'no area: nothing');
  // An L: its inner corner is not on the hull.
  const l = convexOutline([0, 0, 20, 0, 20, 10, 10, 10, 10, 20, 0, 20], 6);
  assert.equal(l.length / 2, 5);
  // A circle of 32: 8 left, the hull's area nearly kept.
  const circle = [];
  for (let k = 0; k < 32; k++) circle.push(100 * Math.cos((k * Math.PI) / 16), 100 * Math.sin((k * Math.PI) / 16));
  const eight = convexOutline(circle, 32);
  assert.equal(eight.length / 2, 8);
  assert.ok(twiceSignedArea(eight, 8) / 2 > 0.85 * Math.PI * 1e4);
});

test('footprintToLocal: floor px to screen px by the picture\'s floor, moved by the anchors\' difference, scaled and mirrored', () => {
  const read = { floorScaleY: 0.5, anchorX: 0.5, anchorY: 1 };
  const sprite = { w: 100, h: 80, anchorX: 0.5, anchorY: 1, scaleX: 1, scaleY: 1 };
  assert.deepEqual([...footprintToLocal([10, 20], 1, read, sprite)], [10, 10]);
  assert.deepEqual([...footprintToLocal([10, 20], 1, read, { ...sprite, anchorX: 0.25, anchorY: 0.5 })], [35, 50]);
  assert.deepEqual([...footprintToLocal([10, 20], 1, read, { ...sprite, scaleX: -2, scaleY: 3 })], [-20, 30]);
  assert.deepEqual([...footprintToLocal([10, 20], 1, { floorScaleY: 0.5, anchorX: NaN, anchorY: NaN }, { ...sprite, anchorX: 0 })], [10, 10],
    'a render\'s footprint is around the sprite\'s own anchor');
});

test('the demo\'s pictures: one convex polygon under each drawing, the corner house\'s hull 8 vertices and some 14 % larger', async () => {
  setupEntities();
  await packDemo();
  try {
    // From the plan's table (2026-12-10): vertices kept and the area the hull adds.
    const expected = { barn45: { vertices: 4, added: 0 }, brickBuilding: { vertices: [6, 8], added: 0 }, cornerHouse: { vertices: 8, added: 0.137 } };
    for (const [name, want] of Object.entries(expected)) {
      const truth = inferredDemo(name);
      show(0, name, name, truth.pivot.x, truth.pivot.y);
      Collider.setOffset(0, 5, 5);
      assert.equal(Collider.fitToFootprint(0), true, name);
      assert.equal(Collider.shapeType[0], ShapeType.Polygon);
      assert.deepEqual([Collider.offsetX[0], Collider.offsetY[0]], [0, 0], 'the offset is the vertices\'');
      const poly = polygonOf(0);
      // By hand: the inferred outline in screen px is (x, y × its camera's floor), the sprite drawn on the pivot it was read around.
      const screen = truth.footprint.map(([x, y]) => [x, y * truth.floor]);
      const n = poly.length;
      if (Array.isArray(want.vertices)) assert.ok(n >= want.vertices[0] && n <= want.vertices[1], `${name}: ${n} vertices`);
      else assert.equal(n, want.vertices, `${name}: ${n} vertices`);
      assert.ok(area(poly) > 0, 'positive winding');
      for (const [x, y] of screen) assert.ok(insideConvex(poly, x, y, n === screen.length ? 0.01 : 0.6), `${name}: (${x.toFixed(1)}, ${y.toFixed(1)}) inside`);
      for (const [x, y] of poly) assert.ok(screen.some(([u, v]) => Math.abs(u - x) < 1e-3 && Math.abs(v - y) < 1e-3), `${name}: (${x}, ${y}) a corner of the outline`);
      const added = area(poly) / Math.abs(area(screen)) - 1;
      assert.ok(Math.abs(added - want.added) < 0.015, `${name}: the hull adds ${(added * 100).toFixed(1)} %`);
    }
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
  }
});

test('the same picture on another anchor, scaled and mirrored: the polygon moves, scales and flips with the drawing', async () => {
  setupEntities();
  await packDemo();
  try {
    const truth = inferredDemo('brickBuilding');
    show(0, 'brickBuilding', 'brickBuilding', truth.pivot.x, truth.pivot.y);
    Collider.fitToFootprint(0);
    const onPivot = polygonOf(0);
    for (const [ax, ay, sx, sy] of [[0.5, 1, 1, 1], [0.2, 0.5, 2, 2], [truth.pivot.x, truth.pivot.y, -1, 1], [0.5, 1, -1.5, 0.75]]) {
      show(1, 'brickBuilding', 'brickBuilding', ax, ay, sx, sy);
      assert.equal(Collider.fitToFootprint(1), true);
      const poly = polygonOf(1);
      assert.ok(area(poly) > 0, `positive winding at scale ${sx}, ${sy}`);
      // Every vertex where the drawing puts the pivot's vertex: (p + (pivot - anchor) × size) × scale.
      const moved = onPivot.map(([x, y]) => [(x + (truth.pivot.x - ax) * truth.w) * sx, (y + (truth.pivot.y - ay) * truth.h) * sy]);
      assert.equal(poly.length, moved.length);
      for (const [x, y] of moved) assert.ok(poly.some(([u, v]) => Math.abs(u - x) < 0.01 && Math.abs(v - y) < 0.01), `(${x}, ${y}) at ${ax}, ${ay}, ${sx}, ${sy}`);
    }
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
  }
});

test('a render\'s footprint from its json (the barn\'s): on its art\'s floor, around the sprite\'s anchor, either winding', () => {
  setupEntities();
  const truth = JSON.parse(readFileSync(new URL('../../demos/lightBenchScene/assets/granero.json', import.meta.url), 'utf8')).meta.light3d.footprints[4];
  const base = { contact: 400, heightPerRow: 1, artFloor: 0.6 };
  for (const footprint of [truth, truth.slice().reverse()]) {
    installAtlasJson(atlasJson({
      sheets: { barn: { animations: { side: ['barn_side'] } } },
      frames: { barn_side: { frame: { x: 0, y: 0, w: 432, h: 442 }, base, footprint } },
    }));
    try {
      show(0, 'barn', 'side', 0.3, 0.9, -1, 1);
      assert.equal(Collider.fitToFootprint(0), true);
      const poly = polygonOf(0);
      assert.ok(area(poly) > 0);
      const screen = truth.map(([x, y]) => [-x, y * 0.6]);
      // Its ten vertices, cut to Box2D's 8 by the corners whose loss takes the least.
      assert.equal(poly.length, 8);
      for (const [x, y] of screen) assert.ok(insideConvex(poly, x, y, 1.5), `(${x}, ${y})`);
      const share = area(poly) / Math.abs(area(screen));
      assert.ok(share > 0.99 && share < 1.0001, `${(share * 100).toFixed(2)} % of the plan`);
    } finally {
      SpriteSheetRegistry.clearForSceneUnload();
    }
  }
});

test('a frame without a footprint: false, the collider as it was, one warning a sheet\'s animation', () => {
  setupEntities();
  installAtlasJson(atlasJson({ sheets: { hero: { animations: { idle: 1, walk: 1 } } } }));
  const seen = [];
  const warn = console.warn;
  console.warn = (m) => seen.push(String(m));
  try {
    Collider.setWidth(0, 30);
    show(0, 'hero', 'idle', 0.5, 0.5);
    assert.equal(Collider.fitToFootprint(0), false);
    assert.equal(Collider.fitToFootprint(0), false);
    show(0, 'hero', 'walk', 0.5, 0.5);
    assert.equal(Collider.fitToFootprint(0), false);
    assert.equal(Collider.shapeType[0], ShapeType.Box);
    assert.equal(Collider.width[0], 30);
  } finally {
    console.warn = warn;
    SpriteSheetRegistry.clearForSceneUnload();
  }
  assert.equal(seen.filter((m) => m.includes('fitToFootprint')).length, 2, seen.join('\n'));
  assert.match(seen[0], /"hero" animation 0 has no footprint/);
});

test('a baked atlas gives the same footprints as the packed one; a bake from before gives them around the sprite\'s anchor', async () => {
  setupEntities();
  const packed = await packDemo();
  try {
    const read = (atlas) => {
      SpriteSheetRegistry.installAtlas(atlas);
      return ['barn45', 'brickBuilding', 'cornerHouse'].map((name) => {
        const id = SpriteSheetRegistry.spritesheetNameToId.get(name);
        const f = SpriteSheetRegistry.footprintOf(id, 0);
        return { ...f, points: [...f.points] };
      });
    };
    const fromPack = read(packed);
    for (const f of fromPack) assert.ok(f.floorScaleY > 0 && f.anchorX > 0 && f.anchorY > 0, 'each with its floor and its pivot');
    const bytes = await encodeAtlasFile({ atlas: packed, characters: {} });
    const baked = (await decodeAtlasFile(bytes.buffer, 'bigAtlas.bin')).atlas;
    assert.deepEqual(read(baked), fromPack);
    // An older bake's rows: zeros past the count.
    const rows = baked.footprintRows;
    for (let at = 0; at < rows.length; at += 36) rows.fill(0, at + 1, at + 4);
    const old = read(baked);
    for (const f of old) assert.ok(Number.isNaN(f.anchorX) && f.floorScaleY > 0);
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
  }
});

/** A 10 x 3 m house at 30 px a metre, walls 3 m, turned `deg`: its picture, drawn with the 2:1 camera (as N-571's test). */
function housePicture(deg) {
  const g = 0.5;
  const hs = 0.75;
  const t = (deg * Math.PI) / 180;
  const plan = [[-150, -45], [150, -45], [150, 45], [-150, 45]].map(([x, y]) => [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t)]);
  const W = 340;
  const H = 300;
  const ax = W / 2;
  const ay = 200;
  const pts = [];
  for (const [x, y] of plan) pts.push([ax + x, ay + y * g], [ax + x, ay + y * g - 90 * hs]);
  const hull = convexOutline(pts.flat(), pts.length);
  const outline = [];
  for (let k = 0; k < hull.length; k += 2) outline.push([hull[k], hull[k + 1]]);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (insideConvex(outline, i + 0.5, j + 0.5, 0)) data.fill(200, (j * W + i) * 4, (j * W + i) * 4 + 4);
  return { data, W, H, plan, ax, ay, g, hs };
}

test('a long house (10 x 3 m) whose lowest point is off the middle: its collider covers its plan from 5 to 75 degrees', async () => {
  const { MemImage, memPng, withFetch, withMemCanvas } = await import('./startupAtlasFixtures.mjs');
  const { buildBigAtlas } = await import('../../src/core/atlas/atlasBuild.js');
  setupEntities();
  for (const deg of [5, 20, 45, 60, 75]) {
    const { data, W, H, plan, ax, ay, g, hs } = housePicture(deg);
    const json = { frames: { house: { frame: { x: 0, y: 0, w: W, h: H }, pivot: { x: ax / W, y: ay / H } } }, animations: { house: ['house'] } };
    const files = { '/h.json': JSON.stringify(json), '/h.png': memPng(new MemImage(W, H, data)) };
    const spritesheets = { h: { json: '/h.json', png: '/h.png', isometricPrism: true } };
    const options = { maxAtlasWidth: 1024, maxAtlasHeight: 1024, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0, sceneFloorScaleY: g, sceneHeightScaleY: hs };
    const packed = await withMemCanvas(() => withFetch(files, () => buildBigAtlas({ spritesheets }, options)));
    SpriteSheetRegistry.installAtlas(packed.atlas);
    try {
      show(0, 'h', 'house', ax / W, ay / H);
      assert.equal(Collider.fitToFootprint(0), true, `${deg}°`);
      const poly = polygonOf(0);
      const screen = plan.map(([x, y]) => [x, y * g]);
      const share = area(poly) / Math.abs(area(screen));
      assert.ok(share > 0.85 && share < 1.05, `${deg}°: ${(share * 100).toFixed(0)} % of the plan`);
      // Every corner of the plan within 0.2 m (6 px, by the floor) of the collider.
      for (const [x, y] of screen) assert.ok(insideConvex(poly, x, y, 6 * g + 3), `${deg}°: corner (${x.toFixed(0)}, ${y.toFixed(0)})`);
    } finally {
      SpriteSheetRegistry.clearForSceneUnload();
    }
  }
});

test('in the shipped Box2D, a ball rolled at the brick building from every side stops at its drawn walls', async () => {
  setupEntities();
  await packDemo();
  let poly;
  try {
    const truth = inferredDemo('brickBuilding');
    show(0, 'brickBuilding', 'brickBuilding', truth.pivot.x, truth.pivot.y);
    assert.equal(Collider.fitToFootprint(0), true);
    poly = polygonOf(0);
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
  }
  const { fn, memory } = instantiateBox2dWasm([], { pages: 1024 });
  const world = fn('create_world')(0, 0, 100, 30, 0.7, 3, 4000, 1);
  assert.ok(fn('bind_game_buffers')(64));
  const vertices = fn('malloc')(poly.length * 8);
  new Float32Array(memory.buffer, vertices, poly.length * 2).set(poly.flat());
  const X = 1000;
  const Y = 1000;
  const rest = [0, 0, 1, 0.6, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, 0];
  assert.ok(fn('create_body_polygon')(world, 0, X, Y, 0, vertices, poly.length, ...rest, 0) >= 0);
  const R = 8;
  const balls = [];
  for (let k = 0; k < 12; k++) {
    const a = (k * Math.PI) / 6;
    const x = X + 400 * Math.cos(a);
    const y = Y + 400 * Math.sin(a);
    const slot = fn('create_body_circle')(world, 1, x, y, 0, R, 0, 0, 1, 0, 0, 0, 0, 1, -300 * Math.cos(a), -300 * Math.sin(a), 0, 0, 0, 1, 0xffffffff, 0, 0, k + 1);
    assert.ok(slot >= 0);
    balls.push({ slot, a });
  }
  const cap = fn('get_body_capacity')();
  const state = () => new Float32Array(memory.buffer, fn('get_state_byte_offset')(), cap * 6);
  const nearest = balls.map(() => Infinity);
  for (let s = 0; s < 240; s++) {
    fn('step_world')(world, 1 / 60, 4);
    const f = state();
    balls.forEach(({ slot, a }, b) => {
      const out = outside(poly, f[slot] - X, f[cap + slot] - Y);
      assert.ok(out > R - 2, `step ${s}: the ball from ${((a * 180) / Math.PI).toFixed(0)}° is ${out.toFixed(2)} px from the wall`);
      nearest[b] = Math.min(nearest[b], out);
    });
  }
  // Each one reached the wall.
  nearest.forEach((d, b) => assert.ok(d < R + 1, `the ball from ${b * 30}° came no nearer than ${d.toFixed(1)} px`));
});
