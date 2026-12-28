// E-203: the GPU's copy of the decorations (src/render/decorationCopy.js) follows every way a game changes them, through
// the marks (src/core/decorationMarks.js): spawn, spawnMany, despawn, despawnMany, despawnAll, a slot used again, a move,
// every setter by pool id and on the facade; marks from several threads at once are each taken once; a frame without
// changes writes and sends nothing; the copy goes up by texture row, a run of rows at a time, made on the first send and
// released by destroy (and made again after it); the clock bases move rows to the newer base a share a frame.
// DX-GPUDECO: the attach and parents regions each start on a texture row of their own, and the header names them; an
// attached slot's row holds its local place and its flags, its attach texel its parent + 1 and its offset; writeParent
// writes only what changed and the parents rows go up as spans (WebGL uploadSpan, WebGPU one range a run of rows).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationMarks, decorationMarkWords } from '../../src/core/decorationMarks.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import {
  DECO_COPY_ROW_BYTES, DECO_COPY_TEX_SLOTS, DECO_COPY_TEX_WIDTH, DECO_REBASE_SHARE, DecorationCopy, assertDecorationCopyFits,
  decorationCopyTexRows,
} from '../../src/render/decorationCopy.js';
import {
  DECO_ATTACH, DECO_ATTACHED, DECO_COPY, DECO_COPY_WORDS, DECO_HEAD, DECO_INHERIT, DECO_PARENT, DECO_RUN_COUNT_SHIFT,
  DECO_SWAY_BASE_BIT, DECO_SWAY_REBASE_MS, decoSwayFacing,
} from '../../src/render/decorationGpuSway.js';
import { SWAY_IMPULSE, SWAY_LOOP, SWAY_OFF } from '../../src/util/decorationSway.js';
import { seededRandom } from '../../src/util/utils.js';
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
    spans: [],
    uploadSpan(source, bits, width, rows, y, x0, texels) {
      ops.spans.push([y, x0, texels]);
    },
  };
  return ops;
}

/** A WebGPU device's side of the copy: a storage buffer and the byte ranges written to it. */
function fakeGpu() {
  const gpu = { made: 0, released: 0, writes: [] };
  gpu.makeBuffer = () => {
    gpu.made++;
    return { destroy: () => gpu.released++ };
  };
  gpu.writeRange = (source, bits, byteOffset, bytes) => gpu.writes.push([byteOffset, bytes]);
  return gpu;
}

/** The row of slot i as the copy holds it, and its words checked against the columns. */
function assertRow(copy, i) {
  const at = copy.rowAt(i);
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
  const copy = new DecorationCopy(3000);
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
    (i) => Decoration.setAnchorX(i, 0.2),
    (i) => Decoration.setAnchorY(i, 0.3), (i) => Decoration.setInnerZ(i, 3), (i) => Decoration.setFaceNormal(i, 0, 1, 0),
    (i) => Decoration.setFaceHeight(i, 12), (i) => Decoration.setTextureId(i, 1), (i) => Decoration.setOffsetX(i, 4),
    (i) => Decoration.setOffsetY(i, 5), (i) => Decoration.setSortOffsetY(i, 6), (i) => Decoration.setSkew(i, 0, 0),
    (i) => Decoration.setSway(i, false), (i) => Decoration.setSwayAmplitude(i, 0.2), (i) => Decoration.setSwayFrequency(i, 3),
    (i) => Decoration.impulseSway(i, 0.3, 1), (i) => Decoration.setRotation(i, 0.5), (i) => Decoration.setBaseRotation(i, 0.6),
    (i) => Decoration.setBaseRotCS(i, 0, 1), (i) => Decoration.setLocalPosition(i, 1, 1),
    (i) => { Decoration.get(i).x = 50; }, (i) => { Decoration.get(i).scaleX = 1.5; }, (i) => { Decoration.get(i).rotation = 1; },
    (i) => { Decoration.get(i).sway = true; }, (i) => { Decoration.get(i).swayAmplitude = 0.05; },
    (i) => { Decoration.get(i).sortOffsetY = 2; }, (i) => Decoration.get(i).setSkew(0.1, 0), (i) => Decoration.get(i).setFaceNormal(1, 0, 0),
  ];
  for (const [k, set] of setters.entries()) {
    set(out[1]);
    assert.deepEqual(taken(), [out[1]], `setter ${k}: ${set}`);
    assertRow(copy, out[1]);
  }
  // DX-GPUDECO: an alpha or a tint alone marks the slot's tint word (DecorationMarks.takeTints), not its row; the value
  // the column holds already marks nothing.
  const tints = new Uint32Array(3000);
  const tinted = () => Array.from(tints.subarray(0, DecorationMarks.takeTints(tints)));
  const tintSetters = [
    (i) => Decoration.setAlpha(i, 0.5), (i) => Decoration.setTint(i, 0xff0000),
    (i) => { Decoration.get(i).alpha = 0.25; }, (i) => { Decoration.get(i).tint = 0x00ff00; },
  ];
  tinted();
  for (const [k, set] of tintSetters.entries()) {
    set(out[1]);
    assert.deepEqual(taken(), [], `tint setter ${k}: no row`);
    assert.deepEqual(tinted(), [out[1]], `tint setter ${k}: its tint word`);
    set(out[1]);
    assert.deepEqual(tinted(), [], `tint setter ${k} again, the same value: nothing`);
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
  const copy = new DecorationCopy(64);
  copy.takeMarks(5000);
  const i = Decoration.spawn({ x: 1, y: 1 });
  Decoration.impulseSway(i, 0.3, 1);
  assert.equal(D.sway[i], SWAY_IMPULSE);
  copy.takeMarks(5000);
  assert.equal(copy.f[copy.rowAt(i) + DECO_COPY.PHASE], D.swayStart[i] - 5000);
});

