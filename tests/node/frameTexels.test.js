// H-EDGE on real code: what a frame's texels hold, from the registry's scans to DX-DEPTH's edge pass. The registry reads
// each frame's alphas (frameBase.js frameAlphaKinds: a texel of 1 to 127 is soft, 128 to 254 half) and whether its
// sheet is unshaded (DX-UNSHADED: the sheet's mark, spriteSheetRegistry.js createBigAtlas), and writes
// them in the frame's json base (_markFrameTexels). The texture table keeps them a frame on the CPU
// (instancedSpriteBatch.js buildTextureLut, textureLutTexels) and their soft-or-glow bit in each row's flags texel
// (packTextureLutRgba), where the depth programs' vertex stage reads it (pixelDepth.js), as shaderSoftOrGlow below does:
// the edge pass leaves a solid pixel of a frame with neither (a plain one) before reading the twin page.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { HEIGHT_UNITS, frameTwinTexels } from '../../src/render/spriteMaps.js';
import '../helpers/atlasKernels.mjs';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import {
  FRAME_GLOW, FRAME_HALF, FRAME_SOFT, FRAME_UNSCANNED, TEX_LUT_FLAG_BITS, TEX_LUT_FLAGS_PER_ROW, fillFrameTexels,
  frameAlphaKinds, frameSolidTexels, lutBaseFloats, sheetCastsSolid,
} from '../../src/render/frameBase.js';
import {
  buildTextureLut, packTextureLutRgba, textureLutLayout, textureLutPerRow, textureLutSolid, textureLutTexels,
} from '../../src/render/instancedSpriteBatch.js';
import { pixelDepthFragment, pixelDepthVertex, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { readEngineShader } from './engineShaderSources.mjs';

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

/** A 2D canvas in memory: what _paintMapsPage draws and reads (spriteMaps.test.js's). */
class MemCanvas {
  constructor(w, h) {
    this.width = w;
    this.height = h;
    this.data = new Uint8ClampedArray(w * h * 4);
  }
  getContext() {
    const c = this;
    return {
      drawImage(img, sx, sy, sw, sh, dx, dy) {
        for (let y = 0; y < sh; y++) {
          for (let x = 0; x < sw; x++) {
            const s = ((sy + y) * img.width + sx + x) * 4;
            const d = ((dy + y) * c.width + dx + x) * 4;
            for (let k = 0; k < 4; k++) c.data[d + k] = img.data[s + k];
          }
        }
      },
      getImageData(x, y, w, h) {
        const out = new Uint8ClampedArray(w * h * 4);
        for (let r = 0; r < h; r++) out.set(c.data.subarray(((y + r) * c.width + x) * 4, ((y + r) * c.width + x + w) * 4), r * w * 4);
        return { data: out, width: w, height: h };
      },
      putImageData(img, dx, dy) {
        for (let r = 0; r < img.height; r++) c.data.set(img.data.subarray(r * img.width * 4, (r + 1) * img.width * 4), ((dy + r) * c.width + dx) * 4);
      },
    };
  }
}

test('an unshaded sheet glows by its mark, with or without a twin page', () => {
  const saved = [globalThis.OffscreenCanvas, globalThis.ImageData];
  globalThis.OffscreenCanvas = MemCanvas;
  globalThis.ImageData = class {
    constructor(data, width, height) {
      Object.assign(this, { data, width, height });
    }
  };
  try {
    const img = (data) => ({ width: W, height: H, data });
    const hm = img(heights(W, H));
    const frames = [
      { name: 'a', sourceImg: img(binary), sourceRect: { x: 0, y: 0, w: W, h: H }, rect: { x: 0, y: 0, width: W, height: H }, maps: { heightImg: hm, normalImg: null, maxHeight: 0 } },
      { name: 'b', sourceImg: img(soft), sourceRect: { x: 0, y: 0, w: W, h: H }, rect: { x: 8, y: 0, width: W, height: H }, maps: { heightImg: hm, normalImg: null, maxHeight: 0 } },
      { name: 'c', sourceImg: img(binary), sourceRect: { x: 0, y: 0, w: W, h: H }, rect: { x: 0, y: 6, width: W, height: H }, maps: null, unshaded: true, glow: true },
    ];
    const twin = SpriteSheetRegistry._paintMapsPage(frames, 64, 64);
    assert.notEqual(twin, null);
    assert.equal(frames[2].mapsAt, undefined, 'an unshaded sheet without maps has no window');
    assert.deepEqual(frames.map((d) => d.glow === true), [false, false, true], 'the painter leaves the marks alone');
    assert.equal(SpriteSheetRegistry._paintMapsPage([frames[2]], 64, 64), null, 'an unshaded sheet alone makes no twin page');
  } finally {
    [globalThis.OffscreenCanvas, globalThis.ImageData] = saved;
  }
});

test('each frame\'s json base says what its texels hold, and only a glowing frame glows', () => {
  const json = () => ({ a: { base: { cx: 3, rx: 2, ry: 1.2 } }, b: {}, c: {}, d: {} });
  const packed = [
    { name: 'a', texels: 0, glow: false },
    { name: 'b', texels: FRAME_SOFT },
    { name: 'c', texels: FRAME_HALF, glow: true },
    { name: 'd' },
    { name: 'gone', texels: 0, glow: true },
  ];
  const f = json();
  SpriteSheetRegistry._markFrameTexels(f, packed);
  assert.deepEqual(f.a.base, { cx: 3, rx: 2, ry: 1.2, texels: 0 }, 'binary, its stand base kept');
  assert.deepEqual(f.b.base, { texels: FRAME_SOFT });
  assert.deepEqual(f.c.base, { texels: FRAME_HALF | FRAME_GLOW });
  assert.equal(f.d.base, undefined, 'a frame no scan read keeps no key');
  assert.equal(f.gone, undefined, 'only the json\'s frames');
  // E-496: the twin page pads its rectangles, so a frame's read never reaches another's: no frame glows by its neighbour.
  assert.deepEqual([f.a.base.texels, f.b.base.texels], [0, FRAME_SOFT], 'not glowing with c');
  // A base that only says what its texels hold stands nowhere: the shadow passes read it as no base, and a sheet with it
  // casts no solid.
  const out = [7, 7];
  lutBaseFloats({ texels: 0 }, out, 0);
  assert.deepEqual(out, [0, 0]);
  lutBaseFloats({ cx: 3, rx: 2, ry: 1.2, texels: FRAME_SOFT }, out, 0);
  assert.deepEqual(out, [4, 2], 'a stand base reads as before');
  const atlas = { animations: { s_a: ['a'] }, frames: { a: { base: { texels: 0 } } } };
  assert.equal(sheetCastsSolid(atlas, { animations: { a: { prefixedName: 's_a' } } }), false);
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

/** Textures as the Pixi worker makes them: a json base's texels, or none (an older atlas, a frame no scan read). */
function textures(n, texelsOf) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = texelsOf(i);
    out.push({
      orig: { width: 8, height: 8 }, uvs: { x0: 0, y0: 0, x2: 0.5, y2: 0.5 }, trim: null, width: 8, height: 8,
      ...(t === undefined ? {} : { weedBase: { texels: t } }),
    });
  }
  return out;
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
    const lut = buildTextureLut(textures(n, texelsOf));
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
  const solidOf = [37, undefined, 0];
  const withSolid = textures(3, () => 0).map((tex, i) => (solidOf[i] === undefined ? tex : { ...tex, weedBase: { texels: 0, solidTexels: solidOf[i] } }));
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
  for (const gbuf of [false, true]) {
    const vert = pixelDepthVertex(shader('instancedSprite.vert.glsl'), { gbuf });
    assert.match(vert, /flat out float vPlain;/);
    const read = vert.indexOf('texelFetch(uTexLut, ivec2(3 * lutPerRow + 2 * weedG, tid / lutPerRow), 0)');
    assert.ok(read > vert.indexOf('int lutPerRow = lutSize.x > 290 ? lutSize.x * 96 / 290 : lutSize.x / 3;'), 'after the shader\'s own table read');
    assert.ok(vert.includes('lutSize.x > 3 * lutPerRow'), 'only when the table has the flags texel');
    assert.ok(vert.includes('& 1u) == 0u) vPlain = 1.0;'), 'plain when the bit is clear');
    assert.equal(vert.includes('if (((uint(aInstGbuf.x + 0.5) >> 21u) & 1u) != 0u) vPlain = 0.0;'), gbuf, 'an unshaded word');
    const edge = pixelDepthFragment(shader('instancedSprite.frag.glsl'), { edge: true, gbuf });
    assert.match(edge, /flat in float vPlain;/);
    assert.match(edge, /if \(ad <= 0\.0 \|\| \(ad >= 0\.5 && vPlain > 0\.5\)\) discard;/);
    assert.doesNotMatch(pixelDepthFragment(shader('instancedSprite.frag.glsl'), { gbuf }), /vPlain/, 'the opaque pass does not read it');
    const wgsl = pixelDepthWgsl(shader('instancedSprite.wgsl'), { gbuf });
    assert.match(wgsl, /@location\(14\) @interpolate\(flat\) vPlain: f32,/);
    assert.ok(wgsl.indexOf('textureLoad(uTexLut, vec2<i32>(3 * lutPerRow + 2 * weedG, tid / lutPerRow), 0)') > wgsl.indexOf('let lutPerRow = select(i32(lutSize.x) / 3, i32(lutSize.x) * 96 / 290, i32(lutSize.x) > 290);'));
    assert.ok(wgsl.includes('& 1u) == 0u) { out.vPlain = 1.0; }'));
    assert.equal(wgsl.includes('if (((u32(aInstGbuf.x + 0.5) >> 21u) & 1u) != 0u) { out.vPlain = 0.0; }'), gbuf);
    assert.match(wgsl, /ad <= 0\.0 \|\| \(ad >= 0\.5 && in\.vPlain > 0\.5\)/);
  }
});

