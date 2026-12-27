// The lighting worker's scene bind (lightingWorker.js, LW-6 of docs/internal/LIGHTING_WORKER_PLAN.md): what its shadows'
// pack and its walls' sweep take from the init data, once a scene. Apart from the worker so its step reads on its own.
//
// The regions it writes, one writer each (src/util/renderQueueMemory.js, src/util/wasmMemoryMap.js name the owner):
// - the light slots and their state line (layout.lightSlots), and its own column tables and results for the pack
//   kernel (lightSlots.packTableByte, packResultsByte: pre-render's sprite pack keeps packTables and packResults);
// - the keyed caster scan's sun frames' region (keyedSun) and the casters' ways (casterWays);
// - the shadow stamp's scratch and light table (the stamp* regions);
// - with walls, the visibility memory and the gather's table, results and events (collect.visibility), and the walls'
//   row buffers (the init data's rowsA, rowsB).

import { LightEmitter } from '../components/lightEmitter.js';
import { bindGpuPack } from '../render/gpuPackClient.js';
import { bindShadowStamp } from '../render/shadowStampClient.js';
import { assertKeyedSunRegionFits, sunFrameTables } from '../render/shadowPack.js';
import { LIGHT_STATE_WORDS, createLightSlotViews } from '../render/lightSlots.js';
import { PIXI_KEYED_HEADER_WORDS } from '../util/wasmMemoryMap.js';
import { LIGHTING_DEFAULTS, PRE_RENDER_DEFAULTS } from '../util/configDefaults.js';
import { cameraFloorScaleY } from '../util/cameraView.js';

const EMPTY_U32 = new Uint32Array(0);

/**
 * Binds `worker`'s shadows' pack (its light slots, the pack and stamp kernels, the keyed header, the entities' frames, the
 * direction tables) and walls' sweep (the sweep with its pose source, the list of lights it sweeps) to the scene in the
 * init `data`. The worker let go of the last scene's first (_releaseScene).
 * @returns {Promise<{ shadows: boolean, walls: boolean }>} which halves the scene has
 */
export async function bindLightPass(worker, data) {
  const shadows = await bindShadows(worker, data);
  const walls = await bindWalls(worker, data);
  return { shadows, walls };
}

/**
 * The shadows: the light slots from the render-queue memory's layout.lightSlots (a scene with shadows has them, laid out
 * with the stamp), the pack kernel on the worker's own column tables and results, the stamp kernel, the keyed header
 * and key base, the entities' frames, the texture metadata, the direction tables and the light caps. A scene that asks
 * for shadows with a GPU queue that has room for sun rows and no light slots: an error (the rows would have nowhere to go).
 */
