// E-129: the decoration sway for a pool past 65 535 decorations (wasm/decorationSway.c's _u32 exports: the frame's
// snapshot and the chunk list u32). On the sway parity frames (tests/helpers/decorationSwayScenarios.mjs: Predator's
// grass, then random decorations through every branch, chunks of 1, 37 and 1024, the 32-bit parents), with the
// snapshot and list laid out as u32 (setupSwayKernel's slotBytes 4), through the bench's wrapper (swayFrameWasm), each
// frame from the same bytes:
// - sway_free_u32 writes what its 16-bit export writes on the same decorations, bit for bit, and so does
//   sway_free_f32x4_u32 against sway_free_f32x4;
// - sway_free_f32x4_u32 stays within compareSwayStates' tolerance (the float32 test's) of sway_free_u32.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compareSwayStates, setupSwayKernel, SWAY_SLOTS, swayFrameWasm } from '../bench/decorationSwayWasmMicrobench.mjs';
import { instantiateBothForms } from '../helpers/doubleKernels.mjs';
import { DT, frameDelta, LIST_CAPS, N, PHASES, pickSnapshot, rng, scramble, stateViews, useWideParents } from '../helpers/decorationSwayScenarios.mjs';

const LIST_CAP_SLOT = SWAY_SLOTS.indexOf('listCap');

/** The first element that differs: a float as Object.is sees it (any NaN for a NaN), the rest exactly. */
function firstDiff(a, b) {
  const float = a instanceof Float32Array;
  for (let i = 0; i < a.length; i++) {
    if (float ? !(Object.is(a[i], b[i]) || (Number.isNaN(a[i]) && Number.isNaN(b[i]))) : a[i] !== b[i]) return i;
  }
  return -1;
}

test('the u32 sways: their 16-bit exports bit for bit, float32 within its tolerance', async (t) => {
  const s = await setupSwayKernel({ n: N, listCap: 1024, seed: 0x5ee0, slotBytes: 4 });
  const w = s.worker;
  const k = instantiateBothForms('decorationSway', s.memory);
  const mem = new Uint8Array(s.buffer, 0, s.layout.bytes);
  const r = rng(0xdec1);
  const stats = { stepFlips: 0, worst: 0 };
  // One kernel from the frame's bytes (`prepare` runs on them first); returns the bytes it leaves.
  const kernel = (before, fn, deltaTime, prepare = null) => {
    mem.set(before);
    if (prepare) prepare();
    const saved = s.b.free;
    s.b.free = fn;
    swayFrameWasm(s.b, w, deltaTime);
    s.b.free = saved;
    return mem.slice();
  };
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
      const name = `${p.name} frame ${f}`;
      const views = stateViews(s);
      const before = mem.slice();
      const wide = kernel(before, k.sway_free_u32, deltaTime);
      const f32 = kernel(before, k.sway_free_f32x4_u32, deltaTime);
      assert.equal(compareSwayStates(views, wide, f32, w.accumulatedTime * 0.002, stats), null, `${name}: float32`);
      // Each 16-bit sway on the same frame, from a u16 snapshot written over the u32 one (the u16 list fits the
      // u32 list's region): the same decoration columns.
      const snap = w._activeDecorationSnapshot;
      const narrowSnap = new Uint16Array(s.buffer, s.regions.snapshot.byte, snap.length);
      const ids = new Uint32Array(before.buffer, snap.byteOffset, snap.length).slice();
      for (const [narrowFn, wideBytes] of [[k.sway_free, wide], [k.sway_free_f32x4, f32]]) {
        const narrow = kernel(before, narrowFn, deltaTime, () => narrowSnap.set(ids));
        for (const [view, v] of views) {
          if (view === 'snapshot') continue;
          const a = new v.constructor(wideBytes.buffer, v.byteOffset, v.length);
          const b = new v.constructor(narrow.buffer, v.byteOffset, v.length);
          const at = firstDiff(a, b);
          assert.equal(at, -1, `${name}: ${view}[${at}]: u32 ${a[at]}, u16 ${b[at]}`);
        }
      }
      mem.set(wide);
    }
  }
  assert.ok(frame > 100, `${frame} frames`);
  t.diagnostic(`float32: rotation error at most ${(stats.worst * 100).toFixed(0)} % of its slack, ${stats.stepFlips} across the 0.08 rad step`);
});
