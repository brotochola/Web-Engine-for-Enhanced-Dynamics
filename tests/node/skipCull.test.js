import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { PRE_RENDER_DEFAULTS } from '../../src/util/configDefaults.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const preRender = readFileSync(join(root, 'src/workers/preRenderWorker.js'), 'utf8');
// LW-2: the shadows' pack (ShadowPack), which the lighting worker's _packShadows runs since LW-6.
const shadowPack = readFileSync(join(root, 'src/render/shadowPack.js'), 'utf8');
const lightingWorker = readFileSync(join(root, 'src/workers/lightingWorker.js'), 'utf8');
const renderQueue = readFileSync(join(root, 'tests/bench/stressScenes/renderQueueStressScene.js'), 'utf8');
const catalogRenderQueue = renderQueue.slice(
  0,
  renderQueue.indexOf('const HIGH_REJECT_ZOOM'),
);

test('sun casters pack from sprite shadowH, not a fused CPU queue', () => {
  assert.doesNotMatch(preRender, /_writeFusedSunShadow\(/);
  assert.match(shadowPack, /packKeyedCastersScanWasm\(/);
  assert.match(lightingWorker, /_packShadows\(/);
  assert.doesNotMatch(preRender, /_packGpuShadows\(/);
});

test('skipCull defaults null (automatic: by the world and the cull box); the render-queue catalog scene leaves it off', () => {
  assert.equal(PRE_RENDER_DEFAULTS.skipCull, null);
  assert.doesNotMatch(catalogRenderQueue, /skipCull:\s*true/);
});

test('entity collect uses a per-frame skipCull branch; default still AABBs; B skips screenXY', () => {
  assert.match(preRender, /this\._skipCullMode = preRenderConfig\.skipCull == null \? -1 : preRenderConfig\.skipCull \? 1 : 0;/);
  assert.match(preRender, /this\.skipCull = this\._skipCullMode < 0 \? this\._cullBoxHoldsWorld\(bounds\) : this\._skipCullMode === 1;/);
  const collect = preRender.indexOf('collectVisibleEntities() {');
  const adobe = preRender.indexOf('collectVisibleAdobeAnimations() {');
  const adobeEnd = preRender.indexOf('_storeGlowSortY(i, out) {');
  const body = preRender.slice(collect, adobe);
  const adobeBody = preRender.slice(adobe, adobeEnd);
  const skipIf = /if \(!this\.skipCull\)/g;
  // H-19 hoisted `this.skipCull` into a local in both collect loops, so the
  // literal `if (!this.skipCull)` no longer appears twice. What this test is
  // really protecting - that each collect loop still has its OWN per-frame cull
  // branch, and that neither reads it from `this` inside the loop - is asserted
  // directly below instead of by counting a string that an optimisation removed.
  assert.equal(body.match(skipIf)?.length ?? 0, 0);
  // The piece roots' walk is the kernel's too (E-598): pieceRootsCollectWasm.test.js.
  assert.equal(adobeBody.match(skipIf)?.length ?? 0, 0);
  assert.match(adobeBody, /this\.skipCull \? 1 : 0/);
  // The entity collect is preRenderCollect.wasm's walk (W4b): skipCull is an argument of the straight walk, and the
  // turned camera's copy (E-51) runs only with the cull on; turnedCameraCull.test.js checks what the copy keeps.
  assert.match(body, /this\.skipCull \? 1 : 0/);
  assert.match(body, /const turned = rot && !this\.skipCull;/);
  // The glow collector hoists too, including the static-array lookups that were
  // a property chain per light.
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
  assert.doesNotMatch(body, /screenX\[i\] = sx/);
  assert.doesNotMatch(adobeBody, /screenX\[i\] = sx/);
  assert.match(preRender, /const ySorting = !!\(Layer\._ySorting && Layer\._ySorting\[entry\.layerId\]\)/);
  assert.match(preRender, /const writeSortKey = !!\(this\.renderQueueSortKey && source\.hasOrder\)/);
});

test('gpu pack reuses one pack context', () => {
  assert.match(preRender, /makePackContext\(q, opts, cap, this\._gpuPackCtx\)/);
});
