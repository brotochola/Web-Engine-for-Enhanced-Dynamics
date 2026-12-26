// LW-3: the light slots' state word (src/render/lightSlots.js). Every interleaving of the writer's and the reader's
// steps, the one race inside a take, the number's wrap, and two real threads at it. LW-7: the reader's copy of a slot
// it gave back (keepLightSlot). N-726: the reader's take of the publish before the newest (lightSlotAcquireBefore).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import {
  LIGHT_SLOT_HELD_0, LIGHT_SLOT_SERIAL_SHIFT, lightSlotAcquire, lightSlotAcquireBefore, lightSlotOf, lightSlotPublish, lightSlotPublished,
  lightSlotRelease, lightSlotSerial, lightSlotToWrite, lightSlotTryAcquire,
  computeLightSlotBytes, createLightSlotViews, LIGHT_CAMERA_DOUBLES, LIGHT_HEADER_INTS, LIGHT_HDR_STAMP_LIGHTS,
  emptyLightSlotViews, keepLightSlot, keptLightSlotViews,
} from '../../src/render/lightSlots.js';
import {
  GPU_CASTER_WAY_UPDATE_WORDS, GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS, gpuQueueCaps,
} from '../../src/render/gpuQueueLayout.js';

/**
 * A world: the state word, each slot's contents (the publish number its rows were packed for, or 'writing'), the
 * writer's and the reader's place in their cycles. Cloned at each branch of the search.
 */
function makeWorld() {
  return {
    state: new Int32Array(1),
    slots: [0, 0],
    writer: { step: 'toWrite', slot: -1, cycles: 0, skips: 0 },
    reader: { step: 'acquire', taken: 0, before: false, cycles: 0, reads: [], older: 0 },
  };
}

function cloneWorld(w) {
  return {
    state: Int32Array.from(w.state),
    slots: w.slots.slice(),
    writer: { ...w.writer },
    reader: { ...w.reader, reads: w.reader.reads.slice() },
  };
}

/** The writer's next step: name its slot, fill it (marked 'writing' until the publish), publish it. */
function writerStep(w) {
  const wr = w.writer;
  if (wr.step === 'toWrite') {
    const slot = lightSlotToWrite(w.state, 0);
    if (slot === -1) {
      const held = Atomics.load(w.state, 0);
      const other = (held & 1) ^ 1;
      assert.ok((held & (LIGHT_SLOT_HELD_0 << other)) !== 0, 'a skip only when the reader holds the slot');
      assert.notEqual(w.reader.step, 'acquire', 'the reader is between its take and its release');
      assert.equal(lightSlotOf(w.reader.taken), other, 'it holds the very slot the writer wanted');
      wr.skips++;
      wr.cycles++;
      return;
    }
    wr.slot = slot;
    wr.step = 'fill';
    return;
  }
  if (wr.step === 'fill') {
    w.slots[wr.slot] = 'writing';
    wr.step = 'publish';
    return;
  }
  // The rows' number is the next publish's: only this writer publishes.
  w.slots[wr.slot] = lightSlotSerial(Atomics.load(w.state, 0)) + 1;
  const stored = lightSlotPublish(w.state, 0, wr.slot);
  assert.equal(lightSlotOf(stored), wr.slot, 'the publish names the slot');
  assert.equal(lightSlotSerial(stored), w.slots[wr.slot], 'and its number');
  wr.step = 'toWrite';
  wr.cycles++;
}

