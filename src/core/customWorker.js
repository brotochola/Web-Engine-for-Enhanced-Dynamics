// customWorker.js — a game's own worker (DX-CUSTOMWORKER): `class WeatherWorker extends WEED.CustomWorker`, declared
// by the scene with `static customWorkers = [[WeatherWorker, { fixedFps: 2 }]]`. The engine makes the Worker, loads the
// scene's module in it and runs the class there (workers/customWorkerHost.js), off the frame chain: a 200 ms step of
// its own holds up no frame of the engine's.

import { customWorkerRoutes } from './customWorkerRoutes.js';

/**
 * What a game's worker class extends. The host makes one instance per copy and calls its hooks:
 * - `create()`: once, before the scene starts (may be async: the scene waits for it);
 * - `update(dtRatio, deltaTime)`: each of its frames, at its own pace (`fixedFps`, `noLimitFPS`, else the display's).
 *   A class without `update` gets no frames: it runs when a message arrives;
 * - `onMessage(data)`: what `WeatherWorker.send(data)` sent, a copy the worker may keep.
 *
 * It reads and writes what a logic worker can: every component, SharedResource, Camera, Mouse, Keyboard, Sun,
 * Decoration... (two writers on one field are the game's bug to avoid). It answers with DX-MESSAGES' calls
 * (`Farmer.send(data, i)`, `Farmer.sendFast(numbers, i)`, `FarmScene.send(data)`, `OtherWorker.send(data)`).
 */
export class CustomWorker {
  /**
   * The copies of this class the running scene declared (its `count`), set by the engine on every thread; 0 when the
   * running scene does not declare it. A sender that picks the copy: `RoutingWorker.send(data, i % RoutingWorker.workerCount)`.
   * @type {number}
   */
  static workerCount = 0;

  constructor() {
    /** This copy, 0 … workerCount - 1 (set by the engine before create()). */
    this.workerIndex = 0;
    /** How many copies of this class run. */
    this.workerCount = 1;
  }

  /** Once, before the scene starts; may be async (the scene waits). */
  create() {}

  /**
   * Send this custom worker anything structured-cloneable: its `onMessage(data)` gets a copy. The same call on every
   * thread that runs game code (the page, an entity on a logic worker, another custom worker). For requests and
   * notices: data every frame goes in a SharedResource.
   * @param {*} data
   * @param {number} [workerIndex] - the copy (0 … workerCount - 1); left out, the copy with the fewest unfinished
   *   messages (ties round robin)
   * @returns {boolean} false when nothing was sent (a thread with no way to the custom workers)
   */
  static send(data, workerIndex) {
    return customWorkerRoutes.send(this, data, workerIndex);
  }
}
