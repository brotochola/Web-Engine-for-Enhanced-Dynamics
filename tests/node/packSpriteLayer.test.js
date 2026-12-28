import test from 'node:test';
import assert from 'node:assert/strict';
import { packSpriteLayer } from '../../src/render/packSpriteLayer.js';
import { kernelPainter } from '../helpers/painterKernel.mjs';

function opts() {
  return { indices: null, indexCount: 0, sortKey: 1, includeType: -1 };
}

test('packSpriteLayer pulls glow type 3 out of the sprite list', () => {
  const type = new Uint8Array([0, 3, 1, 3, 2]);
  const idxE = new Uint32Array(8);
  const idxG = new Uint32Array(8);
  const calls = [];
  const result = packSpriteLayer({
    count: 5,
    type,
    opts: opts(),
    splitGlow: true,
    idxEntity: idxE,
    idxGlow: idxG,
    glowCapacity: 8,
    writeSprites(o) {
      calls.push(['sprites', o.indexCount, Array.from(o.indices.subarray(0, o.indexCount))]);
      return o.indexCount;
    },
    writeGlow(o) {
      calls.push(['glow', o.indexCount, Array.from(o.indices.subarray(0, o.indexCount))]);
      return o.indexCount;
    },
  });
  assert.deepEqual(calls[0], ['sprites', 3, [0, 2, 4]]);
  assert.deepEqual(calls[1], ['glow', 2, [1, 3]]);
  assert.equal(result.sprite, 3);
  assert.equal(result.glow, 2);
});

test('packSpriteLayer skips the glow write when that destination has no room', () => {
  const type = new Uint8Array([3, 0]);
  let glowWrites = 0;
  const result = packSpriteLayer({
    count: 2,
    type,
    opts: opts(),
    splitGlow: true,
    idxEntity: new Uint32Array(4),
    idxGlow: new Uint32Array(4),
    glowCapacity: 0,
    writeSprites() { return 1; },
    writeGlow() { glowWrites++; return 1; },
  });
  assert.equal(glowWrites, 0);
  assert.equal(result.glow, 0);
  assert.equal(result.sprite, 1);
});

test('packSpriteLayer orders every row by sort key, without a list of them', async () => {
  const { state: painter, keysU32: keys } = await kernelPainter(4);
  keys.set([30, 10, 20]);
  let seen = [];
  const result = packSpriteLayer({
    count: 3,
    opts: opts(),
    painter,
    keysU32: keys,
    sortedFlag: 1,
    writeSprites(o) {
      seen = Array.from(o.indices.subarray(0, o.indexCount));
      return o.indexCount;
    },
  });
  assert.deepEqual(seen, [1, 2, 0]);
  assert.equal(result.flags, 1);
  assert.equal(result.sprite, 3);
});

// Close-out group B: a layer with a painter and fewer than two rows is in painter order already, so it says so
// (sortedFlag); Pixi otherwise packed such a frame itself under Y-sort. With no painter it says nothing.
test('packSpriteLayer flags fewer than two rows as sorted when it has a painter', async () => {
  const SORTED = 4;
  for (const [count, painter, want] of [[1, true, SORTED], [0, true, SORTED], [1, false, 0], [2, true, SORTED]]) {
    const k = await kernelPainter(4);
    const result = packSpriteLayer({
      count,
      type: new Uint8Array(4),
      opts: opts(),
      painter: painter ? k.state : null,
      keysU32: k.keysU32,
      sortedFlag: SORTED,
      writeSprites(o) { return o.indexCount; },
    });
    assert.equal(result.flags & SORTED, want, `${count} rows, painter ${painter}`);
  }
});

// E-456: every row but the light glows goes to the entity list and the glows to theirs, each in the queue's order. Lists
// shorter than the queue end the read.
test('splitGlowQueueIndices splits the rows into the entity list and the glow list', async () => {
  const { splitGlowQueueIndices } = await import('../../src/render/gpuQueueLayout.js');
  let seed = 0x456;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const rows = 5000;
  const type = new Uint8Array(rows);
  for (let i = 0; i < rows; i++) {
    const r = rnd();
    type[i] = r < 0.05 ? 3 : r < 0.25 ? 1 : r < 0.3 ? 2 : 0;
  }
  for (const [count, length] of [[rows, rows], [1234, rows], [rows, 3000], [0, rows]]) {
    const read = Array.from({ length: Math.min(count, length) }, (_, i) => i);
    const sprites = read.filter((i) => type[i] !== 3);
    const glows = read.filter((i) => type[i] === 3);
    const idxE = new Uint32Array(length);
    const idxG = new Uint32Array(length);
    const out = new Int32Array(2);
    splitGlowQueueIndices(type, count, idxE, idxG, out);
    assert.deepEqual([...out], [sprites.length, glows.length], `${count} rows, lists of ${length}`);
    assert.deepEqual([...idxE.subarray(0, out[0])], sprites);
    assert.deepEqual([...idxG.subarray(0, out[1])], glows);
  }
});
