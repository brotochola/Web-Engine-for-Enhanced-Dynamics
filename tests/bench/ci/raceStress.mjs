#!/usr/bin/env node
/**
 * The engine's cross-thread protocols hammered by real threads, to find what a weakly ordered CPU (ARM: phones, Apple's
 * chips) breaks and x86 hides. x86 keeps stores in order and loads in order; ARM keeps neither between plain accesses,
 * so a protocol that leans on that order works on every machine the engine was measured on and tears on those.
 *
 *   node tests/bench/ci/raceStress.mjs [--seconds 10] [--only camera,childList] [--output file.json] [--rounds 1]
 *
 * Each case runs the shipped functions (imported from src/) in one or more writer threads, the reader on this thread, concurrently for --seconds, and counts the reads
 * the protocol ACCEPTED as whole whose fields came from two writes (`bad`).
 *
 * Kinds of case:
 *   control  not engine code. `plainMessage` (a flag and its data, both plain) and `seqlock*` (the engine's seqlock
 *            shape on data spread over many lines) say whether this machine shows the reorderings at all. A machine
 *            whose controls read 0 says nothing about the engine cases.
 *   engine   shipped code. Any `bad` is a bug. Exit 1.
 *   variant  a protocol with one side changed, to find what mends it: never fails the run.
 *   info     shipped code that returns unchecked values on purpose: compare its rate with x86's.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

import { Camera } from '../../../src/core/camera.js';
import { GameObject } from '../../../src/core/gameObject.js';
import { bindMovedBodies, copyMovedBodies, createMovedBodiesSab, publishMovedBodies, readMovedBodiesHeader }
  from '../../../src/box2d/box2dMovedBodies.js';
import { bindCommandRing, createCommandRingSab, drainCommandRing, enqueueSetVelocity }
  from '../../../src/box2d/box2dCommandRing.js';
import { bindContactHitRing, closeContactHitBatch, createContactHitRingSab, drainContactHitRing, openContactHitBatch, publishContactHit }
  from '../../../src/box2d/box2dContactHitRing.js';
import { bindContactRing, closeContactBatch, createContactRingSab, drainContactRing, openContactBatch, publishContactEvent }
  from '../../../src/box2d/box2dContactRing.js';
import { bindJointBreakRing, closeJointBreakBatch, createJointBreakRingSab, drainJointBreakRing, openJointBreakBatch, publishJointBreak }
  from '../../../src/box2d/box2dJointBreakRing.js';
import { bindFrameClock, createFrameClockBuffer, publishFrame, readFrame, readSlot, stampStep }
  from '../../../src/util/frameClock.js';
import { addFrame, bindFrameTotals, createFrameTotalsBuffer, readTotals } from '../../../src/util/frameTotals.js';
import { bindImpactRing, createImpactRing, drainImpacts, IMPACT_FLOATS, publishImpacts } from '../../../src/util/impactRing.js';
import { LivingList, LivingSource, newLivingFrame } from '../../../src/core/livingList.js';
import { listLive } from '../../../src/util/liveList.js';
import { memoryFence } from '../../../src/util/memoryFence.js';
import { createMessageInbox, createMessageViews, drainMessages, pushMessage } from '../../../src/util/messageRing.js';
import { bindNavRequestRing, createNavRequestRings, drainNavRequests, pushNavRequest }
  from '../../../src/util/navRequestRing.js';
import { bindSpawnCommandRing, createSpawnCommandRingSab, drainSpawnCommands, tryPushSpawn }
  from '../../../src/util/spawnCommandRing.js';
import { ChildLinks, CHILD_BODYLESS } from '../../../src/core/childLinks.js';
import { popU16, pushU16, resetU16 } from '../../../src/util/atomicFreeList.js';
import { LINK_LIST_COUNT, LINK_LIST_SEQ } from '../../../src/components/transformLayout.js';
import { parseArgs, pickNamed } from '../microbenchHelpers.mjs';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..', '..');

/** Busy work between two writes, so the reader finds the protocol idle often enough to accept a read. */
let sink = 0;
function pause(n) {
  for (let i = 0; i < n; i++) sink = (sink + i) | 0;
}

/** `stop` is read once in 32 turns: an Atomics.load every turn would order the loop's plain accesses itself. */
function loop(stop, turn) {
  let k = 0;
  for (;;) {
    if ((k & 31) === 0 && Atomics.load(stop, 0) !== 0) return k;
    turn(k);
    k++;
  }
}

/**
 * ChildLinks.publish as shipped (src/core/childLinks.js: logic publishes the list since N-711; until then physics did,
 * from a closure whose text this case had to copy). Returns publish(list, queued, count): `entries` is the most the list
 * holds, each of them a body-less child.
 */
function shippedPublishChildList(words, published, entries) {
  const links = new ChildLinks();
  links.words = words;
  links.published = published;
  links.kind = new Uint8Array(entries).fill(CHILD_BODYLESS);
  return (list, queued, count) => {
    links.list = list;
    links.queued = queued;
    links.count = count;
    links.publish();
  };
}

/** The camera's words a drawn frame reads (every one but the deadzone and the shake, which no camera write sets). */
const CAMERA_WORDS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 15];
const LIST_N = 2000;
const SEQ_F64 = 128;
/** The born lists' entities, the fields a spawn writes in each, and the Int32s from one to the next: a line. */
const BORN = 64;
const BORN_FIELDS = 6;
const BORN_STRIDE = 16;

/**
 * name → { kind, writers, setup() → shared (buffers only), prepare(shared, id) → a writer's state (before the clock
 * starts; its `hello` goes to the reader), write(shared, stop, id, state), read(shared, deadline, hellos) → counts }.
 * `accepted` counts the reads the protocol called whole, `bad` those whose fields disagree.
 */
