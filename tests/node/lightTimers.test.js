// E-29: the light pass's phases publish their own timers; LW-6: the lighting worker's now (LIGHTING_STATS), not
// pre-render's (this file was preRenderLightTimers.test.js).
//
// `_collectVisibleLights` and `_collectStampLights` ran every frame and reported nothing. E-08 lived inside one of them
// for the life of this engine without that being knowable from a trace: no `*_MS` stat meant no row, meant no candidate
// primary, meant no sitting.
//
// These tests exist because adding a timer is three ways to be wrong, and two of them are silent:
//
//   1. Add the stat slot but never the write -- it publishes a permanent 0 and looks exactly like a phase that is
//      genuinely free. This is the ADOBE_MS bug, and WAIT_MS before it.
//   2. Time the phase but put it in a slot that the debug panel already used, or renumber the stride and miss one --
//      every other stat shifts meaning silently.
//   3. Report two timers that overlap, and let a reader add them. STAMP_LIGHTS_MS sits INSIDE the SHADOW_Q_MS window,
//      so a table listing both and no note invites double-counting the shadow phase.
//
// The substantive one is (3), because the first two are caught by a row being zero and this one is caught by nothing:
// a double-counted number still looks like a real number.
//
// LW-6 moved the shadows' pack (SHADOW_Q_MS, STAMP_LIGHTS_MS) and the walls' sweep (VISIBILITY_MS) to the lighting
// worker, whose step times them; pre-render's slots for them are retired (no other slot moved). VISIBLE_LIGHTS_MS went
// with pre-render's list of lights: the renderer makes its own (in its light time, LIGHTS_MS) and the worker's walls'
// list is part of the sweep's step (VISIBILITY_MS). The timers run on the real worker here (LW-2's golden frames:
// tests/helpers/lightPassShadowFrames.mjs); VISIBILITY_MS on a walls' scene in lightingWorkerWalls.test.js.
//
// E-29 in docs/internal/EXECUTION_PLAN.md.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LIGHTING_STATS, PRE_RENDER_STATS, STAT_KIND, WORKER_DISPLAY_CONFIG, createStatsReader, createStatsWriter,
} from '../../src/util/workersUtils.js';
import { runShadowFrames } from '../helpers/lightPassShadowFrames.mjs';
import { predatorMetrics } from '../bench/runPredatorAbab.mjs';
import { extractMetrics } from '../bench/measureLib.mjs';


/** A schema's slots: its keys but the three derived sizes, as [key, slot]. */
function slotsOf(S) {
  // The three derived names are numbers but not slots. Filtering by shape alone lets STRIDE_FLOATS count itself and fail
  // the bound check it exists to enforce.
  const DERIVED = new Set(['STRIDE_FLOATS', 'BUFFER_SIZE_PER_WORKER', 'BUFFER_SIZE']);
  return Object.entries(S).filter(([k]) => !DERIVED.has(k) && /^[A-Z][A-Z0-9_]*$/.test(k) && typeof S[k] === 'number');
}

// ---------------------------------------------------------------------------
// 1. The stat slots exist, are unique, and do not collide
// ---------------------------------------------------------------------------

test('the light pass\'s stat slots are the lighting worker\'s, and its stride accounts for them', () => {
  const S = LIGHTING_STATS;
  assert.equal(S.SHADOW_Q_MS, 5);
  assert.equal(S.STAMP_LIGHTS_MS, 6);
  assert.equal(S.VISIBILITY_MS, 7);
  assert.equal(S.PACKS_DROPPED, 8);
  assert.equal(S.PACKS_HELD, 9);
  assert.equal(S.PACKS_FORCED, 10);
  assert.equal(S.SWEEPS_DROPPED, 11);
  // 0..11 is 12 slots. If STRIDE_FLOATS lags, the worker writes past its own buffer.
  assert.equal(S.STRIDE_FLOATS, 12);
  assert.equal(S.BUFFER_SIZE, 12 * 4);
  for (const key of ['SHADOW_Q_MS', 'STAMP_LIGHTS_MS', 'VISIBILITY_MS', 'VISIBLE_LIGHTS_MS']) {
    assert.equal(PRE_RENDER_STATS[key], undefined, `${key} is not pre-render's any more`);
  }
});

