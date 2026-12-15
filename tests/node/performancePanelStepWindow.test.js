/**
 * The Performance tab's step and load: the mean STEP_MS of the frames since the panel's last refresh, from the scene's
 * frame totals (frameTotals.js), not the last frame's. The lighting worker at lighting.updateInterval 2 alternates a pack
 * and an empty step, and the panel read 0.01 ms and 0 % when its refreshes kept landing on the empty ones.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { StepWindows } from '../../src/core/debug/panels/performancePanel.js';
import { frameClockSlot } from '../../src/util/frameClock.js';
import {
  addFrame, bindFrameTotals, createFrameTotalsBuffer, readStepTotals,
} from '../../src/util/frameTotals.js';

const near = (a, b) => Math.abs(a - b) < 1e-9;

test('a slot\'s frames and step sum, read without the histogram', () => {
  const sab = createFrameTotalsBuffer();
  const view = bindFrameTotals(sab);
  const slot = frameClockSlot('lighting');
  addFrame(view, slot, 5, 0, 0);
  addFrame(view, slot, 0.25, 0, 0);
  const out = new Float64Array(2);
  assert.equal(readStepTotals(view, slot, out), true);
  assert.deepEqual(Array.from(out), [2, 5.25]);
  assert.equal(readStepTotals(view, -1, out), false, 'a slot out of range');
});

test('a worker whose frames alternate shows their mean over the window, not the frame the refresh lands on', () => {
  const sab = createFrameTotalsBuffer();
  const view = bindFrameTotals(sab);
  const slot = frameClockSlot('lighting');
  const windows = new StepWindows();
  // A pack (5 ms) and an empty step (0.01 ms), three times: the last frame is the empty one.
  for (let i = 0; i < 3; i++) {
    addFrame(view, slot, 5, 0, 0);
    addFrame(view, slot, 0.01, 0, 0);
  }
  assert.ok(near(windows.stepMs(sab, 'lighting', 0, 0.01), 2.505), 'the six frames\' mean');
  // The next window: two packs and one empty step.
  addFrame(view, slot, 5, 0, 0);
  addFrame(view, slot, 0.01, 0, 0);
  addFrame(view, slot, 5, 0, 0);
  assert.ok(near(windows.stepMs(sab, 'lighting', 0, 5), 10.01 / 3), 'only the frames since the last refresh');
  // No frame since (a pause): the last window's mean stays.
  assert.ok(near(windows.stepMs(sab, 'lighting', 0, 5), 10.01 / 3));
});

test('each row reads its own worker\'s slot; a row with no slot or no totals shows the last frame\'s step', () => {
  const sab = createFrameTotalsBuffer();
  const view = bindFrameTotals(sab);
  const windows = new StepWindows();
  addFrame(view, frameClockSlot('logic', 1), 3, 0, 0);
  addFrame(view, frameClockSlot('logic', 0), 1, 0, 0);
  addFrame(view, frameClockSlot('renderer'), 7, 0, 0);
  assert.equal(windows.stepMs(sab, 'logic', 1, 9), 3, 'logic #1: its own slot');
  assert.equal(windows.stepMs(sab, 'logic', 0, 9), 1, 'logic #0');
  assert.equal(windows.stepMs(sab, 'renderer', 0, 9), 7, 'the renderer');
  assert.equal(windows.stepMs(sab, 'preRender', 1, 9), 9, 'a second pre-render has no slot: its last frame');
  assert.equal(windows.stepMs(sab, 'particle', 0, 9), 9, 'no frame yet: the last frame');
  assert.equal(windows.stepMs(null, 'renderer', 0, 4), 4, 'no totals: the last frame');
});

test('a new scene\'s totals start the windows again', () => {
  const windows = new StepWindows();
  const a = createFrameTotalsBuffer();
  addFrame(bindFrameTotals(a), frameClockSlot('renderer'), 8, 0, 0);
  assert.equal(windows.stepMs(a, 'renderer', 0, 0), 8);
  const b = createFrameTotalsBuffer();
  addFrame(bindFrameTotals(b), frameClockSlot('renderer'), 2, 0, 0);
  assert.equal(windows.stepMs(b, 'renderer', 0, 0), 2, 'the new scene\'s one frame, not a difference with the old');
});
