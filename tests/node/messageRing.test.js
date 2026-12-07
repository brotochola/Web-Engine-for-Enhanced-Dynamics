import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import {
  createMessageInbox,
  createMessageViews,
  drainMessages,
  messageInboxUnits,
  pushMessage,
  MESSAGE_HDR_READ,
  MESSAGE_HDR_UNITS,
  MESSAGE_HDR_WRITE,
  MESSAGE_KIND_NUMBER,
  MESSAGE_KIND_NUMBERS,
  MESSAGE_MAX_NUMBERS,
} from '../../src/util/messageRing.js';
import * as slots from '../reference/messageRingSlots.mjs';

// DX-MESSAGES MSG-2: the entity message inbox holds records of any length (a header, then the numbers as doubles).

function inbox(numbers) {
  const sab = createMessageInbox(numbers);
  return { sab, i32: new Int32Array(sab), f64: new Float64Array(sab), views: createMessageViews() };
}

/** Every record as [target, gen, kind, ...numbers] (the numbers copied: the view is the consumer's, reused). */
function drainAll(box) {
  const got = [];
  drainMessages(box.i32, box.f64, box.views, (target, gen, kind, numbers) => got.push([target, gen, kind, ...numbers]));
  return got;
}

test('the inbox holds the numbers asked, a header every four, two records of 256 at least, in a power of two', () => {
  assert.equal(messageInboxUnits(16384), 32768, '16 384 numbers + 4 096 headers of two units = 24 576 → 32 768');
  assert.equal(messageInboxUnits(0), 1024, 'two records of 256 numbers and their headers: 516 → 1 024');
  assert.equal(messageInboxUnits(1000), 2048);
  const { i32 } = inbox(16384);
  assert.equal(i32[MESSAGE_HDR_UNITS], 32768);
});

test('records come out in order with their target, generation, kind and every number', () => {
  const box = inbox(4096);
  const big = Float64Array.from({ length: MESSAGE_MAX_NUMBERS }, (_, k) => k * 0.5 - 3);
  assert.equal(pushMessage(box.i32, box.f64, 5, 7, MESSAGE_KIND_NUMBERS, [1.5, -2, 3e9, 0.25], 4), true);
  assert.equal(pushMessage(box.i32, box.f64, 6, 0, MESSAGE_KIND_NUMBER, Float64Array.of(42), 1), true);
  assert.equal(pushMessage(box.i32, box.f64, 7, 65535, MESSAGE_KIND_NUMBERS, Int32Array.of(-1, 2), 2), true);
  assert.equal(pushMessage(box.i32, box.f64, 8, 1, MESSAGE_KIND_NUMBERS, [], 0), true);
  assert.equal(pushMessage(box.i32, box.f64, 9, 2, 99, big, big.length), true);
  const got = drainAll(box);
  assert.deepEqual(got, [
    [5, 7, MESSAGE_KIND_NUMBERS, 1.5, -2, 3e9, 0.25],
    [6, 0, MESSAGE_KIND_NUMBER, 42],
    [7, 65535, MESSAGE_KIND_NUMBERS, -1, 2],
    [8, 1, MESSAGE_KIND_NUMBERS],
    [9, 2, 99, ...big],
  ]);
  assert.deepEqual(drainAll(box), [], 'drained once');
});

test('the consumer keeps one array per length, made once and reused', () => {
  const box = inbox(1024);
  const seen = [];
  const note = (target, gen, kind, numbers) => seen.push(numbers);
  for (let round = 0; round < 3; round++) {
    pushMessage(box.i32, box.f64, 1, 0, 0, [1, 2, 3], 3);
    pushMessage(box.i32, box.f64, 1, 0, 0, [4], 1);
    pushMessage(box.i32, box.f64, 1, 0, 0, [5, 6, 7], 3);
    drainMessages(box.i32, box.f64, box.views, note);
  }
  assert.equal(seen.length, 9);
  assert.ok(seen.every((v, k) => v === seen[k % 3 === 1 ? 1 : 0]), 'one Float64Array of 3, one of 1, for every round');
  assert.ok(seen[0] instanceof Float64Array && seen[0].length === 3 && seen[1].length === 1);
});

test('a full inbox refuses; a message sent while delivering waits for the next drain and finds the room it frees', () => {
  const box = inbox(0); // 1 024 units: 256 records of two numbers (four units each) fill it exactly
  let sent = 0;
  while (pushMessage(box.i32, box.f64, sent, 0, 0, [sent, 0], 2)) sent++;
  assert.equal(sent, 256);
  let first = 0;
  let replies = 0;
  drainMessages(box.i32, box.f64, box.views, () => {
    first++;
    // READ moved past this record before the delivery: a reply of its size has room, even in a full inbox.
    if (pushMessage(box.i32, box.f64, 1, 0, 0, [9, 9], 2)) replies++;
  });
  assert.equal(first, 256, 'only what was there when the drain began');
  assert.equal(replies, 256, 'every reply found room');
  let second = 0;
  drainMessages(box.i32, box.f64, box.views, () => second++);
  assert.equal(second, 256, 'the replies arrive on the next drain');
});

