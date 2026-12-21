/**
 * N-256 PW-3: the renderer's custom layers, moved out of pixiWorker.js as they were. Each configured layer's runtime
 * (by layerId and as a list): its sprite, fill and UV batches, its targets and their resolution, its look shader, its
 * compute and post-process passes, a world-rect layer's cached draw, the pictures it shares with the logic workers,
 * the painter it sorts with, and the pose snapshot a compute layer packs from. initializeCustomLayers makes them,
 * updateCustomLayers draws them each frame (the worker's drawFrameCustomLayers calls it), setLayerProps applies a
 * run-time change. The look shaders are the SCREEN layers' too.
 *
 * Until the renderer's other subsystems move (N-256), what this class reads of the worker (its renderer, backend,
 * camera, canvas, render helpers, queues, batches, shaders, assets and mesh layers) goes through `this.worker`.
 */

import { GpuParticles } from '../../core/gpuParticles.js';
import { Layer } from '../../core/layer.js';
import { LiquidFun } from '../../core/liquidFun.js';
import { SharedResource } from '../../core/sharedResource.js';
import { Sun } from '../../core/sun.js';
import { cameraFloorScaleY, cameraHeightScaleY } from '../../util/cameraView.js';
import { LAYER_DENSITY_SOURCE, LAYER_KIND, LAYER_SCALE_MODE } from '../../util/configDefaults.js';
import { debugWorkerLog } from '../../util/debugLog.js';
import { meshLayerCapacities } from '../../util/meshMemory.js';
import { Container, Mesh, RenderTexture, Sprite, Texture, TextureSource } from '../../vendor/pixi.min.js';
import {
  COLLIDER_FILL_FLOATS,
  COLLIDER_FILL_PACK_FIRST_FRAME,
  ColliderFillBatch,
  MESH_FILL_PRESENCE_MOVED,
  clearMeshFillPaintDirty,
  colliderFillEpochsMatch,
  packColliderFill,
  packColliderFillPoseOnly,
  packMeshUvVertsPaint,
  trackMeshFillPose,
} from '../colliderFillBatch.js';
import { BATCH_SPACE, INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch } from '../instancedSpriteBatch.js';
import { LiquidFunDensitySplat } from '../liquidFunDensitySplat.js';
import { bindPainterRadix, wasmPainterState } from '../painterRadixClient.js';
import { emptyInstancedMesh } from '../pixi/meshLayers.js';
import { errorCompileFailed } from '../rendererBackend.js';
import { createViews as createRenderQueueViews } from '../renderQueueLayout.js';
import { uploadSharedImage } from '../sharedTextureUpload.js';
import { sunProjectedShift } from '../sunShadowMap.js';
import { ComputeLayer } from '../webgpu/computeLayer.js';
import {
  WORLD_RECT_DIRECT,
  WORLD_RECT_SCROLL,
  WORLD_RECT_SHOW,
  WORLD_RECT_STRIP_FLOATS,
  createWorldRectCache,
  readsFrameTime,
  worldRectGivesUp,
  worldRectScrollStep,
  writeWorldRectStrips,
} from '../worldRectCache.js';
import {
  createSharedTextureSource, createWorldRectMesh, createWorldRectShader, createWorldRectStripMesh, destroyWorldRectStripMesh,
} from '../worldTextureMesh.js';
import { floorNormalFragmentGlsl, floorNormalFragmentWgsl } from '../floorNormals.js';
import {
  applyComputeTexSizeUniform, applyEngineLookUniforms, applyTexelSizeUniform, copyLookUniforms, finiteOrZero, layerIsVisible,
} from './layerHelpers.js';
import { emptyLookTextures, lookReads } from './lookPasses.js';

// The Pixi classes the moved bodies name as PIXI.X, as pixiWorker.js's namespace does.
const PIXI = Object.freeze({ Container, Mesh, RenderTexture, Sprite, Texture, TextureSource });

/**
 * E-703: a world-space mesh placed for the camera in whole target pixels (sx = round(x · zoom)), without roll: world point
 * (X, Y) at (X · zoom − sx, Y · zoom − sy), so a target painted this way shifts by whole pixels as the camera pans.
 */
function placeAtWholePixels(mesh, zoom, sx, sy) {
  if (mesh.rotation) mesh.rotation = 0;
  if (mesh.pivot.x || mesh.pivot.y) mesh.pivot.set(0, 0);
  mesh.scale.set(zoom || 1);
  mesh.x = -sx;
  mesh.y = -sy;
}

/** The custom layers' runtimes and their per-frame drawing, for one renderer worker. */
export class PixiCustomLayers {
  /** @param {object} worker the PixiRenderer that owns this (its renderer, camera, queues, batches and the other subsystems) */
  constructor(worker) {
    this.worker = worker;
    // Custom layer rendering infrastructure (populated during initialize)
    this.byId = {};  // layerId -> { buffers, readRef, sprites, poolIndices, prevCount, pc, rt, displaySprite, filter }
    this.list = []; // Cached array of custom layer objects, set once during init
    this.meshFillInstancesThisFrame = 0;
    this.meshRtDrawsThisFrame = 0;
    // N-468: a sunProjected layer's shift per px of height this frame (sunProjectedShift), and the camera's two scales it
    // takes (config.camera, read on first use).
    this._sunShift = new Float32Array(2);
    this._sunGroundScaleY = NaN;
    this._sunHeightScaleY = NaN;
    // Reused compute pack pose (same generation as sprites). Filled on new queue frame.
    this.computePose = {
      poseX: null,
      poseY: null,
      poseRotC: null,
      poseRotS: null,
      prevPoseX: null,
      prevPoseY: null,
      prevPoseRotC: null,
      prevPoseRotS: null,
    };
    this.splatUploadOpts = {
      layerId: 0,
      zoom: 1,
      cameraX: 0,
      cameraY: 0,
      resolution: 1,
      radius: 48,
      intensity: 1,
      useParticleTint: true,
      canvasW: 0,
      canvasH: 0,
    };
    // Per MESH layer: last packed ColliderFixture.revision + pose scratch.
    // ponytail: first frame / replace / moving mesh always pack; skip keeps instanceCount.
    this.fillSkip = [];
    /** E-504: cached worldRect layers drawn into their targets, since the start (tests read it). */
    this.worldRectDraws = 0;
    /** E-703: of them, the scrolls (the target shifted and its new strips painted), since the start (tests read it). */
    this.worldRectScrolls = 0;
    this.poseSnapX = null;
    this.poseSnapY = null;
    this.poseSnapRotC = null;
    this.poseSnapRotS = null;
    this.poseSnapPrevX = null;
    this.poseSnapPrevY = null;
    this.poseSnapPrevRotC = null;
    this.poseSnapPrevRotS = null;
    // E-491: the snapshot copies the slots below physics' body high-water (pose sync word 4), through views of the two
    // pose buffers that length (buffer b's x, y, rotC, rotS at b * 4), made again when it rises or the buffers change.
    this._poseCopyBound = -1;
    this._poseCopyOf = new Float32Array(0);
    this._poseCopyViews = [];
    this._poseCopyFresh = false;
  }

