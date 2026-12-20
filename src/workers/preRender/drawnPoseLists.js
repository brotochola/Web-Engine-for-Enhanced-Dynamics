/**
 * F11 (N-256's PW-12): the lists of poses pre-render publishes with each queue frame for what Pixi draws with an entity,
 * at the pose its sprite was collected at, moved out of preRenderWorker.js as they were: the sprites that have a mesh
 * (N-138), the lights (N-687) and the parents of attached decorations (DX-GPUDECO, design 3). The worker binds them in
 * initialize (bind) and writes them after the collect, before the emit moves its rows.
 *
 * What they read of the worker (its queue buffer, the collector and its pose columns, the drawn pose and sort key of an
 * entity, the frame's camera and cull) goes through `this.worker`.
 */

import { Transform as TransformImport } from '../../components/transform.js';
import { LightEmitter as LightEmitterImport } from '../../components/lightEmitter.js';
import { SpriteRenderer as SpriteRendererImport } from '../../components/spriteRenderer.js';
import { AdobeAnimComponent as AdobeAnimComponentImport } from '../../components/adobeAnimComponent.js';
import { LpcAnimComponent as LpcAnimComponentImport } from '../../components/lpcAnimComponent.js';
import { MeshRenderer } from '../../components/meshRenderer.js';
import { DecorationPool } from '../../core/decorationPool.js';
import { Query as QueryImport } from '../../core/query.js';
import { cameraHeightScaleY } from '../../util/cameraView.js';
import { bindMeshPoseList, MESH_POSE_FLOATS, writeMeshPoseList } from '../../util/meshPoseList.js';
import { bindParentPoseList, clearParentPoseList, listParents, writeParentPoseList } from '../../util/parentPoseList.js';

// Hot code reads these as module consts, not imports (HOW_WE_MEASURE, "Imports in hot code").
const Transform = TransformImport;
const LightEmitter = LightEmitterImport;
const SpriteRenderer = SpriteRendererImport;
const AdobeAnimComponent = AdobeAnimComponentImport;
const LpcAnimComponent = LpcAnimComponentImport;
const Query = QueryImport;

const INF = Infinity;
const EMPTY_F32 = new Float32Array(0);
const EMPTY_U8 = new Uint8Array(0);
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_I32 = new Int32Array(0);
// N-110: the key a decoration's parent sorts at, from the worker's _storeAttachedParentKey (a store, not a returned
// double, which a call TurboFan does not inline boxes); N-450: [1] its sort line, unrounded, outside its zIndex band.
const PARENT_SORT_KEY = new Float64Array(2);

/** The drawn-pose lists of one pre-render worker. */
export class DrawnPoseLists {
    /** @param {object} worker the PreRenderWorker that owns this (its collector, drawn poses, camera and cull) */
    constructor(worker) {
        this.worker = worker;
        /** N-138: per queue buffer, the poses of the sprites whose entity has a mesh (empty when no class has both). */
        this._meshPoseLists = [];
        /** N-687: per queue buffer, the poses the lights were drawn at, for their pools (empty without lighting). */
        this._lightPoseLists = [];
        /**
         * DX-GPUDECO (design 3): per queue buffer, the poses its parents (the entities with an attached decoration) were
         * drawn at, for the parents near the view (parentPoseList.js; empty when no entity can hold one). The parents, in
         * entity order, are listed again when the pool's parents epoch moves (_listParents), from the attachment counts
         * (a byte an entity, and the same bytes as words). The frame's cull box in world px and the lift a px of height
         * (_parentsView), the columns the writer reads (an absent component's active column all zeros), and whether this
         * frame's list is the one its buffer held (the keyed header's SAME, which the worker's emit reads).
         */
        this._parentPoseLists = [];
        this._parents = EMPTY_I32;
        this._parentCount = 0;
        this._parentsEpoch = NaN;
        this._parentCountBytes = EMPTY_U8;
        this._parentCountWords = EMPTY_U32;
        this._parentView = new Float64Array(6);
        this._parentNone = EMPTY_U8;
        this._parentCols = {
            tActive: EMPTY_U8, tx: EMPTY_F32, ty: EMPTY_F32, tz: EMPTY_F32,
            sActive: EMPTY_U8, sScaleX: EMPTY_F32, sScaleY: EMPTY_F32,
            lpActive: EMPTY_U8, lpScaleX: EMPTY_F32, lpScaleY: EMPTY_F32,
            aaActive: EMPTY_U8, aaScaleX: EMPTY_F32, aaScaleY: EMPTY_F32,
        };
        this.parentsSame = true;
    }

