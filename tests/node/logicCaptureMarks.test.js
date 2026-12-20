// E-692: the capture copies only the entities marked moved (src/util/logicCapture.js copyMarkedSpans; E-697: in
// wasm/captureMarks.c), and what it publishes is what a whole copy would have published: a random model of logic's
// frames (moves through the marks, bodies moved unmarked, spawns, despawns, a slot reused without a move, a held slot, a
// dropped claim, a pause with unmarked moves, a rebind, a late capture, an entity moved while hidden and shown again
// without a mark), each published slot checked bit for bit against the live columns, the spans by marks copied by
// engine.wasm's capture_marked_span; without it every live pose is copied. E-699: a mark a column group, x and y
// (_poseMoved) and rotC, rotS and z (_poseTurned): the model moves, turns, or both, and a group not marked is not copied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPTURE_HEADER_BYTES, CAPTURE_SLOTS, CAPTURE_SYNC, bindCapture, bindCaptureKernel, captureSlotBytes, captureSlotOf,
  captureSources, setCapturePaused, setCaptureRanges, wholeCaptures, writeCapture,
} from '../../src/util/logicCapture.js';
import { loadCaptureMarksKernel } from '../../src/util/captureMarksClient.js';
import { mulberry32 } from '../bench/benchMath.js';

/**
 * A memory like the render-queue one, a shared WebAssembly.Memory: Transform's columns and its two mark columns, the
 * header and the slots. With `wasm` (the default), the capture copies its spans by marks with engine.wasm's kernel.
 */
async function makeMemory(n, rng, wasm = true) {
  const f = (n * 4 + 7) & ~7;
  let at = 64;
  const take = (bytes) => {
    const b = at;
    at += (bytes + 7) & ~7;
    return b;
  };
  const cols = {
    x: take(f), y: take(f), rotC: take(f), rotS: take(f), z: take(f), life: take(f), active: take(n),
    _poseMoved: take(n), _posePending: take(n), _poseTurned: take(n),
  };
  const header = take(CAPTURE_HEADER_BYTES);
  const slots = [];
  for (let s = 0; s < CAPTURE_SLOTS; s++) slots.push(take(captureSlotBytes(n)));
  const pages = Math.ceil(at / 65536);
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  const buffer = memory.buffer;
  // Another scene's leftovers everywhere but the header (renderQueueMemory.js zeroes it).
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (rng() * 256) | 0;
  bytes.fill(0, header, header + CAPTURE_HEADER_BYTES);
  const T = {
    x: new Float32Array(buffer, cols.x, n),
    y: new Float32Array(buffer, cols.y, n),
    rotC: new Float32Array(buffer, cols.rotC, n),
    rotS: new Float32Array(buffer, cols.rotS, n),
    z: new Float32Array(buffer, cols.z, n),
    life: new Int32Array(buffer, cols.life, n),
    active: new Uint8Array(buffer, cols.active, n),
    _poseMoved: new Uint8Array(buffer, cols._poseMoved, n),
    _posePending: new Uint8Array(buffer, cols._posePending, n),
    _poseTurned: new Uint8Array(buffer, cols._poseTurned, n),
  };
  // This scene's columns start as the engine binds them: active none, a pose each.
  T.active.fill(0);
  for (let i = 0; i < n; i++) setPose(T, i, rng);
  const capture = bindCapture(buffer, header, slots, n);
  if (wasm) bindCaptureKernel(capture, await loadCaptureMarksKernel(memory));
  return { T, capture, sources: captureSources(capture, T) };
}

const POSE = ['x', 'y', 'rotC', 'rotS', 'z'];

/** A new x and y for entity i (no mark). */
function setPlace(T, i, rng) {
  T.x[i] = rng() * 1000 - 500;
  T.y[i] = rng() * 1000 - 500;
}

/** E-699: a new rotation and height for entity i (no mark). */
function setTurn(T, i, rng) {
  const a = rng() * 6.283;
  T.rotC[i] = Math.cos(a);
  T.rotS[i] = Math.sin(a);
  T.z[i] = rng() < 0.5 ? 0 : rng() * 64;
}

/** A new pose for entity i (no mark). */
function setPose(T, i, rng) {
  setPlace(T, i, rng);
  setTurn(T, i, rng);
}

