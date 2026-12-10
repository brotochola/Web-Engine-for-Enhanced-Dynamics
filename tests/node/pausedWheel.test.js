/** Mouse.wheel is one frame's scroll. A pause menu scrolled for a while must not zoom the camera at the resume. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Scene } from '../../src/core/scene.js';
import { Mouse } from '../../src/core/mouse.js';

test('the wheel turned while the game is paused is not the first frame\'s', () => {
  Mouse.initialize(new SharedArrayBuffer(Mouse.BUFFER_SIZE));
  const wheels = [];
  const scene = Object.create(Scene.prototype);
  Object.assign(scene, {
    state: { pause: false }, config: {}, mainFrameNumber: 0, mainFrameTimes: new Float64Array(4), mainFrameTimesSum: 0,
    mainFrameTimeIndex: 0, mainFPSFrameCount: 4, lastFrameTime: 0, updateCameraBuffer: () => {}, update: () => wheels.push(Mouse.wheel),
  });
  const savedRaf = globalThis.requestAnimationFrame;
  let frame = null;
  globalThis.requestAnimationFrame = (cb) => { frame = cb; return 1; };
  try {
    scene.startMainLoop();
    Mouse.addWheel(100);
    frame(16);
    scene.state.pause = true;
    frame(32);
    Mouse.addWheel(700);
    frame(48);
    scene.state.pause = false;
    frame(64);
    assert.deepEqual(wheels, [100, 0]);
  } finally {
    globalThis.requestAnimationFrame = savedRaf;
    Mouse._data = null;
  }
});