    /** The scene's lists (`buffers`: initialize's data.buffers), and room for every parent it can have. */
    bind(buffers, globalEntityCount) {
        const meshPoses = buffers?.meshPoseLists;
        if (meshPoses && meshPoses.length === 2) {
            const cap = buffers.meshPoseCapacity | 0;
            this._meshPoseLists = [bindMeshPoseList(meshPoses[0], cap), bindMeshPoseList(meshPoses[1], cap)];
        }
        const lightPoses = buffers?.lightPoseLists;
        if (lightPoses && lightPoses.length === 2) {
            const cap = buffers.lightPoseCapacity | 0;
            this._lightPoseLists = [bindMeshPoseList(lightPoses[0], cap), bindMeshPoseList(lightPoses[1], cap)];
        }
        // DX-GPUDECO: the parents' pose lists, and room for every parent the scene can have.
        const parentPoses = buffers?.parentPoseLists;
        this._parentPoseLists = [];
        this._parents = EMPTY_I32;
        if (parentPoses && parentPoses.length === 2) {
            const cap = buffers.parentPoseCapacity | 0;
            this._parentPoseLists = [bindParentPoseList(parentPoses[0], cap), bindParentPoseList(parentPoses[1], cap)];
            this._parents = new Int32Array(cap);
        }
        this._parentCount = 0;
        this._parentsEpoch = NaN;
        this._parentNone = new Uint8Array(globalEntityCount);
    }

    /**
     * N-138. The pose each sprite whose entity has a mesh was collected at, into this queue buffer's list: Pixi fills the
     * mesh at it, so a volume shadow follows its sprite. Read before the emit, which writes the queue columns the
     * collect poses may share.
     */
    writeMeshPoses(from) {
        if (this._meshPoseLists.length === 0) return;
        const w = this.worker;
        const list = this._meshPoseLists[w._queueBuf];
        if (!list) return;
        if (!MeshRenderer.active || !w._renderableType) {
            list.count[0] = 0;
            return;
        }
        writeMeshPoseList(list, from, w._renderableCount, w._renderableType, w._renderableIndex,
            MeshRenderer.active, w._collectPx, w._collectPy, w._collectRotC, w._collectRotS);
    }

    /**
     * N-687. The pose each light was drawn at this frame (_drawnPose: its sprite's collected pose, else the one read for
     * it now), into this queue buffer's list: Pixi centres the light's pool there. Pixi read Transform when it drew, and
     * logic, which runs beside it (E-661), had moved the light to its next frame: the pool was drawn a frame ahead of its
     * sprite. Every active light is listed, in view or not (Pixi culls by its own camera); after the collect, before the
     * emit moves its rows.
     */
    writeLightPoses() {
        if (this._lightPoseLists.length === 0) return;
        const w = this.worker;
        const list = this._lightPoseLists[w._queueBuf];
        if (!list) return;
        const active = LightEmitter.active;
        if (!active || !w._queryLightEmitter) {
            list.count[0] = 0;
            return;
        }
        const lights = Query.queryActiveEntities(w._queryLightEmitter);
        const cap = list.capacity;
        const entity = list.entity;
        const poses = list.pose;
        const pose = w._drawnPoseOut;
        // N-701: the drawn frame's (a light spawned since logic captured it has no pose in it yet).
        const entityActive = Transform.active;
        let k = 0;
        for (let li = 0; li < lights.length && k < cap; li++) {
            const e = lights[li];
            if (!active[e] || !entityActive[e]) continue;
            w._drawnPose(e, pose);
            entity[k] = e;
            const o = k * MESH_POSE_FLOATS;
            poses[o] = pose[0];
            poses[o + 1] = pose[1];
            poses[o + 2] = pose[2];
            poses[o + 3] = pose[3];
            k++;
        }
        list.count[0] = k;
    }

    /**
     * DX-GPUDECO (design 3). This queue buffer's parents list, after the entities' collect and before the frame is
     * published: each parent (an entity with an attached decoration) whose Transform is active and in the view grown by
     * the cull margin and the pool's attached reach, at the pose and key its sprite was collected at, its height and its
     * drawn scale (parentPoseList.js writeParentPoseList). A parent whose sprite is culled, hidden, on another layer or
     * missing is listed; an inactive one is not. Empty while the zoom hides the decorations (E-645), or with no camera.
     * Notes whether the buffer holds, word for word, the list it held (the keyed header's SAME, emitSpriteQueue).
     */
    writeParentPoses() {
        const w = this.worker;
        const list = this._parentPoseLists.length !== 0 ? this._parentPoseLists[w._queueBuf] : null;
        if (list === null) {
            this.parentsSame = true;
            return;
        }
        if (w._decorationZoomAlpha <= 0 || !w._frameCameraBoundsValid) {
            this.parentsSame = clearParentPoseList(list) === 1;
            return;
        }
        const epoch = DecorationPool.parentsEpoch();
        if (epoch !== this._parentsEpoch) this._listParents(epoch);
        this._parentsView(DecorationPool.attachedReach());
        this.parentsSame = writeParentPoseList(list, this._parents, this._parentCount, this._parentView,
            this._parentColumns(), this) === 1;
    }

