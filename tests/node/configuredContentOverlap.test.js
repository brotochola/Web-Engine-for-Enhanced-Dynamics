import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from '../../src/core/scene.js';
import { Layer } from '../../src/core/layer.js';
import { LAYER_KIND, DEFAULT_LAYERS } from '../../src/util/configDefaults.js';

// SST-10: the scenery declared in config.layers is posted to the renderer before preload(), and the renderer builds it
// (a tilemap's pages) while preload(), create() and the world run: the page waits for it before the start, not before
// preload().

const tick = () => new Promise((r) => setImmediate(r));

/** A scene's lifecycle on stubs that log each step; the renderer's answer to the tilemap is held until `ack()`. */
function lifecycleHost() {
  const log = [];
  let held = null;
  Layer.reset();
  Layer.initializeFromConfig(
    { ground: { kind: LAYER_KIND.TILEMAP, tilemap: 'myTilemap', scale: 1, zIndex: 0.5 } },
    DEFAULT_LAYERS,
    true,
  );
  Layer._postToRenderer = (msg) => {
    log.push(`post ${msg.type}`);
    if (msg.msg === 'setLayerContent' && msg.type === 'tilemap') held = () => Layer.resolveLayerContentReady(msg.layerId, msg.requestId);
  };
  const step = (name) => async () => { log.push(name); };
  const host = {
    data: {},
    config: { manualStep: false },
    _restorePayload: null,
    preload: step('preload'),
    create: step('create'),
    createNewGame: step('new game'),
    _flushCreateSpawns: step('flush'),
    _loadStep() {},
    _primePhysics: step('prime physics'),
    _primeSpatial: step('prime spatial'),
    startMainLoop: () => log.push('main loop'),
    startAllWorkers: () => log.push('start workers'),
    _takeMainLoadMarks() {},
  };
  return {
    host,
    log,
    ack() {
      log.push('tilemap built');
      held();
    },
  };
}

test('preload, create and the world run while the renderer builds the configured tilemap; the start waits for it', async () => {
  try {
    const { host, log, ack } = lifecycleHost();
    let done = false;
    const running = Scene.prototype._runLifecycle.call(host).then(() => (done = true));
    for (let i = 0; i < 5; i++) await tick();
    assert.deepEqual(log, ['post tilemap', 'preload', 'create', 'new game', 'flush', 'prime physics', 'prime spatial']);
    assert.equal(done, false, 'no start before the renderer built the tilemap');
    ack();
    await running;
    assert.deepEqual(log.slice(-3), ['tilemap built', 'main loop', 'start workers']);
  } finally {
    Layer.reset();
  }
});

test('a scene without configured scenery starts without waiting for the renderer', async () => {
  try {
    const { host, log } = lifecycleHost();
    Layer.reset();
    Layer.initializeFromConfig({}, DEFAULT_LAYERS, true);
    Layer._postToRenderer = (msg) => log.push(`post ${msg.type}`);
    await Scene.prototype._runLifecycle.call(host);
    assert.deepEqual(log, ['preload', 'create', 'new game', 'flush', 'prime physics', 'prime spatial', 'main loop', 'start workers']);
  } finally {
    Layer.reset();
  }
});
