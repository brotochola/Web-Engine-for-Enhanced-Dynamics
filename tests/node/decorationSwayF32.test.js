// E-505, float32: sway_free_f32x4 (wasm/decorationSway.c) against sway_free, its double sway, which
// decorationSwayWasm.test.js ties to the JS sway, on that test's frames (tests/helpers/decorationSwayScenarios.mjs:
// Predator's grass, then random decorations through every branch, chunks of 1, 37 and 1024, the 32-bit parents),
// each through the bench's wrapper (swayFrameWasm). Each frame starts from the double kernel's bytes; the sway writes
// rotC and rotS from the base rotation every frame and keeps no float32 state of its own (an impulse's phase stays
// double), so frame by frame is the whole story. compareSwayStates (decorationSwayWasmMicrobench.mjs) must pass:
// - every column and the snapshot exactly as the double's (any NaN for NaN);
// - rotC and rotS within swayF32Slack: 2^-21 · (1 + |amplitude|) · (1 + |baseRotC| + |baseRotS|), 1.2e-6 for
//   Predator's grass (4e-5 px at the tip of a 30 px blade), except a loop decoration whose angle is within that of
//   0.08 rad, which may cross the JS's own step there (cos 0.08 against 1) a frame early or late;
// - except where swayF32Free holds nothing to compare: an infinite or NaN amplitude or base rotation, or a loop
//   amplitude past 6.6e6 rad, where the double rotation is Math.cos of an angle no rounding defines (these
//   frames sway amplitudes of 3e38); how many of those differ goes to the diagnostics.
// Two mutants must fail: the skew cosine 1.5 off by 1e-4 and the small-angle bound 0.08 moved to 0.07, both in
// the binary (a mutant's sway_free_f32x4 against the unchanged fixture's sway_free).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  compareSwayStates,
  setupSwayKernel,
  SWAY_F32_EXPORTS,
  SWAY_SLOTS,
  swayFrameWasm,
} from '../bench/decorationSwayWasmMicrobench.mjs';
import {
  DT,
  frameDelta,
  LIST_CAPS,
  N,
  PHASES,
  pickSnapshot,
  rng,
  scramble,
  stateViews,
  useWideParents,
} from '../helpers/decorationSwayScenarios.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIST_CAP_SLOT = SWAY_SLOTS.indexOf('listCap');
const BINARY = fs.readFileSync(path.join(root, 'src/wasm/engine.wasm'));

/** The float32 sways of `bytes` (the fixture, or a mutant of it) on `memory`, by variant. */
function kernelsOf(bytes, memory) {
  const exports = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { memory } }).exports;
  return Object.fromEntries(Object.entries(SWAY_F32_EXPORTS).map(([v, name]) => [v, exports[name]]));
}

/**
 * The scenario frames with the double kernel, then each float32 variant of `bytes` from the same bytes.
 * Returns the first violation and what was seen.
 */
async function runFrames(bytes = BINARY) {
  const s = await setupSwayKernel({ n: N, listCap: 1024, seed: 0x5ee0 });
  const w = s.worker;
  const double = s.b.free;
  const kernels = kernelsOf(bytes, s.memory);
  const r = rng(0xdec0);
  const mem = new Uint8Array(s.buffer, 0, s.layout.bytes);
  const stats = Object.fromEntries(Object.keys(kernels).map((v) => [v, { stepFlips: 0, worst: 0 }]));
  let frame = 0;
  for (const p of PHASES) {
    if (p.wide) useWideParents(s);
    for (let f = 0; f < p.frames; f++, frame++) {
      s.b.table[LIST_CAP_SLOT] = LIST_CAPS[frame % LIST_CAPS.length];
      let deltaTime = DT;
      if (!p.predator) {
        scramble(r, s, f === 0 ? 1 : 0.25, p.wide);
        pickSnapshot(r, s);
        deltaTime = frameDelta(r);
      }
      w.accumulatedTime += DT;
      const before = mem.slice();
      s.b.free = double;
      swayFrameWasm(s.b, w, deltaTime);
      const ref = mem.slice();
      for (const [v, fn] of Object.entries(kernels)) {
        mem.set(before);
        s.b.free = fn;
        swayFrameWasm(s.b, w, deltaTime);
        const bad = compareSwayStates(stateViews(s), ref, mem.slice(), w.accumulatedTime * 0.002, stats[v]);
        if (bad) return { violation: `${v}, ${p.name} frame ${f} (deltaTime ${deltaTime}): ${bad}`, stats, frame };
      }
      mem.set(ref);
    }
  }
  s.b.free = double;
  return { violation: null, stats, frame };
}

