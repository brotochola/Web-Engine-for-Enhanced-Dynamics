// A navigation request waiting for its answer ages by the frame's wall time (FRAME_WALL, E-174), not by a timer read
// per agent: navStress read performance.now() once a frame for each waiting agent, 58 % of its logic at 25 856 agents.
import test from 'node:test';
import assert from 'node:assert/strict';

import { NavGrid } from '../../src/core/navGrid.js';
import { FRAME_WALL } from '../../src/core/timeScale.js';

test('a pending request is fresh for the retry time of frame wall time, with no timer read', () => {
  const realNow = performance.now;
  const saved = FRAME_WALL[0];
  let timerReads = 0;
  performance.now = () => { timerReads++; return realNow.call(performance); };
  try {
    const retry = NavGrid._PENDING_REQUEST_RETRY_MS;
    const pending = new Map();
    FRAME_WALL[0] = 1.7e12;
    NavGrid._rememberPendingRequest(pending, 42, 3);
    const entry = pending.get(42);
    assert.equal(NavGrid._isPendingRequestFresh(entry, 3), true, 'fresh in the frame it was asked');
    FRAME_WALL[0] = 1.7e12 + retry - 1;
    assert.equal(NavGrid._isPendingRequestFresh(entry, 3), true, 'fresh until the retry time');
    assert.equal(NavGrid._isPendingRequestFresh(entry, 4), false, 'stale once the grid changed');
    FRAME_WALL[0] = 1.7e12 + retry + 1;
    assert.equal(NavGrid._isPendingRequestFresh(entry, 3), false, 'stale past the retry time');
    NavGrid._rememberPendingRequest(pending, 43, 3);
    assert.equal(pending.has(42), false, 'the stale request ahead of the new one is dropped');
    assert.equal(timerReads, 0, 'no performance.now() while a frame loop notes the time');
  } finally {
    performance.now = realNow;
    FRAME_WALL[0] = saved;
  }
});

test('where no frame loop runs, the age is the wall clock', () => {
  const saved = FRAME_WALL[0];
  FRAME_WALL[0] = NaN;
  try {
    const pending = new Map();
    NavGrid._rememberPendingRequest(pending, 7, 1);
    const entry = pending.get(7);
    assert.ok(Math.abs(entry.requestedAt - (performance.timeOrigin + performance.now())) < 1000, 'epoch milliseconds');
    assert.equal(NavGrid._isPendingRequestFresh(entry, 1), true);
  } finally {
    FRAME_WALL[0] = saved;
  }
});
