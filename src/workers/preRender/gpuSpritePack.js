/**
 * F11 (N-256's PW-12): pre-render's pack of the main queue's sprites into the GPU queue (gpuPack.wasm, its keyed frames,
 * the painter's order and the sprites' G-buffer words), moved out of preRenderWorker.js as it was. The worker binds it
 * in initialize (bind, with the GPU queue) and runs it once a frame (pack, after the queues are built).
 *
 * What it reads of the worker (the main queue's columns, the frame's counts and timers, the sprite pipeline and the keyed
 * frames' settings) goes through `this.worker`.
 */

import { DecorationComponent as DecorationComponentImport } from '../../components/decorationComponent.js';
import { SpriteRenderer as SpriteRendererImport } from '../../components/spriteRenderer.js';
import { ShadowCaster as ShadowCasterImport } from '../../components/shadowCaster.js';
import { PACK_GPU_SPRITES_PRERENDER, SORT_SPRITES_PRERENDER } from '../../render/rendererBackend.js';
import { packKeyedAllByRowWasm } from '../../render/gpuPackClient.js';
import { createWasmPainterState, painterSlotList } from '../../render/painterRadixClient.js';
import {
    GPU_SPACE_WORLD,
    GPU_FLAG_SORTED,
    GPU_FLAG_GBUF,
    GPU_FLAG_KEYED,
    GPU_FLAG_KEYED_DECLINED,
    GPU_FLAG_GBUF_STATICS,
    GPU_FLAG_GBUF_BY_ROOT,
    clearGpuQueueHeader,
    writeGpuQueueHeader,
    makePackContext,
} from '../../render/gpuQueueLayout.js';
import { packSpriteLayer } from '../../render/packSpriteLayer.js';

// Hot code reads these as module consts, not imports (HOW_WE_MEASURE, "Imports in hot code").
const DecorationComponent = DecorationComponentImport;
const SpriteRenderer = SpriteRendererImport;
const ShadowCaster = ShadowCasterImport;

// Placeholders for columns until a frame binds the real ones.
const EMPTY_F32 = new Float32Array(0);
const EMPTY_U8 = new Uint8Array(0);
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_I16 = new Int16Array(0);

/** The GPU queue's sprites, packed by pre-render, for one pre-render worker. */
export class GpuSpritePack {
    /** @param {object} worker the PreRenderWorker that owns this (its queue columns, counts, timers and settings) */
    constructor(worker) {
        this.worker = worker;
        /** The instanced-row pack kernel (E-76 W9), bound when the queues live in the render-queue memory. */
        this._gpuPackWasm = null;
        // DX-ONEPATH step 3: a keyed frame the kernel declined (_writePackedSprites): no rows, said once.
        this._packKeyedDeclined = false;
        this._keyedDeclineWarned = false;
        /** The main queue's painter state (painterRadixClient's wasmPainterState), when pre-render sorts it. */
        this._gpuPainter = null;
        /** The painter sort kernel (W10) on pre-render's painter regions of the render-queue memory, when laid out. */
        this._gpuPainterWasm = null;
        /** The painter's slot lists (the entities' and the glows'), regions of its state or arrays of the queue's length. */
        this._gpuIdxEntity = EMPTY_U32;
        this._gpuIdxGlow = EMPTY_U32;
        // DX-GBUF (plan §6.4): the sprite rows' G-buffer words go with the GPU queue (gbufWord.js): a lit scene whose Pixi
        // worker runs the G-buffer pass (faces, a sheet with maps, a shadow map). The worker sets it in initialize.
        this.gbufOn = false;
        /**
         * DX-ONEPATH step 1(c): pre-render runs the keyed pack (preRender.packGpuSprites 'preRender' with keyed frames,
         * the GPU queue's caps.keyedPack), with these terms (gpuPackClient.packKeyedAllByRowWasm's `keyed`, made in
         * bind); whether this frame's sprites went keyed, their updates and texture updates, and where their G-buffer
         * words went (the instances', or the slots' statics); whether the frame's sprites go in the painter's order (the
         * words' zIndex bands), and whether a piece root left out was warned.
         */
        this._keyedPackOn = false;
        this._keyedPackSpec = null;
        this._packKeyedUsed = false;
        this._packKeyedUpdates = 0;
        this._packKeyedTexUpdates = 0;
        this._packKeyedGbuf = false;
        this._packKeyedGbufStatics = false;
        // N-719 item 2: the words the pack wrote are a drawn piece root's (it expanded pieces: GPU_FLAG_GBUF_BY_ROOT).
        this._packKeyedGbufByRoot = false;
        this._packOrdered = false;
        this._keyedPiecesDroppedWarned = false;
        // The pack's context and options, reused every frame.
        this._gpuPackCtx = {};
        this._gpuPackOpts = {};
        this._gpuSoa = null;
        this._gpuBoundViews = null;
        this._gpuCounts = null;
        this._gpuSpritesResult = null;
        // GPU pack writers, bound on the first packed frame.
        this._gpuPackSpec = null;
        this._addPackSortMs = null;
        this._writePackedSprites = null;
        this._writePackedGlow = null;
        this._packDst = null;
        this._packQ = null;
    }