  /**
   * @param {object} data the init message (or its layers' part)
   * @param {boolean} [meshMemoryBound] initialize bound the mesh memory with its other kernels (_bindMeshMemory)
   */
  async initialize(data, meshMemoryBound = false) {
    const prev = this.list || [];
    this.worker.sortedParticles.destroyAll();
    this.worker.particleLayers.destroyAll();
    for (let i = 0; i < prev.length; i++) {
      const old = prev[i];
      // The layer's sprite batch: its streams and poses on the GPU (the entities' statics it reads stay).
      if (old && old.batch) old.batch.destroy();
      if (old) this._destroyLayerBatches(old);
      // E-504: the paint mesh shares the stage mesh's geometry and shader, which the stage mesh's destroy takes.
      if (old && old.worldPaintMesh) old.worldPaintMesh.destroy(false);
      // E-703: the scroll's spare target, its sprite and the strips' mesh (on the layer's shader, which stays for now).
      if (old && old.worldStrips) this._releaseWorldScroll(old);
      // DX-FLOORNORMALS: its normals off the floor normal target (on the stage mesh's geometry, which that destroy takes).
      if (old && old.floorNormalMesh) {
        this.worker.lighting?.floorNormals.remove(old.floorNormalMesh);
        old.floorNormalMesh.destroy(false);
      }
      if (old && old.worldMesh) old.worldMesh.destroy(true);
      if (old && old.worldRt) {
        old.displaySprite?.destroy();
        old.worldHolder?.destroy({ children: false });
        this.worker._releaseTextureBindGroups(old.worldRt);
        old.worldRt.destroy(true);
      }
      if (old && old.earlierPasses) this.worker.lookPasses.destroy(old);
      // N-465: the layer's targets let go of too (a shared picture target given back, E-525; its own picture target and
      // its look's output destroyed), and its sprite off the stage. Workers kept across scenes (SST-9) run this again.
      if (old && (old.rt || old.rtOut)) {
        if (old.displaySprite && !old.worldRt) old.displaySprite.destroy();
        if (old.rt) this._letGoRT(old.rt, old.rtShared);
        if (old.rtOut) this._letGoRT(old.rtOut, false);
      }
      const sources = old && old.sharedSources;
      if (!sources) continue;
      const keys = Object.keys(sources);
      for (let k = 0; k < keys.length; k++) {
        const source = sources[keys[k]];
        if (source && typeof source.destroy === 'function') source.destroy();
      }
    }
    this.destroyAllCompute();
    this.worker.screenLayers.destroyAll();
    // DX-ONEPATH step 2: the old layers' batches no longer follow the entities batch's statics.
    this.worker.layerBatches.followers = this.worker.layerBatches.followers.filter((b) => b === this.worker.entitiesGlowBatch);
    this.byId = {};
    if (!meshMemoryBound) await this.worker.meshLayers.bindMemory(data);
    if (!data.layerData) return;

    const metadata = data.layerData.metadata;
    if (!metadata?.layers) return;

    const queues = data.customLayerRenderQueues || {};
    // The y-sorted layers' painter states are regions of the render-queue memory, next to their queues.
    const layerPainterKernel = await this._bindPainter(queues);
    const lfMax =
      (data.liquidFunMaxCount | 0) ||
      (this.worker.config?.physics?.liquidFun?.maxCount | 0) ||
      10000;

    const layerMetas = metadata.layers;
    for (let mi = 0; mi < layerMetas.length; mi++) {
      const config = layerMetas[mi];
      if (!config || config.builtIn || config.id === metadata.entitiesId) continue;

      const isLfDensity = config.densitySource === LAYER_DENSITY_SOURCE.LIQUID_FUN;
      const isCompute = !!config.compute;
      const isMesh = config.kind === LAYER_KIND.MESH;
      // A shader floor by its worldRect alone: its pictures (shader.textures) are optional.
      const isWorldRect = !!config.worldRect;
      const isGpu = config.kind === LAYER_KIND.PARTICLES;
      if (config.kind === LAYER_KIND.SCREEN) {
        this.worker.screenLayers.initLayer(config);
        continue;
      }
      if (!config.hasRenderQueue && !isLfDensity && !isCompute && !isMesh && !isWorldRect && !isGpu) continue;

      const layerId = config.id;
      const layerName = config.name;
      const lrq = queues[layerId];
      if (!isLfDensity && !isCompute && !isMesh && !isWorldRect && !isGpu && !lrq) continue;

      const layerObj = Layer.getById(layerId);
      if (!layerObj) continue;

      const maxItems = lrq?.maxItems || 0;
      const resolution = layerObj.resolution;
      const hasShader = layerObj.hasShader;
      const containerBlend = layerObj.containerBlendMode;
      const layerYSort = !!layerObj.ySort;
      const splatCfg = config.splat || Layer._normalizeSplat({ splat: {} }, LAYER_DENSITY_SOURCE.LIQUID_FUN);

      let buffers = null;
      let batch = null;
      let fillBatch = null;
      let meshRegion = null;
      // E-453: the UV batch's vertex records and indices, made when the layer first packs a mesh with UVs.
      let uvVertCapacity = 0;
      let uvIndexCapacity = 0;
      if (isMesh) {
        const maxFx =
          (data.config?.physics?.maxFixturePoolSize | 0) ||
          (this.worker.config?.physics?.maxFixturePoolSize | 0);
        const entitySlots = this.worker.globalEntityCount | 0;
        const maxMeshVerts =
          (data.config?.renderer?.maxMeshVerts | 0) ||
          (this.worker.config?.renderer?.maxMeshVerts | 0);
        const maxMeshIndices =
          (data.config?.renderer?.maxMeshIndices | 0) ||
          (this.worker.config?.renderer?.maxMeshIndices | 0);
        // Fixtures or one primary shape per entity; each convex is at most 6 fans (8-2).
        const caps = meshLayerCapacities(maxFx, entitySlots, maxMeshVerts, maxMeshIndices);
        // E-76 W11: the rows in the mesh memory, where the corner kernel rewrites them.
        meshRegion = this.worker.meshLayers.layerRegion(layerId, caps);
        // Without MeshGeometry (renderer.maxMeshVerts 0) there is no mesh memory: the layer fills collider shapes in
        // arrays of its own and no corner is ever rewritten. With it, every MESH layer has its regions there.
        if (!meshRegion && this.worker.meshLayers.memoryLayout) {
          throw new Error(`MESH layer "${layerName}": its rows are not in the mesh memory (sized apart from meshLayerCapacities)`);
        }
        fillBatch = new ColliderFillBatch({
          bufferSystem: this.worker.pixiApp?.renderer?.buffer ?? null,
          capacity: caps.fill,
          label: `mesh-layer-${layerName}`,
          useWebGpu: this.worker._useWebGpu,
          shaders: this.worker._engineShaders,
          atlasSource: this.worker.assets.resolveAtlasSource(),
          lutSource: this.worker.assets.texLutSource,
          data: meshRegion
            ? new Float32Array(this.worker.meshLayers.memoryBuffer, meshRegion.fillRowsByte, caps.fill * COLLIDER_FILL_FLOATS)
            : null,
        });
        uvVertCapacity = caps.uvVerts;
        uvIndexCapacity = caps.uvIndices;
        fillBatch.mesh.blendMode = containerBlend;
      }
      let sortKeyU32ByBuf = null;
      let painter = null;
      if (lrq && maxItems > 0) {
        buffers = [
          createRenderQueueViews(lrq.dataA, maxItems, lrq.dataAByte | 0),
          createRenderQueueViews(lrq.dataB, maxItems, lrq.dataBByte | 0),
        ];
        sortKeyU32ByBuf = buffers.map((b) => b.sortKeyU32);
        painter = layerYSort ? this._painterState(layerPainterKernel, lrq, maxItems, layerName) : null;
        // Close-out group B: the layer's rows in the render-queue memory (next to its queues), where gpuPack.wasm
        // packs them; copied out for the upload as the entities' are (W30's arena).
        const layerRows = lrq.rowsByte >= 0 && this.worker._pixiGpuPack && lrq.dataA === this.worker._renderQueueMemory?.buffer
          ? new Float32Array(lrq.dataA, lrq.rowsByte, maxItems * INSTANCED_SPRITE_FLOATS)
          : null;
        // DX-ONEPATH step 2: the layout gives the layer a slot range in the keyed table, pre-render writes its rows' keys,
        // and the layer draws keyed against the entities' statics (a by-row batch of its own, its keyless rows in its
        // range). The two sides decide it from the same layout. Step 3: only so (the plain upload went): a layer that
        // cannot is an engine bug (an entity it held would come back to the entities with statics never sent).
        const keyedLayer = (lrq.keyBase ?? -1) >= 0;
        const follower = keyedLayer && layerRows ? this.worker.layerBatches.followerOptions(maxItems, lrq.keyBase) : null;
        if (follower === null) {
          throw new Error(`[PIXI WORKER] custom layer "${layerName}" draws keyed against the entities batch's statics, and `
            + (!keyedLayer ? 'the layout gave it no keyed slots'
              : !layerRows ? 'its rows are not in the render-queue memory' : 'the entities batch draws no keyed frames')
            + ': an engine bug, report it.');
        }
        batch = new InstancedSpriteBatch({
          capacity: maxItems,
          label: `custom-layer-${layerName}`,
          atlasSource: this.worker.assets.resolveAtlasSource(),
          lutSource: this.worker.assets.texLutSource,
          depthTest: false,
          depthMask: false,
          useWebGpu: this.worker._useWebGpu,
          shaders: this.worker._engineShaders,
          data: layerRows,
          gpuPack: this.worker._pixiGpuPack,
          arena: follower.arena,
          ...follower.batch,
        });
        this.worker.layerBatches.followers.push(batch);
        batch.mesh.blendMode = containerBlend;
      }

      // GPU particles: one instanced mesh per writer ring, evaluated in the vertex shader (gpuParticleBatch.js).
      let gpuBatch = null;
      if (isGpu) {
        const info = GpuParticles.layerOf(layerId);
        if (!info) continue;
        const looks = !!(hasShader && config.shaderFragment);
        gpuBatch = this.worker.particleLayers.makeBatch(info, {
          blend: looks ? containerBlend : layerObj.blendMode,
          look: looks,
          pixelSnap: !!config.gpuParticles?.pixelSnap,
          label: `gpu-particles-${layerName}`,
        });
      }

      let splatBatch = null;
      if (isLfDensity) {
        splatBatch = new LiquidFunDensitySplat({
          capacity: Math.max(1, lfMax),
          label: `lf-splat-${layerName}`,
          blendMode: containerBlend,
          useWebGpu: this.worker._useWebGpu,
          shaders: this.worker._engineShaders,
        });
        splatBatch.mesh.blendMode = containerBlend;
      }

      const cl = {
        layerId,
        layerName,
        maxItems,
        ySort: layerYSort,
        baseResolution: resolution,
        resolution,
        buffers,
        readRef: buffers ? buffers[0] : null,
        sortKeyU32ByBuf,
        sortKeyU32: sortKeyU32ByBuf ? sortKeyU32ByBuf[0] : null,
        painter,
        prevCount: 0,
        batch,
        fillBatch,
        uvFillBatch: null,
        uvVertCapacity,
        uvIndexCapacity,
        // E-453: the UV batch's vertex records and the indices it draws.
        uvPrevCount: 0,
        uvIndexCount: 0,
        // E-76 W11: this MESH layer's regions of the mesh memory, or null.
        meshRegion,
        splatBatch,
        densitySource: isLfDensity ? LAYER_DENSITY_SOURCE.LIQUID_FUN : LAYER_DENSITY_SOURCE.SPRITES,
        splat: splatCfg ? { ...splatCfg } : null,
        splatRadius: splatCfg?.radius ?? 48,
        scaleMode: Layer._normalizeScaleMode(config.scaleMode),
        containerBlend,
        // N-79: the config set shader.containerBlend (a batch drawn in one pass takes it over blendMode).
        containerBlendSet: config.containerBlendSet === true,
        rt: null,
        // E-525: rt is one of the shared targets (lookPasses.js), which a look that reads it in the pass that draws it takes
        // turns on with the other layers of its size; a layer that shows rt (no look) or keeps it (MESH) has its own.
        rtShared: false,
        // E-525: the look's earlier passes draw into shared targets: read in the pass that draws them, but on a MESH layer
        // (its look on the stage reads them while the stage draws).
        sharesTargets: !isMesh,
        rtOut: null,
        shaderMesh: null,
        shader: null,
        displaySprite: null,
        // E-504: a worldRect layer's mesh (on the stage), and with its cache the target, the mesh that paints it (the
        // same geometry and shader) and the container it is painted from, the holder of the stage mesh and the target's
        // sprite (the layer), what the target was painted for, and whether its shader reads the frame's time.
        worldMesh: null,
        worldRt: null,
        worldPaintMesh: null,
        worldRoot: null,
        worldHolder: null,
        worldCache: null,
        worldEveryFrame: false,
        // E-703: a pan shifts the target into the spare (the scroll sprite, in the scroll root with the strips' mesh) and
        // paints the strips that came into view; the spare is made at the first scroll.
        worldRtSpare: null,
        worldScrollSprite: null,
        worldScrollRoot: null,
        worldStrips: null,
        // DX-FLOORNORMALS: a shader floor's normals (shader.normalFragment), a mesh on its quad with its uniforms and pictures,
        // drawn into the floor normal target (floorNormalPass.js); null without.
        floorNormalMesh: null,
        uniformEntries: config.uniformMap ? Object.entries(config.uniformMap) : null,
        uniformStore: null,
        shaderBypass: false,
        // DX-LAYERPASSES: the passes of the look before its last one (null: one), and what the last one reads besides.
        earlierPasses: null,
        reads: lookReads(config.shaderFragment, false, config.shaderEarlier !== null && config.shaderEarlier !== undefined),
        meshLook: false,
        sunProjected: isMesh && config.sunProjected === true,
        volumeFloor: isMesh && config.volumeFloor === true,
        compute: null,
        lookSource: null,
        // LAYER_KIND.PARTICLES: the layer's GpuParticleLayerBatch, or null.
        gpu: gpuBatch,
      };

      if (isCompute) {
        const device = this.worker.pixiApp.renderer.gpu?.device;
        if (!this.worker._useWebGpu || !device) {
          throw errorCompileFailed(
            'compute',
            config.shaderName || layerName,
            layerName,
            'WebGPU',
            new Error('Compute layers require WebGPU')
          );
        }
        cl.lookSource = PIXI.TextureSource.from({
          resource: new Uint8Array(4),
          width: 8,
          height: 8,
          format: 'rgba8unorm',
          scaleMode: 'linear',
          autoGenerateMipmaps: false,
          alphaMode: 'no-premultiply-alpha',
        });
        cl.lookSource.autoGarbageCollect = false;
        cl.lookSource.uploadMethodId = 'external';
        cl.compute = new ComputeLayer({
          device,
          meta: config,
          renderer: this.worker.pixiApp.renderer,
          lookSource: cl.lookSource,
          live: () => this.worker._gpuLive(),
        });
        try {
          const ok = await cl.compute.compile();
          if (!ok) {
            throw new Error(cl.compute._compileErrorMessage || 'compute pipeline failed');
          }
        } catch (err) {
          const computeAsset =
            (config.compute?.passes || [])
              .map((p) => p.source || p.entry)
              .filter(Boolean)
              .join(',') ||
            config.shaderName ||
            layerName;
          throw errorCompileFailed('compute', computeAsset, layerName, 'WebGPU', err);
        }
      }

      if (isWorldRect) {
        try {
          this._initWorldTextureLayer(cl, config);
        } catch (err) {
          if (err && typeof err.message === 'string' && err.message.startsWith('WeedJS:')) throw err;
          throw errorCompileFailed(
            'look',
            config.shaderName || layerName,
            layerName,
            this.worker._useWebGpu ? 'WebGPU' : 'WebGL',
            err
          );
        }
      } else if (hasShader && config.shaderFragment) {
        const w = this.worker.canvasWidth * resolution;
        const h = this.worker.canvasHeight * resolution;

        if (!isCompute) {
          cl.rtShared = !isMesh;
          cl.rt = isMesh ? PIXI.RenderTexture.create({ width: w, height: h }) : this.worker.lookPasses.takeTarget(w, h, 0);
        }
        if (!isMesh) {
          cl.rtOut = PIXI.RenderTexture.create({ width: w, height: h });
        }
        this.applyScaleMode(cl);

        const uniformDefs = {};
        if (config.uniformMap) {
          for (const [uName, entry] of Object.entries(config.uniformMap)) {
            const uType = config.uniformTypes?.[uName] || 'f32';
            const floats = Layer._uniformFloats[layerId];
            if (entry.size === 1) {
              uniformDefs[uName] = { value: floats[entry.offset], type: uType };
            } else {
              const arr = new Float32Array(entry.size);
              for (let k = 0; k < entry.size; k++) arr[k] = floats[entry.offset + k];
              uniformDefs[uName] = { value: arr, type: uType };
            }
          }
        }

        try {
          const lookSource = cl.lookSource || cl.rt.source;
          cl.shader = this.worker.lookShaders.create(
            config.shaderFragment,
            lookSource,
            uniformDefs,
            config.shaderName || layerName,
            layerName,
            emptyLookTextures(cl.reads)
          );
          cl.uniformStore = cl.shader.resources?.customUniforms?.uniforms || null;
          cl.shaderMesh = this.worker.lookShaders.makeMesh(cl.shader, isMesh && this.worker.meshLayers.lookFlipV());
          cl.earlierPasses = this.worker.lookPasses.make(config, false);
        } catch (err) {
          if (err && typeof err.message === 'string' && err.message.startsWith('WeedJS:')) throw err;
          throw errorCompileFailed(
            'look',
            config.shaderName || layerName,
            layerName,
            this.worker._useWebGpu ? 'WebGPU' : 'WebGL',
            err
          );
        }

        if (isMesh) {
          cl.meshLook = true;
          // The look mesh composes the layer's picture: blendMode, as a look layer's display sprite (N-79).
          this.worker._registerLayerDisplayObject(layerName, cl.shaderMesh, false);
          this.worker.pixiApp.stage.addChild(cl.shaderMesh);
          debugWorkerLog(
            `PIXI WORKER: Custom MESH look layer "${layerName}" initialized (resolution=${resolution}, RT=${w}x${h})`
          );
        } else {
          cl.displaySprite = new PIXI.Sprite(cl.rtOut);
          cl.displaySprite.anchor.set(0, 0);
          cl.displaySprite.position.set(0, 0);
          cl.displaySprite.scale.set(1.0 / resolution);
          this.worker._registerLayerDisplayObject(layerName, cl.displaySprite);

          this.worker.pixiApp.stage.addChild(cl.displaySprite);
          const densLabel = isLfDensity ? ', densitySource=liquidFun' : '';
          debugWorkerLog(
            `PIXI WORKER: Custom shader layer "${layerName}" initialized (resolution=${resolution}, RT=${w}x${h}${densLabel})`
          );
        }
      } else if (fillBatch && (config.alphaBySun || config.sunProjected)) {
        // The sun's factor is one alpha over the whole layer: an RT composed once, or overlaps would darken twice.
        cl.shaderBypass = true;
        this._ensureDensityRT(cl);
        this.worker._registerLayerDisplayObject(layerName, cl.displaySprite);
        debugWorkerLog(`PIXI WORKER: Custom MESH layer "${layerName}" initialized (composed, alphaBySun)`);
      } else if (fillBatch) {
        this.worker._registerLayerDisplayObject(layerName, fillBatch.mesh, cl.containerBlendSet);
        this.worker.pixiApp.stage.addChild(fillBatch.mesh);
        debugWorkerLog(`PIXI WORKER: Custom MESH layer "${layerName}" initialized`);
      } else if (batch) {
        this.worker._registerLayerDisplayObject(layerName, batch.mesh, cl.containerBlendSet);
        this.worker.pixiApp.stage.addChild(batch.mesh);
        debugWorkerLog(`PIXI WORKER: Custom layer "${layerName}" initialized (no shader)`);
      } else if (gpuBatch && this._gpuParticleLayerTarget(cl, gpuBatch, layerObj.blendMode)) {
        // E-431: drawn into a target the layer's resolution of the canvas, composed once at the layer's place.
        this.worker._registerLayerDisplayObject(layerName, cl.displaySprite);
        this.worker.pixiApp.stage.addChild(cl.displaySprite);
        debugWorkerLog(
          `PIXI WORKER: GPU particle layer "${layerName}" initialized (${gpuBatch.rings.length} rings, resolution=${resolution})`
        );
      } else if (gpuBatch) {
        // The layer's own blend mode on the container: its meshes draw with it (Pixi's group blend). One that stands among
        // the entities draws there (sortedParticles.js): the stage has an empty container in its place.
        const display = gpuBatch.sorted ? new PIXI.Container() : gpuBatch.container;
        this.worker._registerLayerDisplayObject(layerName, display, false);
        this.worker.pixiApp.stage.addChild(display);
        debugWorkerLog(`PIXI WORKER: GPU particle layer "${layerName}" initialized (${gpuBatch.rings.length} rings)`);
      } else {
        console.warn(`PIXI WORKER: Layer "${layerName}" skipped (no shader RT and no sprite batch)`);
        continue;
      }

      this.byId[layerId] = cl;
    }

    this.worker.screenLayers.finish();
    this.list = Object.values(this.byId);
    this.worker.layerBatches.bindLut();
    this.worker.particleLayers.initEntities();
    this.worker.sortedParticles.init();
    this.worker._collectSunLayers();

    if (this.list.length > 0) {
      this.worker.pixiApp.stage.sortChildren();
    }
    this.worker._syncLayerRefsFromRuntime();
  }

