import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { weedGunzipSync } from '../../scripts/bundleInflate.js';

// DX-BUNDLE: the single-file bundles inflate their page code with weedGunzipSync, written into the bundle by its text.
// It must give zlib's bytes back for every kind of block zlib writes.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function roundTrip(bytes, opts) {
  const gz = zlib.gzipSync(bytes, opts);
  const got = weedGunzipSync(new Uint8Array(gz.buffer, gz.byteOffset, gz.byteLength));
  assert.equal(got.length, bytes.length);
  assert.ok(Buffer.from(got.buffer, got.byteOffset, got.byteLength).equals(Buffer.from(bytes)), 'bytes differ');
}

/** A seeded byte stream: the same "random" bytes on every run. */
function noise(n, seed) {
  const out = new Uint8Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}

test('empty and short inputs (fixed Huffman blocks)', () => {
  roundTrip(Buffer.alloc(0));
  roundTrip(Buffer.from('a'));
  roundTrip(Buffer.from('WeedJS WeedJS WeedJS'));
});

test('source code at every level (dynamic Huffman blocks)', () => {
  const text = ['src/core/gameObject.js', 'src/util/utils.js', 'src/core/scene.js']
    .map((f) => fs.readFileSync(path.join(root, f)))
    .reduce((a, b) => Buffer.concat([a, b]));
  for (const level of [1, 6, 9]) roundTrip(text, { level });
});

test('incompressible bytes (stored blocks), alone and between compressed ones', () => {
  roundTrip(noise(200_000, 1));
  const mixed = Buffer.concat([Buffer.from('x'.repeat(70_000)), noise(70_000, 2), fs.readFileSync(path.join(root, 'src/core/layer.js'))]);
  roundTrip(mixed, { level: 9 });
  roundTrip(noise(100_000, 3), { level: 0 });
});

test('long matches and the farthest distances', () => {
  const unit = noise(32_000, 4);
  roundTrip(Buffer.concat([unit, unit, unit, Buffer.alloc(100_000, 7)]), { level: 9 });
});

test('a header with a file name, a comment, an extra field and a header CRC', () => {
  const body = zlib.deflateRawSync(Buffer.from('named member '.repeat(500)));
  const tail = zlib.gzipSync(Buffer.from('named member '.repeat(500))).subarray(-8);
  const header = Buffer.from([0x1f, 0x8b, 8, 4 | 8 | 16 | 2, 0, 0, 0, 0, 0, 3]);
  const extra = Buffer.from([3, 0, 1, 2, 3]);
  const gz = Buffer.concat([header, extra, Buffer.from('name.txt\0comment\0'), Buffer.from([0, 0]), body, tail]);
  const got = weedGunzipSync(new Uint8Array(gz));
  assert.equal(Buffer.from(got).toString(), 'named member '.repeat(500));
});

test('a truncated or foreign stream is refused, not inflated to garbage', () => {
  assert.throws(() => weedGunzipSync(new Uint8Array([1, 2, 3])), /not gzip/);
  const gz = zlib.gzipSync(fs.readFileSync(path.join(root, 'src/core/layer.js')));
  const cut = Buffer.concat([gz.subarray(0, gz.length >> 1), gz.subarray(-8)]);
  assert.throws(() => weedGunzipSync(new Uint8Array(cut)));
});

test('it refers to nothing outside itself: the bundle runs it from its text', () => {
  const fn = new Function(`return (${weedGunzipSync.toString()})`)();
  const gz = zlib.gzipSync(Buffer.from('self-contained'));
  assert.equal(Buffer.from(fn(new Uint8Array(gz))).toString(), 'self-contained');
});
