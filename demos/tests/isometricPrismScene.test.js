import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import '../../tests/helpers/registerWebRoot.mjs';

// The Isometric Prisms demo (demos/isometricPrismScene): what the engine reads from its three pictures (the inference on
// the real art, eaves, cornices and awnings included), the barn's inferred plan against its 3D render's, each picture's
// camera and anchor, and what the mouse grabs. The light and the shadows themselves are seen in Chromium.

const { inferPrism, prismMapsFor } = await import('../../src/core/atlas/prismInference.js');
const { createHash } = await import('node:crypto');
const { decodePng } = await import('../lightBenchScene/tools/png.mjs');
const { BUILDINGS, CAMERAS, IsometricPrismScene, pickThing } = await import('../../demos/isometricPrismScene/isometricPrismScene.js');

const asset = (file) => new URL(`../isometricPrismScene/assets/${file}`, import.meta.url);
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** The prism the engine reads from one of the demo's pictures, around its json's pivot, with its json's camera. */
function inferred(name) {
  const { frames, meta } = json(asset(`${name}.json`));
  const frame = frames[name];
  const { width, height, data } = decodePng(readFileSync(asset(`${name}.png`)));
  const pixels = { data, x: 0, y: 0, width, height };
  const spec = { anchorX: frame.pivot.x, anchorY: frame.pivot.y, ...meta.artCamera };
  const prism = inferPrism(pixels, { x: 0, y: 0, w: width, h: height }, null, spec);
  assert.ok(prism !== null, `${name} shows a prism`);
  const xs = prism.footprint.map((p) => p[0]);
  const ys = prism.footprint.map((p) => p[1]);
  return { ...prism, width: Math.max(...xs) - Math.min(...xs), depth: Math.max(...ys) - Math.min(...ys),
    centre: [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2] };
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

test('each picture says the camera it was drawn for, and each building is drawn on its json\'s pivot', () => {
  const cameraOf = { cornerHouse: CAMERAS.iso, brickBuilding: CAMERAS.pixel, barn45: CAMERAS.barn };
  for (const [name, camera] of Object.entries(cameraOf)) {
    const { meta, frames } = json(asset(`${name}.json`));
    assert.ok(Math.abs(meta.artCamera.floorScaleY - camera.floorScaleY) < 1e-9, `${name}'s floor`);
    assert.ok(Math.abs(meta.artCamera.heightScaleY - camera.heightScaleY) < 1e-9, `${name}'s heights`);
    const building = BUILDINGS.find((b) => b.sheet === name);
    assert.deepEqual([building.anchorX, building.anchorY], [frames[name].pivot.x, frames[name].pivot.y]);
    assert.equal(IsometricPrismScene.assets.spritesheets[name].isometricPrism, true);
  }
  // The rendered barn keeps its maps (no inference), the 45° frame alone in the atlas.
  const rendered = IsometricPrismScene.assets.spritesheets.granero;
  assert.equal(rendered.isometricPrism, undefined);
  assert.ok(rendered.heightMap && rendered.normalMap);
  assert.equal(rendered.excludeAnimations.length, 31);
  assert.ok(!rendered.excludeAnimations.includes('granero_4'));
});

test('the corner house and the brick building: walls hundreds of px high, their awnings and cornices not taken for walls', () => {
  // Before the overhangs were read (the outermost columns taken as walls), these came out 1 and 13 px high.
  const house = inferred('cornerHouse');
  assert.ok(house.height > 320 && house.height < 360, `corner house ${house.height.toFixed(1)} px high`);
  assert.ok(house.width > 150 && house.width < 170 && house.depth > 135 && house.depth < 160, `${house.width} x ${house.depth}`);
  const brick = inferred('brickBuilding');
  assert.ok(brick.height > 340 && brick.height < 370, `brick building ${brick.height.toFixed(1)} px high`);
  assert.ok(brick.width > 185 && brick.width < 205 && brick.depth > 185 && brick.depth < 205, `${brick.width} x ${brick.depth}`);
  // The pivots are the plans' centres.
  for (const p of [house, brick]) assert.ok(Math.abs(p.centre[0]) < 2 && Math.abs(p.centre[1]) < 2, `centre ${p.centre}`);
});

test('the barn: its picture alone gives about the plan and the wall height its 3D render has', () => {
  const barn = inferred('barn45');
  const render = json(new URL('../lightBenchScene/assets/granero.json', import.meta.url)).meta.light3d;
  // The render's walls stand 121 px (its hull's eaves); the gambrel roof over them is cut flat (the documented limit).
  const eaves = 121.1;
  assert.ok(Math.abs(barn.height - eaves) < 0.05 * eaves, `inferred ${barn.height.toFixed(1)} px against ${eaves}`);
  // Every corner of the render's plan for this frame lies near the inferred outline, and the other way round.
  const truth = render.footprints[4];
  for (const [x, y] of truth) assert.ok(toOutline(barn.footprint, x, y) < 14, `render (${x}, ${y}) near the inferred plan`);
  for (const [x, y] of barn.footprint) assert.ok(toOutline(truth, x, y) < 14, `inferred (${x.toFixed(0)}, ${y.toFixed(0)}) near the render's`);
  assert.ok(barn.footprint.length <= 6, `a diamond keeps few vertices (${barn.footprint.length})`);
});

// What the inference read from the three pictures before the front-on check (N-571, 2026-12-12): footprint, height and the
// first 16 hex of the sha256 of its height map then its normal map.
const BEFORE_FRONT_ON = {
  barn45: { footprint: [[-206, -14.93731584116403], [8.5, 199.61436054877552], [199, 9.505280203259463], [-15.5, -205.0463961866801]], height: 122.39659380419403, maps: '1f5590823bfa94b5' },
  brickBuilding: { footprint: [[-98.5008, 15.98879999999997], [-37.0008, 79.98879999999997], [-18.000799999999998, 97.98879999999997], [-15.000799999999998, 97.98879999999997], [98.4992, -16.01120000000003], [36.9992, -80.01120000000003], [17.999200000000002, -98.01120000000003], [14.999200000000002, -98.01120000000003]], height: 355.64776582080947, maps: '211af08fda81926d' },
  cornerHouse: { footprint: [[-79.49600000000001, 0.8729536070146486], [-63.99600000000001, 7.801156837290157], [-51.99600000000001, 28.585766528116682], [-23.99600000000001, 49.37037621894321], [-17.99600000000001, 70.15498590976974], [-10.99600000000001, 73.61908752490748], [24.00399999999999, 68.42293510220085], [26.00399999999999, 51.10242702651208], [79.50399999999999, -0.8590972005542284], [64.00399999999999, -7.787300430829736], [52.00399999999999, -28.571910121656263], [24.00399999999999, -49.35651981248279], [18.00399999999999, -70.14112950330932], [11.00399999999999, -73.60523111844707], [-23.99600000000001, -68.40907869574043], [-25.99600000000001, -51.08857062005166]], height: 338.02958450407857, maps: 'e05f5c839db0c3be' },
};

test('the front-on check (N-571) leaves the three angled pictures bit for bit as they were read, their maps too', () => {
  for (const [name, before] of Object.entries(BEFORE_FRONT_ON)) {
    const { frames, meta } = json(asset(`${name}.json`));
    const { width, height, data } = decodePng(readFileSync(asset(`${name}.png`)));
    const pixels = { data, x: 0, y: 0, width, height };
    const maps = prismMapsFor(pixels);
    const spec = { anchorX: frames[name].pivot.x, anchorY: frames[name].pivot.y, ...meta.artCamera };
    const prism = inferPrism(pixels, { x: 0, y: 0, w: width, h: height }, null, spec, maps);
    assert.deepEqual(prism, { footprint: before.footprint, height: before.height }, name);
    const hash = createHash('sha256').update(maps.heights.data).update(maps.normals.data).digest('hex').slice(0, 16);
    assert.equal(hash, before.maps, `${name}'s maps`);
  }
});

test('the mouse grabs a lamp along its post and a building near the middle of its plan, the nearest first', () => {
  const lamp = { kind: 'lamp', x: 100, y: 300 };
  const building = { kind: 'building', x: 200, y: 300 };
  assert.equal(pickThing([lamp, building], 104, 240), lamp); // halfway up the post
  assert.equal(pickThing([lamp, building], 100, 330), null); // below the lamp's foot
  assert.equal(pickThing([lamp, building], 250, 320), building);
  assert.equal(pickThing([lamp, building], 330, 300), null);
  assert.equal(pickThing([lamp, building], 112, 300), lamp); // nearer the lamp than the building
});