test('every stat slot is distinct and below the stride (pre-render\'s and the lighting worker\'s)', () => {
  // Pre-render's light slots are retired (LW-6): 13 and 14 belong to no key, and nothing else moved into them.
  for (const [S, retired, label] of [[PRE_RENDER_STATS, [13, 14], 'PRE_RENDER_STATS'], [LIGHTING_STATS, [], 'LIGHTING_STATS']]) {
    const seen = new Map();
    for (const [k, v] of slotsOf(S)) {
      assert.ok(Number.isInteger(v), `${label}.${k} = ${v} is not an integer slot`);
      assert.ok(v >= 0 && v < S.STRIDE_FLOATS, `${label}.${k} = ${v} is outside the ${S.STRIDE_FLOATS}-slot stride`);
      assert.ok(!seen.has(v), `${label}: ${k} and ${seen.get(v)} both claim slot ${v}`);
      assert.ok(!retired.includes(v), `${label}.${k} took retired slot ${v}`);
      seen.set(v, k);
    }
    // The stride must be exactly the slots and the retired ones, not a lower number that merely happens to fit. This
    // is the check ADOBE_MS would have failed.
    assert.equal(seen.size + retired.length, S.STRIDE_FLOATS,
      `${label}: stride is ${S.STRIDE_FLOATS} but ${seen.size} slots are used and ${retired.length} retired`);
  }
});

test('no other pre-render stat moved when the light\'s slots left', () => {
  // The renumbering hazard. Every remaining slot must keep the index it had, or a saved sitting's sub-timer means
  // something different today than it did then.
  const expected = {
    FPS: 0, VISIBLE_ENTITIES: 1, VISIBLE_PARTICLES: 2, VISIBLE_DECORATIONS: 3,
    SHADOWS_UPDATED: 4, RENDER_QUEUE_SIZE: 5, MSG_MS: 6, SKIPPED_FRAMES: 7,
    STEP_MS: 8, COLLECT_MS: 9, SORT_MS: 10, EMIT_MS: 11, CUSTOM_LAYER_MS: 12,
    ADOBE_MS: 15, WAIT_MS: 16, SPRITE_PACK_MS: 17, IDLE_MS: 18,
  };
  for (const [k, v] of Object.entries(expected)) {
    assert.equal(PRE_RENDER_STATS[k], v, `${k} moved from slot ${v} to ${PRE_RENDER_STATS[k]}`);
  }
});

// ---------------------------------------------------------------------------
// 2. The phases are actually timed, reset each step, and published, on the real worker
// ---------------------------------------------------------------------------

/**
 * LW-2's golden frames with the lighting worker's detailed stats on even frames only, its stats bound to a buffer of
 * their own; each step's timers, whether it published a pack, and the stats reportFPS wrote after it (into a buffer
 * whose timers' slots held a mark before: a slot reportFPS leaves alone keeps it).
 */
async function timedSteps() {
  const MARK = -7;
  const buffer = new SharedArrayBuffer(LIGHTING_STATS.BUFFER_SIZE);
  const stats = createStatsReader(buffer, LIGHTING_STATS);
  const steps = [];
  let serial = -1;
  await runShadowFrames({
    beforePack(pre, f, rows, lighting) {
      lighting.stats = createStatsWriter(buffer, LIGHTING_STATS);
      lighting.collectDetailedStats = f.k % 2 === 0;
      for (const key of ['SHADOW_Q_MS', 'STAMP_LIGHTS_MS', 'VISIBILITY_MS']) stats[LIGHTING_STATS[key]] = MARK;
      serial = Atomics.load(lighting._lightState, 0);
    },
    afterPack(pre, f, rows, got, lighting) {
      const published = Atomics.load(lighting._lightState, 0) !== serial;
      lighting.reportFPS();
      steps.push({
        k: f.k, detail: lighting.collectDetailedStats, published,
        shadowQ: lighting.shadowQTimeThisFrame, stampLights: lighting.stampLightsTimeThisFrame,
        visibility: lighting.visibilityTimeThisFrame,
        stats: {
          SHADOW_Q_MS: stats[LIGHTING_STATS.SHADOW_Q_MS], STAMP_LIGHTS_MS: stats[LIGHTING_STATS.STAMP_LIGHTS_MS],
          VISIBILITY_MS: stats[LIGHTING_STATS.VISIBILITY_MS], PACKS_DROPPED: stats[LIGHTING_STATS.PACKS_DROPPED],
        },
      });
      lighting.collectDetailedStats = false;
      lighting.stats = new Float32Array(0);
    },
  });
  return { steps, MARK };
}

// One run for the file: each worker is one instance a process, and a run starts from the state the last one left.
const TIMED = timedSteps();

test('SHADOW_Q_MS and STAMP_LIGHTS_MS time each step\'s pack under collectDetailedStats, and are reset every step', async () => {
  const { steps } = await TIMED;
  const timed = steps.filter((s) => s.detail && s.published);
  assert.ok(timed.length >= 5, `steps that packed with detailed stats: ${timed.length}`);
  for (const s of timed) assert.ok(s.shadowQ > 0, `frame ${s.k}: the pack is timed (${s.shadowQ})`);
  assert.ok(timed.some((s) => s.stampLights > 0), 'the stamp lights\' pick is timed');
  // A timer that is set but not reset reads the last step that set it: a phase that runs on some steps and not others
  // would report a stale positive number forever, which is worse than zero because it looks like work.
  for (const s of steps.filter((x) => !x.detail)) {
    assert.equal(s.shadowQ, 0, `frame ${s.k}: SHADOW_Q_MS reset (no detailed stats)`);
    assert.equal(s.stampLights, 0, `frame ${s.k}: STAMP_LIGHTS_MS reset`);
  }
  // No walls in this scene: the sweep's timer stays 0 every step.
  for (const s of steps) assert.equal(s.visibility, 0, `frame ${s.k}: no walls, no VISIBILITY_MS`);
});

