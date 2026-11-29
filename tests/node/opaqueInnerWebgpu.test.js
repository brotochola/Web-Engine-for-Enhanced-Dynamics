// E-576: WebGPU's opaque pass without a discard (opaquePass.js opaqueInnerWgsl). On Dawn a draw that writes depth and may
// discard got no early depth rejection (the GTX 1650 with Dawn's float depth formats, the Radeon on either API), so the
// pass draws each row's quad shrunk to its frame's largest solid rectangle instead, half an atlas texel inside it, a
// little past its row's depth, and the batch's own mesh draws the row's fragment there again. Here: the rectangle each
// frame's scan finds (frameBase.js frameSolidRect), the texture table keeping it beside the LUT, the program the edit
// makes, and the batch drawing it where frames have one.
import test from 'node:test';
import assert from 'node:assert/strict';

import { frameSolidRect, BUILTIN_FRAME_TEXELS, frameBaseWithBuiltinTexels } from '../../src/render/frameBase.js';
import {
  OPAQUE_DEPTH16_MAX_ROWS, OPAQUE_INNER_DEPTH16_PAST, OPAQUE_RECTS_BINDING, OPAQUE_RECT_FLOATS, opaqueCanvasDepth16, opaqueFragmentWgsl, opaqueInnerWgsl, opaqueKeyedDepthWgsl, opaqueSlotsVertexWgsl,
  opaqueVertexWgsl,
} from '../../src/render/opaquePass.js';
import { InstancedSpriteBatch, buildTextureLut, textureLutSolidRects } from '../../src/render/instancedSpriteBatch.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { pixelSnapWgsl } from '../../src/render/pixelSnap.js';
import { mipmapBiasSource } from '../../src/render/mipmapBias.js';
import { instancedSpriteOpaqueGpuProgram } from '../../src/render/webgpu/instancedSpriteWgsl.js';
import { gpuStageVF } from '../../src/render/webgpu/pixiMeshWgsl.js';
import { readEngineShader } from './engineShaderSources.mjs';

const wgsl = readEngineShader('instancedSprite.wgsl');

/** w × h RGBA pixels whose alpha is solid(x, y) ? 255 : another (0 or a soft one). */
function pixels(w, h, solid, x0 = 0, y0 = 0) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[(y * w + x) * 4 + 3] = solid(x, y) ? 255 : (x + y) % 3 === 0 ? 0 : 128;
  return { data, x: x0, y: y0, width: w, height: h };
}

/** The largest all-solid rectangle's area, by trying every one. */
function largestArea(w, h, solid) {
  let best = 0;
  for (let y0 = 0; y0 < h; y0++) for (let x0 = 0; x0 < w; x0++) {
    for (let y1 = y0; y1 < h; y1++) for (let x1 = x0; x1 < w; x1++) {
      let all = true;
      for (let y = y0; y <= y1 && all; y++) for (let x = x0; x <= x1 && all; x++) all = solid(x, y);
      if (all) best = Math.max(best, (x1 - x0 + 1) * (y1 - y0 + 1));
    }
  }
  return best;
}

test('a frame\'s largest solid rectangle: as large as any, every texel in it solid, in the frame\'s coordinates', () => {
  let seed = 11;
  const rng = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  for (let t = 0; t < 200; t++) {
    const w = 1 + Math.floor(rng() * 9);
    const h = 1 + Math.floor(rng() * 9);
    const p = rng();
    const mask = Array.from({ length: w * h }, () => rng() < p);
    const solid = (x, y) => mask[y * w + x];
    const r = frameSolidRect(pixels(w, h, solid), 0, 0, w, h);
    const want = largestArea(w, h, solid);
    assert.equal(r ? r[2] * r[3] : 0, want, `mask ${t} (${w} x ${h})`);
    if (r) for (let y = r[1]; y < r[1] + r[3]; y++) for (let x = r[0]; x < r[0] + r[2]; x++) assert.ok(solid(x, y));
  }
  // A frame inside the pixels read (a sheet's), and outside them transparent, as frameSolidTexels reads them.
  const sheet = pixels(10, 6, (x, y) => x >= 3 && x <= 8 && y >= 1 && y <= 4, 100, 50);
  assert.deepEqual(frameSolidRect(sheet, 103, 51, 6, 4), [0, 0, 6, 4]);
  assert.deepEqual(frameSolidRect(sheet, 101, 50, 4, 3), [2, 1, 2, 2], 'a frame over the edge of the solid part');
  assert.deepEqual(frameSolidRect(sheet, 108, 54, 4, 4), [0, 0, 1, 1], 'past the pixels read: transparent');
  assert.equal(frameSolidRect(sheet, 100, 50, 3, 6), null, 'no solid texel');
  // The atlas's own white square is solid to its edges.
  assert.deepEqual(frameBaseWithBuiltinTexels('_white', undefined).solidRect, [0, 0, 8, 8]);
  assert.equal(BUILTIN_FRAME_TEXELS._empty.solidRect, undefined);
});

