// E-603: frames that draw one part with normals that are alike keep one normal map (sharedNormals.js, on the twin page
// paintMapsPage makes): who joins whom, the texels a joined window lacks, and what a frame reads in the end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paintMapsPage } from '../../src/core/atlas/twinPage.js';
import { twinPageTexel } from '../../src/render/spriteMaps.js';
import { packedFrame } from '../helpers/atlas.mjs';
import { MemImage, packByName, withMemCanvas } from './startupAtlasFixtures.mjs';

const DEG = Math.PI / 180;
const OPAQUE = 255;

/** A normal `degrees` off the camera's, towards `turn` (degrees, 0 right). */
const tilted = (degrees, turn = 0) => [
  Math.sin(degrees * DEG) * Math.cos(turn * DEG), Math.sin(degrees * DEG) * Math.sin(turn * DEG), Math.cos(degrees * DEG),
];
const angleBetween = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) / DEG;

/**
 * One frame of a sheet of its own, drawing `part` (null: its sheet says none), as buildBigAtlas hands it to the twin page.
 * `normalAt(x, y)`, in the part's space, gives its normal there, or null where it is transparent. Its sheet's rectangle is
 * `box` in that space ({ x, y, w, h }), trimmed to its opaque pixels as the atlas trims it.
 */
function frameOf(name, part, box, normalAt, mapImage = 'normalImg') {
  const colour = new Uint8ClampedArray(box.w * box.h * 4);
  const normal = new Uint8ClampedArray(box.w * box.h * 4);
  let x0 = box.w;
  let y0 = box.h;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      const n = normalAt(box.x + x, box.y + y);
      if (n === null) continue;
      const p = (y * box.w + x) * 4;
      colour.set([90, 90, 90, OPAQUE], p);
      normal.set([...n.map((v) => Math.round((v + 1) * 127.5)), OPAQUE], p);
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  }
  const image = (data) => ({ data, x: 0, y: 0, width: box.w, height: box.h });
  const maps = { heightImg: null, normalImg: null, reliefImg: null, maxHeight: 0, key: name, heightScale: 1, [mapImage]: image(normal) };
  return packedFrame({
    name, maps, box, normalAt,
    part: part === null ? null : { name: part, x: box.x, y: box.y },
    sourceImg: image(colour),
    frameRect: { x: 0, y: 0, w: box.w, h: box.h },
    sourceRect: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
    sourceX: x0, sourceY: y0, sourceWidth: box.w, sourceHeight: box.h,
  });
}

/** Paints the page with a limit given in degrees, as this file measures (the engine takes radians). */
const paint = (frames, degrees) => paintMapsPage(frames, 256, 256, degrees * DEG);

/** The frame's opaque pixels, each with its own normal and the one its window holds: the mean angle and the worst. */
function read(page, d) {
  let sum = 0;
  let worst = 0;
  let count = 0;
  for (let y = 0; y < d.sourceRect.h; y++) {
    for (let x = 0; x < d.sourceRect.w; x++) {
      const own = d.normalAt(d.box.x + d.sourceX + x, d.box.y + d.sourceY + y);
      if (own === null) continue;
      const held = twinPageTexel(page.texels, page.width, page.height, d.mapsAt.x + x, d.mapsAt.y + y, 'heightAndNormal');
      assert.ok(held.present, `${d.name}: no normal under its opaque pixel ${x}, ${y}`);
      const angle = angleBetween(own, held.normal);
      sum += angle;
      worst = Math.max(worst, angle);
      count++;
    }
  }
  return { mean: sum / count, worst };
}

/** How many windows hold normals: a frame's place in its part's space over the page's, whatever its trim. */
const windowsOf = (frames) => new Set(frames.map((d) => `${d.mapsAt.x - d.sourceX - d.box.x},${d.mapsAt.y - d.sourceY - d.box.y}`)).size;

/** The octahedral bytes' own error, over which a difference is the sharing's. */
const ROUNDING = 1.2;
const CELL = { x: 10, y: 20, w: 16, h: 16 };
const disc = (n, cx = 18, cy = 28, r = 6) => (x, y) => ((x - cx) ** 2 + (y - cy) ** 2 <= r * r ? n : null);

