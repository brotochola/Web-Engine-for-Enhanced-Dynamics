// The renderer's atlas (src/render/pixi/assets.js loadAtlas) on real code: its pages one texture array and each frame's page
// in the texture table (DX-ONEPATH step 5), read from the atlas's tables.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { atlasTablesOf } from '../../src/core/atlas/atlasTables.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { ATLAS_VIEW } from '../../src/render/atlasPages.js';
import {
  buildTextureLut, packTextureLutRgba, textureLutLayout, TEX_LUT_FLOATS, TEX_LUT_PAGE_STRIDE, TEX_LUT_RGBA_WIDTH,
} from '../../src/render/instancedSpriteBatch.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { installAtlasJson } from '../helpers/atlas.mjs';

globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

async function renderer() {
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const px = new shared.constructor({ postMessage: () => {}, onmessage: null });
  px.rebuildInstancedTextureLut = () => {};
  return px;
}

// A page needs only its size to make the source (Node has no ImageBitmap).
const PAGES = [{ width: 64, height: 32 }, { width: 32, height: 32 }, { width: 64, height: 16 }];
const JSON_OF_PAGES = {
  frames: {
    a_1: { frame: { x: 0, y: 0, w: 16, h: 16 } },
    a_2: { frame: { x: 5, y: 3, w: 10, h: 12 }, page: 1, sourceSize: { w: 16, h: 16 }, spriteSourceSize: { x: 3, y: 2, w: 10, h: 12 } },
    b_1: { frame: { x: 32, y: 8, w: 8, h: 8 }, page: 2 },
  },
  animations: { a_walk: ['a_1', 'a_2'], b_idle: ['b_1'] },
  meta: { size: { w: 64, h: 32 }, pages: PAGES.map(({ width: w, height: h }) => ({ w, h })) },
};

test("DX-ONEPATH step 5: the atlas's pages one array, each frame's page in the texture table over its trim x", async () => {
  const px = await renderer();
  const atlas = installAtlasJson(JSON_OF_PAGES);
  px.assets.loadAtlas({ imageBitmaps: PAGES, mapsBitmap: null });
  SpriteSheetRegistry.clearForSceneUnload();
  const { atlasSource, animationFrameStart, animationFrameCount } = px.assets;
  assert.equal(atlasSource.viewDimension, ATLAS_VIEW, 'an array');
  assert.equal(atlasSource.arrayLayerCount, 3, 'a layer a page');
  assert.deepEqual([atlasSource.width, atlasSource.height], [64, 32], "the largest page's size");
  assert.deepEqual(atlasSource.resource, PAGES, 'the pages in their order');
  assert.deepEqual([...animationFrameStart], [0, 2]);
  assert.deepEqual([...animationFrameCount], [2, 1]);

  const pages = px.assets._framePages();
  assert.deepEqual([...pages], [0, 1, 2], "each texture its frame's page");
  const lut = buildTextureLut(atlas);
  const rgba = packTextureLutRgba(lut, 3, undefined, null, pages);
  const { perRow, width } = textureLutLayout(3);
  for (let i = 0; i < 3; i++) {
    const at = (((i / perRow) | 0) * width + (i % perRow) * TEX_LUT_RGBA_WIDTH) * 4;
    const packed = rgba[at + 6];
    // What the vertex shaders do: the page is floor(t1.z / 65536), the trim x what is left.
    const page = Math.floor(packed / TEX_LUT_PAGE_STRIDE);
    assert.equal(page, i, `textureId ${i}: its page`);
    assert.equal(packed - page * TEX_LUT_PAGE_STRIDE, lut[i * TEX_LUT_FLOATS + 6], `textureId ${i}: its trim x`);
    for (const k of [0, 1, 2, 3, 4, 5, 7]) assert.equal(rgba[at + k], lut[i * TEX_LUT_FLOATS + k], `textureId ${i}: float ${k} as it was`);
  }
  px.assets.atlas = atlasTablesOf({ frames: { a: JSON_OF_PAGES.frames.a_1 }, animations: { a: ['a'] } });
  assert.equal(px.assets._framePages(), null, 'every frame on page 0: no pages to keep');
});

test("a texture's slot of the table: its size before the trim, its rectangle of the array, its trim", () => {
  const lut = buildTextureLut(installAtlasJson(JSON_OF_PAGES));
  SpriteSheetRegistry.clearForSceneUnload();
  const slot = (t) => Array.from(lut.subarray(t * TEX_LUT_FLOATS, t * TEX_LUT_FLOATS + 10));
  assert.deepEqual(slot(0), [16, 16, 0, 0, 0.25, 0.5, 0, 0, 16, 16], 'an untrimmed frame');
  assert.deepEqual(slot(1), [16, 16, 5, 3, 15, 15, 3, 2, 10, 12].map((v, k) => (k === 2 || k === 4 ? v / 64 : k === 3 || k === 5 ? v / 32 : v)), 'a trimmed one');
  assert.equal(buildTextureLut(null).length, TEX_LUT_FLOATS, 'no atlas: one white slot');
});