    /**
     * The pack of a scene with a GPU queue (`caps`), from initialize: the painter sort kernel and its slot lists (W10,
     * bound with the emit; null without the painter), the pack kernel (E-76 W9), and the keyed pack's terms.
     */
    bind(caps, maxItems, painterOn, painterBound, packBound, renderQueueMemory, layout) {
        const w = this.worker;
        // W10: the painter sort is painterRadix.wasm on pre-render's painter state, next to the keys it
        // writes, when pre-render sorts (the scene lays the state out then); the slot lists it sorts are
        // regions there too. Bound above with the emit.
        this._gpuPainterWasm = painterBound;
        if (!painterOn && w._ySort && w._sortSprites === SORT_SPRITES_PRERENDER
            && w._packGpuSpritesOn === PACK_GPU_SPRITES_PRERENDER) {
            console.error('[PRE_RENDER] pre-render sorts the sprites (preRender.sortSprites), but the render-queue '
                + 'memory has no painter state for it: they are drawn unsorted');
        }
        const painterWasm = this._gpuPainterWasm;
        this._gpuIdxEntity = painterWasm ? painterSlotList(painterWasm, 'entity', maxItems) : new Uint32Array(maxItems);
        this._gpuIdxGlow = painterWasm ? painterSlotList(painterWasm, 'glow', maxItems) : new Uint32Array(maxItems);
        this._gpuPackCtx = {};
        this._gpuPackOpts = {};
        // E-76 W9: the pack is gpuPack.wasm, on the render-queue memory where both queues live (the scene
        // makes the memory, or does not start).
        if (!renderQueueMemory || !layout) {
            throw new Error('[PRE_RENDER] the GPU queue has no render-queue memory: gpuPack.wasm has nothing to pack');
        }
        this._gpuPackWasm = packBound;
        // DX-ONEPATH step 1(c), step 3: where pre-render packs the sprites it packs keyed frames, and only those (a
        // frame the kernel declines goes with no rows: _writePackedSprites).
        this._keyedPackOn = !!caps.keyedPack && w._keyedFrames && w._packGpuSpritesOn === PACK_GPU_SPRITES_PRERENDER
            && (layout.pixiKeyMarksByte ?? -1) > 0;
        this._keyedPackSpec = this._keyedPackOn
            ? {
                keyBase: layout.pixiKeyBase | 0,
                // DX-GPUANIM phase 4: the keys whose rows may carry an animation record: the entities'.
                recordKeys: layout.emit ? layout.emit.entities | 0 : 0,
                // The frame's queue buffer's lists (_packSpritesKeyed).
                updatesByte: 0,
                texUpdatesByte: 0,
                updates: 0,
                texUpdates: 0,
                // The pack's marks: Pixi's region, which Pixi's own pack (not run in this mode) would use.
                marksByte: layout.pixiKeyMarksByte | 0,
                markRows: layout.indexCap | 0,
                gbufOut: EMPTY_F32,
                gbufFlags: EMPTY_U8,
                gbufSelf: EMPTY_U8,
                gbufZ: EMPTY_I16,
                gbufOwner: EMPTY_U32,
                gbufStatics: true,
                gbufWritten: false,
                gbufInStatics: false,
                gbufChanged: true,
                indexByte: 0,
                pieces: false,
                piecesDropped: false,
                streamChanged: true,
                keyMin: 0,
                keyMax: 0,
                over: 0,
            }
            : null;
        if (w._packGpuSpritesOn === PACK_GPU_SPRITES_PRERENDER && !this._keyedPackOn) {
            throw new Error('[PRE_RENDER] preRender.packGpuSprites \'preRender\' packs keyed frames, and this scene\'s '
                + 'render-queue memory has no keyed regions (the keyed header and marks).');
        }
        this._gpuCounts = { sprite: 0, glow: 0, flags: 0, ixUpdates: -1, ixTexUpdates: 0 };
        this._gpuPainter = w._ySort && this._gpuPainterWasm ? createWasmPainterState(this._gpuPainterWasm) : null;
    }

