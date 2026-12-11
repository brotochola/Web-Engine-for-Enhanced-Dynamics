// N-111: the texture LUT (uTexLut) had one row per atlas frame, so an atlas with more frames than the GPU's
// MAX_TEXTURE_SIZE (9 020 on SwiftShader's 8 192) did not upload and nothing drew. Past TEX_LUT_MAX_ROWS frames the
// rows hold several now: textureLutLayout says how many, packTextureLutRgba puts each frame where every shader that
// reads the LUT fetches it, and below the limit the frames' texels are the ones they always were. H-EDGE: each row ends
// with its frames' flags texel, which every shader's width / 3 leaves out.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  packTextureLutRgba,
  TEX_LUT_FLOATS,
  TEX_LUT_MAX_ROWS,
  TEX_LUT_RGBA_WIDTH,
  TEX_LUT_TALL_ROWS,
  textureLutLayout,
} from '../../src/render/instancedSpriteBatch.js';
import { textureLutPerRow } from '../reference/shaderReads.mjs';
import { TEX_LUT_FLAGS_PER_ROW } from '../../src/render/frameBase.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** A CPU LUT of n frames whose floats say which frame and float they are. */
function cpuLut(n) {
  const lut = new Float32Array(n * TEX_LUT_FLOATS);
  for (let i = 0; i < lut.length; i++) lut[i] = i + 1;
  return lut;
}

/** What a shader reads for textureId `tid` from a texture `width` texels wide (its 12 floats), or null when out. */
function shaderRead(rgba, width, height, tid) {
  const perRow = textureLutPerRow(width);
  if (tid < 0 || tid >= perRow * height) return null;
  const x = 3 * (tid % perRow);
  const y = Math.floor(tid / perRow);
  const at = (y * width + x) * 4;
  return rgba.subarray(at, at + 12);
}

