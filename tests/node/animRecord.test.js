// DX-GPUANIM phase 4: the animation record's words (src/render/animRecord.js) give the frame the CPU's clock gives
// (animationClock.js), and the clip table (src/render/animClipTable.js) lays out the clips as the sprite programs read
// them (spriteIndexed.js weedAnimTex: texel 0 the clock, two clips a texel from texel 1), keeps its clock across a new
// set of clips, and sends a frame's clock alone (a uniform on WebGL, the first 16 bytes on WebGPU).
import test from 'node:test';
import assert from 'node:assert/strict';

import { ANIM_CLIP_MAX, ANIM_RECORD } from '../../src/render/animRecord.js';
import { ANIM_LOOP, animRecordClip, animRecordRate, animRecordTexture, isAnimRecord } from '../reference/animRecord.mjs';
import { AnimClipTable, packAnimClips } from '../../src/render/animClipTable.js';
import { ANIM_TABLE_TEXELS } from '../../src/render/spriteIndexed.js';
import { clockFrame, clockRate, clockUnits, toHalf } from '../../src/util/animationClock.js';

const record = (clip, rate) => (ANIM_RECORD | (clip << 16) | toHalf(rate)) >>> 0;

test('a record\'s words: its clip, its rate as an f16, and the texture its clock shows', () => {
  const rate = clockRate(0.25);
  const w6 = record(3, rate);
  assert.ok(isAnimRecord(w6));
  assert.ok(!isAnimRecord(new Uint32Array(Float32Array.of(123).buffer)[0]), 'a texture word is a positive float');
  assert.equal(animRecordClip(w6), 3);
  assert.equal(animRecordRate(w6), rate);
  const frameStart = [0, 10, 20, 30];
  const frameCount = [10, 10, 10, 6];
  for (const [start, loop, now] of [[1000, true, 1000], [1000, true, 1400], [1000, false, 99999], [5, false, 5], [1000, true, 999]]) {
    const w4 = start | (loop ? ANIM_LOOP : 0);
    const want = 30 + clockFrame(clockUnits(now, start, rate), loop, 6);
    assert.equal(animRecordTexture(w4, w6, now, frameStart, frameCount), want, `start ${start} loop ${loop} now ${now}`);
  }
  assert.equal(animRecordTexture(0, record(9, rate), 0, frameStart, frameCount), -1, 'a clip the tables lack');
  assert.equal(animRecordTexture(7, record(3, 0), 123456, frameStart, frameCount), 35, 'frozen: its start is its frames (7, held on the last of 6)');
  assert.equal(animRecordTexture(7 | ANIM_LOOP, record(3, 0), 123456, frameStart, frameCount), 31, 'looping: 7 wraps to frame 1');
});

test('the clip table: texel 0 the clock and the count, then two clips a texel, rows of ANIM_TABLE_TEXELS', () => {
  const rowsOf = (n) => packAnimClips(new Array(n).fill(0), new Array(n).fill(1)).rows;
  assert.equal(rowsOf(0), 1);
  assert.equal(rowsOf(2 * (ANIM_TABLE_TEXELS - 1)), 1);
  assert.equal(rowsOf(2 * (ANIM_TABLE_TEXELS - 1) + 1), 2);
  const { data, rows, clips } = packAnimClips([0, 4, 9], [4, 5, 1]);
  assert.equal(rows, 1);
  assert.equal(clips, 3);
  assert.equal(data.length, ANIM_TABLE_TEXELS * 4);
  assert.deepEqual([...data.subarray(0, 12)], [0, 3, 0, 0, 0, 4, 4, 5, 9, 1, 0, 0]);
  const many = packAnimClips(new Array(ANIM_CLIP_MAX + 9).fill(1), new Array(ANIM_CLIP_MAX + 9).fill(2));
  assert.equal(many.clips, ANIM_CLIP_MAX + 1, 'no clip past the record\'s 15 bits');
});

test('the table on WebGL: the texture made and rewritten, the clock a uniform; on WebGPU the clock\'s 16 bytes', () => {
  const gl = { made: [], uploads: 0 };
  const clock = { uniforms: { uAnimNowMs: 0 }, updates: 0, update() { this.updates++; } };
  const onSource = [];
  const t = new AnimClipTable({
    webgpu: false,
    make: (bits, width, rows, label) => {
      gl.made.push({ width, rows, label });
      return { label, destroy() {} };
    },
    upload: () => gl.uploads++,
    clock,
  }, (source) => onSource.push(source));
  assert.equal(gl.made.length, 1);
  t.setClips([0, 4], [4, 5]);
  assert.equal(gl.uploads, 1, 'the same size: rewritten in place');
  t.setNow(4242);
  t.setNow(4242);
  assert.equal(clock.uniforms.uAnimNowMs, 4242);
  assert.equal(clock.updates, 1, 'once a change');
  t.setClips(new Array(3000).fill(0), new Array(3000).fill(1));
  assert.equal(gl.made.length, 2, 'grown: made again');
  assert.equal(onSource.length, 1, 'and the programs re-pointed');
  assert.equal(t.data[0], 4242, 'the clock kept');
  const sent = [];
  const gpu = new AnimClipTable({ webgpu: true, makeBuffer: (bits) => ({ bits, update: (bytes) => sent.push(bytes) }) });
  gpu.setNow(99);
  assert.deepEqual(sent, [16], 'the clock texel alone');
  assert.equal(gpu.source.bits[0], 99);
});
