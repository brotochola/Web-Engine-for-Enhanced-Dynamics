/**
 * F2: the renderer's sprite batches' life, moved out of pixiWorker.js as it was: the entities' batch and the glows' made
 * (createEntities: InstancedSpriteBatch, keyed where Pixi or pre-render packs keyed frames), the options and arena that
 * make a batch a keyed follower of the entities' statics (followerOptions, arena: the glows', the custom layers', the
 * casters'), the followers a new clip table re-points, the LUT pointed at every batch (bindLut), Pixi pack mode's writers
 * (bindPackWriters, uploadSorted: packSpriteLayer into a custom layer's batch or the entities'), and the batches let go
 * of at the scene's end (destroy). The batches stay the worker's fields (entitiesBatch, entitiesGlowBatch and their
 * meshes), which the renderer's other parts read; what this class reads of the worker goes through `this.worker`.
 */

import { ShadowCaster } from '../../components/shadowCaster.js';
import { SpriteRenderer } from '../../components/spriteRenderer.js';
import { GpuParticles } from '../../core/gpuParticles.js';
import { Layer } from '../../core/layer.js';
import { cameraFloorScaleY, cameraHeightScaleY } from '../../util/cameraView.js';
import { debugWorkerLog } from '../../util/debugLog.js';
import { gbufWanted } from '../gbufWord.js';
import { limitsOfRenderer } from '../gpuLimits.js';
import { GPU_INDEXED_SLOT_FLOATS, POSE_BLOCKS } from '../gpuQueueLayout.js';
import { BATCH_DEPTH, InstancedSpriteBatch, SPLIT_ROW_FLOATS, batchArenaFloats } from '../instancedSpriteBatch.js';
import { wallEdgesWanted } from '../lightEdges.js';
import {
  OPAQUE_INNER_DEPTH16_PAST, OPAQUE_INNER_DEPTH_PAST, opaqueCanvasDepth16, opaqueFragmentsKept,
} from '../opaquePass.js';
import { packSpriteLayer } from '../packSpriteLayer.js';
import { painterSlotList } from '../painterRadixClient.js';
import { PACK_GPU_SPRITES_PIXI, WEBGPU_DEFAULT_STORAGE_BINDING, keyedRowsDeviceError } from '../rendererBackend.js';
import { createPrivateArena } from '../sharedCopy.js';
import { poseBlockFloats } from '../spriteIndexed.js';
export class PixiLayerBatches {
  /** @param {object} worker the PixiRenderer that owns this (its batches, config, assets, renderer and queue) */
  constructor(worker) {
    this.worker = worker;
    // DX-ONEPATH step 2: the batches that draw keyed against the entities batch's statics (the glows', the custom
    // layers': followerOptions), which a new clip table re-points with it.
    this.followers = [];
    // The entities' and the glows' slot lists of a frame Pixi packs (W10: in the painter's regions of the render-queue
    // memory where Pixi sorts), made with the entities' batch.
    this.idxEntity = null;
    this.idxGlow = null;
    // Pixi pack mode (bindPackWriters): the specs packSpriteLayer takes for a custom layer and for the entities, the
    // writers they call, and the batch, glow batch and queue the writers upload into this call.
    this._layerPack = null;
    this.entityPack = null;
    this.addSortMs = null;
    this._writeLayerSprites = null;
    this._writeEntitySprites = null;
    this.writeEntityGlow = null;
    this._packBatch = null;
    this.packGlowBatch = null;
    this.packQ = null;
  }

  bindPackWriters() {
    if (this._layerPack) return;
    this.addSortMs = (ms) => { this.worker.sortTimeThisFrame += ms; };
    this._writeLayerSprites = (packOpts) => this._packBatch.upload(this.packQ, packOpts);
    this._writeEntitySprites = (packOpts) => {
      const w = this.worker;
      const batch = w.entitiesBatch;
      // E-177: a keyed batch takes the queue frame it draws (its changed marks are that frame's) and its buffer.
      batch.keyedFrame = w.lastReadFrame;
      batch.keyedBuffer = (w.lastReadFrame - 1) & 1;
      // E-387: and the columns its keyed pack writes the instances' G-buffer words from (keyedFrames.commitPixiGbuf).
      if (batch.gbuf && batch.keyed) {
        batch.setGbufColumns(SpriteRenderer.gbufFlags, ShadowCaster.selfShadow,
          w._painter !== null && SpriteRenderer.zIndexUsers() > 0 ? SpriteRenderer.zIndex : null);
      }
      w._prepareDecorations(batch, Layer.entitiesId, w._painter !== null);
      return batch.upload(this.packQ, packOpts);
    };
    this.writeEntityGlow = (packOpts) => {
      const batch = this.packGlowBatch;
      const frame = this.worker.lastReadFrame;
      // DX-ONEPATH step 2: a keyed glow batch reads the entities' marks of this queue frame (their keyed header's SINCE).
      batch.keyedFrame = frame;
      batch.keyedBuffer = (frame - 1) & 1;
      return batch.upload(this.packQ, packOpts);
    };
    this._layerPack = {
      splitGlow: false,
      depthMode: BATCH_DEPTH.INDEX,
      writeSprites: this._writeLayerSprites,
    };
    this.entityPack = {
      timeGlowSort: true,
      writeSprites: this._writeEntitySprites,
    };
  }