export const CASES = {
  plainMessage: {
    kind: 'control',
    writers: 1,
    setup: () => ({ sab: new SharedArrayBuffer(64 * 64) }),
    write({ sab }, stop) {
      const w = new Int32Array(sab);
      return loop(stop, (k) => {
        w[16 * 17] = k;
        w[0] = k;
      });
    },
    read({ sab }, until) {
      const w = new Int32Array(sab);
      let reads = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 4096; i++) {
          const flag = w[0];
          const data = w[16 * 17];
          if (((data - flag) | 0) < 0) bad++;
        }
        reads += 4096;
      }
      return { reads, accepted: reads, bad };
    },
  },
  seqlockAdd: seqlockControl((words) => Atomics.add(words, 0, 1), (words) => Atomics.add(words, 0, 1)),
  seqlockStore: seqlockControl(
    (words) => Atomics.store(words, 0, (words[0] + 1) | 0),
    (words) => Atomics.store(words, 0, (words[0] + 1) | 0),
  ),
  camera: {
    kind: 'engine',
    writers: 1,
    setup: () => ({ sab: new SharedArrayBuffer(256) }),
    // What a drawn frame reads of the camera's words (readDrawnWords: under the camera's lock).
    write({ sab }, stop) {
      const data = new Float32Array(sab, 0, Camera.FLOAT_COUNT);
      Camera.initialize(data, 100, 100);
      return loop(stop, (k) => {
        const v = (k & 0xfffff) + 1; // never 0: 0 is the words before any write
        Camera._followWriteBegin();
        for (const i of CAMERA_WORDS) data[i] = v;
        Camera._followWriteEnd();
        pause(60);
      });
    },
    read({ sab }, until) {
      const data = new Float32Array(sab, 0, Camera.FLOAT_COUNT);
      Camera.initialize(data, 100, 100);
      const words = new Float64Array(Camera._words.length);
      let reads = 0;
      let accepted = 0;
      let bad = 0;
      let last = -1;
      while (performance.now() < until) {
        for (let i = 0; i < 1024; i++) {
          Camera._readWords(data, words);
          reads++;
          const v = words[CAMERA_WORDS[0]];
          // Nothing new, or the writer was busy (the last whole set), or nothing written yet: the words as
          // Camera.initialize left them (the target zoom 1, the rest 0), not a set of this case's writes.
          if (v === last || v === 0) continue;
          last = v;
          accepted++;
          for (const w of CAMERA_WORDS) {
            if (words[w] !== v) {
              bad++;
              break;
            }
          }
        }
      }
      return { reads, accepted, bad };
    },
  },
  cameraDrawn: {
    kind: 'engine',
    writers: 1,
    setup: () => ({ sab: new SharedArrayBuffer(256) }),
    // The drawn camera pre-render publishes (stepDrawnCamera's _publishDrawn) as the getters read it (_readDrawn).
    write({ sab }, stop) {
      const data = new Float32Array(sab, 0, Camera.FLOAT_COUNT);
      Camera.initialize(data, 100, 100);
      const out = new Float64Array(4);
      return loop(stop, (k) => {
        const v = (k & 0xfffff) + 1;
        out[0] = v;
        out[1] = v;
        out[2] = v;
        Camera._drawn[4] = v;
        Camera._drawn[5] = v;
        Camera._publishDrawn(out);
        pause(60);
      });
    },
    read({ sab }, until) {
      const data = new Float32Array(sab, 0, Camera.FLOAT_COUNT);
      Camera.initialize(data, 100, 100);
      const r = Camera._drawnRead;
      let reads = 0;
      let accepted = 0;
      let bad = 0;
      let last = -1;
      while (performance.now() < until) {
        for (let i = 0; i < 1024; i++) {
          const whole = Camera._readDrawn();
          reads++;
          if (!whole || r[0] === last) continue;
          last = r[0];
          accepted++;
          if (r[1] !== r[0] || r[2] !== r[0] || r[3] !== r[0] || r[4] !== r[0]) bad++;
        }
      }
      return { reads, accepted, bad };
    },
  },
  timeScale: {
    kind: 'engine',
    writers: 1,
    setup: () => ({ sab: new SharedArrayBuffer(64) }),
    // The base and the time it was taken, under the clock's lock as _rebaseSim writes them; readSimNow's protocol is read
    // through readSimNow itself with the clock stopped, so it returns the base it read.
    write({ sab }, stop) {
      new Float32Array(sab, 0, 1)[0] = 1;
      const seq = new Int32Array(sab, 4, 1);
      const base = new Float64Array(sab, 8, 2);
      return loop(stop, (k) => {
        for (;;) {
          const v = Atomics.load(seq, 0);
          if ((v & 1) === 0 && Atomics.compareExchange(seq, 0, v, v + 1) === v) break;
        }
        memoryFence();
        base[0] = k;
        base[1] = k;
        Atomics.add(seq, 0, 1);
        pause(60);
      });
    },
    // timeScale.js's read loop, its accesses in its order.
    read({ sab }, until) {
      const seq = new Int32Array(sab, 4, 1);
      const now = new Float64Array(sab, 8, 2);
      const view = new Float32Array(sab, 0, 1);
      let reads = 0;
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 1024; i++) {
          reads++;
          const before = Atomics.load(seq, 0);
          if (before & 1) continue;
          const base = now[0];
          const at = now[1];
          const scale = view[0];
          memoryFence();
          if (Atomics.load(seq, 0) !== before) continue;
          accepted++;
          if (base !== at || scale > 1) bad++;
        }
      }
      return { reads, accepted, bad };
    },
  },
  // The camera's seqlock with one side changed, to find what mends it (writer, reader):
  //   plain   as shipped: plain stores after the odd mark; plain loads, then the mark again
  //   fence   an atomic read-modify-write on a private word between the data and the mark (a full barrier on ARM)
  //   atomic  the data itself through Atomics, as Int32 (what the language's memory model asks for)
  //   rmw     the second mark read as Atomics.add(seq, 0, 0)
  seqPlainPlain: cameraVariant('plain', 'plain'),
  seqPlainFence: cameraVariant('plain', 'fence'),
  seqPlainRmw: cameraVariant('plain', 'rmw'),
  seqPlainAtomic: cameraVariant('plain', 'atomic'),
  seqFencePlain: cameraVariant('fence', 'plain'),
  seqFenceFence: cameraVariant('fence', 'fence'),
  seqAtomicAtomic: cameraVariant('atomic', 'atomic'),
  frameClockSlot: {
    kind: 'engine',
    writers: 1,
    setup: () => ({ sab: createFrameClockBuffer() }),
    write({ sab }, stop) {
      const view = bindFrameClock(sab);
      const times = new Float64Array(2);
      return loop(stop, (k) => {
        times[0] = k + 1;
        times[1] = k + 1.5;
        stampStep(view, 7, times);
        pause(60);
      });
    },
    read({ sab }, until) {
      const view = bindFrameClock(sab);
      let reads = 0;
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 1024; i++) {
          reads++;
          const r = readSlot(view, 7);
          if (!r || r.start === 0) continue;
          accepted++;
          if (r.end !== r.start + 0.5) bad++;
        }
      }
      return { reads, accepted, bad };
    },
  },
  frameClockHeader: {
    // info, not engine: readFrame gives up after 8 tries and returns an unchecked pair (a writer preempted between its
    // two marks), so x86 reads a few bad ones too (8 in a million). Compare the machines' rates.
    kind: 'info',
    writers: 1,
    setup: () => ({ sab: createFrameClockBuffer() }),
    write({ sab }, stop) {
      const view = bindFrameClock(sab);
      let gen = 0;
      return loop(stop, () => {
        gen = publishFrame(view, gen + 1);
        pause(400);
      });
    },
    read({ sab }, until) {
      const view = bindFrameClock(sab);
      let reads = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 1024; i++) {
          reads++;
          const r = readFrame(view);
          if (r.t0 !== r.gen) bad++;
        }
      }
      return { reads, accepted: reads, bad };
    },
  },
  frameTotals: {
    kind: 'engine',
    writers: 1,
    setup: () => ({ sab: createFrameTotalsBuffer() }),
    write({ sab }, stop) {
      const view = bindFrameTotals(sab);
      return loop(stop, () => {
        addFrame(view, 3, 1, 0, 0);
        pause(3000);
      });
    },
    read({ sab }, until) {
      const view = bindFrameTotals(sab);
      let reads = 0;
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 64; i++) {
          reads++;
          const r = readTotals(view, 3);
          if (!r) continue;
          accepted++;
          if (r.stepSum !== r.frames || r.hist[8] !== r.frames) bad++;
        }
      }
      return { reads, accepted, bad };
    },
  },
  movedBodies: {
    kind: 'engine',
    writers: 1,
    setup: () => ({ sab: createMovedBodiesSab(LIST_N * 2) }),
    write({ sab }, stop) {
      bindMovedBodies(sab);
      const asleep = new Uint8Array(LIST_N);
      const lists = [0, 1].map((parity) => Int32Array.from({ length: LIST_N }, (_, i) => i * 2 + parity));
      return loop(stop, (k) => {
        publishMovedBodies(lists[k & 1], asleep, LIST_N, null, 0, null);
        pause(6000);
      });
    },
    read({ sab }, until) {
      bindMovedBodies(sab);
      const out = new Int32Array(3);
      const dst = new Int32Array(LIST_N * 2);
      let reads = 0;
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 64; i++) {
          reads++;
          readMovedBodiesHeader(out);
          if (out[2] < 0 || out[1] === 0) continue;
          if (!copyMovedBodies(dst, out[1], out[2])) continue;
          accepted++;
          if (out[1] !== LIST_N || !wholeParity(dst, LIST_N)) bad++;
        }
      }
      return { reads, accepted, bad };
    },
  },
  childList: {
    kind: 'engine',
    writers: 1,
    setup: () => ({ words: new SharedArrayBuffer(64), list: new SharedArrayBuffer(LIST_N * 4) }),
    write({ words, list }, stop) {
      const publish = shippedPublishChildList(new Int32Array(words), new Int32Array(list), LIST_N);
      const queued = new Uint8Array(LIST_N * 2);
      const lists = [0, 1].map((parity) => Int32Array.from({ length: LIST_N }, (_, i) => i * 2 + parity));
      return loop(stop, (k) => {
        publish(lists[k & 1], queued, LIST_N);
        pause(4000);
      });
    },
    // preRenderWorker._composeChildren's accesses, in its order: the sequence, the count, the list, the sequence again
    // (the method itself composes poses between them).
    read({ words, list }, until) {
      const w = new Int32Array(words);
      const l = new Int32Array(list);
      const dst = new Int32Array(LIST_N);
      let reads = 0;
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 64; i++) {
          reads++;
          const seq = Atomics.load(w, LINK_LIST_SEQ);
          const count = (seq & 1) === 0 ? Atomics.load(w, LINK_LIST_COUNT) : 0;
          if (count === 0) continue;
          for (let k = 0; k < count; k++) dst[k] = l[k];
          memoryFence();
          if (Atomics.load(w, LINK_LIST_SEQ) !== seq) continue;
          accepted++;
          if (count !== LIST_N || !wholeParity(dst, LIST_N)) bad++;
        }
      }
      return { reads, accepted, bad };
    },
  },
  messageRing: {
    kind: 'engine',
    writers: 2,
    // DX-MESSAGES: records of any length; each writer's lengths cycle 1..6 (the skip records at the lap's end race too).
    setup: () => ({ sab: createMessageInbox(1024) }),
    write({ sab }, stop, id) {
      const i32 = new Int32Array(sab);
      const f64 = new Float64Array(sab);
      const src = new Float64Array(6);
      let sent = 0;
      loop(stop, () => {
        const v = sent & 0xfffffff;
        const n = 1 + (v % 6);
        src[0] = id;
        for (let k = 1; k < n; k++) src[k] = v + k;
        if (pushMessage(i32, f64, v, v & 0xffff, 7, src, n)) sent++;
      });
      return sent;
    },
    read({ sab }, until) {
      const i32 = new Int32Array(sab);
      const f64 = new Float64Array(sab);
      const views = createMessageViews();
      const next = [0, 0];
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 64; i++) {
          drainMessages(i32, f64, views, (target, gen, kind, numbers) => {
            accepted++;
            const from = numbers[0];
            const want = next[from] & 0xfffffff;
            next[from]++;
            let ok = target === want && kind === 7 && gen === (want & 0xffff) && numbers.length === 1 + (want % 6);
            for (let k = 1; ok && k < numbers.length; k++) ok = numbers[k] === want + k;
            if (!ok) bad++;
          });
        }
      }
      return { reads: accepted, accepted, bad };
    },
  },
  spawnRing: {
    kind: 'engine',
    writers: 2,
    setup: () => ({ sab: createSpawnCommandRingSab(256) }),
    write({ sab }, stop, id) {
      bindSpawnCommandRing(sab);
      let sent = 0;
      loop(stop, () => {
        const v = sent & 0x3fffff;
        if (tryPushSpawn(v, v, v, -v, id)) sent++;
      });
      return sent;
    },
    read({ sab }, until) {
      bindSpawnCommandRing(sab);
      const next = [0, 0];
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 64; i++) {
          drainSpawnCommands((kind, typeId, index, x, y, owner) => {
            accepted++;
            const want = next[owner]++ & 0x3fffff;
            if (typeId !== want || index !== want || x !== want || y !== -want) bad++;
          });
        }
      }
      return { reads: accepted, accepted, bad };
    },
  },
  commandRing: {
    kind: 'engine',
    writers: 2,
    setup: () => ({ sab: createCommandRingSab(256) }),
    write({ sab }, stop, id) {
      bindCommandRing(sab);
      let sent = 0;
      loop(stop, () => {
        const v = sent & 0x3fffff;
        if (enqueueSetVelocity(id, v, -v)) sent++;
      });
      return sent;
    },
    read({ sab }, until) {
      const i32 = new Int32Array(sab);
      const f32 = new Float32Array(sab);
      const next = [0, 0];
      let accepted = 0;
      let bad = 0;
      const handlers = {
        setVelocity(entity, vx, vy) {
          accepted++;
          const want = next[entity]++ & 0x3fffff;
          if (vx !== want || vy !== -want) bad++;
        },
      };
      while (performance.now() < until) for (let i = 0; i < 64; i++) drainCommandRing(i32, f32, handlers);
      return { reads: accepted, accepted, bad };
    },
  },
  contactRing: eventRing(
    () => createContactRingSab(256),
    bindContactRing,
    { open: openContactBatch, write: (v) => publishContactEvent(v, v, v, v, v), close: closeContactBatch },
    (i32, cursor, take) => drainContactRing(i32, cursor, (kind, a, b, genA, genB) => {
      take(kind, a === kind && b === kind && genA === kind && genB === kind);
    }),
  ),
  contactHitRing: eventRing(
    () => createContactHitRingSab(256),
    bindContactHitRing,
    { open: openContactHitBatch, write: (v) => publishContactHit(v, v, v, v, v, v, v, v, v), close: closeContactHitBatch },
    (i32, cursor, take) => drainContactHitRing(i32, cursor, (a, b, genA, genB, px, py, nx, ny, speed) => {
      take(a, b === a && genA === a && genB === a && px === a && py === a && nx === a && ny === a && speed === a);
    }),
  ),
  jointBreakRing: eventRing(
    () => createJointBreakRingSab(64),
    bindJointBreakRing,
    { open: openJointBreakBatch, write: (v) => publishJointBreak(v, v, v, v, v, v), close: closeJointBreakBatch },
    (i32, cursor, take) => drainJointBreakRing(i32, cursor, (joint, a, b, genA, genB, revision) => {
      take(joint, a === joint && b === joint && genA === joint && genB === joint && revision === joint);
    }),
  ),
  navRing: {
    kind: 'engine',
    writers: 1,
    setup: () => ({ sab: createNavRequestRings(1) }),
    write({ sab }, stop) {
      const ring = bindNavRequestRing(sab, 0);
      let sent = 0;
      loop(stop, () => {
        if (pushNavRequest(ring, sent | 0, ~sent)) sent = (sent + 1) | 0;
      });
      return sent;
    },
    read({ sab }, until) {
      const ring = bindNavRequestRing(sab, 0);
      let want = 0;
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 64; i++) {
          drainNavRequests(ring, (a, b) => {
            accepted++;
            if (a !== want || b !== ~want) bad++;
            want = (want + 1) | 0;
          });
        }
      }
      return { reads: accepted, accepted, bad };
    },
  },
  // E-726: a logic worker lists who lives (LivingList) while another one's spawns end (GameObject._entityBorn); and with
  // a plain store of the byte and no fence after the scan.
  bornList: bornListCase('engine', (i) => GameObject._entityBorn({ entityType: 0 }, i), (list) => {
    newLivingFrame();
    return list.look().ids;
  }),
  bornListPlain: bornListCase('control', (i) => { GameObject._liveOwner[i] = GameObject._logicOwner[i] + 1; }, (list) => {
    const { bytes, words, value } = list.source;
    const ids = list.reserve();
    ids[0] = listLive(bytes, words, value, 0, BORN, ids, 0);
    return ids;
  }),
  impactRing: {
    kind: 'engine',
    writers: 1,
    // N-734: the misc worker's impacts, through the drain a logic worker calls. Frames of 1 to 64 impacts, and a reader
    // that takes longer over one than the writer: it is lapped in mid drain all the time, and goes on from the oldest that
    // is whole. Impact v carries v in every field, as many bits of it as the field holds.
    setup: () => ({ sab: createImpactRing(64) }),
    write({ sab }, stop) {
      bindImpactRing(sab);
      const src = new Float32Array(64 * IMPACT_FLOATS);

      let sent = 0;
      loop(stop, (k) => {
        const impacts = 1 + ((k * 7) % 64);
        for (let w = 0; w < impacts * IMPACT_FLOATS; w += IMPACT_FLOATS) {
          const v = sent & IMPACT_VALUES;
          src[w] = src[w + 1] = src[w + 2] = src[w + 3] = v;
          src[w + 4] = v & 0x7fff;
          src[w + 5] = v & 0xff;
          sent = (sent + 1) | 0;
        }
        publishImpacts(src, impacts);
        pause(20 * impacts);
      });
      return sent;
    },
    read({ sab }, until) {
      const ring = new Int32Array(sab);
      let cursor = 0;
      let accepted = 0;
      let lost = 0;
      let bad = 0;
      let last = -1;
      const take = (impacts, words) => {
        for (let w = 0; w < words; w += IMPACT_FLOATS) {
          const v = impacts[w];
          const whole = impacts[w + 1] === v && impacts[w + 2] === v && impacts[w + 3] === v
            && impacts[w + 4] === (v & 0x7fff) && impacts[w + 5] === (v & 0xff);
          // After the last one heard: the next, or further on when some were lost.
          const ahead = (v - last) & IMPACT_VALUES;
          if (!whole || ahead === 0 || ahead > IMPACT_VALUES >> 1) bad++;
          last = v;
          accepted++;
          pause(20 + (accepted & 63));
        }
      };
      while (performance.now() < until) {
        for (let i = 0; i < 64; i++) {
          const drained = drainImpacts(ring, cursor, take);
          cursor = drained.nextCursor;
          lost += drained.lost;
          if (((accepted + lost) | 0) !== cursor) bad++; // each is heard, or counted lost
        }
      }
      return { reads: accepted, accepted, bad, lost };
    },
  },
  slotReuse: slotReuse('engine'),
  slotReuseNoWait: slotReuse('variant', { wait: false }),
  slotReuseNoLives: slotReuse('variant', { lives: false }),
  slotTwoLogics: slotTwoLogics('engine'),
  slotTwoLogicsNoWait: slotTwoLogics('variant', { wait: false }),
};