/** The reader's next step: take the newest, read it, give it back. */
function readerStep(w) {
  const rd = w.reader;
  if (rd.step === 'acquire') {
    const before = Atomics.load(w.state, 0);
    const taken = lightSlotAcquire(w.state, 0);
    if (taken === 0) {
      assert.equal(lightSlotSerial(before), 0, 'nothing taken only before the first publish');
      rd.cycles++;
      return;
    }
    assert.equal(lightSlotOf(taken), before & 1, 'the reader takes the newest slot');
    assert.equal(lightSlotSerial(taken), lightSlotSerial(before), 'as last published');
    assert.ok((Atomics.load(w.state, 0) & (LIGHT_SLOT_HELD_0 << lightSlotOf(taken))) !== 0, 'and holds it');
    rd.taken = taken;
    rd.step = 'read';
    return;
  }
  if (rd.step === 'read') {
    const slot = lightSlotOf(rd.taken);
    assert.notEqual(w.slots[slot], 'writing', 'the reader never reads a slot being written');
    assert.equal(w.slots[slot], lightSlotSerial(rd.taken), 'it reads the rows of the publish it took');
    if (rd.before) rd.older++;
    else rd.reads.push(lightSlotSerial(rd.taken));
    rd.step = 'release';
    return;
  }
  if (rd.step === 'before') {
    const seen = Atomics.load(w.state, 0);
    const taken = lightSlotAcquireBefore(w.state, 0);
    rd.taken = taken;
    if (taken === 0) {
      assert.ok(lightSlotSerial(seen) < 2 || (w.writer.step !== 'toWrite'), 'none before the second publish, or its slot is being written');
      rd.step = 'acquire';
      rd.cycles++;
      return;
    }
    assert.equal(lightSlotOf(taken), (seen & 1) ^ 1, 'the other slot');
    assert.equal(lightSlotSerial(taken), lightSlotSerial(seen) - 1, 'the publish before the newest');
    rd.before = true;
    rd.step = 'read';
    return;
  }
  lightSlotRelease(w.state, 0, lightSlotOf(rd.taken));
  assert.equal(Atomics.load(w.state, 0) & (LIGHT_SLOT_HELD_0 * 3), 0, 'nothing held after the release');
  rd.taken = 0;
  rd.before = false;
  rd.step = 'acquire';
  rd.cycles++;
}

/** The reader's other step with the newest slot in hand: too new for it, given back, the one before it next. */
function readerRefuses(w) {
  const rd = w.reader;
  lightSlotRelease(w.state, 0, lightSlotOf(rd.taken));
  rd.taken = 0;
  rd.step = 'before';
}

test('every interleaving of three writer cycles and three reader cycles keeps the reader off the slot being written', () => {
  const WRITES = 3;
  const READS = 3;
  let leaves = 0;
  let skips = 0;
  let readsSeen = 0;
  let olderSeen = 0;
  const explore = (w) => {
    const writerDone = w.writer.cycles >= WRITES;
    const readerDone = w.reader.cycles >= READS;
    if (writerDone && readerDone) {
      leaves++;
      skips += w.writer.skips;
      readsSeen += w.reader.reads.length;
      olderSeen += w.reader.older;
      // The publishes a reader sees only go up.
      for (let i = 1; i < w.reader.reads.length; i++) assert.ok(w.reader.reads[i] >= w.reader.reads[i - 1]);
      return;
    }
    if (!writerDone) {
      const next = cloneWorld(w);
      writerStep(next);
      explore(next);
    }
    if (!readerDone) {
      const next = cloneWorld(w);
      readerStep(next);
      explore(next);
      if (w.reader.step === 'read' && !w.reader.before) {
        const refuses = cloneWorld(w);
        readerRefuses(refuses);
        explore(refuses);
      }
    }
  };
  explore(makeWorld());
  assert.ok(leaves > 1000, `the search walked ${leaves} interleavings`);
  assert.ok(skips > 0, 'some interleavings make the writer skip a held slot');
  assert.ok(readsSeen > 0, 'and some read');
  assert.ok(olderSeen > 0, 'some the publish before the newest');
});