test('the json base keeps the scan\'s rectangle, and the texture table keeps it beside the LUT in the frame\'s 0..1', () => {
  const frames = { a: {}, b: {}, c: {} };
  SpriteSheetRegistry._markFrameTexels(frames, [
    { name: 'a', texels: 0, solidTexels: 12, solidRect: [1, 0, 3, 4] },
    { name: 'b', texels: 0, solidTexels: 0 },
    { name: 'c', solidRect: [0, 0, 2, 2] },
  ]);
  assert.deepEqual(frames.a.base, { texels: 0, solidTexels: 12, solidRect: [1, 0, 3, 4] });
  assert.deepEqual(frames.b.base, { texels: 0, solidTexels: 0 });
  assert.equal(frames.c.base, undefined, 'a frame no scan read keeps no key');

  const tex = (rect, frame = { width: 8, height: 4 }, extra = {}) => ({
    orig: { width: 8, height: 4 }, uvs: { x0: 0, y0: 0, x2: 0.5, y2: 0.25 }, trim: null, width: 8, height: 4, frame,
    weedBase: rect === undefined ? { texels: 0 } : { texels: 0, solidRect: rect }, ...extra,
  });
  const lut = buildTextureLut([
    tex([2, 1, 4, 3]),
    tex(undefined),
    tex([0, 0, 1, 4]),
    tex([6, 0, 4, 4]),
    tex([0, 0, 8, 4], { width: 8, height: 4 }, { rotate: 2 }),
  ]);
  const { rects, area } = textureLutSolidRects(lut);
  assert.equal(rects.length, 5 * OPAQUE_RECT_FLOATS);
  assert.deepEqual(Array.from(rects.subarray(0, 4)), [0.25, 0.25, 0.5, 0.75]);
  assert.deepEqual(Array.from(rects.subarray(4, 8)), [0, 0, 0, 0], 'none');
  assert.deepEqual(Array.from(rects.subarray(8, 12)), [0, 0, 0.125, 1]);
  assert.deepEqual(Array.from(rects.subarray(12)), new Array(8).fill(0), 'past the frame, or a turned frame: none');
  // The area past the inner draw's half-texel insets: (w - 1) x (h - 1); a column one texel wide has none.
  assert.deepEqual(Array.from(area), [6, 0, 0, 0, 0]);
  assert.equal(textureLutSolidRects(new Float32Array(12)), null);
});

