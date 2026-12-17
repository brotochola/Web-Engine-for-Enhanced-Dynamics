import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorker } from '../bench/workerHarness.mjs';
import { bootPhysicsHost } from '../helpers/physicsHostVm.mjs';
import { PHYSICS_STATS } from '../../src/util/workersUtils.js';

// M4. IDLE_MS is the gap since the previous frame ended. resume() reset the
// delta clock but not that stamp, so the first frame after a pause reported the
// whole pause as idle (seconds), and every save pauses now (pauseAndSettle).

test('the first frame after resume does not report the pause as idle', async () => {
  const w = await loadWorker('miscWorker.js', 'miscWorker');
  w.usesCustomScheduler = true; // resume() must not start a real loop here
  w.update = () => {};
  w.reportFPS = () => {};
  w._runFrame(false);
  w.pause();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250); // a real 250 ms pause
  w.resume();
  w._runFrame(true);
  assert.ok(w.idleTimeThisFrame < 50, `idle after resume: ${w.idleTimeThisFrame.toFixed(1)} ms`);
});

test('the physics host forgets the last frame end when it starts again', () => {
  // The host as a scene runs it, on a fake clock.
  const host = bootPhysicsHost();
  const IDLE = PHYSICS_STATS.IDLE_MS;
  host.send('start');
  host.clock.advance(16);
  host.frames.vsync();
  host.send('pause');
  host.clock.advance(250);
  host.stats[IDLE] = -1;
  host.send('resume');
  assert.equal(host.stats[IDLE], -1, 'the frame the resume runs reports no idle: the pause was not one');
  host.clock.advance(16);
  host.frames.vsync();
  assert.equal(host.stats[IDLE], 16, 'the next frame reports the gap since the resume\'s frame');
});
