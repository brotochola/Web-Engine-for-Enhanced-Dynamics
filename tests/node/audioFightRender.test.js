import test from 'node:test';
import assert from 'node:assert/strict';

import { measureRender, renderFight, wavBytes } from '../bench/audioFightRender.mjs';

const RATE = 48000;

test('AU-0: the measures read a loudness that repeats and one that pulses at the frame rate', () => {
  const n = 4 * RATE;
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  // Noise whose loudness rises and falls 5 times a second: repeats every 200 ms, nothing at 60 Hz.
  let s = 1;
  const noise = () => {
    s = (Math.imul(s, 1103515245) + 12345) | 0;
    return ((s >>> 8) / 8388608) - 1;
  };
  for (let i = 0; i < n; i++) L[i] = R[i] = noise() * (1 + Math.sin((2 * Math.PI * 5 * i) / RATE)) * 0.2;
  const slow = measureRender(L, R, { skip: 0.5 });
  assert.ok(slow.repeat > 0.9, `repeat ${slow.repeat}`);
  assert.ok(Math.abs(slow.repeatMs - 200) <= 2, `every ${slow.repeatMs} ms`);
  assert.ok(slow.fpsShare < 0.01, `fps share ${slow.fpsShare}`);

  for (let i = 0; i < n; i++) L[i] = R[i] = noise() * (1 + Math.sin((2 * Math.PI * 60 * i) / RATE)) * 0.2;
  const buzz = measureRender(L, R, { skip: 0.5 });
  assert.ok(buzz.fpsShare > 0.5, `fps share ${buzz.fpsShare}`);
  assert.ok(buzz.fpsShare > 10 * buzz.aroundShare, `around ${buzz.aroundShare}`);
});

test('AU-0: gunfire through the real SoundManager and mixer pulses at 60 Hz, and less when shots spread in the frame', async () => {
  await import('../../src/core/soundManager.js');
  const before = globalThis.rng;
  const base = { guns: 100, rate: 5, seconds: 3, seed: 7 };
  const onFrame = await renderFight(base);
  const spread = await renderFight({ ...base, spread: true });
  assert.equal(globalThis.rng, before, 'the game\'s rng is put back');
  const a = measureRender(onFrame.L, onFrame.R, { skip: 1 });
  const b = measureRender(spread.L, spread.R, { skip: 1 });
  assert.ok(onFrame.stats.played > 0 && onFrame.stats.maxVoices > 32, `voices ${onFrame.stats.maxVoices}`);
  assert.ok(a.fpsShare > 2 * a.aroundShare, `on the frame: ${a.fpsShare} vs ${a.aroundShare}`);
  assert.ok(b.fpsShare < a.fpsShare / 2, `spread: ${b.fpsShare} vs ${a.fpsShare}`);
  const wav = wavBytes(onFrame.L, onFrame.R);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.length, 44 + onFrame.L.length * 4);
});

/**
 * AU-3: the fight as a game plays it (the engine's minimum time and starts spread in the frame) against today's way.
 * With Predator's machine gun the CLI reads 0.53 -> 0.19 (the plan's bar: under 0.3); the stand-in burst here is
 * spikier: over 11 s it reads 0.67 -> 0.36, so the bar is 0.6 of today's.
 */
test('AU-3: a dense fight played as a game plays it repeats itself much less, and its 60 Hz is no louder than around it', async () => {
  // 11 s: in 4 the 60 Hz share is noise (the plan's own renders were 11 s).
  const base = { guns: 1500, rate: 5, seconds: 11, seed: 7 };
  const todays = await renderFight(base);
  const today = measureRender(todays.L, todays.R, { skip: 1 });
  const fight = await renderFight({ ...base, engine: true, pitch: [0.85, 1.18], volumeJitter: 0.5 });
  const m = measureRender(fight.L, fight.R, { skip: 1 });
  assert.ok(fight.stats.played > 50, `played ${fight.stats.played}`);
  assert.ok(m.repeat < today.repeat * 0.6, `repeats ${m.repeat}, today ${today.repeat}`);
  assert.ok(m.fpsShare < 2 * m.aroundShare, `60 Hz ${m.fpsShare} vs ${m.aroundShare} around`);
});