test('the timers are published under collectDetailedStats only; the counters always', async () => {
  const { steps, MARK } = await TIMED;
  for (const s of steps) {
    if (s.detail) {
      assert.equal(s.stats.SHADOW_Q_MS, Math.fround(s.shadowQ), `frame ${s.k}: SHADOW_Q_MS published`);
      assert.equal(s.stats.STAMP_LIGHTS_MS, Math.fround(s.stampLights), `frame ${s.k}: STAMP_LIGHTS_MS published`);
      assert.equal(s.stats.VISIBILITY_MS, 0, `frame ${s.k}: VISIBILITY_MS published`);
    } else {
      // The detailed rows stay off the always-published path, which stays cheap.
      for (const key of ['SHADOW_Q_MS', 'STAMP_LIGHTS_MS', 'VISIBILITY_MS']) {
        assert.equal(s.stats[key], MARK, `frame ${s.k}: ${key} left alone without detailed stats`);
      }
    }
    assert.equal(s.stats.PACKS_DROPPED, 0, `frame ${s.k}: the counters are written every step (none dropped in lockstep)`);
  }
});

// ---------------------------------------------------------------------------
// 3. The overlap, which is the one nothing else catches
// ---------------------------------------------------------------------------

test('STAMP_LIGHTS_MS is contained in SHADOW_Q_MS', async () => {
  // The containment measured: each step's stamp lights' time is inside its pack's (the panel's NESTED kind below).
  const { steps } = await TIMED;
  for (const s of steps.filter((x) => x.detail)) {
    assert.ok(s.stampLights <= s.shadowQ, `frame ${s.k}: STAMP_LIGHTS_MS ${s.stampLights} inside SHADOW_Q_MS ${s.shadowQ}`);
  }
});

// ---------------------------------------------------------------------------
// 4. The timer can be named as a primary, or it is still invisible
// ---------------------------------------------------------------------------

test('the light\'s timers are reachable by the A/B harness as a metric, from the lighting worker', () => {
  // The whole point of E-29. A timer nobody can select is not instrumentation, it is a number in a buffer.
  // A run's report as the bench writes it, the lighting worker's averages in it.
  const report = {
    workers: [{
      id: 'lighting', type: 'lighting',
      statsSamplesAverage: { STEP_MS: 4, WAIT_MS: 1, SHADOW_Q_MS: 2.5, STAMP_LIGHTS_MS: 1.5, VISIBILITY_MS: 0.5 },
    }],
  };
  const abab = predatorMetrics(report);
  assert.equal(abab.lighting_STAMP_LIGHTS_MS, 1.5, 'the A/B runner cannot resolve STAMP_LIGHTS_MS as a metric');
  assert.equal(abab.lighting_SHADOW_Q_MS, 2.5, 'the A/B runner cannot resolve SHADOW_Q_MS as a metric');
  const ml = extractMetrics(report);
  for (const key of ['SHADOW_Q_MS', 'STAMP_LIGHTS_MS', 'VISIBILITY_MS']) {
    assert.equal(ml[key], report.workers[0].statsSamplesAverage[key], `measureLib does not collect ${key} from the lighting worker`);
  }
  assert.equal(ml.lighting_STEP_MS, 3, 'measureLib does not collect the lighting worker\'s own work (STEP_MS less WAIT_MS)');
});

test('the debug panel shows them in the lighting worker\'s group, with labels that do not imply a sum', () => {
  const row = (group, key) => WORKER_DISPLAY_CONFIG[group].stats.find((s) => s.key === key);
  // None may be a COUNT row, or the panel formats a millisecond value as a count. STAMP_LIGHTS_MS sits inside
  // SHADOW_Q_MS (point 3 above), so it is NESTED: as TIME the panel's Rest subtracted it twice (review M3,
  // performanceRestMs.test.js).
  assert.deepEqual(
    ['SHADOW_Q_MS', 'STAMP_LIGHTS_MS', 'VISIBILITY_MS'].map((k) => [row('lighting', k)?.label, row('lighting', k)?.kind]),
    [['ShadowPack', STAT_KIND.TIME], ['StampLights', STAT_KIND.NESTED], ['Vis', STAT_KIND.TIME]],
  );
  // Pre-render's group has none of them now.
  for (const k of ['SHADOW_Q_MS', 'STAMP_LIGHTS_MS', 'VISIBILITY_MS', 'VISIBLE_LIGHTS_MS']) {
    assert.equal(row('preRender', k), undefined, `pre-render's panel group still shows ${k}`);
  }
});