test('a frame\'s marks come out once each, in the slots\' order, the tints\' apart', () => {
  const n = 5003; // the last word of both levels in part
  DecorationMarks.bind(new SharedArrayBuffer(decorationMarkWords(n) * 4), n);
  try {
    const rng = seededRandom(3, 'marks');
    const out = new Uint32Array(n);
    const some = (count) => new Set(Array.from({ length: count }, () => Math.floor(rng() * n)));
    const run = (from, count) => new Set(Array.from({ length: count }, (_, k) => from + k)); // whole words
    const inOrder = (set) => [...set].sort((a, b) => a - b);
    const taken = (count) => Array.from(out.subarray(0, count));
    const none = new Set();
    for (const [marks, tints] of [[some(1), none], [none, some(1)], [some(40), some(9)], [run(4960, 43), run(0, 64)], [some(4000), some(700)], [none, none]]) {
      for (const i of marks) DecorationMarks.mark(i);
      for (const i of tints) DecorationMarks.markTint(i);
      assert.deepEqual(taken(DecorationMarks.take(out)), inOrder(marks));
      assert.deepEqual(taken(DecorationMarks.takeTints(out)), inOrder(tints));
    }
  } finally {
    DecorationMarks.reset();
  }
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
  const copy = new DecorationCopy(slots, 0, ops);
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
  const gpu = fakeGpu();
  const onGpu = new DecorationCopy(slots, 0, gpu);
  onGpu.upload();
  onGpu.writeRow(DECO_COPY_TEX_SLOTS * 2 + 3);
  onGpu.upload();
  const rowBytes = DECO_COPY_TEX_SLOTS * DECO_COPY_WORDS * 4;
  assert.equal(rowBytes, DECO_COPY_ROW_BYTES);
  assert.deepEqual(gpu.writes, [[2 * rowBytes, rowBytes]]);
  onGpu.destroy();
  assert.deepEqual([gpu.made, gpu.released], [1, 1]);
});

