// N-722: the keyed header's POSE word (E-687, E-688) at the edges of the words it is or-ed from. Each writer keeps the z
// and turn words it writes in fewer registers since N-722 (the collect kernel narrows four rows' words into one vector and
// packs a row's into one 64-bit word, the emit and the persist walks pack theirs, the persist walk's high half carries the
// own facing where it writes no z, the JS reads the float32 bits back): the word must say exactly what it said before,
// whichever bits a z or a turn holds. End to end on pre-render's real emit (preRenderEmit.wasm), full and persist frames:
// a sprite's z and turn through the JS collect (collectRenderable, _notePose), its own facing through the emit and the
// persist walk. The collect kernel's edges: preRenderCollectWasm.test.js; the children placed: childDrawnOnParent.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';

import { bootEmitWorker, oneAnimationMetadata } from '../helpers/preRenderEmitBoot.mjs';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Layer } from '../../src/core/layer.js';
import { PIXI_KEYED_HEADER, PIXI_KEYED_POSE } from '../../src/util/wasmMemoryMap.js';

const N = 40;
const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);
const word = (v) => {
  F32[0] = v;
  return U32[0];
};
const of = (bits) => {
  U32[0] = bits;
  return F32[0];
};
const ONE = 0x3f800000;
// The rotS the collect writes (_displayPose's `|| 0`, preRenderCollect.c or0): -0 and NaN as +0.
const or0 = (s) => (s === 0 || s !== s ? 0 : s);

// z: -0, the least denormal, denormals with bits in one 16-bit half alone, the largest, 2 and -2, the infinities, NaN, 1, +0.
const Z_EDGES = [-0, of(0x00000001), of(0x00008000), of(0x00010000), of(0x007fffff), 2, -2, Infinity, -Infinity, NaN, 1, 0];
// Turns (rotC, rotS): a rotS of -0 or NaN, a rotC a bit off 1 (its lowest bit, a bit of its high half), a quarter, NaN, a
// rotS of the least denormal, of a high-half bit, of a negative denormal, the half turn with -0 and +0, the quarter turn
// from -0, and (1, +0).
const TURN_EDGES = [
  [1, -0], [1, NaN], [of(0x3f800001), 0], [of(0x3f810000), 0], [0.25, 0], [NaN, 0], [1, of(0x00000001)],
  [1, of(0x00010000)], [1, of(0x80000001)], [-1, -0], [-1, 0], [-0, 1], [1, 0],
];
// Frames a value stays: the frame it is set (a full emit where the sprite is dirty) and quiet ones (persist frames).
const STRETCH = 5;