  /**
   * N-468: how far a sunProjected layer moves a vertex per screen px of its height now, as the sun's map lands that point
   * (sunProjectedShift: the sun's real elevation, the camera's heightScaleY and floorScaleY, Sun.shadowMaxLengthRatio at
   * most), so a volume's shadow is as long on its layer as in the map. 0, 0 before the sun is bound.
   * @returns {Float32Array} x, y
   */
  _sunProjectedShift() {
    const shift = this._sunShift;
    if (!Sun.isInitialized) {
      shift[0] = 0;
      shift[1] = 0;
      return shift;
    }
    if (Number.isNaN(this._sunGroundScaleY)) {
      this._sunGroundScaleY = cameraFloorScaleY(this.worker.config);
      this._sunHeightScaleY = cameraHeightScaleY(this.worker.config);
    }
    return sunProjectedShift(
      Sun.elevation,
      Sun.shadowDirX,
      Sun.shadowDirY,
      this._sunGroundScaleY,
      this._sunHeightScaleY,
      Sun.shadowMaxLengthRatio,
      shift,
    );
  }

  /**
   * Update all custom layer sprites from their render queues and render shader
   * layers through the two-RT pipeline (density → threshold → display).
   */
  update() {
    for (let li = 0; li < this.list.length; li++) {
      const cl = this.list[li];
      if (!layerIsVisible(cl.layerId)) {
        // DX-ONEPATH step 2: pre-render emits no hidden keyed layer, but a frame it emitted while the layer showed (the
        // flag flipped between the two workers) carries marks the shared statics must take, drawn or not.
        if (cl.batch !== null && cl.readRef !== null && cl.readRef.count[0] > 0) this._uploadSpriteLayer(cl);
        continue;
      }
      // DX-SHADOW3D (F6): in map mode the volumes cast into the sun's map (_drawVolumesInSunMap); their own layer, which
      // darkens every light, shows nothing. Its rows are still packed: the map draws them.
      if (cl.sunProjected && this.worker._sunMapOn) {
        if (cl.displaySprite) cl.displaySprite.renderable = false;
        if (cl.uvFillBatch) cl.uvFillBatch.mesh.renderable = false;
      }
      const uploaded = this._uploadSharedPictures(cl);
      let densityMesh = null;
      let uniformsChanged = false;

      if (cl.shader && Layer._uniformDirty[cl.layerId]) {
        const dirtyRef = Layer._uniformDirty[cl.layerId];
        if (Atomics.load(dirtyRef, 0) === 1) {
          Atomics.store(dirtyRef, 0, 0);
          uniformsChanged = true;
          const floats = Layer._uniformFloats[cl.layerId];
          copyLookUniforms(cl.uniformEntries, floats, cl.uniformStore);
          this.worker.lookPasses.syncUniforms(cl, cl.uniformEntries, floats);
        }
      }

      const frameUniforms = this.worker._computeFrame;
      frameUniforms.dt = this.worker._lastDt || 1 / 60;
      frameUniforms.cameraX = this.worker._renderCameraX;
      frameUniforms.cameraY = this.worker._renderCameraY;
      frameUniforms.canvasW = this.worker.canvasWidth;
      frameUniforms.canvasH = this.worker.canvasHeight;
      frameUniforms.zoom = this.worker._renderZoom;
      frameUniforms.time = (this.worker.accumulatedTime || 0) * 0.001;
      frameUniforms.worldW = finiteOrZero(this.worker.worldWidth);
      frameUniforms.worldH = finiteOrZero(this.worker.worldHeight);
      // DX-GBUFSHADER: a layer's look reads no G-buffer (a SCREEN pass does).
      frameUniforms.gbufW = 0;
      frameUniforms.gbufH = 0;
      applyEngineLookUniforms(cl, frameUniforms);
      if (cl.earlierPasses === null) applyTexelSizeUniform(cl, cl.lookSource || (cl.rt !== null ? cl.rt.source : null));
      // DX-FLOORNORMALS: the floor's normals read these uniforms and pictures too: drawn again.
      if (cl.floorNormalMesh !== null && (uploaded > 0 || uniformsChanged)) this.worker.lighting.floorNormals.changed = true;
      // E-504: a cached worldRect layer draws its target when what it shows changed; nothing else of it runs here.
      if (cl.worldRt !== null) {
        this._drawWorldRectCache(cl, uploaded > 0 || uniformsChanged, uploaded > 0);
        continue;
      }

      const rtOpts = this.worker._rtRenderOpts;
      if (cl.compute) {
        if (!this.worker._gpuLive()) continue;
        cl.compute.step(frameUniforms, this.computePose);
        applyComputeTexSizeUniform(cl);
        if (!cl.shaderBypass && cl.shaderMesh && cl.rtOut) {
          this._drawEarlierPasses(cl);
          rtOpts.container = cl.shaderMesh;
          rtOpts.target = cl.rtOut;
          rtOpts.clear = true;
          rtOpts.clearColor = this.worker._clearTransparent;
          this.worker._submitRender(rtOpts);
        }
      } else if (cl.densitySource === LAYER_DENSITY_SOURCE.LIQUID_FUN && cl.splatBatch) {
        const views = LiquidFun.getViews();
        const so = this.splatUploadOpts;
        so.layerId = cl.layerId;
        so.zoom = this.worker._renderZoom;
        so.cameraX = this.worker._renderCameraX;
        so.cameraY = this.worker._renderCameraY;
        so.resolution = cl.resolution || 1.0;
        so.radius = cl.splatRadius || cl.splat?.radius || 48;
        so.intensity = cl.splat?.intensity ?? 1;
        so.useParticleTint = cl.splat?.useParticleTint !== false;
        so.canvasW = this.worker.canvasWidth;
        so.canvasH = this.worker.canvasHeight;
        so.cameraRot = this.worker._renderCameraRot || 0;
        cl.splatBatch.upload(views, so);
        densityMesh = cl.splatBatch.mesh;
        cl.prevCount = views?.count ? views.count[0] | 0 : 0;
      } else if (cl.gpu) {
        // Updated this frame (particleLayers.js); with a look shader, its density pass is drawn here.
        if (cl.rt) {
          const live = cl.gpu.drawnParticles > 0;
          // E-431: a layer drawn at its resolution with no look shows nothing, and draws nothing, while no particle lives.
          if (cl.shaderBypass && cl.displaySprite !== null) {
            if (cl.displaySprite.renderable !== live) cl.displaySprite.renderable = live;
            if (!live) continue;
          }
          // Nor does one among the entities (sortedParticles.js).
          if (cl.gpu.sorted && !live) continue;
          this._renderGpuParticlesToRt(cl);
          if (cl.gpu.sorted) this.worker.sortedParticles.drawPlaces(cl);
          if (!cl.shaderBypass && cl.shaderMesh && cl.rtOut) {
            this._sharedRtMode(cl);
            this._drawEarlierPasses(cl);
            rtOpts.transform = null;
            rtOpts.container = cl.shaderMesh;
            rtOpts.target = cl.rtOut;
            rtOpts.clear = true;
            rtOpts.clearColor = this.worker._clearTransparent;
            this.worker._submitRender(rtOpts);
          }
        }
        continue;
      } else if (cl.batch && cl.readRef) {
        this._uploadSpriteLayer(cl);
        densityMesh = cl.batch.mesh;
      } else if (cl.fillBatch) {
        const views = this.worker._ensureColliderFillViews();
        views.outU32 = cl.fillBatch.rowsU32;
        views.sunProjected = cl.sunProjected;
        let skip = this.fillSkip[cl.layerId];
        if (!skip) {
          skip = this.fillSkip[cl.layerId] = {
            lastRevision: COLLIDER_FILL_PACK_FIRST_FRAME,
            lastMeshRevision: 0,
            lastPaintEpoch: -1,
            lastOutsetEpoch: 0,
            lastVertEpoch: 0,
            lastVertGen: null,
            frameVertGen: null,
            // E-118: the UV generations drawn and this frame's copy (_captureUvGen).
            lastUvGen: new Uint32Array(0),
            frameUvGen: new Uint32Array(0),
            // The fill batch's instance-to-entity list, written by its full pack (the UV batch holds its own, E-453).
            instanceEntity: new Uint32Array(0),
            // The layer's record of every mesh's presence and pose, which trackMeshFillPose compares and updates once a
            // frame and the pose tables upload from; sized on the first frame.
            prevPose: {
              x: new Float32Array(0),
              y: new Float32Array(0),
              rotC: new Float32Array(0),
              rotS: new Float32Array(0),
              z: new Float32Array(0),
              active: new Uint8Array(0),
              visible: new Uint8Array(0),
            },
            camX: NaN,
            camY: NaN,
            zoom: NaN,
            camRot: NaN,
            rtReady: false,
            // Rows changed while a sunProjected layer showed nothing: its RT is old when the sun comes back.
            rtStale: false,
            uvLocalsReady: false,
            // Set later each frame (CR-32: there from the start): the fill's locals packed, and the RT pass skipped.
            localsReady: false,
            _skipRt: false,
          };
          if (cl.meshRegion) this.worker.meshLayers.bindSkipRegions(skip, cl.meshRegion);
        }
        views.lastPaintEpoch = skip.lastPaintEpoch;
        views.lastMeshRevision = skip.lastMeshRevision | 0;
        views.lastOutsetEpoch = skip.lastOutsetEpoch | 0;
        views.lastVertEpoch = skip.lastVertEpoch >>> 0;
        let packedThisFrame = false;
        // The layer's one pass over every entity this frame: whether any mesh's pose or presence moved since its
        // record, and this frame's into the record, where the pose tables below take them from.
        const moved = trackMeshFillPose(views, skip.prevPose);
        const poseMoved = moved !== 0;
        if (poseMoved || !colliderFillEpochsMatch(views, skip.lastRevision)) {
          const cap = cl.fillBatch.capacity;
          if (!skip.instanceEntity || skip.instanceEntity.length < cap) {
            skip.instanceEntity = new Uint32Array(cap);
          }
          const lastPacked = cl.prevCount | 0;
          const rev = views.fixtureRevision ? (views.fixtureRevision[0] | 0) : 0;
          const meshRev = views.meshGeomRevision ? (views.meshGeomRevision[0] | 0) : 0;
          const outsetRev = views.outsetEpoch ? (views.outsetEpoch[0] | 0) : 0;
          const vertEpoch = views.meshVertEpoch ? Atomics.load(views.meshVertEpoch, 0) : 0;
          const topologyStable =
            skip.lastRevision !== COLLIDER_FILL_PACK_FIRST_FRAME &&
            rev === (skip.lastRevision | 0) &&
            meshRev === (skip.lastMeshRevision | 0) &&
            outsetRev === (skip.lastOutsetEpoch | 0) &&
            (moved & MESH_FILL_PRESENCE_MOVED) === 0;
          // The paint's epoch and its dirty rows before the rows are read, as the generations below (B24): a write that
          // lands during the pack then moves the epoch again, and the next frame draws it.
          const paintRev = views.paintEpoch ? (views.paintEpoch[0] | 0) : 0;
          clearMeshFillPaintDirty(views);
          const paintMoved = paintRev !== (skip.lastPaintEpoch | 0);
          const vertsMoved = vertEpoch !== (skip.lastVertEpoch >>> 0);
          this.worker.meshLayers.ensureVertGenScratch(skip, views);
          let full = !topologyStable;
          // Generations before vertices (B24): both paths below read vertices.
          const genNow = full || vertsMoved ? this.worker.meshLayers.captureVertGen(skip, views) : null;
          // E-118: the UV generations right after, for the same reads.
          const uvGenNow = genNow ? this.worker.meshLayers.captureUvGen(skip, views) : null;
          // The rows of each batch this frame's rewrite touched: a mesh edit anywhere moves the one vertex epoch. E-453: the
          // UV batch's records, and the indices of its triangles.
          let fillFirst = 0;
          let fillPast = lastPacked;
          let uvFirst = 0;
          let uvPast = cl.uvPrevCount | 0;
          let uvIndexFirst = 0;
          let uvIndexPast = 0;
          if (!full && vertsMoved) {
            this.worker.meshLayers.cornerFirstRow = 0;
            this.worker.meshLayers.cornerPastRow = lastPacked;
            const fillRewrite = this.worker.meshLayers.rewriteCorners(
              cl.fillBatch.rows,
              lastPacked,
              skip.instanceEntity,
              views,
              COLLIDER_FILL_FLOATS,
              skip.lastVertGen,
              genNow,
            );
            fillFirst = this.worker.meshLayers.cornerFirstRow;
            fillPast = this.worker.meshLayers.cornerPastRow;
            const uvCount = cl.uvPrevCount | 0;
            this.worker.meshLayers.cornerFirstRow = 0;
            this.worker.meshLayers.cornerPastRow = !cl.uvFillBatch ? 0 : uvCount;
            this.worker.meshLayers.cornerFirstIndex = 0;
            this.worker.meshLayers.cornerPastIndex = 0;
            const uvRewrite = !cl.uvFillBatch || uvCount <= 0
              ? 1
              : this.worker.meshLayers.rewriteUvVerts(
                cl.uvFillBatch,
                uvCount,
                views,
                skip.lastVertGen,
                genNow,
                skip.lastUvGen,
                uvGenNow,
              );
            uvFirst = this.worker.meshLayers.cornerFirstRow;
            uvPast = this.worker.meshLayers.cornerPastRow;
            uvIndexFirst = this.worker.meshLayers.cornerFirstIndex;
            uvIndexPast = this.worker.meshLayers.cornerPastIndex;
            if (fillRewrite < 0 || uvRewrite < 0) full = true;
          }
          const noRowMoved = !full && vertsMoved && !paintMoved && !poseMoved && fillPast <= fillFirst && uvPast <= uvFirst;
          if (full) {
            views.instanceEntity = skip.instanceEntity;
            views.outU32 = cl.fillBatch.rowsU32;
            const packed = packColliderFill(cl.fillBatch.rows, cap, cl.layerId, views);
            skip.localsReady = packed > 0;
            cl.fillBatch.upload(packed);
            cl.prevCount = packed;
            if (packed > 0) {
              cl.fillBatch.uploadPoseTable(skip.instanceEntity, packed, views, skip.prevPose);
              this.worker.meshLayers.uploadPoseSource(cl.fillBatch, 'mesh-pose');
            }
            this.worker.meshLayers.packUvLayer(cl, views, skip);
            this.worker.meshLayers.commitVertGen(skip, views);
            this.worker.meshLayers.commitUvGen(skip, views);
          } else {
            if (paintMoved) {
              if (lastPacked > 0) {
                views.outU32 = cl.fillBatch.rowsU32;
                packColliderFillPoseOnly(
                  cl.fillBatch.rows,
                  cap,
                  lastPacked,
                  skip.instanceEntity,
                  views,
                );
              }
              const uvCount = cl.uvPrevCount | 0;
              if (cl.uvFillBatch && uvCount > 0) packMeshUvVertsPaint(cl.uvFillBatch, uvCount, views);
            }
            if (paintMoved) {
              if (lastPacked > 0) cl.fillBatch.upload(lastPacked);
              const uvCount = cl.uvPrevCount | 0;
              // The indices too: this frame's rewrite may have written some.
              if (cl.uvFillBatch && uvCount > 0) cl.uvIndexCount = cl.uvFillBatch.upload(uvCount, cl.uvIndexCount);
            } else if (vertsMoved) {
              // Only the rows the rewrite wrote; none on a layer the edit did not reach.
              if (fillPast > fillFirst) cl.fillBatch.uploadRange(fillFirst, fillPast);
              if (cl.uvFillBatch && uvPast > uvFirst) cl.uvFillBatch.uploadRange(uvFirst, uvPast);
              if (cl.uvFillBatch && uvIndexPast > uvIndexFirst) cl.uvFillBatch.uploadIndexRange(uvIndexFirst, uvIndexPast);
            }
            if (poseMoved) {
              if (lastPacked > 0) {
                cl.fillBatch.uploadPoseTable(skip.instanceEntity, lastPacked, views, skip.prevPose);
                this.worker.meshLayers.uploadPoseSource(cl.fillBatch, 'mesh-pose');
              }
              const uvCount = cl.uvPrevCount | 0;
              if (cl.uvFillBatch && uvCount > 0) {
                cl.uvFillBatch.uploadPoseTable(cl.uvFillBatch.vertexEntity, uvCount, views, skip.prevPose);
                this.worker.meshLayers.uploadPoseSource(cl.uvFillBatch, 'mesh-uv-pose');
              }
            }
            if (vertsMoved) {
              this.worker.meshLayers.commitVertGen(skip, views);
              this.worker.meshLayers.commitUvGen(skip, views);
            }
          }
          skip.lastRevision = rev;
          skip.lastMeshRevision = meshRev;
          skip.lastPaintEpoch = paintRev;
          skip.lastOutsetEpoch = outsetRev;
          skip.lastVertEpoch = vertEpoch;
          // An edit on another layer draws nothing new here: an RT layer keeps the picture it has.
          packedThisFrame = !noRowMoved;
        }
        densityMesh = cl.fillBatch.mesh;
        // Triangles, as when the UV batch drew a row a triangle (E-453: its indices over 3).
        this.meshFillInstancesThisFrame += (cl.prevCount | 0) + (((cl.uvIndexCount | 0) / 3) | 0);
        const camChanged =
          skip.camX !== this.worker._renderCameraX ||
          skip.camY !== this.worker._renderCameraY ||
          skip.zoom !== this.worker._renderZoom ||
          skip.camRot !== (this.worker._renderCameraRot || 0);
        if (packedThisFrame) skip.rtStale = true;
        skip._skipRt = !skip.rtStale && !camChanged && skip.rtReady;
        if (cl.sunProjected) {
          // The sun moves the shadows on the GPU: a new position redraws the layer's RT, no pack. With nothing to show
          // (night, or the sun's factor at 0), it draws nothing.
          const sunFactors = this.worker._layerSunFactor;
          if (cl.layerId < sunFactors.length && sunFactors[cl.layerId] === 0) {
            if (skip.rtReady) skip._skipRt = true;
          } else if (cl.uvFillBatch) {
            const shift = this._sunProjectedShift();
            if (cl.uvFillBatch.setSunShadow(shift[0], shift[1])) skip._skipRt = false;
          }
        }
      } else {
        continue;
      }

      if (cl.rt && densityMesh) {
        if (cl.fillBatch) {
          const skipRt = this.fillSkip[cl.layerId];
          if (!skipRt || !skipRt._skipRt) {
            this.worker.meshLayers.renderFillToRt(cl, densityMesh);
            this.meshRtDrawsThisFrame++;
            if (skipRt) {
              skipRt.camX = this.worker._renderCameraX;
              skipRt.camY = this.worker._renderCameraY;
              skipRt.zoom = this.worker._renderZoom;
              skipRt.camRot = this.worker._renderCameraRot || 0;
              skipRt.rtReady = true;
              skipRt.rtStale = false;
              skipRt._skipRt = false;
            }
          }
          // A composed look (_ensureMeshLookComposite) runs every frame, as a look on the stage does; so do its earlier passes.
          if (!cl.shaderBypass && cl.shaderMesh) this._drawEarlierPasses(cl);
          if (!cl.shaderBypass && cl.shaderMesh && cl.rtOut) {
            rtOpts.transform = null;
            rtOpts.container = cl.shaderMesh;
            rtOpts.target = cl.rtOut;
            rtOpts.clear = true;
            rtOpts.clearColor = this.worker._clearTransparent;
            this.worker._submitRender(rtOpts);
          }
        } else {
          // DX-ONEPATH step 2: a sprite layer's rows (keyed) are world space, drawn through the camera's transform.
          rtOpts.transform = cl.batch !== null && densityMesh === cl.batch.mesh ? this._rtCameraMatrix(cl) : null;
          rtOpts.container = emptyInstancedMesh(densityMesh)
            ? this.worker._rtEmptyContainer
            : densityMesh;
          rtOpts.target = cl.rt;
          rtOpts.clear = true;
          rtOpts.clearColor = this.worker._clearTransparent;
          this.worker._submitRender(rtOpts);
          rtOpts.transform = null;
          if (!cl.shaderBypass && cl.shaderMesh && cl.rtOut) {
            this._sharedRtMode(cl);
            this._drawEarlierPasses(cl);
            rtOpts.container = cl.shaderMesh;
            rtOpts.target = cl.rtOut;
            this.worker._submitRender(rtOpts);
          }
        }
      }
    }
  }

