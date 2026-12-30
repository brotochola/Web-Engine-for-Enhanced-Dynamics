// GameEngine's `scenes`: one list of the game's scenes, each with a name, which the debug bar's Scene tab and a room's pages
// (networkPage.js) read. The debug overlay loads with the first loadScene: before a scene there is nothing to load, so a menu page
// has no debug bar.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GameEngine } from '../../src/core/gameEngine.js';
import { DebugUI } from '../../src/core/debug/debugUi.js';
import { Scene } from '../../src/core/scene.js';
import { sceneEntries, sceneEntryOf } from '../../src/util/sceneScript.js';

/** The page objects the constructor touches, and nothing more. */
function withFakePage(fn) {
  const element = () => ({ style: {}, parentNode: null, addEventListener() {}, removeEventListener() {} });
  const listeners = { addEventListener() {}, removeEventListener() {} };
  const page = {
    window: { ...listeners, innerWidth: 640, innerHeight: 360 },
    document: {
      ...listeners,
      visibilityState: 'visible',
      fullscreenElement: null,
      createElement: element,
      documentElement: { appendChild(el) { return el; }, removeChild(el) { return el; } },
      head: { appendChild() {} },
      body: { appendChild() {} },
    },
  };
  const saved = {};
  for (const key of Object.keys(page)) saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  for (const [key, value] of Object.entries(page)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, desc] of Object.entries(saved)) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      }
    });
}

const CONFIG = { injectStyles: false, autoResize: false, canvasWidth: 640, canvasHeight: 360 };
class Battle extends Scene {}
class Menu extends Scene {}

test('a scene is its class, its module, or an entry; its name is the one given, its class\'s or its file\'s', () => {
  const load = () => Menu;
  const entries = sceneEntries([Battle, '/game/meadowScene.js?v=2', { name: 'The end', url: '/game/end.js', export: 'End' }, { name: 'Menu', load }]);
  assert.deepEqual(entries, [
    { class: Battle, name: 'Battle' },
    { url: '/game/meadowScene.js?v=2', name: 'meadowScene' },
    { name: 'The end', url: '/game/end.js', export: 'End' },
    { name: 'Menu', load },
  ]);
});

test('a list that cannot be read is said when the game is made', () => {
  assert.throws(() => sceneEntries(Battle), /a list of the game's scenes/);
  assert.throws(() => sceneEntries([Battle, { name: 'Menu' }]), /scenes\[1\] is none of them/);
  assert.throws(() => sceneEntries([null]), /scenes\[0\] is none of them/);
  assert.throws(() => sceneEntries([class extends Scene {}]), /scenes\[0\] has no name/);
  assert.throws(() => sceneEntries([Battle, { name: 'Battle', url: '/other.js' }]), /two are called Battle/);
});

test('the entry of a scene that runs: by its class, or by its module and export', () => {
  const origin = 'http://here';
  const entries = sceneEntries([
    { name: 'A', url: '/two.js', export: 'Battle' },
    { name: 'B', url: '/two.js', export: 'Menu' },
    { name: 'C', url: '/one.js' },
    { name: 'D', class: Menu },
  ]);
  const nameOf = (...scene) => sceneEntryOf(entries, ...scene, origin)?.name;
  assert.equal(nameOf(Battle, 'http://here/two.js'), 'A');
  assert.equal(nameOf(Battle, 'http://here/one.js'), 'C');
  assert.equal(nameOf(Menu, null), 'D');
  assert.equal(nameOf(Battle, null), undefined);
  assert.equal(nameOf(Battle, 'http://here/three.js'), undefined);
});

test('the game has its list from the start, and none is an empty one', async () => {
  await withFakePage(async () => {
    assert.deepEqual(new GameEngine({ ...CONFIG, scenes: [Battle] }).scenes, [{ class: Battle, name: 'Battle' }]);
    assert.deepEqual(new GameEngine(CONFIG).scenes, []);
  });
});

test('_loadEntry loads by URL with its export, by class, or by what gives the class, asked once', async () => {
  await withFakePage(async () => {
    let asked = 0;
    const load = async () => {
      asked++;
      return Menu;
    };
    const game = new GameEngine({ ...CONFIG, scenes: [{ name: 'A', url: '/a.js', export: 'A' }, Battle, { name: 'Menu', load }] });
    const loaded = [];
    game.loadScene = async (...args) => {
      loaded.push(args);
      return true;
    };
    for (const entry of game.scenes) assert.equal(await game._loadEntry(entry, { data: 1 }), true);
    await game._loadEntry(game.scenes[2]);
    assert.deepEqual(loaded, [['/a.js', { data: 1, export: 'A' }], [Battle, { data: 1 }], [Menu, { data: 1 }], [Menu, {}]]);
    assert.equal(asked, 1);
  });
});

test('no scene, no overlay: the constructor loads none, the first scene\'s load does, once; with debug off, nobody', async () => {
  let loads = 0;
  const overlay = { destroy() {} };
  const load = DebugUI.load;
  DebugUI.load = () => {
    loads++;
    return Promise.resolve(overlay);
  };
  try {
    await withFakePage(async () => {
      assert.equal(new GameEngine({ ...CONFIG, debug: false })._loadDebugUI(), null);
      const game = new GameEngine({ ...CONFIG, debug: true, scenes: [Battle] });
      assert.equal(loads, 0, 'a page with no scene loads no overlay');
      assert.equal(game._debugUILoad, null);
      const first = game._loadDebugUI();
      assert.equal(game.debugUI, null, 'the overlay is still loading');
      assert.equal(game._loadDebugUI(), first, 'a second scene reuses it');
      await first;
      assert.equal(loads, 1);
      assert.equal(game.debugUI, overlay);
    });
  } finally {
    DebugUI.load = load;
  }
});