test('a publish between the reader\'s load and its mark makes the take fail, and the next take gets the new slot', () => {
  const state = new Int32Array(1);
  lightSlotPublish(state, 0, lightSlotToWrite(state, 0));
  const seen = Atomics.load(state, 0);
  const slot = lightSlotToWrite(state, 0);
  lightSlotPublish(state, 0, slot);
  assert.equal(lightSlotTryAcquire(state, 0, seen), -1, 'the word changed since the load');
  assert.equal(Atomics.load(state, 0) & (LIGHT_SLOT_HELD_0 * 3), 0, 'the failed take holds nothing');
  const taken = lightSlotAcquire(state, 0);
  assert.equal(lightSlotOf(taken), slot);
  assert.equal(lightSlotSerial(taken), 2);
});

test('a slot the reader holds makes the writer skip until it is given back; the other slot stays writable', () => {
  const state = new Int32Array(1);
  assert.equal(lightSlotAcquire(state, 0), 0, 'nothing before the first publish');
  const first = lightSlotToWrite(state, 0);
  lightSlotPublish(state, 0, first);
  const taken = lightSlotAcquire(state, 0);
  assert.equal(lightSlotOf(taken), first);
  const second = lightSlotToWrite(state, 0);
  assert.equal(second, first ^ 1, 'the writer fills the other slot meanwhile');
  lightSlotPublish(state, 0, second);
  assert.equal(lightSlotToWrite(state, 0), -1, 'the next one is the held slot: skip');
  lightSlotRelease(state, 0, lightSlotOf(taken));
  assert.equal(lightSlotToWrite(state, 0), first, 'free once given back');
});

test('N-726: the publish before the newest is taken until its slot is written, a write given up included', () => {
  const state = new Int32Array(1);
  assert.equal(lightSlotAcquireBefore(state, 0), 0, 'nothing published');
  const first = lightSlotToWrite(state, 0);
  lightSlotPublish(state, 0, first);
  assert.equal(lightSlotAcquireBefore(state, 0), 0, 'nothing before the first publish');
  const second = lightSlotToWrite(state, 0);
  lightSlotPublish(state, 0, second);
  const taken = lightSlotAcquireBefore(state, 0);
  assert.equal(lightSlotOf(taken), first);
  assert.equal(lightSlotSerial(taken), 1);
  assert.equal(lightSlotToWrite(state, 0), -1, 'held: the writer skips it');
  lightSlotRelease(state, 0, lightSlotOf(taken));
  // The writer takes it and gives the write up (a torn pack): its rows are half of each.
  assert.equal(lightSlotToWrite(state, 0), first);
  assert.equal(lightSlotAcquireBefore(state, 0), 0, 'being written');
  assert.equal(lightSlotOf(lightSlotAcquire(state, 0)), second, 'the newest is still taken');
  lightSlotRelease(state, 0, second);
  assert.equal(lightSlotToWrite(state, 0), first, 'the same slot again');
  lightSlotPublish(state, 0, first);
  assert.equal(lightSlotOf(lightSlotAcquireBefore(state, 0)), second, 'whole again from the next publish on');
});

test('the publish number wraps past 0 to 1, keeping the held bits', () => {
  const most = -1 >>> LIGHT_SLOT_SERIAL_SHIFT;
  const top = ((most << LIGHT_SLOT_SERIAL_SHIFT) | (LIGHT_SLOT_HELD_0 << 1) | 1) | 0;
  assert.equal(lightSlotSerial(top), most);
  const next = lightSlotPublished(top, 0);
  assert.equal(lightSlotSerial(next), 1, 'never 0 again: 0 means nothing published');
  assert.equal(lightSlotOf(next), 0);
  assert.equal(next & (LIGHT_SLOT_HELD_0 << 1), LIGHT_SLOT_HELD_0 << 1, 'the reader\'s hold survives');
});

