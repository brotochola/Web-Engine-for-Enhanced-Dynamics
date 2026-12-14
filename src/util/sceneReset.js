// N-666 (the outside review's F5): the engine's module state of one scene, reset where it is declared. A worker kept for
// the next scene (GameEngine keepWorkers) and the page keep their realms, so whatever a module holds for a scene (a
// binding, a class's static, a cache) outlives it unless its module puts it back. Each module that holds some registers
// its reset here, once, beside that state; resetEngineModules (engineModuleReset.js) runs them when a scene ends, on the
// page and in each kept worker.

/** @type {Array<() => void>} */
const resets = [];

/**
 * Register `reset`, which puts back what its module keeps for one scene as a realm that never ran a scene has it. Call
 * it once, at the module's top level, beside that state.
 * @param {() => void} reset
 */
export function onSceneReset(reset) {
  resets.push(reset);
}

/**
 * Every registered reset, the last registered first: a module's runs before those of the modules it imports (they
 * loaded, and registered, before it), so a reset may still use what it imports.
 */
export function runSceneResets() {
  for (let i = resets.length - 1; i >= 0; i--) resets[i]();
}
