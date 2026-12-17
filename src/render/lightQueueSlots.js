// LW-6 (LIGHTING_WORKER_PLAN.md): the lighting worker's view of the render queue it reads behind pre-render. Pre-render
// writes frame F into slot (F - 1) & 1 and publishes F in renderQueueSync[0]; the worker takes the newest published frame,
// reads that slot's rows (as the pack kernel's columns: gpuPackClient.js GPU_PACK_COLUMNS, the key and the type) and the
// light pass's inputs the slot carries (renderQueueLayout.js QUEUE_LIGHT: the camera in doubles, the canvas, the piece
// roots' instances), and checks renderQueueSync[2], the frame pre-render has begun to write, after its reads: the slot of
// P is the one frame P + 2 writes, so a begun frame of P + 2 or more says the reads may be torn (rewritten).

import {
    QUEUE_LIGHT, RENDER_QUEUE_SYNC_BEGUN, RENDER_QUEUE_SYNC_INTS, RENDER_QUEUE_SYNC_READY,
    createRenderQueueCameraViews, createViews,
} from './renderQueueLayout.js';
import { GPU_PACK_COLUMNS } from '../wasm/kernelTables.js';

const EMPTY_I32 = new Int32Array(0);
const EMPTY_F64 = new Float64Array(0);

/** A slot's rows as the pack kernel reads them: GPU_PACK_COLUMNS, the key and the type, and the rows' count. */
function slotRows(views) {
    const q = { count: 0, key: views.key, type: views.type, sortKey: views.sortKey, sortKeyU32: views.sortKeyU32 };
    for (const name of GPU_PACK_COLUMNS) q[name] = views[name];
    return q;
}

/** The render queue's two slots as the lighting worker reads them (see the top of this file). */
export class LightQueueSlots {
    constructor() {
        /** renderQueueSync: [ready, given back, begun] (empty before a scene with a render queue binds it). */
        this.sync = EMPTY_I32;
        /** Each slot's rows (slotRows), null before a bind. */
        this._rows = [null, null];
        /** Each slot's count word (renderQueueLayout's `count`). */
        this._counts = [EMPTY_I32, EMPTY_I32];
        /** Each slot's light inputs (QUEUE_LIGHT doubles; empty: the camera block has none). */
        this.inputs = [EMPTY_F64, EMPTY_F64];
    }

    /** Whether a scene's render queue is bound. */
    get bound() {
        return this.sync.length !== 0;
    }

    /**
     * A scene's render queue (the init data's renderQueue: maxItems, sync, dataA/B and their bytes, cameraA/B).
     * @returns {boolean} whether it is bound (a queue whose sync has no begun word, or a camera block without the light
     *   inputs, is not: the worker could not tell a torn read)
     */
    bind(rq) {
        this.unbind();
        if (!rq || !rq.sync || !rq.dataA || !rq.dataB || !rq.cameraA || !rq.cameraB) return false;
        const sync = new Int32Array(rq.sync);
        if (sync.length < RENDER_QUEUE_SYNC_INTS) return false;
        const data = [rq.dataA, rq.dataB];
        const bytes = [rq.dataAByte | 0, rq.dataBByte | 0];
        const cameras = [rq.cameraA, rq.cameraB];
        for (let s = 0; s < 2; s++) {
            const cam = createRenderQueueCameraViews(cameras[s]);
            if (cam === null || cam.lightInputs === null) {
                this.unbind();
                return false;
            }
            const views = createViews(data[s], rq.maxItems | 0, bytes[s]);
            this._rows[s] = slotRows(views);
            this._counts[s] = views.count;
            this.inputs[s] = cam.lightInputs;
        }
        this.sync = sync;
        return true;
    }

    /** The scene's end: its views go. */
    unbind() {
        this.sync = EMPTY_I32;
        this._rows = [null, null];
        this._counts = [EMPTY_I32, EMPTY_I32];
        this.inputs = [EMPTY_F64, EMPTY_F64];
    }

    /** The newest published frame (0: none yet). */
    ready() {
        return Atomics.load(this.sync, RENDER_QUEUE_SYNC_READY);
    }

    /**
     * LW-8: a wait for a publish newer than frame `frame` (Atomics.waitAsync on the ready word, which pre-render notifies
     * to every waiter), `ms` at most. Its result: `{ async: false }` when one is there already, else a promise in `value`.
     */
    waitForPublish(frame, ms) {
        return Atomics.waitAsync(this.sync, RENDER_QUEUE_SYNC_READY, frame, ms);
    }

    /** The frame pre-render has begun to write (0: none yet). */
    begun() {
        return Atomics.load(this.sync, RENDER_QUEUE_SYNC_BEGUN);
    }

    /** Whether frame `frame`'s slot may have been rewritten since it was published: pre-render began frame + 2. */
    torn(frame) {
        return this.begun() - frame >= 2;
    }

    /** Frame `frame`'s slot's rows, their count read now. */
    rows(frame) {
        const s = (frame - 1) & 1;
        const q = this._rows[s];
        q.count = this._counts[s][0] | 0;
        return q;
    }

    /**
     * Frame `frame`'s slot's light inputs into `camera` ([zoom, x, y, rotation]) and `canvas` ([width, height]).
     * @returns {boolean} whether the frame's emit left piece roots to the GPU (their caster rows hold the roots' codes)
     */
    readInputs(frame, camera, canvas) {
        const v = this.inputs[(frame - 1) & 1];
        camera[0] = v[QUEUE_LIGHT.ZOOM];
        camera[1] = v[QUEUE_LIGHT.X];
        camera[2] = v[QUEUE_LIGHT.Y];
        camera[3] = v[QUEUE_LIGHT.ROTATION];
        canvas[0] = v[QUEUE_LIGHT.CANVAS_W];
        canvas[1] = v[QUEUE_LIGHT.CANVAS_H];
        return v[QUEUE_LIGHT.PIECES] > 0;
    }
}
