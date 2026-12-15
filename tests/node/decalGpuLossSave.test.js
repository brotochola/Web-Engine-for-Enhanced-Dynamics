// DX-GPUDECALS: the floor's decals live in the Pixi worker's pages, and a lost GPU takes the pages before anything can
// read them. The save of a lost GPU (GameEngine._captureGpuLossSave) carries no decals, asks the worker for none, and
// the restart runs from it with a clean floor; a player's save made while the GPU is lost does the same, with a warning.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {};
const { GameEngine } = await import('../../src/core/gameEngine.js');
const { saveGame, SaveStore } = await import('../../src/core/save/saveGame.js');
const { fakeDecalRenderer } = await import('../helpers/fakeDecalRenderer.mjs');

class FloorScene {}

/** A scene with a floor of decals in a (fake) Pixi worker holding one stamped tile; a manual-step world, so a save does not pause it. */
function sceneWithFloor() {
  const tile = new Uint8Array(4 * 4 * 4).fill(200);
  const floor = fakeDecalRenderer({ tilePixelSize: 4, tiles: new Map([[1, tile]]) });
  const scene = Object.assign(new FloorScene(), {
    config: { manualStep: true, particle: { decals: true, decalsTileSize: 256, decalsTilePixelSize: 4 } },
    state: { pause: false },
    registeredClasses: [],
    totalEntityCount: 0,
    workers: { renderer: floor.port },
    decalsTilesX: 2,
    decalsTilesY: 2,
    decalsTotalTiles: 4,
    sceneScriptUrl: 'http://x/scene.js',
    data: {},
    _showFatalErrorMessage() {},
  });
  return { scene, floor };
}

function engineFor(scene) {
  const loads = [];
  const engine = {
    currentScene: scene,
    state: GameEngine.states.READY,
    _gpuLoss: null,
    _gpuRestartEnd: -Infinity,
    _gpuLostInLoad: null,
    loadScene: async (source, options) => {
      loads.push({ source, options });
      return true;
    },
  };
  for (const name of ['_onGpuLost', '_onGpuRestored', '_restartAfterGpuLoss', '_takeGpuLostInLoad', '_captureGpuLossSave', '_isGpuLost']) {
    engine[name] = GameEngine.prototype[name];
  }
  scene.game = engine;
  return { engine, loads };
}

const settle = () => new Promise((r) => setImmediate(r));

test('a GPU-loss save carries no decals and never asks the Pixi worker for them, and the restart runs from it', async () => {
  const { scene, floor } = sceneWithFloor();
  const { engine, loads } = engineFor(scene);
  const info = mock.method(console, 'info', () => {});
  try {
    engine._onGpuLost(scene, 'webgpu');
    await settle();
    await settle();
    await settle();
  } finally {
    info.mock.restore();
  }
  assert.equal(loads.length, 1, 'the scene restarted');
  const payload = loads[0].options.restorePayload;
  assert.equal(payload.restartReason, 'gpuLost');
  assert.equal(payload.allEntitiesRestored, true);
  assert.equal(payload.decals ?? null, null, 'a clean floor');
  assert.equal(floor.received.length, 0, 'no readback was asked of the lost GPU');
  assert.equal(floor.state.reads, 0);
  assert.equal(engine._gpuLoss, null);
});

test('_isGpuLost is true for the scene from the loss to its restart, and while a load was told of it', () => {
  const { scene } = sceneWithFloor();
  const { engine } = engineFor(scene);
  assert.equal(engine._isGpuLost(scene), false);
  engine._gpuLoss = { scene };
  assert.equal(engine._isGpuLost(scene), true);
  assert.equal(engine._isGpuLost({}), false, 'another scene');
  engine._gpuLoss = null;
  engine._gpuLostInLoad = { scene, backend: 'webgl', restored: false };
  assert.equal(engine._isGpuLost(scene), true);
});

test('a save made while the GPU is lost carries decals null and warns once; a save made before reads the floor back', async () => {
  const { scene, floor } = sceneWithFloor();
  const { engine } = engineFor(scene);
  const put = SaveStore.put;
  const stored = [];
  SaveStore.put = async (id, bytes) => {
    stored.push(bytes);
    return { id };
  };
  const warnings = [];
  const warn = mock.method(console, 'warn', (...a) => warnings.push(a.join(' ')));
  try {
    await saveGame(scene, 'slot-before');
    assert.equal(floor.state.reads, 1, 'the GPU is there: the floor is read back');
    engine._gpuLoss = { scene };
    await saveGame(scene, 'slot-during-1');
    await saveGame(scene, 'slot-during-2');
    assert.equal(floor.state.reads, 1, 'no readback while it is lost');
    assert.equal(warnings.filter((w) => /the GPU is lost: this save carries no decals/.test(w)).length, 1, 'one warning for the two saves');
    engine._gpuLoss = null;
    await saveGame(scene, 'slot-after');
    assert.equal(floor.state.reads, 2, 'the new GPU: read back again');
  } finally {
    warn.mock.restore();
    SaveStore.put = put;
  }
  assert.equal(stored.length, 4);
  assert.ok(stored[0].byteLength > stored[1].byteLength, 'the save with the floor is the larger');
});
