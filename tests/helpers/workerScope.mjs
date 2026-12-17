/**
 * A worker's global scope for worker code a Node test runs in its own realm (the physics host and its bridge, CR-39:
 * ES modules that read `self.postMessage`, `performance.now()`, `requestAnimationFrame`, … as globals). `scope.run(fn)`
 * puts the scope's names on globalThis while fn runs and puts the test's own back after it, so the test runner's
 * timers and console are never the worker's, and several workers in one file keep apart. What the worker sets on its
 * global scope while it runs (`onmessage`, `rng`, a silenced console.log) stays in its scope.
 */

/** The names a scope always has, besides those it is given: `self` is the global scope itself. */
const OWN = ['self', 'onmessage', 'rng'];

/**
 * @param {Record<string, any>} globals the worker's names: name, postMessage, performance, the frame and timer
 *   functions, console, navigator…
 * @returns {{ globals: Record<string, any>, run: <T>(fn: () => T) => T }}
 */
export function workerScope(globals) {
  const scope = { onmessage: null, rng: undefined, ...globals };
  const keys = [...new Set([...Object.keys(scope), ...OWN])];
  let depth = 0;
  let saved = null;
  return {
    globals: scope,
    run(fn) {
      if (depth++ === 0) {
        saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
        for (const key of keys) {
          const value = key === 'self' ? globalThis : scope[key];
          Object.defineProperty(globalThis, key, { value, writable: true, configurable: true, enumerable: false });
        }
      }
      try {
        return fn();
      } finally {
        if (--depth === 0) {
          for (const [key, descriptor] of saved) {
            if (key !== 'self') scope[key] = globalThis[key];
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
          }
          saved = null;
        }
      }
    },
  };
}

/** A console of the worker's own (the host silences console.log on it), quiet unless `loud`. */
export function workerConsole(loud = false) {
  if (loud) return Object.create(console);
  const quiet = () => {};
  return { log: quiet, info: quiet, debug: quiet, warn: quiet, error: quiet };
}