const clock = Float64Array.of(0);

/** The published slot of `frame` holds every pose its active says is live, as the live columns hold them now. */
function assertSlot(T, capture, frame, label) {
  const slot = capture.slots[captureSlotOf(frame)];
  for (let i = 0; i < T.active.length; i++) {
    assert.equal(slot.active[i], T.active[i], `${label}: active ${i}`);
    if (T.active[i] === 0) continue;
    for (const c of POSE) {
      if (!Object.is(slot[c][i], T[c][i])) assert.fail(`${label}: ${c} of ${i} is ${slot[c][i]}, live ${T[c][i]}`);
    }
  }
}

test('E-692: a capture by marks publishes what a whole copy would, through moves, spawns, pauses and dropped claims', async () => {
  const rng = mulberry32(0x692);
  for (let round = 0; round < 40; round++) {
    const n = 40 + Math.floor(rng() * 300);
    const { T, capture, sources } = await makeMemory(n, rng);
    assert.equal(sources.length, 20, 'the marks are in the sources');
    // Classes of random sizes, some with a body (copied whole: physics moves them unmarked).
    const classes = [];
    for (let at = 0; at < n;) {
      const size = 1 + Math.floor(rng() * 60);
      classes.push({ startIndex: at, endIndex: Math.min(n, at + size), copyWhole: rng() < 0.3 });
      at += size;
    }
    setCaptureRanges(capture, classes);
    const bodied = new Uint8Array(n);
    for (const c of classes) if (c.copyWhole) bodied.fill(1, c.startIndex, c.endIndex);
    const mark = (i) => {
      T._poseMoved[i] = 1;
      T._poseTurned[i] = 1;
    };
    // Spawn: the pose and the mark, then active (gameObject.js _activateSpawn).
    const spawn = (i, keepPose) => {
      if (!keepPose) setPose(T, i, rng);
      mark(i);
      T.active[i] = 1;
    };
    for (let i = 0; i < n; i++) if (rng() < 0.5) spawn(i, false);
    const claim = new Int32Array(1);
    let published = 0;
    let paused = false;
    for (let frame = 0; frame < 80; frame++) {
      const moving = rng() < 0.5 ? 0.02 : 0.3;
      for (let i = 0; i < n; i++) {
        if (T.active[i] === 0) {
          const r = rng();
          if (r < 0.03) spawn(i, rng() < 0.3);
          else if (r < 0.05) {
            setPose(T, i, rng); // moved while hidden: its setters mark
            mark(i);
          } else if (r < 0.06) {
            mark(i); // shown again (entity.active = 1 marks it first, gameObject.js)
            T.active[i] = 1;
          }
          continue;
        }
        const r = rng();
        if (r < 0.02) {
          T.active[i] = 0; // despawn (its pose stays)
        } else if (r < 0.03) {
          T.active[i] = 0; // the slot taken again at once, where the last one was
          spawn(i, true);
        } else if (r < moving) {
          // E-699: a move (setPosition), a turn (setRotation, setZ) or both, each marking its group.
          const how = rng();
          const marked = bodied[i] === 0 && !paused;
          if (how < 0.4) {
            setPlace(T, i, rng);
            if (marked) T._poseMoved[i] = 1;
          } else if (how < 0.7) {
            setTurn(T, i, rng);
            if (marked) T._poseTurned[i] = 1;
          } else {
            setPose(T, i, rng);
            if (marked) mark(i);
          }
        }
      }
      // A rebind now and then: unmarked moves the columns may hold, and a ring of whole copies.
      if (rng() < 0.03) {
        for (let i = 0; i < n; i++) if (T.active[i] !== 0 && rng() < 0.1) setPose(T, i, rng);
        wholeCaptures(capture);
      }
      if (paused && rng() < 0.3) paused = false;
      else if (!paused && rng() < 0.04) {
        paused = true;
        setCapturePaused(capture, true);
      }
      if (paused) continue; // a paused logic captures nothing (and an editor moves entities unmarked)
      // Pre-render holds a slot now and then.
      const ready = Atomics.load(capture.sync, CAPTURE_SYNC.READY);
      Atomics.store(capture.sync, CAPTURE_SYNC.HELD, ready > 2 && rng() < 0.2 ? ready - Math.floor(rng() * 3) : 0);
      const late = rng() < 0.05;
      const dropped = !late && rng() < 0.08;
      claim[0] = 7;
      const ok = writeCapture(capture, sources, 0, clock, null, null, 0, late ? null : claim, dropped ? 8 : 7, 0, 0, late);
      if (!ok) continue;
      published++;
      assertSlot(T, capture, Atomics.load(capture.sync, CAPTURE_SYNC.READY), `round ${round} frame ${frame}`);
    }
    assert.ok(published > 20, `round ${round}: ${published} captures published`);
  }
});