    _gpuSoAFromViews(views) {
        if (!views) return this._gpuSoAFromBound();
        if (!this._gpuSoa) this._gpuSoa = {};
        const q = this._gpuSoa;
        q.count = views.count ? (views.count[0] | 0) : 0;
        q.x = views.x;
        q.y = views.y;
        q.scaleX = views.scaleX;
        q.scaleY = views.scaleY;
        q.rotC = views.rotC;
        q.rotS = views.rotS;
        // DX-WORLD3D 1b: the rows' heights (every gpuPack kernel's column table has it).
        q.z = views.z;
        q.alpha = views.alpha;
        q.tint = views.tint;
        q.textureId = views.textureId;
        q.anchorX = views.anchorX;
        q.anchorY = views.anchorY;
        q.repeatX = views.repeatX;
        q.repeatY = views.repeatY;
        q.tileMulX = views.tileMulX;
        q.tileMulY = views.tileMulY;
        q.tileOffsetU = views.tileOffsetU;
        q.tileOffsetV = views.tileOffsetV;
        q.sortKey = views.sortKey;
        q.sortKeyU32 = views.sortKeyU32;
        q.shadowH = views.shadowH;
        q.shadowOffX = views.shadowOffX;
        q.shadowOffY = views.shadowOffY;
        q.type = views.type;
        // E-191 step 2: the main queue's keys (the keyed caster rows read them), undefined for a queue without.
        q.key = views.key;
        // DX-GPUANIM phase 4: and its animation records (a record row's caster row takes its own frame).
        q.animStart = views.animStart;
        q.animWord = views.animWord;
        // DX-GPUANIM phase 6 step 7: and its piece roots' layers (the keyed caster scan reads a GPU root's).
        q.pieces = views.pieces;
        return q;
    }

    _gpuSoAFromBound() {
        const w = this.worker;
        const v = this._gpuBoundViews || (this._gpuBoundViews = {});
        v.count = w.renderQueueCount;
        v.x = w.renderQueueX;
        v.y = w.renderQueueY;
        v.scaleX = w.renderQueueScaleX;
        v.scaleY = w.renderQueueScaleY;
        v.rotC = w.renderQueueRotC;
        v.rotS = w.renderQueueRotS;
        v.z = w.renderQueueZ;
        v.alpha = w.renderQueueAlpha;
        v.tint = w.renderQueueTint;
        v.textureId = w.renderQueueTextureId;
        v.anchorX = w.renderQueueAnchorX;
        v.anchorY = w.renderQueueAnchorY;
        v.repeatX = w.renderQueueRepeatX;
        v.repeatY = w.renderQueueRepeatY;
        v.tileMulX = w.renderQueueTileMulX;
        v.tileMulY = w.renderQueueTileMulY;
        v.tileOffsetU = w.renderQueueTileOffsetU;
        v.tileOffsetV = w.renderQueueTileOffsetV;
        v.sortKey = w.renderQueueSortKey;
        v.sortKeyU32 = w.renderQueueSortKeyU32;
        v.shadowH = w.renderQueueShadowH;
        v.shadowOffX = w.renderQueueShadowOffX;
        v.shadowOffY = w.renderQueueShadowOffY;
        v.type = w.renderQueueType;
        v.key = w.renderQueueKey;
        v.animStart = w.renderQueueAnimStart;
        v.animWord = w.renderQueueAnimWord;
        v.pieces = w.renderQueuePieces;
        return this._gpuSoAFromViews(v);
    }

