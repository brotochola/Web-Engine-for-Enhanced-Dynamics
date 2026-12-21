// WS-7: pre-render's children passes in JavaScript (DX-PARENT, N-700, N-714): ChildPassesJs holds
// preRenderWorker.js _composeChildren and _placeChildren as they were before wasm/childPlace.c took them, with the methods
// they call (_displayPose, _drawnPose, _indexRows, _storeEntitySortY), word for word, in doubles; childPlaceCases.mjs
// times it against the kernel and tests/node/childPlaceParity.test.js holds the kernel to it within float32's rounding.
// ChildPassesInFloats is the kernel's arithmetic (logic's walk's, wasm/childCompose.c, N-711): each operation rounded to a
// float in its order, the localRotation's cos and sin sincosInFloats', a parent's display pose rounded once; the kernel
// must match it bit for bit. Both read the fields a pre-render worker has (the bench and the tests set them), and
// Transform's columns.
import { Transform as TransformImport, LINK_LIST_SEQ, LINK_LIST_COUNT } from '../../src/components/transform.js';
import { SpriteRenderer as SpriteRendererImport } from '../../src/components/spriteRenderer.js';
import { entityIdNone } from '../../src/util/entityIdWidth.js';
import { poseRotationLive } from '../../src/box2d/box2dBodySync.js';
import { spriteSortFootY, spriteYSortKey } from '../../src/util/sortIndexByKey.js';
import { DECORATION_Y_SORT_SCALE } from '../../src/util/configDefaults.js';
import { memoryFence } from '../../src/util/memoryFence.js';
import { sincosInFloats } from './childWalk.mjs';

// As the worker reads them (module consts: HOW_WE_MEASURE, "Imports in hot code").
const Transform = TransformImport;
const SpriteRenderer = SpriteRendererImport;
const INVALID_TEXTURE_ID = 0xFFFFFF;
const Y_SORT_K = DECORATION_Y_SORT_SCALE;
const POSE_SEEN_ALOFT = 2;
const POSE_SEEN_TURNED = 4;
const POSE_F32 = new Float32Array(3);
const POSE_U32 = new Uint32Array(POSE_F32.buffer);
const ONE_BITS = 0x3f800000;

/** The passes as preRenderWorker.js ran them before WS-7, on the fields below (a worker's, by their names). */
export class ChildPassesJs {
    constructor() {
        this._childMark = new Uint8Array(0);
        this._childPose = new Float64Array(0);
        this._childTurn = new Float64Array(0);
        this._childLocal = new Float64Array(0);
        this._childMarked = new Int32Array(0);
        this._childMarkedCount = 0;
        this._childParentPose = Float64Array.of(0, 0, 1, 0);
        this._childRowParent = Float64Array.of(0, 0, 1, 0, 0);
        this._childRowPose = Float64Array.of(0, 0, 1, 0);
        this._rbActive = null;
        this._poseX = null;
        this._poseY = null;
        this._poseRotC = null;
        this._poseRotS = null;
        this._prevPoseX = null;
        this._prevPoseY = null;
        this._prevPoseRotC = null;
        this._prevPoseRotS = null;
        this.interpolatePhysicsPose = false;
        this._poseAlpha = 1;
        this._captureBound = false;
        this._heldFrame = 0;
        this._heldLocalX = new Float32Array(0);
        this._heldLocalY = new Float32Array(0);
        this._heldLocalRot = new Float32Array(0);
        this._heldLocalZ = new Float32Array(0);
        this._heldLocalFrame = new Int32Array(0);
        this._collectPx = new Float32Array(0);
        this._collectPy = new Float32Array(0);
        this._collectRotC = new Float32Array(0);
        this._collectRotS = new Float32Array(0);
        this._collectZ = new Float32Array(0);
        this._renderableIndex = new Int32Array(0);
        this._renderableType = new Uint8Array(0);
        this._renderableY = new Float32Array(0);
        this._renderableCount = 0;
        this._spriteRowOf = new Int32Array(0);
        this._rowIndexAsked = false;
        this._rowIndexByKernel = true;
        this._rowsIndexedTo = 0;
        this._entitySortY = false;
        this._collectSame = true;
        this._poseSeen = 0;
        this._spriteSortArrays = null;
        this.entityLastTextureId = null;
        this.frameWidth = null;
        this.frameHeight = null;
        this._resolveEntitySpriteTextureId = () => INVALID_TEXTURE_ID;
    }