test('DX-GPUDECO: the attach and parents regions each start on a texture row, and the header names them', () => {
  // 3 000 slots: the header and slot rows 3 (3 001 rows of 1 024), the attach region 2 (3 000 texels of 2 048), the
  // parents region 5 (5 000 entities, 10 000 texels).
  assert.equal(decorationCopyTexRows(3000, 5000), 10);
  assert.equal(decorationCopyTexRows(0, 0), 1, 'the header alone');
  assert.equal(decorationCopyTexRows(1023, 1024), 1 + 1 + 1);
  assert.equal(decorationCopyTexRows(1024, 1025), 2 + 1 + 2);
  const copy = new DecorationCopy(3000, 5000);
  assert.equal(copy.texRows, 10);
  assert.equal(copy.u.length, 10 * DECO_COPY_TEX_WIDTH * 4);
  assert.equal(copy.u[DECO_HEAD.ATTACH_AT], 3 * DECO_COPY_TEX_WIDTH, 'the attach region after the slot rows');
  assert.equal(copy.u[DECO_HEAD.PARENTS_AT], 5 * DECO_COPY_TEX_WIDTH, 'the parents region after the attach rows');
  assert.equal(copy.attachWordAt(7), (3 * DECO_COPY_TEX_WIDTH + 7) * 4);
  assert.equal(copy.parentWordAt(7), (5 * DECO_COPY_TEX_WIDTH + 14) * 4);
  // The header's clocks and fade leave the region words as they are.
  copy.takeMarks(1234, 0.5);
  assert.equal(copy.u[DECO_HEAD.ATTACH_AT], 3 * DECO_COPY_TEX_WIDTH);
  assert.equal(copy.u[DECO_HEAD.PARENTS_AT], 5 * DECO_COPY_TEX_WIDTH);
  assert.equal(copy.f[DECO_HEAD.FADE], 0.5);

  assert.doesNotThrow(() => assertDecorationCopyFits(10, 16384));
  assert.doesNotThrow(() => assertDecorationCopyFits(2048, 2048));
  assert.throws(() => assertDecorationCopyFits(10, 8), /needs 10 texture rows of 2048 texels.*holds 8/);
  assert.throws(() => assertDecorationCopyFits(1, 1024), /holds 1024/, 'narrower than a texture row');
  // WebGPU: a storage buffer's binding size in texture rows.
  assert.throws(() => assertDecorationCopyFits(10, (9 * DECO_COPY_ROW_BYTES) / DECO_COPY_ROW_BYTES), /holds 9/);
});

test('DX-GPUDECO: an attached slot holds its local place and flags, its attach texel its parent and offset', () => {
  buildPoolScene({ decorations: 64, entities: 16, maxAttached: 4 });
  const ops = fakeOps();
  const copy = new DecorationCopy(64, 16, ops);
  copy.takeMarks(1000);
  copy.upload();
  const a = Decoration.spawn({ parent: 3, localX: 5.5, localY: -6, offsetX: 1.5, offsetY: -2, rotation: 0.3, sway: true, swayAmplitude: 0.1 });
  const b = Decoration.spawn({ parent: 7, localX: 1, localY: 2, inheritParentRotation: false });
  const w = Decoration.spawn({ x: 100, y: 200, offsetX: 3, offsetY: 4 });
  copy.takeMarks(1016);
  const flags = (i) => copy.u[copy.rowAt(i) + DECO_COPY.FLAGS];
  const texel = (i) => Array.from(copy.u.subarray(copy.attachWordAt(i), copy.attachWordAt(i) + 4));
  assert.equal(copy.f[copy.rowAt(a) + DECO_COPY.X], 5.5, 'local x');
  assert.equal(copy.f[copy.rowAt(a) + DECO_COPY.Y], -6, 'local y');
  assert.equal(copy.f[copy.rowAt(a) + DECO_COPY.C], D.baseRotC[a]);
  assert.equal(copy.f[copy.rowAt(a) + DECO_COPY.S], D.baseRotS[a]);
  assert.equal(flags(a) & 3, SWAY_LOOP, 'its sway as a world slot\'s');
  assert.equal(flags(a) & (DECO_ATTACHED | DECO_INHERIT), DECO_ATTACHED | DECO_INHERIT);
  assert.equal(copy.u[copy.attachWordAt(a) + DECO_ATTACH.PARENT], 4, 'parent + 1');
  assert.equal(copy.f[copy.attachWordAt(a) + DECO_ATTACH.OFFSET_X], 1.5);
  assert.equal(copy.f[copy.attachWordAt(a) + DECO_ATTACH.OFFSET_Y], -2);
  assert.equal(copy.u[copy.attachWordAt(a) + 3], 0);
  assert.equal(flags(b) & (DECO_ATTACHED | DECO_INHERIT), DECO_ATTACHED, 'unturned: no DECO_INHERIT');
  assert.equal(copy.u[copy.attachWordAt(b) + DECO_ATTACH.PARENT], 8);
  assert.equal(flags(w) & (DECO_ATTACHED | DECO_INHERIT), 0, 'a world slot');
  assert.equal(copy.f[copy.rowAt(w) + DECO_COPY.X], 103, 'drawn where it is, offset included');
  assert.deepEqual(texel(w), [0, 0, 0, 0]);

  // The slot rows (texture row 0) and the attach row (texture row 1) went up; then only what changed.
  ops.sends.length = 0;
  copy.upload();
  assert.deepEqual(ops.sends, [[0, 2]]);
  ops.sends.length = 0;
  copy.writeRow(w);
  copy.writeRow(b);
  copy.upload();
  assert.deepEqual(ops.sends, [[0, 1]], 'rows written again with the same attach texels: the attach row stays');
  ops.sends.length = 0;
  // The setter's mark (an attached slot's marks are the pool's: DX-GPUDECO step 1).
  D.offsetX[b] = 9;
  DecorationMarks.mark(b);
  copy.takeMarks(1032);
  assert.equal(copy.f[copy.attachWordAt(b) + DECO_ATTACH.OFFSET_X], 9);
  copy.upload();
  assert.deepEqual(ops.sends, [[0, 2]], 'a new offset sends the attach row');

  // Not live: an empty row and attach texel. The slot used again as a world one keeps the texel empty.
  Decoration.despawn(a);
  copy.takeMarks(1048);
  for (let k = 0; k < DECO_COPY_WORDS; k++) assert.equal(copy.u[copy.rowAt(a) + k], 0);
  assert.deepEqual(texel(a), [0, 0, 0, 0]);
  const again = Decoration.spawn({ x: 5, y: 5 });
  assert.equal(again, a);
  copy.takeMarks(1064);
  assert.deepEqual(texel(a), [0, 0, 0, 0]);
  assert.equal(flags(a) & DECO_ATTACHED, 0);
  assert.equal(copy.f[copy.rowAt(a) + DECO_COPY.X], 5);
});

