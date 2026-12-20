// H-EDGE on real code: what a frame's texels hold, from the packer's scans to DX-DEPTH's edge pass. The packer reads
// each frame's alphas (frameScan.js: a texel of 1 to 127 is soft, 128 to 254 half) and whether its sheet is unshaded
// (DX-UNSHADED: the sheet's mark, sourceFrames.js); packedTables.js writes them. The texture table keeps them a frame on the CPU
// (instancedSpriteBatch.js buildTextureLut, textureLutTexels) and their soft-or-glow bit in each row's flags texel
// (packTextureLutRgba), where the depth programs' vertex stage reads it (pixelDepth.js), as shaderSoftOrGlow below does:
// the edge pass leaves a solid pixel of a frame with neither (a plain one) before reading the twin page.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import '../helpers/atlasKernels.mjs';
import { HEIGHT_UNITS } from '../../src/render/spriteMaps.js';
import { frameTwinTexels } from '../reference/frameTwinTexels.mjs';
import { textureLutPerRow } from '../reference/shaderReads.mjs';
import { atlasJsonOf } from '../../src/core/atlas/atlasJson.js';
import { AtlasSheet } from '../../src/core/atlas/packedFrame.js';
import { packedTables } from '../../src/core/atlas/packedTables.js';
import { paintMapsPage } from '../../src/core/atlas/twinPage.js';
import {
  FRAME_GLOW, FRAME_HALF, FRAME_SOFT, FRAME_UNSCANNED, TEX_LUT_FLAG_BITS, TEX_LUT_FLAGS_PER_ROW, lutBaseFloats,
} from '../../src/render/frameBase.js';
import { frameAlphaKinds, frameSolidRect, frameSolidTexels } from '../reference/frameScan.mjs';
import {
  buildTextureLut, packTextureLutRgba, textureLutLayout, textureLutSolid, textureLutTexels,
} from '../../src/render/instancedSpriteBatch.js';
import { pixelDepthFragment, pixelDepthVertex, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { atlasTablesOf, packedFrame } from '../helpers/atlas.mjs';
import { readEngineShader } from './engineShaderSources.mjs';
import { MAPS_UNSHADED } from '../../src/render/mapsTable.js';
import { gbufAttributeWgsl } from '../../src/render/faceMap.js';
import { glslProgramWgsl, runGlsl } from '../helpers/glslAsWgsl.mjs';
import { frameTable, spriteGlslVertexRun, spritePixelRun, spriteVertexRun, withCpuFwidth } from '../helpers/spriteRun.mjs';
import { wgslEntry, wgslInterpolation, wgslTexture } from '../helpers/wgslRun.mjs';

const shader = (name) => readEngineShader(name);

/** A frame's colour, w × h RGBA: alpha(x, y) a texel's alpha. */
function colour(w, h, alpha) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set([200, 100, 50, alpha(x, y)], (y * w + x) * 4);
  return out;
}

/** Heights 3 px wherever the frame is. */
function heights(w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  const z = 3 * HEIGHT_UNITS;
  for (let i = 0; i < w * h; i++) out.set([z >> 8, z & 255, 0, 255], i * 4);
  return out;
}

// Frames of 6 x 4: binary alpha (0 or 255), a soft edge (alpha 60), a half one (alpha 200).
const W = 6;
const H = 4;
const binary = colour(W, H, (x) => (x >= 1 && x <= 4 ? 255 : 0));
const soft = colour(W, H, (x) => (x === 0 || x === 5 ? 60 : 255));
const half = colour(W, H, (x) => (x === 0 ? 200 : 255));
const pixelsOf = (data, x = 0, y = 0) => ({ data, x, y, width: W, height: H });