/** The impactRing case's numbers: whole in a float32. */
const IMPACT_VALUES = 0xfffff;

/**
 * E-726: births on one thread, `born(i)` the end of each, and another that lists who lives (`look(list)`: the ids after
 * their count) and reads the fields of everyone it listed. Round r writes r in every field of an entity and then ends its
 * birth with a byte of the round's own (its owner's index moves with r), so the reader knows whom it is after and nobody
 * has to die between two rounds. A field under r in an entity listed for r is one of the life before; one over it, of a
 * round begun since.
 */
function bornListCase(kind, born, look) {
  const OWNERS = 200;
  return {
    kind,
    writers: 1,
    setup: () => ({
      live: new SharedArrayBuffer(BORN),
      fields: new SharedArrayBuffer(BORN * BORN_FIELDS * BORN_STRIDE * 4),
      round: new SharedArrayBuffer(64),
      versions: new SharedArrayBuffer(64),
    }),
    write(shared, stop) {
      const fields = new Int32Array(shared.fields);
      const round = new Int32Array(shared.round);
      const owners = new Uint8Array(BORN);
      GameObject._liveOwner = new Uint8Array(shared.live);
      GameObject._logicOwner = owners;
      GameObject.typeListVersions = new Int32Array(shared.versions);
      return loop(stop, (k) => {
        const r = k + 1;
        Atomics.store(round, 0, r);
        for (let i = 0; i < BORN; i++) {
          const at = i * BORN_FIELDS * BORN_STRIDE;
          for (let f = 0; f < BORN_FIELDS; f++) fields[at + f * BORN_STRIDE] = r;
          owners[i] = r % OWNERS;
          born(i);
        }
      });
    },
    read(shared, until) {
      const fields = new Int32Array(shared.fields);
      const round = new Int32Array(shared.round);
      const source = new LivingSource(new Uint8Array(shared.live), 0);
      const list = new LivingList([{ entityType: 0, startIndex: 0, poolSize: BORN }], source);
      GameObject.typeListVersions = null; // made at every look
      let reads = 0;
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let turn = 0; turn < 256; turn++) {
          reads++;
          const r = Atomics.load(round, 0);
          source.value = 1 + (r % OWNERS);
          const ids = look(list);
          const n = ids[0];
          accepted += n;
          // The last ones first, and of each the field written last: the latest stores.
          for (let k = n; k > 0; k--) {
            const at = ids[k] * BORN_FIELDS * BORN_STRIDE;
            for (let f = BORN_FIELDS - 1; f >= 0; f--) {
              if (((fields[at + f * BORN_STRIDE] - r) | 0) < 0) {
                bad++;
                break;
              }
            }
          }
        }
      }
      return { reads, accepted, bad };
    },
  };
}

