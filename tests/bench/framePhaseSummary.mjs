// E-24 phase verdict over frame-clock samples, for runFramePhase.
//
// Bench logic: it lived in src/util/frameClock.js, which every worker imports,
// so it shipped in the engine bundle (review D4).

import { median as benchMedian } from './benchMath.js';
import { stepsByFrame } from './criticalPath.mjs';

function median(values) {
  return values.length === 0 ? null : benchMedian(values);
}

/**
 * Phase verdict from samples taken at the end of main-thread frames.
 *
 * Named before any Predator run (E-24):
 * - A worker whose start is more than 100 ms from that sample's mainT0, on a
 *   gen equal to the sample gen or one behind, is not on the shared clock.
 *   One such required worker and the instrument is broken. No phase claim.
 *   One with no stamp at all is not in the scene (physics: { enabled: false }):
 *   `absent` names it, and the verdict is the others'.
 * - A slot-sample whose (end - start) is < 0 or ≥ 40 ms is torn (0: a step of a
 *   few µs, under the clock's grain). More than 5% torn and the instrument is
 *   broken.
 * - The steps that started in one frame are compared, each in the frame it
 *   started in by the time (criticalPath.mjs's stepsByFrame): a sample's slots
 *   hold steps of two frames when a quick worker woke before main did.
 * - Median of (max start − min start) over those samples:
 *     ≤ 2 ms  wake-together
 *     ≥ 8 ms  offset (the plan's falsifier: already pipelined)
 *     else    between
 * Fewer than 30 samples, or fewer than 2 slots in a sample, is not a verdict.
 *
 * @param {Array<{ mainGen: number, mainT0: number, slots: Array<{ name: string, gen: number, start: number, end: number }> }>} samples
 * @param {{ required?: string[] }} [opts]
 */
export function summarizePhase(samples, opts = {}) {
  const required = opts.required || [
    'main',
    'physics',
    'renderer',
    'misc',
    'preRender',
    'logic0',
    'spatial0',
  ];
  const list = Array.isArray(samples) ? samples : [];
  if (list.length < 30) {
    return { verdict: 'thin', samples: list.length, reason: 'fewer than 30 frame samples' };
  }

  let torn = 0;
  let stamped = 0;
  const seen = new Set();
  const clockDeltas = Object.create(null);
  for (const name of required) clockDeltas[name] = [];

  for (const sample of list) {
    const mainT0 = sample.mainT0;
    const mainGen = sample.mainGen;
    for (const slot of sample.slots || []) {
      stamped++;
      const duration = slot.end - slot.start;
      seen.add(slot.name);
      if (!(duration >= 0) || duration >= 40) {
        torn++;
        continue;
      }
      if (!clockDeltas[slot.name]) continue;
      if (slot.gen === mainGen || slot.gen === mainGen - 1) {
        clockDeltas[slot.name].push(Math.abs(slot.start - mainT0));
      }
    }
  }

  const tornRate = stamped > 0 ? torn / stamped : 1;
  const clocks = {};
  const broken = [];
  const absent = required.filter((name) => !seen.has(name) && name !== 'main');
  for (const name of required) {
    if (absent.includes(name)) continue;
    const deltas = clockDeltas[name];
    const med = median(deltas);
    clocks[name] = { n: deltas.length, medianAbsDeltaMs: med };
    if (deltas.length < 10 || med == null || med > 100) broken.push(name);
  }
  if (tornRate > 0.05 || broken.length > 0) {
    return {
      verdict: 'clock-broken',
      samples: list.length,
      tornRate,
      clocks,
      broken,
      absent,
      reason: tornRate > 0.05
        ? 'more than 5% of stamps were torn or longer than 40 ms'
        : `clock not comparable on ${broken.join(', ')}`,
    };
  }

  const spreads = [];
  let overlapHits = 0;
  for (const steps of stepsByFrame(list).byFrame.values()) {
    if (steps.size < 2) continue;
    const all = [...steps.values()];
    const starts = all.map((s) => s.start);
    spreads.push(Math.max(...starts) - Math.min(...starts));
    const [first, second] = all.sort((a, b) => b.end - b.start - (a.end - a.start));
    if (first.start < second.end && second.start < first.end) overlapHits++;
  }

  const spreadMs = median(spreads);
  if (spreadMs == null) {
    return {
      verdict: 'thin',
      samples: list.length,
      tornRate,
      clocks,
      absent,
      reason: 'no frame had the steps of two workers',
    };
  }

  let verdict = 'between';
  if (spreadMs <= 2) verdict = 'wake-together';
  else if (spreadMs >= 8) verdict = 'offset';

  return {
    verdict,
    samples: list.length,
    spreadSamples: spreads.length,
    spreadMs,
    tornRate,
    clocks,
    absent,
    overlap: overlapHits / spreads.length,
  };
}