  /**
   * A sprite layer's rows from its queue into its batch (Pixi's custom-layer path, PixiLayerBatches.uploadSorted): in painter order
   * where it y-sorts. DX-ONEPATH step 2: the layer (keyed, step 3: always) reads the entities' marks of this queue frame
   * (their keyed header's SINCE) and packs world space wherever it draws: a render-target layer's mesh draws into its
   * target through the camera's transform (_rtCameraMatrix), as a MESH layer's does.
   */
  _uploadSpriteLayer(cl) {
    const ref = cl.readRef;
    const count = ref.count[0];
    cl.prevCount = count;
    const q = this.worker._entityUploadQ;
    this.worker._bindSpriteQueue(q, ref, count);
    const opts = this.worker._entityUploadOpts;
    this.worker._resetSpriteUploadOpts(opts);
    opts.depthDenom = cl.maxItems;
    opts.worldHeight = this.worker.config?.worldHeight || 10000;
    opts.type = ref.type;
    cl.batch.keyedFrame = this.worker.lastReadFrame;
    cl.batch.keyedBuffer = (this.worker.lastReadFrame - 1) & 1;
    opts.space = BATCH_SPACE.WORLD;
    opts.zoom = 1;
    opts.cameraX = 0;
    opts.cameraY = 0;
    opts.resolution = 1;
    // DBG-4: the layer's flag can change at run time (Layer#ySort): unsorted, pre-render writes no sort keys and
    // the rows go in queue order.
    const painter = Layer._ySorting[cl.layerId] === 1 ? cl.painter : null;
    this.worker.layerBatches.uploadSorted(cl.batch, q, opts, painter, cl.sortKeyU32, null, count);
  }

