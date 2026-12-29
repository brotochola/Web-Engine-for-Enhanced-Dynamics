import test from 'node:test';
import assert from 'node:assert/strict';

import { SpawnBook, SpawnReader, SpawnRecorder, SpawnWriter } from '../../src/core/network/netSpawns.js';

// What the spawns were given, from the logic worker that set each one up to the page that makes it again.

class Man {}
class Tank {}

function transformOf(n) {
  const t = { life: new Int32Array(n).fill(1), x: new Float32Array(n), y: new Float32Array(n), rotC: new Float32Array(n).fill(1), rotS: new Float32Array(n), active: new Uint8Array(n) };
  t.at = (i, x, y) => {
    t.x[i] = x;
    t.y[i] = y;
    t.active[i] = 1;
  };
  return t;
}

/** The configs of `list`, as a client reads them. */
function told(book, list) {
  const writer = new SpawnWriter();
  writer.begin();
  let most = 0;
  for (const i of list) {
    most += writer.sizeOf(book, i);
    writer.add(book, i, book.life[i - book.first]);
  }
  const bytes = writer.writer.written().slice();
  assert.ok(bytes.length <= most, `${bytes.length} bytes of the ${most} it said at most`);
  const reader = new SpawnReader();
  reader.open(bytes, 0);
  const out = list.map(() => reader.next());
  assert.equal(reader.reader.at, bytes.length);
  return { out, bytes: bytes.length };
}

test('a spawn comes out as it was given, whatever keys it has', () => {
  const t = transformOf(100);
  const recorder = new SpawnRecorder();
  const book = new SpawnBook(Int32Array.of(10, 90));
  const configs = [{ player: 1, x: 5.5, y: -3 }, {}, { x: 1 }, { player: 2, x: 7, y: 8, path: [1, 2, 300], name: 'Ana', curve: Float32Array.of(1, 2.5, 3) }, { player: 3, x: 0, y: 0 }];
  configs.forEach((config, k) => {
    t.at(20 + k, config.x ?? 0, config.y ?? 0);
    t.life[20 + k] = 70000 + k;
    recorder.record(k % 2 ? Tank : Man, config, 20 + k, t);
  });
  book.take(recorder.flush(), 0);
  assert.equal(recorder.flush(), null);
  const { out } = told(book, [20, 21, 22, 23, 24]);
  assert.deepEqual(out.map((o) => o.config), configs);
  assert.deepEqual(out.map((o) => o.life), configs.map((_, k) => (70000 + k) & 0xffff));
  assert.ok(book.has(20, 70000) && !book.has(20, 70001) && !book.has(30, 0));
});

test('a thousand of a class say their keys once', () => {
  const t = transformOf(1000);
  const recorder = new SpawnRecorder();
  const book = new SpawnBook(Int32Array.of(0, 1000));
  for (let i = 0; i < 1000; i++) {
    t.at(i, i, i);
    recorder.record(Man, { player: i & 1, place: i, x: i * 1.5, y: 4 }, i, t);
  }
  book.take(recorder.flush(), 0);
  const { out, bytes } = told(book, [...Array(1000).keys()]);
  assert.deepEqual(out[999].config, { player: 1, place: 999, x: 1498.5, y: 4 });
  assert.ok(bytes / 1000 < 16, `${bytes / 1000} bytes each`);
});

test('what cannot go is undefined there, and said once; the engine\'s own keys stay', (t) => {
  const said = t.mock.method(console, 'warn', () => {});
  const recorder = new SpawnRecorder();
  const book = new SpawnBook(Int32Array.of(0, 4));
  for (let i = 0; i < 2; i++) recorder.record(Man, { hp: 3, onHit() {}, _saveRestore: { rows: 1 }, x: 2 }, i, transformOf(4));
  book.take(recorder.flush(), 0);
  assert.deepEqual(told(book, [1]).out[0].config, { hp: 3, onHit: undefined, x: 2 });
  assert.equal(said.mock.callCount(), 1);
  assert.match(String(said.mock.calls[0].arguments[0]), /Man\.spawn\(\{ onHit \}\): on the other pages it is undefined \(the data is a function/);
});

test('the book holds the last life of each place, through thousands of them', () => {
  const n = 300;
  const t = transformOf(n);
  const workers = [new SpawnRecorder(), new SpawnRecorder()];
  const book = new SpawnBook(Int32Array.of(0, n));
  const now = [];
  let seed = 7;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let frame = 0; frame < 400; frame++) {
    for (let k = 0; k < 40; k++) {
      const i = Math.floor(rnd() * n);
      t.life[i] += 2; // its end and the next one's beginning
      t.at(i, rnd() * 100, rnd() * 100);
      const config = rnd() < 0.5 ? { x: t.x[i], text: 'a'.repeat(Math.floor(rnd() * 60)) } : { a: frame, b: [k, i] };
      workers[k & 1].record(Man, config, i, t);
      now[i] = config;
    }
    // Whichever is heard first.
    const order = frame & 1 ? [1, 0] : [0, 1];
    for (const w of order) book.take(workers[w].flush(), w);
  }
  const alive = [...now.keys()].filter((i) => now[i] !== undefined);
  assert.equal(alive.length, n);
  const { out } = told(book, alive);
  out.forEach(({ config }, k) => assert.deepEqual(config, now[alive[k]]));
  assert.ok(book._data.length < 1 << 18, `${book._data.length} bytes for ${book._used} in use`);
});

test('two pages that made the same say the same of every block, and one that differs is a block of 64', () => {
  const n = 1000;
  const spans = Int32Array.of(100, 700, 800, 1000);
  const page = (odd) => {
    const t = transformOf(n);
    const recorder = new SpawnRecorder();
    const book = new SpawnBook(spans);
    for (let i = 0; i < n; i++) {
      if (i % 3 === 0) continue;
      t.at(i, i * 2, 5);
      recorder.record(Man, { x: i * 2, y: i === odd ? 6 : 5, kind: i % 5 }, i, t);
    }
    book.take(recorder.flush(), 0);
    return { t, book };
  };
  const [a, b, c] = [page(-1), page(-1), page(500)];
  const hashes = ({ t, book }) => [...book.blockHashes(spans, t)];
  assert.deepEqual(hashes(a), hashes(b));
  assert.equal(hashes(a).length, Math.ceil(1000 / 64));
  assert.equal(hashes(a)[0], 0, 'nobody is synced in the first');
  const different = hashes(a).map((h, k) => (h === hashes(c)[k] ? -1 : k)).filter((k) => k >= 0);
  assert.deepEqual(different, [Math.floor(500 / 64)]);
  // Another life, or a spawn that is not here yet.
  b.t.life[901]++;
  assert.ok(Number.isNaN(hashes(b)[Math.floor(901 / 64)]));
  a.t.active[901] = 0;
  assert.notEqual(hashes(a)[Math.floor(901 / 64)], hashes(c)[Math.floor(901 / 64)]);
});