test('a record never wraps: the rest of the lap is skipped, and every value survives many laps', () => {
  const box = inbox(0); // 1 024 units
  const units = box.i32[MESSAGE_HDR_UNITS];
  const lengths = [1, 3, 16, 7, 256, 2, 31, 0, 5, 200];
  let expectSum = 0;
  let gotSum = 0;
  let records = 0;
  let check = 0;
  for (let round = 0; round < 400; round++) {
    const n = lengths[round % lengths.length];
    const src = Float64Array.from({ length: n }, (_, k) => round * 1000 + k);
    for (const v of src) expectSum += v;
    assert.equal(pushMessage(box.i32, box.f64, round & 0xffff, round & 0xffff, 0, src, n), true);
    if (round % 3 === 2) {
      drainMessages(box.i32, box.f64, box.views, (target, gen, kind, numbers) => {
        assert.equal(target, check & 0xffff);
        assert.equal(numbers.length, lengths[check % lengths.length]);
        for (let k = 0; k < numbers.length; k++) {
          assert.equal(numbers[k], check * 1000 + k);
          gotSum += numbers[k];
        }
        check++;
        records++;
      });
    }
  }
  drainMessages(box.i32, box.f64, box.views, (target, gen, kind, numbers) => {
    for (let k = 0; k < numbers.length; k++) gotSum += numbers[k];
    records++;
  });
  assert.equal(records, 400);
  assert.equal(gotSum, expectSum);
  assert.ok(box.i32[MESSAGE_HDR_WRITE] > 3 * units, 'it went round the ring several times');
  // Behind READ the ring is clean: no stale header can read as published on the next lap.
  const words = new Int32Array(box.sab, 32);
  assert.ok(words.every((w) => w === 0), 'the consumer leaves only zeros');
});

test('the counts wrap past 2^31 with records of any length (N-484)', () => {
  const box = inbox(0);
  const start = 2 ** 31 - 700; // a few records before the wrap
  box.i32[MESSAGE_HDR_WRITE] = start | 0;
  box.i32[MESSAGE_HDR_READ] = start | 0;
  let sent = 0;
  let got = 0;
  for (let round = 0; round < 300; round++) {
    const n = 1 + (round % 9);
    while (!pushMessage(box.i32, box.f64, sent & 0xffff, 0, 0, Float64Array.from({ length: n }, () => sent), n)) {
      got += drainMessages(box.i32, box.f64, box.views, (target, gen, kind, numbers) => assert.equal(numbers[0], target));
    }
    sent++;
  }
  got += drainMessages(box.i32, box.f64, box.views, (target, gen, kind, numbers) => assert.equal(numbers[0], target));
  assert.equal(got, 300);
  assert.ok(box.i32[MESSAGE_HDR_WRITE] < 0, 'WRITE wrapped');
});

test('parity: messages of up to four numbers arrive in the order and with the values of the slot ring they replace', () => {
  // The old ring carried a name id and a sender beside four numbers; the new one carries what the sender gives. The same
  // stream of targets, generations and numbers goes through both; what comes out matches, record for record.
  const old = slots.createMessageInbox(256);
  const oi32 = new Int32Array(old);
  const of64 = new Float64Array(old);
  const box = inbox(1024);
  let seed = 12345;
  const rand = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
  const fromOld = [];
  const fromNew = [];
  for (let round = 0; round < 50; round++) {
    const count = 1 + Math.floor(rand() * 40);
    for (let m = 0; m < count; m++) {
      const target = Math.floor(rand() * 60000);
      const gen = Math.floor(rand() * 65536);
      const n = 1 + Math.floor(rand() * 4);
      const nums = [0, 0, 0, 0];
      for (let k = 0; k < n; k++) nums[k] = (rand() - 0.5) * 1e6;
      assert.equal(slots.pushMessage(oi32, of64, target, -1, 0, gen, nums[0], nums[1], nums[2], nums[3]), true);
      assert.equal(pushMessage(box.i32, box.f64, target, gen, MESSAGE_KIND_NUMBERS, nums, n), true);
    }
    slots.drainMessages(oi32, of64, (target, from, nameId, gen, a, b, c, d) => fromOld.push([target, gen, a, b, c, d]));
    drainMessages(box.i32, box.f64, box.views, (target, gen, kind, numbers) => {
      const row = [target, gen, 0, 0, 0, 0];
      for (let k = 0; k < numbers.length; k++) row[2 + k] = numbers[k];
      fromNew.push(row);
    });
  }
  assert.ok(fromOld.length > 500);
  assert.deepEqual(fromNew, fromOld);
});

test('three producer threads, one consumer: nothing lost, each sender in order, any length', async () => {
  const box = inbox(4096);
  const url = new URL('../../src/util/messageRing.js', import.meta.url).href;
  const code = `
    const { workerData, parentPort } = require('node:worker_threads');
    import(workerData.url).then((m) => {
      const i32 = new Int32Array(workerData.sab);
      const f64 = new Float64Array(workerData.sab);
      const src = new Float64Array(20);
      for (let k = 0; k < 3000; k++) {
        const n = 2 + (k % 19);
        src[0] = workerData.id;
        for (let j = 1; j < n; j++) src[j] = k;
        while (!m.pushMessage(i32, f64, k, workerData.id, 0, src, n)) {}
      }
      parentPort.postMessage('done');
    });
  `;
  const workers = [0, 1, 2].map((id) => new Worker(code, { eval: true, workerData: { sab: box.sab, url, id } }));
  const lastBySender = [-1, -1, -1];
  let received = 0;
  const finished = Promise.all(workers.map((w) => new Promise((r) => w.once('message', r))));
  let done = false;
  finished.then(() => (done = true));
  const deliver = (target, gen, kind, numbers) => {
    const from = numbers[0];
    assert.equal(gen, from);
    assert.equal(numbers.length, 2 + (target % 19));
    for (let j = 1; j < numbers.length; j++) assert.equal(numbers[j], target);
    assert.equal(target, lastBySender[from] + 1, `sender ${from} out of order`);
    lastBySender[from] = target;
    received++;
  };
  while (!done || received < 9000) {
    drainMessages(box.i32, box.f64, box.views, deliver);
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(received, 9000);
  assert.deepEqual(lastBySender, [2999, 2999, 2999]);
});