test('the layout: one frame a row up to TEX_LUT_MAX_ROWS, then several, never a side past it', () => {
  assert.equal(TEX_LUT_MAX_ROWS, 2048, "WebGL 2's promised MAX_TEXTURE_SIZE");
  assert.deepEqual(textureLutLayout(0), { perRow: 1, width: 4, height: 1 });
  assert.deepEqual(textureLutLayout(1), { perRow: 1, width: 4, height: 1 });
  assert.deepEqual(textureLutLayout(2048), { perRow: 1, width: 4, height: 2048 });
  assert.deepEqual(textureLutLayout(2049), { perRow: 2, width: 7, height: 1025 });
  assert.deepEqual(textureLutLayout(9020), { perRow: 5, width: 16, height: 1804 }, "Conurbano-weed's atlas");
  for (const n of [1, 7, 2047, 2048, 2049, 4097, 9020, 100000, 96 * 2048]) {
    const { perRow, width, height } = textureLutLayout(n);
    assert.ok(width <= TEX_LUT_MAX_ROWS && height <= TEX_LUT_MAX_ROWS, `${n}: ${width} x ${height}`);
    assert.equal(Math.floor(width / 3), perRow, `${n}: the shaders' width / 3 is the frames a row`);
    assert.ok(perRow * height >= n && perRow * (height - 1) < n, `${n}: every frame has a slot, the last row is used`);
  }
  // B3: past 96 frames a row (frameBase.js TEX_LUT_FLAGS_PER_ROW: the frames a flags texel has a bit for) the rows grow
  // instead, 96 a row up to TEX_LUT_TALL_ROWS, then more a row; a smaller limit folds as before. DX-ONEPATH step 5: more
  // than 96 a row is whole groups of 96, each with its two flags texels (290 texels a group), which the shaders' perRow
  // reads back from the width (textureLutPerRow).
  assert.equal(TEX_LUT_TALL_ROWS, 8192, "WebGPU's default maxTextureDimension2D");
  assert.deepEqual(textureLutLayout(96 * 2048 + 1), { perRow: 96, width: 289, height: 2049 });
  assert.deepEqual(textureLutLayout(137000), { perRow: 67, width: 202, height: 2045 }, 'lpcCrowd ?variety=81');
  for (const n of [96 * 2048 + 1, 500000, 96 * 8192, 96 * 8192 + 1, 2 ** 20 - 1, 2688 * 8192]) {
    const { perRow, width, height } = textureLutLayout(n);
    assert.ok(width <= TEX_LUT_TALL_ROWS && height <= TEX_LUT_TALL_ROWS, `${n}: ${width} x ${height}`);
    const rows = Math.max(TEX_LUT_FLAGS_PER_ROW, Math.ceil(n / TEX_LUT_TALL_ROWS));
    const want = rows > TEX_LUT_FLAGS_PER_ROW ? Math.ceil(rows / TEX_LUT_FLAGS_PER_ROW) * TEX_LUT_FLAGS_PER_ROW : rows;
    assert.equal(perRow, want, `${n}: 96 a row while the rows hold them, then whole groups of 96`);
    assert.equal(textureLutPerRow(width), perRow, `${n}: the shaders' perRow from the width`);
    assert.equal(width, perRow > TEX_LUT_FLAGS_PER_ROW ? 290 * (perRow / TEX_LUT_FLAGS_PER_ROW) : 3 * perRow + 1, `${n}: its flags texels`);
    assert.ok(perRow * height >= n && perRow * (height - 1) < n, `${n}: every frame has a slot, the last row is used`);
  }
  assert.deepEqual(textureLutLayout(2 ** 20 - 1), { perRow: 192, width: 580, height: 5462 }, 'the most frame ids');
  assert.throws(() => textureLutLayout(2688 * 8192 + 1), /the atlas has 22020097 frames; its texture table holds at most 22020096 \(8192 x 8192/);
  assert.deepEqual(textureLutLayout(672 * 2047, 2047), { perRow: 672, width: 2030, height: 2047 }, 'another limit: groups too');
  assert.throws(() => textureLutLayout(672 * 2047 + 1, 2047), /holds at most 1375584 \(2047 x 2047/, 'another limit folds as before');
});

test('below the limit each row is its frame\'s texels as they always were, bit for bit, then its flags texel', () => {
  for (const n of [1, 5, 2048]) {
    const lut = cpuLut(n);
    const rgba = packTextureLutRgba(lut, n);
    assert.equal(rgba.length, n * (TEX_LUT_RGBA_WIDTH + 1) * 4);
    for (let i = 0; i < n; i++) {
      const row = rgba.subarray(i * 16, (i + 1) * 16);
      assert.deepEqual(row.subarray(0, 12), lut.subarray(i * TEX_LUT_FLOATS, (i + 1) * TEX_LUT_FLOATS), `${n} frames, frame ${i}`);
      assert.deepEqual(Array.from(row.subarray(12)), [1, 0, 0, 0], 'a LUT with no texels: its frame may be soft or glow');
    }
  }
});

test('folded, every frame is where the shaders fetch it, and the slots past the last frame read zero', () => {
  // A small limit folds a small atlas the way 2048 folds a big one; then Conurbano-weed's 9 020 frames.
  for (const [n, maxRows] of [[20, 10], [9020, TEX_LUT_MAX_ROWS]]) {
    const lut = cpuLut(n);
    const rgba = packTextureLutRgba(lut, n, maxRows);
    const { perRow, width, height } = textureLutLayout(n, maxRows);
    assert.ok(perRow > 1, `${n} frames fold at ${maxRows} rows`);
    assert.equal(rgba.length, width * height * 4);
    for (let t = 0; t < n; t++) {
      const got = shaderRead(rgba, width, height, t);
      assert.deepEqual(Array.from(got.subarray(0, TEX_LUT_FLOATS)), Array.from(lut.subarray(t * TEX_LUT_FLOATS, (t + 1) * TEX_LUT_FLOATS)), `frame ${t}, its base too`);
    }
    for (let t = n; t < perRow * height; t++) {
      assert.ok(shaderRead(rgba, width, height, t).every((v) => v === 0), `slot ${t} past the last frame: a zero size`);
    }
    assert.equal(shaderRead(rgba, width, height, perRow * height), null, 'out of the table: the shaders skip it');
  }
});

test('every shader that reads uTexLut reads it folded, by the texture width', () => {
  const dir = path.join(root, 'src/shaders');
  const readers = fs.readdirSync(dir).filter((f) => fs.readFileSync(path.join(dir, f), 'utf8').includes('uTexLut'));
  // The pose variants of instancedSprite.vert.glsl and .wgsl are made from them (shaderVariants.js): they fold as their base.
  assert.equal(readers.length, 10, readers.join(', '));
  for (const f of readers) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const wgsl = f.endsWith('.wgsl');
    // E-570: gpuParticle.wgsl folds in unsigned integers, the row by one division and the column from it.
    assert.match(src, wgsl
      ? /let lutPerRow = select\((i32\(lutSize\.x\) \/ 3, i32\(lutSize\.x\) \* 96 \/ 290, i32\(lutSize\.x\) > 290|lutSize\.x \/ 3u, lutSize\.x \* 96u \/ 290u, lutSize\.x > 290u)\);/
      : /int lutPerRow = lutSize\.x > 290 \? lutSize\.x \* 96 \/ 290 : lutSize\.x \/ 3;/, f);
    assert.match(src, /(tid|u32\(tid\)) < lutPerRow \* (i32\(lutSize\.y\)|lutSize\.y)\)/, `${f}: the bound covers the folded table`);
    assert.match(src, /lutAt = (ivec2|vec2<i32>)\(3 \* \(tid % lutPerRow\), tid \/ lutPerRow\)|let row = u32\(tid\) \/ lutPerRow;\n\s+let lutAt = vec2<i32>\(i32\(3u \* \(u32\(tid\) - row \* lutPerRow\)\), i32\(row\)\)/, f);
    assert.doesNotMatch(src, wgsl ? /textureLoad\(uTexLut, vec2<i32>\(\d, tid\)/ : /texelFetch\(uTexLut, ivec2\(\d, tid\)/, `${f}: no unfolded read`);
  }
});