/** Every entry of one of the writer's two lists (even slots or odd ones), in its order. */
function wholeParity(dst, n) {
  const parity = dst[0] & 1;
  for (let i = 0; i < n; i++) if (dst[i] !== i * 2 + parity) return false;
  return true;
}

/**
 * N-732: one of physics' event rings (contacts, hits, joint breaks): one producer that never waits for its readers, each
 * with a cursor of its own. It publishes steps of 1 to 40 events. Every field of event v holds v, so one handed on with
 * the fields of two shows, and so does one handed on out of its order. The reader takes longer over an event than the
 * producer: it is lapped in mid drain all the time, which is where a record changes under it.
 */
function eventRing(create, bind, { open, write, close }, drain) {
  const VALUES = 0xfffff; // whole in a float32
  return {
    kind: 'engine',
    writers: 1,
    setup: () => ({ sab: create() }),
    write({ sab }, stop) {
      bind(sab);
      let sent = 0;
      loop(stop, (k) => {
        const events = 1 + ((k * 7) % 40);
        open(events);
        for (let i = 0; i < events; i++) {
          write(sent & VALUES);
          sent = (sent + 1) | 0;
          pause(20);
        }
        close();
      });
      return sent;
    },
    read({ sab }, until) {
      const i32 = new Int32Array(sab);
      let cursor = 0;
      let at = 0;
      let accepted = 0;
      let bad = 0;
      let laps = 0;
      const take = (value, whole) => {
        accepted++;
        if (!whole || value !== (at & VALUES)) bad++;
        at = (at + 1) | 0;
        pause(20 + (accepted & 63));
      };
      while (performance.now() < until) {
        for (let i = 0; i < 64; i++) {
          at = cursor;
          const r = drain(i32, cursor, take);
          cursor = r.nextCursor;
          if (r.overrun) laps++;
        }
      }
      return { reads: accepted, accepted, bad, laps };
    },
  };
}

