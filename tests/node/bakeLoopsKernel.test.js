// WS-9: wasm/bakeLoops.c's fixOutline and normalsFromHeight give spriteMaps.js's bytes: four pixels of a row at a time
// (bake_fix_outline, bake_normals_from_height) and a pixel at a time (the test module's _scalar exports), through the
// copies a client makes (tests/bench/bakeLoopsKernelMicrobench.mjs fixOutlineIn, normalsFromHeightIn), and through the
// engine's own client on engine.wasm (src/core/atlas/bakeLoops.js). On the bench's
// real frames, on small random frames (1 to 5 px a side; 1, 2 and 3 px wide or high; every width a row's four-pixel steps
// leave 0 to 3 pixels after), on plateaus the outline fix raises, and on heights the bytes never give.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import '../helpers/atlasKernels.mjs';
import { BAKE_LOOPS_IN_KERNEL, fixOutlineInKernel, normalsFromHeightInKernel } from '../../src/core/atlas/bakeLoops.js';
import { fixOutline, maskTwinTexels, normalsFromHeight, opaqueMask, readHeights } from '../../src/render/spriteMaps.js';
import { fixOutlineIn, loadBakeVariants, normalsFromHeightIn } from '../bench/bakeLoopsKernelMicrobench.mjs';
import { loadSet } from '../bench/bakeLoopsMicrobench.mjs';
import { mulberry32 } from '../bench/benchMath.js';

const kernel = await loadBakeVariants(1 << 20);
const inTest = (fix, normals) => ({
  fix: (...args) => fixOutlineIn(kernel.memory, fix, ...args),
  normals: (...args) => normalsFromHeightIn(kernel.memory, normals, ...args),
});
const FORMS = {
  simd: inTest(kernel.exports.bake_fix_outline, kernel.exports.bake_normals_from_height),
  scalar: inTest(kernel.exports.bake_fix_outline_scalar, kernel.exports.bake_normals_from_height_scalar),
  engine: { fix: fixOutlineInKernel, normals: normalsFromHeightInKernel },
};

const words = (a) => new Uint32Array(a.buffer, a.byteOffset, a.byteLength >> 2);
/** A float32 word that is a NaN. */
const nan = (u) => (u & 0x7f800000) === 0x7f800000 && (u & 0x7fffff) !== 0;
/** Float32Arrays' bits equal, -0 against 0 counted; a NaN against any NaN passes: which NaN an operation gives (its sign,
 * its payload) is the compiler's and the CPU's, not the language's (V8's tiers may differ too). */
function sameBytes(got, want, what) {
  const a = words(got);
  const b = words(want);
  assert.equal(a.length, b.length, `${what}: length`);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i] && !(nan(a[i]) && nan(b[i]))) {
      assert.deepStrictEqual([...a.subarray(i, i + 3)].map((u) => u.toString(16)), [...b.subarray(i, i + 3)].map((u) => u.toString(16)), `${what}: word ${i} of ${a.length}`);
    }
  }
}

/** Both functions on one frame, every form against the JavaScript. */
function check(what, heights, opaque, w, h, step = 3, strength = 1) {
  const want = heights.slice();
  const raised = fixOutline(want, opaque, w, h, step);
  const normals = normalsFromHeight(want, opaque, w, h, strength);
  for (const [form, fn] of Object.entries(FORMS)) {
    const got = heights.slice();
    assert.equal(fn.fix(got, opaque, w, h, step), raised, `${what} ${form} fixOutline raised`);
    sameBytes(got, want, `${what} ${form} fixOutline`);
    sameBytes(fn.normals(want, opaque, w, h, strength), normals, `${what} ${form} normals ${strength}`);
  }
  return raised;
}

/** Heights in plateaus 0, 3 and 10 px high with noise on them (the steps the outline fix raises), opaque at `fill`. */
function randomFrame(rand, w, h, fill) {
  const opaque = new Uint8Array(w * h);
  const heights = new Float32Array(w * h);
  for (let p = 0; p < w * h; p++) {
    opaque[p] = rand() < fill ? (rand() < 0.5 ? 1 : 255) : 0;
    heights[p] = [0, 3, 10][Math.floor(rand() * 3)] + Math.floor(rand() * 64) / 64;
  }
  return { opaque, heights };
}

