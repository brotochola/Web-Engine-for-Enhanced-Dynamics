// N-666 (the outside review's F5): sceneResetComplete.test.js puts markers in the engine's module state and checks that
// a scene change takes them out; this test runs a scene instead (a page's shared buffers and a real logic worker on
// them, tests/helpers/saveWorld.mjs, with entities spawned, a tween, the free camera and a few frames), ends it as a
// scene change does (the page's teardownSceneSharedState, then each kept worker's _resetForNextScene) and compares
// every module's state with what it was before the scene, in a realm that had run none. It sees what no marker can:
// a constant container's content, a static a scene gave a class of its own. What may differ is in
// tests/helpers/sceneResetKept.mjs, with its reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadEngineModules, ModuleStateProbe, signature } from '../helpers/moduleState.mjs';
import { quietly } from '../bench/workerHarness.mjs';
import { keptAfterAScene } from '../helpers/sceneResetKept.mjs';

test('a scene run and ended leaves every engine module as a realm that ran none has it, but what KEPT names', async () => {
  const namespaces = await loadEngineModules();
  // After the workers' modules (a worker realm's, `self` set), as a kept worker loads them; then the page's world.
  const { buildSaveWorld } = await import('../helpers/saveWorld.mjs');
  const probe = new ModuleStateProbe(namespaces);
  try {
    const fresh = probe.snapshot();

    const { GameObject } = namespaces.get('src/core/gameObject.js');
    const { RigidBody } = namespaces.get('src/components/rigidBody.js');
    const { Collider } = namespaces.get('src/components/collider.js');
    const { SpriteRenderer } = namespaces.get('src/components/spriteRenderer.js');
    const { Tween } = namespaces.get('src/core/tween.js');
    const { Camera } = namespaces.get('src/core/camera.js');
    const { teardownSceneSharedState } = namespaces.get('src/util/sceneSharedBuffers.js');
    class Crate extends GameObject {
      static components = [RigidBody, Collider, SpriteRenderer];
    }
    class Ghost extends GameObject {}
    const { scene, logic } = await buildSaveWorld([{ class: Crate, pool: 64, live: 10 }, { class: Ghost, pool: 32, live: 5 }],
      { config: { logic: { numberOfLogicWorkers: 1 }, tween: { maxTweens: 16 } } });
    Camera.setFree(true, { panSpeed: 3 });
    assert.ok(Tween.to(0, { alpha: 0 }, 100) >= 0);
    for (let frame = 0; frame < 3; frame++) await quietly(() => logic.update(16.67));

    // The scene ends: the page's teardown, then each kept worker's reset (the logic worker last: its next instance binds
    // itself to gameObject.js when it is made, and another worker's reset would clear that in this one realm).
    // (Each worker's reset takes the names the scene put on its global off it: here, the other workers' too.)
    const workers = ['spatialWorker', 'particleWorker', 'preRenderWorker', 'lightingWorker', 'pixiRenderer', 'logicWorker'].map((key) => globalThis.self[key]);
    await quietly(() => teardownSceneSharedState(scene));
    for (const worker of workers) await quietly(() => worker._resetForNextScene());
    const after = probe.snapshot();

    const classes = new Map();
    for (const file of probe.files) for (const { name, C } of probe.classes(file)) classes.set(`${file} ${name}`, C);
    const left = [];
    for (const [id, was] of fresh) {
      const now = after.get(id);
      if (now !== was && keptAfterAScene(id) === null) left.push(`${id}\n    before: ${was.slice(0, 160)}\n    after: ${String(now).slice(0, 160)}`);
    }
    for (const [id, now] of after) {
      if (fresh.has(id) || now === 'unset' || keptAfterAScene(id) !== null) continue;
      // A static (or a prototype's field) the scene gave a class of its own: as the class read it before, through its
      // parent, it is as it was.
      const m = /^(\S+ \w+)\.(prototype\.)?(\w+)$/.exec(id);
      const C = m ? classes.get(m[1]) : undefined;
      const parent = C === undefined ? null : m[2] ? Object.getPrototypeOf(C.prototype) : Object.getPrototypeOf(C);
      if (parent !== null && signature(parent[m[3]], 2) === now) continue;
      left.push(`${id}\n    before: (none)\n    after: ${now.slice(0, 160)}`);
    }
    assert.deepEqual(left, [], 'state a scene left behind: reset it beside it (onSceneReset), or add it to sceneResetKept.mjs with its reason');
  } finally {
    probe.close();
  }
});
