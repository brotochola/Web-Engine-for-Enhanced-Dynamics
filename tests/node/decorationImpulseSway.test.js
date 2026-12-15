import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { DecorationCopy } from '../../src/render/decorationCopy.js';
import { DECO_COPY, DECO_SWAY_BASE_BIT, DECO_SWAY_MODE_MASK, decoSwayAngle, decoSwayRate } from '../../src/render/decorationGpuSway.js';
import {
  advanceImpulsePhase,
  SWAY_ANGLE_PER_MS,
  IMPULSE_DONE,
  SWAY_IMPULSE,
  SWAY_LOOP,
} from '../../src/util/decorationSway.js';
import { buildPoolScene } from '../helpers/poolScene.mjs';

test('advanceImpulsePhase completes half-sine at π', { concurrency: false }, () => {
  let phase = 0;
  const freq = 10;
  const dt = 1;
  let steps = 0;
  let done = false;
  while (!done && steps < 100000) {
    const next = advanceImpulsePhase(phase, dt, freq);
    if (next === IMPULSE_DONE) {
      phase = 0;
      done = true;
    } else {
      phase = next;
    }
    steps++;
  }
  assert.equal(done, true);
  assert.equal(phase, 0);
  const expectedSteps = Math.ceil(Math.PI / (SWAY_ANGLE_PER_MS * freq));
  assert.ok(Math.abs(steps - expectedSteps) <= 1, `steps=${steps} expected≈${expectedSteps}`);
});

test('advanceImpulsePhase mid-step stays below π', { concurrency: false }, () => {
  const next = advanceImpulsePhase(0, 16, 1);
  assert.notEqual(next, IMPULSE_DONE);
  assert.ok(next > 0 && next < Math.PI);
});

// N-673: since E-203 nothing writes a world-owned decoration's mode back to SWAY_OFF when its impulse ends (the GPU draws
// 0 past it), so its end is read from the clock: the facade's `sway` reads what the GPU draws, ms for ms, and an impulse
// whose half sine has ended is over (a new one starts, writes its columns and marks the slot for the renderer's copy).
// DX-GPUDECO: an attached one's too, ms for ms as a world one's started at the same time.

/** The slots the renderer's copy takes at sim ms `now`, in order (as decorationSetterMarks.test.js takes them). */
function taken(copy, now) {
  copy.takeMarks(now);
  return Array.from(copy.changed.subarray(0, copy.changedCount)).sort((a, b) => a - b);
}

/** Whether the GPU draws slot i's impulse at sim ms `now`: its copy row's sway angle at the copy's clocks (the oracle). */
function gpuSwaysAt(copy, i, now) {
  copy.takeMarks(now);
  const at = copy.rowAt(i);
  const flags = copy.u[at + DECO_COPY.FLAGS];
  const t = (flags & DECO_SWAY_BASE_BIT) !== 0 ? copy.clocks[1] : copy.clocks[0];
  const f = copy.f;
  return decoSwayAngle(f[at + DECO_COPY.AMP], f[at + DECO_COPY.RATE], f[at + DECO_COPY.PHASE], flags & DECO_SWAY_MODE_MASK, t) !== 0;
}

/** The sim clock at `ms` (what clockNow reads on any thread). */
const clockAt = (ms) => Time._setSimNow(ms);

