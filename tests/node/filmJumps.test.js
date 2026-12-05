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
  const r = analyseJumps(frames, W, H);
  assert.equal(r.analysed, 12);
  assert.equal(r.jumpFrames.length, 0);
});

test('a block present only in the middle frame is one jump', () => {
  const still = frame(undefined);
  const frames = [still, frame(undefined, 101), frame(20), frame(undefined, 100), frame(undefined, 101)];
  const r = analyseJumps(frames, W, H, { dupMean: 0.1 });
  assert.equal(r.jumpFrames.length, 1);
  assert.equal(r.jumpFrames[0].index, 2);
  assert.equal(r.jumpFrames[0].pixels, 64);
  assert.equal(r.prevIndex.get(2), 1);
  assert.equal(r.nextIndex.get(2), 3);
});

test('a block missing for one frame is one jump too', () => {
  const frames = [frame(20), frame(20, 101), frame(undefined), frame(20, 100), frame(20, 101)];
  const r = analyseJumps(frames, W, H, { dupMean: 0.1 });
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
  const r = analyseJumps([a, a, a, frame(40), a, a, a], W, H);
  assert.equal(r.analysed, 3);
  assert.equal(r.jumpFrames.length, 1);
  assert.equal(r.jumpFrames[0].index, 3);
});

test('a change the neighbours do not agree on is motion, not a jump', () => {
  const frames = [frame(20), frame(24), frame(28)];
  assert.equal(analyseJumps(frames, W, H).jumpFrames.length, 0);
});

test('below minPixels is not a jump frame but is still listed among the worst', () => {
  const f = frame(undefined);
  for (let i = 0; i < 10; i++) f[20 * W + 20 + i] = 255;
  const r = analyseJumps([frame(undefined), f, frame(undefined, 101), frame(undefined)], W, H, { dupMean: 0.001 });
  assert.equal(r.jumpFrames.length, 0);
  assert.equal(r.worst[0].pixels, 10);
});

/** Thin 1 px dots on black, all shifted right by "shift" px: a camera pan over small sprites. */
function dots(shift) {
  const f = new Uint8Array(W * H);
  for (let y = 10; y < 26; y += 3) for (let x = 6 + ((y * 7) % 9); x < 28; x += 9) f[y * W + x + shift] = 220;
  return f;
}

test('a pan of thin dots is not a jump with the radius, and floods without it', () => {
  const frames = [];
  for (let i = 0; i < 8; i++) frames.push(dots(i * 3));
  assert.equal(analyseJumps(frames, W, H).jumpFrames.length, 0);
  assert.ok(analyseJumps(frames, W, H, { radius: 0, minPixels: 5 }).jumpFrames.length > 0, 'the radius is what makes it pass');
});

test('the dots drawn 14 px off their place for one frame are a jump through the radius', () => {
  const frames = [];
  for (let i = 0; i < 7; i++) frames.push(dots(i * 3));
  frames[3] = dots(3 * 3 + 14);
  const r = analyseJumps(frames, W, H, { minPixels: 4 });
  assert.ok(r.jumpFrames.some((j) => j.index === 3), 'frame 3 is a jump');
});