test('a frame\'s alphas: soft (1 to 127), half (128 to 254), or binary', () => {
  assert.equal(frameAlphaKinds(pixelsOf(binary), 0, 0, W, H), 0, 'binary');
  assert.equal(frameAlphaKinds(pixelsOf(soft), 0, 0, W, H), FRAME_SOFT, 'a soft texel');
  assert.equal(frameAlphaKinds(pixelsOf(half), 0, 0, W, H), FRAME_HALF, 'a half one');
  const both = colour(W, H, (x) => [1, 127, 128, 254, 0, 255][x]);
  assert.equal(frameAlphaKinds(pixelsOf(both), 0, 0, W, H), FRAME_SOFT | FRAME_HALF, 'both, at their limits');
  // Only the rectangle drawn counts (a trimmed frame's), and what lies outside the pixels read is transparent.
  assert.equal(frameAlphaKinds(pixelsOf(soft), 1, 0, 4, H), 0, 'the soft columns left out');
  assert.equal(frameAlphaKinds(pixelsOf(soft, 10, 20), 14, 20, 6, H), FRAME_SOFT, 'in the read rectangle\'s coordinates');
  assert.equal(frameAlphaKinds(pixelsOf(binary, 10, 20), 30, 30, 6, H), 0, 'outside it: nothing');
});

// DX-UNSHADED: the twin page holds no code for unshaded pixels any more (the maps table's mark says it): a frame without
// height or normal maps has no twin texels at all, unshaded or not.
test('the twin page holds maps alone: no frame without maps has twin texels', () => {
  assert.equal(frameTwinTexels({ color: binary, height: null, normal: null, w: W, h: H }), null);
  const t = frameTwinTexels({ color: binary, height: heights(W, H), normal: null, w: W, h: H });
  for (let i = 0; i < t.length; i += 4) assert.ok(t[i + 2] !== 0 || t[i + 3] !== 255, 'no (0, 255) code where a normal goes');
});

test('an unshaded sheet alone makes no twin page, and has no window in another\'s', () => {
  const img = (data) => ({ data, x: 0, y: 0, width: W, height: H });
  const maps = { heightImg: img(heights(W, H)), normalImg: null, maxHeight: 0 };
  const glow = packedFrame({ sourceImg: img(binary), unshaded: true });
  assert.notEqual(paintMapsPage([packedFrame({ sourceImg: img(binary), maps }), packedFrame({ sourceImg: img(soft), maps }), glow], 64, 64), null);
  assert.equal(glow.mapsAt, null);
  assert.equal(paintMapsPage([glow], 64, 64), null);
});

test('the tables say what each frame\'s texels hold, and only an unshaded sheet\'s frame glows', () => {
  const frame = (name, unshaded, scan) => {
    const made = packedFrame({ sheet: own, name, unshaded });
    if (scan !== null) made.setTexels({ solidTexels: 0, solidRect: undefined, ...scan });
    own.addPicture(made);
    return made;
  };
  const own = new AtlasSheet(0, '');
  frame('a', false, { kinds: 0, solidTexels: 12, solidRect: [1, 0, 3, 4] }).base = { cx: 3, rx: 2, ry: 1.25 };
  frame('b', false, { kinds: FRAME_SOFT });
  frame('c', true, { kinds: FRAME_HALF });
  frame('d', true, null);
  const atlas = packedTables({ sheets: [own], animations: own.animations, size: { w: 64, h: 64 }, pages: [{ w: 64, h: 64 }], mapsSize: null, mapsFormat: 'heightAndNormal', individualTextures: [] });
  assert.equal(atlas.unshaded, true);
  const told = (name) => atlasJsonOf(atlas).frames[name].base;
  assert.deepEqual(told('a'), { cx: 3, rx: 2, ry: 1.25, texels: 0, solidTexels: 12, solidRect: [1, 0, 3, 4] }, 'binary, where it stands beside');
  assert.deepEqual(told('b'), { texels: FRAME_SOFT, solidTexels: 0 });
  assert.deepEqual(told('c'), { texels: FRAME_HALF | FRAME_GLOW, solidTexels: 0 });
  assert.equal(told('d'), undefined, 'a frame no scan read says nothing');
  // A base that only says what its texels hold stands nowhere: the shadow passes read it as no base, and a sheet with it
  // casts no solid.
  const out = [7, 7];
  lutBaseFloats({ texels: 0 }, out, 0);
  assert.deepEqual(out, [0, 0]);
  lutBaseFloats({ cx: 3, rx: 2, ry: 1.2, texels: FRAME_SOFT }, out, 0);
  assert.deepEqual(out, [4, 2], 'a stand base reads as before');
  assert.equal(atlas.standingBase(1), null);
  assert.equal(atlasOf([0]).sheetCastsSolid(0), false);
});