// The attach texel's RUN word (its place in its parent's run, pixel depth's painter step: decorationRuns.js takeRanks) is
// the runs' to write: setRunWord sends the attach row when the word changed, a row written again keeps it, and a slot that
// leaves its parent has it cleared with the rest of its texel.
test('DX-GPUDECO: an attached slot\'s RUN word is set by its run, kept when its row is written again, cleared when it leaves', () => {
  buildPoolScene({ decorations: 64, entities: 16, maxAttached: 4 });
  const ops = fakeOps();
  const copy = new DecorationCopy(64, 16, ops);
  copy.takeMarks(1000);
  copy.upload();
  const a = Decoration.spawn({ parent: 3, localX: 1, localY: 2 });
  copy.takeMarks(1016);
  copy.upload();
  const run = (i) => copy.u[copy.attachWordAt(i) + DECO_ATTACH.RUN];
  ops.sends.length = 0;
  copy.setRunWord(a, 2 | (5 << DECO_RUN_COUNT_SHIFT));
  assert.equal(run(a), 2 | (5 << DECO_RUN_COUNT_SHIFT));
  copy.upload();
  assert.deepEqual(ops.sends, [[1, 1]], 'the attach row alone goes up');
  ops.sends.length = 0;
  copy.setRunWord(a, 2 | (5 << DECO_RUN_COUNT_SHIFT));
  copy.upload();
  assert.deepEqual(ops.sends, [], 'the same word: nothing goes up');
  copy.writeRow(a);
  assert.equal(run(a), 2 | (5 << DECO_RUN_COUNT_SHIFT), 'a row written again keeps its place');
  Decoration.despawn(a);
  copy.takeMarks(1032);
  assert.equal(run(a), 0, 'cleared with its texel');
});

