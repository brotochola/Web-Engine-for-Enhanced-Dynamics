/**
 * DX-MESSAGES MSG-4: what a scene class needs on every thread, in a module with no page imports. The page's Scene
 * extends it; the bundle's workers give scene scripts this class as their `Scene` (workers/workerWeed.js), so a scene
 * has the same statics in source and in the bundle. Not a public name: games write `extends Scene`.
 */
import { checkSceneTarget } from './debug/devChecks.js';
import { liveSceneConfig } from './sceneConfig.js';
import { onSceneReset } from '../util/sceneReset.js';

/** A Scene.send from a worker to the page: { msg, data }. */
export const SCENE_SEND_MSG = 'weedSceneSend';

/** The scene class this worker loaded (the debug check of Scene.send compares against it), or null. */
let workerSceneClass = null;

/** A worker's view of its scene's config (Scene.config: sceneConfig.js), or null before its boot. */
let workerSceneConfig = null;

/**
 * N-508: a worker binds the config its boot and its init carry (AbstractWorker), seen through the live view for
 * Scene.config; the worker's own code keeps reading the plain object.
 * @param {object|null} config
 */
export function bindWorkerSceneConfig(config) {
  workerSceneConfig = config !== null && typeof config === 'object' ? liveSceneConfig(config) : null;
}

/** A worker: the scene class its scene script defined (AbstractWorker, once the scripts are loaded). */
export function bindWorkerSceneClass(SceneClass) {
  workerSceneClass = typeof SceneClass === 'function' ? SceneClass : null;
}

// N-666: the scene ends, and its class and config go with it.
onSceneReset(() => {
  workerSceneClass = null;
  workerSceneConfig = null;
});

export class SceneCore {
  /**
   * N-508: the running scene's config, resolved (its static config over the engine's defaults), the same on every
   * thread: the page, an entity on a logic worker, a custom worker. A live key (lighting.updateInterval, the sun's keys
   * in lighting.sun) reads its value now and takes a write from the next frame on every worker:
   * `Scene.config.lighting.updateInterval = 2`. Any other key applies when the scene loads, and a write to it while the
   * scene runs throws, naming it (sceneConfig.js). A scene class's own `static config` is its declaration; on the page
   * the running scene's `this.config` is this same view once its workers started. null when no scene runs here.
   * @returns {object|null}
   */
  static get config() {
    if (typeof window !== 'undefined') return window.scene ? window.scene.config : null;
    return workerSceneConfig;
  }

  /**
   * Send the running scene anything structured-cloneable: its onMessage(data) runs on the main thread, with its own
   * copy, as the message arrives (a send on the page itself arrives in a microtask). The same call on every thread:
   * `PredatorsScene.send(data)` (an entity that imports its scene names it only inside its functions: the scene imports
   * the entity too), or `Scene.send(data)` for code that does not import it. In debug mode a scene class the running
   * scene is not (nor extends) throws, naming the running one.
   * @param {*} data
   * @returns {boolean} false when nothing was sent (no scene runs on the page)
   */
  static send(data) {
    if (typeof window !== 'undefined') {
      const scene = window.scene;
      if (!scene) return false;
      checkSceneTarget(this, scene.constructor);
      const copy = structuredClone(data);
      queueMicrotask(() => {
        if (window.scene === scene) scene._deliverMessage(copy);
      });
      return true;
    }
    if (typeof self === 'undefined' || typeof self.postMessage !== 'function') return false;
    checkSceneTarget(this, workerSceneClass);
    self.postMessage({ msg: SCENE_SEND_MSG, data });
    return true;
  }
}
