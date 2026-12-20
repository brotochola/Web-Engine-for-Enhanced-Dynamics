// RenderQueueLayout.js - Single source of truth for render queue SAB memory layout
//
// RENDER QUEUE PIPELINE:
//   sceneSharedBuffers.js (via Scene.init) allocates SABs using computeBufferSize()
//   pre_render_worker  creates write-views using createViews()
//   pixi_worker        creates read-views using createViews()
//
// SHADER LAYER (two-RT) PIPELINE:
//   1. pre_render_worker collects visible entities assigned to the layer
//   2. Resolves textures/animation, writes composite sortKey + pose to layer SAB
//   3. pixi_worker uploads InstancedSpriteBatch (CPU painter order when layer.ySort)
//   4. Shader layers: instanced Mesh → raw density RT → fullscreen look pass → output RT
//   5. Output RT (or mesh) displayed on stage at the layer's zIndex
//
// Adding a new field: add it to FIELDS, bump version. All consumers update automatically.

const FIELDS = [
    // name,        TypedArray constructor, bytes-per-element
    ['count',       Int32Array,             4,   1],  // always exactly 1 element
    // N-563: 1 when a sprite row of this frame repeats its texture: Pixi draws the queue with the programs that read one
    // without a line at each repeat's edge (repeatPrograms.js).
    ['repeats',     Uint32Array,            4,   1],
    ['x',           Float32Array,           4,   0],
    ['y',           Float32Array,           4,   0],
    ['scaleX',      Float32Array,           4,   0],
    ['scaleY',      Float32Array,           4,   0],
    ['rotC',        Float32Array,           4,   0],
    ['rotS',        Float32Array,           4,   0],
    // DX-WORLD3D: the row's height above the floor (px; Transform.z, an attached decoration's owner's), drawn that times
    // heightScaleY higher while its foot and sort line stay on the floor. 0 for every row with no height.
    ['z',           Float32Array,           4,   0],
    ['alpha',       Float32Array,           4,   0],
    ['tint',        Uint32Array,            4,   0],
    ['textureId',   Uint32Array,            4,   0],
    ['anchorX',     Float32Array,           4,   0],
    ['anchorY',     Float32Array,           4,   0],
    // Composite collector key (worldY*K+innerZ / -z / glow bias) — CPU painter when the layer y-sorts
    ['sortKey',     Float32Array,           4,   0],
    // World-space tile period in px; 0 = stretch. A u16 pair.
    ['repeatX',     Uint16Array,            2,   0],
    ['repeatY',     Uint16Array,            2,   0],
    // After the u16 pair (E-113): with textureId a u32, a u8 column before them put repeatY in count's L1 set at
    // capacities that are multiples of 1 024.
    ['type',        Uint8Array,             1,   0],
    // SPRITE_TILE_MODE; offset 0..65535 = UV 0..1; signed mul written by pre_render. N-271: u32, so that a face's 24-bit
    // codes (its normal, its height and innerZ: faceMap.js) ride in them; the packs send code / 65536 to the GPU.
    ['tileMode',    Uint8Array,             1,   0],
    ['tileOffsetU', Uint32Array,            4,   0],
    ['tileOffsetV', Uint32Array,            4,   0],
    ['tileMulX',    Float32Array,           4,   0],
    ['tileMulY',    Float32Array,           4,   0],
    // ShadowCaster height and anchor offsets. 0 height means this row casts nothing.
    ['shadowH',     Float32Array,           4,   0],
    ['shadowOffX',  Float32Array,           4,   0],
    ['shadowOffY',  Float32Array,           4,   0],
    // E-177: the row's statics key: a sprite row's entity index, 0xFFFFFFFF for a row whose statics have no entity
    // to stay with (written by the emit for every row of the main queue).
    ['key',         Uint32Array,            4,   0],
    // DX-GPUANIM phase 4: a keyed sprite row's animation record (src/render/animRecord.js), the statics' words 4 and 6
    // where the GPU picks its frame: the clock's start and loop bit, and the record word (0: the row shows its texture).
    // Written by the emit on the keyed queue only.
    ['animStart',   Uint32Array,            4,   0],
    ['animWord',    Uint32Array,            4,   0],
    // E-82: pre-render's count of full rewrites of the main queue's sprite statics (scale, anchor,
    // tint, alpha, texture, tile terms, row set and order). Unchanged across frames that only moved
    // poses, so Pixi can keep the statics it uploaded. 0: unknown (a layer queue), always rewrite.
    ['staticGen',   Uint32Array,            4,   1],
    // Last: a u8 column anywhere past textureId would put two columns in one L1 set (E-113).
    // DX-GPUANIM phase 6: the instances a keyed row the GPU expands takes (a piece root's: its clip's most layers), 0
    // for a plain row. Written by the emit in a frame with piece roots expanded on the GPU, stale in any other.
    ['pieces',      Uint8Array,             1,   0],
];

