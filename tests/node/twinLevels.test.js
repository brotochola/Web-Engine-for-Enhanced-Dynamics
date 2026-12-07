/** E-596: the twin page's point-sampled level chain (src/render/twinLevels.js twinPickLevels), on the real code. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { twinPickLevels } from '../../src/render/twinLevels.js';
import { TWIN_MAX_LEVEL } from '../../src/render/twinTexel.js';
import { HEIGHT_UNITS } from '../../src/render/spriteMaps.js';
import { paintMapsPage } from '../../src/core/atlas/atlasBuild.js';
import { MemImage, withMemCanvas } from './startupAtlasFixtures.mjs';

/** A w x h RGBA page from a function of (x, y) giving a texel's four bytes. */
function page(w, h, at) {
  const bytes = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) bytes.set(at(x, y), (y * w + x) * 4);
  }
  return bytes;
}

const texel = (lv, l, x, y) => Array.from(lv.levels[l].subarray((y * lv.widths[l] + x) * 4, (y * lv.widths[l] + x) * 4 + 4));

test('the chain runs down to 1 x 1, each side halved (an odd one rounded down, never under 1)', () => {
  const lv = twinPickLevels(new Uint8Array(12 * 5 * 4), 12, 5);
  assert.deepEqual(lv.widths, [12, 6, 3, 1]);
  assert.deepEqual(lv.heights, [5, 2, 1, 1]);
  assert.equal(lv.levels.length, 4);
  for (let l = 0; l < 4; l++) assert.equal(lv.levels[l].length, lv.widths[l] * lv.heights[l] * 4);
});

test('a level texel is one texel of its block above, never an average: the first holding a map, in reading order', () => {
  // Every texel distinct, so the one picked is known: its bytes are (x, y, 1, 1 + (x + y) % 3).
  const lv = twinPickLevels(page(4, 4, (x, y) => [x, y, 1, 1 + ((x + y) % 3)]), 4, 4);
  assert.deepEqual(texel(lv, 1, 1, 1), [2, 2, 1, 2], 'all hold maps: the block\'s top left');
  // Only the bottom right of the top-left block holds a map: that one is picked.
  const one = twinPickLevels(page(4, 4, (x, y) => (x === 1 && y === 1 ? [7, 9, 120, 130] : [0, 0, 0, 0])), 4, 4);
  assert.deepEqual(texel(one, 1, 0, 0), [7, 9, 120, 130]);
  assert.deepEqual(texel(one, 1, 1, 0), [0, 0, 0, 0], 'a block without a map stays empty');
  assert.deepEqual(texel(one, 2, 0, 0), [7, 9, 120, 130], 'and the level below picks it again');
  // Top right before bottom left.
  const two = twinPickLevels(page(2, 2, (x, y) => (x === 1 && y === 0 ? [1, 1, 1, 1] : x === 0 && y === 1 ? [2, 2, 2, 2] : [0, 0, 0, 0])), 2, 2);
  assert.deepEqual(texel(two, 1, 0, 0), [1, 1, 1, 1]);
});

test('a heights-only texel (normal bytes 0) counts as holding a map: any byte not 0', () => {
  const lv = twinPickLevels(page(2, 2, (x, y) => (x === 1 && y === 1 ? [3, 200, 0, 0] : [0, 0, 0, 0])), 2, 2);
  assert.deepEqual(texel(lv, 1, 0, 0), [3, 200, 0, 0]);
});

test('an odd side: the last block takes the texels it has', () => {
  const lv = twinPickLevels(page(3, 1, (x) => (x === 2 ? [5, 5, 5, 5] : [0, 0, 0, 0])), 3, 1);
  assert.deepEqual(lv.widths, [3, 1]);
  assert.deepEqual(texel(lv, 1, 0, 0), [0, 0, 0, 0], 'level 1 texel 0 is the block of texels 0 and 1');
});

// TWIN_MAX_LEVEL's reason, on the real page (atlasBuild.js paintMapsPage): frames of many sizes, each with map files of its
// own (a rectangle each) and its own height, all opaque. Every texel of every window, read as twinRawAt reads it (c >> l
// on level l), is in its level and holds a height of its own window, on every level pixel depth reads.
test('every level pixel depth reads keeps each window\'s texels its own: the page\'s gaps and even sides', async () => {
  await withMemCanvas(() => {
    const sizes = [[5, 3], [7, 9], [2, 2], [13, 4], [3, 11], [9, 9], [6, 5], [11, 7], [4, 13], [1, 1], [8, 3], [3, 8], [10, 10], [5, 12]];
    const frames = sizes.map(([w, h], i) => {
      const z = (i + 1) * 3 * HEIGHT_UNITS;
      const colour = new MemImage(w, h, new Uint8ClampedArray(w * h * 4).fill(255));
      const heights = new MemImage(w, h);
      for (let p = 0; p < w * h; p++) heights.data.set([z >> 8, z & 255, 0, 255], p * 4);
      return {
        sourceImg: colour, sourceRect: { x: 0, y: 0, w, h }, frameRect: { x: 0, y: 0, w, h }, rect: { x: 0, y: 0, width: w, height: h },
        maps: { heightImg: heights, normalImg: null, maxHeight: 0 },
      };
    });
    const twin = paintMapsPage(frames, 64, 64, true, false);
    const lv = twinPickLevels(new Uint8Array(twin.texels.buffer), twin.width, twin.height);
    const heightAt = (l, x, y) => {
      const o = (y * lv.widths[l] + x) * 4;
      return (lv.levels[l][o] << 8) | lv.levels[l][o + 1];
    };
    // What each window holds at level 0, and that no two hold the same heights.
    const own = frames.map((d, i) => {
      const set = new Set();
      for (let y = 0; y < sizes[i][1]; y++) for (let x = 0; x < sizes[i][0]; x++) set.add(heightAt(0, d.mapsAt.x + x, d.mapsAt.y + y));
      return set;
    });
    for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length; j++) for (const z of own[i]) assert.ok(!own[j].has(z));
    // Read at level l the way the shader does: whether every window's texels stay in the level and its own.
    const keepsOwn = (l) => {
      for (let i = 0; i < frames.length; i++) {
        const { x: mx, y: my } = frames[i].mapsAt;
        for (let y = 0; y < sizes[i][1]; y++) {
          for (let x = 0; x < sizes[i][0]; x++) {
            const cx = (mx + x) >> l;
            const cy = (my + y) >> l;
            if (cx >= lv.widths[l] || cy >= lv.heights[l] || !own[i].has(heightAt(l, cx, cy))) return false;
          }
        }
      }
      return true;
    };
    for (let l = 1; l <= TWIN_MAX_LEVEL; l++) assert.ok(keepsOwn(l), `level ${l}`);
    // One level deeper a block can span two windows (or a side halved past an odd length drops texels): the cap is needed.
    assert.equal(keepsOwn(TWIN_MAX_LEVEL + 1), false, `level ${TWIN_MAX_LEVEL + 1} mixes windows on this page`);
  });
});
