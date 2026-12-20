// E-576: WebGPU's opaque pass without a discard (opaquePass.js opaqueInnerWgsl). On Dawn a draw that writes depth and may
// discard got no early depth rejection (the GTX 1650 with Dawn's float depth formats, the Radeon on either API), so the
// pass draws each row's quad shrunk to its frame's largest solid rectangle instead, half an atlas texel inside it, a
// little past its row's depth, and the batch's own mesh draws the row's fragment there again. Here: the rectangle each
// frame's scan finds (frameScan.js), the texture table keeping it beside the LUT, the program the edit
// makes (the batch drawing it where frames have one: opaquePassWebgpu.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';

import { BUILTIN_FRAME_TEXELS } from '../../src/render/frameBase.js';
import { frameSolidRect } from '../reference/frameScan.mjs';
import {
  OPAQUE_DEPTH16_MAX_ROWS, OPAQUE_INNER_DEPTH16_PAST, OPAQUE_RECTS_BINDING, OPAQUE_RECT_FLOATS, opaqueCanvasDepth16, opaqueFragmentWgsl, opaqueInnerWgsl, opaqueKeyedDepthWgsl, opaqueSlotsVertexWgsl,
} from '../../src/render/opaquePass.js';
import { buildTextureLut, textureLutSolidRects } from '../../src/render/instancedSpriteBatch.js';
import { atlasTablesOf } from '../helpers/atlas.mjs';
import { spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { pixelSnapWgsl } from '../../src/render/pixelSnap.js';
import { mipmapBiasSource } from '../../src/render/mipmapBias.js';
import { instancedSpriteOpaqueGpuProgram } from '../../src/render/webgpu/instancedSpriteWgsl.js';
import { gpuStageVF } from '../../src/render/webgpu/pixiMeshWgsl.js';
import { readEngineShader } from './engineShaderSources.mjs';
import { MATRICES, frameTable, spritePixelRun, spriteRowVertexRun } from '../helpers/spriteRun.mjs';
import { wgslResources, wgslTexture } from '../helpers/wgslRun.mjs';

const wgsl = readEngineShader('instancedSprite.wgsl');

/** The opaque program's vertex source over a sprite WGSL (a keyed frame, its poses blocks of `poseBlock` floats). */
const slotsVertex = (source, poseBlock = 512) => opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(spriteIndexedWgsl(source), true), { poseBlock });

// N-699: the inner program runs on the CPU (spriteRun.mjs) instead of matching its lines. Frame 2 of three (10 x 20 px, an
// atlas of its size with one level below), its solid rectangle the quarter from (0.25, 0.5), half the frame wide, drawn by
// queue row 7 at (100, 50) from draw slot 9: the row's depth 1 - 10 / 64.
const LUT = wgslTexture(9, 1, new Float32Array(Array(3).fill([...frameTable(10, 20).data]).flat()));
const RECT = [0.25, 0.5, 0.5, 0.25];
const INSET = [0.515625 / 10, 0.515625 / 20];
const ROW_DEPTH = Math.fround(1 - 10 / 64);
const COLLAPSED = [0, 0, -1, 1];
/** The inner program's vertex outputs at corner `aQuad`; `resolution` the canvas's px, `levels` the atlas's. */
function corner(source, aQuad, { tint = 0xffffffff, tileInv = [0, 0], rect = RECT, resolution = [4, 4], levels = 2, poseBlock = 512 } = {}) {
  const atlas = wgslTexture(10, 20, new Float32Array(800), levels > 1 ? { mips: [new Float32Array(200)] } : {});
  return spriteRowVertexRun(source, { aQuad, aInstTexId: 2, tint, aInstTileInv: tileInv }, {
    slot: 9, poseBlock, uniforms: { uOpDepth: 1 / 64 },
    resources: {
      uTexLut: LUT, uOpRects: new Float32Array([...new Array(8).fill(0), ...rect]), uTexture: atlas,
      globalUniforms: { ...MATRICES.globalUniforms, uResolution: resolution },
    },
  });
}
const near = (a, b, what, eps = 1e-4) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < eps), `${what}: ${a} against ${b}`);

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
  assert.deepEqual(BUILTIN_FRAME_TEXELS._white.solidRect, [0, 0, 8, 8]);
  assert.equal(BUILTIN_FRAME_TEXELS._empty.solidRect, undefined);
});