    /**
     * Cached texture or resolve-on-cold. No warn for cold cache alone.
     * @param {number} idx
     * @returns {number}
     */
    _entityTextureIdOrResolve(idx) {
        const last = this.entityLastTextureId;
        let textureId = last ? last[idx | 0] : INVALID_TEXTURE_ID;
        if (textureId === INVALID_TEXTURE_ID) {
            textureId = this._resolveEntitySpriteTextureId(idx);
        }
        return textureId;
    }

    /**
     * N-678. Entity e's pose as it is drawn this frame, into out ([x, y, rotC, rotS, z]): the pose its sprite (or piece
     * root) was collected at, from its row of the main collector, when the collect wrote one this frame; else
     * _displayPose and its Transform.z (culled, hidden, without a sprite, or on another layer's collector). What is drawn
     * with an entity (its attached decorations' parent row, its light's halo) takes this, not a read of its own: logic and
     * physics run beside pre-render's frame (E-661), so a later read of Transform could see their next frame, and the
     * decoration and the halo drew a frame ahead of their sprite. For a body the latched pose, never Box2D's live heap.
     * E-702: its row from the row index (_spriteRowOf: the last row of its sprite or piece root written this frame), which
     * the collect kernel writes beside each row in a frame after one that asked this (_rowIndexAsked), else _indexRows
     * builds here. An entry an earlier frame left names a row this frame did not write for it.
     * @param {number} e
     * @param {Float64Array} out
     */
    _drawnPose(e, out) {
        this._rowIndexAsked = true;
        if (!this._rowIndexByKernel && this._renderableCount > this._rowsIndexedTo) this._indexRows();
        const rowOf = this._spriteRowOf;
        const r = e < rowOf.length ? rowOf[e] : -1;
        if (r >= 0 && r < this._renderableCount && this._renderableIndex[r] === e) {
            const t = this._renderableType[r];
            if (t === 0 || t === 6) {
                out[0] = this._collectPx[r];
                out[1] = this._collectPy[r];
                out[2] = this._collectRotC[r];
                out[3] = this._collectRotS[r];
                out[4] = this._collectZ[r];
                return;
            }
        }
        this._displayPose(e, out);
        out[4] = Transform.z[e];
    }

    /**
     * N-678. The main collector's rows written since the last call, each sprite's or piece root's under its entity in
     * _spriteRowOf (a row an entity: other layers go to their own collectors), in a frame whose collect kernel did not
     * write them (E-702: the first frame that asks a drawn pose after frames that asked none). Runs only in a frame that
     * draws something with an entity (_drawnPose), once over each row.
     */
    _indexRows() {
        const to = this._renderableCount;
        const rowOf = this._spriteRowOf;
        const type = this._renderableType;
        const index = this._renderableIndex;
        for (let r = this._rowsIndexedTo; r < to; r++) {
            const t = type[r];
            if (t === 0 || t === 6) rowOf[index[r]] = r;
        }
        this._rowsIndexedTo = to;
    }

    /**
     * Sort key for a sprite (type 0) or an Adobe root (type 6), into dst[at].
     * The Y-sort line is the sprite's bottom edge, not the pose; the rotation half
     * of that lives in spriteSortFootY so there is one definition of it. An Adobe
     * root has no sprite frame, so its line is the pose: the sprite path would
     * miss the feet fast path on its zero anchors and resolve a texture it does
     * not have, every frame, to get the same pose y.
     * It stores the key instead of returning it. Inlined into collectVisibleEntities
     * the budget runs out, the sort-line helper stayed a call, and its returned
     * double was boxed: a heap number per drawn entity per frame (E-66).
     */
    _storeEntitySortY(type, index, pose, dst, at) {
        let y = pose[1];
        if (type !== 6) {
            const src = this._spriteSortSrc();
            // The helper's own fast path, before the frame lookup: feet-anchored
            // sprites are the common case and never need the texture resolved.
            if (!(src.anchorX[index] === 0.5 && src.anchorY[index] === 1.0)) {
                const textureId = this._entityTextureIdOrResolve(index);
                let w = 0;
                let h = 0;
                if (textureId !== INVALID_TEXTURE_ID && this.frameWidth && this.frameHeight) {
                    w = this.frameWidth[textureId] || 0;
                    h = this.frameHeight[textureId] || 0;
                }
                y = spriteSortFootY(src, index, y, pose[2], pose[3], w, h);
            }
        }
        dst[at] = spriteYSortKey(y, Y_SORT_K);
    }