test('the bench\'s real frames (the barrio\'s cars and people, the light bench\'s sheets) give the JavaScript\'s bytes', () => {
  let raised = 0;
  let frames = 0;
  for (const set of ['heights', 'lightBench']) {
    for (const f of loadSet(set)) {
      raised += check(`${set} #${frames}`, readHeights(f.height, f.w, f.h, 0), opaqueMask(f.color, f.w, f.h), f.w, f.h);
      frames++;
    }
  }
  assert.ok(frames > 2000, `${frames} frames`);
  assert.ok(raised > 0, 'the outline fix raised none of them');
});

test('random frames 1 to 5 px a side, every fill, give the JavaScript\'s bytes', () => {
  const rand = mulberry32(9001);
  for (let w = 1; w <= 5; w++) {
    for (let h = 1; h <= 5; h++) {
      for (const fill of [0, 0.3, 0.7, 1]) {
        for (let k = 0; k < 6; k++) {
          const f = randomFrame(rand, w, h, fill);
          check(`${w}x${h} fill ${fill} #${k}`, f.heights, f.opaque, w, h);
        }
      }
    }
  }
});

test('frames 1, 2 and 3 px wide or high, and every width up to 24 (0 to 3 pixels after a row\'s steps of four)', () => {
  const rand = mulberry32(9002);
  const sizes = [];
  for (const thin of [1, 2, 3]) for (const long of [7, 33, 70]) sizes.push([thin, long], [long, thin]);
  for (let w = 3; w <= 24; w++) sizes.push([w, 6], [w, 17]);
  let raised = 0;
  for (const [w, h] of sizes) {
    for (const fill of [0.2, 0.6, 0.9, 1]) {
      const f = randomFrame(rand, w, h, fill);
      raised += check(`${w}x${h} fill ${fill}`, f.heights, f.opaque, w, h, 3, fill === 1 ? 2.5 : 1);
    }
  }
  assert.ok(raised > 100, `raised ${raised}`);
});

test('an outline: a plateau\'s north edge 9 px lower, and a pixel with nothing above whose lower one is higher', () => {
  const w = 12;
  const h = 9;
  const opaque = new Uint8Array(w * h);
  const heights = new Float32Array(w * h);
  for (let y = 2; y < 8; y++) for (let x = 1; x < 11; x++) {
    opaque[y * w + x] = 1;
    heights[y * w + x] = y === 2 ? 1 : 10;
  }
  assert.ok(check('plateau', heights, opaque, w, h) >= 10);
});

test('heights the bytes never give (NaN, infinities, -0, negatives, huge, tiny) give the JavaScript\'s bytes', () => {
  const rand = mulberry32(9003);
  const odd = [NaN, Infinity, -Infinity, -0, 0, -5, 3.5, 1e30, -1e-45, 2.5e-39];
  for (const [w, h] of [[1, 1], [3, 3], [4, 5], [9, 7], [13, 6]]) {
    for (let k = 0; k < 20; k++) {
      const opaque = new Uint8Array(w * h);
      const heights = new Float32Array(w * h);
      for (let p = 0; p < w * h; p++) {
        opaque[p] = rand() < 0.75 ? 1 : 0;
        heights[p] = rand() < 0.3 ? odd[Math.floor(rand() * odd.length)] : rand() * 20;
      }
      check(`${w}x${h} #${k}`, heights, opaque, w, h);
    }
  }
});

test('maskTwinTexels with the loops in C (as twinPage.js gives them) makes its JavaScript\'s texels: heights, reliefs, both, a normal map', () => {
  const rand = mulberry32(9004);
  const rgba = (w, h, alpha) => {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < px.length; i++) px[i] = (i & 3) === 3 && alpha ? (rand() < 0.7 ? 255 : 0) : Math.floor(rand() * 256);
    return px;
  };
  for (const [w, h] of [[1, 1], [2, 5], [3, 3], [7, 4], [16, 9], [41, 23]]) {
    for (let k = 0; k < 8; k++) {
      const opaque = opaqueMask(rgba(w, h, true), w, h);
      const frame = {
        opaque, w, h, maxHeight: k & 1 ? 0 : 12, heightScale: k & 2 ? 1 : 0.75,
        height: k % 4 !== 3 ? rgba(w, h, false) : null,
        relief: k >= 3 ? rgba(w, h, false) : null,
        normal: k === 7 ? rgba(w, h, false) : null,
        strength: 1 + (k & 1),
      };
      const want = maskTwinTexels(frame);
      const got = maskTwinTexels(frame, BAKE_LOOPS_IN_KERNEL);
      assert.ok(want !== null);
      assert.deepStrictEqual(got, want, `${w}x${h} #${k}`);
    }
  }
});
