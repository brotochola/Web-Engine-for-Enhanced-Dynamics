// hostClock.js: on the client, what time it is on the host and which of its moments to draw now.

/** A sample further than this from the estimate replaces it (ms): the host stopped, or the scene began again. */
const JUMP_MS = 500;
/** The share of each send in the estimate: over about a second, so one late packet does not move the picture. */
const SHARE = 0.1;
/** The furthest past the newest send that units are carried along (ms): then they wait for the host. */
const FURTHEST_MS = 250;

export class HostClock {
  /** @param {number} delay how far behind the host the client draws, ms */
  constructor(delay) {
    this.delay = delay;
    /** The host's clock less this page's; NaN before the first send. */
    this._offset = NaN;
    this._newest = -Infinity;
    this._drawn = -Infinity;
  }

  /** A send of the host's time `sim` came in at this page's `local` (netNow). The newest one only. */
  hear(sim, local) {
    if (sim <= this._newest) return;
    this._newest = sim;
    const sample = sim - local;
    const off = sample - this._offset;
    if (off > -JUMP_MS && off < JUMP_MS) this._offset += off * SHARE;
    else {
      this._offset = sample;
      this._drawn = -Infinity;
    }
  }

  /** The host's time to draw at this page's `local`, never back from the last one; NaN before the first send. */
  draw(local) {
    let t = local + this._offset - this.delay;
    if (Number.isNaN(t)) return NaN;
    if (t > this._newest + FURTHEST_MS) t = this._newest + FURTHEST_MS;
    if (t < this._drawn) t = this._drawn;
    this._drawn = t;
    return t;
  }
}
