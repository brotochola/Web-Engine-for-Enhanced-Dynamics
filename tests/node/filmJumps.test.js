import test from 'node:test';
import assert from 'node:assert/strict';

import { analyseJumps, dedupFrames } from '../../tests/bench/filmJumps.mjs';

// filmScene --jumps counts frames whose pixels differ from both neighbours while the neighbours agree: a sprite drawn
// wrong for exactly one frame. Synthetic 64 x 36 frames: a bright 8 x 8 block on a gray ground.

const W = 64;
const H = 36;

/** A frame with a block at x (omit for none). */
function frame(blockX, ground = 100, blockValue = 240) {
  const f = new Uint8Array(W * H).fill(ground);
  if (blockX !== undefined) {
    for (let y = 10; y < 18; y++) for (let x = blockX; x < blockX + 8; x++) f[y * W + x] = blockValue;
  }
  return f;
}

test('smooth motion: a block sliding 3 px a frame has no jump frame', () => {
  const frames = [];
  for (let i = 0; i < 12; i++) frames.push(frame(2 + i * 3));
  const r = analyseJumps(frames);
  assert.equal(r.analysed, 12);
  assert.equal(r.jumpFrames.length, 0);
});

test('a block present only in the middle frame is one jump', () => {
  const still = frame(undefined);
  const frames = [still, frame(undefined, 101), frame(20), frame(undefined, 100), frame(undefined, 101)];
  const r = analyseJumps(frames, { dupMean: 0.1 });
  assert.equal(r.jumpFrames.length, 1);
  assert.equal(r.jumpFrames[0].index, 2);
  assert.equal(r.jumpFrames[0].pixels, 64);
  assert.equal(r.prevIndex.get(2), 1);
  assert.equal(r.nextIndex.get(2), 3);
});

test('a block missing for one frame is one jump too', () => {
  const frames = [frame(20), frame(20, 101), frame(undefined), frame(20, 100), frame(20, 101)];
  const r = analyseJumps(frames, { dupMean: 0.1 });
  assert.equal(r.jumpFrames.length, 1);
  assert.equal(r.jumpFrames[0].index, 2);
});

test('exact and near duplicates are dropped before the neighbours are chosen', () => {
  const a = frame(undefined);
  const nearA = frame(undefined, 100);
  nearA[0] = 130; // mean difference 30 / 2304, far under 0.5
  const frames = [a, nearA, a, frame(40), a, a];
  assert.deepEqual(dedupFrames(frames), [0, 3, 4]);
  // a repeated frame must not hide the jump: with the duplicates kept the middle frame would have an equal neighbour
  const r = analyseJumps([a, a, a, frame(40), a, a, a]);
  assert.equal(r.analysed, 3);
  assert.equal(r.jumpFrames.length, 1);
  assert.equal(r.jumpFrames[0].index, 3);
});

test('a change the neighbours do not agree on is motion, not a jump', () => {
  const frames = [frame(20), frame(24), frame(28)];
  assert.equal(analyseJumps(frames).jumpFrames.length, 0);
});

test('below minPixels is not a jump frame but is still listed among the worst', () => {
  const f = frame(undefined);
  for (let i = 0; i < 10; i++) f[i] = 255;
  const r = analyseJumps([frame(undefined), f, frame(undefined, 101), frame(undefined)], { dupMean: 0.001 });
  assert.equal(r.jumpFrames.length, 0);
  assert.equal(r.worst[0].pixels, 10);
});