/**
 * N-744: a slot that changes hands while Box2D steps. The writer is the physics worker as shipped (physicsWorkerBodies.mjs),
 * stepping as fast as it can; the reader is a logic world (saveWorld.mjs) whose entities die and are born again in their
 * slots, by turns one after another and all at once, by the engine's own despawn and spawn. Each is born on a line of its
 * own (its y) and moves along it, so another y in its columns, in its spawn or at its end, is of the slot's last body: an
 * export that landed over its place, or a body made from one. `accepted`: the lives that had a body, whose slot was raced
 * for as they ended.
 * `lives: false`: Box2D's exports do not look at a slot's life, as before N-744. `wait: false`: they do, and the spawn does
 * not wait for one that has looked and not written yet.
 */
function slotReuse(kind, { lives = true, wait = true } = {}) {
  const SLOTS = 64;
  return {
    kind,
    writers: 1,
    async setup() {
      const { BOX2D_MEMORY_MB_DEFAULT } = await import('../../../src/box2d/box2dMemory.js');
      const pages = BOX2D_MEMORY_MB_DEFAULT * 16;
      return { memory: new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true }) };
    },
    async prepare({ memory }) {
      const { bootPhysicsBodies } = await import('../../helpers/physicsWorkerBodies.mjs');
      const physics = bootPhysicsBodies(SLOTS, { memory, physics: { gravity: { x: 0, y: 0 }, sleeping: false } });
      if (!lives) physics.fn('bind_entity_lives')(0);
      const { ready, init: { buffers } } = physics;
      return { physics, hello: { ready, buffers, livesAt: physics.fn('get_body_lives_byte_offset')() } };
    },
    write(_shared, stop, _id, { physics }) {
      return loop(stop, () => {
        physics.step();
        physics.posted.length = physics.wasmCalls.length = 0;
      });
    },
    async read({ memory }, until, [{ ready, buffers, livesAt }]) {
      const { buildSaveWorld } = await import('../../helpers/saveWorld.mjs');
      const { GameObject } = await import('../../../src/core/gameObject.js');
      const { Transform } = await import('../../../src/components/transform.js');
      const { RigidBody } = await import('../../../src/components/rigidBody.js');
      const { Collider } = await import('../../../src/components/collider.js');
      const { bindBodySyncBuffers } = await import('../../../src/box2d/box2dBodySync.js');
      const { bindColumnWriters } = await import('../../../src/box2d/columnWriters.js');
      let bad = 0;
      class Reborn extends GameObject {
        static components = [RigidBody, Collider];
        onSpawned({ y }) {
          this.collider.radius = 1;
          Collider.collisionMask[this.index] = 0;
          pause(400);
          if (Transform.y[this.index] !== y) bad++;
        }
      }
      const { logic } = await buildSaveWorld([{ class: Reborn, pool: SLOTS, live: 0 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
      for (const C of [Transform, RigidBody, Collider]) {
        const at = buffers.componentDataByte[C.name];
        const bytes = C.getBufferSize(SLOTS);
        new Uint8Array(memory.buffer, at, bytes).set(new Uint8Array(C.sharedBuffer, C.sharedBufferByte, bytes));
        C.initializeArrays(memory.buffer, SLOTS, at);
      }
      bindBodySyncBuffers(buffers);
      logic.reportReady = () => {}; // this world has no page to load
      logic.handleCustomMessage(ready);
      if (!wait) bindColumnWriters(null);
      const bodyLives = new Int32Array(memory.buffer, livesAt, SLOTS);
      const lines = new Int32Array(SLOTS);
      let line = 0;
      let reads = 0;
      let accepted = 0;
      const end = (i) => {
        if (Transform.active[i] !== 1) return;
        reads++;
        if (Atomics.load(bodyLives, i) === Transform.life[i]) accepted++;
        if (Transform.y[i] !== lines[i]) bad++;
        Reborn.despawn(i);
      };
      const begin = () => {
        line = (line & 0xffff) + 1;
        lines[GameObject._spawnAt(Reborn, { x: 0, y: line, vx: 6000 }, -1, false)] = line;
      };
      while (performance.now() < until) {
        for (let i = 0; i < SLOTS; i++) {
          end(i);
          begin();
        }
        // Then as many born as died: the first of them waits for the exports, for all (waitForLastBody).
        for (let i = 0; i < SLOTS; i++) end(i);
        for (let i = 0; i < SLOTS; i++) begin();
      }
      return { reads, accepted, bad };
    },
  };
}

/**
 * N-744: a spawn's wait for Box2D's exports (columnWriters.js) when the lives end on one logic thread and begin on another:
 * one wait does for every life over by then, which the count that Transform.endLife moves on says. The first writer does
 * what a thread of Box2D's does (state_export.c), the second ends lives, and the reader begins them. A body writes the
 * number of its life in its slot, and so does the spawn: any other found there is of an export that looked at the slot
 * before it changed hands and wrote after. `accepted`: the lives born where another had been.
 * `wait: false`: the spawn does not wait.
 */
function slotTwoLogics(kind, { wait = true } = {}) {
  const SLOTS = 64;
  const PIECE = 16; // several in these slots; Box2D's are of 64 bodies (state_export.h, B2_WEED_WRITER_PIECE)
  const freeList = () => ({ top: new Int32Array(new SharedArrayBuffer(8)), links: new Uint16Array(new SharedArrayBuffer(SLOTS * 2)) });
  const bind = async ({ transform }) => {
    const { Transform } = await import('../../../src/components/transform.js');
    Transform.initializeArrays(transform, SLOTS);
    return Transform;
  };
  return {
    kind,
    writers: 2,
    async setup() {
      const { Transform } = await import('../../../src/components/transform.js');
      const free = freeList();
      resetU16(free.top, free.links, SLOTS);
      return {
        transform: new SharedArrayBuffer(Transform.getBufferSize(SLOTS)),
        words: new Int32Array(new SharedArrayBuffer(64)),
        column: new Int32Array(new SharedArrayBuffer(SLOTS * 4)),
        free,
        taken: freeList(),
      };
    },
    prepare: bind,
    write({ words, column, free, taken }, stop, id, Transform) {
      if (id === 1) {
        return loop(stop, () => {
          const i = popU16(taken.top, taken.links);
          if (i < 0) return;
          Transform.endLife(i);
          pushU16(free.top, free.links, i);
        });
      }
      const { life } = Transform;
      const bodyLives = new Int32Array(SLOTS);
      return loop(stop, (k) => {
        for (let i = 0; i < SLOTS; i++) bodyLives[i] = Atomics.load(life, i); // a step begins: a body for each life
        Atomics.add(words, 0, 1);
        for (let i = 0; i < SLOTS; i++) {
          if (i > 0 && i % PIECE === 0) Atomics.add(words, 0, 2);
          if ((bodyLives[i] & 1) === 0 || Atomics.load(life, i) !== bodyLives[i]) continue;
          pause((k + i) & 31);
          column[i] = bodyLives[i];
        }
        Atomics.add(words, 0, 1);
      });
    },
    async read(shared, until) {
      const { bindBodySyncBuffers, waitForLastBody } = await import('../../../src/box2d/box2dBodySync.js');
      const { bindColumnWriters } = await import('../../../src/box2d/columnWriters.js');
      const Transform = await bind(shared);
      const { life, links } = Transform;
      const { words, column, free, taken } = shared;
      bindBodySyncBuffers(null); // so physics may have any slot's last body
      bindColumnWriters(words.buffer, { byteOffset: 0, count: 1, stride: 16 });
      const born = new Int32Array(8);
      let reads = 0;
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        let n = 0;
        for (let i = 0; n < born.length && (i = popU16(free.top, free.links)) >= 0; n++) {
          Transform.beginLife(i);
          if (wait) waitForLastBody(i, links);
          column[i] = life[i];
          born[n] = i;
        }
        pause(300);
        for (let k = 0; k < n; k++) {
          const i = born[k];
          reads++;
          if (life[i] > 1) accepted++;
          if (column[i] !== life[i]) bad++;
          pushU16(taken.top, taken.links, i);
        }
      }
      bindColumnWriters(null);
      return { reads, accepted, bad };
    },
  };
}

