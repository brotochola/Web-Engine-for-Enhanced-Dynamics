// waitMeter.js - wall time this thread spent BLOCKED ON A SIBLING.
//
// E-01 in docs/internal/EXECUTION_PLAN.md.
//
// `WAIT_MS` has existed in the pre-render stats schema since the beginning and was
// assigned `0` from two places (`preRenderWorker.js:150` and `:926`) and never
// incremented anywhere in `src/`, so the debug panel showed a hardcoded zero for
// every session. HOW_WE_MEASURE.md makes WAIT_MS a primary for "the join waits less"
// hypotheses - "time spent blocked on a sibling or on Pixi ... It is not algorithm
// time. Subtract it before saying the algorithm got cheaper" - and that rule had no
// metric to point at on any worker.
//
// One meter a thread: this module's WAIT_METER (each worker has its own instance of the
// module). The code that blocks adds to `WAIT_METER.ms` itself (box2dSyncSlot.js's waits,
// in the logic workers and in the physics worker); the worker loops reset and publish it
// (AbstractWorker, the physics host).
//
// What this is NOT: it is not scheduler idle - that is `IDLE_MS`, measured
// independently in `AbstractWorker._runFrame` - and it must never be folded into
// STEP_MS. HOW_WE_MEASURE is explicit that WAIT_MS "is not algorithm time".

/** This thread's blocked-on-sibling milliseconds this frame. Hot code adds to `.ms` directly. */
export const WAIT_METER = { ms: 0 };

/**
 * Called once per frame by the owning worker, BEFORE it publishes stats.
 *
 * Reset-then-publish is the order on purpose: the waits happen inside `update()`,
 * so the value is already accumulated by the time `reportFPS()` runs.
 */
export function resetWaitMeter() {
  WAIT_METER.ms = 0;
}

/** Add `ms` blocked on a sibling this frame (logic's wait for the page's frame, E-219; spatial's for logic, E-328). */
export function addWaitMs(ms) {
  if (ms > 0) WAIT_METER.ms += ms;
}

/** This frame's accumulated blocked-on-sibling milliseconds. */
export function waitMeterMs() {
  return WAIT_METER.ms;
}

// E-581: how often a bounded wait (logic's input wait, spatial's wait for logic; until R-2869 also pre-render's,
// Pixi's and physics's) ends past its budget, and by how much. In Chrome 158 a sub-millisecond Atomics.wait sleeps, so a
// wait nobody ends in time runs to the OS timer. Running totals since the worker started, this thread's own:
// [WAIT_TOTAL_WAITS] waits that blocked, [WAIT_TOTAL_OVERRUNS] those that ended more than WAIT_OVERRUN_SLACK_MS past the
// budget, [WAIT_TOTAL_OVER_MS] the time past it summed over those, [WAIT_TOTAL_BIG] those 1 ms or more past it. Each
// worker's frame meters copy them to its frame totals slot (frameTotals.js setWaitTotals).
const TOTALS = new Float64Array(4);
const WAIT_TOTAL_WAITS = 0;
const WAIT_TOTAL_OVERRUNS = 1;
const WAIT_TOTAL_OVER_MS = 2;
const WAIT_TOTAL_BIG = 3;
/** A wait that ends this little past its budget ended on time (the clock read after it, a spin's last turn). */
export const WAIT_OVERRUN_SLACK_MS = 0.05;

/** This thread's running wait totals (see above). */
export function waitTotals() {
  return TOTALS;
}

/** A bounded wait that blocked ended `waitedMs` after it began, against `budgetMs` (E-581). */
export function noteWaitEnd(waitedMs, budgetMs) {
  const t = TOTALS;
  t[WAIT_TOTAL_WAITS] += 1;
  const over = waitedMs - budgetMs;
  if (over > WAIT_OVERRUN_SLACK_MS) {
    t[WAIT_TOTAL_OVERRUNS] += 1;
    t[WAIT_TOTAL_OVER_MS] += over;
    if (over >= 1) t[WAIT_TOTAL_BIG] += 1;
  }
}