    /**
     * Component arrays the sort line reads, bound once. Rebuilt never: these
     * are the worker's own SoA views for its lifetime.
     */
    _spriteSortSrc() {
        let src = this._spriteSortArrays;
        if (src) return src;
        src = this._spriteSortArrays = {};
        src.anchorX = SpriteRenderer.anchorX;
        src.anchorY = SpriteRenderer.anchorY;
        src.scaleX = SpriteRenderer.scaleX;
        src.scaleY = SpriteRenderer.scaleY;
        src.inheritRotation = SpriteRenderer.inheritTransformRotation;
        src.spriteRotC = SpriteRenderer.spriteRotC;
        src.spriteRotS = SpriteRenderer.spriteRotS;
        return src;
    }

    /**
     * Display pose: published post-step snapshot when latched, else Transform (boot).
     * Writes [x, y, rotC, rotS] into the caller's `out` (no alloc). Applies preRender.interpolation
     * (mode 'interpolate' | 'off') when a published pose is available.
     * @param {number} idx
     * @param {Float64Array} out [x, y, rotC, rotS]
     */
    _displayPose(idx, out) {
        const poseX = this._poseX;
        const rb = this._rbActive;
        const poseRotC = this._poseRotC;
        const poseRotS = this._poseRotS;
        const live = poseX && rb && rb[idx] && poseRotationLive(poseRotC ? poseRotC[idx] : 0, poseRotS ? poseRotS[idx] : 0);
        if (live) {
            const prevPoseX = this._prevPoseX;
            const prevPoseRotC = this._prevPoseRotC;
            const prevPoseRotS = this._prevPoseRotS;
            if (
                this.interpolatePhysicsPose &&
                prevPoseX &&
                poseRotationLive(prevPoseRotC ? prevPoseRotC[idx] : 0, prevPoseRotS ? prevPoseRotS[idx] : 0)
            ) {
                const alpha = this._poseAlpha;
                const px = prevPoseX[idx];
                const py = this._prevPoseY[idx];
                out[0] = px + (poseX[idx] - px) * alpha;
                out[1] = py + (this._poseY[idx] - py) * alpha;
                const pc = prevPoseRotC[idx];
                const ps = prevPoseRotS[idx];
                const c = poseRotC[idx];
                const s = poseRotS[idx];
                if (pc === c && ps === s) {
                    // Rotation unchanged this interval (fixedRotation bodies,
                    // or a rotating body momentarily still) - any alpha blend
                    // is exactly this same value, already unit length. Skip
                    // the lerp+renormalize below entirely (exact, not lossy).
                    out[2] = c;
                    out[3] = s;
                    return;
                }
                const rc = pc + (c - pc) * alpha;
                const rs = ps + (s - ps) * alpha;
                // Renormalize the lerped unit complex number (rotC,rotS) - plain
                // sqrt, not Math.hypot (its overflow/underflow guard is wasted
                // cost here; c,s are always small, bounded values).
                const len = Math.sqrt(rc * rc + rs * rs) || 1;
                out[2] = rc / len;
                out[3] = rs / len;
                return;
            }
            out[0] = poseX[idx];
            out[1] = this._poseY[idx];
            out[2] = poseRotC[idx];
            out[3] = poseRotS[idx];
            return;
        }
        // DX-PARENT: a child where its parent is drawn (_composeChildren), not its live pose. A body is never a child.
        if (this._childMark[idx] === 1) {
            const cp = this._childPose;
            const at = idx * 4;
            out[0] = cp[at];
            out[1] = cp[at + 1];
            out[2] = cp[at + 2];
            out[3] = cp[at + 3];
            return;
        }
        out[0] = Transform.x[idx];
        out[1] = Transform.y[idx];
        const rotC = Transform.rotC;
        const rotS = Transform.rotS;
        out[2] = rotC && rotC[idx] !== undefined ? rotC[idx] : 1;
        out[3] = rotS ? (rotS[idx] || 0) : 0;
    }

