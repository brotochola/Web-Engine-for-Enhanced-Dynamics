// A sheet its exporter trimmed (TexturePacker's trimmed, spriteSourceSize, sourceSize) is drawn as the sheet it was
// trimmed from: each frame where it lies in the frame it was cut from, so an animation does not jump about its anchor.
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildBigAtlas } from '../../src/core/atlas/atlasBuild.js';
import { exportedFrame } from '../../src/core/atlas/atlasFrames.js';
import { MemImage, withMemCanvas } from './startupAtlasFixtures.mjs';

const W = 40;
const H = 48;
const OPTIONS = { maxAtlasWidth: 512, maxAtlasHeight: 512, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0, builtins: [] };
/** Where each frame's picture lies in its 40 × 48 frame: a figure that steps about. */
const PICTURES = [{ x: 12, y: 8, w: 14, h: 40 }, { x: 3, y: 20, w: 30, h: 22 }, { x: 0, y: 0, w: 40, h: 48 }];

/** The three frames in a row, `cell(p)` the size of each on the sheet; a picture opaque, each texel its own colour. */
function sheet(trimmed) {
  const image = new MemImage(W * 3, H);
  const frames = {};
  PICTURES.forEach((p, k) => {
    const left = W * k + (trimmed ? 0 : p.x);
    const top = trimmed ? 0 : p.y;
    for (let y = 0; y < p.h; y++) {
      for (let x = 0; x < p.w; x++) image.data.set([40 * k + x, y, 90, 255], ((top + y) * image.width + left + x) * 4);
    }
    frames[`f${k}`] = trimmed
      ? { frame: { x: W * k, y: 0, w: p.w, h: p.h }, trimmed: true, spriteSourceSize: { ...p }, sourceSize: { w: W, h: H } }
      : { frame: { x: W * k, y: 0, w: W, h: H } };
  });
  return { img: image, jsonData: { frames, animations: { walk: ['f0', 'f1', 'f2'] } } };
}

const pack = (hero) => withMemCanvas(() => buildBigAtlas({ spritesheets: { hero } }, OPTIONS));

test('a sheet exported trimmed packs as the sheet it was trimmed from', async () => {
  const whole = await pack(sheet(false));
  const trimmed = await pack(sheet(true));
  assert.deepEqual(trimmed.json.frames, whole.json.frames);
  const at = trimmed.json.frames.hero_f1;
  assert.deepEqual(at.spriteSourceSize, { x: 3, y: 20, w: 30, h: 22 });
  assert.deepEqual(at.sourceSize, { w: W, h: H });
  assert.deepEqual(
    trimmed.canvases[0].getContext('2d').getImageData(0, 0, 64, 64).data,
    whole.canvases[0].getContext('2d').getImageData(0, 0, 64, 64).data,
  );
});

test('a frame with no trim, or one that does not hold its picture, is its picture', () => {
  const frame = { x: 5, y: 5, w: 10, h: 12 };
  const itself = { x: 0, y: 0, w: 10, h: 12 };
  assert.deepEqual(exportedFrame({ frame }), itself);
  assert.deepEqual(exportedFrame({ frame, spriteSourceSize: { x: 0, y: 0, w: 10, h: 12 }, sourceSize: { w: 10, h: 12 } }), itself);
  assert.deepEqual(exportedFrame({ frame, spriteSourceSize: { x: 8, y: 0 }, sourceSize: { w: 10, h: 12 } }), itself);
  assert.deepEqual(exportedFrame({ frame, spriteSourceSize: { x: 2.5, y: 1 }, sourceSize: { w: 20, h: 13 } }), { x: 2.5, y: 1, w: 20, h: 13 });
});

test('a sheet with frames turned by the exporter is said once, by its name', async () => {
  const hero = sheet(false);
  hero.jsonData.frames.f1.rotated = true;
  hero.jsonData.frames.f2.rotated = true;
  const said = [];
  const { warn } = console;
  console.warn = (text) => said.push(String(text));
  try {
    await pack(hero);
    await pack(sheet(false));
  } finally {
    console.warn = warn;
  }
  assert.equal(said.filter((text) => text.includes('"hero"') && text.includes('rotated')).length, 1);
});