test('one part, normals within the limit: one window, read by both', () => {
  const frames = [frameOf('a', 'torso', CELL, disc(tilted(20))), frameOf('b', 'torso', CELL, disc(tilted(28)))];
  const page = paint(frames, 10);
  assert.equal(windowsOf(frames), 1);
  assert.ok(read(page, frames[0]).worst < ROUNDING, 'the one that lends its map reads its own');
  assert.ok(Math.abs(read(page, frames[1]).mean - 8) < ROUNDING);
});

test('past the limit, at 0, or with no part said, each keeps its own map', () => {
  const pair = (degrees, part) => [frameOf('a', part, CELL, disc(tilted(20))), frameOf('b', part, CELL, disc(tilted(20 + degrees)))];
  for (const [frames, limit] of [[pair(18, 'torso'), 15], [pair(8, 'torso'), 0], [pair(8, null), 15]]) {
    const page = paint(frames, limit);
    assert.equal(windowsOf(frames), 2);
    for (const d of frames) assert.ok(read(page, d).worst < ROUNDING);
  }
  // Identical maps are one window whatever the limit and the parts.
  const same = [frameOf('a', null, CELL, disc(tilted(20))), frameOf('b', 'torso', CELL, disc(tilted(20))), frameOf('c', 'legs', CELL, disc(tilted(20)))];
  paint(same, 0);
  assert.equal(windowsOf(same), 1);
});

test('two parts of other names never join, however alike', () => {
  const frames = [frameOf('a', 'torso', CELL, disc(tilted(20))), frameOf('b', 'legs', CELL, disc(tilted(21)))];
  paint(frames, 15);
  assert.equal(windowsOf(frames), 2);
});

test('the pixels the shared map lacks take the normals of the frame itself', () => {
  // The last two stick out of the first, to the left and upwards, and lean the other way there: its window grows both
  // ways after the second, smaller than it, has joined.
  const bar = (inside) => (x, y) => (!inside(x, y) ? null : x < 12 || y < 22 ? tilted(40, 180) : tilted(24));
  const frames = [
    frameOf('body', 'torso', CELL, disc(tilted(20))),
    frameOf('thin', 'torso', CELL, disc(tilted(17), 18, 28, 5)),
    frameOf('arm', 'torso', CELL, bar((x, y) => x >= 10 && x < 23 && y >= 27 && y < 30)),
    frameOf('neck', 'torso', CELL, bar((x, y) => x >= 17 && x < 19 && y >= 20 && y < 31)),
  ];
  const page = paint(frames, 10);
  assert.equal(windowsOf(frames), 1);
  assert.ok(read(page, frames[0]).worst < ROUNDING);
  for (const d of frames.slice(1)) assert.ok(read(page, d).worst < 4 + ROUNDING, `${d.name}: what sticks out reads its own normals, not 60 degrees off`);
});

test('a frame whose filling takes as much room as a window of its own keeps its own', () => {
  const far = { x: 60, y: 20, w: 16, h: 16 };
  const frames = [frameOf('a', 'arm', CELL, disc(tilted(20))), frameOf('b', 'arm', far, disc(tilted(20.5), 68))];
  paint(frames, 15);
  assert.equal(windowsOf(frames), 2);
});

test('a small region far off keeps its map apart, though the mean is within the limit', () => {
  const crossed = (x, y) => (disc(0)(x, y) === null ? null : x < 14 ? tilted(80) : tilted(1));
  const frames = [frameOf('a', 'torso', CELL, disc(tilted(0))), frameOf('b', 'torso', CELL, crossed)];
  const page = paint(frames, 15);
  assert.equal(windowsOf(frames), 2);
  assert.ok(read(page, frames[1]).worst < ROUNDING);
});

test('frames are laid over each other by their part\'s space, whatever their rectangle and trim', () => {
  // The normals turn with the place in the part, so a window read a pixel off is 15 degrees wrong at once.
  const dome = (x, y) => (Math.abs(x - 18) < 5 && Math.abs(y - 28) < 4 ? tilted(45, (x - 18) * 15) : null);
  const shorter = (x, y) => (y < 29 ? dome(x, y) : null);
  const frames = [
    frameOf('a', 'torso', CELL, dome),
    frameOf('b', 'torso', { x: 13, y: 23, w: 11, h: 9 }, shorter),
    frameOf('c', 'torso', { x: 5, y: 18, w: 20, h: 16 }, (x, y) => (x > 15 ? dome(x, y) : null)),
  ];
  const page = paint(frames, 5);
  assert.equal(windowsOf(frames), 1);
  for (const d of frames) assert.ok(read(page, d).worst < ROUNDING, d.name);
});

