/**
 * F2: the renderer's side of the keyed frame protocol with pre-render, moved out of pixiWorker.js as it was. Each frame
 * (updateSpritesFromRenderQueue) reads pre-render's GPU queue header and commits the entities' batch from it: a keyed
 * frame uploaded as it is (commitPreRenderKeyed: the batch's commitKeyed holds a frame it cannot draw and asks for an
 * all-marked one), a declined one held (keyedFrameDeclined), an empty one moved on, any other refused and said once
 * (refusePackedFrame, uncommittedFrameReason); the glows pack the rows pre-render listed (uploadListedGlow); in Pixi pack
 * mode Pixi packs the queue itself (packSpriteLayer) and writes the G-buffer words (commitPixiGbuf). The batches and
 * the queue stay the worker's fields; what this class reads of the worker goes through `w`, the worker.
 */

import { ShadowCaster } from '../../components/shadowCaster.js';
import { SpriteRenderer } from '../../components/spriteRenderer.js';
import { Layer } from '../../core/layer.js';
import { cameraHeightScaleY } from '../../util/cameraView.js';
import { writeGbufWords } from '../gbufWord.js';
import {
  GPU_FLAG_GBUF, GPU_FLAG_GBUF_BY_ROOT, GPU_FLAG_GBUF_STATICS, GPU_FLAG_KEYED, GPU_FLAG_KEYED_DECLINED, GPU_FLAG_SORTED,
  GPU_HDR_FLAGS, GPU_HDR_GLOW, GPU_HDR_IXUP, GPU_HDR_IXUP_TEX, GPU_HDR_SPRITE, GPU_HDR_VERSION, GPU_QUEUE_VERSION,
} from '../gpuQueueLayout.js';
import { BATCH_SPACE } from '../instancedSpriteBatch.js';
import { packSpriteLayer } from '../packSpriteLayer.js';
import { PACK_GPU_SPRITES_PIXI, SORT_SPRITES_NONE } from '../rendererBackend.js';
import { layerIsVisible } from './layerHelpers.js';

export class PixiKeyedFrames {
  /** @param {object} worker the PixiRenderer that owns this (its batches, queue, config and layers) */
  constructor(worker) {
    this.worker = worker;
    // refusePackedFrame said its reason.
    this._refusedFrameWarned = false;
  }

  /**
   * DX-ONEPATH step 2: pre-render pack mode's glows, keyed: the glow batch (a follower of the entity batch) packs the
   * `count` queue rows pre-render listed in `rows` (its glow split, in draw order), as Pixi's own pack hands it its list.
   */
  uploadListedGlow(rows, count) {
    const w = this.worker;
    const q = w._entityUploadQ;
    w._bindRenderQueueTo(q, w.renderQueueCount[0]);
    const opts = w._entityUploadOpts;
    w._resetSpriteUploadOpts(opts);
    opts.space = BATCH_SPACE.WORLD;
    opts.depthDenom = w.renderQueueMaxItems;
    opts.worldHeight = w.config?.worldHeight || 10000;
    opts.type = w.renderQueueType;
    opts.zoom = 1;
    opts.cameraX = 0;
    opts.cameraY = 0;
    opts.resolution = 1;
    opts.indices = rows;
    opts.indexCount = count | 0;
    const batch = w.entitiesGlowBatch;
    batch.keyedFrame = w.lastReadFrame;
    batch.keyedBuffer = (w.lastReadFrame - 1) & 1;
    return batch.upload(q, opts);
  }

  /**
   * DX-ONEPATH step 1(c): a keyed frame pre-render packed into the GPU queue buffer `gpu` (preRender.packGpuSprites
   * 'preRender'), its `count` instances uploaded as they are (InstancedSpriteBatch.commitKeyed): the batch takes the queue
   * frame and buffer its marks count from and the queue's poses for its rows.
   */
  commitPreRenderKeyed(batch, gpu, count) {
    const w = this.worker;
    const q = w._entityUploadQ;
    w._bindRenderQueueTo(q, w.renderQueueCount[0]);
    batch.keyedFrame = w.lastReadFrame;
    batch.keyedBuffer = (w.lastReadFrame - 1) & 1;
    w._prepareDecorations(batch, Layer.entitiesId, w._painter !== null);
    return batch.commitKeyed(q, gpu, count, gpu.header[GPU_HDR_IXUP] | 0, gpu.header[GPU_HDR_IXUP_TEX] | 0,
      w.renderQueueMaxItems);
  }

