import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { PRE_RENDER_DEFAULTS } from '../../src/util/configDefaults.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { bootEmitWorker } from '../helpers/preRenderEmitBoot.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const preRender = readFileSync(join(root, 'src/workers/preRenderWorker.js'), 'utf8');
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

test('the glow collector reads skipCull and the bounds column once, outside its loop (H-19)', () => {
  // Slice by the method DEFINITION, not a bare name: `collectVisibleAdobeAnimations(`
  // also matches an earlier call site, and indexOf would then return an index before
  // the start, producing an empty slice rather than a useful failure.
  const glow = preRender.slice(
    preRender.indexOf('_collectEntityGlow('),
    preRender.indexOf('collectVisibleAdobeAnimations() {'),
  );
  assert.ok(glow.length > 0, 'glow collector slice must not be empty');
  assert.match(glow, /const skipCull = this\.skipCull;/);
  assert.match(glow, /const glowHalfW = SpriteRenderer\.boundsHalfW;/);
  assert.match(glow, /glowHalfW\[i\]/);
  // Against CODE, not prose. The H-19 comment quotes the removed
  // `SpriteRenderer.boundsHalfW?.[i]` verbatim to explain what it replaced, and a
  // naive doesNotMatch on the raw text flags that comment as a regression. The
  // comment is worth keeping - so strip line comments and assert on what runs.
  const glowCode = glow.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(glowCode, /SpriteRenderer\.boundsHalfW\?\./);
  assert.doesNotMatch(glowCode, /this\.skipCull\)/);
});

test('gpu pack reuses one pack context', async () => {
  const pre = cloneWorker(await loadWorker('preRenderWorker.js', 'preRenderWorker'));
  pre._gpuPackSpec = null;
  pre._bindGpuPackWriters();
  pre._packQ = { count: 3 };
  pre._packDst = {};
  pre.gpuQueueCaps = { maxSprites: 8, maxGlow: 8 };
  const contexts = [];
  pre._packSpritesKeyed = (q, ctx) => {
    contexts.push(ctx);
    return ctx.scanCount;
  };
  assert.equal(pre._writePackedSprites({}), 3);
  assert.equal(pre._writePackedSprites({ indices: Uint32Array.of(2, 0), indexCount: 2 }), 2);
  assert.equal(contexts.length, 2);
  assert.equal(contexts[0], pre._gpuPackCtx, 'the worker\'s own context');
  assert.equal(contexts[1], contexts[0], 'not one a frame');
});