  /**
   * DX-ONEPATH step 2: the camera's transform into a layer's target, at the layer's resolution (as a MESH layer's world
   * vertices are drawn into theirs, meshLayers.js renderFillToRt): world point p lands on the target where the pack's
   * screen space put it before (gpuPack.c pack_general: (p - camera) · zoom · resolution, or turned about the view's centre).
   * The sprite programs' pixel snap rounds in the target's pixels through it.
   * @returns {import('../../vendor/pixi.min.js').Matrix}
   */
  _rtCameraMatrix(cl) {
    const worker = this.worker;
    const res = cl.resolution || 1;
    const zoom = worker._renderZoom || 1;
    const z = zoom * res;
    const mx = worker._meshRtTransform;
    const rot = worker._renderCameraRot || 0;
    const camX = worker._renderCameraX;
    const camY = worker._renderCameraY;
    if (!rot) {
      mx.set(z, 0, 0, z, -camX * z, -camY * z);
      return mx;
    }
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const a = z * c;
    const b = z * s;
    const cc = -z * s;
    const d = z * c;
    const focusX = camX + (worker.canvasWidth || 0) / (2 * zoom);
    const focusY = camY + (worker.canvasHeight || 0) / (2 * zoom);
    const screenCx = (worker.canvasWidth || 0) * res * 0.5;
    const screenCy = (worker.canvasHeight || 0) * res * 0.5;
    mx.set(a, b, cc, d, screenCx - a * focusX - cc * focusY, screenCy - b * focusX - d * focusY);
    return mx;
  }

  /**
   * DX-LAYERPASSES: the passes of a layer's look before its last one (lookPasses.js), just before it: they read the layer's
   * own picture and draw at the layer's size, and the last one's input becomes what they drew. One null test without them.
   */
  _drawEarlierPasses(cl) {
    if (cl.earlierPasses === null) return;
    const size = cl.rtOut || cl.rt;
    this.worker.lookPasses.draw(cl, Layer.customLayerLookTexture(cl), size.source.pixelWidth, size.source.pixelHeight);
    applyTexelSizeUniform(cl, cl.shader.resources.uTexture);
  }

  /**
   * E-525: a shared picture target sampled as this layer samples it (its scaleMode), as its own was: a layer of another mode,
   * or a SCREEN pass, took its turn on it since.
   */
  _sharedRtMode(cl) {
    if (!cl.rtShared) return;
    const mode = Layer.scaleModeString(cl.scaleMode);
    const source = cl.rt.source;
    if (source.scaleMode !== mode) source.scaleMode = mode;
  }

  /**
   * The debug UI's shader swap and splat radius for a layer. Visibility, alpha, blend and z are the Layer facade's
   * setters (config SAB plus dirty flags), applied each frame (DBG-2).
   * @param {Object} data - { layer, shader, shaderFragment, splatRadius }
   */
  setLayerProps(data) {
    const { layer, shader, shaderFragment, splatRadius } = data;

    if (shader !== undefined || shaderFragment !== undefined) {
      this.worker.lookShaders.setLayerShader(layer, shaderFragment || null, shader || null);
    }

    if (splatRadius !== undefined) {
      const layerObj = Layer.get(layer);
      if (layerObj) {
        const cl = this.byId[layerObj.id];
        if (cl && splatRadius > 0) {
          cl.splatRadius = splatRadius;
          if (cl.splat) cl.splat.radius = splatRadius;
        }
      }
    }
  }

  /**
   * N-79: whether a custom layer's display object draws with the container blend. A batch or a world-rect mesh on
   * the stage is the layer's only pass: it takes blendMode, unless the config set shader.containerBlend. A display
   * sprite or a look mesh composes the layer's picture, which its batches drew with the container blend: blendMode.
   */
  forcesContainerBlend(cl, displayObject) {
    const onePass = displayObject === cl.batch?.mesh || displayObject === cl.fillBatch?.mesh || displayObject === cl.worldMesh
      || displayObject === cl.worldHolder;
    return onePass && cl.containerBlendSet === true;
  }

