// LW-6 (LIGHTING_WORKER_PLAN.md): where the lighting worker's walls' sweep reads the drawn poses (wallRowsPass.js
// WallPoseSource). The newest pose physics published, latched at the sweep's start with no interpolation (the worker
// draws nothing between two publishes, and the walls' rows are a frame or two old anyway); a body-less entity, a child
// among them, at its live Transform. Physics writes the buffer a reader latched only for the publish after the next
// (weedjsPost.js publishPose copies into buffer `frame & 1`, then stores the new frame), so the sweep's poses held
// still unless the published frame moved two past the latched one while it ran (_posesTorn): then its rows are not
// published. The copy comes before its store: a check that falls inside that copy (tens of microseconds a publish, and
// only after a first publish during the same sweep) does not see it, and some bodies read then are two physics frames
// newer, no further off than the rows' own age. One publish past the latched one would close that window, at the cost
// of a sweep thrown away whenever physics publishes during one.

import { Transform as TransformImport } from '../../components/transform.js';
import { RigidBody } from '../../components/rigidBody.js';
import { poseRotationLive } from '../../box2d/box2dBodySync.js';

// Hot code reads these as module consts, not imports (preRenderWorker.js says why).
const Transform = TransformImport;

const EMPTY_I32 = new Int32Array(0);
const EMPTY_F32 = new Float32Array(0);
const EMPTY_U8 = new Uint8Array(0);

/** The walls' sweep's pose source in the lighting worker (see the top of this file). */
export class WallPoseLatch {
    constructor() {
        // ---- The published pose (AbstractWorker's poseSync and poseBuffers: [x, y, rotC, rotS] views), bound at init.
        this._sync = EMPTY_I32;
        this._buffers = [null, null];
        // ---- WallPoseSource (wallRowsPass.js): the latched publish, empty without physics or before its first publish.
        this._poseX = EMPTY_F32;
        this._poseY = EMPTY_F32;
        this._poseRotC = EMPTY_F32;
        this._poseRotS = EMPTY_F32;
        // The publish before it: the gather's table names them, and reads them only to interpolate, which it does not.
        this._prevPoseX = EMPTY_F32;
        this._prevPoseY = EMPTY_F32;
        this._prevPoseRotC = EMPTY_F32;
        this._prevPoseRotS = EMPTY_F32;
        /** The bodies physics publishes (RigidBody.active), empty without physics. */
        this._rbActive = EMPTY_U8;
        this.interpolatePhysicsPose = false;
        this._poseAlpha = 1;
        // DX-PARENT: no child is composed here; a child is drawn at its live Transform (_childMark all 0).
        this._childMark = new Uint8Array(0);
        this._childPose = new Float64Array(0);
        /** The publish latched (0: none). */
        this.latched = 0;
    }

    /**
     * A scene's published pose: the worker's poseSync and poseBuffers (AbstractWorker._bindPosePublish), and its entities.
     * @param {Int32Array|null} sync
     * @param {Array<{x: Float32Array, y: Float32Array, rotC: Float32Array, rotS: Float32Array}|null>} buffers
     * @param {number} entities
     */
    bind(sync, buffers, entities) {
        this._sync = sync !== null && buffers[0] !== null ? sync : EMPTY_I32;
        this._buffers = [buffers[0], buffers[1]];
        this._childMark = new Uint8Array(Math.max(0, entities | 0));
        this.unlatch();
    }

    /** The scene's end: its views go. */
    unbind() {
        this._sync = EMPTY_I32;
        this._buffers = [null, null];
        this._childMark = new Uint8Array(0);
        this.unlatch();
    }

    /** No pose latched (every entity at its live Transform). */
    unlatch() {
        this._poseX = EMPTY_F32;
        this._poseY = EMPTY_F32;
        this._poseRotC = EMPTY_F32;
        this._poseRotS = EMPTY_F32;
        this._prevPoseX = EMPTY_F32;
        this._prevPoseY = EMPTY_F32;
        this._prevPoseRotC = EMPTY_F32;
        this._prevPoseRotS = EMPTY_F32;
        this._rbActive = EMPTY_U8;
        this.latched = 0;
    }

    /** Latch the newest publish (none: every entity at its live Transform). */
    latch() {
        this.unlatch();
        const sync = this._sync;
        if (sync.length === 0) return;
        const ready = Atomics.load(sync, 0);
        if (!(ready > 0)) return;
        const buf = this._buffers[(ready - 1) & 1];
        if (buf === null) return;
        this._poseX = buf.x;
        this._poseY = buf.y;
        this._poseRotC = buf.rotC;
        this._poseRotS = buf.rotS;
        if (ready >= 2) {
            const prev = this._buffers[ready & 1];
            this._prevPoseX = prev.x;
            this._prevPoseY = prev.y;
            this._prevPoseRotC = prev.rotC;
            this._prevPoseRotS = prev.rotS;
        }
        this._rbActive = RigidBody.active || EMPTY_U8;
        this.latched = ready;
    }

    /** Whether physics may have rewritten the latched buffer since the latch: it published two frames past it. */
    _posesTorn() {
        const latched = this.latched;
        return latched > 0 && Atomics.load(this._sync, 0) - latched >= 2;
    }

    /** The drawn [x, y, rotC, rotS] of entity idx: its latched body pose, else its live Transform. */
    _displayPose(idx, out) {
        const poseX = this._poseX;
        const rb = this._rbActive;
        const poseRotC = this._poseRotC;
        const poseRotS = this._poseRotS;
        if (poseX.length !== 0 && rb.length !== 0 && rb[idx] && poseRotationLive(poseRotC[idx], poseRotS[idx])) {
            out[0] = poseX[idx];
            out[1] = this._poseY[idx];
            out[2] = poseRotC[idx];
            out[3] = poseRotS[idx];
            return;
        }
        out[0] = Transform.x[idx];
        out[1] = Transform.y[idx];
        const rotC = Transform.rotC;
        const rotS = Transform.rotS;
        out[2] = rotC && rotC[idx] !== undefined ? rotC[idx] : 1;
        out[3] = rotS ? (rotS[idx] || 0) : 0;
    }
}