  /**
   * Upload main render queue SoA into ENTITIES (one blend, CPU Y-order when
   * ySort) + glow (add). Decorations, bullets, adobe pieces, and
   * liquid share the entity list — same painter as a custom sprite layer.
   * Type 3 = light glow (_lightGlow) — separate ADD batch avoids gray halos.
   */
  updateSpritesFromRenderQueue() {
    const w = this.worker;
    if (!w.renderQueueEnabled || !w.entitiesBatch) return;
    // DX-DEPTH: the floor span this frame's view covers, for the entities' floor depth.
    w.entitiesBatch.setPixelDepthTerms(
      w._groundScaleY || 1,
      cameraHeightScaleY(w.config),
      w._renderCameraY || 0,
      w.canvasHeight / (w._renderZoom || 1),
    );
    const entitiesShown = layerIsVisible(Layer.entitiesId);
    if (!entitiesShown) {
      w.entitiesBatch.hide();
      w.visibleEntityCount = 0;
      const glowId = Layer.get('lightGlows')?.id;
      const glowOn = w._lightGlowAdd && layerIsVisible(glowId);
      if (!glowOn) {
        if (w.entitiesGlowBatch) w.entitiesGlowBatch.mesh.visible = false;
        return;
      }
    }

    // N-76. A frame with no new queue (before the first one, or a resume redrawing the last) reads its buffer outside
    // the consume/release handshake, while pre-render may be writing it: a frame whose header already reads complete
    // would be committed with two frames' rows. The batches keep what they last committed (nothing before the first
    // frame). Without a sync there is no handshake, and every frame reads the queue.
    if (w._newQueueThisFrame === 0 && w.renderQueueSync) {
      if (w.lastReadFrame <= 0) {
        w.entitiesBatch.hide();
        if (w.entitiesGlowBatch) w.entitiesGlowBatch.mesh.visible = false;
        w.visibleEntityCount = 0;
      }
      return;
    }

    // E-448: the opaque pass needs the canvas's depth: not through a SCREEN layer (the stage's target there has no depth
    // on WebGL).
    // E-502: nor on Intel's integrated or tile-based GPUs, unless debug.opaquePass forces it (_opaqueOn, set at GL init).
    // DBG-3: nor while the layer fades: the pass draws solid pixels with blending off, so a layer alpha under 1 left them
    // opaque (only the soft edges faded) until 0, where Pixi skips the container. The batch then blends every pixel.
    const root = w._entitiesRoot;
    w.entitiesBatch.opaque.setAllowed(
      w._opaqueOn && !w.screenLayers.shown() && (root === null || root.alpha >= 1),
    );
    // And it draws when its rows cover enough of the canvas at the camera's zoom to pay for their second vertex pass.
    w.entitiesBatch.opaque.setView(w._renderZoom || 1, w.canvasWidth * w.canvasHeight);

    const gpu = w._gpuQueueRead;
    const packedN = gpu && gpu.header ? (gpu.header[GPU_HDR_SPRITE] | 0) : 0;
    const soaN = w.renderQueueCount ? (w.renderQueueCount[0] | 0) : 0;
    const packedFlags = gpu && gpu.header ? (gpu.header[GPU_HDR_FLAGS] | 0) : 0;
    // An order only where the pipeline keeps one (with Y-sort off nobody sorts: this frame's own pack would not
    // either), so pre-render's unsorted rows are the frame's rows.
    const needOrder = w._sortSpritesOn !== SORT_SPRITES_NONE && (w._entityYSort() || SpriteRenderer.zIndexUsers() > 0);
    const packedOk = !!(
      gpu &&
      gpu.header &&
      (gpu.header[GPU_HDR_VERSION] | 0) === GPU_QUEUE_VERSION &&
      // Pre-render packed nothing of a queue with rows (a frame of glow rows only packs them all as glows), unless its
      // keyed pack declined the frame (DX-ONEPATH step 3: the keyed batch keeps the frame before).
      !(packedN === 0 && (gpu.header[GPU_HDR_GLOW] | 0) === 0 && soaN > 0 && (packedFlags & GPU_FLAG_KEYED_DECLINED) === 0) &&
      (!needOrder || (packedFlags & GPU_FLAG_SORTED)) &&
      ((packedFlags & (GPU_FLAG_KEYED | GPU_FLAG_KEYED_DECLINED)) === 0 || w.entitiesBatch.keyed) &&
      w._packGpuSpritesOn !== PACK_GPU_SPRITES_PIXI
    );
    if (packedOk) {
      w._syncEntityOrder();
      if (layerIsVisible(Layer.entitiesId)) {
        const batch = w.entitiesBatch;
        if (packedFlags & GPU_FLAG_KEYED) {
          // DX-ONEPATH step 1(c): a keyed frame pre-render packed: uploaded as it is (no pack here).
          w.visibleEntityCount = this.commitPreRenderKeyed(batch, gpu, packedN);
        } else if (packedFlags & GPU_FLAG_KEYED_DECLINED) {
          // DX-ONEPATH step 3: pre-render's keyed pack declined the frame: the frame before stays, an all-marked one asked.
          w.visibleEntityCount = batch.keyedFrameDeclined();
        } else if (packedN === 0 && w._decoDraw !== null) {
          // E-203: no sprite rows, maybe decorations in view: a keyed frame of them alone.
          w.visibleEntityCount = this.commitPreRenderKeyed(batch, gpu, 0);
        } else if (packedN === 0) {
          // No sprite rows: pre-render's pack wrote none. Nothing to draw; N-500: the keyed header's DRAWN still moves on
          // to this queue frame (the custom layers' marks count from it).
          batch.keyedFrame = w.lastReadFrame;
          batch.keyedBuffer = (w.lastReadFrame - 1) & 1;
          batch.keyedEmptyFrame();
          batch.hide();
          w.visibleEntityCount = 0;
        } else {
          // DX-ONEPATH step 3: pre-render packs keyed frames only.
          w.visibleEntityCount = this.refusePackedFrame('sprite rows that are not a keyed frame');
        }
      } else {
        w.entitiesBatch.hide();
        w.visibleEntityCount = 0;
      }
      // DX-GBUF: the instances' words pre-render wrote with the frame (none: lit as they always were). DX-ONEPATH step
      // 1(c): a keyed frame's in the slots' statics (GPU_FLAG_GBUF_STATICS), as Pixi's own keyed pack puts them; a keyed
      // frame kept from before keeps its words.
      if (w.entitiesBatch.gbuf && w.visibleEntityCount > 0
        && (packedFlags & GPU_FLAG_KEYED) !== 0 && w.entitiesBatch.pieceFrameRows >= 0) {
        if ((packedFlags & (GPU_FLAG_KEYED | GPU_FLAG_GBUF_STATICS)) === (GPU_FLAG_KEYED | GPU_FLAG_GBUF_STATICS)) {
          w.entitiesBatch.commitGbufFromStatics(w.visibleEntityCount);
        } else {
          const words = (packedFlags & GPU_FLAG_GBUF) !== 0 ? gpu.spriteGbuf : null;
          // N-719 item 2: a frame that expanded piece roots has a drawn root's words, the roots in draw order: each instance
          // takes its root's. Any other has an instance's, copied as they are.
          if ((packedFlags & GPU_FLAG_GBUF_BY_ROOT) !== 0) w.entitiesBatch.commitGbufByRoot(words, w.visibleEntityCount);
          else w.entitiesBatch.commitGbuf(words, w.visibleEntityCount);
        }
      }
      const glowId = Layer.get('lightGlows')?.id;
      const glowOn = w._lightGlowAdd && layerIsVisible(glowId);
      if (w.entitiesGlowBatch) {
        if (glowOn) {
          // DX-ONEPATH step 3: the glow batch is a keyed follower: it packs the glow rows pre-render listed.
          this.uploadListedGlow(gpu.glowU32, gpu.header[GPU_HDR_GLOW] | 0);
        } else {
          w.entitiesGlowBatch.mesh.visible = false;
        }
      }
      return;
    }

    // In pre-render pack mode pre-render packs every frame (close-out group B: Pixi has no rows of its own there), so
    // a frame its GPU queue does not describe is one refusePackedFrame handles; with no rows nothing is lost.
    if (w._packGpuSpritesOn !== PACK_GPU_SPRITES_PIXI) {
      const warn = soaN > 0 && w._newQueueThisFrame !== 0 && !this._refusedFrameWarned;
      w.visibleEntityCount = this.refusePackedFrame(warn
        ? `${soaN} rows that its GPU queue frame does not describe (${this.uncommittedFrameReason(gpu, packedN, packedFlags, needOrder)})`
        : null);
      if (w.entitiesGlowBatch) w.entitiesGlowBatch.mesh.visible = false;
      return;
    }

    const count = w.renderQueueCount[0];
    const q = w._entityUploadQ;
    w._bindRenderQueueTo(q, count);

    w._syncEntityOrder();
    const opts = w._entityUploadOpts;
    w._resetSpriteUploadOpts(opts);
    opts.space = BATCH_SPACE.WORLD;
    opts.depthDenom = w.renderQueueMaxItems;
    opts.worldHeight = w.config?.worldHeight || 10000;
    opts.type = w.renderQueueType;
    opts.zoom = 1;
    opts.cameraX = 0;
    opts.cameraY = 0;
    opts.resolution = 1;

    const typeArr = w.renderQueueType;
    const batches = w.layerBatches;
    const idxE = batches.idxEntity;
    const idxG = batches.idxGlow;
    const splitGlow = !!(w._lightGlowAdd && typeArr && idxE && (w._painter || w.lightingEnabled));
    const glowBatch = splitGlow
      ? w.entitiesGlowBatch
      : (w._lightGlowAdd && w.lightingEnabled ? w.entitiesGlowBatch : null);
    batches.bindPackWriters();
    batches.packQ = q;
    batches.packGlowBatch = glowBatch;
    const spec = batches.entityPack;
    spec.count = count;
    spec.type = typeArr;
    spec.opts = opts;
    spec.splitGlow = splitGlow;
    spec.idxEntity = idxE;
    spec.idxGlow = idxG;
    spec.painter = w._painter;
    spec.keysU32 = w._sortKeyU32;
    spec.dense = !splitGlow;
    spec.writeEmptyGlow = !!(splitGlow && w.entitiesGlowBatch);
    spec.glowIncludeType = !splitGlow && glowBatch ? 3 : -1;
    spec.addSortMs = w.collectDetailedStats ? batches.addSortMs : null;
    spec.writeGlow = glowBatch ? batches.writeEntityGlow : null;
    const packed = packSpriteLayer(spec);
    w.visibleEntityCount = packed.sprite;
    if (w.entitiesBatch.gbuf && packed.sprite > 0) this.commitPixiGbuf(packed.spriteIndices, packed.sprite);
    if (!splitGlow && !glowBatch && w.spriteGlowMesh) w.spriteGlowMesh.visible = false;
    // DBG-1: entities hidden with their glows shown come here for the glows: the pack wrote (and showed) the entities too.
    if (!entitiesShown) {
      w.entitiesBatch.hide();
      w.visibleEntityCount = 0;
    }
  }

