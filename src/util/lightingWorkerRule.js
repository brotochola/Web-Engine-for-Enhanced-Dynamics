/**
 * LW-5 (docs/internal/LIGHTING_WORKER_PLAN.md, "When the engine uses the worker"; the owner's decision 8 of 2026-12-14):
 * whether a scene runs the lighting worker (src/workers/lightingWorker.js). No config key and no machine test: the engine
 * decides from what the scene asks of its light, once, when the scene loads and its workers are made.
 *
 * It reads the lighting section as Scene._applyConfigDefaults resolved it, where `shadows` is `enabled && shadows !== false`
 * and `walls` is `enabled && walls === true`: the worker exists when the light is on with shadows, walls or both. A scene
 * with lights and neither gets none (its CPU light work, the list of lights and their data, is Pixi's).
 * @param {{ shadows?: unknown, walls?: unknown }} lighting the scene's resolved config.lighting
 * @returns {boolean}
 */
export function sceneUsesLightingWorker(lighting) {
  return lighting.shadows === true || lighting.walls === true;
}
