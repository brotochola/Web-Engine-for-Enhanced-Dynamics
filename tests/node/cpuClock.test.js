import test from 'node:test';
import assert from 'node:assert/strict';

import '../helpers/registerWebRoot.mjs';
import {
  THROTTLED_BELOW_PCT,
  describeCpuClock,
  parseCpuClock,
  startCpuClock,
  summarizeCpuClock,
} from '../../tests/bench/cpuClock.mjs';
import { CAPACITY_SCENES, formatCapacity, searchCapacity, summarizeSearch } from '../../tests/bench/runCapacity.mjs';

// A laptop at its thermal limit ran a whole capacity window at half its base clock and every worker read slower
// (the ASUS, 2026-12-20, R-3044). runCapacity samples the clock beside each run on Windows and marks such a run.

test('the sampler lines parse to samples; a line that does not parse is dropped', () => {
  const s = parseCpuClock('1000 118.5 71.1\r\n2000 55.0 NaN\n\ngarbage\n3000 abc 40\n4000 60.2\n');
  assert.equal(s.length, 3);
  assert.deepEqual(s[0], { t: 1000, clockPct: 118.5, tempC: 71.1 });
  assert.ok(Number.isNaN(s[1].tempC), 'a machine without a thermal zone prints NaN');
  assert.ok(Number.isNaN(s[2].tempC), 'a line without its third field has no temperature');
});

test("the clock's summary covers the window before the run's end and marks a throttled run", () => {
  const samples = [
    { t: 0, clockPct: 120, tempC: 60 }, // warm-up: outside the window
    { t: 10_000, clockPct: 57, tempC: 97 },
    { t: 11_000, clockPct: 49, tempC: 97 },
    { t: 12_000, clockPct: 60, tempC: 96 },
    { t: 20_000, clockPct: 120, tempC: 70 }, // after the end
  ];
  const c = summarizeCpuClock(samples, { endMs: 12_000, windowMs: 3_000 });
  assert.deepEqual(c, { samples: 3, meanPct: 55.3, minPct: 49, maxTempC: 97, throttled: true });
  assert.equal(describeCpuClock(c), 'clock 55 % of base (low 49), 97 °C, THROTTLED');

  const cool = summarizeCpuClock([{ t: 5, clockPct: 104, tempC: NaN }], { endMs: 10, windowMs: 10 });
  assert.equal(cool.throttled, false);
  assert.equal(cool.maxTempC, null, 'no thermal zone: no temperature');
  assert.equal(describeCpuClock(cool), 'clock 104 % of base (low 104)');
  assert.ok(THROTTLED_BELOW_PCT > 55 && THROTTLED_BELOW_PCT < 82, 'the ASUS drawing at 82-88 % held its edge; 55 % did not');

  assert.equal(summarizeCpuClock(samples, { endMs: 5_000, windowMs: 1_000 }), null, 'no sample in the window');
  assert.equal(describeCpuClock(null), '');
});

test('off Windows the sampler starts nothing and stops with no samples', async () => {
  assert.deepEqual(await startCpuClock({ platform: 'linux' }).stop(), []);
});

test("the capacity record keeps each run's clock and warns when a run was throttled", async () => {
  const def = { ...CAPACITY_SCENES.boids };
  const clock = (meanPct) => ({ samples: 15, meanPct, minPct: meanPct - 5, maxTempC: 97, throttled: meanPct < THROTTLED_BELOW_PCT });
  const oracle = (load) => ({ pass: load <= 50000, cpuClock: load > 50000 ? clock(55) : clock(105) });
  const s = await searchCapacity({ min: def.min, max: def.max, start: 40000, step: def.step, oracle });
  const sum = summarizeSearch(def, s);
  const hot = sum.trials.filter((t) => t.cpuClock?.throttled);
  assert.ok(hot.length > 0 && hot.every((t) => !t.pass), 'the failing loads ran at 55 %');
  assert.equal(sum.throttledRuns, hot.length);
  assert.ok(sum.trials.every((t) => t.cpuClock && t.cpuClock.samples === 15), "every run's clock is in its trial");
  const text = formatCapacity(sum);
  assert.match(text, /\(THROTTLED\)/);
  assert.match(text, new RegExp(`WARNING: ${hot.length} of ${sum.runs} runs ran THROTTLED`));

  const calm = summarizeSearch(def, await searchCapacity({ min: def.min, max: def.max, start: 40000, step: def.step, oracle: (load) => ({ pass: load <= 50000 }) }));
  assert.equal(calm.throttledRuns, 0);
  assert.doesNotMatch(formatCapacity(calm), /THROTTLED/);
});

// The sampler itself (PowerShell, PDH's English counter names): on a Windows machine with the counter it reads a
// clock. Virtual machines (CI) may lack the counter. PowerShell starts and compiles the script's C# before its first line:
// 2.2 s on a quiet machine, 7.5 beside 8 busy processes (a suite's own test files) and 23 beside 16, so it is given longer
// each time it has said nothing.
test('on Windows the sampler reads the processor clock', { skip: process.platform !== 'win32' || !!process.env.CI }, async () => {
  let samples = [];
  for (const wait of [4000, 15_000, 45_000]) {
    const clock = startCpuClock({ intervalMs: 250 });
    await new Promise((r) => setTimeout(r, wait));
    samples = await clock.stop();
    if (samples.length > 0) break;
  }
  assert.ok(samples.length > 0, 'no sample in 45 s (cpuClockSampler.ps1 failed?)');
  for (const s of samples) {
    assert.ok(s.clockPct > 5 && s.clockPct < 400, `clock ${s.clockPct} % of base`);
    assert.ok(Math.abs(s.t - Date.now()) < 60_000, 'a sample carries the Unix time in ms');
    if (!Number.isNaN(s.tempC)) assert.ok(s.tempC > 0 && s.tempC < 130, `${s.tempC} °C`);
  }
});
