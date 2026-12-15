// SaveGame — sparse serializable-entity save/load orchestration.

import {
  buildSavePayload,
  encodeSave,
  decodeSave,
  applyCameraGlobals,
  applySunGlobals,
  isEntityClassSerializable,
  SAVE_MAGIC,
  savedEntityCount,
} from './entitySaveSnapshot.js';
import { remapNames } from './savedNames.js';
import { SaveStore } from './saveStore.js';
import {
  packLiquidFunSnapshot,
  requestLiquidFunSnapshot,
  requestLiquidFunRestore,
} from './liquidFunSave.js';
import { Decal } from '../decal.js';
import { VERSION } from '../../version.js';
import { loadMark } from '../../util/loadMarks.js';
import { onSceneReset } from '../../util/sceneReset.js';
import {
  applySharedResources,
  applyTime,
  applySimNow,
  applyNav,
  remapCameraFollow,
  idMapGetter,
} from './worldBufferSave.js';

export { SaveStore, buildSavePayload, encodeSave, decodeSave, savedEntityCount };

/** The scenes whose save has said once that the floor's decals were left out (their GPU is lost). */
let warnedDecalsLost = new WeakSet();
onSceneReset(() => {
  warnedDecalsLost = new WeakSet();
});

/**
 * Ask every logic worker for its instances' plain JS fields (instanceFields.js).
 * Null when there are no logic workers or one does not answer in time: a hot
 * reload then keeps the components only, and must not hang.
 * @param {object} scene
 * @returns {Promise<{ perWorker: Array<Array<[number, object]>> }|null>}
 */
export function requestInstanceFields(scene) {
  const workers = scene.workers?.logicWorkers || [];
  if (workers.length === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    const perWorker = new Array(workers.length).fill(null);
    let left = workers.length;
    const timer = setTimeout(() => {
      scene._pendingInstanceFields = null;
      console.warn('[SaveGame] a logic worker did not report its instance fields; saving components only');
      resolve(null);
    }, 5000);
    scene._pendingInstanceFields = (workerIndex, entries) => {
      if (perWorker[workerIndex] !== null) return;
      perWorker[workerIndex] = entries;
      if (--left > 0) return;
      clearTimeout(timer);
      scene._pendingInstanceFields = null;
      resolve({ perWorker });
    };
    for (let w = 0; w < workers.length; w++) workers[w].postMessage({ msg: 'collectInstanceFields' });
  });
}

/**
 * Give each logic worker its saved instance fields back (the same worker's, when
 * the worker count did not change; everyone's otherwise), at the restored indices.
 * Resolves when every worker has applied them, before play starts.
 * @param {object} scene
 * @param {{ perWorker: Array<Array<[number, object]>> }} saved
 * @param {(oldIndex: number) => number|null} mapGet
 * @returns {Promise<void>}
 */
function sendInstanceFields(scene, saved, mapGet) {
  const workers = scene.workers?.logicWorkers || [];
  const perWorker = Array.isArray(saved?.perWorker) ? saved.perWorker : [];
  if (workers.length === 0 || perWorker.length === 0) return Promise.resolve();
  const remap = (entries) => {
    const out = [];
    for (const [old, fields] of entries || []) {
      const index = mapGet(old);
      if (index != null) out.push([index, fields]);
    }
    return out;
  };
  const merged = perWorker.length === workers.length ? null : remap([].concat(...perWorker.filter(Boolean)));
  return new Promise((resolve) => {
    let left = workers.length;
    const timer = setTimeout(() => {
      scene._pendingInstanceFieldsApplied = null;
      resolve();
    }, 5000);
    scene._pendingInstanceFieldsApplied = () => {
      if (--left > 0) return;
      clearTimeout(timer);
      scene._pendingInstanceFieldsApplied = null;
      resolve();
    };
    for (let w = 0; w < workers.length; w++) {
      const entries = merged || remap(perWorker[w]);
      workers[w].postMessage({ msg: 'applyInstanceFields', entries });
    }
  });
}

/**
 * @param {object} scene
 * @param {string} [slotId]
 * @param {{ allEntities?: boolean, instanceFields?: boolean }} [options] allEntities:
 *   save every entity, not only the serializable types; instanceFields: also the
 *   instances' plain JS fields. Hot reload uses both to keep the whole scene.
 * @returns {Promise<{ meta: object, bytes: number, entityCount: number, particleCount: number }>}
 */