/**
 * What the depth programs' vertex stage reads for textureId `tid` (pixelDepth.js plainGlsl, without the word): 1 when the
 * frame has a soft or glowing texel (or the table cannot say), 0 for a plain frame.
 */
function shaderSoftOrGlow(rgba, width, height, tid) {
  const perRow = textureLutPerRow(width);
  if (tid < 0 || tid >= perRow * height || width <= 3 * perRow) return 1;
  // DX-ONEPATH step 5: past TEX_LUT_FLAGS_PER_ROW frames a row, each group of them has its own flags texels.
  const rowSlot = tid % perRow;
  const g = Math.floor(rowSlot / TEX_LUT_FLAGS_PER_ROW);
  const slot = rowSlot - TEX_LUT_FLAGS_PER_ROW * g;
  const c = Math.floor(slot / TEX_LUT_FLAG_BITS);
  const f = rgba[(Math.floor(tid / perRow) * width + 3 * perRow + 2 * g) * 4 + c];
  assert.equal(Math.fround(f), f, 'a float32 holds the bits exactly');
  return (Math.trunc(f) >>> (slot - TEX_LUT_FLAG_BITS * c)) & 1;
}

/** An atlas whose texture i shows a frame of these texels (undefined: a frame no scan read). */
function atlasOf(texels) {
  const frames = {};
  const all = Array.from(texels, (t) => {
    frames[`t${t}`] ??= { frame: { x: 0, y: 0, w: 8, h: 8 }, ...(t === undefined ? {} : { base: { texels: t } }) };
    return `t${t}`;
  });
  return atlasTablesOf({ frames, animations: { all } });
}

test('the texture table keeps each frame\'s texels on the CPU and its soft-or-glow bit where the vertex stage reads it', () => {
  const kinds = [0, FRAME_SOFT, FRAME_HALF, FRAME_GLOW, FRAME_SOFT | FRAME_HALF, undefined];
  const texelsOf = (i) => kinds[i % kinds.length];
  const softOrGlow = (i) => {
    const t = texelsOf(i);
    return t === undefined || (t & (FRAME_SOFT | FRAME_GLOW)) !== 0 ? 1 : 0;
  };
  // One frame a row; then folded at 10 rows (3 a row) and at 600 rows (100 a row: two groups of 96, each with its flags
  // texels). B3: at the default 2048, past 96 a row the rows grow instead (TEX_LUT_TALL_ROWS); DX-ONEPATH step 5: past
  // 786 432 frames they hold groups of 96 again, so every frame keeps its bit.
  for (const [n, maxRows] of [[7, 2048], [25, 10], [60000, 600], [200000, 2048], [800000, 2048]]) {
    const lut = buildTextureLut(atlasOf(Array.from({ length: n }, (_, i) => texelsOf(i))));
    const cpu = textureLutTexels(lut);
    assert.equal(cpu.length, n);
    for (let t = 0; t < n; t++) assert.equal(cpu[t], texelsOf(t) ?? FRAME_UNSCANNED, `frame ${t} on the CPU`);
    const rgba = packTextureLutRgba(lut, n, maxRows);
    const { perRow, width, height } = textureLutLayout(n, maxRows);
    if (n === 200000) assert.equal(perRow, TEX_LUT_FLAGS_PER_ROW, 'every slot of a row has its bit');
    if (n === 800000) assert.deepEqual([perRow, width], [2 * TEX_LUT_FLAGS_PER_ROW, 580], 'two groups a row, their flags texels after the frames');
    assert.equal(textureLutPerRow(width), perRow, `${n}: the shaders' perRow from the width`);
    for (let t = 0; t < n; t++) {
      assert.equal(shaderSoftOrGlow(rgba, width, height, t), softOrGlow(t), `${n} frames at ${maxRows} rows, frame ${t}`);
    }
    // The frames' own texels are untouched by the flags: the size is the texture's.
    for (let t = 0; t < n; t++) {
      const at = (Math.floor(t / perRow) * width + 3 * (t % perRow)) * 4;
      assert.deepEqual(Array.from(rgba.subarray(at, at + 2)), [8, 8], `frame ${t}'s size`);
    }
  }
  // E-448: each frame's solid texels beside the table too, 0 where its base has none.
  const frame = { x: 0, y: 0, w: 8, h: 8 };
  const withSolid = atlasTablesOf({
    frames: { a: { frame, base: { texels: 0, solidTexels: 37 } }, b: { frame, base: { texels: 0 } }, c: { frame, base: { texels: 0, solidTexels: 0 } } },
    animations: { all: ['a', 'b', 'c'] },
  });
  assert.deepEqual(Array.from(textureLutSolid(buildTextureLut(withSolid))), [37, 0, 0]);
  // A table this module did not make (12 floats a frame and nothing beside): every frame may be soft or glow.
  const plain = packTextureLutRgba(new Float32Array(12 * 4), 4);
  assert.equal(textureLutTexels(new Float32Array(12)), null);
  assert.equal(textureLutSolid(new Float32Array(12)), null);
  for (let t = 0; t < 4; t++) assert.equal(shaderSoftOrGlow(plain, 4, 4, t), 1);
  // A table without the flags texel (three texels a row, as another layout would have it) reads as set too.
  assert.equal(shaderSoftOrGlow(new Float32Array(12), 3, 1, 0), 1);
});