    /**
     * DX-PARENT: each child logic publishes (Transform.childList, read under its seqlock; N-711) composed from its
     * parent's drawn pose (_displayPose: the latched pose, interpolated under preRender.interpolation) in a pass of its
     * own, so _displayPose gives a child that pose rather than its live Transform, which logic composed from the
     * parent's pose at the end of its frame. With no link, a word read. A list logic rewrites meanwhile: the children are
     * drawn at their live pose this frame. After _latchCapture: with a logic frame held, a child whose parent is drawn
     * from that frame too (no body, not composed here itself) is left at the pose logic composed in it, which its
     * local pose of then made (N-701); one under a body, at any depth, still follows its drawn parent, with the local
     * pose logic copied into that frame for it (N-714: the live one, which logic animating it each tick has moved on
     * since, drew it a tick or two ahead of its parent); a child the frame has none for (no frame held, or not under a
     * body when it was captured), with its live local pose.
     */
    _composeChildren() {
        const words = Transform.links;
        const seq = Atomics.load(words, LINK_LIST_SEQ);
        const count = (seq & 1) === 0 ? Atomics.load(words, LINK_LIST_COUNT) : 0;
        const marked = this._childMarkedCount;
        if (count === 0 && marked === 0) return;
        const mark = this._childMark;
        const markedList = this._childMarked;
        for (let k = 0; k < marked; k++) mark[markedList[k]] = 0;
        this._childMarkedCount = 0;
        if (count === 0) return;
        const n = mark.length;
        if (this._childPose.length !== n * 4) {
            this._childPose = new Float64Array(n * 4);
            this._childTurn = new Float64Array(n * 3).fill(NaN);
            this._childLocal = new Float64Array(n * 3);
            this._childMarked = new Int32Array(n);
        }
        const list = Transform.childList;
        const parent = Transform.parent;
        const active = Transform.active;
        // A parent drawn apart from Transform's columns: a body (held), else every parent (live: active, tested first).
        const rb = this._rbActive;
        const drawnApart = this._captureBound ? (rb ? rb : mark) : active;
        const localX = Transform.localX;
        const localY = Transform.localY;
        const localRot = Transform.localRotation;
        const localZ = Transform.localZ;
        // N-714: the held frame's local poses, for the children logic copied them for in that frame (-1: none held).
        const held = this._captureBound ? this._heldFrame : -1;
        const heldAt = this._heldLocalFrame;
        const heldX = this._heldLocalX;
        const heldY = this._heldLocalY;
        const heldRot = this._heldLocalRot;
        const heldZ = this._heldLocalZ;
        const loc = this._childLocal;
        const cp = this._childPose;
        const turn = this._childTurn;
        const out = this._childMarked;
        const pose = this._childParentPose;
        const none = entityIdNone;
        const end = count < list.length ? count : list.length;
        let m = 0;
        for (let k = 0; k < end; k++) {
            const c = list[k];
            if (!(c >= 0 && c < n)) continue;
            const p = parent[c];
            if (!(p < none) || active[c] !== 1 || active[p] !== 1) continue;
            if (drawnApart[p] !== 1 && mark[p] !== 1) continue;
            this._displayPose(p, pose);
            let lx;
            let ly;
            let lr;
            let lz;
            if (heldAt[c] === held) {
                lx = heldX[c];
                ly = heldY[c];
                lr = heldRot[c];
                lz = heldZ[c];
            } else {
                lx = localX[c];
                ly = localY[c];
                lr = localRot[c];
                lz = localZ[c];
            }
            const t = c * 3;
            loc[t] = lx;
            loc[t + 1] = ly;
            loc[t + 2] = lz;
            if (lr !== turn[t]) {
                turn[t] = lr;
                turn[t + 1] = Math.cos(lr);
                turn[t + 2] = Math.sin(lr);
            }
            const pc = pose[2];
            const ps = pose[3];
            const lc = turn[t + 1];
            const ls = turn[t + 2];
            const at = c * 4;
            cp[at] = pose[0] + pc * lx - ps * ly;
            cp[at + 1] = pose[1] + ps * lx + pc * ly;
            cp[at + 2] = pc * lc - ps * ls;
            cp[at + 3] = ps * lc + pc * ls;
            mark[c] = 1;
            out[m++] = c;
        }
        this._childMarkedCount = m;
        memoryFence();
        if (Atomics.load(words, LINK_LIST_SEQ) === seq) return;
        for (let k = 0; k < m; k++) mark[out[k]] = 0;
        this._childMarkedCount = 0;
    }

