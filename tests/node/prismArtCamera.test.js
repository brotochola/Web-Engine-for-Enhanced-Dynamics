// N-570 (FOOTPRINT_COLLIDER_PLAN.md step 5): the camera an isometric picture was drawn for, read from its square front
// corner (floorScaleY = sqrt of its two floor edges' slopes on the screen), and the sheet's warning when it does not match
// the camera its pictures are read with. On the Isometric Prisms demo's pictures and on boxes drawn here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { floorScaleFromCorner, inferPrism } from '../../src/core/atlas/prismInference.js';
import { ART_CAMERA_SLACK } from '../../src/core/atlas/sourceFrames.js';
import { convexOutline } from '../../src/core/footprintCollider.js';
import { decodePng } from '../../demos/lightBenchScene/tools/png.mjs';

const DEMO = new URL('../../demos/isometricPrismScene/assets/', import.meta.url);

function demoFootprint(name, floorScaleY) {
  const { frames, meta } = JSON.parse(readFileSync(new URL(`${name}.json`, DEMO), 'utf8'));
  const { width, height, data } = decodePng(readFileSync(new URL(`${name}.png`, DEMO)));
  const spec = { anchorX: frames[name].pivot.x, anchorY: frames[name].pivot.y, ...meta.artCamera, floorScaleY };
  return { prism: inferPrism({ data, x: 0, y: 0, width, height }, { x: 0, y: 0, w: width, h: height }, null, spec), meta };
}

/** Whether (x, y) lies inside a convex polygon of positive winding (x, y flat). */
function inside(hull, x, y) {
  const n = hull.length / 2;
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n;
    if ((hull[j * 2] - hull[k * 2]) * (y - hull[k * 2 + 1]) - (hull[j * 2 + 1] - hull[k * 2 + 1]) * (x - hull[k * 2]) < 0) return false;
  }
  return true;
}

/** A box of w x d floor px and `z` high, turned `deg`, drawn with the camera (g, hs): the picture's RGBA, its size and anchor. */
function boxPicture(deg, g, hs, w = 120, d = 80, z = 60) {
  const t = (deg * Math.PI) / 180;
  const plan = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]]
    .map(([x, y]) => [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t)]);
  const W = 220;
  const H = 220;
  const ax = W / 2;
  const ay = 150;
  const pts = [];
  for (const [x, y] of plan) pts.push(ax + x, ay + y * g, ax + x, ay + y * g - z * hs);
  const hull = convexOutline(pts, pts.length / 2);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (inside(hull, i + 0.5, j + 0.5)) data.fill(200, (j * W + i) * 4, (j * W + i) * 4 + 4);
  return { data, W, H, ax, ay };
}

test('the demo\'s pictures read the cameras worked out by hand, whatever camera they are read with', () => {
  // FOOTPRINT_COLLIDER_PLAN.md step 5's table: 0.736, 0.505 and 0.543 by hand from the footprints.
  const want = { barn45: 0.736, brickBuilding: 0.498, cornerHouse: 0.540 };
  for (const [name, value] of Object.entries(want)) {
    for (const g of [0.5, 0.736, 0.9]) {
      const { prism } = demoFootprint(name, g);
      const read = floorScaleFromCorner(prism.footprint, g);
      assert.ok(Math.abs(read - value) < 0.003, `${name} read with ${g}: ${read.toFixed(4)}`);
    }
  }
  const { meta } = demoFootprint('cornerHouse', 0.5);
  // The corner house's bays on its front: 6 % under its artCamera, inside the slack; the other two within 1 %.
  assert.ok(Math.abs(0.540 / meta.artCamera.floorScaleY - 1) < ART_CAMERA_SLACK);
});

