import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuFramePacer } from '../../src/render/gpuFramePacer.js';

// E-97, E-675. Pixi submits a frame only when the GPU has finished the third frame back it submitted (on WebGL the
// second while the GPU is full).
// Fake WebGL2 contexts whose fences, and WebGPU devices whose queues, the test completes by hand.

function fakeGl() {
  return {
    SYNC_STATUS: 0x9114,
    SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
    lost: false,
    fences: [],
    deleted: 0,
    fenceSync(condition, flags) {
      assert.equal(condition, 0x9117);
      assert.equal(flags, 0);
      if (this.lost) return null;
      const f = { done: false };
      this.fences.push(f);
      return f;
    },
    getSyncParameter(f, pname) {
      assert.equal(pname, 0x9114);
      if (this.lost) return null;
      return f.done ? 0x9119 : 0x9118;
    },
    deleteSync() {
      this.deleted++;
    },
  };
}

/** One display tick: draws unless the pacer says the GPU is busy. Returns whether it drew. */
function tick(pacer) {
  if (pacer.busy()) return false;
  pacer.submitted();
  return true;
}

function glPacer(gl) {
  const pacer = new GpuFramePacer();
  pacer.bindGl(gl);
  return pacer;
}

test('a GPU that keeps up is never waited on', () => {
  const gl = fakeGl();
  const pacer = glPacer(gl);
  for (let i = 0; i < 10; i++) {
    assert.equal(tick(pacer), true);
    gl.fences[i].done = true; // finished within the vsync
  }
  assert.equal(pacer.skipped, 0);
  assert.equal(gl.deleted, 7, 'every fence read three frames later is freed');
});

test('three frames in flight: the fourth waits for the first, not the second or the third', () => {
  const gl = fakeGl();
  const pacer = glPacer(gl);
  assert.equal(tick(pacer), true); // frame 0
  assert.equal(tick(pacer), true); // frame 1, frame 0 still on the GPU
  assert.equal(tick(pacer), true, 'frame 2: a third frame in flight (E-675)');
  assert.equal(tick(pacer), false, 'frame 0 unfinished: nothing submitted');
  assert.equal(tick(pacer), false);
  gl.fences[0].done = true;
  assert.equal(tick(pacer), true, 'frame 3 goes once frame 0 is done, with frames 1 and 2 still running');
  assert.equal(gl.fences.length, 4);
  assert.equal(pacer.skipped, 2);
  assert.equal(tick(pacer), false, 'frame 4 waits for frame 1');
  gl.fences[1].done = true;
  assert.equal(tick(pacer), true);
  assert.equal(gl.deleted, 2, 'each fence read done is freed');
});

test('a lost context is not a reason to wait', () => {
  const gl = fakeGl();
  const pacer = glPacer(gl);
  tick(pacer);
  tick(pacer);
  tick(pacer);
  gl.lost = true; // getSyncParameter answers null, fenceSync null
  for (let i = 0; i < 5; i++) assert.equal(tick(pacer), true);
});

test('a fence that never signals stops the waiting after eight ticks', () => {
  const gl = fakeGl();
  const pacer = glPacer(gl);
  tick(pacer);
  tick(pacer);
  tick(pacer);
  let skipped = 0;
  while (!tick(pacer)) skipped++;
  assert.equal(skipped, 8);
});

test('reset forgets the fences of a context that is gone', () => {
  const gl = fakeGl();
  const pacer = glPacer(gl);
  tick(pacer);
  tick(pacer);
  tick(pacer);
  assert.equal(pacer.busy(), true);
  pacer.reset();
  assert.equal(pacer.busy(), false);
  assert.equal(pacer.busy(), false);
});

// E-675. A GPU that finishes one frame each `ticksPerFrame` ticks, the oldest first (1: it keeps up; 2: it is full and
// draws half the ticks). Returns the frames drawn.
function runGpu(gl, pacer, ticks, ticksPerFrame) {
  let drawn = 0;
  for (let t = 0; t < ticks; t++) {
    if (t % ticksPerFrame === 0) {
      const next = gl.fences.find((f) => !f.done);
      if (next) next.done = true;
    }
    if (tick(pacer)) drawn++;
  }
  return drawn;
}

