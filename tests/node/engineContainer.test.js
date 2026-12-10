import test from 'node:test';
import assert from 'node:assert/strict';

import { GameEngine } from '../../src/core/gameEngine.js';
import { ENGINE_DEFAULTS } from '../../src/util/configDefaults.js';

// config.container: the canvas fills an element of a page that is not the game's. It takes the element's size, follows
// it (a layout can resize the element without the window), and leaves the host page's body styles alone.

function fakePage() {
  const listeners = { addEventListener() {}, removeEventListener() {} };
  const element = () => ({ style: {}, parentNode: null, ...listeners });
  const container = {
    ...listeners,
    style: {},
    children: [],
    clientWidth: 480,
    clientHeight: 270,
    appendChild(el) {
      el.parentNode = this;
      this.children.push(el);
      return el;
    },
    removeChild(el) {
      this.children = this.children.filter((c) => c !== el);
      el.parentNode = null;
      return el;
    },
  };
  const headChildren = [];
  const observers = [];
  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = [];
      observers.push(this);
    }
    observe(el) {
      this.targets.push(el);
    }
    disconnect() {
      this.targets = [];
    }
  }
  return {
    container,
    headChildren,
    observers,
    globals: {
      window: { ...listeners, innerWidth: 1280, innerHeight: 720 },
      document: {
        ...listeners,
        visibilityState: 'visible',
        fullscreenElement: null,
        createElement: element,
        querySelector: (selector) => (selector === '#game' ? container : null),
        head: { appendChild: (el) => headChildren.push(el) },
        body: { appendChild() {} },
      },
      getComputedStyle: () => ({ position: 'static' }),
      ResizeObserver: FakeResizeObserver,
    },
  };
}

async function onPage(page, fn) {
  const saved = {};
  for (const key of Object.keys(page.globals)) saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  for (const [key, value] of Object.entries(page.globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  try {
    return await fn();
  } finally {
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
}

test('a container (by selector) holds the canvas, sizes it and gets no body styles', async () => {
  const page = fakePage();
  await onPage(page, async () => {
    const game = new GameEngine({ container: '#game', autoResize: true });
    assert.equal(game.container, page.container);
    assert.equal(page.container.children[0], game.canvas);
    assert.equal(game.canvas.style.position, 'absolute');
    assert.equal(page.container.style.position, 'relative');
    assert.equal(game.canvasWidth, 480);
    assert.equal(game.canvasHeight, 270);
    assert.equal(game.injectStyles, false);
    assert.equal(page.headChildren.length, 0);
    await game.destroy();
  });
});

test('autoResize follows the container, not the window, and destroy stops it', async () => {
  const page = fakePage();
  await onPage(page, async () => {
    const game = new GameEngine({ container: page.container, autoResize: true });
    const observer = page.observers[0];
    assert.deepEqual(observer.targets, [page.container]);
    page.container.clientWidth = 600;
    page.container.clientHeight = 400;
    observer.callback();
    await new Promise((resolve) => setTimeout(resolve, ENGINE_DEFAULTS.resizeDebounceMs + 20));
    assert.equal(game.canvasWidth, 600);
    assert.equal(game.canvasHeight, 400);
    await game.destroy();
    assert.deepEqual(observer.targets, []);
  });
});

test('a container selector that matches nothing throws', async () => {
  const page = fakePage();
  await onPage(page, async () => {
    assert.throws(() => new GameEngine({ container: '#missing' }), /config\.container '#missing' matches no element/);
  });
});

test('the engine takes the wheel over its canvas only: the HTML of the page keeps its scroll', async () => {
  const page = fakePage();
  const heard = { window: [], canvas: [] };
  page.globals.window.addEventListener = (type) => heard.window.push(type);
  const element = page.globals.document.createElement;
  page.globals.document.createElement = (tag) => Object.assign(element(tag), {
    addEventListener: (type, fn, options) => { if (tag === 'canvas') heard.canvas.push([type, options?.passive]); },
  });
  await onPage(page, () => new GameEngine({ debug: false }));
  assert.ok(!heard.window.includes('wheel'));
  assert.ok(heard.canvas.some(([type, passive]) => type === 'wheel' && passive === false));
});
