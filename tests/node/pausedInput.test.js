/**
 * What is pressed or scrolled during a pause is the menu's: a space that closes it must not jump, nor its scroll zoom the
 * camera, on the page and in the workers. A button held before the pause and let go during it still reads as released.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Keyboard } from '../../src/core/keyboard.js';
import { Mouse } from '../../src/core/mouse.js';
import { dropPausedPresses } from '../../src/core/pausedInput.js';
import { Scene } from '../../src/core/scene.js';
import { loadWorker } from '../bench/workerHarness.mjs';

const SPACE = 0;
const pointer = (buttons) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons, clientX: 0, clientY: 0, currentTarget: null });

/** A scene's page loop by hand: frame(ms) runs one animation frame; `seen` is called from Scene.update. */
function pageLoop(seen, body) {
  Mouse.initialize(new SharedArrayBuffer(Mouse.BUFFER_SIZE));
  Mouse.reset();
  Mouse.isDebugToolActive = false;
  const keys = new Int32Array(2);
  Keyboard.initialize(keys, { ' ': SPACE });
  const scene = Object.create(Scene.prototype);
  Object.assign(scene, {
    state: { pause: false }, config: {}, mainFrameNumber: 0, mainFrameTimes: new Float64Array(4), mainFrameTimesSum: 0,
    mainFrameTimeIndex: 0, mainFPSFrameCount: 4, lastFrameTime: 0, _framePaused: false, updateCameraBuffer: () => {}, update: seen,
  });
  const savedRaf = globalThis.requestAnimationFrame;
  let next = null;
  globalThis.requestAnimationFrame = (cb) => { next = cb; return 1; };
  try {
    scene.startMainLoop();
    body({ scene, frame: (ms) => next(ms), press: () => { keys[SPACE] = 1; keys[1 + SPACE]++; } });
  } finally {
    globalThis.requestAnimationFrame = savedRaf;
    Mouse._data = null;
    Keyboard.initialize(null, null);
  }
}

test('the wheel turned while the game is paused is not the first frame\'s', () => {
  const wheels = [];
  pageLoop(() => wheels.push(Mouse.wheel), ({ scene, frame }) => {
    Mouse.addWheel(100);
    frame(16);
    scene.state.pause = true;
    frame(32);
    Mouse.addWheel(700);
    frame(48);
    scene.state.pause = false;
    frame(64);
  });
  assert.deepEqual(wheels, [100, 0]);
});

test('a key pressed while paused, and the one that resumes, are not pressed in the game', () => {
  const pressed = [];
  pageLoop(() => pressed.push(Keyboard.isPressed(' ')), ({ scene, frame, press }) => {
    press();
    frame(16);
    scene.state.pause = true;
    frame(32);
    press();
    frame(48);
    press();
    scene.state.pause = false;
    frame(64);
    press();
    frame(80);
  });
  assert.deepEqual(pressed, [true, false, true]);
});

test('a click during the pause says nothing; a button held before it and let go during it is released', () => {
  const edges = [];
  pageLoop(() => edges.push([Mouse.isButton0Pressed, Mouse.isButton0Released]), ({ scene, frame }) => {
    frame(16);
    scene.state.pause = true;
    frame(32);
    Mouse.pointerDown(pointer(1));
    Mouse.pointerUp(pointer(0));
    scene.state.pause = false;
    frame(48);
    Mouse.pointerDown(pointer(1));
    frame(64);
    scene.state.pause = true;
    frame(80);
    Mouse.pointerUp(pointer(0));
    scene.state.pause = false;
    frame(96);
  });
  assert.deepEqual(edges, [[false, false], [false, false], [true, false], [false, true]]);
});

test('a worker that resumes starts from the keys as they are', () => {
  const keys = new Int32Array(2);
  Keyboard.initialize(keys, { ' ': SPACE });
  keys[1 + SPACE]++;
  dropPausedPresses();
  Keyboard.updateEdgeFlags();
  assert.equal(Keyboard.isPressed(' '), false);
  keys[1 + SPACE]++;
  Keyboard.updateEdgeFlags();
  assert.equal(Keyboard.isPressed(' '), true);
  Keyboard.initialize(null, null);
});

// Each frame of a worker is asked of requestAnimationFrame, whose timestamp gameLoop took for `resuming`: every frame
// dropped its input, and a click or a key was never pressed in a logic worker.
test("a worker's running frames see the presses made between them; the one that resumes does not", async () => {
  const worker = await loadWorker('logicWorker.js', 'logicWorker');
  const saved = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
  let next = null;
  globalThis.requestAnimationFrame = (cb) => { next = cb; return 1; };
  globalThis.cancelAnimationFrame = () => {};
  Mouse.initialize(new SharedArrayBuffer(Mouse.BUFFER_SIZE));
  Mouse.reset();
  Mouse.isDebugToolActive = false;
  const keys = new Int32Array(2);
  Keyboard.initialize(keys, { ' ': SPACE });
  const press = () => {
    Mouse.pointerDown(pointer(1));
    Mouse.pointerUp(pointer(0));
    keys[1 + SPACE]++;
  };
  const seen = [];
  const own = { update: worker.update, reportFPS: worker.reportFPS };
  worker.update = () => {
    Mouse.updateEdgeFlags();
    seen.push([Mouse.isButton0Pressed, Keyboard.isPressed(' ')]);
  };
  worker.reportFPS = () => {};
  worker.needsGameScripts = true;
  worker.noLimitFPS = false;
  worker.fixedFps = 0;
  try {
    worker.startGameLoop();
    press();
    next(16.7);
    next(33.3);
    worker.pause();
    press();
    worker.resume();
    press();
    next(66.7);
    assert.deepEqual(seen, [[false, false], [true, true], [false, false], [false, false], [true, true]]);
  } finally {
    worker.pause();
    Object.assign(worker, own);
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.cancelAnimationFrame = saved.caf;
    Mouse._data = null;
    Keyboard.initialize(null, null);
  }
});