/**
 * Sibling SAB: Float32 zoom/x/y/rotation + Int32 poseReady (not stuffed in a float) + Int32 E-197 latency stamp + Uint32
 * DX-GPUANIM phase 4 animation clock (the clock time the frame's sprite frames were picked at: the GPU picks a keyed
 * sprite's frame at the same one), an Int32 (N-718) the logic frame it draws (logicCapture.js; 0: the live columns), then
 * (LW-6) the light pass's inputs in doubles (QUEUE_LIGHT), then (N-684) the frame's particle clock, a double.
 */
export const RENDER_QUEUE_POSE_READY_OFFSET = 16;
const RENDER_QUEUE_STAMP_OFFSET = 20;
export const RENDER_QUEUE_ANIM_CLOCK_OFFSET = 24;
/**
 * N-718: the logic frame the slot draws (preRenderWorker.js _latchCapture's held frame; 0: Transform's live columns), so
 * the debug overlay draws entities where the frame Pixi shows has them, not where logic's newest frame has them.
 */
export const RENDER_QUEUE_CAPTURE_FRAME_OFFSET = 28;
/** LW-6: where the light pass's inputs start (a double's place: 32). */
export const RENDER_QUEUE_LIGHT_INPUTS_OFFSET = 32;
/**
 * LW-6: the light pass's inputs a queue slot carries for the lighting worker, which reads them from the newest published
 * slot (pre-render writes them with the slot, preRenderWorker.js _writeLightInputs): the camera the frame was built with
 * (pre-render's _frameCamera*, in doubles: the stamp's view of the lamps and the light slot's header take it as it was),
 * the canvas, and the piece roots' instances the frame's emit left to the GPU (their caster rows hold the roots' codes).
 */
export const QUEUE_LIGHT = Object.freeze({ ZOOM: 0, X: 1, Y: 2, ROTATION: 3, CANVAS_W: 4, CANVAS_H: 5, PIECES: 6 });
export const RENDER_QUEUE_LIGHT_INPUT_DOUBLES = 7;
/**
 * N-684: the sim clock (ms) the frame's particles are drawn at: the clock of the logic frames whose poses its collect read
 * (latencyStamp.js logicDone, the least of the logic workers'), so a particle emitted by a later logic frame, at a later
 * place, is not born yet in it (the renderer draws a particle from its birth on). NaN: no logic frame out yet, or no
 * logic worker: the renderer draws at its own clock.
 */
export const RENDER_QUEUE_PARTICLE_CLOCK_OFFSET = RENDER_QUEUE_LIGHT_INPUTS_OFFSET + RENDER_QUEUE_LIGHT_INPUT_DOUBLES * 8;
export const RENDER_QUEUE_CAMERA_BYTES = RENDER_QUEUE_PARTICLE_CLOCK_OFFSET + 8;

/**
 * renderQueueSync's int32 words: [0] the newest published frame, [1] the frame Pixi gave back last, [2] (LW-6) the frame
 * pre-render has begun to write. Pre-render stores [2] when it picks the frame's slot (selectWriteBuffers), before it
 * writes any of it; the lighting worker, which reads frame P's slot while pre-render goes on, finds the slot rewritten when
 * [2] reached P + 2 after its reads (P's slot is the one frame P + 2 writes).
 */
export const RENDER_QUEUE_SYNC_READY = 0;
export const RENDER_QUEUE_SYNC_GIVEN_BACK = 1;
export const RENDER_QUEUE_SYNC_BEGUN = 2;
export const RENDER_QUEUE_SYNC_INTS = 3;
export const RENDER_QUEUE_SYNC_BYTES = RENDER_QUEUE_SYNC_INTS * 4;

/**
 * @param {SharedArrayBuffer|null|undefined} sab
 * @returns {{ camera: Float32Array, poseReady: Int32Array, stamp: Int32Array|null, animClock: Uint32Array|null,
 *   lightInputs: Float64Array|null, particleClock: Float64Array|null }|null}
 */
export function createRenderQueueCameraViews(sab) {
    if (!sab) return null;
    const lightEnd = RENDER_QUEUE_LIGHT_INPUTS_OFFSET + RENDER_QUEUE_LIGHT_INPUT_DOUBLES * 8;
    return {
        camera: new Float32Array(sab, 0, 4),
        poseReady: new Int32Array(sab, RENDER_QUEUE_POSE_READY_OFFSET, 1),
        stamp: sab.byteLength >= RENDER_QUEUE_STAMP_OFFSET + 4 ? new Int32Array(sab, RENDER_QUEUE_STAMP_OFFSET, 1) : null,
        animClock: sab.byteLength >= RENDER_QUEUE_ANIM_CLOCK_OFFSET + 4 ? new Uint32Array(sab, RENDER_QUEUE_ANIM_CLOCK_OFFSET, 1) : null,
        captureFrame: sab.byteLength >= RENDER_QUEUE_CAPTURE_FRAME_OFFSET + 4
            ? new Int32Array(sab, RENDER_QUEUE_CAPTURE_FRAME_OFFSET, 1)
            : null,
        lightInputs: sab.byteLength >= lightEnd
            ? new Float64Array(sab, RENDER_QUEUE_LIGHT_INPUTS_OFFSET, RENDER_QUEUE_LIGHT_INPUT_DOUBLES)
            : null,
        particleClock: sab.byteLength >= RENDER_QUEUE_PARTICLE_CLOCK_OFFSET + 8
            ? new Float64Array(sab, RENDER_QUEUE_PARTICLE_CLOCK_OFFSET, 1)
            : null,
    };
}