  /**
   * The layer drawn into its picture's target (rt) and, with a look, the look's output (rtOut), shown by a sprite.
   * @param {boolean} [shows] the sprite will show rt itself (no look), so it is the layer's own (E-525)
   */
  _ensureDensityRT(cl, shows = cl.shaderBypass) {
    const resolution = cl.resolution || 1.0;
    const w = this.worker.canvasWidth * resolution;
    const h = this.worker.canvasHeight * resolution;
    if (cl.batch?.mesh?.parent) cl.batch.mesh.parent.removeChild(cl.batch.mesh);
    if (cl.fillBatch?.mesh?.parent) cl.fillBatch.mesh.parent.removeChild(cl.fillBatch.mesh);
    if (cl.uvFillBatch?.mesh?.parent) cl.uvFillBatch.mesh.parent.removeChild(cl.uvFillBatch.mesh);
    const meshLook = !!cl.fillBatch;
    // E-525: a look reads rt in the pass that draws it: a shared target. A layer that shows rt, or a MESH layer (rt is a
    // cache), has its own.
    const shared = !meshLook && !shows;
    if (cl.rt && cl.rtShared !== shared) this._dropDensityRT(cl);
    if (!cl.rt) {
      cl.rt = shared ? this.worker.lookPasses.takeTarget(w, h, 0) : PIXI.RenderTexture.create({ width: w, height: h });
      cl.rtShared = shared;
    }
    if (!meshLook && !cl.rtOut) cl.rtOut = PIXI.RenderTexture.create({ width: w, height: h });
    this.applyScaleMode(cl);
    if (meshLook && !cl.shaderBypass) return;
    const tex = (meshLook || cl.shaderBypass || !cl.rtOut) ? cl.rt : cl.rtOut;
    if (!cl.displaySprite) {
      cl.displaySprite = new PIXI.Sprite(tex);
      cl.displaySprite.anchor.set(0, 0);
      cl.displaySprite.position.set(0, 0);
      cl.displaySprite.scale.set(1.0 / resolution);
      this.worker.pixiApp.stage.addChild(cl.displaySprite);
    } else {
      cl.displaySprite.texture = tex;
      cl.displaySprite.scale.set(1.0 / resolution);
      if (!cl.displaySprite.parent) this.worker.pixiApp.stage.addChild(cl.displaySprite);
    }
  }

  /** E-525: the layer's picture's target let go of (a shared one given back, its own destroyed), its draws off it first. */
  _dropDensityRT(cl) {
    if (cl.displaySprite && cl.displaySprite.texture === cl.rt) cl.displaySprite.texture = PIXI.Texture.EMPTY;
    this.worker.lookShaders.unbindTexture(cl.shader);
    if (cl.earlierPasses) this.worker.lookPasses.unbind(cl);
    this._letGoRT(cl.rt, cl.rtShared);
    cl.rt = null;
    cl.rtShared = false;
  }

  /** A target of the layer's let go of: a shared one given back (lookPasses.js), one of its own destroyed. */
  _letGoRT(rt, shared) {
    if (shared) {
      this.worker.lookPasses.giveTarget(rt);
      return;
    }
    this.worker._releaseTextureBindGroups(rt);
    rt.destroy(true);
  }

  resizeRTs(cl, width, height) {
    if (!Layer.customLayerNeedsViewportResize(cl)) return;
    // The new RT is empty: a still layer would otherwise keep showing it.
    const skip = this.fillSkip[cl.layerId];
    if (skip) skip.rtReady = false;
    const resolution = cl.resolution || 1.0;
    const lw = width * resolution;
    const lh = height * resolution;

    if (cl.displaySprite) cl.displaySprite.texture = PIXI.Texture.EMPTY;
    this.worker.lookShaders.unbindTexture(cl.shader);
    if (cl.earlierPasses) this.worker.lookPasses.unbind(cl);
    // A layer among the entities draws both there: off them first, onto the new ones at its next draw.
    if (cl.gpu) this.worker.sortedParticles.releaseTarget(cl);

    if (cl.rt) {
      // E-525: a shared one given back and the one of the new size taken (the last layer to give it back destroys it).
      this._letGoRT(cl.rt, cl.rtShared);
      cl.rt = cl.rtShared ? this.worker.lookPasses.takeTarget(lw, lh, 0) : PIXI.RenderTexture.create({ width: lw, height: lh });
    }
    if (cl.rtOut) {
      this.worker._releaseTextureBindGroups(cl.rtOut);
      cl.rtOut.destroy(true);
      cl.rtOut = PIXI.RenderTexture.create({ width: lw, height: lh });
    }

    if (cl.shader) {
      const lookTex = Layer.customLayerLookTexture(cl);
      if (lookTex) {
        cl.shader.resources.uTexture = lookTex;
        if (cl.shader.resources.uSampler && lookTex.style) {
          cl.shader.resources.uSampler = lookTex.style;
        }
      }
    }

    this.applyScaleMode(cl);

    if (cl.displaySprite) {
      cl.displaySprite.texture = (cl.shaderBypass || !cl.rtOut) ? cl.rt : cl.rtOut;
      cl.displaySprite.scale.set(1.0 / resolution);
    }
  }

  /**
   * Pixi v8 TextureSource.scaleMode for RT upsample (LINEAR soft / NEAREST blocky).
   * @param {import('../vendor/pixi.min.js').RenderTexture|null|undefined} rt
   * @param {string} mode
   */
  _setRtScaleMode(rt, mode) {
    if (!rt?.source) return;
    rt.source.scaleMode = Layer.scaleModeString(mode);
  }

  applyScaleMode(cl) {
    if (!cl) return;
    const mode = cl.scaleMode ?? LAYER_SCALE_MODE.LINEAR;
    this._setRtScaleMode(cl.rt, mode);
    this._setRtScaleMode(cl.rtOut, mode);
  }

  /**
   * E-431: a GPU particle layer with a resolution under 1 and no look of its own is drawn into a target that share of the
   * canvas (cl.rt, _renderGpuParticlesToRt) and composed onto the frame once by a sprite at the layer's place, as a look
   * layer's picture is. Soft particles are fill: Predator's fire smoke cost about 0.9 to 1.3 ms of GPU a frame at 1920 x
   * 1080, 0.003 under a 1 px scissor. Only where the target composes back what the particles drew (blend normal, whose
   * over is associative, or add); a layer drawn among the entities (sortWithEntities) stays there. The layer's alpha then
   * applies to its picture as a whole.
   * @returns {boolean} whether the layer draws through a target
   */
  _gpuParticleLayerTarget(cl, gpuBatch, blend) {
    const resolution = cl.resolution;
    if (!(resolution > 0 && resolution < 1)) return false;
    if (gpuBatch.look || gpuBatch.sorted) return false;
    if (blend !== 'normal' && blend !== 'add') return false;
    cl.rt = PIXI.RenderTexture.create({ width: this.worker.canvasWidth * resolution, height: this.worker.canvasHeight * resolution });
    this.applyScaleMode(cl);
    // No look: the sprite shows the target itself (_resizeCustomLayerRTs keeps it on cl.rt).
    cl.shaderBypass = true;
    const sprite = new PIXI.Sprite(cl.rt);
    sprite.anchor.set(0, 0);
    sprite.position.set(0, 0);
    sprite.scale.set(1.0 / resolution);
    sprite.renderable = false;
    cl.displaySprite = sprite;
    return true;
  }

  /**
   * A GPU particle layer's density pass: its meshes keep world positions, and the camera into the layer's RT is
   * the render transform (as a MESH layer's fill).
   */
  _renderGpuParticlesToRt(cl) {
    const container = cl.gpu.container;
    container.x = 0;
    container.y = 0;
    container.rotation = 0;
    container.pivot.set(0, 0);
    if (container.scale.x !== 1 || container.scale.y !== 1) container.scale.set(1);
    const rtOpts = this.worker._rtRenderOpts;
    rtOpts.container = cl.gpu.drawnParticles > 0 ? container : this.worker._rtEmptyContainer;
    rtOpts.target = cl.rt;
    rtOpts.clear = true;
    rtOpts.clearColor = this.worker._clearTransparent;
    rtOpts.transform = this.worker._writeCameraRtTransform(this.worker._meshRtTransform, cl);
    this.worker._submitRender(rtOpts);
    rtOpts.transform = null;
  }

  /**
   * N-703: a layer's mesh batches (the collider fill's, the UV fill's) and its LiquidFun splat let go of where the layer
   * goes: the layers made again (initialize) and the scene's end (destroyLayerBatches).
   */
  _destroyLayerBatches(cl) {
    if (cl.fillBatch) cl.fillBatch.destroy();
    if (cl.uvFillBatch) cl.uvFillBatch.destroy();
    if (cl.splatBatch) cl.splatBatch.destroy();
  }

  /** N-703: every layer's batches but its sprite batch (layerBatches.destroy), at the scene's end. */
  destroyLayerBatches() {
    const list = this.list;
    for (let i = 0; i < list.length; i++) this._destroyLayerBatches(list[i]);
  }

  _destroyCompute(cl) {
    if (!cl?.compute) return;
    cl.compute.destroy();
    cl.compute = null;
  }

  destroyAllCompute() {
    const ids = Object.keys(this.byId);
    for (let i = 0; i < ids.length; i++) {
      this._destroyCompute(this.byId[ids[i]]);
    }
  }

  /**
   * Initialize custom layer rendering infrastructure.
   *
   * NON-SHADER LAYERS:
   *   Instanced Mesh (InstancedSpriteBatch) added directly to stage at the layer's zIndex.
   *   Camera transform applied via mesh.scale / mesh.position.
   *
   * SHADER LAYERS (two-RT pipeline):
   *   1. Instanced Mesh rendered (container blend) → raw density RenderTexture (RT)
   *   2. Fullscreen Mesh with custom fragment shader reads density RT → output RT
   *   3. Output RT displayed on stage via Sprite at the layer's zIndex
   *   This enables screen-space effects (metaballs, heat distortion, etc.)
   *   driven by entity positions without per-entity shader overhead.
   *
   * Uniforms are shared via Layer SABs with Atomics dirty flags -- any thread
   * can call Layer.water.setUniform('uThreshold', 0.4) and the change
   * is picked up next frame with zero postMessage overhead.
   */
  _byteView(slot, raw) {
    if (!raw) return null;
    if (raw instanceof Uint8Array) return raw;
    const prev = slot.byteView;
    if (prev && prev.buffer === raw.buffer && prev.byteOffset === raw.byteOffset && prev.byteLength === raw.byteLength) {
      return prev;
    }
    slot.byteView = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    return slot.byteView;
  }

  /** @returns {number} how many pictures went up this frame */
  _uploadSharedPictures(cl) {
    const bag = Layer.textureSlotsFor(cl.layerId);
    if (!bag) return 0;
    let uploaded = 0;
    const renderer = this.worker.pixiApp && this.worker.pixiApp.renderer;
    // for...in, not Object.keys: this runs per layer per frame (review G7).
    for (const name in bag) {
      const slot = bag[name];
      const rect = Layer.consumeTextureUpload(cl.layerId, name);
      if (!rect || rect.w < 1 || rect.h < 1) continue;
      const raw = SharedResource.viewAt(rect.resourceIndex, rect.fieldIndex);
      if (!raw) continue;
      if (slot.buffer) {
        if (cl.compute) cl.compute.uploadFromSharedBuffer(name, raw, rect);
        continue;
      }
      if (slot.compute && cl.compute) {
        cl.compute.uploadFromShared(name, this._byteView(slot, raw), rect);
        continue;
      }
      const source = cl.sharedSources && cl.sharedSources[name];
      if (!source) continue;
      const gpu = renderer && source._gpuData && renderer.uid != null
        ? source._gpuData[renderer.uid]
        : null;
      uploadSharedImage({
        useWebGpu: this.worker._useWebGpu,
        device: renderer && renderer.gpu && renderer.gpu.device,
        gpuTexture: gpu && gpu.gpuTexture,
        gl: renderer && renderer.gl,
        renderer,
        source,
        bytes: this._byteView(slot, raw),
        width: slot.width,
        height: slot.height,
        format: slot.format,
        rect,
        glReady: !!source._weedGlReady,
      });
      source._weedGlReady = true;
      source.uploadMethodId = 'external';
      uploaded++;
    }
    return uploaded;
  }

