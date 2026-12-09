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
