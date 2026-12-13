// E-203: the GPU's copy of the decorations (src/render/decorationCopy.js) follows every way a game changes them, through
// the marks (src/core/decorationMarks.js): spawn, spawnMany, despawn, despawnMany, despawnAll, a slot used again, a move,
// every setter by pool id and on the facade; marks from several threads at once are each taken once; a frame without
// changes writes and sends nothing; the copy goes up by texture row, a run of rows at a time, made on the first send and
// released by destroy (and made again after it); the clock bases move rows to the newer base a share a frame.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationMarks, decorationMarkWords } from '../../src/core/decorationMarks.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { DECO_COPY_TEX_SLOTS, DECO_REBASE_SHARE, DecorationCopy } from '../../src/render/decorationCopy.js';
import { DECO_COPY, DECO_COPY_WORDS, DECO_SWAY_BASE_BIT, DECO_SWAY_REBASE_MS, decoSwayFacing } from '../../src/render/decorationGpuSway.js';
import { SWAY_IMPULSE, SWAY_LOOP, SWAY_OFF } from '../../src/util/decorationSway.js';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const D = DecorationComponent;

function fakeOps() {
  const ops = {
    made: 0,
    released: 0,
    sends: [],
    make(bits, width, rows) {
      ops.made++;
      return { width, rows, destroy: () => ops.released++ };
    },
    upload(source, bits, width, rows, y0, count) {
      ops.sends.push([y0, count]);
    },
  };
  return ops;
}

/** The row of slot i as the copy holds it, and its words checked against the columns. */
function assertRow(copy, i) {
  const at = i * DECO_COPY_WORDS;
  if (D.active[i] === 0) {
    for (let k = 0; k < DECO_COPY_WORDS; k++) assert.equal(copy.u[at + k], 0, `slot ${i} not live: empty row`);
    return;
  }
  assert.equal(copy.f[at + DECO_COPY.X], Math.fround(D.x[i] + D.offsetX[i]), `x of ${i}`);
  assert.equal(copy.f[at + DECO_COPY.Y], Math.fround(D.y[i] + D.offsetY[i]), `y of ${i}`);
  assert.equal(copy.f[at + DECO_COPY.C], D.baseRotC[i], `c of ${i}`);
  assert.equal(copy.f[at + DECO_COPY.S], D.baseRotS[i], `s of ${i}`);
  assert.equal(copy.f[at + DECO_COPY.AMP], D.swayAmplitude[i], `amplitude of ${i}`);
  assert.equal(copy.u[at + DECO_COPY.FLAGS] & 3, D.sway[i], `mode of ${i}`);
}