  /**
   * One sprite batch: painter order when `painter` is set, then the mesh upload.
   * Custom layers use this. The entities queue calls packSpriteLayer directly
   * when it also splits the glow batch.
   */
  uploadSorted(batch, q, opts, painter, keysU32, idxE, ne) {
    this.bindPackWriters();
    // DX-GPUDECO (design 9): the layer's decorations, merged into its keyed frame.
    if (this.worker._decoDraw !== null) this.worker._prepareLayerDecorations(batch, !!painter);
    this._packBatch = batch;
    this.packQ = q;
    const spec = this._layerPack;
    spec.count = ne | 0;
    spec.type = opts.type;
    spec.opts = opts;
    spec.dense = !idxE;
    spec.presetIndices = idxE || null;
    spec.painter = painter || null;
    spec.keysU32 = keysU32 || null;
    spec.addSortMs = this.worker.collectDetailedStats ? this.addSortMs : null;
    return packSpriteLayer(spec).sprite;
  }

  bindLut() {
    const lut = this.worker.assets.texLutSource;
    if (!lut) return;
    if (this.worker.entitiesBatch) this.worker.entitiesBatch.setLutSource(lut);
    if (this.worker.entitiesGlowBatch) this.worker.entitiesGlowBatch.setLutSource(lut);
    if (this.worker.gpuCasterBatch) this.worker.gpuCasterBatch.setLutSource(lut);
    for (let i = 0; i < this.worker.customLayers.list.length; i++) {
      const cl = this.worker.customLayers.list[i];
      if (cl.batch) cl.batch.setLutSource(lut);
      if (cl.fillBatch) cl.fillBatch.setLutSource(lut);
      if (cl.uvFillBatch) cl.uvFillBatch.setLutSource(lut);
    }
  }

  /**
   * W30: a private memory for a batch's arrays (`floats` of them), which copies from the render-queue memory fill by
   * memory.copy; null without that memory or without multi-memory (the batch keeps arrays of its own).
   */
  arena(floats) {
    return createPrivateArena(this.worker._renderQueueMemory, floats * 4 + 4096);
  }

  /**
   * DX-ONEPATH step 2: what makes a batch of `capacity` rows draw keyed against the entity batch's statics
   * (InstancedSpriteBatch's keyShare): `batch`, its options (the owner's statics helper, the clip table and its clock),
   * and `arena`, the batch's private memory for a keyed frame's streams. `keyBase`: the keyed table's slot
   * of its first keyless row (the layout's, a custom layer's own range); `tail`: its keyless rows at the end of the
   * entities' range and its poses the entity batch's (the glows: the same queue). Null where the entity batch draws no
   * keyed frames. `queueRows` (N-704): the rows of its queue, when its capacity counts a piece character's layers (the
   * glows' pass the entity batch's, their capacity too since N-713, so their pose block is the one they share).
   * @returns {{ batch: object, arena: object|null }|null}
   */
  followerOptions(capacity, keyBase, tail = false, queueRows = 0) {
    const owner = this.worker.entitiesBatch;
    if (!owner || !owner.keyed) return null;
    const n = Math.max(1, capacity | 0);
    const poses = tail;
    const clips = this.worker._animClipTable();
    return {
      batch: {
        split: true,
        statics: owner._statics,
        // DX-WORLD3D 1b: a follower with poses of its own (a custom layer's) lifts its rows as the owner does.
        heightScaleY: cameraHeightScaleY(this.worker.config),
        animClips: clips.source,
        animClock: clips.clock,
        decorationCopy: this.worker._decorationCopy().source,
        // N-563: a glow row never repeats its texture.
        repeatPrograms: tail ? null : this.worker._repeatPrograms,
        queueRows: queueRows | 0,
        keyShare: {
          owner,
          keyBase: keyBase | 0,
          tail,
          poses,
          // Pre-render packs the entities' keyed frames: no held words are kept, so a follower sends every marked row.
          sendAll: this.worker._packGpuSpritesOn !== PACK_GPU_SPRITES_PIXI,
          gbufFlags: owner.gbuf && SpriteRenderer.gbufFlags ? SpriteRenderer.gbufFlags : null,
          gbufSelf: owner.gbuf && ShadowCaster.selfShadow ? ShadowCaster.selfShadow : null,
        },
      },
      arena: this.arena(n * (SPLIT_ROW_FLOATS + GPU_INDEXED_SLOT_FLOATS)
        + (poses ? 0 : poseBlockFloats(n) * POSE_BLOCKS)),
    };
  }

