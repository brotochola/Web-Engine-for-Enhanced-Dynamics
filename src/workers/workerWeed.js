/**
 * The `WEED` that workers hand to scene and entity scripts.
 *
 * Workers evaluate the scene file to find its entity classes, so every name an
 * entity may use at runtime is here: the names the page's WEED has too
 * (weedNames.js, N-303 CR-13). Main-thread-only names (GameEngine, saves, the
 * atlas inspector) are not. Bundled workers do not carry the main-thread
 * Scene (3 400 lines, many of its imports page-only): `class MyScene extends
 * Scene` extends SceneCore, the part of a scene class every thread needs
 * (DX-MESSAGES MSG-4: Scene.send), and the worker reads its statics
 * (`entities`, `sharedResources`). The page's Scene extends SceneCore too.
 */
import { sceneParams } from '../core/sceneParams.js';
import * as shared from '../weedNames.js';
import { enums } from '../weedEnums.js';
import { SceneCore } from '../core/sceneCore.js';

export const WORKER_WEED = Object.freeze({
  /** The page's URL parameters: `location` here is this worker's script. */
  get params() {
    return sceneParams();
  },
  ...enums,
  ...shared,
  enums,
  Scene: SceneCore,
  DebugUI: shared.DebugDraw, // workers draw through DebugDraw; DebugUI.drawLine(...) still works
});