test('a part without a name or a whole pixel is no part', () => {
  for (const part of ['torso', { name: 'torso' }, { name: 'torso', x: 1.5, y: 2 }, { x: 10, y: 20 }]) {
    const frames = [frameOf('a', 'torso', CELL, disc(tilted(20))), frameOf('b', 'torso', CELL, disc(tilted(22)))];
    const page = paint(frames.map((d) => Object.assign(d, { part })), 15);
    assert.equal(windowsOf(frames), 2);
    for (const d of frames) assert.ok(read(page, d).worst < ROUNDING);
  }
});

test('maps with heights share by identity alone: heights are not compared', () => {
  const pair = [frameOf('a', 'crate', CELL, disc(tilted(20)), 'heightImg'), frameOf('b', 'crate', CELL, disc(tilted(20.8)), 'heightImg')];
  paint(pair, 60);
  assert.equal(windowsOf(pair), 2);
});

test('a crowd at random: every opaque pixel reads a normal, and no frame is past the limit', () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (const limit of [5, 15, 30]) {
    const frames = [];
    for (let i = 0; i < 60; i++) {
      const box = { x: Math.floor(random() * 8), y: Math.floor(random() * 8), w: 20, h: 20 };
      const [cx, cy, r] = [box.x + 6 + random() * 8, box.y + 6 + random() * 8, 2 + random() * 5];
      const [lean, turn] = [random() * 40, random() * 60];
      const shape = (x, y) => ((x - cx) ** 2 + (y - cy) ** 2 <= r * r ? tilted(lean + (x + y) % 5, turn) : null);
      frames.push(frameOf(`f${i}`, `part${i % 3}`, box, shape));
      // The same drawing under another part's name: it reads the window of the first wherever that one went.
      if (i % 10 === 0) frames.push(frameOf(`f${i} again`, 'another part', box, shape));
    }
    const page = paint(frames, limit);
    assert.ok(windowsOf(frames) < frames.length - 6, `${limit}: some joined`);
    for (const d of frames) {
      const { mean } = read(page, d);
      assert.ok(mean <= limit + ROUNDING, `${limit}: ${d.name} is ${mean} degrees off`);
    }
  }
});

/** Two decoded sheets whose jsons say the part of their one frame, as scene.js hands an .lpc's over. */
function partSheets(degrees) {
  const spritesheets = {};
  for (const [name, lean] of [['m', 20], ['w', 20 + degrees]]) {
    const d = frameOf(name, 'torso', CELL, disc(tilted(lean)));
    spritesheets[name] = {
      img: new MemImage(16, 16, d.sourceImg.data), pieces: true,
      maps: { ...d.maps, normalImg: new MemImage(16, 16, d.maps.normalImg.data) },
      jsonData: { frames: { r: { frame: d.frameRect, part: d.part } }, animations: { r: ['r'] } },
    };
  }
  return spritesheets;
}

const build = (spritesheets, options) => withMemCanvas(() => packByName(
  { spritesheets }, { maxAtlasWidth: 64, maxAtlasHeight: 64, ...options },
));

test('assets.shareNormalsWithinAngle: π/12 (15°) by default, 0 keeps every map that is not the same', async () => {
  const at = (packed) => [packed.json.frames.m_r.maps, packed.json.frames.w_r.maps];
  const [m, w] = at(await build(partSheets(12), {}));
  assert.deepEqual(m, w, 'one window');
  assert.notDeepEqual(...at(await build(partSheets(17), {})));
  assert.notDeepEqual(...at(await build(partSheets(12), { shareNormalsWithinAngle: 0 })));
  assert.notDeepEqual(...at(await build(partSheets(12), { shareNormalsWithinAngle: 0.17 })));
});

test('assets.shareNormalsWithinAngle that is no angle fails the load, saying what it takes', async () => {
  for (const bad of [-1, 3.15, 15, NaN, '0.2', true, null]) {
    await assert.rejects(build(partSheets(5), { shareNormalsWithinAngle: bad }), /shareNormalsWithinAngle is the mean angle, in radians.*0 .* to Math\.PI/);
  }
});