test('every change a game makes marks its slot, and the copy follows', () => {
  buildPoolScene({ decorations: 3000, world: [8000, 6000] });
  const copy = new DecorationCopy(3000, null);
  copy.takeMarks(1000);
  const taken = () => {
    copy.takeMarks(1000);
    return Array.from(copy.changed.subarray(0, copy.changedCount)).sort((a, b) => a - b);
  };
  assert.deepEqual(taken(), [], 'nothing changed');
  const a = Decoration.spawn({ x: 100, y: 200, sway: true, swayAmplitude: 0.1, swayFrequency: 2 });
  const out = new Int32Array(64);
  const many = DecorationPool.spawnMany({ x: [10, 20, 30], y: [5, 6, 7], out });
  assert.equal(many, 3);
  assert.deepEqual(taken(), [a, out[0], out[1], out[2]].sort((x, y) => x - y), 'spawn and spawnMany');
  for (const i of [a, out[0], out[1], out[2]]) assertRow(copy, i);

  const setters = [
    (i) => Decoration.setPosition(i, 300, 400), (i) => Decoration.setX(i, 1), (i) => Decoration.setY(i, 2),
    (i) => Decoration.setScaleX(i, 2), (i) => Decoration.setScaleY(i, 2), (i) => Decoration.setScale(i, 3),
    (i) => Decoration.setAlpha(i, 0.5), (i) => Decoration.setTint(i, 0xff0000), (i) => Decoration.setAnchorX(i, 0.2),
    (i) => Decoration.setAnchorY(i, 0.3), (i) => Decoration.setInnerZ(i, 3), (i) => Decoration.setFaceNormal(i, 0, 1, 0),
    (i) => Decoration.setFaceHeight(i, 12), (i) => Decoration.setTextureId(i, 0), (i) => Decoration.setOffsetX(i, 4),
    (i) => Decoration.setOffsetY(i, 5), (i) => Decoration.setSortOffsetY(i, 6), (i) => Decoration.setSkew(i, 0, 0),
    (i) => Decoration.setSway(i, false), (i) => Decoration.setSwayAmplitude(i, 0.2), (i) => Decoration.setSwayFrequency(i, 3),
    (i) => Decoration.impulseSway(i, 0.3, 1), (i) => Decoration.setRotation(i, 0.5), (i) => Decoration.setBaseRotation(i, 0.6),
    (i) => Decoration.setBaseRotCS(i, 0, 1), (i) => Decoration.setLocalPosition(i, 1, 1),
    (i) => { Decoration.get(i).alpha = 0.25; }, (i) => { Decoration.get(i).tint = 0x00ff00; },
    (i) => { Decoration.get(i).x = 50; }, (i) => { Decoration.get(i).scaleX = 1.5; }, (i) => { Decoration.get(i).rotation = 1; },
    (i) => { Decoration.get(i).sway = true; }, (i) => { Decoration.get(i).swayAmplitude = 0.05; },
    (i) => { Decoration.get(i).sortOffsetY = 2; }, (i) => Decoration.get(i).setSkew(0.1, 0), (i) => Decoration.get(i).setFaceNormal(1, 0, 0),
  ];
  for (const [k, set] of setters.entries()) {
    set(out[1]);
    assert.deepEqual(taken(), [out[1]], `setter ${k}: ${set}`);
    assertRow(copy, out[1]);
  }

  Decoration.despawn(out[0]);
  assert.deepEqual(taken(), [out[0]], 'despawn');
  assertRow(copy, out[0]);
  const again = Decoration.spawn({ x: 1, y: 1 });
  assert.equal(again, out[0], 'the slot is used again');
  assert.deepEqual(taken(), [again]);
  assertRow(copy, again);
  assert.equal(Decoration.despawnMany([out[1], out[2]]), 2);
  assert.deepEqual(taken(), [out[1], out[2]].sort((x, y) => x - y), 'despawnMany');
  Decoration.despawnAll();
  assert.equal(taken().length, 3000, 'despawnAll marks every slot');
  for (let i = 0; i < 3000; i++) assertRow(copy, i);
  assert.deepEqual(taken(), []);
});

test('an impulse starts on the sim clock; its row counts from the copy\'s base', () => {
  buildPoolScene({ decorations: 64 });
  const copy = new DecorationCopy(64, null);
  copy.takeMarks(5000);
  const i = Decoration.spawn({ x: 1, y: 1 });
  Decoration.impulseSway(i, 0.3, 1);
  assert.equal(D.sway[i], SWAY_IMPULSE);
  copy.takeMarks(5000);
  assert.equal(copy.f[i * DECO_COPY_WORDS + DECO_COPY.PHASE], D.swayStart[i] - 5000);
});

test('marks from several threads are each taken once', async () => {
  const n = 1 << 16;
  const buffer = new SharedArrayBuffer(decorationMarkWords(n) * 4);
  DecorationMarks.bind(buffer, n);
  const url = new URL('../../src/core/decorationMarks.js', import.meta.url).href;
  const code = `
    const { workerData, parentPort } = require('node:worker_threads');
    import(workerData.url).then(({ DecorationMarks }) => {
      DecorationMarks.bind(workerData.buffer, workerData.n);
      for (let i = workerData.k; i < workerData.n; i += 4) DecorationMarks.mark(i);
      parentPort.postMessage(1);
    });`;
  const seen = new Uint8Array(n);
  const out = new Uint32Array(n);
  const workers = [0, 1, 2, 3].map((k) => new Worker(code, { eval: true, workerData: { url, buffer, n, k } }));
  const done = Promise.all(workers.map((w) => new Promise((r) => w.once('message', r))));
  let finished = false;
  done.then(() => { finished = true; });
  const takeAll = () => {
    const c = DecorationMarks.take(out);
    for (let j = 0; j < c; j++) {
      assert.equal(seen[out[j]], 0, `slot ${out[j]} taken twice`);
      seen[out[j]] = 1;
    }
  };
  while (!finished) {
    takeAll();
    await new Promise((r) => setImmediate(r));
  }
  takeAll();
  await Promise.all(workers.map((w) => w.terminate()));
  assert.equal(seen.reduce((s, v) => s + v, 0), n, 'every mark taken');
  DecorationMarks.markAll();
  assert.equal(DecorationMarks.take(out), n, 'markAll marks every slot, none past the pool');
  DecorationMarks.reset();
});