    /**
     * N-700. Each body-less child _composeChildren marked, its row of the main collector moved to where its parent's row
     * was collected (_drawnPose; a parent this frame does not draw, its display pose), after the sprite collect. The
     * collect kernel draws a child at its live Transform, composed elsewhere from the parent's live pose (by physics
     * after its step until N-711, by logic at the end of its frame since): not the pose the collect read a body-less
     * parent at, nor the latched or interpolated pose a body is drawn at, so a moving child stood a frame off its parent. In the list's order, a parent before its children:
     * a grandchild follows its parent's new row. _childPose takes the pose too, for what is drawn with a child later (its
     * halo, its decorations, an Adobe root). A row it changes clears _collectSame; at rest the two agree to the bit (the
     * same sums over the same float32 words), so a still frame stays the frame Pixi keeps. N-714: with the local pose
     * _composeChildren took (_childLocal, _childTurn), the held frame's for a child under a body.
     */
    _placeChildren() {
        const list = this._childMarked;
        const count = this._childMarkedCount;
        const parent = Transform.parent;
        const loc = this._childLocal;
        const rb = this._rbActive;
        const turn = this._childTurn;
        const cp = this._childPose;
        const from = this._childRowParent;
        const pose = this._childRowPose;
        const px = this._collectPx;
        const py = this._collectPy;
        const prc = this._collectRotC;
        const prs = this._collectRotS;
        const pz = this._collectZ;
        const rowIndex = this._renderableIndex;
        const rowType = this._renderableType;
        // E-702: the collect's row index (_drawnPose's), and the rows this frame wrote: it writes none.
        const rowOf = this._spriteRowOf;
        const rows = this._renderableCount;
        const sortY = this._entitySortY;
        let moved = false;
        // E-687, E-688: the z and turn words of the rows it writes, or-ed (N-722: into _poseSeen once, after the loop).
        let aloftWords = 0;
        let turnWords = 0;
        for (let k = 0; k < count; k++) {
            const c = list[k];
            // A child given a body since logic published the list is drawn at its body's pose, as _displayPose says.
            if (rb && rb[c]) continue;
            this._drawnPose(parent[c], from);
            const pc = from[2];
            const ps = from[3];
            const t = c * 3;
            const lx = loc[t];
            const ly = loc[t + 1];
            const lc = turn[t + 1];
            const ls = turn[t + 2];
            const x = from[0] + pc * lx - ps * ly;
            const y = from[1] + ps * lx + pc * ly;
            const rc = pc * lc - ps * ls;
            const rs = ps * lc + pc * ls;
            const at = c * 4;
            cp[at] = x;
            cp[at + 1] = y;
            cp[at + 2] = rc;
            cp[at + 3] = rs;
            const r = c < rowOf.length ? rowOf[c] : -1;
            if (r < 0 || r >= rows || rowIndex[r] !== c) continue;
            const type = rowType[r];
            if (type !== 0 && type !== 6) continue;
            const z = from[4] + loc[t + 2];
            if (px[r] === Math.fround(x) && py[r] === Math.fround(y) && prc[r] === Math.fround(rc) &&
                prs[r] === Math.fround(rs) && pz[r] === Math.fround(z)) continue;
            px[r] = x;
            py[r] = y;
            prc[r] = rc;
            prs[r] = rs;
            pz[r] = z;
            POSE_F32[0] = z;
            POSE_F32[1] = rc;
            POSE_F32[2] = rs;
            aloftWords |= POSE_U32[0];
            turnWords |= (POSE_U32[1] ^ ONE_BITS) | POSE_U32[2];
            moved = true;
            if (type === 6 || sortY) {
                pose[0] = x;
                pose[1] = y;
                pose[2] = rc;
                pose[3] = rs;
                this._storeEntitySortY(type, c, pose, this._renderableY, r);
            }
        }
        if (moved) this._collectSame = false;
        if (aloftWords !== 0) this._poseSeen |= POSE_SEEN_ALOFT;
        if (turnWords !== 0) this._poseSeen |= POSE_SEEN_TURNED;
    }
}

