/**
 * What a spawn's config travels in: an x/y-only one stays on Transform and the SAB spawn ring, one with more keys is
 * posted (create()'s in one extras message with the drain ack).
 */

export function isXyOnlySpawnConfig(config) {
  if (config == null) return true;
  for (const key in config) {
    if (key === 'x' || key === 'y' || key === 'forceProcessOnLogicWorker') continue;
    return false;
  }
  return true;
}

/**
 * Whether the spawn command ring can carry this spawn (N-10). A ring entry holds
 * the type, index and x/y only. Inside create() the other keys travel in the
 * extras sidecar; at runtime a config with more than x/y must take the
 * postMessage path, or those keys (polys, vx, ...) are lost on the way.
 * @param {object|null|undefined} config
 * @param {boolean} batchOpen - create()'s spawn batch is collecting extras
 * @returns {boolean}
 */
export function ringCarriesSpawnConfig(config, batchOpen) {
  return !!batchOpen || isXyOnlySpawnConfig(config);
}

/**
 * The config a spawn posts to the thread that sets it up: `parent` as the parent's index. An entity would be cloned
 * whole, and a field of it that does not clone (a function) would throw.
 * @param {object} config
 * @returns {object} config itself when its parent is an index, or it has none
 */
export function postableSpawnConfig(config) {
  const parent = config.parent;
  return typeof parent === 'object' && parent !== null ? { ...config, parent: parent.index } : config;
}

/**
 * create()'s spawns post their configs in one message, at its end: when one does not clone (a function in it), the
 * browser's error names neither the spawn nor the key. This one does.
 * @param {Error} error - what the post threw
 * @param {Array<{ className: string, spawnConfig: object }>} extras
 * @returns {Error} `error` itself when it is not about a config
 */
export function namedCloneError(error, extras) {
  if (error?.name !== 'DataCloneError') return error;
  for (const { className, spawnConfig } of extras) {
    for (const key in spawnConfig) {
      try {
        structuredClone(spawnConfig[key]);
      } catch {
        return new Error(
          `WeedJS: ${className}.spawn() in create(): its config's ${key} cannot be sent to the logic worker (${error.message})`,
          { cause: error },
        );
      }
    }
  }
  return error;
}