test('float32 sways stay within tolerance of the double kernel, frame after frame', async (t) => {
  const r = await runFrames();
  assert.equal(r.violation, null);
  assert.ok(r.frame > 100, `${r.frame} frames`);
  for (const [v, st] of Object.entries(r.stats)) {
    t.diagnostic(`${v}: rotation error at most ${(st.worstAbs ?? 0).toExponential(2)}, ${(st.worst * 100).toFixed(0)} % of its slack; ${st.stepFlips} decorations across the 0.08 rad step; ${st.free ?? 0} free rotations (3e38 amplitudes, infinite bases) that differ`);
  }
});

/**
 * The bytes of `v` as a little-endian float64, as an `f32.const` of it, or as the `i32.const` of a float32's bits
 * (signed LEB128).
 */
function f64Bytes(v) {
  return new Uint8Array(new Float64Array([v]).buffer);
}
function f32ConstBytes(v) {
  return new Uint8Array([0x43, ...new Uint8Array(new Float32Array([v]).buffer)]);
}
function f32StoreBytes(v) {
  let bits = new Int32Array(new Float32Array([v]).buffer)[0];
  const out = [0x41];
  for (;;) {
    const byte = bits & 0x7f;
    bits >>= 7;
    const done = (bits === 0 && (byte & 0x40) === 0) || (bits === -1 && (byte & 0x40) !== 0);
    out.push(done ? byte : byte | 0x80);
    if (done) return new Uint8Array(out);
  }
}

/** `bytes` with every occurrence of `pat` replaced by `rep` (the same length). */
function patch(bytes, pat, rep) {
  assert.equal(pat.length, rep.length);
  const out = new Uint8Array(bytes);
  let hits = 0;
  for (let k = 0; k + pat.length <= out.length; k++) {
    if (pat.every((b, j) => out[k + j] === b)) {
      out.set(rep, k);
      hits++;
      k += pat.length - 1;
    }
  }
  return { bytes: out, hits };
}

test('the tolerance catches a wrong skew cosine and a moved small-angle bound', async () => {
  for (const m of [
    // The kernel stores the constant 1.5f as the i32 of its bits (the scalar step) or selects it as an f32.const (four
    // at a time); its bound is a double (the scalar step) and a float (four at a time).
    { pats: [[f32StoreBytes(1.5), f32StoreBytes(1.5001)], [f32ConstBytes(1.5), f32ConstBytes(1.5001)]], caught: /rotC\[/, what: 'the skew cosine 1.5' },
    { pats: [[f64Bytes(0.08), f64Bytes(0.07)], [f32ConstBytes(0.08), f32ConstBytes(0.07)]], caught: /rot[CS]\[/, what: 'the small-angle bound' },
  ]) {
    let bytes = BINARY;
    let hits = 0;
    for (const [pat, rep] of m.pats) {
      const out = patch(bytes, pat, rep);
      bytes = out.bytes;
      hits += out.hits;
    }
    assert.ok(hits >= 1, `${m.what} is in the binary (${hits} found)`);
    const r = await runFrames(bytes);
    assert.match(String(r.violation), m.caught, m.what);
  }
});
