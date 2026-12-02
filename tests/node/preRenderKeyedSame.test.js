// DX-ONEPATH: pre-render tells Pixi, in the keyed header's SAME word of a queue buffer, the queue frame two before the one
// it just wrote there when the buffer holds exactly what it held then (a persist hit of sprites alone, no sprite's frame
// moved, nothing marked or flagged, every word the collect and the persist walk wrote the one there), else 0. Pixi then
// keeps its keyed frame whole (instancedSpriteBatch.js). Checked on pre-render's real emit (preRenderEmit.wasm): over
// quiet stretches and changes of every kind (a statics change, a flag with no row of its own, a sprite leaving or
// entering, two swapping rows, an animation, a sort key), whenever SAME names a frame, every column the keyed pack and
// the draw read is, word for word, what that frame wrote; and quiet frames do get it. Pixi's DRAWN as it moves: the frame
// before, one further back (a queue frame skipped), or 0 (it asks for every row: never answered by a SAME).
import test from 'node:test';
import assert from 'node:assert/strict';

import { bootEmitWorker, oneAnimationMetadata } from '../helpers/preRenderEmitBoot.mjs';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Layer } from '../../src/core/layer.js';
import { PIXI_KEYED_HEADER } from '../../src/util/wasmMemoryMap.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';

const N = 48;
const FRAMES = 300;

test('DX-ONEPATH: SAME names the frame two before only when the buffer holds exactly what that frame wrote', async () => {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const { worker: w } = await bootEmitWorker(N, {
    keyed: true, maxItems: N, textureMetadata: oneAnimationMetadata(4),
    config: { debug: { checks: false }, preRender: { interpolation: false, packGpuSprites: 'pixi', sortSprites: 'pixi' } },
  });
  w._keyedComplete.fill(0);
  w._keyedAllMarked = false;
  const rng = mulberry32(4242);
  const S = SpriteRenderer;
  for (let e = 0; e < N; e++) {
    Transform.active[e] = 1;
    Transform.x[e] = 10 * e;
    Transform.rotC[e] = 1;
    S.active[e] = 1;
    S.spritesheetId[e] = 1;
    S.animationState[e] = 0;
    S.animationSpeed[e] = 0.05;
    S.loop[e] = 1;
    S.isAnimated[e] = 0;
    S.scaleX[e] = 1;
    S.scaleY[e] = 1;
    S.alpha[e] = 1;
    // As a spawn leaves it (gameObject.js): the Transform's rotation. A sprite with its own facing (DirectionalSprite) has
    // its rotation written over the collect's, which pre-render does not compare: no SAME while one is in view.
    S.inheritTransformRotation[e] = 1;
  }
  const inView = new Uint8Array(N).fill(1);
  const H = w._keyedHeader;
  const snaps = [];
  let sames = 0;
  let asked = 0;
  let drawn = 0;
  const columns = () => [w.renderQueueX, w.renderQueueY, w.renderQueueRotC, w.renderQueueRotS, w.renderQueueKey,
    w.renderQueueType, w.renderQueueTextureId, w.renderQueueAlpha, w.renderQueueScaleX, w.renderQueueTint,
    w.renderQueueSortKey, w.renderQueueAnimWord].filter((c) => c && c.length > 0);
  for (let f = 0; f < FRAMES; f++) {
    // Quiet stretches between busy ones.
    const busy = (f >> 4) % 3 === 1;
    if (busy || rng() < 0.03) {
      const e = (rng() * N) | 0;
      const what = rng();
      if (what < 0.3) {
        S.alpha[e] = Math.fround(rng());
        S.renderDirty[e] = 1;
        S.keyedDirty[e] = 1;
      } else if (what < 0.45) {
        S.keyedDirty[e] = 1;
      } else if (what < 0.65) {
        inView[e] ^= 1;
      } else if (what < 0.8) {
        S.isAnimated[e] ^= 1;
        S.renderDirty[e] = 1;
      } else {
        const g = (rng() * N) | 0;
        const t = inView[e];
        inView[e] = inView[g];
        inView[g] = t;
      }
    }
    // What Pixi drew last: mostly the frame before; sometimes one further back (it skipped a queue frame); sometimes 0
    // (DX-ONEPATH step 2: it kept a frame it could not draw keyed and asks for every row, which no SAME may answer).
    const pick = rng();
    const drawnNow = pick < 0.08 ? 0 : pick < 0.16 && drawn > 1 ? drawn - 1 : drawn;
    Atomics.store(H, PIXI_KEYED_HEADER.DRAWN, drawnNow >>> 0);
    const frame = (w.renderQueueFrame + 1) >>> 0;
    w.selectWriteBuffers();
    w._renderableCount = 0;
    w._bindCollectPoses();
    for (let e = 0; e < N; e++) if (inView[e]) w.collectRenderable(0, e);
    // The JS collect writes the same poses every frame (no sprite moves here): the collect kernel's compare, which a frame
    // through it sets, is preRenderCollectWasm.test.js's.
    w._collectSame = w._collectPx === w.renderQueueX;
    w.buildRenderQueue(1000 / 60);
    const buf = w._queueBuf;
    const n = w.renderQueueCount[0] | 0;
    snaps[frame] = [n, ...columns().map((c) => Buffer.from(c.buffer, c.byteOffset, n * c.BYTES_PER_ELEMENT).toString('base64'))].join('|');
    const same = Atomics.load(H, PIXI_KEYED_HEADER.SAME0 + buf) >>> 0;
    if (drawnNow === 0) {
      asked++;
      assert.equal(same, 0, `frame ${frame}: every row asked for, every row marked: no SAME`);
      assert.equal(Atomics.load(H, PIXI_KEYED_HEADER.SINCE0 + buf), 0, `frame ${frame}: marks from no frame`);
    }
    if (same !== 0) {
      sames++;
      assert.equal(same, frame - 2, `frame ${frame}: SAME names the frame two before`);
      assert.equal(snaps[frame], snaps[frame - 2], `frame ${frame}: the buffer holds what frame ${frame - 2} wrote`);
    }
    w.renderQueueFrame++;
    w._queueBuf ^= 1;
    drawn = frame;
  }
  assert.ok(sames > FRAMES / 5, `quiet frames are said to be the same (${sames})`);
  assert.ok(asked > 5, `frames that asked for every row (${asked})`);
  Layer.reset();
});
