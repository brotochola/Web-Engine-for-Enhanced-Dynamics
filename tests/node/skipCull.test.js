import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { PRE_RENDER_DEFAULTS } from '../../src/util/configDefaults.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { bootEmitWorker } from '../helpers/preRenderEmitBoot.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const renderQueue = readFileSync(join(root, 'tests/bench/stressScenes/renderQueueStressScene.js'), 'utf8');
const catalogRenderQueue = renderQueue.slice(
  0,
  renderQueue.indexOf('const HIGH_REJECT_ZOOM'),
);

test('skipCull defaults null (automatic: by the world and the cull box); the render-queue catalog scene leaves it off', () => {
  assert.equal(PRE_RENDER_DEFAULTS.skipCull, null);
  assert.doesNotMatch(catalogRenderQueue, /skipCull:\s*true/);
});

// What each mode does per frame is skipCullAuto.test.js's; that the collect walks take it, preRenderCollectWasm.test.js's
// (skipCull true and false queue the same rows) and pieceRootsCollectWasm.test.js's.
test('pre-render reads preRender.skipCull at init: unset is automatic, true always skips, false always culls', async () => {
  for (const [skipCull, mode] of [[undefined, -1], [null, -1], [true, 1], [false, 0]]) {
    const { worker } = await bootEmitWorker(2, { config: { preRender: { interpolation: false, skipCull } } });
    assert.equal(worker._skipCullMode, mode, `skipCull ${skipCull}`);
    assert.equal(worker.skipCull, mode === 1, `skipCull ${skipCull}: before the first camera`);
  }
});

// That the glow collector reads skipCull and the bounds columns once, before its loop (H-19, the collect hoist), is the
// lint's (weed/hoisted-loop-reads, eslint.config.js).

test('gpu pack reuses one pack context', async () => {
  const pre = cloneWorker(await loadWorker('preRenderWorker.js', 'preRenderWorker'));
  // F11: the pack is the worker's GpuSpritePack (cloneWorker copies it, pointed at the copy).
  const pack = pre._spritePack;
  pack._gpuPackSpec = null;
  pack._bindGpuPackWriters();
  pack._packQ = { count: 3 };
  pack._packDst = {};
  pre.gpuQueueCaps = { maxSprites: 8, maxGlow: 8 };
  const contexts = [];
  pack._packSpritesKeyed = (q, ctx) => {
    contexts.push(ctx);
    return ctx.scanCount;
  };
  assert.equal(pack._writePackedSprites({}), 3);
  assert.equal(pack._writePackedSprites({ indices: Uint32Array.of(2, 0), indexCount: 2 }), 2);
  assert.equal(contexts.length, 2);
  assert.equal(contexts[0], pack._gpuPackCtx, 'the pack\'s own context');
  assert.equal(contexts[1], contexts[0], 'not one a frame');
});
