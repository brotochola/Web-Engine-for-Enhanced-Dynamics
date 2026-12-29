import test from 'node:test';
import assert from 'node:assert/strict';

import { MessageReader, MessageWriter, setEntityCodec } from '../../src/core/network/messageCodec.js';

// What Network.sendToHost says in bytes (src/core/network/messageCodec.js): every value that goes comes back the same, what does not
// go is said by its name, and bytes that are no message are refused whatever they are.

const round = (v) => {
  const w = new MessageWriter(4);
  w.value(v);
  const bytes = w.written().slice();
  const r = new MessageReader().open(bytes);
  const out = r.value();
  assert.equal(r.at, bytes.length, 'read to its end');
  return out;
};

test('every kind of value comes back the same', () => {
  const values = [
    undefined, null, true, false, 0, -0, 1, -1, 127, 128, 2147483647, -2147483648, 2147483648, 0.5, 0.1, 1e300, Infinity, -Infinity,
    '', 'orden', 'ñandú 🐑', 'x'.repeat(5000), [], [1, 2, 3], [5, -7, 2147483647, -2147483648], [1.5, 'a', null], {}, { x: 1, y: { z: [true] } },
    { units: Array.from({ length: 500 }, (_, i) => i * 3), order: 2, x: 1234.5, aim: -1 },
  ];
  for (const v of values) assert.deepEqual(round(v), v);
  assert.ok(Number.isNaN(round(NaN)));
  assert.ok(Object.is(round(-0), -0));
});

test('a selection of 500 units is two bytes a unit, and names cost nothing twice', () => {
  const w = new MessageWriter();
  w.value({ units: Array.from({ length: 500 }, (_, i) => i * 40), order: 2, x: 1234.5, y: 88.25 });
  assert.ok(w.length < 1050, `${w.length} bytes`);
  const bytes = w.written().slice();
  const read = () => Object.keys(new MessageReader().open(bytes).value());
  const [a, b] = [read(), read()];
  assert.deepEqual(a, ['units', 'order', 'x', 'y']);
  assert.deepEqual(a, b);
});

test('typed arrays come back as views of the packet, wherever they fall in it', () => {
  for (const lead of ['', 'a', 'ab', 'abc', 'abcdefg']) {
    const v = { lead, a: Uint16Array.of(1, 65535), b: Float64Array.of(0.1, -2), c: Int32Array.of(-5), d: new Uint8Array(0), e: Float32Array.of(1.5, 2.5) };
    const w = new MessageWriter();
    w.value(v);
    const bytes = w.written().slice();
    const out = new MessageReader().open(bytes).value();
    assert.deepEqual(out, v);
    assert.equal(out.b.buffer, bytes.buffer, 'no copy');
    // And in a packet that is itself off its alignment.
    const odd = new Uint8Array(bytes.length + 1);
    odd.set(bytes, 1);
    assert.deepEqual(new MessageReader().open(odd.subarray(1)).value(), v);
  }
});

test('an entity goes as its index', () => {
  class Sheep {
    index = 7;
  }
  const flock = { 7: new Sheep() };
  setEntityCodec((v) => (v instanceof Sheep ? v.index : -1), (i) => flock[i] ?? null);
  try {
    assert.equal(round({ who: flock[7] }).who, flock[7]);
  } finally {
    setEntityCodec(() => -1, () => null);
  }
});

test('what does not go is said by its name', () => {
  const w = new MessageWriter();
  assert.throws(() => w.value({ order: { done() {} } }), /data\.order\.done is a function, which does not go/);
  assert.throws(() => w.value({ all: [1, new Map()] }), /data\.all\[1\] is a Map: over the network go numbers/);
  assert.throws(() => w.value({ a: 1n }), /data\.a is a bigint/);
  assert.throws(() => w.value({ a: new BigInt64Array(1) }), /data\.a is a BigInt64Array/);
  const self = {};
  self.self = self;
  assert.throws(() => w.value(self), /does it hold itself\?/);
});

test('bytes that are no message are refused, and nothing is made of a count that lies', () => {
  let s = 12345;
  const random = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const r = new MessageReader();
  let read = 0;
  for (let k = 0; k < 20000; k++) {
    const bytes = Uint8Array.from({ length: 1 + Math.floor(random() * 40) }, () => (random() < 0.5 ? random() * 13 : random() * 256));
    try {
      r.open(bytes).value();
      read++;
    } catch (error) {
      assert.ok(error instanceof RangeError || error instanceof TypeError, String(error));
    }
  }
  assert.ok(read > 100 && read < 15000);
  assert.throws(() => r.open(Uint8Array.of(8, 255, 255, 255, 255, 15)).value(), RangeError);
  // A name the other page chose is a property like any other.
  const w = new MessageWriter();
  w.value(JSON.parse('{"__proto__":{"admin":true}}'));
  const out = r.open(w.written().slice()).value();
  assert.equal(out.admin, undefined);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
});