/** The engine's seqlock shape (odd mark, plain data, even mark; read: mark, plain data, mark) over SEQ_F64 doubles. */
function seqlockControl(begin, end) {
  return {
    kind: 'control',
    writers: 1,
    setup: () => ({ sab: new SharedArrayBuffer(64 + SEQ_F64 * 8) }),
    write({ sab }, stop) {
      const words = new Int32Array(sab, 0, 16);
      const data = new Float64Array(sab, 64, SEQ_F64);
      return loop(stop, (k) => {
        begin(words);
        for (let i = 0; i < SEQ_F64; i++) data[i] = k;
        end(words);
        pause(300);
      });
    },
    read({ sab }, until) {
      const words = new Int32Array(sab, 0, 16);
      const data = new Float64Array(sab, 64, SEQ_F64);
      const copy = new Float64Array(SEQ_F64);
      let reads = 0;
      let accepted = 0;
      let bad = 0;
      while (performance.now() < until) {
        for (let i = 0; i < 256; i++) {
          reads++;
          const s = Atomics.load(words, 0);
          if (s & 1) continue;
          for (let k = 0; k < SEQ_F64; k++) copy[k] = data[k];
          if (Atomics.load(words, 0) !== s) continue;
          accepted++;
          for (let k = 1; k < SEQ_F64; k++) if (copy[k] !== copy[0]) { bad++; break; }
        }
      }
      return { reads, accepted, bad };
    },
  };
}