test('the inner program: the corner on the solid rectangle, a little past its row\'s depth, no discard, and its guard', () => {
  const indexed = spriteIndexedWgsl(wgsl);
  const sources = {
    split: opaqueVertexWgsl(wgsl),
    slots: opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(indexed, true)),
    rows: opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(indexed, true), { poseBlock: 512 }),
  };
  for (const [name, source] of Object.entries(sources)) {
    const inner = opaqueInnerWgsl(source);
    assert.ok(!inner.includes('discard'), `${name}: no discard`);
    assert.match(inner, new RegExp(`@group\\(2\\) @binding\\(${OPAQUE_RECTS_BINDING}\\) var<storage, read> uOpRects: array<vec4<f32>>;`));
    assert.match(inner, /let weedQ = weedRect\.xy \+ weedInset \+ aQuad \* max\(weedSize, vec2<f32>\(0\.0\)\);\n {2}let content = aInstTrim\.xy \+ weedQ \* aInstTrim\.zw;/);
    assert.match(inner, /let weedInset = 0\.515625 \/ max\(weedTexels, vec2<f32>\(1\.0\)\);/);
    assert.match(inner, /out\.vLocal = weedQ;/);
    assert.ok(!/aQuad \* aInstTrim/.test(inner), `${name}: no corner on the whole quad`);
    // The guard and the depth past the row's own come last, after everything the vertex writes.
    const guard = inner.indexOf('out.position.z = out.position.z + 1.19209290e-7;');
    const collapse = inner.indexOf('if (!weedInner) { out.position = vec4<f32>(0.0, 0.0, -1.0, 1.0); }');
    assert.ok(guard > inner.indexOf('out.vTileOff = aInstTileOff;') && collapse > guard, `${name}: the guard last`);
    assert.ok(inner.indexOf('return out;\n}', collapse) - collapse < 80, `${name}: then mainVert returns`);
    assert.match(inner, /all\(aInstTileInv == vec2<f32>\(0\.0\)\) && out\.vColor\.a >= 1\.0/);
    // Without a bias the read stays under level 0 by half a level at (texels a pixel)^2 <= 0.5.
    assert.match(inner, /<= 0\.500000 \* weedDet \* weedDet;/);
    // The rest of the program is the opaque program's, its fragment the blend's colour.
    assert.equal(inner.slice(inner.indexOf('@fragment')), source.slice(source.indexOf('@fragment')));
  }
  // With the atlas's mip bias (-1: a level up), the limit is 4^(1 - 0.5) = 2.
  assert.match(opaqueInnerWgsl(opaqueVertexWgsl(mipmapBiasSource(wgsl, -1))), /<= 2\.000000 \* weedDet \* weedDet;/);
  // On the pixel grid the corners move with it: no inner program.
  assert.equal(opaqueInnerWgsl(opaqueVertexWgsl(pixelSnapWgsl(wgsl))), null);
  assert.throws(() => opaqueInnerWgsl('fn mainVert() {}'), /opaque pass's sprite WGSL/);

  // Its program's layout names what the WGSL declares, the rectangles and the atlas readable from the vertex stage.
  const GpuProgram = { from: (o) => o };
  const declared = (source) => new Map([...source.matchAll(/@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<[^>]+>)?\s+(\w+)/g)].map((m) => [m[3], `${m[1]}:${m[2]}`]));
  for (const [keyed, poses, source] of [[false, false, sources.split], [true, false, sources.slots], [true, true, sources.rows]]) {
    const program = instancedSpriteOpaqueGpuProgram(GpuProgram, opaqueInnerWgsl(source), 'e576', { keyed, poses, inner: true });
    const have = declared(program.vertex.source);
    for (const [name, binding] of Object.entries(program.layout[2])) {
      assert.equal(have.get(name), `2:${binding}`, `${name}`);
      assert.ok(program.gpuLayout[2].some((e) => e.binding === binding), `gpuLayout ${binding}`);
    }
    assert.equal(program.layout[2].uOpRects, OPAQUE_RECTS_BINDING);
    assert.equal(program.gpuLayout[2].find((e) => e.binding === 0).visibility, gpuStageVF());
    const plain = instancedSpriteOpaqueGpuProgram(GpuProgram, opaqueFragmentWgsl(source), 'e569', { keyed, poses });
    assert.equal(plain.layout[2].uOpRects, undefined, 'the opaque program has none');
  }
});

const SHADERS = { sprite: wgsl };