test('N-673: a world decoration\'s impulse ends by the GPU\'s clock: sway reads false after it, and a new impulse starts', () => {
  const D = DecorationComponent;
  buildPoolScene({ decorations: 16, maxAttached: 4, world: [2000, 2000] });
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  try {
    clockAt(1000);
    const copy = new DecorationCopy(16, null);
    const id = Decoration.spawn({ x: 100, y: 200 });
    const d = Decoration.get(id);
    assert.deepEqual(taken(copy, 1000), [id]);
    assert.equal(d.sway, false);

    d.impulseSway(0.3, 1);
    assert.equal(D.sway[id], SWAY_IMPULSE);
    assert.equal(D.swayStart[id], 1000);
    assert.deepEqual(taken(copy, 1000), [id], 'the impulse is marked');
    // Ms for ms past its start, the facade's `sway` reads what the GPU draws (the half sine: 0 < angle < π).
    let end = -1;
    for (let ms = 1001; ms < 1000 + 2000; ms++) {
      clockAt(ms);
      const gpu = gpuSwaysAt(copy, id, ms);
      assert.equal(d.sway, gpu, `${ms - 1000} ms in: sway reads what the GPU draws`);
      if (!gpu && end < 0) end = ms;
    }
    assert.ok(end > 1000 + 1500 && end < 1000 + 1600, `the half sine at frequency 1 lasts π / 0.002 ms (ended at +${end - 1000})`);

    // Mid-impulse a second one does nothing.
    clockAt(1700);
    d.impulseSway(0.5, 2);
    assert.equal(D.swayStart[id], 1000, 'mid-impulse: no new start');
    assert.equal(D.swayAmplitude[id], Math.fround(0.3));
    assert.deepEqual(taken(copy, 1700), [], 'mid-impulse: nothing marked');
    assert.equal(d.sway, true);

    // Past its end the column still says SWAY_IMPULSE (nothing writes it back), but the impulse is over.
    clockAt(end);
    assert.equal(D.sway[id], SWAY_IMPULSE);
    assert.equal(d.sway, false, 'sway reads false once the half sine has ended');
    clockAt(end + 400);
    d.impulseSway(0.5, 2);
    assert.equal(D.swayStart[id], end + 400, 'a new impulse starts now');
    assert.equal(D.swayAmplitude[id], Math.fround(0.5));
    assert.equal(D.swayFrequency[id], 2);
    assert.deepEqual(taken(copy, end + 400), [id], 'and is marked: the copy takes the new row');
    const at = copy.rowAt(id);
    assert.equal(copy.f[at + DECO_COPY.PHASE], end + 400 - copy.bases[0], 'the row\'s start');
    assert.equal(copy.f[at + DECO_COPY.RATE], decoSwayRate(2), 'the row\'s rate');
    assert.equal(copy.f[at + DECO_COPY.AMP], Math.fround(0.5), 'the row\'s amplitude');
    clockAt(end + 500);
    assert.equal(d.sway, true, 'during the new one');
    assert.equal(gpuSwaysAt(copy, id, end + 500), true, 'the GPU draws it');

    // The static by pool id starts one after that one ends too (frequency 2: π / 0.004 ms, under 800 ms).
    clockAt(end + 400 + 800);
    assert.equal(d.sway, false);
    Decoration.impulseSway(id, 0.1, 1);
    assert.equal(D.swayStart[id], end + 1200);
    assert.deepEqual(taken(copy, end + 1200), [id]);
    assert.equal(d.sway, true);

    // A loop is never over.
    d.sway = true;
    clockAt(end + 100000);
    assert.equal(d.sway, true);
    d.impulseSway(0.5, 1);
    assert.equal(D.sway[id], SWAY_LOOP, 'a looping decoration takes no impulse');
  } finally {
    Time.unbind();
  }
});

test('DX-GPUDECO: an attached decoration\'s impulse ends by the GPU\'s clock as a world one\'s: sway reads false after it, and a new impulse starts', () => {
  const D = DecorationComponent;
  buildPoolScene({ decorations: 16, maxAttached: 4, world: [2000, 2000] });
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  try {
    clockAt(1000);
    const copy = new DecorationCopy(16, null);
    const id = Decoration.spawn({ parent: 3, localX: 1, localY: 2 });
    const world = Decoration.spawn({ x: 100, y: 200 });
    const d = Decoration.get(id);
    const w = Decoration.get(world);
    taken(copy, 1000);
    d.impulseSway(0.3, 1);
    w.impulseSway(0.3, 1);
    assert.equal(D.sway[id], SWAY_IMPULSE);
    assert.equal(D.swayStart[id], 1000);
    assert.deepEqual(taken(copy, 1000), [id, world].sort((a, b) => a - b), 'the impulses are marked');
    // Ms for ms past its start, the attached one's `sway` reads what the world one's does (which is what the GPU draws).
    let end = -1;
    for (let ms = 1001; ms < 1000 + 2000; ms++) {
      clockAt(ms);
      assert.equal(d.sway, w.sway, `${ms - 1000} ms in`);
      if (!w.sway && end < 0) end = ms;
    }
    assert.ok(end > 1000 + 1500 && end < 1000 + 1600, `ended at +${end - 1000}`);

    // Mid-impulse a second one does nothing.
    clockAt(1700);
    d.impulseSway(0.5, 2);
    assert.equal(D.swayStart[id], 1000, 'mid-impulse: no new start');
    assert.deepEqual(taken(copy, 1700), [], 'mid-impulse: nothing marked');

    // Past its end the column still says SWAY_IMPULSE, but the impulse is over: a new one starts.
    clockAt(end);
    assert.equal(D.sway[id], SWAY_IMPULSE);
    assert.equal(d.sway, false, 'sway reads false once the half sine has ended');
    clockAt(end + 400);
    d.impulseSway(0.5, 2);
    assert.equal(D.swayStart[id], end + 400, 'a new impulse starts now');
    assert.equal(D.swayAmplitude[id], Math.fround(0.5));
    assert.equal(D.swayFrequency[id], 2);
    assert.deepEqual(taken(copy, end + 400), [id], 'and is marked');
    clockAt(end + 500);
    assert.equal(d.sway, true, 'during the new one');
    // The static by pool id starts one after that one ends too (frequency 2: under 800 ms).
    clockAt(end + 1200);
    assert.equal(d.sway, false);
    Decoration.impulseSway(id, 0.1, 1);
    assert.equal(D.swayStart[id], end + 1200);
    assert.equal(d.sway, true);
  } finally {
    Time.unbind();
  }
});