test('two threads: the reader never sees a slot torn by the writer', async () => {
  const WORDS = 256;
  const ROUNDS = 20000;
  // [0] the state word, [1] the writer's skips, [2] the reads, [3] torn reads, [4] the writer is done; then two slots of
  // WORDS. The reader reads until the writer is done, and once more: a reader that ran a fixed number of rounds could
  // finish before the writer's first publish (the suite runs files side by side) and read nothing.
  const HEAD = 8;
  const sab = new SharedArrayBuffer((HEAD + 2 * WORDS) * 4);
  const url = new URL('../../src/render/lightSlots.js', import.meta.url).href;
  const writer = `
    const { workerData, parentPort } = require('node:worker_threads');
    import(workerData.url).then((L) => {
      const a = new Int32Array(workerData.sab);
      for (let r = 0; r < workerData.rounds; r++) {
        const slot = L.lightSlotToWrite(a, 0);
        if (slot === -1) { Atomics.add(a, 1, 1); continue; }
        const serial = L.lightSlotSerial(Atomics.load(a, 0)) + 1;
        const base = workerData.head + slot * workerData.words;
        for (let i = 0; i < workerData.words; i++) a[base + i] = serial;
        L.lightSlotPublish(a, 0, slot);
      }
      Atomics.store(a, 4, 1);
      parentPort.postMessage(1);
    });`;
  const reader = `
    const { workerData, parentPort } = require('node:worker_threads');
    import(workerData.url).then((L) => {
      const a = new Int32Array(workerData.sab);
      for (let k = 0; ; k++) {
        const done = Atomics.load(a, 4) !== 0;
        // One take in two, the publish before the newest (none while the writer writes over it).
        const taken = (k & 1) === 0 || done ? L.lightSlotAcquire(a, 0) : L.lightSlotAcquireBefore(a, 0);
        if (taken === 0) continue;
        const serial = L.lightSlotSerial(taken);
        const base = workerData.head + L.lightSlotOf(taken) * workerData.words;
        let torn = 0;
        for (let i = 0; i < workerData.words; i++) if (a[base + i] !== serial) torn = 1;
        L.lightSlotRelease(a, 0, L.lightSlotOf(taken));
        Atomics.add(a, 2, 1);
        if (torn) Atomics.add(a, 3, 1);
        if (done) break;
      }
      parentPort.postMessage(1);
    });`;
  const data = { url, sab, words: WORDS, rounds: ROUNDS, head: HEAD };
  const threads = [new Worker(writer, { eval: true, workerData: data }), new Worker(reader, { eval: true, workerData: data })];
  await Promise.all(threads.map((t) => new Promise((resolve, reject) => {
    t.once('message', resolve);
    t.once('error', reject);
  })));
  await Promise.all(threads.map((t) => t.terminate()));
  const a = new Int32Array(sab);
  assert.equal(a[3], 0, `torn reads: ${a[3]} of ${a[2]}`);
  assert.ok(a[2] > 0, 'the reader read');
  assert.ok(lightSlotSerial(a[0]) > 0, 'the writer published');
});

test('a light slot\'s regions lie inside its bytes, one after another, the camera on doubles', () => {
  const caps = gpuQueueCaps(5000, { enabled: true, shadows: true, maxLights: 64, maxShadowCastingLights: 48, maxShadowsPerLight: 512 });
  assert.ok(caps.maxSun > 0 && caps.maxStamp > 0 && caps.maxStampLights > 0, 'a scene with shadows');
  const bytes = computeLightSlotBytes(caps);
  assert.equal(bytes % 64, 0, 'whole cache lines');
  const sab = new SharedArrayBuffer(64 + 2 * bytes);
  const a = createLightSlotViews(sab, caps, 64);
  const b = createLightSlotViews(sab, caps, 64 + bytes);
  assert.ok(a.byteLength <= bytes, 'slot A fits');
  assert.equal(a.header.length, LIGHT_HEADER_INTS);
  assert.equal(a.camera.length, LIGHT_CAMERA_DOUBLES);
  assert.equal(a.sun.length, caps.maxSun * GPU_KEYED_CASTER_FLOATS);
  assert.equal(a.sunWays.length, caps.maxSun * GPU_CASTER_WAY_UPDATE_WORDS);
  assert.equal(a.stamp.length, caps.maxStamp * GPU_KEYED_STAMP_FLOATS);
  assert.equal(a.stampLightIdx.length, caps.maxStamp);
  assert.equal(a.stampLightIds.length, caps.maxStampLights);
  assert.equal(a.stampLightFade.length, caps.maxStampLights);
  // Each region ends before the next begins: write each region's last element in A and see it nowhere else.
  const views = [a.header, a.camera, a.sun, a.sunWaysFrame, a.sunWays, a.stamp, a.stampLightIdx, a.stampLightIds, a.stampLightFade];
  for (let i = 1; i < views.length; i++) {
    const prev = views[i - 1];
    const cur = views[i];
    assert.ok(prev.byteOffset + prev.byteLength <= cur.byteOffset, `region ${i} starts after region ${i - 1} ends`);
  }
  const last = a.stampLightFade;
  assert.ok(last.byteOffset + last.byteLength <= b.header.byteOffset, 'slot A ends before slot B');
  a.stampLightFade[a.stampLightFade.length - 1] = 0.5;
  assert.equal(b.header[0], 0, 'B untouched');
});

