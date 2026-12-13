/**
 * DX-AUTOQUALITY: the quality governor's decisions (qualityGovernor.js), fed frame intervals as the renderer feeds them.
 * It steps down when the frames run long for a while, back up after a sustained headroom, holds between the two
 * thresholds, and a load that sits between two levels does not swing between them: each failed try of the better level
 * doubles the wait before the next.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DOWN_AFTER_MS,
  PROBE_MS,
  QualityGovernor,
  SETTLE_MS,
  UP_AFTER_MAX_MS,
  UP_AFTER_MS,
} from '../../src/render/qualityGovernor.js';

/** Feed `ms` of frames, each `intervalOf(level)` long; the levels it went through, one entry a change. */
function run(governor, ms, intervalOf) {
  const changes = [];
  let level = governor.level;
  for (let t = 0; t < ms; ) {
    const interval = intervalOf(governor.level);
    t += interval;
    const next = governor.frame(interval);
    if (next !== level) {
      changes.push(next);
      level = next;
    }
  }
  return changes;
}

const AT_60 = 1000 / 60;
const AT_30 = 1000 / 30;

test('frames at the target rate: the level stays at 0', () => {
  const g = new QualityGovernor(4);
  g.setMinFps(55);
  assert.deepEqual(run(g, 60000, () => AT_60), []);
  assert.equal(g.level, 0);
});

test('frames that run long step the level down, one step a second or so, down to the last', () => {
  const g = new QualityGovernor(4);
  g.setMinFps(55);
  // Less than DOWN_AFTER_MS of slow frames: nothing yet.
  assert.deepEqual(run(g, DOWN_AFTER_MS - 100, () => AT_30), []);
  const changes = run(g, 10000, () => AT_30);
  assert.deepEqual(changes, [1, 2, 3, 4], 'one level at a time, never past the last');
  assert.equal(g.level, 4);
});

test('with the rate back, it waits UP_AFTER_MS before a step up, then climbs back level by level', () => {
  const g = new QualityGovernor(3);
  g.setMinFps(55);
  run(g, 10000, () => AT_30);
  assert.equal(g.level, 3);
  assert.deepEqual(run(g, UP_AFTER_MS - 100, () => AT_60), [], 'not before the wait');
  const changes = run(g, 4 * (UP_AFTER_MS + SETTLE_MS), () => AT_60);
  assert.deepEqual(changes, [2, 1, 0]);
});

test('hysteresis: frames between the headroom and the budget change nothing, at any level', () => {
  const g = new QualityGovernor(4);
  g.setMinFps(55);
  run(g, 3000, () => AT_30);
  const level = g.level;
  assert.ok(level > 0);
  // 56 fps: over the step-down's 55, under the step-up's 55 / 0.95 = 57.9.
  assert.deepEqual(run(g, 120000, () => 1000 / 56), []);
  assert.equal(g.level, level);
});

test('no oscillation: a load that only level 2 carries tries level 1 ever more rarely, and never swings', () => {
  const g = new QualityGovernor(4);
  g.setMinFps(55);
  // Level 0 and 1 draw at 40 fps, level 2 and up at 60.
  const intervalOf = (level) => (level < 2 ? 1000 / 40 : AT_60);
  const changes = run(g, 600000, intervalOf);
  assert.equal(g.level === 2 || g.level === 1, true);
  // Every swing is a try of level 1 that comes back: 2 -> 1 -> 2. The tries wait 5, 10, 20, 40, 80, 120, 120... s.
  const tries = changes.filter((l) => l === 1).length - 1; // the first 1 is the way down
  assert.ok(tries <= 8, `${tries} tries of level 1 in 10 minutes`);
  // Level 0 is never reached: level 1 never holds long enough to try it.
  assert.equal(changes.includes(0), false);
  // The waits doubled up to the cap.
  assert.equal(g.upAfterMs[2], UP_AFTER_MAX_MS);
  // A short window after the first tries changes nothing for well over a minute.
  const late = run(g, 60000, intervalOf);
  assert.ok(late.length <= 2, `at most one try a minute late on: ${late}`);
});

test('a step up that holds past PROBE_MS is not a failure: the wait stays as it was', () => {
  const g = new QualityGovernor(2);
  g.setMinFps(55);
  run(g, 3000, () => AT_30);
  assert.equal(g.level, 2);
  run(g, UP_AFTER_MS + SETTLE_MS + 100, () => AT_60);
  assert.equal(g.level, 1);
  // It holds a while, then the scene gets heavier: down again, after PROBE_MS.
  run(g, PROBE_MS + 500, () => AT_60);
  run(g, 3000, () => AT_30);
  assert.equal(g.level, 2);
  assert.equal(g.upAfterMs[2], UP_AFTER_MS);
});

test('pauses, hidden tabs and hitches are not counted; reset goes back to level 0', () => {
  const g = new QualityGovernor(4);
  g.setMinFps(55);
  for (let i = 0; i < 100; i++) g.frame(400);
  g.frame(0);
  g.frame(NaN);
  assert.equal(g.level, 0, 'intervals over 250 ms, 0 or NaN are skipped');
  run(g, 3000, () => AT_30);
  assert.ok(g.level > 0);
  g.reset();
  assert.equal(g.level, 0);
  assert.deepEqual(run(g, SETTLE_MS - 50, () => AT_30), [], 'a fresh start settles first');
});

test('a scene with no steps never moves', () => {
  const g = new QualityGovernor(0);
  g.setMinFps(55);
  assert.deepEqual(run(g, 10000, () => AT_30), []);
});
