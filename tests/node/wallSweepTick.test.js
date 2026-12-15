// E-658 (LIGHTING_WORKER_PLAN.md LW-4): the walls' sweep follows lighting.updateInterval (DX-LIGHTTICK). The renderer
// reads the walls' rows on its light frames only (lightTick.js: a frame number one past a multiple of N), so the walls' sweep
// (the lighting worker's since LW-6) runs on those frames, into the buffer that does not hold the newest rows, and numbers each sweep in the buffer's
// header; the reader takes the buffer with the larger number (newestWallRows). On a real lighting worker
// (tests/helpers/visibilityWired.mjs) with the scene moving between frames.
import test from 'node:test';
import assert from 'node:assert/strict';

import { LightingControl } from '../../src/core/lightingControl.js';
import { WALL_VERT0, newestWallRows } from '../../src/render/visibility/lampWallRow.js';
import { bootWalls, makeScene, runFrame, writeFrame } from '../helpers/visibilityWired.mjs';

const SCENE = { lights: 12, boxes: 60, circles: 20, polygons: 10, rings: 2 };

/** The rows a buffer holds, as bits: each row's lamp and its floats in use (past them a row keeps an older sweep's). */
function rowsOf(driver, b) {
  const rows = driver._wallRows._wallRowBuffers[b];
  const count = rows.header[0];
  const rowFloats = driver._wallRows._wallRowFloats;
  const out = [];
  for (let r = 0; r < count; r++) {
    const o = r * rowFloats;
    const used = 4 * (WALL_VERT0 + rows.f32[o] + 1);
    out.push({ lamp: rows.header[1 + r], bits: Array.from(new Uint32Array(rows.f32.slice(o, o + used).buffer)) });
  }
  return out;
}

/** The buffer the renderer would read now, by the sweeps' numbers. */
function newest(driver) {
  const [a, b] = driver._wallRows._wallRowBuffers;
  return newestWallRows(a.header, b.header, driver._wallRows._wallSerialAt);
}

/**
 * Runs frames 1..`intervals.length` on a fresh worker, the scene moving (writeFrame's time), at each frame's interval.
 * @returns {Array<{ swept: boolean, newest: number, rows: object }>} each frame: whether it swept, the newest buffer
 *   after it, and that buffer's rows
 */
async function play(intervals) {
  const scene = makeScene(0x658, SCENE);
  const boot = await bootWalls(scene, { maxNeighbors: 512 });
  const { driver } = boot;
  // After the boot: a worker's init lets go of the last scene's statics.
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  try {
    const out = [];
    for (let f = 0; f < intervals.length; f++) {
      LightingControl.updateInterval = intervals[f];
      writeFrame(boot, f * 0.25);
      // The sweep's frame is renderQueueFrame + 1, the queue frame pre-render published (the worker's lockstep step).
      driver.renderQueueFrame = f;
      const before = driver._wallRows._wallSweepSerial;
      runFrame(boot);
      const b = newest(driver);
      out.push({ swept: driver._wallRows._wallSweepSerial !== before, newest: b, rows: rowsOf(driver, b) });
    }
    return out;
  } finally {
    LightingControl.unbind();
  }
}

test('E-658: at interval 1 every frame sweeps, into the two buffers in turn', async () => {
  const frames = await play([1, 1, 1, 1, 1]);
  assert.deepEqual(frames.map((f) => f.swept), [true, true, true, true, true]);
  assert.deepEqual(frames.map((f) => f.newest), [0, 1, 0, 1, 0]);
});

test('E-658: at interval 2 the light frames sweep (odd numbers), and a frame between keeps the last rows', async () => {
  const every = await play([1, 1, 1, 1, 1, 1, 1]);
  const half = await play([2, 2, 2, 2, 2, 2, 2]);
  assert.deepEqual(half.map((f) => f.swept), [true, false, true, false, true, false, true], 'frames 1, 3, 5 and 7 sweep');
  // Each sweep goes to the other buffer, and nothing writes the newest one until the next sweep.
  assert.deepEqual(half.map((f) => f.newest), [0, 0, 1, 1, 0, 0, 1]);
  for (let f = 0; f < half.length; f++) {
    // A swept frame's rows are the ones a sweep every frame makes of the same scene; a frame between reads the last
    // light frame's (what a light frame forced there, by a camera jump or a resize, draws), not its own.
    const from = half[f].swept ? f : f - 1;
    assert.deepEqual(half[f].rows, every[from].rows, `frame ${f + 1}: the rows of frame ${from + 1}`);
  }
  // The scene moved: the rows a frame between would have made are not the ones it keeps.
  assert.notDeepEqual(every[1].rows, every[0].rows, 'the test moves the lamps and the walls between frames');
});

test('E-658: a new interval sweeps at once, then its own light frames', async () => {
  const frames = await play([2, 2, 2, 2, 3, 3, 3, 3]);
  // Frames 1 and 3 at interval 2; frame 5 at the new interval 3 (5 % 3 is 2, but the interval changed); then frame 7
  // (7 % 3 === 1).
  assert.deepEqual(frames.map((f) => f.swept), [true, false, true, false, true, false, true, false]);
});
