/**
 * Keeps a GPU-bound renderer from submitting frames faster than the GPU finishes them
 * (E-97 in docs/internal/EXECUTION_PLAN.md; WebGPU: E-97b).
 *
 * A worker's rAF fires at the display rate whatever the GPU's backlog. When a frame takes the GPU
 * longer than a vsync, every tick still submitted one, and the browser dropped frames it never
 * showed: `bunnyMarkScene` (250 000 sprites, GPU at ~98 %) presented 44 frames a second with a 3 ms
 * Pixi step and 55 with a 14 ms one, the slower CPU being the only thing that paced it. Paced, 60.
 * WebGPU did the same (43 presented with a 2.5 ms Pixi step).
 *
 * The frame submitted a number of ticks back (the frames in flight) must be finished before a tick
 * submits another. More than one frame in flight keeps the GPU fed (a WebGL sync's status changes
 * only between tasks, so waiting on the last frame would idle the GPU every other tick).
 * - WebGL2: a fence after each frame, read two or three frames later (E-675, below).
 * - WebGPU: `queue.onSubmittedWorkDone()` after each frame, three in flight. Its promises resolve
 *   in submission order, so frames finished is the count of resolutions, and one bound callback
 *   serves them all.
 */

/**
 * E-675: three frames in flight, about 50 ms from a frame's tick to the tick that needs it finished. With two (33 ms)
 * a GPU that kept up still held ticks: one of Pixi's long frames (14 ms) met the GPU side's 19-20 ms (Chrome's command
 * decoding, the uploads, the draws) and the tick waited, in bursts (bunnyMark 590 000 on a GTX 1650 busy 55-64 %:
 * 39-116 held ticks in 10 s, none with three; R-2904, R-2905). WebGPU keeps three always: a full Radeon drew 11-21 %
 * more frames with them (R-2906, R-2907).
 */
const FRAMES_IN_FLIGHT = 3;
// E-675: WebGL's frames in flight on a GPU that is full. There a third frame drew no more frames and cost every worker
// time (the Radeon: bunnyMark 250 000 drawn -3.3 %, Pixi +23-43 %; heavy Predator drawn -7.6 %; R-2906, R-2907), so a
// WebGL pacer that holds more than a third of its ticks with three goes back to two, and to three again when it holds
// fewer than a quarter with two. Holding a tick with three means the GPU, not the time to it, is what is short: a GPU
// that kept up held none (bunnyMark 590 000 to 700 000 on the GTX 1650) and a full one 35-45 %; two hold as many or more.
const FULL_GPU_FRAMES_IN_FLIGHT = 2;
// E-675: the ticks a WebGL pacer counts its held ones over before it decides (two seconds at 60 Hz).
const ADAPT_TICKS = 120;
// gl.UNSIGNALED. A lost context answers null, which is not a reason to wait.
const UNSIGNALED = 0x9118;
// A frame that never reports done (a driver bug, a lost device) must not stop drawing for good:
// after this many skipped ticks in a row the frame is submitted anyway, as it was before pacing.
const MAX_SKIPS = 8;

export class GpuFramePacer {
  constructor() {
    /** True once bound to a context or device that can be paced. */
    this.enabled = false;
    this._gl = null;
    // The last three frames' fences, the oldest at _slot (the next one written).
    this._fences = Array.from({ length: FRAMES_IN_FLIGHT }, () => null);
    this._slot = 0;
    /** E-675: the WebGL frames in flight now, FRAMES_IN_FLIGHT or FULL_GPU_FRAMES_IN_FLIGHT. */
    this.glFramesInFlight = FRAMES_IN_FLIGHT;
    // E-675: ticks and held ticks counted towards the next decision.
    this._adaptTicks = 0;
    this._adaptHeld = 0;
    this._queue = null;
    this._submitted = 0;
    this._completed = 0;
    this._onDone = () => {
      if (this._completed < this._submitted) this._completed++;
    };
    this._skips = 0;
    /** Ticks skipped since construction. */
    this.skipped = 0;
  }

  /** Pace a WebGL2 context (one without fenceSync is not paced). */
  bindGl(gl) {
    this.reset();
    this._queue = null;
    this._gl = gl && typeof gl.fenceSync === 'function' ? gl : null;
    this.enabled = this._gl !== null;
  }

  /** Pace a WebGPU device's queue. */
  bindDevice(device) {
    this.reset();
    this._gl = null;
    const queue = device && device.queue;
    this._queue = queue && typeof queue.onSubmittedWorkDone === 'function' ? queue : null;
    this.enabled = this._queue !== null;
  }

  /** True while the GPU still holds the frame submitted the frames in flight ago: submit nothing now. */
  busy() {
    if (this._gl !== null) return this._glBusy(this._gl);
    if (this._queue === null || this._submitted - this._completed < FRAMES_IN_FLIGHT) return false;
    if (this._skips < MAX_SKIPS) {
      this._skips++;
      this.skipped++;
      return true;
    }
    this._completed = this._submitted - 1;
    this._skips = 0;
    return false;
  }

  _glBusy(gl) {
    // The frame glFramesInFlight submits back: the oldest fence (three) or the one after it (two).
    const slot = this.glFramesInFlight === FRAMES_IN_FLIGHT ? this._slot : (this._slot + 1) % FRAMES_IN_FLIGHT;
    const fence = this._fences[slot];
    let held = false;
    if (fence !== null) {
      if (this._skips < MAX_SKIPS && gl.getSyncParameter(fence, gl.SYNC_STATUS) === UNSIGNALED) {
        this._skips++;
        this.skipped++;
        held = true;
      } else {
        gl.deleteSync(fence);
        this._fences[slot] = null;
        this._skips = 0;
      }
    }
    if (held) this._adaptHeld++;
    if (++this._adaptTicks === ADAPT_TICKS) this._adapt();
    return held;
  }

  /** E-675: three WebGL frames in flight while the GPU keeps up, two while it is full (FULL_GPU_FRAMES_IN_FLIGHT). */
  _adapt() {
    const held = this._adaptHeld;
    if (this.glFramesInFlight === FRAMES_IN_FLIGHT) {
      if (held * 3 > ADAPT_TICKS) this.glFramesInFlight = FULL_GPU_FRAMES_IN_FLIGHT;
    } else if (held * 4 < ADAPT_TICKS) {
      this.glFramesInFlight = FRAMES_IN_FLIGHT;
    }
    this._adaptTicks = 0;
    this._adaptHeld = 0;
  }

  /** After the frame's last GPU call. */
  submitted() {
    const gl = this._gl;
    if (gl !== null) {
      // With two in flight the frame three back was never read: done, as the one after it was.
      const old = this._fences[this._slot];
      if (old !== null) gl.deleteSync(old);
      this._fences[this._slot] = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      this._slot = this._slot + 1 === FRAMES_IN_FLIGHT ? 0 : this._slot + 1;
      return;
    }
    if (this._queue === null) return;
    this._submitted++;
    this._skips = 0;
    this._queue.onSubmittedWorkDone().then(this._onDone);
  }

  /** The context or device was lost or restored: what it had in flight is gone. */
  reset() {
    this._fences.fill(null);
    this._slot = 0;
    this.glFramesInFlight = FRAMES_IN_FLIGHT;
    this._adaptTicks = 0;
    this._adaptHeld = 0;
    this._completed = this._submitted;
    this._skips = 0;
  }
}