  /**
   * DX-GBUF: the G-buffer words of the `count` instances Pixi just packed (`order`: their queue rows, null: row k), from
   * the queue's key column (a sprite row's entity, which the keyed emit writes; every scene with sprites keys its frames),
   * SpriteRenderer.gbufFlags and ShadowCaster.selfShadow, with zIndex bands when the painter ordered them. E-387: a
   * frame drawn keyed has them from its pack (the columns _writeEntitySprites hands the batch); the others, here.
   */
  commitPixiGbuf(order, count) {
    const w = this.worker;
    const batch = w.entitiesBatch;
    // E-455 step 3: a keyed frame whose pack put the words in the slots' statics: the instances carry the mark alone.
    if (batch.gbufInStatics) {
      batch.commitGbufFromStatics(count);
      return;
    }
    if (batch.gbufPacked) {
      batch.commitGbuf(batch.packedGbuf, count);
      return;
    }
    const flags = SpriteRenderer.gbufFlags;
    const keys = w.renderQueueKey;
    if (!flags || !keys || keys.length === 0) {
      batch.commitGbuf(null, count);
      return;
    }
    const n = count < batch.capacity ? count : batch.capacity;
    const sorted = w._painter !== null && SpriteRenderer.zIndexUsers() > 0;
    writeGbufWords(
      batch.gbufData, n, order || null, keys, flags.length, flags, ShadowCaster.selfShadow || null,
      sorted ? SpriteRenderer.zIndex : null,
    );
    batch.commitGbuf(batch.gbufData, n);
  }

