// WS-6: animationClips.js lpcNextEventUnit, the unit of a .lpc character's next step with an event (LpcAnimComponent
// eventNext), against a brute force: the logic worker's own count of the steps a scan tells (_lpcEventsAt's two loops,
// copied below), asked for every clock unit from u on until one tells something. Random clips: a loop, a loop with an
// intro (loopFrom), played once, no events, events only before the loop's start; u on a step, between steps, in the
// first pass, many passes later, and past the clock's last unit.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CLIP_TIMING_WORDS, EVENT_NEXT_NONE, lpcNextEventUnit, lpcPieceAsset } from '../../src/core/animationClips.js';
import { mulberry32 } from '../bench/benchMath.js';

/** The clock units _lpcEventsAt tells steps at for the range [from, units] of an ongoing play (logicWorker.js). */
function toldUnits(asset, clip, loop, from, units) {
  const T = asset.clipTiming;
  const at = clip * CLIP_TIMING_WORDS;
  const duration = T[at + 2];
  const loopStart = T[at + 3];
  const s0 = asset.clipFrameStart[clip];
  const n = asset.clipFrameCount[clip];
  const stepTime = asset.stepTime;
  const bits = asset.frameEvents;
  const out = [];
  if (from <= duration) {
    for (let i = 0; i < n; i++) {
      const t = stepTime[s0 + i];
      if (t >= from && t <= units && bits[s0 + i] !== 0) out.push(t);
    }
  }
  if (loop === 0 || duration <= loopStart || units < duration) return out;
  const period = duration - loopStart;
  let k0 = from <= duration ? 1 : 1 + Math.floor((from - duration) / period);
  const k1 = 1 + Math.floor((units - duration) / period);
  if (k1 - k0 > 1) k0 = k1 - 1;
  for (let k = k0; k <= k1; k++) {
    const base = duration + (k - 1) * period - loopStart;
    for (let i = 0; i < n; i++) {
      const st = stepTime[s0 + i];
      if (st < loopStart || bits[s0 + i] === 0) continue;
      const t = base + st;
      if (t >= from && t <= units) out.push(t);
    }
  }
  return out;
}

/** The first unit U >= u at which a scan of [u, U] tells a step, or NONE past `limit`. */
function bruteNext(asset, clip, loop, u, limit) {
  for (let U = u; U <= u + limit; U++) {
    if (toldUnits(asset, clip, loop, u, U).length > 0) return U;
  }
  return EVENT_NEXT_NONE;
}

/** A character of `count` random actions (down only): steps of 1 to 120 ms, events on some, a loop or not, an intro. */
function randomAsset(rand, count) {
  const frames = {};
  const actions = {};
  for (let a = 0; a < count; a++) {
    const n = 1 + Math.floor(rand() * 7);
    const kind = rand();
    const steps = [];
    for (let i = 0; i < n; i++) {
      const f = `a${a}s${i}`;
      frames[f] = { layers: [] };
      // kind < 0.15: no events at all; < 0.3: events only on the first step (an intro's, when it loops from 1).
      const events = kind < 0.15 ? [] : kind < 0.3 ? (i === 0 ? ['in'] : []) : rand() < 0.35 ? (rand() < 0.5 ? ['x'] : ['x', 'y']) : [];
      steps.push({ f, t: 1 + Math.floor(rand() * 120), ...(events.length ? { events } : {}) });
    }
    const loop = rand() < 0.7;
    const loopFrom = loop && n > 1 && (kind < 0.3 || rand() < 0.3) ? 1 + Math.floor(rand() * (n - 1)) : 0;
    actions[`act${a}`] = { loop, ...(loopFrom ? { loopFrom } : {}), ground: { down: [32, 62] }, directions: { down: steps } };
  }
  return lpcPieceAsset('random', { format: 'lpc-extended', version: 4, meta: {}, pieces: {}, frames, actions });
}

test('lpcNextEventUnit: the first unit a scan from u tells a step at, as the logic worker counts the passes', () => {
  const rand = mulberry32(0x6e657874);
  let checked = 0;
  let none = 0;
  for (let world = 0; world < 40; world++) {
    const asset = randomAsset(rand, 6);
    for (let a = 0; a < 6; a++) {
      const clip = asset.lpcActionClips[a * 4 + 2];
      const at = clip * CLIP_TIMING_WORDS;
      const duration = asset.clipTiming[at + 2];
      const period = Math.max(1, duration - asset.clipTiming[at + 3]);
      // Far enough for the next pass's steps after any u.
      const limit = duration + 3 * period + 2;
      const s0 = asset.clipFrameStart[clip];
      const n = asset.clipFrameCount[clip];
      const us = [0, 1, duration - 1, duration, duration + 1, asset.stepTime[s0 + n - 1], asset.stepTime[s0 + Math.floor(rand() * n)]];
      for (let k = 0; k < 12; k++) us.push(Math.floor(rand() * (duration * 9 + 5)));
      us.push(1000003, (1 << 30) - 5, (1 << 30) + 1);
      for (const loop of [0, 1]) {
        for (const u of us) {
          if (u < 0) continue;
          const want = bruteNext(asset, clip, loop, u, limit);
          const got = lpcNextEventUnit(asset, clip, loop, u);
          assert.equal(got, want, `world ${world}, action ${a}, loop ${loop}, u ${u} (duration ${duration})`);
          checked++;
          if (want === EVENT_NEXT_NONE) none++;
        }
      }
    }
  }
  assert.ok(checked > 8000 && none > 500 && none < checked - 2000, `cases ${checked}, none ahead ${none}`);
});

test('lpcNextEventUnit: no asset or no steps is 0 (looked at every frame); a clip past the timing rows has none', () => {
  const asset = randomAsset(mulberry32(7), 2);
  assert.equal(lpcNextEventUnit(null, 0, 1, 5), 0);
  assert.equal(lpcNextEventUnit({ ...asset, stepTime: null }, 0, 1, 5), 0);
  assert.equal(lpcNextEventUnit({ ...asset, clipTiming: null }, 0, 1, 5), 0);
  assert.equal(lpcNextEventUnit(asset, asset.clipTiming.length / CLIP_TIMING_WORDS, 1, 5), EVENT_NEXT_NONE);
});