test('WebGL: a full GPU gets two frames in flight, one that keeps up three again (E-675)', () => {
  const gl = fakeGl();
  const pacer = glPacer(gl);
  assert.equal(pacer.glFramesInFlight, 3);
  const drawn = runGpu(gl, pacer, 120, 2);
  assert.ok(drawn >= 58 && drawn <= 63, `half the ticks drawn (${drawn})`);
  assert.equal(pacer.glFramesInFlight, 2, 'more than a third of 120 ticks held with three: two');
  runGpu(gl, pacer, 120, 2);
  assert.equal(pacer.glFramesInFlight, 2, 'two hold as many: still two');
  // With two the frame two back is the one waited on.
  for (const f of gl.fences) f.done = true;
  assert.equal(tick(pacer), true);
  assert.equal(tick(pacer), true);
  assert.equal(tick(pacer), false, 'the frame two back unfinished: nothing submitted');
  gl.fences[gl.fences.length - 2].done = true;
  assert.equal(tick(pacer), true);
  runGpu(gl, pacer, 240, 1);
  assert.equal(pacer.glFramesInFlight, 3, 'fewer than a quarter held with two: three again');
  assert.ok(gl.deleted >= gl.fences.length - 3, `every fence but the last three freed (${gl.deleted} of ${gl.fences.length})`);
});

test('WebGL: a GPU that keeps up stays at three frames in flight; reset goes back to three (E-675)', () => {
  const gl = fakeGl();
  const pacer = glPacer(gl);
  assert.equal(runGpu(gl, pacer, 360, 1), 360);
  assert.equal(pacer.glFramesInFlight, 3);
  runGpu(gl, pacer, 120, 2);
  assert.equal(pacer.glFramesInFlight, 2);
  pacer.reset();
  assert.equal(pacer.glFramesInFlight, 3);
});

// E-97b. A WebGPU queue: each onSubmittedWorkDone() resolves when the test says, in order.
function fakeDevice() {
  const resolvers = [];
  return {
    resolvers,
    queue: {
      onSubmittedWorkDone() {
        return new Promise((resolve) => resolvers.push(resolve));
      },
    },
  };
}

const settle = () => new Promise((r) => setImmediate(r));

test('WebGPU: three frames in flight, the fourth waits for the first', async () => {
  const device = fakeDevice();
  const pacer = new GpuFramePacer();
  pacer.bindDevice(device);
  assert.equal(pacer.enabled, true);
  assert.equal(tick(pacer), true);
  assert.equal(tick(pacer), true);
  assert.equal(tick(pacer), true);
  assert.equal(tick(pacer), false, 'frame 0 unfinished');
  device.resolvers[0]();
  await settle();
  assert.equal(tick(pacer), true, 'frame 3 goes once frame 0 is done');
  assert.equal(tick(pacer), false, 'frame 4 waits for frame 1');
  device.resolvers[1]();
  device.resolvers[2]();
  await settle();
  assert.equal(tick(pacer), true);
  assert.equal(pacer.skipped, 2);
});

test('WebGPU: a queue that never reports stops the waiting after eight ticks', () => {
  const pacer = new GpuFramePacer();
  pacer.bindDevice(fakeDevice());
  tick(pacer);
  tick(pacer);
  tick(pacer);
  let skipped = 0;
  while (!tick(pacer)) skipped++;
  assert.equal(skipped, 8);
});

test('WebGPU: completions from before a reset do not loosen the pacing', async () => {
  const device = fakeDevice();
  const pacer = new GpuFramePacer();
  pacer.bindDevice(device);
  tick(pacer);
  tick(pacer);
  tick(pacer);
  pacer.reset();
  device.resolvers[0]();
  device.resolvers[1]();
  device.resolvers[2]();
  await settle();
  assert.equal(tick(pacer), true);
  assert.equal(tick(pacer), true);
  assert.equal(tick(pacer), true);
  assert.equal(tick(pacer), false, 'the three new frames are all still in flight');
});

test('nothing to pace: no fenceSync, no device', () => {
  const pacer = new GpuFramePacer();
  assert.equal(pacer.enabled, false);
  pacer.bindGl({});
  assert.equal(pacer.enabled, false);
  pacer.bindDevice(undefined);
  assert.equal(pacer.enabled, false);
  assert.equal(tick(pacer), true);
});