/** The camera's layout (8 fields, the mark at word 16) and accesses, its writer's and reader's order kept three ways. */
function cameraVariant(writer, reader) {
  const FIELDS = 8;
  const SEQ = 16;
  return {
    kind: 'variant',
    writers: 1,
    setup: () => ({ sab: new SharedArrayBuffer(256) }),
    write({ sab }, stop) {
      const f32 = new Float32Array(sab, 0, 17);
      const i32 = new Int32Array(sab, 0, 17);
      const fence = new Int32Array(new SharedArrayBuffer(4));
      const bits = new Float32Array(1);
      const asInt = new Int32Array(bits.buffer);
      if (writer === 'atomic') {
        return loop(stop, (k) => {
          bits[0] = k & 0xfffff;
          const v = asInt[0];
          Atomics.add(i32, SEQ, 1);
          for (let f = 0; f < FIELDS; f++) Atomics.store(i32, f, v);
          Atomics.add(i32, SEQ, 1);
          pause(60);
        });
      }
      const fenced = writer === 'fence';
      return loop(stop, (k) => {
        const v = k & 0xfffff;
        Atomics.add(i32, SEQ, 1);
        if (fenced) Atomics.add(fence, 0, 0);
        f32[0] = v;
        f32[1] = v;
        f32[2] = v;
        f32[3] = v;
        f32[4] = v;
        f32[5] = v;
        f32[6] = v;
        f32[7] = v;
        Atomics.add(i32, SEQ, 1);
        pause(60);
      });
    },
    read({ sab }, until) {
      const f32 = new Float32Array(sab, 0, 17);
      const i32 = new Int32Array(sab, 0, 17);
      const fence = new Int32Array(new SharedArrayBuffer(4));
      const counts = { reads: 0, accepted: 0, bad: 0 };
      const turn = reader === 'atomic' ? readAtomic : reader === 'fence' ? readFence : reader === 'rmw' ? readRmw : readPlain;
      while (performance.now() < until) for (let i = 0; i < 1024; i++) turn();
      return counts;

      function readPlain() {
        counts.reads++;
        const s = Atomics.load(i32, SEQ);
        if (s & 1) return;
        const a = f32[0], b = f32[1], c = f32[2], d = f32[3], e = f32[4], f = f32[5], g = f32[6], h = f32[7];
        if (Atomics.load(i32, SEQ) !== s) return;
        counts.accepted++;
        if (a !== b || a !== c || a !== d || a !== e || a !== f || a !== g || a !== h) counts.bad++;
      }
      function readFence() {
        counts.reads++;
        const s = Atomics.load(i32, SEQ);
        if (s & 1) return;
        const a = f32[0], b = f32[1], c = f32[2], d = f32[3], e = f32[4], f = f32[5], g = f32[6], h = f32[7];
        Atomics.add(fence, 0, 0);
        if (Atomics.load(i32, SEQ) !== s) return;
        counts.accepted++;
        if (a !== b || a !== c || a !== d || a !== e || a !== f || a !== g || a !== h) counts.bad++;
      }
      function readRmw() {
        counts.reads++;
        const s = Atomics.load(i32, SEQ);
        if (s & 1) return;
        const a = f32[0], b = f32[1], c = f32[2], d = f32[3], e = f32[4], f = f32[5], g = f32[6], h = f32[7];
        if (Atomics.add(i32, SEQ, 0) !== s) return;
        counts.accepted++;
        if (a !== b || a !== c || a !== d || a !== e || a !== f || a !== g || a !== h) counts.bad++;
      }
      function readAtomic() {
        counts.reads++;
        const s = Atomics.load(i32, SEQ);
        if (s & 1) return;
        const a = Atomics.load(i32, 0), b = Atomics.load(i32, 1), c = Atomics.load(i32, 2), d = Atomics.load(i32, 3);
        const e = Atomics.load(i32, 4), f = Atomics.load(i32, 5), g = Atomics.load(i32, 6), h = Atomics.load(i32, 7);
        if (Atomics.load(i32, SEQ) !== s) return;
        counts.accepted++;
        if (a !== b || a !== c || a !== d || a !== e || a !== f || a !== g || a !== h) counts.bad++;
      }
    },
  };
}

