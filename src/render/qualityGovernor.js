/**
 * DX-AUTOQUALITY: when to lower or raise the quality, from the time between the frames the renderer draws. No GPU and
 * no engine state: the renderer feeds it each drawn frame's interval (pixi/renderQuality.js) and applies the level it
 * answers. Its own clock is the sum of the intervals it was fed, so a test drives it frame by frame.
 *
 * - Down: the frames' average interval (an exponential mean over about ten frames) stays over the budget (1000 /
 *   minFps) for DOWN_AFTER_MS: one level down.
 * - Up: it stays at or under HEADROOM of the budget for the level's wait (UP_AFTER_MS to start with): one level up.
 * - A step up that has to come down again within PROBE_MS failed: the wait before trying it again doubles, up to
 *   UP_AFTER_MAX_MS. So a load that sits between two levels tries the better one ever more rarely instead of swinging.
 * - After every change the mean starts again (SETTLE_MS of frames are not counted): the first frames at a new level pay
 *   for its targets being made.
 */

/** ms the frames must run long before a step down. */
export const DOWN_AFTER_MS = 1000;
/** ms the frames must hold their rate before the first try of a step up. */
export const UP_AFTER_MS = 5000;
/** The longest wait before trying a step up again. */
export const UP_AFTER_MAX_MS = 120000;
/** A step down this soon after a step up means the step up failed. */
export const PROBE_MS = 3000;
/** ms after a change whose frames are not counted. */
export const SETTLE_MS = 500;
/** A step up waits for frames at this share of the budget or less (hysteresis against the step down's 1). */
export const HEADROOM = 0.95;
/** The weight of each new interval in the mean. */
const MEAN_WEIGHT = 0.1;
/** Intervals over this (a pause, a hidden tab, a hitch) are not counted. */
const LONGEST_INTERVAL_MS = 250;

export class QualityGovernor {
  /**
   * @param {number} steps the highest level (the quality steps the scene has)
   */
  constructor(steps) {
    /** The level now: 0 as configured, up to steps. */
    this.level = 0;
    /** The highest level. */
    this.steps = steps | 0;
    /** The frame budget, ms (1000 / minFps). */
    this.budgetMs = 1000 / 55;
    /** The clock: the sum of the intervals fed. */
    this.nowMs = 0;
    /** The mean interval, NaN until a frame after a change is counted. */
    this.meanMs = NaN;
    /** Since when the mean is over the budget (NaN: it is not). */
    this.slowSinceMs = NaN;
    /** Since when the mean is within the headroom (NaN: it is not). */
    this.fastSinceMs = NaN;
    /** When the last change was. */
    this.changedAtMs = -Infinity;
    /** When the last step up was (-Infinity: none since the last step down). */
    this.upAtMs = -Infinity;
    /** Each level's wait before a step up from it, ms (index: the level stepped up from). */
    this.upAfterMs = new Float64Array(this.steps + 1).fill(UP_AFTER_MS);
  }

  /**
   * The budget for a frame rate.
   * @param {number} minFps
   */
  setMinFps(minFps) {
    this.budgetMs = 1000 / minFps;
  }

  /** Back to level 0 and a fresh start (the governor turned off, a new scene). */
  reset() {
    this.level = 0;
    this.meanMs = NaN;
    this.slowSinceMs = NaN;
    this.fastSinceMs = NaN;
    this.changedAtMs = this.nowMs;
    this.upAtMs = -Infinity;
    this.upAfterMs.fill(UP_AFTER_MS);
  }

  /**
   * One drawn frame's interval.
   * @param {number} intervalMs ms since the frame drawn before it
   * @returns {number} the level to draw at
   */
  frame(intervalMs) {
    if (!(intervalMs > 0) || intervalMs > LONGEST_INTERVAL_MS) return this.level;
    const now = (this.nowMs += intervalMs);
    if (now - this.changedAtMs < SETTLE_MS) return this.level;
    const mean = this.meanMs === this.meanMs ? this.meanMs + (intervalMs - this.meanMs) * MEAN_WEIGHT : intervalMs;
    this.meanMs = mean;
    const budget = this.budgetMs;
    if (mean > budget) {
      this.fastSinceMs = NaN;
      if (this.slowSinceMs !== this.slowSinceMs) this.slowSinceMs = now;
      if (now - this.slowSinceMs >= DOWN_AFTER_MS && this.level < this.steps) this._down(now);
    } else {
      this.slowSinceMs = NaN;
      if (mean > budget * HEADROOM) this.fastSinceMs = NaN;
      else if (this.fastSinceMs !== this.fastSinceMs) this.fastSinceMs = now;
      if (this.level > 0 && this.fastSinceMs === this.fastSinceMs && now - this.fastSinceMs >= this.upAfterMs[this.level]) {
        this._up(now);
      }
    }
    return this.level;
  }

  _down(now) {
    // A step up that comes down this soon failed: the level it came from waits twice as long before the next try.
    if (now - this.upAtMs < PROBE_MS) {
      const wait = this.upAfterMs[this.level + 1] * 2;
      this.upAfterMs[this.level + 1] = wait > UP_AFTER_MAX_MS ? UP_AFTER_MAX_MS : wait;
    }
    this.upAtMs = -Infinity;
    this.level++;
    this._changed(now);
  }

  _up(now) {
    this.level--;
    this.upAtMs = now;
    this._changed(now);
  }

  _changed(now) {
    this.changedAtMs = now;
    this.meanMs = NaN;
    this.slowSinceMs = NaN;
    this.fastSinceMs = NaN;
  }
}
