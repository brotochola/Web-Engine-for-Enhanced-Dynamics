// N-519: an .lpc character's normal map reaches the atlas's twin page. scene.js decodes it beside the colour and hands
// the sheet over decoded (`img`, `jsonData`, `pieces`, `maps`); the atlas cuts each piece's normals from the same place
// as its colour, so the G-buffer reads per-piece normals and turns them with each layer (faceMap.js vNormalTurn).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBigAtlas } from '../../src/core/atlas/atlasBuild.js';
import { twinPageTexel } from '../../src/render/spriteMaps.js';
import { MemImage, withMemCanvas } from './startupAtlasFixtures.mjs';

const PIECE = 8;
const W = PIECE * 2;
const H = PIECE;

/** Two pieces side by side, opaque in their middle 4×4; the normal map holds `left` under the first and `right` under the second. */
function pieceImages(left, right) {
  const colour = new Uint8ClampedArray(W * H * 4);
  const normal = new Uint8ClampedArray(W * H * 4);
  for (let y = 2; y < 6; y++) {
    for (let x = 0; x < W; x++) {
      if ((x % PIECE) < 2 || (x % PIECE) >= 6) continue;
      const p = (y * W + x) * 4;
      colour.set([200, 120, 80, 255], p);
      normal.set([...(x < PIECE ? left : right), 255], p);
    }
  }
  return { img: new MemImage(W, H, colour), normalImg: new MemImage(W, H, normal) };
}

/** A decoded piece sheet as scene.js prepares it, with or without its normal map (lpcNormalMaps' shape). */
function pieceSheet(withNormals) {
  const { img, normalImg } = pieceImages([230, 128, 128], [25, 128, 128]);
  const jsonData = {
    frames: { a: { frame: { x: 0, y: 0, w: PIECE, h: PIECE } }, b: { frame: { x: PIECE, y: 0, w: PIECE, h: PIECE } } },
    animations: { a: ['a'], b: ['b'] },
  };
  const maps = withNormals ? { heightImg: null, normalImg, reliefImg: null, maxHeight: 0, key: '["lpc","/w.lpc"]', heightScale: 1 } : null;
  return { jsonData, img, pieces: true, maps };
}

async function build(withNormals) {
  const opts = { maxAtlasWidth: 256, maxAtlasHeight: 256, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0, keepMapsTexels: true, builtins: [] };
  return withMemCanvas(() => buildBigAtlas({ spritesheets: { w: pieceSheet(withNormals) } }, opts));
}

test('an .lpc normal map: each piece has its window on a normal-only twin page, with its own normals', async () => {
  const packed = await build(true);
  assert.equal(packed.json.meta.mapsFormat, 'normalOnly', 'a normal map alone: the half-size page');
  const { w, h } = packed.mapsSize;
  for (const [name, sign] of [['w_a', 1], ['w_b', -1]]) {
    const frame = packed.json.frames[name];
    assert.ok(frame.maps, `${name} has a window on the twin page`);
    assert.equal(frame.maps.heights, undefined, 'no heights: the pieces keep the card rule');
    const fw = frame.frame.w;
    const fh = frame.frame.h;
    const at = twinPageTexel(packed.mapsTexels, w, h, frame.maps.x + (fw >> 1), frame.maps.y + (fh >> 1), 'normalOnly');
    assert.ok(at.present, `${name}'s middle holds a normal`);
    assert.ok(at.normal[0] * sign > 0.6, `${name} faces ${sign > 0 ? '+x' : '-x'} (${at.normal})`);
  }
});

test('without its normal map (lights off, or a file with none) the pieces make no twin page', async () => {
  const packed = await build(false);
  assert.equal(packed.mapsTexels, null);
  assert.equal(packed.json.frames.w_a.maps, undefined);
});

// N-540: the colour atlas takes another page when one is full; the twin page is one, and 29 whole lit characters stopped
// the scene's load ("does not fit in 4096x4096").
test('normal maps past one page of the atlas take a larger one, each frame its own normals', async () => {
  const spritesheets = {};
  const faces = {};
  for (let k = 0; k < 8; k++) {
    // Every sheet's normals its own, or the sheets would share their rectangles.
    const { img, normalImg } = pieceImages([230, 100 + k * 6, 128], [25, 100 + k * 6, 128]);
    const { jsonData } = pieceSheet(false);
    spritesheets[`s${k}`] = {
      jsonData, img, pieces: true,
      maps: { heightImg: null, normalImg, reliefImg: null, maxHeight: 0, key: `["lpc","/${k}.lpc"]`, heightScale: 1 },
    };
    faces[`s${k}`] = (100 + k * 6 - 128) / 127;
  }
  // 16 rectangles of 4 x 4, 4 texels apart: four fit a page of 16 x 16.
  const opts = { maxAtlasWidth: 16, maxAtlasHeight: 16, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0, keepMapsTexels: true, builtins: [] };
  const packed = await withMemCanvas(() => buildBigAtlas({ spritesheets }, opts));
  const { w, h } = packed.mapsSize;
  // 'normalOnly' holds two texels of the page in one.
  assert.ok(w * 2 > 16 || h > 16, `a page of ${w * 2} x ${h}`);
  for (const [sheet, ny] of Object.entries(faces)) {
    for (const [name, sign] of [[`${sheet}_a`, 1], [`${sheet}_b`, -1]]) {
      const { maps, frame } = packed.json.frames[name];
      const at = twinPageTexel(packed.mapsTexels, w, h, maps.x + (frame.w >> 1), maps.y + (frame.h >> 1), 'normalOnly');
      assert.ok(at.present && at.normal[0] * sign > 0.6, `${name} faces its own way`);
      assert.ok(Math.abs(Math.abs(at.normal[1]) - Math.abs(ny)) < 0.08, `${name}: ${at.normal} against ${ny}`);
    }
  }
});