/**
 * Copy the camera of the newest published queue: the one Pixi draws (follow
 * snapped to the packed pose, world clamp and shake applied). Pre-render
 * rewrites the slot of frame `ready` only for frame `ready + 2`, which it
 * starts after publishing `ready + 1`, so a ready count unchanged across the
 * copy proves the copy is whole.
 * @param {Int32Array} sync renderQueueSync ([0] = ready frame)
 * @param {{camera: Float32Array}} a slot 0 views (odd frames)
 * @param {{camera: Float32Array}} b slot 1 views (even frames)
 * @param {{zoom: number, x: number, y: number, rotation: number}} out
 * @returns {number} the frame copied, or 0 when none is published (out untouched)
 */
export function readQueueCamera(sync, a, b, out) {
    for (let attempt = 0; attempt < 4; attempt++) {
        const ready = Atomics.load(sync, 0);
        if (ready <= 0) return 0;
        const cam = ((ready - 1) & 1) === 0 ? a.camera : b.camera;
        out.zoom = cam[0];
        out.x = cam[1];
        out.y = cam[2];
        out.rotation = cam[3] || 0;
        if (Atomics.load(sync, 0) === ready) return ready;
    }
    return 0;
}

/**
 * Copy the camera of the frame Pixi is drawing as the frame is published: the newest, or, while Pixi is a frame behind
 * (it gives a frame back, renderQueueSync[1], once it presented it), the one after the last it gave back. The debug
 * canvas, which draws as each frame is published, takes this one; readQueueCamera's newest drew a frame early then.
 * Pre-render writes a frame's slot again only for the frame two later, which it starts after publishing the one between
 * and once Pixi gave the frame back, so neither count changed across the copy proves the copy is whole.
 * @param {Int32Array} sync renderQueueSync ([0] = ready frame, [1] = the frame Pixi gave back last)
 * @param {{camera: Float32Array}} a slot 0 views (odd frames)
 * @param {{camera: Float32Array}} b slot 1 views (even frames)
 * @param {{zoom: number, x: number, y: number, rotation: number}} out
 * @returns {number} the frame copied, or 0 when none is published (out untouched)
 */
export function readDrawnQueueCamera(sync, a, b, out) {
    for (let attempt = 0; attempt < 4; attempt++) {
        const ready = Atomics.load(sync, 0);
        if (ready <= 0) return 0;
        const givenBack = Atomics.load(sync, 1);
        const frame = givenBack + 1 < ready ? givenBack + 1 : ready;
        const cam = ((frame - 1) & 1) === 0 ? a.camera : b.camera;
        out.zoom = cam[0];
        out.x = cam[1];
        out.y = cam[2];
        out.rotation = cam[3] || 0;
        if (Atomics.load(sync, 0) === ready && Atomics.load(sync, 1) === givenBack) return frame;
    }
    return 0;
}

/**
 * E-113: where the next column starts, from the queue's base. Each column begins one cache line past a
 * line boundary: at a capacity that is a multiple of 1 024 the float columns are a multiple of 4 KB apart,
 * and starting each on the boundary put every column of a row in one L1 set (the C emit ran 2.4× slower
 * at 32 768 rows than at 33 000).
 */
function nextColumn(offset) { return ((offset + 63) & ~63) + 64; }

export function computeBufferSize(maxItems) {
    let offset = 0;
    for (let i = 0; i < FIELDS.length; i++) {
        const [, , bpe, fixed] = FIELDS[i];
        const count = fixed || maxItems;
        offset += count * bpe;
        if (i < FIELDS.length - 1) offset = nextColumn(offset);
    }
    return offset;
}

/** The queue's views on `sab`, from byte `base` (a region of the render-queue memory, or 0). */
export function createViews(sab, maxItems, base = 0) {
    const views = {};
    const at = base | 0;
    let offset = 0;
    for (let i = 0; i < FIELDS.length; i++) {
        const [name, TypedArrayCtor, bpe, fixed] = FIELDS[i];
        const count = fixed || maxItems;
        views[name] = new TypedArrayCtor(sab, at + offset, count);
        offset += count * bpe;
        if (i < FIELDS.length - 1) offset = nextColumn(offset);
    }
    // The CPU painter sorts the keys' bit patterns. One alias per queue, made
    // here: building it at pack time made one per frame (review G3).
    const sk = views.sortKey;
    views.sortKeyU32 = new Uint32Array(sk.buffer, sk.byteOffset, sk.length);
    return views;
}
