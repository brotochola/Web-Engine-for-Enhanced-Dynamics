// E-687, E-688: pre-render tells Pixi, in the keyed header's POSE word of a queue buffer, that no row of it has a z
// (PIXI_KEYED_POSE.FLAT: every z word +0) or a turn (UPRIGHT: every rotC 1, every rotS +0), so Pixi's pose commit skips
// the z scan (gpuPack.c pose_z_any) and the rotation compares (pose_block_diff, keyed_pose_diff) for them
// (src/render/batch/keyedPoses.js). Each writer of a pose word in the queue ors what it wrote into the frame's _poseSeen:
// the collect kernels (preRenderCollectWasm.test.js, pieceRootsCollectWasm.test.js), the JS collect and the children placed
// (childDrawnOnParent.test.js), the emit and the persist walk (preRenderEmitWasm.test.js, persistRuns.test.js,
// preRenderEmitPieceRoots.test.js). Here end to end on pre-render's real emit (preRenderEmit.wasm), full and persist
// frames: the word is exactly what the frame wrote says, and whenever it claims, the buffer's rows hold no z (or turn). And
// the rows the next collect into that buffer may leave unread for it (_collectFlatRows) are flat and upright.
import test from 'node:test';
import assert from 'node:assert/strict';

import { bootEmitWorker, oneAnimationMetadata } from '../helpers/preRenderEmitBoot.mjs';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Layer } from '../../src/core/layer.js';
import { PIXI_KEYED_HEADER, PIXI_KEYED_POSE } from '../../src/util/wasmMemoryMap.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';

const N = 48;
const FRAMES = 240;
const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);
const word = (v) => {
  F32[0] = v;
  return U32[0];
};
const ONE = 0x3f800000;