test('a scene without shadows has empty light slots', () => {
  const caps = gpuQueueCaps(5000, { enabled: true, shadows: false, maxLights: 64 });
  const bytes = computeLightSlotBytes(caps);
  const v = createLightSlotViews(new SharedArrayBuffer(bytes), caps, 0);
  assert.equal(v.sun.length + v.stamp.length + v.stampLightIds.length + v.sunWays.length, 0);
  assert.ok(bytes <= 128, 'a header and a camera');
});

test('LW-7: the reader\'s copy of a slot keeps its header, camera and stamp lights after the slot is written again', () => {
  const caps = gpuQueueCaps(5000, { enabled: true, shadows: true, maxLights: 64, maxShadowCastingLights: 48, maxShadowsPerLight: 512 });
  const slot = createLightSlotViews(new SharedArrayBuffer(computeLightSlotBytes(caps)), caps, 0);
  const kept = keptLightSlotViews(caps);
  assert.equal(kept.stampLightIds.length, caps.maxStampLights, 'room for every stamp light');
  assert.equal(kept.stamp.length + kept.sun.length, 0, 'no rows: a redraw draws the ones on the GPU');
  for (let i = 0; i < LIGHT_HEADER_INTS; i++) slot.header[i] = 100 + i;
  slot.header[LIGHT_HDR_STAMP_LIGHTS] = 3;
  slot.camera.set([0.75, -12.5, 40.25, 0.1]);
  slot.stampLightIds.set([7, 9, 11, 13]);
  slot.stampLightFade.set([0.25, 0.5, 1, 0.125]);
  keepLightSlot(kept, slot);
  const header = Array.from(slot.header);
  // The writer packs the slot again once it is given back.
  slot.header.fill(0);
  slot.camera.fill(0);
  slot.stampLightIds.fill(0);
  slot.stampLightFade.fill(0);
  assert.deepEqual(Array.from(kept.header), header);
  assert.deepEqual(Array.from(kept.camera), [0.75, -12.5, 40.25, 0.1]);
  assert.deepEqual(Array.from(kept.stampLightIds.subarray(0, 3)), [7, 9, 11]);
  assert.deepEqual(Array.from(kept.stampLightFade.subarray(0, 3)), [0.25, 0.5, 1]);
  // More lights named than the copy has room for: as many as fit. An empty slot's: none, its header zeros.
  const small = keptLightSlotViews({ ...caps, maxStampLights: 2 });
  slot.stampLightIds.set([7, 9, 11, 13]);
  keepLightSlot(small, { ...slot, header: Int32Array.from(header) });
  assert.deepEqual(Array.from(small.stampLightIds), [7, 9]);
  assert.deepEqual(Array.from(small.stampLightFade), [0, 0], 'the slot\'s fades, as written over');
  keepLightSlot(kept, emptyLightSlotViews(caps));
  assert.deepEqual(Array.from(kept.header), new Array(LIGHT_HEADER_INTS).fill(0));
});