async function bindShadows(worker, data) {
  const layout = data.renderQueueLayout || null;
  const memory = data.renderQueueMemory || null;
  const gpu = data.gpuQueue;
  const caps = gpu && gpu.caps ? gpu.caps : null;
  const at = layout !== null ? layout.lightSlots || null : null;
  if (at === null || caps === null || memory === null) {
    if (data.shadows && data.shadows.enabled && caps !== null && (caps.maxSun | 0) > 0) {
      throw new Error('[LIGHTING] shadows are on, and the render-queue memory has no light slots '
        + '(renderQueueLayout.lightSlots, from the stamp spec\'s lightSlotBytes): the shadow rows have nowhere to go');
    }
    return false;
  }
  const entities = worker.globalEntityCount | 0;
  const emit = layout.emit && layout.emit.entities === entities ? layout.emit : null;
  if (emit === null) {
    throw new Error('[LIGHTING] the render-queue memory has no emit regions for this entity count: the shadows\' pack '
      + 'has no entity frames and no keyed header to read');
  }
  // The pack kernel on its own tables and results (pre-render's sprite pack keeps its own), and the stamp's.
  const [gpuPack, stamp] = await Promise.all([
    bindGpuPack(memory, {
      ...layout,
      tableByte: at.packTableByte,
      tableSlots: at.packTableSlots,
      resultsByte: at.packResultsByte,
      indexByte: 0,
      indexCap: 0,
    }),
    layout.stamp ? bindShadowStamp(memory, layout.stamp) : null,
  ]);
  const buffer = memory.buffer;
  worker._lightSlotViews = [createLightSlotViews(buffer, caps, at.aByte), createLightSlotViews(buffer, caps, at.bByte)];
  worker._lightState = new Int32Array(buffer, at.stateByte, LIGHT_STATE_WORDS);
  if (entities > 0) worker._entityFrames = new Uint16Array(buffer, emit.frameByte, entities);
  const keyedFrames = emit.keyHeaderByte >= 0;
  const md = data.textureMetadata || null;
  const proxy = md !== null ? md.proxyToGlobalAnim : null;
  const starts = md !== null ? md.animationFrameStart : null;
  const counts = md !== null ? md.animationFrameCount : null;
  const shadowsEnabled = !!(data.shadows && data.shadows.enabled && data.buffers?.componentData?.ShadowCaster);
  let shadows = null;
  if (shadowsEnabled) {
    const tables = sunFrameTables(data.directionTables);
    assertKeyedSunRegionFits(gpuPack.keyedSun, tables, proxy, starts, counts, data.shadows.maxShadowCastingLights);
    shadows = {
      tables,
      maxShadowCastingLights: data.shadows.maxShadowCastingLights,
      maxShadowsPerLight: data.shadows.maxShadowsPerLight,
      maxShadowsPerEntity: data.shadows.maxShadowsPerEntity || 0,
    };
  }
  const config = worker.config;
  worker._shadowPack.bind({
    shadowsEnabled,
    caps,
    gpuPack,
    keyedFrames,
    keyedHeader: keyedFrames ? new Uint32Array(buffer, emit.keyHeaderByte, PIXI_KEYED_HEADER_WORDS) : EMPTY_U32,
    keyedKeyBase: keyedFrames ? layout.pixiKeyBase | 0 : 0,
    proxyToGlobalAnim: proxy,
    animationFrameStart: starts,
    animationFrameCount: counts,
    query: [LightEmitter],
    floorScaleY: cameraFloorScaleY(config),
    shadowResolution: config.lighting?.shadowResolution ?? LIGHTING_DEFAULTS.shadowResolution,
    queue: { maxItems: data.renderQueue ? data.renderQueue.maxItems | 0 : 0, stamp },
    shadows,
    lightCap: Math.max(1, config.lighting?.maxLights | 0),
  });
  return true;
}

/**
 * The walls (lighting.walls with LightOccluder): the sweep on its visibility memory (placed in the render-queue memory
 * where the scene laid out the gather), the row buffers, the pose source (the newest physics publish), and the list of
 * lights it sweeps, culled from the queue slot's camera with preRender.cullingRatio's margin.
 */
async function bindWalls(worker, data) {
  const vp = data.visibilityPolygons;
  if (!vp || !vp.enabled || !vp.rowsA || !vp.rowsB || !data.buffers?.componentData?.LightOccluder) return false;
  const config = worker.config;
  const entities = worker.globalEntityCount | 0;
  worker._poses.bind(worker.poseSync, worker.poseBuffers, entities);
  await worker._wallRows.bind({
    maxLights: vp.maxLights,
    maxVerts: vp.maxPolygonVertices,
    rowsA: vp.rowsA,
    rowsB: vp.rowsB,
    entities,
    memory: data.renderQueueMemory || null,
    visibility: data.renderQueueLayout?.collect?.visibility || null,
    floorScaleY: cameraFloorScaleY(config),
    poses: worker._poses,
  });
  const cap = Math.max(1, vp.maxLights | 0);
  worker._visibleLights.bind({
    cap,
    query: [LightEmitter],
    cullingRatio: config.preRender?.cullingRatio ?? PRE_RENDER_DEFAULTS.cullingRatio,
    warnLabel: '[LIGHTING]',
  });
  worker._wallLights = new Uint32Array(cap + 1);
  return true;
}
