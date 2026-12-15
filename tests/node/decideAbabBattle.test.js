// N-674: the battle's own load. Predator's sittings start from one save, but the fight drifts from it: in an A/A of
// identical code physics' awake bodies read 2 660 to 13 596, and physics' own step followed them. When the two sides'
// battles differ (AWAKE_COUNT's medians more than 25 % apart), physics and spatial are reported, not judged; every
// other kind keeps its verdict, and the sitting is not failed.

import test from 'node:test';
import assert from 'node:assert/strict';

import { decideAbab, detectionLimits, predatorMetrics } from '../../tests/bench/runPredatorAbab.mjs';

const KINDS = ['logic', 'spatial', 'physics', 'renderer', 'particle', 'preRender', 'lighting'];

/** Pairs where every kind takes `steps[kind]` (A then B per pair) and the battle woke `awakeA`/`awakeB` bodies. */
function pairsOf(steps, awakeA, awakeB) {
  return awakeA.map((a, i) => {
    const A = {};
    const B = {};
    for (const k of KINDS) {
      const s = steps[k] || [[0.02, 0.02, 0.02, 0.02], [0.02, 0.02, 0.02, 0.02]];
      A[`${k}_STEP_MS`] = s[0][i];
      B[`${k}_STEP_MS`] = s[1][i];
    }
    if (a !== undefined) A.AWAKE_COUNT = a;
    if (awakeB[i] !== undefined) B.AWAKE_COUNT = awakeB[i];
    return { A, B };
  });
}

// LW-9's second A/A (2026-12-15): B's battle woke more bodies in every pair and physics read +17 % on B.
const LW9_AA = {
  physics: [[6.56, 6.57, 6.70, 6.64], [6.97, 7.87, 7.63, 8.48]],
  preRender: [[8.0, 8.1, 8.0, 8.1], [7.0, 7.1, 7.0, 7.1]],
};

test('battles more than 25 % apart: physics is reported, not judged, and the sitting is not failed', () => {
  const pairs = pairsOf(LW9_AA, [4708, 4284, 5424, 5035], [5339, 8411, 5587, 7738]);
  const d = decideAbab(pairs, 'preRender');
  assert.ok(d.battle.AWAKE_COUNT.differs);
  assert.equal(d.kinds.physics.interpretable, false);
  assert.match(d.kinds.physics.battle, /^AWAKE_COUNT \+3\d\.\d%$/);
  assert.ok(!d.regress.some((r) => r.startsWith('physics')), JSON.stringify(d.regress));
  assert.ok(d.belowFloor.some((r) => r.startsWith('physics') && r.includes('the battles differ')), JSON.stringify(d.belowFloor));
  assert.equal(d.reasons.length, 0);
  // The kinds the battle does not drive keep their verdict: pre-render 12 % faster in every pair.
  assert.equal(d.verdict, 'KEPT (product)');
});

test('a physics owner on battles that differ gets no verdict of its own', () => {
  const pairs = pairsOf(LW9_AA, [4708, 4284, 5424, 5035], [5339, 8411, 5587, 7738]);
  assert.equal(decideAbab(pairs, 'physics').verdict, 'NEUTRAL (the battles differ)');
});

test('battles within 25 %: physics is judged as before', () => {
  const pairs = pairsOf(LW9_AA, [4708, 4284, 5424, 5035], [4800, 4400, 5300, 5100]);
  const d = decideAbab(pairs, 'preRender');
  assert.equal(d.battle.AWAKE_COUNT.differs, false);
  assert.equal(d.kinds.physics.interpretable, true);
  assert.equal(d.kinds.physics.battle, null);
});

test('pairs without the awake count (sittings before N-674) are judged as they were', () => {
  const pairs = pairsOf(LW9_AA, [undefined, undefined, undefined, undefined], [undefined, undefined, undefined, undefined]);
  const d = decideAbab(pairs, 'preRender');
  assert.deepEqual(d.battle, {});
  assert.equal(d.kinds.physics.interpretable, true);
});

test("an A/A whose battles differ still gives physics a detection limit: that drift is the A/A's spread", () => {
  const pairs = pairsOf(LW9_AA, [4708, 4284, 5424, 5035], [5339, 8411, 5587, 7738]);
  const limits = detectionLimits(pairs, 4);
  assert.ok(limits.physics && Number.isFinite(limits.physics.limitPct), JSON.stringify(limits.physics));
});

test("each pair's metrics carry physics' awake bodies from the report", () => {
  const worker = (type, avg) => ({ type, statsSamplesAverage: { STEP_MS: 1, ...avg } });
  const m = predatorMetrics({
    workers: [worker('physics', { AWAKE_COUNT: 6141, BODY_COUNT: 50159 }), worker('spatial', {})],
    workersByType: {},
  });
  assert.equal(m.AWAKE_COUNT, 6141);
  assert.equal(m.BODY_COUNT, 50159);
});
