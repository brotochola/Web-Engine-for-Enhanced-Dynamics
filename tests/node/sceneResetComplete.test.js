// N-666 (the outside review's F5): a scene change keeps the page's realm and every kept worker's (GameEngine
// keepWorkers), so a module's state (a class's static, a `let`, a Map at its top level) outlives its scene unless the
// module's reset (onSceneReset, src/util/sceneReset.js) puts it back. This test loads every engine module of a kept
// realm, puts a marker in each piece of that state (tests/helpers/moduleState.mjs), runs what a scene change runs (each
// kept worker's _resetForNextScene, then the page's resetEngineModules) and fails on each marker still there: state no
// reset put back, as a realm that never ran a scene has it. What outlives a scene on purpose is in KEPT, with its
// reason; an entry there that names no state fails too, so the list stays true.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadEngineModules, ModuleStateProbe } from '../helpers/moduleState.mjs';
import { quietly } from '../bench/workerHarness.mjs';
import { KEPT } from '../helpers/sceneResetKept.mjs';

test('a scene change puts back every engine module\'s state, but what KEPT names', async () => {
  const namespaces = await loadEngineModules();
  const probe = new ModuleStateProbe(namespaces);
  const { resetEngineModules } = namespaces.get('src/util/engineModuleReset.js');
  // The kept workers (workerPool.js KEPT_WORKER_SCRIPTS), all in this realm: the logic worker last, as its next instance
  // binds itself to gameObject.js when it is made and another worker's reset would clear that here.
  const workers = ['spatialWorker', 'particleWorker', 'preRenderWorker', 'lightingWorker', 'pixiRenderer', 'logicWorker'].map((key) => globalThis.self[key]);
  const asked = new Set();
  let result;
  try {
    result = await probe.perturb(async () => {
      for (const worker of workers) await quietly(() => worker._resetForNextScene());
      // The page's (teardownSceneSharedState): its scene's generator is this realm's.
      resetEngineModules([], [], globalThis.rng);
    }, (id) => {
      asked.add(id);
      return KEPT.has(id);
    });
  } finally {
    probe.close();
  }
  const { stale, neverRan } = result;
  const lines = stale.map((s) => `${s.id}\n    fresh: ${s.fresh.slice(0, 160)}\n    after: ${s.now.slice(0, 160)}`);
  assert.deepEqual(lines, [], 'state a scene change does not put back: reset it beside it (onSceneReset), or add it to KEPT with its reason');
  assert.deepEqual(neverRan, [], 'module `let`s no reset reached (no code of their module ran in it): reset them, or add them to KEPT');
  const unused = [...KEPT.keys()].filter((id) => !asked.has(id));
  assert.deepEqual(unused, [], 'KEPT entries that name no state any more');
});
