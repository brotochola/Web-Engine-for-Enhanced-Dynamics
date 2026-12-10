import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { loadWorker } from '../bench/workerHarness.mjs';

globalThis.window = globalThis.window || {};
const { Scene } = await import('../../src/core/scene.js');
const { captureSavePayload, saveGame, SaveStore } = await import('../../src/core/save/saveGame.js');

// B23 (part). saveGame read every SAB on main while the workers ran, so a save
// could catch a re-mesh, a joint or a physics step half done, with LiquidFun
// particles and bodies from different frames. It now captures inside
// Scene.pauseAndSettle(): pause, then a barrier each worker answers between
// frames, so every worker is idle while the save reads.

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

function fakeScene(replyDelays) {
  const log = [];
  const scene = {
    state: { pause: false },
    _runsAfterSave: null,
    config: {},
    _barrier: null,
    _barrierSeq: 0,
    workers: {},
  };
  scene.workers.list = replyDelays.map((delay, w) => ({
    postMessage(m) {
      log.push(`${w}:${m.msg}`);
      if (m.msg === 'barrier' && delay >= 0) {
        setTimeout(() => {
          log.push(`${w}:done`);
          Scene.prototype.handleMessageFromWorker.call(scene, { data: { msg: 'barrierDone', id: m.id } });
        }, delay);
      }
    },
  }));
  scene.getAllWorkers = () => scene.workers.list;
  scene.pause = Scene.prototype.pause;
  scene.resume = Scene.prototype.resume;
  scene.pauseAndSettle = Scene.prototype.pauseAndSettle;
  scene._postToRunning = Scene.prototype._postToRunning;
  return { scene, log };
}

test('pauseAndSettle resolves once every worker has answered after pausing', async () => {
  const { scene, log } = fakeScene([5, 1, 10]);
  await scene.pauseAndSettle();
  assert.equal(scene.state.pause, true);
  for (let w = 0; w < 3; w++) {
    assert.ok(log.indexOf(`${w}:pause`) < log.indexOf(`${w}:barrier`), `worker ${w} paused before the barrier`);
    assert.ok(log.includes(`${w}:done`), `worker ${w} answered`);
  }
  assert.equal(scene._barrier, null);
});

test('a worker that never answers is waited for only up to the timeout', async () => {
  const { scene } = fakeScene([1, -1]);
  const warn = console.warn;
  const warns = [];
  console.warn = (m) => warns.push(String(m));
  try {
    const t0 = Date.now();
    await scene.pauseAndSettle(50);
    assert.ok(Date.now() - t0 >= 45);
  } finally {
    console.warn = warn;
  }
  assert.ok(warns.some((w) => /1 worker\(s\) did not answer/.test(w)));
});

test('workers answer the barrier', async () => {
  const worker = await loadWorker('spatialWorker.js', 'spatialWorker');
  const posted = [];
  const prev = self.postMessage;
  self.postMessage = (m) => posted.push(m);
  try {
    await worker.handleMessage({ data: { msg: 'barrier', id: 7 } });
  } finally {
    self.postMessage = prev;
  }
  assert.deepEqual(posted.find((m) => m.msg === 'barrierDone'), { msg: 'barrierDone', id: 7 });

  const host = readFileSync(join(root, 'src/box2d/physicsHostImpl.js'), 'utf8');
  assert.match(host, /data\.msg === 'barrier'\) \{[\s\S]{0,200}msg: 'barrierDone', id: data\.id \| 0/);
});

test('saveGame reads the world only while it is settled, then resumes', async () => {
  const { scene, log } = fakeScene([1, 2]);
  let settledDuringCapture = null;
  Object.defineProperty(scene, 'registeredClasses', {
    get() {
      settledDuringCapture = scene.state.pause && log.filter((l) => l.endsWith(':done')).length === 2;
      return [];
    },
  });
  scene.totalEntityCount = 0;
  const put = SaveStore.put;
  SaveStore.put = async (id) => {
    log.push('put');
    return { id };
  };
  try {
    await saveGame(scene, 'slot-settle');
  } finally {
    SaveStore.put = put;
  }
  assert.equal(settledDuringCapture, true, 'captured while every worker was idle');
  assert.equal(scene.state.pause, false, 'resumed');
  assert.ok(log.indexOf('0:resume') < log.indexOf('put'), 'resumed before storing');
});

