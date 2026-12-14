// Engine chatter gate for workers and bootstrap. Default off — opt in with
// debug.verboseWorkers. A game's own console.log is never touched; console.warn
// / console.error stay for the engine too (capacity contracts, real failures).

import { onSceneReset } from './sceneReset.js';

let verboseWorkers = false;

// N-666: the scene ends, and its debug.verboseWorkers with it (the next scene's boot is quiet until its config says).
onSceneReset(() => {
  verboseWorkers = false;
});

export function setVerboseWorkers(on) {
  verboseWorkers = !!on;
}

export function debugWorkerLog(...args) {
  if (verboseWorkers) console.log(...args);
}