test('E-692: an entity that moves once is copied into each slot once, then not again', async () => {
  const rng = mulberry32(0x6921);
  const n = 64;
  const { T, capture, sources } = await makeMemory(n, rng);
  setCaptureRanges(capture, [{ startIndex: 0, endIndex: n }]);
  for (let i = 0; i < n; i++) {
    T._poseMoved[i] = 1;
    T._poseTurned[i] = 1;
    T.active[i] = 1;
  }
  // The ring's first frames copy everything.
  for (let k = 0; k < CAPTURE_SLOTS; k++) writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
  // Taken in the first frames, the marks are pending in the other slots: three more captures copy them.
  for (let k = 0; k < CAPTURE_SLOTS; k++) writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
  assert.equal(T._poseMoved.every((b) => b === 0) && T._poseTurned.every((b) => b === 0), true, 'no mark left');
  assert.equal(T._posePending.every((b) => b === 0), true, 'no slot pending');
  // A slot's copy of a still entity is left alone: write a slot's x by hand, a capture into it keeps it.
  T.x[10] = 123;
  T._poseMoved[10] = 1;
  const before = Atomics.load(capture.sync, CAPTURE_SYNC.READY);
  for (let k = 0; k < CAPTURE_SLOTS; k++) {
    writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
    capture.slots[captureSlotOf(before + k + 1)].x[20] = -1; // a still entity's copy, written over by hand
  }
  for (let s = 0; s < CAPTURE_SLOTS; s++) assert.equal(capture.slots[s].x[10], 123, `slot ${s} has the move`);
  writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
  assert.equal(capture.slots[captureSlotOf(before + CAPTURE_SLOTS + 1)].x[20], -1, 'a still entity is not copied again');
});

test('E-692: a mark taken past a span during the whole copies still reaches every slot', async () => {
  const rng = mulberry32(0x6923);
  const n = 16;
  const { T, capture, sources } = await makeMemory(n, rng);
  setCaptureRanges(capture, [{ startIndex: 0, endIndex: n }]);
  T._poseMoved.fill(1);
  T.active.fill(1, 0, 5);
  for (let k = 0; k < 2 * CAPTURE_SLOTS; k++) writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
  // A ring of whole copies (a rebind), and entity 5 spawned by another logic worker as the capture runs: its pose and
  // mark written, its active not yet seen by the capture's copy of active. Its mark sits in the word of the span [0, 5).
  wholeCaptures(capture);
  setPose(T, 5, rng);
  T._poseMoved[5] = 1;
  assert.equal(writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0), true);
  T.active[5] = 1;
  for (let k = 0; k < 2 * CAPTURE_SLOTS; k++) writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
  for (let s = 0; s < CAPTURE_SLOTS; s++) assert.equal(capture.slots[s].x[5], T.x[5], `slot ${s} has entity 5`);
});

test('E-697: without the kernel, a capture copies every live pose, marks or not', async () => {
  const rng = mulberry32(0x6924);
  const n = 48;
  const { T, capture, sources } = await makeMemory(n, rng, false);
  setCaptureRanges(capture, [{ startIndex: 0, endIndex: n }]);
  T.active.fill(1);
  for (let k = 0; k < 2 * CAPTURE_SLOTS; k++) {
    for (let i = 0; i < n; i++) setPose(T, i, rng);
    assert.equal(writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0), true);
    assertSlot(T, capture, Atomics.load(capture.sync, CAPTURE_SYNC.READY), `capture ${k}`);
  }
});