const f = Math.fround;
/** wasm/childPlace.c SINCOS_F_MAX: past it the kernel's cos and sin are musl's, which Math's equal after rounding. */
const SINCOS_F_MAX = 8192;
const EMPTY_MARKS = new Uint8Array(0);

/**
 * The passes in the kernel's arithmetic (wasm/childPlace.c), on the kernel's columns: each child's drawn pose, its
 * localRotation's turn and the local pose the compose took in float32 columns (_childPoseX ... _childLocZ). A parent's
 * pose is its display or drawn pose (the same JavaScript) rounded to floats once; then floats throughout, in logic's walk's
 * order (tests/reference/childWalk.mjs walkInFloats).
 */
export class ChildPassesInFloats extends ChildPassesJs {
    constructor() {
        super();
        this._childPoseX = new Float32Array(0);
        this._childPoseY = new Float32Array(0);
        this._childPoseC = new Float32Array(0);
        this._childPoseS = new Float32Array(0);
        this._childTurn = new Float32Array(0);
        this._childCos = new Float32Array(0);
        this._childSin = new Float32Array(0);
        this._childLocX = new Float32Array(0);
        this._childLocY = new Float32Array(0);
        this._childLocZ = new Float32Array(0);
        this._parentF64 = new Float64Array(5);
        this._parentF32 = new Float32Array(5);
        this._poseF64 = new Float64Array(4);
        this._sincos = new Float32Array(2);
    }

    /** The columns for `n` entities, as the kernel's region holds them (the turn NaN: none made yet). */
    size(n) {
        this._childMark = new Uint8Array(n);
        this._childMarked = new Int32Array(n);
        this._childMarkedCount = 0;
        for (const name of ['_childPoseX', '_childPoseY', '_childPoseC', '_childPoseS', '_childTurn', '_childCos', '_childSin',
            '_childLocX', '_childLocY', '_childLocZ']) {
            this[name] = new Float32Array(n);
        }
        this._childTurn.fill(NaN);
    }

    /** preRenderWorker.js _displayPose as it is with the kernel: a composed child's pose from its float32 columns. */
    _displayPose(idx, out) {
        const mark = this._childMark;
        if (mark[idx] === 1 && !(this._poseX && this._rbActive && this._rbActive[idx] &&
            poseRotationLive(this._poseRotC[idx], this._poseRotS[idx]))) {
            out[0] = this._childPoseX[idx];
            out[1] = this._childPoseY[idx];
            out[2] = this._childPoseC[idx];
            out[3] = this._childPoseS[idx];
            return;
        }
        this._childMark = EMPTY_MARKS;
        try {
            super._displayPose(idx, out);
        } finally {
            this._childMark = mark;
        }
    }

    _composeChildren() {
        const words = Transform.links;
        const seq = Atomics.load(words, LINK_LIST_SEQ);
        const count = (seq & 1) === 0 ? Atomics.load(words, LINK_LIST_COUNT) : 0;
        const marked = this._childMarkedCount;
        if (count === 0 && marked === 0) return;
        const mark = this._childMark;
        const out = this._childMarked;
        for (let k = 0; k < marked; k++) mark[out[k]] = 0;
        this._childMarkedCount = 0;
        if (count === 0) return;
        const n = mark.length;
        const list = Transform.childList;
        const parent = Transform.parent;
        const active = Transform.active;
        const rb = this._rbActive;
        const drawnApart = this._captureBound ? (rb ? rb : mark) : active;
        const held = this._captureBound ? this._heldFrame : -1;
        const P = this._parentF32;
        const D = this._parentF64;
        const S = this._sincos;
        const none = entityIdNone;
        const end = count < list.length ? count : list.length;
        let m = 0;
        for (let k = 0; k < end; k++) {
            const c = list[k];
            if (!(c >= 0 && c < n)) continue;
            const p = parent[c];
            if (!(p < none) || active[c] !== 1 || active[p] !== 1) continue;
            if (drawnApart[p] !== 1 && mark[p] !== 1) continue;
            this._displayPose(p, D);
            P[0] = D[0];
            P[1] = D[1];
            P[2] = D[2];
            P[3] = D[3];
            const fromHeld = this._heldLocalFrame[c] === held;
            const lx = fromHeld ? this._heldLocalX[c] : Transform.localX[c];
            const ly = fromHeld ? this._heldLocalY[c] : Transform.localY[c];
            const lr = fromHeld ? this._heldLocalRot[c] : Transform.localRotation[c];
            const lz = fromHeld ? this._heldLocalZ[c] : Transform.localZ[c];
            this._childLocX[c] = lx;
            this._childLocY[c] = ly;
            this._childLocZ[c] = lz;
            if (lr !== this._childTurn[c]) {
                this._childTurn[c] = lr;
                if (Math.abs(lr) > SINCOS_F_MAX) {
                    this._childCos[c] = Math.cos(lr);
                    this._childSin[c] = Math.sin(lr);
                } else {
                    sincosInFloats(lr, S);
                    this._childCos[c] = S[0];
                    this._childSin[c] = S[1];
                }
            }
            const lc = this._childCos[c];
            const ls = this._childSin[c];
            const px = P[0];
            const py = P[1];
            const pc = P[2];
            const ps = P[3];
            this._childPoseX[c] = f(px + f(pc * lx)) - f(ps * ly);
            this._childPoseY[c] = f(py + f(ps * lx)) + f(pc * ly);
            this._childPoseC[c] = f(pc * lc) - f(ps * ls);
            this._childPoseS[c] = f(ps * lc) + f(pc * ls);
            mark[c] = 1;
            out[m++] = c;
        }
        this._childMarkedCount = m;
        memoryFence();
        if (Atomics.load(words, LINK_LIST_SEQ) === seq) return;
        for (let k = 0; k < m; k++) mark[out[k]] = 0;
        this._childMarkedCount = 0;
    }