export async function saveGame(scene, slotId, options = {}) {
  const payload = await captureSavePayload(scene, options);
  const compressed = await encodeSave(payload);
  const id =
    slotId ||
    `${payload.sceneName}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
  const entityCount = savedEntityCount(payload);
  const particleCount = payload.liquidFun?.count | 0;

  const meta = await SaveStore.put(id, compressed, {
    scene: payload.sceneName,
    savedAt: new Date().toISOString(),
    engineVersion: VERSION,
    entityCount,
    particleCount,
  });

  return { meta, bytes: compressed.byteLength, entityCount, particleCount };
}

/**
 * The save of a running scene, built in memory: what saveGame encodes and stores, and what a lost GPU restarts the
 * scene from (N-301).
 * @param {object} scene
 * @param {{ allEntities?: boolean, instanceFields?: boolean, staysPaused?: boolean, decalsCompressed?: boolean, leaveDecalsOut?: boolean }} [options]
 *   staysPaused: leave the world paused after the capture (the scene is about to be replaced); decalsCompressed false:
 *   the decal tiles raw, for a save kept in memory (no deflate per tile); leaveDecalsOut: no decals, the GPU that held
 *   the floor is gone (a save made while it is lost leaves them out as well, with one warning)
 * @returns {Promise<object>} the payload
 */
export async function captureSavePayload(scene, options = {}) {
  if (!scene) throw new Error('SaveGame: no scene');
  const payload = (lastCapture.get(scene) ?? Promise.resolve()).then(() => captureStoppedWorld(scene, options));
  lastCapture.set(scene, payload.then(() => {}, () => {}));
  return payload;
}

/** When each scene's last capture ends (never the payload). One at a time: the first's end sets the world running. */
const lastCapture = new WeakMap();

async function captureStoppedWorld(scene, options) {
  // Capture a stopped world. Running workers write the buffers read below, so
  // a save could catch a re-mesh, a joint or a physics step half done, and the
  // LiquidFun particles and the bodies would come from different frames. A
  // manual-step scene is already stopped between steps (resume would start it).
  // A game that just paused is settled too: its workers may still be in a frame.
  const settle = !scene.config?.manualStep && typeof scene.pauseAndSettle === 'function';
  let runs = scene.state?.pause !== true;
  if (settle) {
    const settled = scene.pauseAndSettle();
    scene._runsAfterSave = runs; // the player may still pause or resume until the end
    await settled;
  }
  loadMark('save settled');
  let payload;
  let liquidFun = null;
  try {
    const lfEnabled = !!(scene.config?.physics?.liquidFun?.enabled);
    if (lfEnabled && scene.workers?.physics) {
      try {
        const snap = await requestLiquidFunSnapshot(scene.workers.physics);
        liquidFun = packLiquidFunSnapshot(snap);
      } catch (err) {
        console.warn('[SaveGame] LiquidFun snapshot failed:', err);
      }
    }
    loadMark('save liquidFun');
    // The floor lives on the GPU only: a lost context took its pages, and there is nothing left to read back.
    let decals = null;
    if (options.leaveDecalsOut === true) {
      // the caller knows the GPU is gone (GameEngine._captureGpuLossSave): the restart comes back with a clean floor
    } else if (scene.game?._isGpuLost?.(scene) === true) {
      if (scene.config?.particle?.decals && !warnedDecalsLost.has(scene)) {
        warnedDecalsLost.add(scene);
        console.warn('[SaveGame] the GPU is lost: this save carries no decals');
      }
    } else {
      try {
        decals = await Decal.packSnapshot(scene, { compress: options.decalsCompressed !== false });
      } catch (err) {
        console.warn('[SaveGame] Decal snapshot failed:', err);
      }
    }
    loadMark('save decals');
    const globals = {};
    if (liquidFun) globals.liquidFun = liquidFun;
    if (decals) globals.decals = decals;
    if (options.instanceFields === true) {
      globals.instanceFields = await requestInstanceFields(scene);
      loadMark('save instance fields');
    }
    payload = buildSavePayload(scene, globals, { allEntities: options.allEntities === true });
    loadMark('save built');
  } finally {
    if (settle) {
      runs = scene._runsAfterSave;
      scene._runsAfterSave = null;
      if (runs && options.staysPaused !== true) scene.resume();
    }
  }
  // Nobody stores that one: whether the game was paused, for whoever starts it again (a GPU loss).
  if (options.staysPaused === true) payload.wasPaused = !runs;
  return payload;
}

/**
 * Validate payload against live scene registry.
 * @param {object} scene
 * @param {object} payload
 */
function assertPayloadCompatible(scene, payload) {
  if (!payload || payload.magic !== SAVE_MAGIC) {
    throw new Error('SaveGame: invalid payload');
  }
  if (payload.sceneName && scene.constructor?.name && payload.sceneName !== scene.constructor.name) {
    throw new Error(
      `SaveGame: scene mismatch (save=${payload.sceneName}, live=${scene.constructor.name})`
    );
  }
  const registered = new Map((scene.registeredClasses || []).map((r) => [r.class.name, r.class]));
  for (const table of payload.entities || []) {
    const entityClass = registered.get(table.typeName);
    if (!entityClass) {
      throw new Error(`SaveGame: missing entity type ${table.typeName}`);
    }
    if (!isEntityClassSerializable(entityClass)) {
      throw new Error(`SaveGame: ${table.typeName} is not serializable in this build`);
    }
  }
}

/**
 * Hot reload: the edit may have removed an entity type from the scene. Its
 * saved entities are left out, with one warning, instead of failing the load.
 * @param {object} scene
 * @param {object} payload
 * @returns {object[]} the tables of types the scene still registers
 */
function entitiesOfRegisteredTypes(scene, payload) {
  if (!payload || payload.magic !== SAVE_MAGIC) {
    throw new Error('SaveGame: invalid payload');
  }
  const registered = new Set((scene.registeredClasses || []).map((r) => r.class.name));
  const kept = [];
  const dropped = new Map();
  for (const table of payload.entities || []) {
    if (registered.has(table.typeName)) kept.push(table);
    else dropped.set(table.typeName, (dropped.get(table.typeName) || 0) + table.indices.length);
  }
  if (dropped.size > 0) {
    const list = [...dropped].map(([name, n]) => `${name} (${n})`).join(', ');
    console.warn(`[SaveGame] the scene no longer registers ${list}; those entities are not restored`);
  }
  return kept;
}

/**
 * Apply decoded payload into a live scene (workers still paused or after create).
 * Posts one restoreSave message to logic0; applies camera/sun and world
 * buffers on main. Resolves when logic0 replies restoreSaveComplete.
 * @param {object} scene
 * @param {object} payload
 * @param {{ allTypes?: boolean }} [options] allTypes: the payload holds every entity
 *   (saveGame allEntities, hot reload). Every type is replaced, each entity goes
 *   back to its own index when it can, and types the scene lost are skipped.
 * @returns {Promise<{ restored: number, failed: number }>}
 */
export function applySavePayloadToScene(scene, payload, options = {}) {
  const allTypes = options.allTypes === true;
  let entities;
  if (allTypes) {
    entities = entitiesOfRegisteredTypes(scene, payload);
  } else {
    assertPayloadCompatible(scene, payload);
    entities = payload.entities || [];
  }

  const serializableClassNames = (scene.registeredClasses || [])
    .filter((r) => allTypes || isEntityClassSerializable(r.class))
    .map((r) => r.class.name);

  const worker0 = scene.workers?.logicWorkers?.[0];
  if (!worker0) {
    throw new Error('SaveGame: logic worker 0 not ready');
  }

  applySharedResources(payload.sharedResources);
  applyTime(payload.timeScale);
  applySimNow(payload.simNowMs);
  applyNav(payload.nav);
  // What the save holds by number (characters, layers, sprites, states), at the numbers their names have in this scene.
  remapNames(payload, scene);

  const completePromise = new Promise((resolve, reject) => {
    scene._pendingRestoreComplete = { resolve, reject };
  });

  worker0.postMessage({
    msg: 'restoreSave',
    serializableClassNames,
    entities,
    exactIndices: allTypes,
    spawnPins: payload.spawnPins ?? null,
    joints: payload.joints || [],
    // null = section absent (that pool was unbound): the worker leaves onSpawned geometry alone.
    chains: payload.chains ?? null,
    fixtures: payload.fixtures ?? null,
    meshes: payload.meshes ?? null,
    tweens: payload.tweens || [],
  });

  applyCameraGlobals(payload.camera);
  applySunGlobals(payload.sun);
  scene._restorePayload = null;

  return completePromise.then(async (result) => {
    // The restore despawned the create()-time entities and spawned the saved
    // ones; their onDespawned / onSpawned hooks may have written shared
    // resources or walkability on top of the bytes applied above. Those bytes
    // already hold every effect the saved entities had, so they win: hooks read
    // the saved values, and the load ends on exactly the saved state.
    applySharedResources(payload.sharedResources);
    applyNav(payload.nav);
    const mapGet = idMapGetter(result.idPairs);
    if (allTypes && payload.instanceFields) {
      await sendInstanceFields(scene, payload.instanceFields, mapGet);
    }
    const camera = remapCameraFollow(payload.camera, mapGet);
    if (camera) applyCameraGlobals(camera);
    if (payload.liquidFun && scene.workers?.physics) {
      try {
        await requestLiquidFunRestore(scene.workers.physics, payload.liquidFun);
      } catch (err) {
        console.warn('[SaveGame] LiquidFun restore failed:', err);
      }
    }
    if (payload.decals) {
      try {
        await Decal.applySnapshot(scene, payload.decals);
      } catch (err) {
        console.warn('[SaveGame] Decal restore failed:', err);
      }
    }
    return result;
  });
}

/**
 * High-level load: remount scene with restore payload.
 * @param {object} gameEngine
 * @param {Function|string} SceneClassOrUrl
 * @param {string} slotId
 * @param {{ data?: unknown, params?: URLSearchParams|string }} [options] - loadScene data and params for the remounted scene
 */
export async function loadGame(gameEngine, SceneClassOrUrl, slotId, options = {}) {
  const blob = await SaveStore.get(slotId);
  if (!blob) throw new Error(`SaveGame: slot not found: ${slotId}`);
  const payload = await decodeSave(blob);
  const ok = await gameEngine.loadScene(SceneClassOrUrl, { restorePayload: payload, data: options.data, params: options.params });
  if (!ok) throw new Error('SaveGame: scene transition busy');
  return payload;
}