  /** Which of updateSpritesFromRenderQueue's packedOk terms a GPU queue frame failed, in words. */
  uncommittedFrameReason(gpu, packedN, packedFlags, needOrder) {
    if (!gpu || !gpu.header) return 'no GPU queue';
    const version = gpu.header[GPU_HDR_VERSION] | 0;
    if (version !== GPU_QUEUE_VERSION) return `GPU queue version ${version}, not ${GPU_QUEUE_VERSION}`;
    if (packedN === 0 && (gpu.header[GPU_HDR_GLOW] | 0) === 0) return 'pre-render packed none of them';
    if (needOrder && !(packedFlags & GPU_FLAG_SORTED)) return 'they need an order and pre-render did not sort them';
    return 'a keyed frame for an entity batch that is not keyed';
  }

  /**
   * A frame of pre-render's GPU queue Pixi cannot commit: drawn empty, `reason` said once (null: no rows were lost).
   * Frames read outside the consume/release handshake never get here (N-76, updateSpritesFromRenderQueue).
   * @returns {number} the entities drawn
   */
  refusePackedFrame(reason) {
    const w = this.worker;
    if (reason !== null && w._newQueueThisFrame !== 0 && !this._refusedFrameWarned) {
      this._refusedFrameWarned = true;
      console.error(`[PIXI WORKER] ${reason}: the entities are not drawn this frame`);
    }
    if (w.entitiesBatch) w.entitiesBatch.hide();
    return 0;
  }
}