    /**
     * DX-GPUDECO. The parents again, at the pool's parents epoch `epoch` (read before the counts: a count that changes
     * while they are read moves the epoch again, and the next frame lists them again): every entity whose attached count
     * is not 0, four counts at a time.
     */
    _listParents(epoch) {
        this._parentsEpoch = epoch;
        const counts = DecorationPool._attachedDecorationCount;
        if (counts === null) {
            this._parentCount = 0;
            return;
        }
        if (counts !== this._parentCountBytes) {
            this._parentCountBytes = counts;
            this._parentCountWords = (counts.byteOffset & 3) === 0
                ? new Uint32Array(counts.buffer, counts.byteOffset, counts.length >> 2)
                : EMPTY_U32;
        }
        this._parentCount = listParents(counts, this._parentCountWords, this.worker.globalEntityCount, this._parents);
    }

    /**
     * DX-GPUDECO. The parents' cull box in world px (the view, its cull margin, and `reach`: the farthest an attached
     * decoration reaches from its parent), as the static scenery's walk turns a turned camera's box back into the world;
     * everything while the cull is off. [4]: the world px a px of height lifts a parent (DX-WORLD3D); [5]: the reach, which
     * the writer grows for a parent drawn larger than 1 (parentPoseList.js writeParentPoseList).
     */
    _parentsView(reach) {
        const w = this.worker;
        const v = this._parentView;
        v[4] = cameraHeightScaleY(w.config);
        v[5] = +reach;
        if (w.skipCull) {
            v[0] = -INF;
            v[1] = -INF;
            v[2] = INF;
            v[3] = INF;
            return;
        }
        const cb = w._cameraBounds;
        const zoom = cb.zoom;
        const half = +reach + 1;
        const rot = w._frameCameraRot || 0;
        if (rot) {
            const rc = Math.abs(Math.cos(rot));
            const rs = Math.abs(Math.sin(rot));
            const marginScale = zoom < 1 ? zoom : 1;
            const halfCw = w.canvasWidth * 0.5;
            const halfCh = w.canvasHeight * 0.5;
            const cw = halfCw + w.canvasWidth * w.cullingRatio * marginScale;
            const ch = halfCh + w.canvasHeight * w.cullingRatio * marginScale;
            const cx = (cb.cameraOffsetX + halfCw) / zoom;
            const cy = (cb.cameraOffsetY + halfCh) / zoom;
            const hx = (rc * cw + rs * ch) / zoom + half;
            const hy = (rs * cw + rc * ch) / zoom + half;
            v[0] = cx - hx;
            v[1] = cy - hy;
            v[2] = cx + hx;
            v[3] = cy + hy;
            return;
        }
        v[0] = (cb.minX + cb.cameraOffsetX) / zoom - half;
        v[1] = (cb.minY + cb.cameraOffsetY) / zoom - half;
        v[2] = (cb.maxX + cb.cameraOffsetX) / zoom + half;
        v[3] = (cb.maxY + cb.cameraOffsetY) / zoom + half;
    }

    /** DX-GPUDECO. The columns the parents' writer reads, this scene's (a component it does not pool: never active). */
    _parentColumns() {
        const c = this._parentCols;
        const none = this._parentNone;
        c.tActive = Transform.active;
        c.tx = Transform.x;
        c.ty = Transform.y;
        c.tz = Transform.z;
        c.sActive = SpriteRenderer.active || none;
        c.sScaleX = SpriteRenderer.scaleX || EMPTY_F32;
        c.sScaleY = SpriteRenderer.scaleY || EMPTY_F32;
        c.lpActive = LpcAnimComponent.active || none;
        c.lpScaleX = LpcAnimComponent.scaleX || EMPTY_F32;
        c.lpScaleY = LpcAnimComponent.scaleY || EMPTY_F32;
        c.aaActive = AdobeAnimComponent.active || none;
        c.aaScaleX = AdobeAnimComponent.scaleX || EMPTY_F32;
        c.aaScaleY = AdobeAnimComponent.scaleY || EMPTY_F32;
        return c;
    }

    /**
     * DX-GPUDECO. Parent `p`'s drawn pose and key for its list (writeParentPoseList's source): out[0] the key its sprite
     * sorts at and out[6] its sort line (_storeAttachedParentKey: N-110, N-450), out[1..4] and out[5] (its z) the drawn
     * pose it was worked out on (N-678 _drawnPose: the pose its sprite was collected at this frame, else _displayPose).
     */
    _storeParentPose(p, out) {
        const w = this.worker;
        const key = PARENT_SORT_KEY;
        w._storeAttachedParentKey(p, key);
        const pose = w._drawnPoseOut;
        out[0] = key[0];
        out[1] = pose[0];
        out[2] = pose[1];
        out[3] = pose[2];
        out[4] = pose[3];
        out[5] = pose[4];
        out[6] = key[1];
    }
}
