import test from 'node:test';
import assert from 'node:assert/strict';

import { GameEngine } from '../../src/core/gameEngine.js';
import { Keyboard } from '../../src/core/keyboard.js';
import { Scene } from '../../src/core/scene.js';

// GameEngine keeps arrows, space and Tab from scrolling the page (preventDefaultKeys). It did so for a key typed
// into a field too: a game's own HTML input took no space, no arrow and no Tab. A field's keys are the field's now;
// the game still gets them.

test('GameEngine: arrows, space and Tab keep their default in a field, and the game still gets them', () => {
  const windowListeners = new Map();
  globalThis.window = { addEventListener: (type, fn) => windowListeners.set(type, fn) };
  globalThis.document = { addEventListener: () => {} };
  try {
    const keys = [];
    const engine = { preventDefaultKeys: true, debugEnabled: false, currentScene: { onKeyDown: (key) => keys.push(key) } };
    GameEngine.prototype._setupWindowListeners.call(engine);
    const keydown = windowListeners.get('keydown');
    const press = (key, target = null) => {
      const e = { key, shiftKey: false, target, defaultPrevented: false };
      e.preventDefault = () => (e.defaultPrevented = true);
      keydown(e);
      return e.defaultPrevented;
    };

    assert.equal(press(' '), true, 'a space for the game does not scroll the page');
    assert.equal(press('ArrowDown'), true);
    assert.equal(press(' ', { tagName: 'INPUT' }), false, 'a space typed in a field is the field’s');
    assert.equal(press('ArrowLeft', { tagName: 'TEXTAREA' }), false);
    assert.equal(press('Tab', { tagName: 'SELECT' }), false, 'Tab moves to the next field');
    assert.equal(press('ArrowUp', { tagName: 'DIV', isContentEditable: true }), false);
    assert.equal(press('ArrowUp', { tagName: 'DIV' }), true, 'a plain element is not a field');
    assert.deepEqual(keys, [' ', 'arrowdown', ' ', 'arrowleft', 'tab', 'arrowup', 'arrowup']);

    engine.preventDefaultKeys = false;
    assert.equal(press(' '), false, 'nothing prevented when the game asks for nothing');
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});

/** The engine's window listeners over a scene that keeps its held keys as Scene does; `fire` sends one event. */
function keysOfAWindow(run) {
  const windowListeners = new Map();
  globalThis.window = { addEventListener: (type, fn) => windowListeners.set(type, fn) };
  globalThis.document = { addEventListener: () => {} };
  try {
    const down = new Set();
    const presses = [];
    const engine = {
      currentScene: {
        onKeyDown: (key) => { if (!down.has(key)) presses.push(key); down.add(key); },
        onKeyUp: (key) => down.delete(key),
      },
    };
    GameEngine.prototype._setupWindowListeners.call(engine);
    const fire = (type, key, code, repeat = false) => {
      windowListeners.get(type)?.({ key, code, repeat, shiftKey: false, target: null, preventDefault() {} });
    };
    run({ fire, down, presses });
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
}

test('GameEngine: a window that loses the focus releases the keys held', () => {
  keysOfAWindow(({ fire, down }) => {
    fire('keydown', 'w', 'KeyW');
    fire('keydown', 'Shift', 'ShiftLeft');
    fire('blur'); // Alt+Tab, a click into an iframe: their keyup goes elsewhere
    assert.deepEqual([...down], [], 'nothing stays down');
    fire('keydown', 'w', 'KeyW');
    assert.deepEqual([...down], ['w'], 'and the key works again');
  });
});

test('GameEngine: a key let go under another Shift is the one that was pressed', () => {
  keysOfAWindow(({ fire, down, presses }) => {
    fire('keydown', '1', 'Digit1');
    fire('keydown', 'Shift', 'ShiftLeft');
    fire('keydown', '!', 'Digit1', true);
    fire('keyup', '!', 'Digit1');
    assert.deepEqual([...down], ['shift'], '1 is up');
    fire('keyup', 'Shift', 'ShiftLeft');
    fire('keydown', '1', 'Digit1');
    assert.deepEqual(presses, ['1', 'shift', '1'], 'the second 1 is a press of its own');
  });
});

test('GameEngine: the keydown Chrome sends when it fills in a form has no key, and throws nothing', () => {
  keysOfAWindow(({ fire, down }) => {
    fire('keydown', undefined, undefined);
    fire('keyup', undefined, undefined);
    assert.deepEqual([...down], []);
  });
});

test('GameEngine: a key held while the scene changes is down in the next one, and its repeat is no press', async () => {
  const windowListeners = new Map();
  globalThis.window = { addEventListener: (type, fn) => windowListeners.set(type, fn) };
  globalThis.document = { addEventListener() {}, getElementById: () => null, getElementsByTagName: () => [] };
  try {
    class Level extends Scene {
      /** The load's keyboard part, as initializeSharedBuffers does it. */
      async init() {
        this.views.input = new Int32Array(this.inputBufferSize * 2);
        this.updateKeyboardBuffer();
        Keyboard.initialize(this.views.input, this.keyMap);
      }
      async destroy() {
        this.views.input = null;
      }
    }
    const engine = Object.assign(Object.create(GameEngine.prototype), {
      _isolation: Promise.resolve('ok'), state: GameEngine.states.READY, transitionCooldown: 0, _presenting: true,
      _loadDebugUI() {}, _createCanvas() {},
    });
    engine._setupWindowListeners();
    const fire = (type, key, code, repeat = false) =>
      windowListeners.get(type)({ key, code, repeat, shiftKey: false, target: null, preventDefault() {} });

    await engine.loadScene(Level);
    fire('keydown', 'd', 'KeyD');
    fire('keydown', 'w', 'KeyW');
    // Windows sends one keyup for the two Shifts, when the last one goes up.
    fire('keydown', 'Shift', 'ShiftLeft');
    fire('keydown', 'Shift', 'ShiftRight');
    fire('keyup', 'Shift', 'ShiftRight');
    const loading = engine.loadScene(Level);
    fire('keyup', 'w', 'KeyW');
    await loading;
    assert.equal(Keyboard.isDown('shift'), false);
    assert.equal(Keyboard.isDown('d'), true, 'D was never let go');
    assert.equal(Keyboard.isDown('w'), false, 'W was, while it loaded');
    fire('keydown', 'd', 'KeyD', true);
    Keyboard.updateEdgeFlags();
    assert.equal(Keyboard.isPressed('d'), false, 'the repeat of a held key is no press');
    fire('keyup', 'd', 'KeyD');
    assert.equal(Keyboard.isDown('d'), false);
  } finally {
    Keyboard.initialize(null, null);
    delete globalThis.window;
    delete globalThis.document;
  }
});