test('the POSE word says FLAT and UPRIGHT exactly when no pose written has a z or a turn, and the rows agree', async () => {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const { worker: w } = await bootEmitWorker(N, {
    keyed: true, maxItems: N, textureMetadata: oneAnimationMetadata(4),
    config: { debug: { checks: false }, preRender: { interpolation: false, packGpuSprites: 'pixi', sortSprites: 'pixi' } },
  });
  const rng = mulberry32(6870);
  const S = SpriteRenderer;
  for (let e = 0; e < N; e++) {
    Transform.active[e] = 1;
    Transform.x[e] = 10 * e;
    Transform.rotC[e] = 1;
    S.active[e] = 1;
    S.spritesheetId[e] = 1;
    S.animationState[e] = 0;
    S.loop[e] = 1;
    S.scaleX[e] = 1;
    S.scaleY[e] = 1;
    S.alpha[e] = 1;
    S.inheritTransformRotation[e] = 1;
    S.spriteRotC[e] = 1;
  }
  const inView = new Uint8Array(N).fill(1);
  const H = w._keyedHeader;
  const kinds = new Set();
  let persisted = 0;
  const persistFrame = w._persistFrameWasm.bind(w);
  w._persistFrameWasm = (...args) => {
    const others = persistFrame(...args);
    if (others >= 0) persisted++;
    return others;
  };
  // Frames where the word's turn came from own facings alone (the emit's or the persist walk's).
  let facingsAlone = 0;
  let flatFrames = 0;
  for (let f = 0; f < FRAMES; f++) {
    // Stretches of one writer each, every sprite on the floor and upright at the start of each: sprites lifted, turned
    // (the collect), given facings of their own (the emit or the persist walk), or in and out of view. Mostly quiet frames
    // (persist frames) between the changes.
    const stretch = (f >> 4) % 4;
    if ((f & 15) === 0) {
      Transform.z.fill(0);
      Transform.rotC.fill(1);
      Transform.rotS.fill(0);
      S.spriteRotC.fill(1);
      S.spriteRotS.fill(0);
      for (let e = 0; e < N; e++) {
        if (S.inheritTransformRotation[e]) continue;
        S.inheritTransformRotation[e] = 1;
        S.renderDirty[e] = 1;
        S.keyedDirty[e] = 1;
      }
    }
    if (rng() < 0.3) {
      const e = (rng() * N) | 0;
      if (stretch === 0) {
        Transform.z[e] = [0, -0, 5.5, 1e-30][(rng() * 4) | 0];
      } else if (stretch === 1) {
        const a = rng() < 0.4 ? 0 : 0.3;
        Transform.rotC[e] = Math.cos(a);
        Transform.rotS[e] = Math.sin(a);
      } else if (stretch === 2) {
        if (rng() < 0.5) {
          S.inheritTransformRotation[e] ^= 1;
          S.renderDirty[e] = 1;
          S.keyedDirty[e] = 1;
        } else {
          const a = rng() < 0.4 ? 0 : -0.7;
          S.spriteRotC[e] = Math.cos(a);
          S.spriteRotS[e] = Math.sin(a);
        }
      } else {
        // In and out of view, lifted and turned while out: in view again, both.
        inView[e] ^= 1;
        Transform.z[e] = 2;
        Transform.rotS[e] = 0.5;
      }
    }
    Atomics.store(H, PIXI_KEYED_HEADER.DRAWN, w.renderQueueFrame >>> 0);
    w.selectWriteBuffers();
    w._renderableCount = 0;
    w._bindCollectPoses();
    if (w._collectFlatRows > 0) flatFrames++;
    for (let r = 0; r < w._collectFlatRows; r++) {
      assert.deepEqual([word(w.renderQueueZ[r]), word(w.renderQueueRotC[r]), word(w.renderQueueRotS[r])], [0, ONE, 0], `frame ${f} row ${r}: known flat`);
    }
    for (let e = 0; e < N; e++) if (inView[e]) w.collectRenderable(0, e);
    w._collectSame = false;
    w.buildRenderQueue(1000 / 60);
    const buf = w._queueBuf;
    const n = w.renderQueueCount[0] | 0;
    // What the frame wrote: each drawn sprite's Transform z and turn (the collect), its own facing where it has one (the
    // emit or the persist walk).
    let aloft = false;
    let turned = false;
    let facing = false;
    for (let e = 0; e < N; e++) {
      if (!inView[e]) continue;
      if (word(Transform.z[e]) !== 0) aloft = true;
      if (word(Transform.rotC[e]) !== ONE || word(Transform.rotS[e]) !== 0) turned = true;
      if (!S.inheritTransformRotation[e] && (word(S.spriteRotC[e]) !== ONE || word(S.spriteRotS[e]) !== 0)) facing = true;
    }
    if (facing && !turned) facingsAlone++;
    turned ||= facing;
    const want = (aloft ? 0 : PIXI_KEYED_POSE.FLAT) | (turned ? 0 : PIXI_KEYED_POSE.UPRIGHT);
    const got = Atomics.load(H, PIXI_KEYED_HEADER.POSE0 + buf);
    assert.equal(got, want, `frame ${f}: the pose word`);
    kinds.add(got);
    // Whatever it claims, the rows hold.
    for (let r = 0; r < n; r++) {
      if (got & PIXI_KEYED_POSE.FLAT) assert.equal(word(w.renderQueueZ[r]), 0, `frame ${f} row ${r}: z`);
      if (got & PIXI_KEYED_POSE.UPRIGHT) {
        assert.equal(word(w.renderQueueRotC[r]), ONE, `frame ${f} row ${r}: rotC`);
        assert.equal(word(w.renderQueueRotS[r]), 0, `frame ${f} row ${r}: rotS`);
      }
    }
    w.renderQueueFrame++;
    w._queueBuf ^= 1;
  }
  assert.deepEqual([...kinds].sort(), [0, 1, 2, 3], 'every word met');
  assert.ok(persisted > FRAMES / 4, `persist frames among them (${persisted})`);
  assert.ok(flatFrames > 20 && flatFrames < FRAMES - 20, `frames whose buffer was known flat (${flatFrames})`);
  assert.ok(facingsAlone > 10, `frames turned by own facings alone (${facingsAlone})`);
  Layer.reset();
});