test('a baked atlas without frame texels gets them from its pixels when it loads; one with them, or with maps, keeps its own', () => {
  // E-448: and each frame's solid texels (alpha 255), which the opaque pass's cover counts.
  // A 6 x 2 atlas: frame a (x 0..1) binary, frame b (x 2..3) a soft texel, frame c (x 4..5) a half one.
  const w = 6;
  const h = 2;
  const alphas = [0, 255, 255, 40, 200, 0, 255, 0, 255, 255, 255, 255];
  const data = new Uint8ClampedArray(w * h * 4);
  alphas.forEach((a, i) => { data[i * 4 + 3] = a; });
  const reads = [];
  const read = () => {
    reads.push(1);
    return { data, x: 0, y: 0, width: w, height: h };
  };
  const json = () => ({
    frames: {
      a: { frame: { x: 0, y: 0, w: 2, h: 2 } },
      b: { frame: { x: 2, y: 0, w: 2, h: 2 }, base: { cx: 1, rx: 1, ry: 0.5 } },
      c: { frame: { x: 4, y: 0, w: 2, h: 2 } },
    },
    meta: {},
  });
  const old = json();
  assert.equal(fillFrameTexels(old, read), 3);
  assert.deepEqual(Object.values(old.frames).map((f) => f.base.texels), [0, FRAME_SOFT, FRAME_HALF]);
  assert.deepEqual(Object.values(old.frames).map((f) => f.base.solidTexels), [2, 3, 2]);
  assert.equal(frameSolidTexels({ data, x: 0, y: 0, width: w, height: h }, 0, 0, w, h), 7);
  // E-576: and each frame's largest solid rectangle (texels from its corner).
  assert.deepEqual(Object.values(old.frames).map((f) => f.base.solidRect), [[1, 0, 1, 1], [0, 0, 1, 2], [0, 1, 2, 1]]);
  assert.deepEqual(old.frames.b.base, { cx: 1, rx: 1, ry: 0.5, texels: FRAME_SOFT, solidTexels: 3, solidRect: [0, 0, 1, 2] }, 'its base kept');
  // A bake with texels but no solid texels (between H-EDGE and E-448): only those are read, its texels kept.
  const mid = json();
  for (const f of Object.values(mid.frames)) f.base = { ...(f.base || {}), texels: FRAME_GLOW };
  assert.equal(fillFrameTexels(mid, read), 3);
  assert.deepEqual(Object.values(mid.frames).map((f) => [f.base.texels, f.base.solidTexels]), [[FRAME_GLOW, 2], [FRAME_GLOW, 3], [FRAME_GLOW, 2]]);
  reads.length = 1;
  assert.equal(reads.length, 1, 'one read');
  // A bake with texels: nothing read.
  assert.equal(fillFrameTexels(old, read), 0);
  assert.equal(reads.length, 1);
  // An atlas with maps may glow, which its pixels do not say: left unscanned.
  const mapped = { ...json(), meta: { maps: true } };
  assert.equal(fillFrameTexels(mapped, read), 0);
  assert.equal(mapped.frames.a.base, undefined);
  assert.equal(reads.length, 1);
});