  /**
   * E-504. A cached worldRect layer this frame (worldRectCacheStep): its target shown as painted, painted again when
   * what the layer shows changed (the camera, the canvas' size, its uniforms or pictures, every frame for a shader that
   * reads the frame's time), with the camera placed on the paint mesh as the stage places the stage mesh
   * (_placeWorldCamera), so the target holds what the stage mesh would draw; or, while the view keeps changing, the stage
   * mesh drawn instead.
   */
  _drawWorldRectCache(cl, changed, uploaded) {
    // N-292: a picture uploaded frame after frame never holds; the layer leaves its cache for the plain stage mesh.
    if (worldRectGivesUp(cl.worldCache, uploaded)) {
      this._dropWorldRectCache(cl);
      return;
    }
    const zoom = this.worker._renderZoom;
    const x = this.worker._renderCameraX;
    const y = this.worker._renderCameraY;
    const rot = this.worker._renderCameraRot || 0;
    const w = Math.max(1, this.worker.canvasWidth | 0);
    const h = Math.max(1, this.worker.canvasHeight | 0);
    const step = worldRectScrollStep(cl.worldCache, zoom, x, y, rot, w, h, changed || cl.worldEveryFrame);
    if (step === WORLD_RECT_SHOW) return;
    // N-292: never paint the target in a frame a picture went up: painting a just-uploaded picture into the target made
    // every later upload of it slow, for good (textureUploadStressScene's renderer 12 -> 40 ms, its cache given up or
    // not). The mesh draws on the stage this frame; the view is marked unpainted, so the next frame without an upload
    // paints.
    if (step === WORLD_RECT_DIRECT || uploaded) {
      if (uploaded) cl.worldCache.drawn = false;
      if (!cl.worldMesh.visible || cl.displaySprite.visible) {
        cl.worldMesh.visible = true;
        cl.displaySprite.visible = false;
      }
      return;
    }
    if (cl.worldMesh.visible || !cl.displaySprite.visible) {
      cl.worldMesh.visible = false;
      cl.displaySprite.visible = true;
    }
    if (cl.worldRt.width !== w || cl.worldRt.height !== h) {
      const old = cl.worldRt;
      cl.worldRt = PIXI.RenderTexture.create({ width: w, height: h });
      cl.displaySprite.texture = cl.worldRt;
      // E-703: the scroll copies from the target shown; the spare, of the old size, goes and is made again at the next scroll.
      if (cl.worldScrollSprite !== null) cl.worldScrollSprite.texture = cl.worldRt;
      this._releaseWorldRtSpare(cl);
      // N-475: the sprite's batch bind groups (WebGPU) let go of the old target before it goes.
      this.worker._releaseTextureBindGroups(old);
      old.destroy(true);
    }
    if (step === WORLD_RECT_SCROLL) {
      this._scrollWorldRect(cl, zoom, w, h);
      return;
    }
    // E-703: without roll the target is painted for the camera in whole pixels (worldRectScrollStep), so a pan can shift it.
    if (rot === 0) placeAtWholePixels(cl.worldPaintMesh, zoom, cl.worldCache.sx, cl.worldCache.sy);
    else this.worker._placeWorldCamera(cl.worldPaintMesh, zoom, x, y, rot);
    const o = this.worker._rtRenderOpts;
    o.container = cl.worldRoot;
    o.target = cl.worldRt;
    o.clear = true;
    o.clearColor = this.worker._clearTransparent;
    o.transform = null;
    this.worker._submitRender(o);
    this.worldRectDraws++;
  }

  /**
   * E-703. A pan of (dx, dy) whole pixels (worldRectScrollStep): the target shown, shifted by them, and the strips that came
   * into view, painted by the layer's shader, drawn into the spare target, which then shows; the old target is the next
   * spare. The copy sits on whole pixels, so the shifted pixels are the target's own; the strips are the pixels a whole
   * paint at this camera would give them.
   */
  _scrollWorldRect(cl, zoom, w, h) {
    const c = cl.worldCache;
    let spare = cl.worldRtSpare;
    if (spare === null) {
      spare = PIXI.RenderTexture.create({ width: w, height: h });
      cl.worldRtSpare = spare;
    }
    const shown = cl.worldRt;
    cl.worldScrollSprite.texture = shown;
    cl.worldScrollSprite.position.set(-c.dx, -c.dy);
    const strips = cl.worldStrips;
    writeWorldRectStrips(strips.positions, c.dx, c.dy, w, h, c.sx, c.sy, zoom);
    strips.buffer.update();
    placeAtWholePixels(strips.mesh, zoom, c.sx, c.sy);
    const o = this.worker._rtRenderOpts;
    o.container = cl.worldScrollRoot;
    o.target = spare;
    o.clear = true;
    o.clearColor = this.worker._clearTransparent;
    o.transform = null;
    this.worker._submitRender(o);
    cl.worldRt = spare;
    cl.worldRtSpare = shown;
    cl.displaySprite.texture = spare;
    this.worldRectDraws++;
    this.worldRectScrolls++;
  }

  /** E-703: the scroll's spare target let go (its bind groups first, N-475); made again at the next scroll. */
  _releaseWorldRtSpare(cl) {
    const spare = cl.worldRtSpare;
    if (spare === null) return;
    cl.worldRtSpare = null;
    this.worker._releaseTextureBindGroups(spare);
    spare.destroy(true);
  }

  /** E-703: everything a layer's scroll made: the spare target, the scroll sprite and root, the strips' mesh. */
  _releaseWorldScroll(cl) {
    this._releaseWorldRtSpare(cl);
    if (cl.worldStrips !== null) {
      destroyWorldRectStripMesh(cl.worldStrips);
      cl.worldStrips = null;
    }
    if (cl.worldScrollSprite !== null) {
      cl.worldScrollSprite.destroy();
      cl.worldScrollSprite = null;
    }
    if (cl.worldScrollRoot !== null) {
      cl.worldScrollRoot.destroy({ children: false });
      cl.worldScrollRoot = null;
    }
  }

  /**
   * N-292: a cached worldRect layer back to the layout it has without a cache (shader.cache false): its mesh on the stage
   * where the holder was, registered as the layer, the target, its sprite and the paint mesh gone. The custom-layer loop
   * then treats it as an uncached worldRect layer (cl.worldRt null), its camera placed on the mesh every frame.
   */
  _dropWorldRectCache(cl) {
    const holder = cl.worldHolder;
    const mesh = cl.worldMesh;
    const parent = holder ? holder.parent : null;
    const at = parent ? parent.getChildIndex(holder) : -1;
    if (holder) holder.removeChild(mesh);
    mesh.visible = true;
    if (parent) {
      parent.addChildAt(mesh, at);
      parent.removeChild(holder);
    } else {
      this.worker.pixiApp.stage.addChild(mesh);
    }
    this.worker._registerLayerDisplayObject(cl.layerName, mesh, cl.containerBlendSet);
    // E-703: the scroll's spare, sprite, root and strips' mesh (whose shader, the layer's, stays with the stage mesh).
    if (cl.worldStrips) this._releaseWorldScroll(cl);
    // The paint mesh shares the stage mesh's geometry and shader, which stay with the stage mesh.
    if (cl.worldPaintMesh) cl.worldPaintMesh.destroy(false);
    if (cl.displaySprite) cl.displaySprite.destroy();
    if (holder) holder.destroy({ children: false });
    if (cl.worldRt) {
      this.worker._releaseTextureBindGroups(cl.worldRt);
      cl.worldRt.destroy(true);
    }
    cl.worldRt = null;
    cl.worldPaintMesh = null;
    cl.worldRoot = null;
    cl.worldHolder = null;
    cl.displaySprite = null;
    cl.worldCache = null;
    this.worker._syncLayerRefsFromRuntime();
  }