    _resetGpuPackOpts(opts) {
        const w = this.worker;
        opts.includeType = -1;
        opts.excludeType0 = -1;
        opts.excludeType1 = -1;
        opts.indices = null;
        opts.indexCount = 0;
        opts.sortKey = null;
        opts.space = GPU_SPACE_WORLD;
        opts.zoom = 1;
        opts.cameraX = 0;
        opts.cameraY = 0;
        opts.resolution = 1;
        opts.depthDenom = w.renderQueueMaxItems;
        opts.worldHeight = w.config.worldHeight || 10000;
        opts.type = w.renderQueueType;
        opts.sortKey = null;
    }

    _allowGpuPainter() {
        const w = this.worker;
        return w._packGpuSpritesOn === PACK_GPU_SPRITES_PRERENDER
            && w._sortSprites === SORT_SPRITES_PRERENDER;
    }

    _bindGpuPackWriters() {
        if (this._gpuPackSpec) return;
        const w = this.worker;
        this._addPackSortMs = (ms) => { w.sortTimeThisFrame += ms; };
        this._writePackedSprites = (opts) => {
            const q = this._packQ;
            const dst = this._packDst;
            const cap = w.gpuQueueCaps.maxSprites;
            const ctx = makePackContext(q, opts, cap, this._gpuPackCtx);
            let n = 0;
            if (ctx) {
                n = this._packSpritesKeyed(q, ctx, dst, cap);
                if (n < 0) {
                    // DX-ONEPATH step 3: no scene loaded right reaches this (its regions are laid out for its queue):
                    // no rows, and Pixi's keyed batch keeps the frame before (GPU_FLAG_KEYED_DECLINED).
                    this._packKeyedDeclined = true;
                    if (!this._keyedDeclineWarned) {
                        this._keyedDeclineWarned = true;
                        console.error(`[PRE_RENDER] gpuPack.wasm declined a keyed frame of ${ctx.scanCount | 0} rows (queue `
                            + `${q.count | 0} rows, capacity ${cap}): the frame before stays on screen until a frame packs`);
                    }
                    n = 0;
                }
            }
            return n;
        };
        this._writePackedGlow = (opts) => {
            // DX-ONEPATH step 2: Pixi's glow batch draws keyed (a follower of the entity batch, by queue row): the glow
            // region holds the glow rows' queue rows (the split's list, in draw order). Nothing reads 15-float glow rows
            // (DX-ONEPATH step 3), so a frame that is not keyed, or whose glows the split did not list, sends none (no
            // scene makes either: every scene's frames are keyed, and the split lists the glows whenever there are any).
            if (!this._keyedPackOn || !opts.indices) return 0;
            const n = Math.min(opts.indexCount | 0, w.gpuQueueCaps.maxGlow);
            this._packDst.glowU32.set(opts.indices.subarray(0, n), 0);
            return n;
        };
        this._gpuPackSpec = {
            fillAll: true,
            sortedFlag: GPU_FLAG_SORTED,
            glowIncludeType: -1,
            writeSprites: this._writePackedSprites,
            writeGlow: this._writePackedGlow,
        };
    }