test('the depth programs read the bit after their own LUT read and the edge pass uses it, in both languages', () => {
  // N-699: the programs run on the CPU (glslAsWgsl.mjs, spriteRun.mjs) instead of matching their lines. A frame is plain
  // (vPlain 1) where the table's flags texel has its soft-or-glow bit clear: the table packed as the batch packs it, two
  // groups of 96 frames a row (the flags texel found from the shaders' own row width); not where the bit is set, nor where
  // the table has no flags texel, nor under an unshaded word (gbuf: aInstGbuf.x's bit 21). Which frames are soft flips
  // from group to group and row to row, so a read of another group's or row's bit shows.
  const n = 60000;
  const soft = (i) => (i + Math.floor(i / 96) + Math.floor(i / 192)) % 2;
  const lut = buildTextureLut(atlasOf(Array.from({ length: n }, (_, i) => (soft(i) ? FRAME_SOFT : 0))));
  const { perRow, width, height } = textureLutLayout(n, 600);
  assert.ok(perRow > TEX_LUT_FLAGS_PER_ROW, 'a second group a row');
  const table = wgslTexture(width, height, packTextureLutRgba(lut, n, 600));
  const UNSHADED_WORD = 2 ** 21;
  const half = [0.3, 0.15, 0.05, 0.5];
  for (const gbuf of [false, true]) {
    const vert = pixelDepthVertex(shader('instancedSprite.vert.glsl'), { gbuf });
    // With words, over the source that takes them, as the batch makes it (gbufAttributeWgsl).
    const wgsl = pixelDepthWgsl(gbuf ? gbufAttributeWgsl(shader('instancedSprite.wgsl')) : shader('instancedSprite.wgsl'), { gbuf });
    const plain = (t, { word = 0, lutTexture = table } = {}) => {
      const gl = spriteGlslVertexRun(vert, { aInstTexId: t }, { resources: { uTexLut: lutTexture }, inputs: { aInstGbuf: [word, 0, 0] } }).vPlain;
      const gpu = spriteVertexRun(wgsl, { aInstTexId: t, aInstGbuf: [word, 0, 0], weedInstance: 0 }, { resources: { uTexLut: lutTexture } }).vPlain;
      assert.equal(gl, gpu, `frame ${t}: the GLSL's as the WGSL's`);
      return gl;
    };
    for (const t of [0, 1, 100, 101, 190, 193, 59999]) assert.equal(plain(t), 1 - soft(t), `gbuf ${gbuf}: frame ${t}`);
    assert.equal(plain(0, { lutTexture: frameTable(8, 8) }), 0, 'a table without the flags texel');
    assert.equal(plain(0, { word: UNSHADED_WORD }), gbuf ? 0 : 1, 'an unshaded word');
    // Flat, in both languages (location 14 in the WGSL).
    assert.equal(wgslInterpolation(glslProgramWgsl(vert, 'vertex'), 'weedGlslMain').outputs.vPlain, 'flat');
    assert.deepEqual(wgslEntry(wgsl, 'mainVert').outputs.vPlain, { at: 14, type: 'f32' });
    assert.equal(wgslInterpolation(wgsl, 'mainVert').outputs.vPlain, 'flat');
    // The edge pass: an opaque texel of an unshaded frame (the maps table's mark) it draws, unless the frame is plain (the
    // opaque pass's own pixels); a soft texel it draws either way, a clear one never.
    const edge = pixelDepthFragment(shader('instancedSprite.frag.glsl'), { edge: true, gbuf });
    assert.equal(wgslInterpolation(glslProgramWgsl(edge, 'fragment', { fwidth: 1 }), 'weedGlslMain').inputs.weedIn_vPlain, 'flat');
    const vary = { vLocal: [0.5, 0.5], vColor: [1, 1, 1, 1], vWorld: [0, 0], vAtlasUV: [0, 0, 1, 1], vRepeat: [0, 0, 0], vPlace: [0.5, 0.5] };
    for (const [alpha, isPlain, drawn] of [[1, 0, true], [1, 1, false], [0.3, 1, true], [0.3, 0, true], [0, 0, false]]) {
      const texel = [0.5, 0.5, 0.5, alpha];
      const more = { vPlain: isPlain, vMapsWin: [0, 0, MAPS_UNSHADED, 0] };
      const gl = runGlsl(edge, 'fragment', { ...vary, ...more }, { uTexture: wgslTexture(1, 1, new Float32Array(texel)) }, { fwidth: 1, pick: true });
      assert.equal(gl.discarded, !drawn, `gbuf ${gbuf}: alpha ${alpha}, plain ${isPlain} (GLSL)`);
      assert.equal(spritePixelRun(withCpuFwidth(wgsl, 1), 'mainFragEdge', more, { texel }).discarded, !drawn, `alpha ${alpha}, plain ${isPlain} (WGSL)`);
    }
    // The opaque pass's own fragment does not read it.
    const opaque = glslProgramWgsl(pixelDepthFragment(shader('instancedSprite.frag.glsl'), { gbuf }), 'fragment', { fwidth: 1 });
    assert.equal('weedIn_vPlain' in wgslEntry(opaque, 'weedGlslMain').inputs, false, 'the opaque pass does not read it');
    assert.equal(spritePixelRun(withCpuFwidth(wgsl, 1), 'mainFrag', { vPlain: 1 }, { texel: half }).discarded,
      spritePixelRun(withCpuFwidth(wgsl, 1), 'mainFrag', { vPlain: 0 }, { texel: half }).discarded, 'nor the WGSL\'s');
  }
});

test('E-448, E-576: a frame\'s solid texels, and the largest rectangle of them', () => {
  // A 6 x 2 picture: frame a (x 0..1) binary, frame b (x 2..3) a soft texel, frame c (x 4..5) a half one.
  const alphas = [0, 255, 255, 40, 200, 0, 255, 0, 255, 255, 255, 255];
  const data = new Uint8ClampedArray(alphas.length * 4);
  alphas.forEach((a, i) => { data[i * 4 + 3] = a; });
  const pixels = { data, x: 0, y: 0, width: 6, height: 2 };
  const solid = (read) => [0, 2, 4].map((x) => read(pixels, x, 0, 2, 2));
  assert.deepEqual(solid(frameAlphaKinds), [0, FRAME_SOFT, FRAME_HALF]);
  assert.deepEqual(solid(frameSolidTexels), [2, 3, 2]);
  assert.equal(frameSolidTexels(pixels, 0, 0, 6, 2), 7);
  assert.deepEqual(solid(frameSolidRect), [[1, 0, 1, 1], [0, 0, 1, 2], [0, 1, 2, 1]]);
});