  _initWorldTextureLayer(cl, config) {
    const fragment = config.shaderFragment;
    const rect = config.worldRect;
    const pics = config.shaderTextures || [];
    if (typeof fragment !== 'string' || !rect) {
      console.warn(`PIXI WORKER: world-rect layer "${cl.layerName}" is missing its shader`);
      return;
    }
    const renderer = this.worker.pixiApp.renderer;
    const pictures = [];
    cl.sharedSources = {};
    for (let i = 0; i < pics.length; i++) {
      const spec = pics[i];
      const source = createSharedTextureSource(spec, renderer, this.worker._useWebGpu);
      cl.sharedSources[spec.name] = source;
      pictures.push({ name: spec.name, format: spec.format, source });
    }
    const uniformDefs = {};
    if (config.uniformMap) {
      for (const [uName, entry] of Object.entries(config.uniformMap)) {
        const uType = config.uniformTypes?.[uName] || 'f32';
        const floats = Layer._uniformFloats[cl.layerId];
        if (entry.size === 1) {
          uniformDefs[uName] = { value: floats[entry.offset], type: uType };
        } else {
          const arr = new Float32Array(entry.size);
          for (let k = 0; k < entry.size; k++) arr[k] = floats[entry.offset + k];
          uniformDefs[uName] = { value: arr, type: uType };
        }
      }
    }
    const built = createWorldRectMesh({
      useWebGpu: this.worker._useWebGpu,
      worldW: rect.width,
      worldH: rect.height,
      fragmentSource: fragment,
      uniformDefs,
      uniformMap: config.uniformMap,
      uniformTypes: config.uniformTypes,
      pictures,
      name: cl.layerName,
    });
    cl.worldMesh = built.mesh;
    cl.shader = built.shader;
    cl.uniformStore = built.shader.resources?.customUniforms?.uniforms || null;
    // DX-FLOORNORMALS: the floor's normals for the light, its normalFragment over the same quad, uniforms and pictures.
    const floorNormals = this.worker.lighting?.floorNormals;
    const normalFragment = config.shaderNormalFragment;
    if (typeof normalFragment === 'string' && floorNormals && floorNormals.on) {
      const useWebGpu = this.worker._useWebGpu;
      const shader = createWorldRectShader({
        useWebGpu,
        fragmentSource: useWebGpu
          ? floorNormalFragmentWgsl(normalFragment, cl.layerName)
          : floorNormalFragmentGlsl(normalFragment, cl.layerName),
        sharedUniforms: built.shader.resources.customUniforms,
        uniformMap: config.uniformMap,
        uniformTypes: config.uniformTypes,
        pictures,
        name: `${cl.layerName}-floor-normals`,
      });
      cl.floorNormalMesh = new PIXI.Mesh({ geometry: built.mesh.geometry, shader });
      cl.floorNormalMesh.eventMode = 'none';
      cl.floorNormalMesh.cullable = false;
      floorNormals.add(cl.layerId, cl.floorNormalMesh, null, readsFrameTime(normalFragment));
    }
    cl.uniformEntries = config.uniformMap ? Object.entries(config.uniformMap) : null;
    if (config.shaderCache === true) {
      // E-504: painted into a target the canvas' size when what it shows changes (_drawWorldRectCache), by a mesh on the
      // same geometry and shader; the target's sprite, 1:1 on the screen, shows it. A view that keeps changing draws the
      // stage mesh instead (worldRectCacheStep). Both in one holder, which is the layer.
      cl.worldRt = PIXI.RenderTexture.create({ width: Math.max(1, this.worker.canvasWidth | 0), height: Math.max(1, this.worker.canvasHeight | 0) });
      cl.worldPaintMesh = new PIXI.Mesh({ geometry: built.mesh.geometry, shader: built.shader });
      cl.worldPaintMesh.eventMode = 'none';
      cl.worldPaintMesh.cullable = false;
      cl.worldRoot = new PIXI.Container();
      cl.worldRoot.addChild(cl.worldPaintMesh);
      cl.worldCache = createWorldRectCache();
      cl.worldEveryFrame = readsFrameTime(fragment);
      // E-703: what a pan paints from: the target shifted (a sprite, 1:1 at whole pixels) and the strips the shift brings
      // into view (the layer's shader over two world-space quads), into the spare target, which then shows.
      cl.worldStrips = createWorldRectStripMesh(built.shader, WORLD_RECT_STRIP_FLOATS);
      cl.worldScrollSprite = new PIXI.Sprite(cl.worldRt);
      cl.worldScrollRoot = new PIXI.Container();
      cl.worldScrollRoot.addChild(cl.worldScrollSprite);
      cl.worldScrollRoot.addChild(cl.worldStrips.mesh);
      cl.displaySprite = new PIXI.Sprite(cl.worldRt);
      cl.displaySprite.anchor.set(0, 0);
      cl.displaySprite.position.set(0, 0);
      built.mesh.visible = false;
      cl.worldHolder = new PIXI.Container();
      cl.worldHolder.addChild(built.mesh);
      cl.worldHolder.addChild(cl.displaySprite);
      this.worker._registerLayerDisplayObject(cl.layerName, cl.worldHolder, cl.containerBlendSet);
      this.worker.pixiApp.stage.addChild(cl.worldHolder);
    } else {
      this.worker._registerLayerDisplayObject(cl.layerName, built.mesh, cl.containerBlendSet);
      this.worker.pixiApp.stage.addChild(built.mesh);
    }
    debugWorkerLog(`PIXI WORKER: world-rect layer "${cl.layerName}" ${rect.width}x${rect.height}${cl.worldRt ? ' (cached)' : ''}`);
  }

  hasComputeLayer() {
    const list = this.list;
    if (!list) return false;
    for (let i = 0; i < list.length; i++) {
      if (list[i].compute) return true;
    }
    return false;
  }

  /** Private pose copies. One alloc, size poseCapacity. Compute must not read the live SAB. */
  _ensureComputePoseSnap() {
    const n = this.worker.poseCapacity | 0;
    if (!(n > 0)) return false;
    if (this.poseSnapX && this.poseSnapX.length === n) return true;
    this.poseSnapX = new Float32Array(n);
    this.poseSnapY = new Float32Array(n);
    this.poseSnapRotC = new Float32Array(n);
    this.poseSnapRotS = new Float32Array(n);
    this.poseSnapPrevX = new Float32Array(n);
    this.poseSnapPrevY = new Float32Array(n);
    this.poseSnapPrevRotC = new Float32Array(n);
    this.poseSnapPrevRotS = new Float32Array(n);
    return true;
  }

  /**
   * Copy the latched pose when the queue frame is taken, for the compute layers' frame (the ring's slots it came from
   * stay Pixi's until its next queue frame: RENDERER_HELD, src/util/poseSlots.js).
   */
  snapshotComputePose() {
    const computePose = this.computePose;
    if (!this.hasComputeLayer() || !this._ensureComputePoseSnap()) {
      computePose.poseX = this.worker._poseX;
      computePose.poseY = this.worker._poseY;
      computePose.poseRotC = this.worker._poseRotC;
      computePose.poseRotS = this.worker._poseRotS;
      computePose.prevPoseX = this.worker._prevPoseX;
      computePose.prevPoseY = this.worker._prevPoseY;
      computePose.prevPoseRotC = this.worker._prevPoseRotC;
      computePose.prevPoseRotS = this.worker._prevPoseRotS;
      return;
    }
    if (!this.worker._poseX) {
      computePose.poseX = null;
      computePose.poseY = null;
      computePose.poseRotC = null;
      computePose.poseRotS = null;
      computePose.prevPoseX = null;
      computePose.prevPoseY = null;
      computePose.prevPoseRotC = null;
      computePose.prevPoseRotS = null;
      return;
    }
    const views = this._poseCopyViewsNow();
    const w = this.worker;
    const bufs = w.poseBuffers;
    let cur = -1;
    for (let b = 0; views !== null && b < bufs.length; b++) if (w._poseX === bufs[b].x) cur = b;
    // The ring's slot before the pinned one (src/util/poseSlots.js).
    const before = (cur + bufs.length - 1) % bufs.length;
    // Every slot when the views were just made (the rows past the bound then match the buffers' for good, the previous
    // pose's too once there is one), or when the pinned views are not the ring's buffers.
    if (cur < 0 || this._poseCopyFresh || (w._prevPoseX && w._prevPoseX !== bufs[before].x)) {
      if (w._prevPoseX) this._poseCopyFresh = false;
      this._copyWholePose();
      return;
    }
    const c = cur * 4;
    this.poseSnapX.set(views[c]);
    this.poseSnapY.set(views[c + 1]);
    this.poseSnapRotC.set(views[c + 2]);
    this.poseSnapRotS.set(views[c + 3]);
    computePose.poseX = this.poseSnapX;
    computePose.poseY = this.poseSnapY;
    computePose.poseRotC = this.poseSnapRotC;
    computePose.poseRotS = this.poseSnapRotS;
    if (w._prevPoseX) {
      const p = before * 4;
      this.poseSnapPrevX.set(views[p]);
      this.poseSnapPrevY.set(views[p + 1]);
      this.poseSnapPrevRotC.set(views[p + 2]);
      this.poseSnapPrevRotS.set(views[p + 3]);
      computePose.prevPoseX = this.poseSnapPrevX;
      computePose.prevPoseY = this.poseSnapPrevY;
      computePose.prevPoseRotC = this.poseSnapPrevRotC;
      computePose.prevPoseRotS = this.poseSnapPrevRotS;
    } else {
      computePose.prevPoseX = null;
      computePose.prevPoseY = null;
      computePose.prevPoseRotC = null;
      computePose.prevPoseRotS = null;
    }
  }

  /**
   * E-491: views of the pose ring's buffers up to physics' body high-water, or null when the worker has no such buffers.
   * A slot at or past the high-water never held a body this scene, so no publish wrote it: its row stays as the whole
   * copy made with the views left it (_poseCopyFresh). Without the word (an older sync buffer) the views are whole.
   * @returns {Float32Array[]|null}
   */
  _poseCopyViewsNow() {
    const w = this.worker;
    const bufs = w.poseBuffers;
    if (!bufs) return null;
    for (let b = 0; b < bufs.length; b++) if (!bufs[b]) return null;
    const n = w.poseCapacity | 0;
    const sync = w.poseSync;
    let bound = n;
    if (sync && sync.length > 4) {
      const hw = Atomics.load(sync, 4) | 0;
      if (hw < n) bound = hw > 0 ? hw : 0;
    }
    if (bound !== this._poseCopyBound || this._poseCopyOf !== bufs[0].x) {
      const views = [];
      for (let b = 0; b < bufs.length; b++) {
        const buf = bufs[b];
        views.push(buf.x.subarray(0, bound), buf.y.subarray(0, bound), buf.rotC.subarray(0, bound), buf.rotS.subarray(0, bound));
      }
      this._poseCopyViews = views;
      this._poseCopyBound = bound;
      this._poseCopyOf = bufs[0].x;
      this._poseCopyFresh = true;
    }
    return this._poseCopyViews;
  }

  /** The latched pose, every slot: the frame the views are made, or for pinned views that are not the ring's buffers. */
  _copyWholePose() {
    const w = this.worker;
    const computePose = this.computePose;
    this.poseSnapX.set(w._poseX);
    this.poseSnapY.set(w._poseY);
    this.poseSnapRotC.set(w._poseRotC);
    this.poseSnapRotS.set(w._poseRotS);
    computePose.poseX = this.poseSnapX;
    computePose.poseY = this.poseSnapY;
    computePose.poseRotC = this.poseSnapRotC;
    computePose.poseRotS = this.poseSnapRotS;
    if (w._prevPoseX) {
      this.poseSnapPrevX.set(w._prevPoseX);
      this.poseSnapPrevY.set(w._prevPoseY);
      this.poseSnapPrevRotC.set(w._prevPoseRotC);
      this.poseSnapPrevRotS.set(w._prevPoseRotS);
      computePose.prevPoseX = this.poseSnapPrevX;
      computePose.prevPoseY = this.poseSnapPrevY;
      computePose.prevPoseRotC = this.poseSnapPrevRotC;
      computePose.prevPoseRotS = this.poseSnapPrevRotS;
    } else {
      computePose.prevPoseX = null;
      computePose.prevPoseY = null;
      computePose.prevPoseRotC = null;
      computePose.prevPoseRotS = null;
    }
  }

  /**
   * painterRadix.wasm for the y-sorted custom layers, whose painter states are regions of the render-queue memory
   * next to their queues: Pixi's entities kernel when it has one (a kernel sorts any state of its memory), else one
   * bound for them; null when no layer has such a state.
   */
  async _bindPainter(queues) {
    const memory = this.worker._renderQueueMemory;
    let layout = null;
    for (const q of Object.values(queues)) {
      if (q && q.painter) {
        layout = q.painter;
        break;
      }
    }
    if (!memory || !layout) return null;
    if (this.worker._painterWasm) return this.worker._painterWasm.kernel;
    return (await bindPainterRadix(memory, layout)).kernel;
  }

  /**
   * A y-sorted custom layer's painter state, on its regions of the memory and sorted by `kernel`; null (the layer drawn
   * in queue order, said once) when it has none there.
   */
  _painterState(kernel, lrq, maxItems, layerName) {
    const layout = lrq.painter;
    if (!kernel || !layout || lrq.dataA !== kernel.buffer || layout.rows < maxItems) {
      console.error(`[PIXI WORKER] custom layer "${layerName}" sorts by y, but its painter state is not in the render-queue `
        + 'memory with its queues: it is drawn in queue order');
      return null;
    }
    return wasmPainterState(kernel.buffer, layout, kernel);
  }
}