test('the copy goes up by texture row, in runs, made on the first send and made again after destroy', () => {
  const slots = DECO_COPY_TEX_SLOTS * 6;
  buildPoolScene({ decorations: slots, world: [8000, 6000] });
  const ops = fakeOps();
  const copy = new DecorationCopy(slots, ops);
  copy.takeMarks(0);
  copy.upload();
  assert.equal(ops.made, 1, 'made with every row');
  assert.deepEqual(ops.sends, []);
  copy.upload();
  assert.deepEqual(ops.sends, [], 'a frame without changes sends nothing');
  for (const i of [5, DECO_COPY_TEX_SLOTS + 7, DECO_COPY_TEX_SLOTS * 4 + 1]) copy.writeRow(i);
  copy.upload();
  assert.deepEqual(ops.sends, [[0, 2], [4, 1]], 'rows 0 and 1 in one run, row 4 alone');
  copy.destroy();
  assert.equal(ops.released, 1, 'destroy releases the GPU copy');
  copy.upload();
  assert.equal(ops.made, 2, 'and the next send makes it again');
  copy.destroy();
  assert.equal(ops.released, 2);

  // WebGPU: a storage buffer, its written rows' byte ranges.
  const gpu = { made: 0, released: 0, writes: [] };
  gpu.makeBuffer = () => {
    gpu.made++;
    return { destroy: () => gpu.released++ };
  };
  gpu.writeRange = (source, bits, byteOffset, bytes) => gpu.writes.push([byteOffset, bytes]);
  const onGpu = new DecorationCopy(slots, gpu);
  onGpu.upload();
  onGpu.writeRow(DECO_COPY_TEX_SLOTS * 2 + 3);
  onGpu.upload();
  const rowBytes = DECO_COPY_TEX_SLOTS * DECO_COPY_WORDS * 4;
  assert.deepEqual(gpu.writes, [[2 * rowBytes, rowBytes]]);
  onGpu.destroy();
  assert.deepEqual([gpu.made, gpu.released], [1, 1]);
});

test('past the rebase period the rows move to the newer clock base, a share a frame, and draw the same meanwhile', () => {
  const slots = DECO_REBASE_SHARE * 2 + 100;
  buildPoolScene({ decorations: slots, world: [8000, 6000] });
  DecorationPool.spawnMany({ count: slots, x: { min: 0, max: 8000 }, y: { min: 0, max: 6000 }, sway: true, swayAmplitude: 0.05, swayFrequency: 2 });
  const copy = new DecorationCopy(slots, null);
  copy.takeMarks(1000);
  const facing = (i, out) => decoSwayFacing(copy.f, copy.u, i * DECO_COPY_WORDS, copy.clocks[0], copy.clocks[1], out);
  const now = 1000 + DECO_SWAY_REBASE_MS + 0.5;
  copy.takeMarks(now);
  const moved = (i) => (copy.u[i * DECO_COPY_WORDS + DECO_COPY.FLAGS] & DECO_SWAY_BASE_BIT) !== 0;
  assert.ok(moved(0) && !moved(DECO_REBASE_SHARE), 'one share moved in the first frame');
  const a = [0, 0];
  const b = [0, 0];
  facing(DECO_REBASE_SHARE - 1, a);
  facing(DECO_REBASE_SHARE, b);
  const want = (i) => Math.sin(now * Math.fround(0.004) + i * 0.1) * 0.05;
  assert.ok(Math.abs(a[1] - Math.fround(want(DECO_REBASE_SHARE - 1))) < 1e-4, 'a moved row');
  assert.ok(Math.abs(b[1] - Math.fround(want(DECO_REBASE_SHARE))) < 1e-4, 'a row still on the old base');
  copy.takeMarks(now + 16);
  copy.takeMarks(now + 32);
  for (let i = 0; i < slots; i++) assert.ok(moved(i), `slot ${i} moved within three frames`);
  assert.equal(D.sway[0], SWAY_LOOP);
  assert.notEqual(SWAY_OFF, SWAY_LOOP);
});