test('the texture table keeps the scan\'s rectangle beside the LUT, in the frame\'s 0..1', () => {
  const frame = { x: 0, y: 0, w: 8, h: 4 };
  const lut = buildTextureLut(atlasTablesOf({
    frames: {
      a: { frame, base: { texels: 0, solidRect: [2, 1, 4, 3] } },
      b: { frame, base: { texels: 0 } },
      c: { frame, base: { texels: 0, solidRect: [0, 0, 1, 4] } },
      d: { frame, base: { texels: 0, solidRect: [6, 0, 4, 4] } },
      e: { frame },
    },
    animations: { all: ['a', 'b', 'c', 'd', 'e'] },
  }));
  const { rects, area } = textureLutSolidRects(lut);
  assert.equal(rects.length, 5 * OPAQUE_RECT_FLOATS);
  assert.deepEqual(Array.from(rects.subarray(0, 4)), [0.25, 0.25, 0.5, 0.75]);
  assert.deepEqual(Array.from(rects.subarray(4, 8)), [0, 0, 0, 0], 'none');
  assert.deepEqual(Array.from(rects.subarray(8, 12)), [0, 0, 0.125, 1]);
  assert.deepEqual(Array.from(rects.subarray(12)), new Array(8).fill(0), 'past the frame, or no scan read it: none');
  // The area past the inner draw's half-texel insets: (w - 1) x (h - 1); a column one texel wide has none.
  assert.deepEqual(Array.from(area), [6, 0, 0, 0, 0]);
  assert.equal(textureLutSolidRects(new Float32Array(12)), null);
});