test('E-692: without the marks in the sources, every live pose is copied, as before', async () => {
  const rng = mulberry32(0x6922);
  const n = 32;
  const { T, capture } = await makeMemory(n, rng);
  const sources = captureSources(capture, { ...T, _poseMoved: undefined, _posePending: undefined, _poseTurned: undefined });
  assert.equal(sources.length, 14);
  // E-699: all three or none (a tree with two would copy x and y only).
  assert.equal(captureSources(capture, { ...T, _poseTurned: undefined }).length, 14);
  setCaptureRanges(capture, [{ startIndex: 0, endIndex: n }]);
  T.active.fill(1);
  for (let k = 0; k < 5; k++) {
    for (let i = 0; i < n; i++) setPose(T, i, rng);
    assert.equal(writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0), true);
    assertSlot(T, capture, Atomics.load(capture.sync, CAPTURE_SYNC.READY), `capture ${k}`);
  }
});

test('E-699: a move copies x and y only, a turn rotC, rotS and z only, into each slot once', async () => {
  const rng = mulberry32(0x699);
  // Two blocks of sixteen and a tail: the kernel's vector blocks and its entity-at-a-time end.
  const n = 37;
  const { T, capture, sources } = await makeMemory(n, rng);
  setCaptureRanges(capture, [{ startIndex: 0, endIndex: n }]);
  for (let i = 0; i < n; i++) {
    T._poseMoved[i] = 1;
    T._poseTurned[i] = 1;
    T.active[i] = 1;
  }
  for (let k = 0; k < 2 * CAPTURE_SLOTS; k++) writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
  // Every slot's copy of every entity's pose, marked by hand: a group the capture writes over shows.
  const SENTINEL = -12345;
  const paint = () => {
    for (const slot of capture.slots) for (const c of POSE) slot[c].fill(SENTINEL);
  };
  const movers = [3, 16, 17, 31, 36];
  const turners = [4, 17, 20, 35];
  for (const [label, list, group, write] of [
    ['move', movers, '_poseMoved', (i) => setPlace(T, i, rng)],
    ['turn', turners, '_poseTurned', (i) => setTurn(T, i, rng)],
  ]) {
    paint();
    for (const i of list) {
      write(i);
      T[group][i] = 1;
    }
    for (let k = 0; k < CAPTURE_SLOTS; k++) writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
    const copied = label === 'move' ? ['x', 'y'] : ['rotC', 'rotS', 'z'];
    for (let s = 0; s < CAPTURE_SLOTS; s++) {
      const slot = capture.slots[s];
      for (let i = 0; i < n; i++) {
        for (const c of POSE) {
          const want = list.includes(i) && copied.includes(c) ? T[c][i] : SENTINEL;
          if (!Object.is(slot[c][i], Math.fround(want))) assert.fail(`${label}: slot ${s} ${c} of ${i} is ${slot[c][i]}`);
        }
      }
    }
    // Copied into each slot: three captures more copy nothing.
    paint();
    for (let k = 0; k < CAPTURE_SLOTS; k++) writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
    for (const slot of capture.slots) for (const c of POSE) assert.equal(slot[c].every((v) => v === SENTINEL), true, `${label}: ${c} not copied again`);
  }
});

test('E-699: before a ring of whole copies, both groups\' marks are taken into every slot\'s pending bits', async () => {
  const rng = mulberry32(0x6991);
  const n = 20;
  const { T, capture, sources } = await makeMemory(n, rng);
  setCaptureRanges(capture, [{ startIndex: 0, endIndex: n }]);
  T.active.fill(1);
  T._poseMoved.fill(0);
  T._poseTurned.fill(0);
  for (let k = 0; k < 2 * CAPTURE_SLOTS; k++) writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
  T._posePending.fill(0);
  wholeCaptures(capture);
  T._poseMoved[2] = 1;
  T._poseTurned[5] = 1;
  T._poseMoved[9] = 1;
  T._poseTurned[9] = 1;
  writeCapture(capture, sources, 0, clock, null, null, 0, null, 0, 0, 0);
  assert.equal(T._poseMoved[2] | T._poseTurned[5] | T._poseMoved[9] | T._poseTurned[9], 0, 'taken');
  assert.equal(T._posePending[2], 0b000111, 'x and y pending in every slot');
  assert.equal(T._posePending[5], 0b111000, 'rotC, rotS and z pending in every slot');
  assert.equal(T._posePending[9], 0b111111, 'both');
  assert.equal(T._posePending[3], 0, 'nothing else');
});