test('N-722: the POSE word at the edges of its words, every pose writer of the emit\'s frame', async () => {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const { worker: w } = await bootEmitWorker(N, {
    keyed: true, maxItems: N, textureMetadata: oneAnimationMetadata(4),
    config: { debug: { checks: false }, preRender: { interpolation: false, packGpuSprites: 'pixi', sortSprites: 'pixi' } },
  });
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
  const H = w._keyedHeader;
  let persisted = 0;
  const persistFrame = w._persistFrameWasm.bind(w);
  w._persistFrameWasm = (...args) => {
    const others = persistFrame(...args);
    if (others >= 0) persisted++;
    return others;
  };
  // Every value of each writer for a stretch: a Transform z (the JS collect), a Transform turn (the JS collect), an own
  // facing (the emit, then the persist walk).
  const plan = [
    ...Z_EDGES.map((z) => ({ kind: 'z', z })),
    ...TURN_EDGES.map(([c, s]) => ({ kind: 'turn', c, s })),
    ...TURN_EDGES.map(([c, s]) => ({ kind: 'facing', c, s })),
  ];
  const kinds = new Set();
  let f = 0;
  for (let p = 0; p < plan.length; p++) {
    const step = plan[p];
    const e = (p * 7) % N;
    const label = `${step.kind} ${step.kind === 'z' ? Object.is(step.z, -0) ? '-0' : step.z : `(${Object.is(step.c, -0) ? '-0' : step.c}, ${Object.is(step.s, -0) ? '-0' : step.s})`}`;
    // Every sprite upright on the floor, drawn with the transform's facing, then the step's one value.
    Transform.z.fill(0);
    Transform.rotC.fill(1);
    Transform.rotS.fill(0);
    S.spriteRotC.fill(1);
    S.spriteRotS.fill(0);
    for (let k = 0; k < N; k++) {
      if (S.inheritTransformRotation[k]) continue;
      S.inheritTransformRotation[k] = 1;
      S.renderDirty[k] = 1;
      S.keyedDirty[k] = 1;
    }
    if (step.kind === 'z') Transform.z[e] = step.z;
    else if (step.kind === 'turn') {
      Transform.rotC[e] = step.c;
      Transform.rotS[e] = step.s;
    } else {
      S.inheritTransformRotation[e] = 0;
      S.spriteRotC[e] = step.c;
      S.spriteRotS[e] = step.s;
      S.renderDirty[e] = 1;
      S.keyedDirty[e] = 1;
    }
    // What the frame writes: the z as it is, the turn with its rotS as the collect writes it, the own facing as it is.
    const zWord = word(Transform.z[e]);
    const turnWord = step.kind === 'facing'
      ? (word(S.spriteRotC[e]) ^ ONE) | word(S.spriteRotS[e])
      : (word(Transform.rotC[e]) ^ ONE) | word(or0(Transform.rotS[e]));
    const want = (zWord !== 0 ? 0 : PIXI_KEYED_POSE.FLAT) | (turnWord !== 0 ? 0 : PIXI_KEYED_POSE.UPRIGHT);
    for (let s = 0; s < STRETCH; s++, f++) {
      Atomics.store(H, PIXI_KEYED_HEADER.DRAWN, w.renderQueueFrame >>> 0);
      w.selectWriteBuffers();
      w._renderableCount = 0;
      w._bindCollectPoses();
      for (let k = 0; k < N; k++) w.collectRenderable(0, k);
      w._collectSame = false;
      w.buildRenderQueue(1000 / 60);
      const buf = w._queueBuf;
      const n = w.renderQueueCount[0] | 0;
      assert.equal(n, N, `${label}, frame ${s}: every sprite drawn`);
      const got = Atomics.load(H, PIXI_KEYED_HEADER.POSE0 + buf);
      assert.equal(got, want, `${label}, frame ${s}: the pose word`);
      kinds.add(got);
      // The value reached its row (the sprites' rows in the order collected) as the word was worked out from, and whatever
      // the word claims, the rows hold.
      const r = e;
      assert.equal(word(w.renderQueueZ[r]), zWord, `${label}, frame ${s}: its z word`);
      assert.equal((word(w.renderQueueRotC[r]) ^ ONE) | word(w.renderQueueRotS[r]), turnWord, `${label}, frame ${s}: its turn`);
      for (let q = 0; q < n; q++) {
        if (got & PIXI_KEYED_POSE.FLAT) assert.equal(word(w.renderQueueZ[q]), 0, `${label}, frame ${s} row ${q}: z`);
        if (got & PIXI_KEYED_POSE.UPRIGHT) {
          assert.equal(word(w.renderQueueRotC[q]), ONE, `${label}, frame ${s} row ${q}: rotC`);
          assert.equal(word(w.renderQueueRotS[q]), 0, `${label}, frame ${s} row ${q}: rotS`);
        }
      }
      w.renderQueueFrame++;
      w._queueBuf ^= 1;
    }
  }
  assert.deepEqual([...kinds].sort(), [1, 2, 3], 'flat alone, upright alone, both');
  assert.ok(persisted > f / 2, `persist frames among them (${persisted} of ${f})`);
  Layer.reset();
});