    /**
     * DX-ONEPATH step 1(c): the main sprites as a keyed frame through gpuPack.wasm's _all form (packKeyedAllByRowWasm),
     * into this GPU queue buffer (GPU_FLAG_KEYED): each instance's queue row (Pixi's batch draws by queue row), its slot, and as updates every row the emit marked (the
     * changes since the queue frame Pixi last drew keyed, the header's DRAWN as this frame's emit read it into SINCE) and
     * every row without a key, with room for an update a queue row. Pixi uploads it as it is (InstancedSpriteBatch.commitKeyed).
     * The words as Pixi's own pack writes them (its setGbufColumns): SpriteRenderer.gbufFlags, ShadowCaster.selfShadow,
     * and zIndex bands where the frame goes in the painter's order; in the slots' statics without bands. A piece root's
     * layers expand where this frame's emit left them to the GPU. -1 when the kernel does not take the frame, or its scan
     * passes the update lists' rows (the frame then goes with no rows: _writePackedSprites).
     */
    _packSpritesKeyed(q, ctx, dst, cap) {
        const w = this.worker;
        // The kernel lists each row it scans once at most (an update or a texture update; a piece root once, whatever its
        // layers) with no bound of its own, into lists of the queue's rows (caps.maxIndexedUpdates), which a frame's scan
        // never passes (the emit writes as many rows, the painter's lists hold as many). One that did would write past
        // them: it is declined instead.
        const scan = ctx.scanCount < cap ? ctx.scanCount : cap;
        if (scan > w.gpuQueueCaps.maxIndexedUpdates) return -1;
        const k = this._keyedPackSpec;
        k.updatesByte = dst.spriteIxUpdates.byteOffset;
        k.texUpdatesByte = w._keyedTexUpdates ? dst.spriteIxTexUpdates.byteOffset : 0;
        k.pieces = w._emitPieceInstances > 0;
        const flags = SpriteRenderer.gbufFlags;
        if (this.gbufOn && flags && dst.spriteGbuf.length > 0) {
            k.gbufOut = dst.spriteGbuf;
            k.gbufFlags = flags;
            k.gbufSelf = ShadowCaster.selfShadow || EMPTY_U8;
            k.gbufZ = this._packOrdered && SpriteRenderer.zIndexUsers() > 0 ? SpriteRenderer.zIndex || EMPTY_I16 : EMPTY_I16;
            k.gbufOwner = DecorationComponent.owner || EMPTY_U32;
        } else {
            k.gbufOut = EMPTY_F32;
            k.gbufFlags = EMPTY_U8;
            k.gbufSelf = EMPTY_U8;
            k.gbufZ = EMPTY_I16;
            k.gbufOwner = EMPTY_U32;
        }
        const b = this._gpuPackWasm;
        const n = packKeyedAllByRowWasm(b, q, ctx, dst.spriteRows, dst.spriteSlots, k, cap);
        if (n < 0) return -1;
        if (k.piecesDropped && !this._keyedPiecesDroppedWarned) {
            this._keyedPiecesDroppedWarned = true;
            console.warn(`[WeedJS] Piece characters' layers passed the ${cap} instances a frame holds: some were not drawn. `
                + 'Raise renderer.maxVisibleRenderables.');
        }
        this._packKeyedUsed = true;
        this._packKeyedUpdates = k.updates;
        this._packKeyedTexUpdates = k.texUpdates;
        this._packKeyedGbuf = k.gbufWritten;
        this._packKeyedGbufStatics = k.gbufInStatics;
        this._packKeyedGbufByRoot = k.gbufWritten && k.pieces;
        return n;
    }