    _placeChildren() {
        const list = this._childMarked;
        const count = this._childMarkedCount;
        const parent = Transform.parent;
        const rb = this._rbActive;
        const D = this._parentF64;
        const F = this._parentF32;
        const pose = this._poseF64;
        const px = this._collectPx;
        const py = this._collectPy;
        const prc = this._collectRotC;
        const prs = this._collectRotS;
        const pz = this._collectZ;
        const rowIndex = this._renderableIndex;
        const rowType = this._renderableType;
        const rowOf = this._spriteRowOf;
        const rows = this._renderableCount;
        const sortY = this._entitySortY;
        let moved = false;
        let aloftWords = 0;
        let turnWords = 0;
        for (let k = 0; k < count; k++) {
            const c = list[k];
            if (rb && rb[c]) continue;
            this._drawnPose(parent[c], D);
            for (let i = 0; i < 5; i++) F[i] = D[i];
            const pc = F[2];
            const ps = F[3];
            const lx = this._childLocX[c];
            const ly = this._childLocY[c];
            const lc = this._childCos[c];
            const ls = this._childSin[c];
            const x = f(f(F[0] + f(pc * lx)) - f(ps * ly));
            const y = f(f(F[1] + f(ps * lx)) + f(pc * ly));
            const rc = f(f(pc * lc) - f(ps * ls));
            const rs = f(f(ps * lc) + f(pc * ls));
            this._childPoseX[c] = x;
            this._childPoseY[c] = y;
            this._childPoseC[c] = rc;
            this._childPoseS[c] = rs;
            const r = c < rowOf.length ? rowOf[c] : -1;
            if (r < 0 || r >= rows || rowIndex[r] !== c) continue;
            const type = rowType[r];
            if (type !== 0 && type !== 6) continue;
            const z = f(F[4] + this._childLocZ[c]);
            if (px[r] === x && py[r] === y && prc[r] === rc && prs[r] === rs && pz[r] === z) continue;
            px[r] = x;
            py[r] = y;
            prc[r] = rc;
            prs[r] = rs;
            pz[r] = z;
            POSE_F32[0] = z;
            POSE_F32[1] = rc;
            POSE_F32[2] = rs;
            aloftWords |= POSE_U32[0];
            turnWords |= (POSE_U32[1] ^ ONE_BITS) | POSE_U32[2];
            moved = true;
            if (type === 6 || sortY) {
                pose[0] = x;
                pose[1] = y;
                pose[2] = rc;
                pose[3] = rs;
                this._storeEntitySortY(type, c, pose, this._renderableY, r);
            }
        }
        if (moved) this._collectSame = false;
        if (aloftWords !== 0) this._poseSeen |= POSE_SEEN_ALOFT;
        if (turnWords !== 0) this._poseSeen |= POSE_SEEN_TURNED;
    }
}