  /**
   * The entities' batch (and its glow follower) for a queue of `queueRows` rows that expand into `instances` sprite
   * instances (E-678: a piece character's row into its layers; the batch's capacity). The painter's slot lists are rows,
   * and so is the glow follower's capacity (N-713: a glow row is one instance).
   */
  createEntities(queueRows, instances = queueRows) {
    const maxItems = Math.max(queueRows | 0, instances | 0);
    // DX-ONEPATH step 2: the batches made to share this one's keyed statics (followerOptions), made after it.
    this.followers = [];
    const painterWasm = this.worker._painterWasm;
    this.idxEntity = painterWasm ? painterSlotList(painterWasm, 'entity', queueRows) : new Uint32Array(queueRows);
    this.idxGlow = painterWasm ? painterSlotList(painterWasm, 'glow', queueRows) : new Uint32Array(queueRows);
    this.worker._painter = this.worker._ySort ? this.worker._newEntityPainter() : null;
    const gpuCaps = this.worker.gpuQueueBuffers && this.worker.gpuQueueBuffers[0] ? this.worker.gpuQueueBuffers[0].caps : null;
    // E-177: keyed frames where Pixi packs into the render-queue memory and the scene laid out their regions (on WebGPU
    // too since E-187: the scatter a compute pass).
    const keyed = this.worker._pixiKeyed !== null && this.worker._pixiInstanceRows !== null ? this.worker._pixiKeyed : null;
    // The page sized the table from its read of the GPU; the device this renderer drew with must hold it too.
    const keyedFit = keyed !== null ? keyedRowsDeviceError(this.worker._useWebGpu, keyed.keyRows, limitsOfRenderer(this.worker.pixiApp?.renderer, this.worker._useWebGpu)) : null;
    if (keyedFit !== null) throw new Error(keyedFit);
    const indexed = !!(gpuCaps && gpuCaps.indexedSprites) || keyed !== null;
    // DX-DEPTH (F5): an oblique camera with a maps page, faces or walls: each pixel's floor depth corrects the painter, on WebGL and
    // WebGPU (renderer.pixelDepth true or false forces it). WebGPU tests it in the canvas's depth, or the SCREEN passes'
    // frame's (_ensureTargetDepth).
    const wantDepth = this.worker.config?.renderer?.pixelDepth;
    const oblique = cameraFloorScaleY(this.worker.config) < 1 && cameraHeightScaleY(this.worker.config) > 0;
    // DX-FACEDEPTH: faces turn it on too, without a map sheet (an empty twin page: no frame has a window in it), and the
    // depth programs then read them: a face's plane depth, its innerZ in the ties, the opaque pass in two programs.
    const facesDepth = this.worker.lighting.faceDepthWanted();
    // OL-14: so do walls whose light is drawn under the canvas's size: the light's edges need the entities' depth.
    const wallsDepth = wallEdgesWanted(this.worker.config?.lighting);
    const pixelDepth = (this.worker.assets.atlasMapsSource !== null || facesDepth || wallsDepth)
      && (wantDepth === true || (wantDepth !== false && oblique))
      ? {
        maps: this.worker.assets.atlasMapsSource ?? this.worker.lighting.emptyMapsSource(),
        // E-378: a nearest atlas without mipmaps samples texels whole, so the edge pass can leave plain frames out.
        plainEdge: this.worker.atlasScaleMode === 'nearest' && this.worker.autoGenerateMipmaps !== true,
      }
      : null;
    // E-578: on WebGPU a canvas depth of 16 bits where the batch's rows fit and nothing needs its stencil or a floor place
    // in it (the GPU particles among the entities test one).
    const depth16 = opaqueCanvasDepth16({
      webgpu: this.worker._useWebGpu, rows: maxItems, lighting: this.worker.config?.lighting?.enabled === true,
      floorDepth: pixelDepth !== null || GpuParticles.sortsWithEntities(this.worker.config),
    });
    // DX-GBUF (plan §6.4): whether the batch takes each instance's G-buffer words (the G-buffer pass runs: faces, a sheet
    // with maps, a shadow map: gbufWanted, as pre-render decides it); N-719 item 2: their copy is in its arena.
    const gbuf = gbufWanted(this.worker.config, this.worker.assets.atlas);
    this.worker.entitiesBatch = new InstancedSpriteBatch({
      capacity: maxItems,
      label: 'entities-instanced',
      atlasSource: this.worker.assets.resolveAtlasSource(),
      lutSource: this.worker.assets.texLutSource,
      depthTest: false,
      depthMask: false,
      premultiplyAlpha: true,
      useWebGpu: this.worker._useWebGpu,
      shaders: this.worker._engineShaders,
      data: this.worker._pixiInstanceRows,
      gpuPack: this.worker._pixiGpuPack,
      // E-82b: the plain sprites in two streams, the statics uploaded when they change. E-513: a nearest atlas too (its
      // pixel snap is in the sprite vertex shaders: N-271, pixelSnap.js).
      split: true,
      // DX-WORLD3D 1b: a row raised by z px of height draws z times the camera's heightScaleY higher.
      heightScaleY: cameraHeightScaleY(this.worker.config),
      // E-162: with the queue's indexed frames, where their statics go: a texture through the
      // record texture helper (WebGL), or a storage buffer within the device's binding size (WebGPU), which a keyed
      // batch's compute pass scatters into (E-187). E-567: on WebGPU it also writes a by-row batch's pose columns.
      statics: !indexed
        ? null
        : this.worker._useWebGpu ? this.worker.gpuRecording.staticsGpu() : this.worker.gpuRecording.textureOps(),
      keyed,
      pixelDepth,
      depthFaces: facesDepth,
      // E-496: each frame's window in the twin page, for every program of the batch that reads it.
      mapsTable: this.worker.assets.mapsTableSourceOrEmpty(),
      // DX-GPUANIM phase 4: the clip table, for every program of the batch that reads the statics.
      animClips: indexed ? this.worker._animClipTable().source : null,
      animClock: indexed ? this.worker._animClipTable().clock : null,
      // E-203: the decorations' copy, which its by-row programs read a decoration row from.
      decorationCopy: keyed !== null ? this.worker._decorationCopy().source : null,
      repeatPrograms: this.worker._repeatPrograms,
      // E-500: whether some frame of that table has heights (after it, which builds the table).
      heightFrames: this.worker.assets.mapsTableHeights,
      // N-299: walls whose light is drawn under the canvas's size, where the entities write no depth (a flat view): they
      // mark the stencil in a draw of their own instead, for the light's edges (lightEdges.js).
      stencilMark: wallsDepth && pixelDepth === null,
      // N-482: with pixel depth and the light's edges (lighting.js lightEdgesOn, as it will decide it), the rows lit as the
      // floor mark the stencil as the floor's (pixelDepth.js FLOOR_MARK_BIAS), so the edges light them as the floor.
      floorMark: pixelDepth !== null && this.worker.config?.lighting?.enabled === true && this.worker.config.lighting.lightEdges !== false
        && (Number(this.worker.config.lighting.resolution) || 1) < 1,
      // DX-GBUF (plan §6.4): each instance's G-buffer words (gbufWord.js).
      gbuf,
      // E-448: the binary frames' solid pixels first, nearest first, with the canvas's depth (opaquePass.js), through the
      // record textures (the pass's pose texture) on WebGL; E-569: on WebGPU its programs read the batch's streams as
      // storage, within the device's binding size. The batch takes it where it can (no pixel depth, no G-buffer words).
      opaquePass: pixelDepth !== null
        ? null
        : this.worker._useWebGpu
          ? {
            maxStorageBytes: this.worker.pixiApp?.renderer?.gpu?.device?.limits?.maxStorageBufferBindingSize ?? WEBGPU_DEFAULT_STORAGE_BINDING,
            depthPast: depth16 ? OPAQUE_INNER_DEPTH16_PAST : OPAQUE_INNER_DEPTH_PAST,
          }
          : this.worker.gpuRecording.textureOps(),
      // N-719: where its kernel takes the frames' tables (the render-queue memory's, sized by the atlas).
      opaqueTables: this.worker._pixiOpaqueTables,
      // N-704: its poses and keyed updates by queue row (an instance fetches its row's pose; a row's statics go once).
      queueRows,
      // W30: room for every copy it takes out of the render-queue memory (batchArenaFloats).
      arena: this.arena(batchArenaFloats(maxItems, keyed, indexed, queueRows, gbuf)),
    });
    // N-472: the opaque pass pays by this GPU's costs.
    this.worker.entitiesBatch.opaque.setKept(opaqueFragmentsKept(this.worker._gpuClass, this.worker._gpuVendor));
    if (depth16 && this.worker.entitiesBatch.opaque.on) this.worker._canvasDepth16();
    this.worker.spriteMesh = this.worker.entitiesBatch.mesh;
    // DX-ONEPATH step 2: the piece clips the table took as the batch's options made it, told now that the batch is here,
    // and with shadows (their casters' batch made before this one) the keyed caster rows the maps draw.
    this.worker._tellPieceClips();
    if (this.worker.shadowsEnabled) this.worker.shadowMaps.registerKeyedCasters();

    if (!this.worker._lightGlowAdd) {
      this.worker.entitiesGlowBatch = null;
      this.worker.spriteGlowMesh = null;
      if (this.worker.assets.atlas !== null) this.worker.rebuildInstancedTextureLut();
      debugWorkerLog(`PIXI WORKER: ENTITIES instanced batch ready (capacity ${maxItems}, one blend)`);
      return;
    }

    // DX-ONEPATH step 2: the glow rows draw keyed against the entities' statics, by the entities' queue rows and poses
    // (followerOptions: their keyless slots at the end of the entities' range), in either pack mode (pre-render pack
    // mode: the glow rows pre-render listed, every row sent). Step 3: only so (the plain upload went), into the glow rows
    // the scene lays out wherever the halos are added (sceneSharedBuffers.js pixiGlowRows). N-713: a queue row each, its
    // instances, its streams and its arena (a glow row is one instance: the tail expands no pieces, and the glows' lists
    // hold some of the queue's rows), not the entity batch's instances.
    const glowKeyed = this.worker._pixiGlowRows !== null ? this.followerOptions(queueRows, 0, true, queueRows) : null;
    if (glowKeyed === null) {
      throw new Error('[PIXI WORKER] the added halos draw keyed against the entities batch\'s statics, and '
        + (this.worker._pixiGlowRows === null ? 'the render-queue memory has no glow rows' : 'the entities batch draws no keyed frames')
        + ': an engine bug, report it.');
    }
    this.worker.entitiesGlowBatch = new InstancedSpriteBatch({
      capacity: queueRows,
      label: 'entities-glow-instanced',
      atlasSource: this.worker.assets.resolveAtlasSource(),
      lutSource: this.worker.assets.texLutSource,
      depthTest: false,
      depthMask: false,
      premultiplyAlpha: false,
      blendMode: 'add',
      useWebGpu: this.worker._useWebGpu,
      shaders: this.worker._engineShaders,
      // Its keyed pack runs through gpuPack.wasm into its rows of the memory.
      data: this.worker._pixiGlowRows,
      gpuPack: this.worker._pixiGpuPack,
      arena: glowKeyed.arena,
      ...glowKeyed.batch,
    });
    this.followers.push(this.worker.entitiesGlowBatch);
    this.worker.spriteGlowMesh = this.worker.entitiesGlowBatch.mesh;

    if (this.worker.assets.atlas !== null) this.worker.rebuildInstancedTextureLut();
    debugWorkerLog(`PIXI WORKER: ENTITIES instanced batch ready (capacity ${maxItems}, one blend + glow ADD)`);
  }

  /**
   * The sprite batches let go of (their streams, statics and poses on the GPU), while the renderer that made them is
   * there: the custom layers', the glows', then the entities' (whose statics and poses the others read).
   */
  destroy() {
    const layers = this.worker.customLayers.list;
    for (let i = 0; i < layers.length; i++) {
      if (layers[i].batch !== null) layers[i].batch.destroy();
    }
    if (this.worker.entitiesGlowBatch !== null) this.worker.entitiesGlowBatch.destroy();
    if (this.worker.entitiesBatch !== null) this.worker.entitiesBatch.destroy();
  }
}
