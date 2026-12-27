import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';

// The two demos that pour liquid at the cursor (demos/liquidFunDemoScene, demos/badPiggiesScene): with the button held, a
// loose liquid pours every frame and a tool whose bursts are groups of their own (jelly, ice) drops one every 250 ms.
// scene.update's deltaTime is in ms: read as seconds, the interval was always over and jelly came out every frame too.

globalThis.WEED = (await import('../../src/index.js')).default; // the scenes read the page's global
const { Keyboard, LiquidFun, Mouse } = globalThis.WEED;
const { LiquidFunDemoScene } = await import('../../demos/liquidFunDemoScene/liquidFunDemoScene.js');
const { BadPiggiesScene } = await import('../../demos/badPiggiesScene/badPiggiesScene.js');

const FRAME_MS = 10;

/** One frame of each scene's liquid: what its update does with the cursor and the keys, without its HUD or its machines. */
const SCENES = {
  LiquidFunDemoScene: (state) => LiquidFunDemoScene.prototype.update.call(state, 0.6, FRAME_MS),
  BadPiggiesScene: (state) => BadPiggiesScene.prototype._playFluidInput.call(state, FRAME_MS),
};

/** Runs `frame` with the button held (`held`), `key` pressed on the first frame, or on every one with `keyDown`. */
function play(frame, { key, keyDown = false, held = true, frames, groups = [] }) {
  const emits = [];
  const saved = {
    isPressed: Keyboard.isPressed, emit: LiquidFun.emit, getGroups: LiquidFun.getGroups, setScale: LiquidFun.setGroupViscousScale,
    button: Object.getOwnPropertyDescriptor(Mouse, 'isButton0Down'),
  };
  const state = { spawnTimer: 0, liquidTool: 0, _mouse0WasDown: false, _refreshHud() {}, _refreshFluidBar() {} };
  let at = 0;
  Keyboard.isPressed = (k) => k === key && (keyDown || at === 0);
  LiquidFun.emit = (cfg) => emits.push({ ms: at * FRAME_MS, shape: cfg.shape });
  LiquidFun.getGroups = () => groups;
  LiquidFun.setGroupViscousScale = (id, scale) => { groups[id].viscousScale = scale; };
  Object.defineProperty(Mouse, 'isButton0Down', { get: () => held, configurable: true });
  try {
    for (; at < frames; at++) frame(state);
  } finally {
    Keyboard.isPressed = saved.isPressed;
    LiquidFun.emit = saved.emit;
    LiquidFun.getGroups = saved.getGroups;
    LiquidFun.setGroupViscousScale = saved.setScale;
    Object.defineProperty(Mouse, 'isButton0Down', saved.button);
  }
  return emits;
}

for (const [name, frame] of Object.entries(SCENES)) {
  test(`${name}: held for a second, water pours every frame and jelly drops a block every 250 ms`, () => {
    const water = play(frame, { key: 'q', frames: 100 });
    assert.equal(water.length, 100);
    const jelly = play(frame, { key: 'g', frames: 100 });
    assert.deepEqual(jelly.map((e) => e.ms), [0, 250, 500, 750]);
  });
}

test('LiquidFunDemoScene: M melts a group by 3 of viscousScale a second, down to 1', () => {
  const groups = [{ id: 0, viscousScale: 10 }];
  play(SCENES.LiquidFunDemoScene, { key: 'm', keyDown: true, held: false, frames: 100, groups });
  assert.ok(Math.abs(groups[0].viscousScale - 7) < 1e-6, `${groups[0].viscousScale} after a second`);
  play(SCENES.LiquidFunDemoScene, { key: 'm', keyDown: true, held: false, frames: 300, groups });
  assert.ok(groups[0].viscousScale >= 1 && groups[0].viscousScale <= 1.05, `${groups[0].viscousScale} at the end`);
});
