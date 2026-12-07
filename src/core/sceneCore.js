/**
 * DX-MESSAGES MSG-4: what a scene class needs on every thread, in a module with no page imports. The page's Scene
 * extends it; the bundle's workers give scene scripts this class as their `Scene` (workers/workerWeed.js), so a scene
 * has the same statics in source and in the bundle. Not a public name: games write `extends Scene`.
 */
import { checkSceneTarget } from './debug/devChecks.js';

/** A Scene.send from a worker to the page: { msg, data }. */
export const SCENE_SEND_MSG = 'weedSceneSend';

/** The scene class this worker loaded (the debug check of Scene.send compares against it), or null. */
let workerSceneClass = null;

/** A worker: the scene class its scene script defined (AbstractWorker, once the scripts are loaded). */
export function bindWorkerSceneClass(SceneClass) {
  workerSceneClass = typeof SceneClass === 'function' ? SceneClass : null;
}

export class SceneCore {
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