test('the inner program: the corner on the solid rectangle, a little past its row\'s depth, no discard, and its guard', () => {
  const sources = { 512: slotsVertex(wgsl), 4096: slotsVertex(wgsl, 4096) };
  for (const [name, source] of Object.entries(sources)) {
    const inner = opaqueInnerWgsl(source);
    const run = (q, opts) => corner(inner, q, { poseBlock: Number(name), ...opts });
    assert.deepEqual(wgslResources(inner).uOpRects, { at: `2:${OPAQUE_RECTS_BINDING}`, type: 'array<vec4<f32>>', access: 'read' });
    // The corner on the rectangle, half an atlas texel and a 64th inside it (0.515625 / 10, / 20), not on the whole quad;
    // the depth past the row's own.
    for (const q of [[0, 0], [1, 1]]) {
      const out = run(q);
      const local = [0, 1].map((k) => RECT[k] + INSET[k] + q[k] * (RECT[2 + k] - 2 * INSET[k]));
      near(out.vLocal, local, `${name}: corner ${q}`);
      near(out.vPlace, local, `${name}: its place on the frame`);
      near(out.position.slice(0, 2), [100 + 10 * local[0], 50 + 20 * local[1]], `${name}: corner ${q}`);
      assert.deepEqual(out.position.slice(2), [Math.fround(ROW_DEPTH + Math.fround(1.19209290e-7)), 1], `${name}: the depth past the row's`);
    }
    // Collapsed, after everything the vertex writes (no depth step on it): a tile, a tint under alpha 1, a rectangle no
    // wider than its insets, and a read past level 0 alone: (texels a pixel)^2 over 0.5 without a bias (a frame's texel a
    // px here), where the atlas has levels below.
    assert.deepEqual(run([1, 1], { tileInv: [0.5, 0] }).position, COLLAPSED, `${name}: a tile`);
    assert.deepEqual(run([1, 1], { tint: 0xf0ffffff }).position, COLLAPSED, `${name}: a tint under 1`);
    assert.deepEqual(run([1, 1], { rect: [0.25, 0.5, 2 * INSET[0], 0.25] }).position, COLLAPSED, `${name}: a thin rectangle`);
    assert.deepEqual(run([1, 1], { resolution: [2, 2] }).position, COLLAPSED, `${name}: past level 0`);
    assert.notDeepEqual(run([1, 1], { resolution: [2, 2], levels: 1 }).position, COLLAPSED, `${name}: an atlas of one level`);
    // The rest of the program is the opaque program's, its fragments the blend's colour, with no discard.
    const half = [0.3, 0.15, 0.05, 0.5];
    for (const entry of ['mainFrag', 'mainFragAdd']) {
      assert.deepEqual(spritePixelRun(inner, entry, {}, { texel: half }), spritePixelRun(source, entry, {}, { texel: half }), `${name}: ${entry}`);
    }
    assert.equal(spritePixelRun(inner, 'mainFrag', {}, { texel: half }).discarded, false, `${name}: no discard`);
  }
  // With the atlas's mip bias (-1: a level up), the limit is 4^(1 - 0.5) = 2.
  const biased = opaqueInnerWgsl(slotsVertex(mipmapBiasSource(wgsl, -1)));
  assert.notDeepEqual(corner(biased, [1, 1], { resolution: [2, 2] }).position, COLLAPSED, 'a level up: level 0 alone');
  assert.deepEqual(corner(biased, [1, 1], { resolution: [1, 1] }).position, COLLAPSED);
  // On the pixel grid the corners move with it: no inner program.
  assert.equal(opaqueInnerWgsl(slotsVertex(pixelSnapWgsl(wgsl))), null);
  assert.throws(() => opaqueInnerWgsl('fn mainVert() {}'), /opaque pass's sprite WGSL/);

  // Its program's layout names what the WGSL declares, the rectangles and the atlas readable from the vertex stage.
  const GpuProgram = { from: (o) => o };
  const declared = (source) => new Map([...source.matchAll(/@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<[^>]+>)?\s+(\w+)/g)].map((m) => [m[3], `${m[1]}:${m[2]}`]));
  for (const source of Object.values(sources)) {
    const program = instancedSpriteOpaqueGpuProgram(GpuProgram, opaqueInnerWgsl(source), 'e576', { inner: true });
    const have = declared(program.vertex.source);
    for (const [name, binding] of Object.entries(program.layout[2])) {
      assert.equal(have.get(name), `2:${binding}`, `${name}`);
      assert.ok(program.gpuLayout[2].some((e) => e.binding === binding), `gpuLayout ${binding}`);
    }
    assert.equal(program.layout[2].uOpRects, OPAQUE_RECTS_BINDING);
    assert.equal(program.gpuLayout[2].find((e) => e.binding === 0).visibility, gpuStageVF());
    const plain = instancedSpriteOpaqueGpuProgram(GpuProgram, opaqueFragmentWgsl(source), 'e569');
    assert.equal(plain.layout[2].uOpRects, undefined, 'the opaque program has none');
  }
});

test('E-578: a depth16unorm canvas where the rows fit 16 bits and nothing needs the stencil, the inner draw a step and a half past', () => {
  const base = { webgpu: true, rows: 20000, lighting: false, floorDepth: false };
  assert.equal(opaqueCanvasDepth16(base), true);
  assert.equal(opaqueCanvasDepth16({ ...base, rows: OPAQUE_DEPTH16_MAX_ROWS }), true);
  assert.equal(opaqueCanvasDepth16({ ...base, rows: OPAQUE_DEPTH16_MAX_ROWS + 1 }), false, 'rows past two steps apart');
  assert.equal(opaqueCanvasDepth16({ ...base, webgpu: false }), false, 'WebGL keeps its canvas');
  assert.equal(opaqueCanvasDepth16({ ...base, lighting: true }), false, 'the light uses the stencil');
  assert.equal(opaqueCanvasDepth16({ ...base, floorDepth: true }), false, 'a floor place needs 23 bits');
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
  // The program takes the step it is given (the batch its helper's: opaquePassWebgpu.test.js).
  const source = slotsVertex(wgsl);
  const past = corner(opaqueInnerWgsl(source, { depthPast: OPAQUE_INNER_DEPTH16_PAST }), [1, 1]).position[2];
  assert.equal(past, Math.fround(ROW_DEPTH + Math.fround(2.28885328e-5)));
});