test('a manual-step scene is not paused or resumed by a save', async () => {
  const { scene, log } = fakeScene([1]);
  scene.config.manualStep = true;
  scene.registeredClasses = [];
  scene.totalEntityCount = 0;
  const put = SaveStore.put;
  SaveStore.put = async (id) => ({ id });
  try {
    await saveGame(scene, 'slot-manual');
  } finally {
    SaveStore.put = put;
  }
  assert.deepEqual(log, []);
});

test('two pauseAndSettle() at once both resolve', async () => {
  const { scene } = fakeScene([1, 5]);
  const settled = Promise.all([scene.pauseAndSettle(), scene.pauseAndSettle()]).then(() => 'settled');
  const late = new Promise((r) => setTimeout(r, 300, 'the first never did'));
  assert.equal(await Promise.race([settled, late]), 'settled');
});

/** Runs `during(scene, save)`, whose saves read the world through `scene`; whether each found every worker idle. */
async function savesOf(scene, during) {
  let running = 0; // workers that have not answered since the last message they got
  for (const worker of scene.workers.list) {
    const post = worker.postMessage;
    let idle = scene.state.pause;
    let stopping = 0;
    if (!idle) running++;
    const setIdle = (now) => {
      if (now !== idle) running += now ? -1 : 1;
      idle = now;
    };
    worker.postMessage = (m) => {
      post(m);
      if (m.msg === 'pause') stopping = setTimeout(setIdle, 3, true); // the frame it is in ends first
      if (m.msg === 'resume') {
        clearTimeout(stopping);
        setIdle(false);
      }
    };
  }
  const idleAtRead = [];
  Object.defineProperty(scene, 'registeredClasses', {
    get() {
      idleAtRead.push(running === 0);
      return [];
    },
  });
  scene.totalEntityCount = 0;
  const put = SaveStore.put;
  SaveStore.put = async (id) => ({ id });
  try {
    await during(scene, (id) => saveGame(scene, id));
  } finally {
    SaveStore.put = put;
  }
  return idleAtRead;
}

test('a save right after pause() waits for the workers to stop, and leaves the game paused', async () => {
  const { scene } = fakeScene([6, 8]);
  const idle = await savesOf(scene, async (s, save) => {
    s.pause();
    await save('paused');
  });
  assert.deepEqual([...new Set(idle)], [true], 'the world was read while a worker still ran');
  assert.equal(scene.state.pause, true);
});

test('two saves at once: each reads a stopped world, and the game runs again after them', async () => {
  const { scene } = fakeScene([6, 8]);
  const idle = await savesOf(scene, (s, save) => Promise.all([save('auto'), save('player')]));
  assert.deepEqual([...new Set(idle)], [true], 'the world was read while a worker still ran');
  assert.equal(scene.state.pause, false);
});

test('a game paused while it saves stays paused', async () => {
  const { scene } = fakeScene([6, 8]);
  await savesOf(scene, async (s, save) => {
    const saved = save('auto');
    s.pause(); // the player opens the pause menu
    await saved;
  });
  assert.equal(scene.state.pause, true);
});

test('a save for a restart keeps the world stopped and says whether the game was paused, not whether a save was', async () => {
  for (const pausedByPlayer of [false, true]) {
    const { scene } = fakeScene([6, 8]);
    await savesOf(scene, async (s, save) => {
      if (pausedByPlayer) s.pause();
      const auto = save('auto');
      const payload = await captureSavePayload(s, { staysPaused: true });
      await auto;
      assert.equal(payload.wasPaused, pausedByPlayer);
      assert.equal(s.state.pause, true);
    });
  }
});

test('a game resumed while it saves runs again once the world is read, not before', async () => {
  for (const pausedBefore of [false, true]) {
    const { scene, log } = fakeScene([6, 8]);
    const idle = await savesOf(scene, async (s, save) => {
      if (pausedBefore) s.pause();
      const saved = save('menu');
      await new Promise((r) => setTimeout(r, 2)); // the save waits for the workers
      s.resume(); // the player closes the menu
      await saved;
    });
    assert.deepEqual([...new Set(idle)], [true], 'the world was read while a worker ran');
    assert.equal(scene.state.pause, false, 'the game runs');
    assert.equal(log.filter((l) => l === '0:resume').length, 1, 'one resume');
  }
});