    _packGpuSprites(dst, q, allowPainter) {
        const w = this.worker;
        const caps = w.gpuQueueCaps;
        const opts = this._gpuPackOpts;
        this._resetGpuPackOpts(opts);
        const count = q.count | 0;
        const res = this._gpuSpritesResult
            || (this._gpuSpritesResult = {
                sprite: 0, glow: 0, flags: 0,
            });
        this._packKeyedDeclined = false;
        this._packKeyedUsed = false;
        if (w._packGpuSpritesOn !== PACK_GPU_SPRITES_PRERENDER || count <= 0 || !caps) {
            res.sprite = 0;
            res.glow = 0;
            res.flags = 0;
            return res;
        }
        this._bindGpuPackWriters();
        const typeArr = w.renderQueueType;
        const allowSort = !!(allowPainter && this._gpuPainter && q.sortKey);
        // E-216: a frame without glow rows has nothing to split out. Its rows go as they are, or in the painter's order
        // over all of them, without the entity list (built, then copied into the pack's memory: 10 % of pre-render in
        // BunnyMark at 200 000). The spec's fillAll still orders every row when the painter sorts.
        const noGlow = w._frameGlowRows === 0;
        this._packDst = dst;
        this._packQ = q;
        const spec = this._gpuPackSpec;
        spec.count = count;
        spec.type = typeArr;
        spec.opts = opts;
        spec.splitGlow = !noGlow && !!(w._lightGlowAsSprite === false && typeArr && this._gpuIdxEntity);
        spec.idxEntity = this._gpuIdxEntity;
        spec.idxGlow = this._gpuIdxGlow;
        spec.painter = allowSort ? this._gpuPainter : null;
        spec.keysU32 = allowSort ? q.sortKeyU32 : null;
        spec.addSortMs = w.collectDetailedStats ? this._addPackSortMs : null;
        spec.glowCapacity = caps.maxGlow | 0;
        // E-444: the keyed pack writes the sprites' G-buffer words,
        // with bands where the frame goes in the painter's order (packSpriteLayer sorts it).
        this._packOrdered = !!(spec.painter && spec.keysU32);
        const packed = packSpriteLayer(spec);
        res.sprite = packed.sprite;
        res.glow = packed.glow;
        res.flags = packed.flags
            | (this._packKeyedUsed ? GPU_FLAG_KEYED : 0)
            | (this._packKeyedDeclined ? GPU_FLAG_KEYED_DECLINED : 0);
        return res;
    }

    /** The frame's sprites into GPU queue buffer `dst`, and its header (once a frame, after the queues are built). */
    pack(dst) {
        const w = this.worker;
        if (!dst || !w.gpuQueueCaps) return;
        const detail = w.collectDetailedStats;
        const tSprites = detail ? performance.now() : 0;
        const sortBefore = w.sortTimeThisFrame;
        clearGpuQueueHeader(dst.header);
        const q = this._gpuSoAFromBound();
        if ((w._emitWriteCount | 0) > (q.count | 0)) q.count = w._emitWriteCount | 0;
        const sprites = this._packGpuSprites(dst, q, this._allowGpuPainter());
        // DX-ONEPATH step 1(c): a keyed frame's words are the keyed pack's (in the instances' region, or in the statics).
        const gbuf = this.gbufOn && this._packKeyedUsed && this._packKeyedGbuf;
        if (detail) {
            const sortDelta = w.sortTimeThisFrame - sortBefore;
            let ms = performance.now() - tSprites;
            if (sortDelta > 0) ms -= sortDelta;
            w.spritePackTimeThisFrame = ms > 0 ? ms : 0;
        }
        // LW-6: the shadow rows are the lighting worker's (a light slot of their own): this buffer's header holds the
        // sprites' words alone.
        const counts = this._gpuCounts || (this._gpuCounts = { sprite: 0, glow: 0, flags: 0, ixUpdates: -1, ixTexUpdates: 0 });
        counts.sprite = sprites.sprite | 0;
        counts.glow = sprites.glow | 0;
        counts.flags = (sprites.flags | 0) | (gbuf ? GPU_FLAG_GBUF : 0)
            | (gbuf && this._packKeyedGbufByRoot ? GPU_FLAG_GBUF_BY_ROOT : 0)
            | (this.gbufOn && this._packKeyedUsed && this._packKeyedGbufStatics ? GPU_FLAG_GBUF_STATICS : 0);
        // DX-ONEPATH step 1(c): a keyed frame's updates and texture updates.
        const keyed = this._packKeyedUsed;
        counts.ixUpdates = keyed ? this._packKeyedUpdates : -1;
        counts.ixTexUpdates = keyed ? this._packKeyedTexUpdates : 0;
        writeGpuQueueHeader(dst.header, counts, counts.flags);
    }
}