test('DX-GPUDECO: writeParent writes an entity\'s pose when a word changes, and the parents rows go up as spans', () => {
  buildPoolScene({ decorations: 64, entities: 16 });
  // 64 slots, 3 000 entities: the slot row 0, the attach row 1, the parents rows 2 to 4 (6 000 texels).
  const ops = fakeOps();
  const copy = new DecorationCopy(64, 3000, ops);
  assert.equal(copy.parentsAt, 2 * DECO_COPY_TEX_WIDTH);
  copy.upload();
  assert.equal(ops.made, 1);
  const pose = [10.5, -20.25, Math.fround(Math.cos(0.4)), Math.fround(Math.sin(0.4)), 3, 44.5, -1, 0.5];
  assert.equal(copy.writeParent(5, ...pose), true, 'a new pose');
  const at = copy.parentWordAt(5);
  const words = ['X', 'Y', 'C', 'S', 'LIFT', 'FOOT', 'SCALE_X', 'SCALE_Y'];
  for (const [k, name] of words.entries()) assert.equal(copy.f[at + DECO_PARENT[name]], pose[k], name);
  assert.equal(copy.writeParent(5, ...pose), false, 'the same bits: no change');
  assert.equal(copy.writeParent(5, 10.5, -20.25, pose[2], pose[3], 3, 44.5, -1, 0.50000001), false, 'the same as float32');
  assert.equal(copy.writeParent(9, 1, 2, 1, 0, 0, 2, 1, 1), true);
  // Entity 1 500: texel 2 048 · 2 + 3 000, row 3, 952 texels in.
  assert.equal(copy.writeParent(1500, 1, 2, 1, 0, 0, 2, 1, 1), true);
  copy.upload();
  assert.deepEqual(ops.sends, [], 'no slot or attach row');
  assert.deepEqual(ops.spans, [[2, 10, 10], [3, 952, 2]], 'entities 5 to 9 in one span on row 2; entity 1 500 on row 3');
  ops.spans.length = 0;
  copy.upload();
  assert.equal(copy.writeParent(5, ...pose), false);
  copy.upload();
  assert.deepEqual(ops.spans, [], 'still parents send nothing');
  assert.equal(copy.writeParent(5, 10.5, -20.25, pose[2], pose[3], 3, 44.5, 1, 0.5), true, 'a flip is a change');
  copy.upload();
  assert.deepEqual(ops.spans, [[2, 10, 2]]);

  // destroy releases it; the next send makes it again with every word, and the spans start over.
  ops.spans.length = 0;
  copy.writeParent(6, 7, 7, 1, 0, 0, 7, 1, 1);
  copy.destroy();
  assert.equal(ops.released, 1);
  copy.upload();
  assert.equal(ops.made, 2);
  assert.deepEqual(ops.spans, [], 'the new copy holds the pose already');
  copy.writeParent(6, 8, 7, 1, 0, 0, 7, 1, 1);
  copy.upload();
  assert.deepEqual(ops.spans, [[2, 12, 2]]);
  copy.destroy();
  assert.equal(ops.released, 2);

  // WebGPU: one byte range a run of rows with spans, from the first texel written to the last.
  const gpu = fakeGpu();
  const onGpu = new DecorationCopy(64, 3000, gpu);
  onGpu.upload();
  onGpu.writeParent(1023, 1, 1, 1, 0, 0, 1, 1, 1); // texels 6 142 and 6 143, the end of row 2
  onGpu.writeParent(1024, 1, 1, 1, 0, 0, 1, 1, 1); // texels 6 144 and 6 145, the start of row 3
  onGpu.upload();
  assert.deepEqual(gpu.writes, [[6142 * 16, 4 * 16]]);
  gpu.writes.length = 0;
  onGpu.writeParent(2900, 2, 1, 1, 0, 0, 1, 1, 1); // texel 9 896, row 4
  onGpu.upload();
  assert.deepEqual(gpu.writes, [[9896 * 16, 2 * 16]]);
  onGpu.destroy();
  assert.deepEqual([gpu.made, gpu.released], [1, 1]);
});

test('past the rebase period the rows move to the newer clock base, a share a frame, and draw the same meanwhile', () => {
  const slots = DECO_REBASE_SHARE * 2 + 100;
  buildPoolScene({ decorations: slots, world: [8000, 6000] });
  DecorationPool.spawnMany({ count: slots, x: { min: 0, max: 8000 }, y: { min: 0, max: 6000 }, sway: true, swayAmplitude: 0.05, swayFrequency: 2 });
  const copy = new DecorationCopy(slots);
  copy.takeMarks(1000);
  const facing = (i, out) => decoSwayFacing(copy.f, copy.u, copy.rowAt(i), copy.clocks[0], copy.clocks[1], out);
  const now = 1000 + DECO_SWAY_REBASE_MS + 0.5;
  copy.takeMarks(now);
  const moved = (i) => (copy.u[copy.rowAt(i) + DECO_COPY.FLAGS] & DECO_SWAY_BASE_BIT) !== 0;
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
