import test from 'node:test';
import assert from 'node:assert/strict';

import { bootPhysicsHost } from '../helpers/physicsHostVm.mjs';

// The physics host's loop (physicsHostImpl.js, run whole with Box2D stood in for): the time each frame hands Box2D,
// after frames that came `walls` ms apart on the clock. With fixedFps (lockstep) the wall clock is ignored: every frame
// is 1/fixedFps, however late or early it came. Without it a frame is the time since the last, capped at 1/20 s so one
// hitch cannot hand Box2D / LiquidFun an unstable dt.
function frameTimes(physics, walls) {
  const host = bootPhysicsHost({ physics });
  host.send('start');
  for (const ms of walls) {
    host.clock.advance(ms);
    if (physics.fixedFps) host.timers.fire();
    else host.frames.vsync();
  }
  // The first frame is start's own; each one's time is its steps' (B7 splits a long frame into stable steps).
  return host.steps.slice(1).map((s) => s.dt * s.steps);
}

const near = (a, b) => Math.abs(a - b) < 1e-9;

test('with fixedFps each frame steps 1/fixedFps, not the wall-clock time since the last', () => {
  for (const t of frameTimes({ fixedFps: 60 }, [500, 5, 30])) assert.ok(near(t, 1 / 60), `stepped ${t} s`);
  for (const t of frameTimes({ fixedFps: 20 }, [500, 5])) assert.ok(near(t, 1 / 20), `stepped ${t} s`);
});

test('without fixedFps a frame steps the wall-clock time since the last, capped at 1/20 s', () => {
  const [hitch, short, frame] = frameTimes({}, [500, 5, 30]);
  assert.ok(near(hitch, 1 / 20), `a 500 ms hitch stepped ${hitch} s`);
  assert.ok(near(short, 0.005));
  assert.ok(near(frame, 0.03));
});
