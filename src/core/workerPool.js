// SST-9: the workers a scene change keeps (GameEngine keepWorkers). When a scene ends, its kept workers reset themselves
// (AbstractWorker._resetForNextScene: the scene's state let go, the code, the compiled modules and what each worker
// keeps stay) and wait here, by the script they run, until the next scene's start takes them instead of making new
// ones (sceneWorkerBootstrap.js). What the next scene does not take is terminated then; GameEngine.destroy terminates
// whatever is left.

/**
 * The worker scripts a scene change keeps: every engine worker but physics (Box2D's memory) and the game's custom
 * workers. The renderer keeps its code and makes a new Pixi application on the next scene's canvas. The lighting worker
 * (LW-5) waits like the others; a next scene without one terminates it with the rest it does not take.
 */
export const KEPT_WORKER_SCRIPTS = Object.freeze([
  'spatialWorker', 'logicWorker', 'particleWorker', 'preRenderWorker', 'lightingWorker', 'pixiWorker',
]);

/** How long a worker may take to reset before it is terminated instead (it was busy, or failed). */
export const WORKER_RESET_TIMEOUT_MS = 5000;

/**
 * Ask `worker` to reset for the next scene and wait for its answer.
 * @param {Worker} worker
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>} true once it reset, false when it failed or did not answer in time
 */
export function resetWorkerForPool(worker, timeoutMs = WORKER_RESET_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      worker.onmessage = null;
      worker.onerror = null;
      console.warn(`[WeedJS] the ${worker.name} worker did not reset for the next scene in ${timeoutMs} ms: a new one starts instead`);
      resolve(false);
    }, timeoutMs);
    worker.onerror = (e) => {
      console.warn(`[WeedJS] the ${worker.name} worker failed while it reset for the next scene: ${e?.message || 'an error'}`);
      clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
      resolve(false);
    };
    worker.onmessage = (e) => {
      if (e.data?.msg !== 'resetDone') return;
      clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
      if (e.data.error) console.warn(`[WeedJS] a worker kept for the next scene failed to release its scene: ${e.data.error}`);
      resolve(!e.data.error);
    };
    worker.postMessage({ msg: 'reset' });
  });
}

export class WorkerPool {
  constructor() {
    /** @type {Map<string, Worker[]>} the workers that wait for a scene, by their script */
    this._byScript = new Map();
  }

  /** How many workers wait. */
  get size() {
    let n = 0;
    for (const list of this._byScript.values()) n += list.length;
    return n;
  }

  /** @param {string} script @param {Worker} worker */
  give(script, worker) {
    let list = this._byScript.get(script);
    if (!list) this._byScript.set(script, (list = []));
    list.push(worker);
  }

  /** @param {string} script @returns {Worker|null} a waiting worker of that script, or null */
  take(script) {
    const list = this._byScript.get(script);
    return list && list.length > 0 ? list.shift() : null;
  }

  /** Terminate every worker that still waits. */
  terminateAll() {
    for (const list of this._byScript.values()) {
      for (const worker of list) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
      }
    }
    this._byScript.clear();
  }
}
