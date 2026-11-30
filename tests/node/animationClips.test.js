// DX-GPUANIM phase 5: piece-animation clip timing (src/core/animationClips.js) against the fork reader's indexAt, for
// every clip of the owner's .lpc at every millisecond of two cycles, and the edge cases of the rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { LPC_DIRECTIONS, clipFrameAt, clipTiming, indexAt } from '../../src/core/animationClips.js';
import { decodeLpc } from '../../src/core/lpcFile.js';

const FIXTURE = new URL('../fixtures/lpc/character_male.lpc', import.meta.url);

test('every clip of the owner\'s .lpc picks the reader\'s frame at every ms of two cycles and past them', async () => {
  const { doc } = await decodeLpc(fs.readFileSync(FIXTURE));
  let clips = 0;
  let checks = 0;
  for (const [name, action] of Object.entries(doc.actions)) {
    for (const dir of LPC_DIRECTIONS) {
      const frames = action.directions[dir];
      if (!frames || frames.length === 0) continue;
      const timing = clipTiming(frames.map((f) => f.t), action.loop, action.loopFrom);
      const end = timing.duration * 2 + 37;
      for (let ms = 0; ms <= end; ms++) {
        const want = indexAt(timing.ends, timing.loop, timing.loopStart, ms);
        const got = clipFrameAt(timing, ms);
        if (got !== want) assert.fail(`${name}/${dir} at ${ms} ms: frame ${got}, the reader's ${want}`);
        checks++;
      }
      clips++;
    }
  }
  assert.ok(clips > 300, `${clips} clips`);
  assert.ok(checks > 1e5, `${checks} checks`);
});

test('the rule: GCD slots, loopFrom, one-shots hold, a 0 ms loop holds, zero durations', () => {
  // 100, 50, 150 ms: q = 50, slots 0..5 then the held slot.
  const a = clipTiming([100, 50, 150], true);
  assert.equal(a.q, 50);
  assert.deepEqual([...a.lut], [0, 0, 1, 2, 2, 2, 2]);
  assert.equal(clipFrameAt(a, 299), 2);
  assert.equal(clipFrameAt(a, 300), 0, 'a loop wraps at its duration');
  // loopFrom 1: the first frame once, then frames 1..2.
  const b = clipTiming([100, 50, 150], true, 1);
  assert.equal(b.loopStart, 100);
  assert.equal(clipFrameAt(b, 300), 1);
  assert.equal(clipFrameAt(b, 300 + 200), 1);
  assert.equal(clipFrameAt(b, 300 + 50), 2);
  // A one-shot holds its last frame.
  const c = clipTiming([100, 50, 150], false);
  assert.equal(c.loop, false);
  assert.equal(clipFrameAt(c, 300), 2);
  assert.equal(clipFrameAt(c, 1e9), 2);
  // loopFrom on the last frame of a loop whose last frame lasts 0 ms: the looping part is 0 ms, so it holds.
  const d = clipTiming([100, 0], true, 1);
  assert.equal(d.loop, false);
  assert.equal(clipFrameAt(d, 5000), 1);
  // All durations 0: one slot of 1 ms, the last frame.
  const e = clipTiming([0, 0], true);
  assert.equal(e.q, 1);
  assert.equal(clipFrameAt(e, 7), 1);
  assert.throws(() => clipTiming([], true), /at least one frame/);
});