test('a WebGPU batch draws the inner program where frames have solid rectangles, its cover their frames\' solid texels', () => {
  const batch = new InstancedSpriteBatch({
    capacity: 16, label: 'e576', split: true, useWebGpu: true, shaders: SHADERS, opaquePass: { maxStorageBytes: 1 << 20 },
  });
  assert.equal(batch.opaqueOn, true);
  assert.ok(batch._opInnerShader !== null && batch._opRectBuffer !== null);
  assert.equal(batch._opInnerShader.resources.uOpRects, batch._opRectBuffer);
  assert.equal(batch._opInnerShader.resources.uniforms, batch._opShader.resources.uniforms);
  const texels = new Uint8Array(4);
  const solid = new Float32Array([40, 30, 0, 9]);
  // Without rectangles (an atlas baked before E-576): the opaque program, over the solid texels.
  batch.setFrameTexels(texels, solid, { rects: new Float32Array(16), area: new Float32Array(4) });
  assert.equal(batch._opInner, false);
  assert.equal(batch._opArea, solid);
  batch.setFrameTexels(texels, solid);
  assert.equal(batch._opInner, false);
  // With some: the inner program, the rectangles going up in their buffer, the cover the solid texels of the frames it
  // draws (a rectangle past its insets) alone.
  const rects = new Float32Array(16);
  rects.set([0.25, 0.25, 0.5, 0.75], 0);
  rects.set([0, 0, 0.125, 1], 4);
  const area = new Float32Array([6, 0, 0, 0]);
  batch.setFrameTexels(texels, solid, { rects, area });
  assert.equal(batch._opInner, true);
  assert.deepEqual(Array.from(batch._opArea), [40, 0, 0, 0]);
  assert.equal(batch._opRectBuffer.data, rects);
  // Solid texels unknown: the pass always drawn, as without rectangles.
  batch.setFrameTexels(texels, null, { rects, area });
  assert.equal(batch._opInner, true);
  assert.equal(batch._opArea.length, 0);
  batch.setFrameTexels(texels, solid, { rects, area });
  const variants = batch.opaqueVariants().map((v) => v.shader);
  assert.deepEqual(variants, [batch._opShader, batch._opInnerShader, batch.shader]);
  // A batch on the pixel grid has no inner draw: the opaque program, over the solid texels.
  const snapped = new InstancedSpriteBatch({
    capacity: 16, label: 'e576-snap', split: true, useWebGpu: true, shaders: { sprite: pixelSnapWgsl(wgsl) },
    opaquePass: { maxStorageBytes: 1 << 20 },
  });
  assert.equal(snapped.opaqueOn, true);
  assert.equal(snapped._opInnerShader, null);
  snapped.setFrameTexels(texels, solid, { rects, area });
  assert.equal(snapped._opInner, false);
  assert.equal(snapped._opArea, solid);
});

test('E-578: a depth16unorm canvas where the rows fit 16 bits and nothing needs the stencil, the inner draw a step and a half past', () => {
  const base = { webgpu: true, rows: 20000, lighting: false, pixelDepth: false };
  assert.equal(opaqueCanvasDepth16(base), true);
  assert.equal(opaqueCanvasDepth16({ ...base, rows: OPAQUE_DEPTH16_MAX_ROWS }), true);
  assert.equal(opaqueCanvasDepth16({ ...base, rows: OPAQUE_DEPTH16_MAX_ROWS + 1 }), false, 'rows past two steps apart');
  assert.equal(opaqueCanvasDepth16({ ...base, webgpu: false }), false, 'WebGL keeps its canvas');
  assert.equal(opaqueCanvasDepth16({ ...base, lighting: true }), false, 'the light uses the stencil');
  assert.equal(opaqueCanvasDepth16({ ...base, pixelDepth: true }), false, 'pixel depth needs 23 bits');
  assert.equal(opaqueCanvasDepth16({ ...base, rows: 0 }), false);
  // Rows two 16-bit steps apart round to their own steps, and the inner draw's depth past each one's rounds past it.
  const denom = OPAQUE_DEPTH16_MAX_ROWS + 1;
  const q = (d) => Math.round(Math.fround(d) * 65535);
  for (let k = 0; k < denom - 1; k += 7) {
    const d = 1 - (k + 1) / denom;
    const nearer = 1 - (k + 2) / denom;
    assert.ok(q(nearer) < q(d), `row ${k}`);
    assert.ok(q(Math.fround(d) + Math.fround(OPAQUE_INNER_DEPTH16_PAST)) > q(d), `row ${k}'s inner`);
  }
  // The program takes the step it is given; the batch, its helper's.
  const source = opaqueVertexWgsl(wgsl);
  assert.match(opaqueInnerWgsl(source, { depthPast: OPAQUE_INNER_DEPTH16_PAST }), /out\.position\.z = out\.position\.z \+ 2\.28885328e-5;/);
  const batch = new InstancedSpriteBatch({
    capacity: 16, label: 'e578', split: true, useWebGpu: true, shaders: SHADERS,
    opaquePass: { maxStorageBytes: 1 << 20, depthPast: OPAQUE_INNER_DEPTH16_PAST },
  });
  assert.match(batch._opInnerShader.gpuProgram.vertex.source, /out\.position\.z = out\.position\.z \+ 2\.28885328e-5;/);
  const plain = new InstancedSpriteBatch({ capacity: 16, label: 'e578-24', split: true, useWebGpu: true, shaders: SHADERS, opaquePass: { maxStorageBytes: 1 << 20 } });
  assert.match(plain._opInnerShader.gpuProgram.vertex.source, /out\.position\.z = out\.position\.z \+ 1\.19209290e-7;/);
});