test('a box turned 10 to 80 degrees reads the camera it was drawn with, within 6 % (the slack is 15)', () => {
  for (const [g, hs] of [[0.5, 0.75], [0.577, 0.816], [0.736, 0.75], [0.3, 0.9]]) {
    for (const deg of [10, 25, 40, 55, 70, 80]) {
      const { data, W, H, ax, ay } = boxPicture(deg, g, hs);
      const prism = inferPrism({ data, x: 0, y: 0, width: W, height: H }, { x: 0, y: 0, w: W, h: H }, null,
        { anchorX: ax / W, anchorY: ay / H, floorScaleY: 0.6, heightScaleY: 0.8 });
      assert.ok(prism?.footprint, `${g}, ${deg}°`);
      const read = floorScaleFromCorner(prism.footprint, 0.6);
      assert.ok(Math.abs(read / g - 1) < 0.06, `drawn with ${g}, turned ${deg}°: read ${read.toFixed(3)}`);
    }
  }
});

test('floorScaleFromCorner says nothing of a plan with no front corner below its sides', () => {
  assert.ok(Number.isNaN(floorScaleFromCorner([[0, 0], [10, 0], [10, 10]], 0.5)));
  assert.ok(Number.isNaN(floorScaleFromCorner([[0, 0], [10, 0]], 0.5)));
});

/** One isometric sheet of boxes turned 20, 35 and 60 degrees, drawn with the camera `g`, packed with `options`; the warnings. */
async function packBoxes(g, entry, options) {
  const { MemImage, memPng, withFetch, withMemCanvas } = await import('./startupAtlasFixtures.mjs');
  const { buildBigAtlas } = await import('../../src/core/atlas/atlasBuild.js');
  const frames = {};
  const W = 220;
  const sheet = new Uint8ClampedArray(W * 3 * 220 * 4);
  [20, 35, 60].forEach((deg, k) => {
    const { data, H, ax, ay } = boxPicture(deg, g, 0.75);
    for (let j = 0; j < H; j++) sheet.set(data.subarray(j * W * 4, (j + 1) * W * 4), (j * W * 3 + k * W) * 4);
    frames[`box${k}`] = { frame: { x: k * W, y: 0, w: W, h: H }, pivot: { x: ax / W, y: ay / H } };
  });
  const json = { frames, animations: { boxes: Object.keys(frames) } };
  const files = { '/b.json': JSON.stringify(json), '/b.png': memPng(new MemImage(W * 3, 220, sheet)) };
  const spritesheets = { boxes: { json: '/b.json', png: '/b.png', isometricPrism: true, ...entry } };
  const opts = { maxAtlasWidth: 1024, maxAtlasHeight: 1024, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0, ...options };
  const seen = [];
  const warn = console.warn;
  console.warn = (m) => seen.push(String(m));
  try {
    await withMemCanvas(() => withFetch(files, () => buildBigAtlas({ spritesheets }, opts)));
  } finally {
    console.warn = warn;
  }
  return seen.filter((m) => m.includes('front corners'));
}

test('a sheet drawn for another camera than the one it is read with warns once, with the number read; a right one is silent', async () => {
  const barn = { sceneFloorScaleY: 0.736, sceneHeightScaleY: 0.75 };
  const pixel = { sceneFloorScaleY: 0.5, sceneHeightScaleY: 0.75 };
  // 2:1 art in a scene of the barn's camera, no artCamera: one warning naming about 0.5 and the scene's camera.
  const wrong = await packBoxes(0.5, {}, barn);
  assert.equal(wrong.length, 1);
  assert.match(wrong[0], /spritesheet "boxes"/);
  assert.match(wrong[0], /floorScaleY 0\.736 \(the scene's camera\)/);
  assert.match(wrong[0], /about 0\.(49|50|51)\d/);
  assert.match(wrong[0], /artCamera/);
  // Its artCamera said: read with it, silent. In a scene of its own camera: silent.
  assert.deepEqual(await packBoxes(0.5, { artCamera: { floorScaleY: 0.5, heightScaleY: 0.75 } }, barn), []);
  assert.deepEqual(await packBoxes(0.5, {}, pixel), []);
  // An artCamera that is wrong: named as the sheet's.
  const wrongArt = await packBoxes(0.5, { artCamera: { floorScaleY: 0.8, heightScaleY: 0.6 } }, pixel);
  assert.equal(wrongArt.length, 1);
  assert.match(wrongArt[0], /\(its artCamera\)/);
});