async function runCase(name, seconds) {
  const c = CASES[name];
  const shared = await c.setup();
  const stop = new Int32Array(new SharedArrayBuffer(4));
  const threads = [];
  for (let id = 0; id < c.writers; id++) {
    const w = new Worker(SELF, { workerData: { name, shared, stop: stop.buffer, id } });
    const up = new Promise((resolve, reject) => {
      w.once('message', resolve);
      w.once('error', reject);
    });
    threads.push({ w, up });
  }
  // What each writer's prepare says to the reader ('up' for none).
  const hellos = await Promise.all(threads.map((t) => t.up));
  const done = threads.map((t) => new Promise((resolve, reject) => {
    t.w.once('message', resolve);
    t.w.once('error', reject);
  }));
  for (const t of threads) t.w.postMessage('go');
  const counts = await c.read(shared, performance.now() + seconds * 1000, hellos);
  Atomics.store(stop, 0, 1);
  const writes = (await Promise.all(done)).reduce((a, b) => a + b, 0);
  await Promise.all(threads.map((t) => t.w.terminate()));
  return { name, kind: c.kind, writers: c.writers, seconds, writes, ...counts };
}

if (!isMainThread) {
  const { name, shared, stop, id } = workerData;
  const c = CASES[name];
  const state = c.prepare ? await c.prepare(shared, id) : null;
  parentPort.once('message', () => {
    parentPort.postMessage(c.write(shared, new Int32Array(stop), id, state));
  });
  parentPort.postMessage(state?.hello ?? 'up');
} else if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === SELF.toLowerCase()) {
  const args = parseArgs();
  const seconds = Number(args.seconds ?? 10);
  const rounds = Number(args.rounds ?? 1);
  const names = pickNamed(Object.keys(CASES), args.only);
  const rows = [];
  for (let r = 0; r < rounds; r++) {
    for (const name of names) {
      const row = await runCase(name, seconds);
      rows.push({ round: r, ...row });
      console.log(`${row.kind.padEnd(8)} ${name.padEnd(18)} writes ${String(row.writes).padStart(11)}  reads ` +
        `${String(row.reads).padStart(11)}  accepted ${String(row.accepted).padStart(11)}  bad ${row.bad}`);
    }
  }
  const broken = rows.filter((x) => x.kind === 'engine' && x.bad > 0);
  // A case whose reader accepted next to nothing checked nothing.
  const idle = rows.filter((x) => x.accepted < 100).map((x) => x.name);
  const out = { arch: os.arch(), platform: os.platform(), cpu: os.cpus()[0]?.model, node: process.version, rows,
    broken: [...new Set(broken.map((x) => x.name))], idle };
  const file = args.output;
  if (file) {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
  }
  if (idle.length) console.log(`idle (accepted < 100): ${idle.join(', ')}`);
  console.log(broken.length ? `BROKEN: ${out.broken.join(', ')}` : 'no engine case broke');
  process.exitCode = broken.length || idle.length ? 1 : 0;
}
