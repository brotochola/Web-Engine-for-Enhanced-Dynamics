/**
 * N-701: the logic frames' capture, a ring of CAPTURE_SLOTS copies of where every entity is and of the camera, which
 * the last logic worker to end a frame writes (logicWorker.js _captureFrame) and pre-render draws from (preRenderWorker.js
 * _latchCapture): the frame whose logic began half a frame or more before pre-render's own (poseSlots.js pickFrameByTime), the one of
 * the vsync before. Logic, physics and pre-render all wake on the vsync and none waits for another (E-661); pre-render
 * read the positions logic writes live, so in a light scene whether logic's frame of this vsync had ended was a coin
 * toss, and the drawn camera, latched first, came from another frame than the entity it follows: half the frames drew a
 * frame twice or skipped one, and the followed entity shook on the screen (R-2970).
 *
 * A slot: Transform's x, y, rotC, rotS, z (float32), life (int32) and active (uint8) of every entity, in the render-queue
 * memory (the collect kernel reads them in place: wasmMemoryMap.js logicPoseA..C), and in the header (logicPoseHeader),
 * the camera's words (Camera._data), the input stamp logic acted on in the frame (E-197, latencyStamp.js STAMP_LOGIC: the
 * picture of a held frame shows that input, not the one logic acts on now) and logic's simulation clock of the frame.
 * Pre-render holds one slot for its frame
 * (HELD); logic skips a capture that would write it. No engine imports (poseSlots.js and transformLayout.js import
 * nothing): the memory map and both workers read it.
 *
 * E-692: the pose is written only through Transform's methods and the entity's setters, which mark the entity moved
 * (a byte each, after the value). E-699: a mark a column group, Transform._poseMoved for x and y, _poseTurned for rotC,
 * rotS and z (the rotation and the height), so an entity that only moved copies 8 of its 20 bytes. A capture takes the
 * marks into each entity's pending bits (Transform._posePending: bit s, slot s lacks the entity's x and y of now; bit
 * 3 + s, its rotC, rotS and z), then copies a group only where its slot's bit is set, and clears the bit: an entity that
 * moves once is copied once into each slot, then no more.
 * E-697: that copy is wasm/captureMarks.c's (sixteen entities a block in SIMD), handed in by bindCaptureKernel; without
 * it every capture copies every live pose. E-701: a byte a chunk of 4 096 entities (Transform._posePendingChunks) says
 * which slots any entity of the chunk may be pending in, set where the marks are taken, cleared for slot s by a copy
 * that covered the whole chunk: a chunk with none for the slot reads only its marks (a still world, two bytes an
 * entity). The
 * classes with a body (physics moves them, unmarked) are copied whole, as is everything in the ring's first frames, for
 * a ring after a pause or a rebind (WHOLE), and in a capture made while another logic worker may still be writing (late).
 *
 * N-714: each slot has too, in a buffer of their own (bindCaptureLocals: outside the engine block, which shares Box2D's
 * 2 GB), the local pose (Transform's localX, localY, localRotation, localZ) of each body-less child under a body
 * (bindCaptureChildren), with the frame it was copied in. Pre-render draws such a child on its parent's
 * drawn pose (physics' latched one), so it composes it itself, and with the live local pose it drew it one or two logic
 * ticks ahead of its parent when logic animates that pose every tick: it takes the held frame's instead. Only those
 * children are copied (the others are drawn at the pose the slot already holds), and only in the captures that follow a
 * write of a local pose (Transform._localWritten: the word LINK_LOCAL_WRITES, LOCAL_WRITE_CAPTURES of them): a scene
 * whose local poses stay still copies none. A frame without a child's copy leaves pre-render the live local pose: the
 * frame's own, unless a write began after a still spell (one or two frames a tick ahead) or went into the column
 * without the setters.
 *
 * E-721: and, in a scene with static scenery, the counts of its blocks of ids (staticScenery.js staticBlocks), copied before
 * the poses into a buffer of their own (bindCaptureStatics): pre-render's grid of it (staticSceneryGrid.js) looks again
 * at the blocks whose count in the held frame moved, in that frame's columns.
 */
import { pickFrameByTime } from './poseSlots.js';
import { LINK_LIST_COUNT, LINK_LOCAL_WRITES, PENDING_CHUNK_SHIFT, pendingChunkCount } from '../components/transformLayout.js';

export const CAPTURE_SLOTS = 3;

/** The header's Int32 words: READY the newest frame captured, HELD the one pre-render draws in its frame (0: none),
 * TIME_0..2 when each slot's logic frame began (poseSlots.js poseTimeOf; 0: none, a lockstep frame), LIVES_0..2
 * Transform's count of lives ended (transformLayout.js LINK_LIVES_ENDED) as each slot's copy began, PAUSED 1 while
 * logic's loop is paused (setCapturePaused; a capture clears it), WHOLE (E-692) the captures left that copy every live
 * entity's pose whatever its marks say (after a pause, a rebind: wholeCaptures). */
export const CAPTURE_SYNC = Object.freeze({
  READY: 0,
  HELD: 1,
  TIME_0: 2,
  TIME_1: 3,
  TIME_2: 4,
  LIVES_0: 5,
  LIVES_1: 6,
  LIVES_2: 7,
  PAUSED: 8,
  WHOLE: 9,
});
/** Even: the slots' clocks (Float64) after the words stay on 8 bytes. */
const SYNC_WORDS = 10;
/** Camera._data's floats (camera.js: zoom, x, y, follow fields, rotation, deadzone, shake, the lock's word). */
export const CAPTURE_CAMERA_FLOATS = 17;
/** The camera's floats, then (E-197) the frame's input stamp (Int32) in the word after them. */
const CAMERA_BYTES = 72;
const STAMP_BYTE = CAPTURE_CAMERA_FLOATS * 4;
/** After the clock (Float64): the static scenery counter (staticScenery.js) read before the copy, then 4 bytes free. */
const STATIC_GEN_BYTE = CAMERA_BYTES + 8;
const SLOT_HEADER_BYTES = CAMERA_BYTES + 16;
/** The header's bytes (region logicPoseHeader, on 8 bytes). */
export const CAPTURE_HEADER_BYTES = SYNC_WORDS * 4 + CAPTURE_SLOTS * SLOT_HEADER_BYTES;
/** The columns a slot holds, in its order. */
const COLUMNS = ['x', 'y', 'rotC', 'rotS', 'z', 'life', 'active'];
/** Two spans of live entities closer than this (entities) are copied as one: a call costs more than their gap's bytes. */
const SPAN_GAP = 64;
/** E-692: the pose columns a slot copies (x, y, rotC, rotS, z), each with captureSources' pair; then the marks' four. */
const POSE_COLUMNS = 5;
const SOURCES_WORDS = COLUMNS.length * 2;
/**
 * E-692, E-699: the marks of x and y, the pending bits, the marks of rotC, rotS and z; E-701: the pending summary, a byte
 * a chunk of entities. Their pairs in this order.
 */
const MARK_COLUMNS = ['_poseMoved', '_posePending', '_poseTurned', '_posePendingChunks'];
/** E-701: the pending summary's index of a word of marks (four entities). */
const CHUNK_OF_WORD = PENDING_CHUNK_SHIFT - 2;
/**
 * Each byte of a word of marks or pending bits: 0x01010101 times a byte's bits. A mark is 1: only a byte's low bit is
 * taken (a byte another scene left in the memory could carry into its neighbour's bits when multiplied).
 */
const BYTES_OF_WORD = 0x01010101;
/** The pending bits of an entity just moved: every slot lacks its x and y. */
const ALL_SLOTS = (1 << CAPTURE_SLOTS) - 1;
/** E-699: the pending bits of an entity just turned: every slot lacks its rotC, rotS and z (bits 3 + s). */
const ALL_SLOTS_TURNED = ALL_SLOTS << CAPTURE_SLOTS;
/** A word's pending bits (another scene's bytes may hold more: never read). */
const PENDING = (ALL_SLOTS | ALL_SLOTS_TURNED) * BYTES_OF_WORD;

/** A slot's bytes in the render-queue memory for `entities` entities: seven columns, each on 8 bytes. */
export function captureSlotBytes(entities) {
  const n = entities | 0;
  const f = (n * 4 + 7) & ~7;
  return f * 6 + ((n + 7) & ~7);
}

/** N-714: a slot's local pose columns: localX, localY, localRotation, localZ, then the frame each was copied in. */
const LOCAL_COLUMNS = 5;

/**
 * N-714: the bytes from one local pose column to the next, for `entities` entities: on a cache line, and a line past
 * the end of the one before, so columns a multiple of 4 KB long do not start at one address mod 4 KB (E-691).
 */
function localStride(entities) {
  return (((entities | 0) * 4 + 63) & ~63) + 64;
}

/** N-714: the bytes of the buffer bindCaptureLocals binds for `entities` entities (every slot's local pose columns). */
export function captureLocalBytes(entities) {
  return CAPTURE_SLOTS * LOCAL_COLUMNS * localStride(entities);
}

/** E-721: the Int32s from one slot's copy of `blocks` counts to the next: on a cache line, a line apart (E-691). */
function staticsStride(blocks) {
  return ((blocks + 15) & ~15) + 16;
}

/** E-721: the bytes of the buffer bindCaptureStatics binds for `blocks` counts (staticScenery.js staticBlocks). */
export function captureStaticsBytes(blocks) {
  return blocks > 0 ? CAPTURE_SLOTS * staticsStride(blocks) * 4 : 0;
}

/** The slot frame `frame` (1, 2, …) is captured into. */
export function captureSlotOf(frame) {
  return (frame - 1) % CAPTURE_SLOTS;
}

/**
 * The ring's views on `buffer` (the render-queue memory's): its header at `headerByte`, each slot at `bytes[s]`, for
 * `entities` entities. Null when the memory has no slots.
 * @param {ArrayBufferLike} buffer
 * @param {number} headerByte
 * @param {number[]} bytes
 * @param {number} entities
 * The entities are one range until setCaptureRanges gives the scene's classes.
 * @returns {{ sync: Int32Array, mem: Uint8Array, words: Uint32Array, ranges: Int32Array, spans: Int32Array,
 *   slotBytes: Int32Array, slots: Array<{ x: Float32Array, y: Float32Array,
 *   rotC: Float32Array, rotS: Float32Array, z: Float32Array, life: Int32Array, active: Uint8Array,
 *   localX: Float32Array, localY: Float32Array, localRotation: Float32Array, localZ: Float32Array,
 *   localFrame: Int32Array, camera: Float32Array, stamp: Int32Array, sim: Float64Array,
 *   staticGen: Int32Array, staticBlocks: Int32Array }> }|null}
 */
export function bindCapture(buffer, headerByte, bytes, entities) {
  const n = entities | 0;
  if (!buffer || !(headerByte > 0) || !bytes || bytes.length !== CAPTURE_SLOTS || !(n > 0) || bytes.some((b) => !(b > 0))) {
    return null;
  }
  const f = (n * 4 + 7) & ~7;
  const slots = [];
  const slotBytes = new Int32Array(CAPTURE_SLOTS);
  for (let s = 0; s < CAPTURE_SLOTS; s++) {
    const at = bytes[s];
    slotBytes[s] = at;
    const h = headerByte + SYNC_WORDS * 4 + s * SLOT_HEADER_BYTES;
    slots.push({
      x: new Float32Array(buffer, at, n),
      y: new Float32Array(buffer, at + f, n),
      rotC: new Float32Array(buffer, at + f * 2, n),
      rotS: new Float32Array(buffer, at + f * 3, n),
      z: new Float32Array(buffer, at + f * 4, n),
      life: new Int32Array(buffer, at + f * 5, n),
      active: new Uint8Array(buffer, at + f * 6, n),
      // N-714: none until bindCaptureLocals.
      localX: new Float32Array(0),
      localY: new Float32Array(0),
      localRotation: new Float32Array(0),
      localZ: new Float32Array(0),
      localFrame: new Int32Array(0),
      camera: new Float32Array(buffer, h, CAPTURE_CAMERA_FLOATS),
      stamp: new Int32Array(buffer, h + STAMP_BYTE, 1),
      sim: new Float64Array(buffer, h + CAMERA_BYTES, 1),
      staticGen: new Int32Array(buffer, h + STATIC_GEN_BYTE, 1),
      // E-721: none until bindCaptureStatics.
      staticBlocks: new Int32Array(0),
    });
  }
  return {
    sync: new Int32Array(buffer, headerByte, SYNC_WORDS),
    mem: new Uint8Array(buffer),
    words: new Uint32Array(buffer, 0, buffer.byteLength >> 2),
    ranges: Int32Array.of(0, n),
    /** E-692: per range, 1 when its poses are copied whole (a class with a body, entities of no class), 0 by marks. */
    rangeWhole: Uint8Array.of(1),
    spans: new Int32Array(2),
    /** E-692: per span (findSpans), its range's rangeWhole. */
    spanWhole: new Uint8Array(1),
    /** E-697: wasm/captureMarks.c's capture_marked_span on this memory (bindCaptureKernel); null: no copy by marks. */
    markSpan: null,
    // N-714 (bindCaptureChildren): the published child list (Transform.childList) and the link words with its count,
    // Transform.parent, RigidBody.active and the local pose columns; childBody empty: no child's local pose is copied.
    childList: new Int32Array(0),
    childWords: new Int32Array(0),
    childParent: new Uint16Array(0),
    childBody: new Uint8Array(0),
    childLocalX: new Float32Array(0),
    childLocalY: new Float32Array(0),
    childLocalRotation: new Float32Array(0),
    childLocalZ: new Float32Array(0),
    /** E-721 (bindCaptureStatics): the live counts of the static scenery's blocks; empty: none copied. */
    staticBlocks: new Int32Array(0),
    slotBytes,
    slots,
  };
}

/**
 * N-714, both sides: each slot's local pose columns on `buffer` (a SharedArrayBuffer of captureLocalBytes for the
 * capture's entities, or a view of that many bytes: WS-7, the scene's buffers.captureLocals, the captureLocals region of
 * the engine block); none with a buffer too small or none (nothing copied, and pre-render composes every child with its
 * live local pose).
 * @param {NonNullable<ReturnType<typeof bindCapture>>} capture
 * @param {ArrayBufferLike | ArrayBufferView | null} buffer
 */
export function bindCaptureLocals(capture, buffer) {
  const n = capture.slots[0].x.length;
  const stride = localStride(n);
  const fits = !!buffer && buffer.byteLength >= captureLocalBytes(n);
  const view = !!buffer && ArrayBuffer.isView(buffer);
  const base = view ? buffer.byteOffset : 0;
  const store = view ? buffer.buffer : buffer;
  for (let s = 0; s < CAPTURE_SLOTS; s++) {
    const slot = capture.slots[s];
    const at = base + s * LOCAL_COLUMNS * stride;
    slot.localX = fits ? new Float32Array(store, at, n) : new Float32Array(0);
    slot.localY = fits ? new Float32Array(store, at + stride, n) : new Float32Array(0);
    slot.localRotation = fits ? new Float32Array(store, at + stride * 2, n) : new Float32Array(0);
    slot.localZ = fits ? new Float32Array(store, at + stride * 3, n) : new Float32Array(0);
    slot.localFrame = fits ? new Int32Array(store, at + stride * 4, n) : new Int32Array(0);
  }
}

/**
 * E-721, both sides: the live counts of the static scenery's blocks (staticScenery.js staticBlocks) and each slot's copy of
 * them on `buffer` (captureStaticsBytes; none in a scene without static types).
 * @param {NonNullable<ReturnType<typeof bindCapture>>} capture
 * @param {Int32Array} blocks
 * @param {SharedArrayBuffer | null} buffer
 */
export function bindCaptureStatics(capture, blocks, buffer) {
  const n = buffer ? blocks.length : 0;
  capture.staticBlocks = blocks.subarray(0, n);
  capture.slots.forEach((slot, s) => {
    slot.staticBlocks = n > 0 ? new Int32Array(buffer, s * staticsStride(n) * 4, n) : new Int32Array(0);
  });
}

/**
 * N-714, logic's side: the columns a capture copies the local pose of the body-less children under a body from. `cols`:
 * Transform (childList, links, parent, localX, localY, localRotation, localZ; links' LINK_LOCAL_WRITES says when);
 * `body`: RigidBody.active (empty in a scene without bodies: nothing copied). A column shorter than the slot's entities
 * binds nothing, as do slots without their local pose columns (bindCaptureLocals).
 * @param {NonNullable<ReturnType<typeof bindCapture>>} capture
 * @param {{ childList: Int32Array, links: Int32Array, parent: Uint16Array | Uint32Array, localX: Float32Array,
 *   localY: Float32Array, localRotation: Float32Array, localZ: Float32Array }} cols
 * @param {Uint8Array | null} body
 */
export function bindCaptureChildren(capture, cols, body) {
  const n = capture.slots[0].x.length;
  const columns = [cols.parent, cols.localX, cols.localY, cols.localRotation, cols.localZ];
  const whole = !!body && body.length > 0 && !!cols.childList && !!cols.links &&
    cols.links.length > LINK_LOCAL_WRITES && capture.slots[0].localFrame.length === n &&
    columns.every((col) => !!col && col.length >= n);
  capture.childList = whole ? cols.childList : new Int32Array(0);
  capture.childWords = whole ? cols.links : new Int32Array(0);
  capture.childParent = whole ? cols.parent : new Uint16Array(0);
  capture.childBody = whole ? body : new Uint8Array(0);
  capture.childLocalX = whole ? cols.localX : new Float32Array(0);
  capture.childLocalY = whole ? cols.localY : new Float32Array(0);
  capture.childLocalRotation = whole ? cols.localRotation : new Float32Array(0);
  capture.childLocalZ = whole ? cols.localZ : new Float32Array(0);
}

/**
 * E-697: copy the spans by marks with `markSpan`, wasm/captureMarks.c's capture_marked_span instantiated on the memory
 * of capture.mem (src/util/captureMarksClient.js); null, every capture copies every live pose. The marks' state is
 * kept for the kernel, so bind it before captureSources (whose rebind asks for a ring of whole copies).
 * @param {NonNullable<ReturnType<typeof bindCapture>>} capture
 * @param {Function | null} markSpan
 */
export function bindCaptureKernel(capture, markSpan) {
  capture.markSpan = typeof markSpan === 'function' ? markSpan : null;
}

/**
 * Logic's side: the entity ranges a capture looks for live entities in, the scene's classes' [startIndex, endIndex)
 * (logicWorker.js registeredClasses), sorted; the entities of no class, if any, a range each stretch. A class's free
 * list hands out slots from the top of its range, so its live entities sit at one end and a pool sized for a crowd
 * leaves most of the range never spawned (Predator crowd 1: 17 577 live of 43 625). E-692: a class with `copyWhole`
 * (one with a body: physics moves it, unmarked) has its poses copied whole, as have the entities of no class; the others'
 * by their marks.
 * @param {NonNullable<ReturnType<typeof bindCapture>>} capture
 * @param {Array<{ startIndex: number, endIndex: number, copyWhole?: boolean }>|null} classes
 */
export function setCaptureRanges(capture, classes) {
  const n = capture.slots[0].x.length;
  const list = [];
  for (const c of classes || []) {
    const from = Math.max(0, c.startIndex | 0);
    const to = Math.min(n, c.endIndex | 0);
    if (to > from) list.push([from, to, c.copyWhole === true ? 1 : 0]);
  }
  list.sort((a, b) => a[0] - b[0]);
  const out = [];
  const whole = [];
  let at = 0;
  for (const [from, to, copyWhole] of list) {
    if (from > at) {
      out.push(at, from);
      whole.push(1);
    }
    const start = from > at ? from : at;
    if (to > start) {
      out.push(start, to);
      whole.push(copyWhole);
      at = to;
    }
  }
  if (at < n) {
    out.push(at, n);
    whole.push(1);
  }
  capture.ranges = Int32Array.from(out);
  capture.rangeWhole = Uint8Array.from(whole);
  capture.spans = new Int32Array(out.length);
  capture.spanWhole = new Uint8Array(whole.length);
}

/**
 * Logic's side: where each column a slot copies is in the memory (`cols`: Transform's x, y, rotC, rotS, z, life,
 * active), as [byte, bytes] pairs, or null when one is not in it (or not of the slot's length): no capture then. Every
 * column is one: z is one of Transform's own (transformLayout.js), bound with life whenever x is. E-692: then the marks'
 * four (Transform._poseMoved, _posePending, E-699's _poseTurned, a byte an entity each, and E-701's _posePendingChunks,
 * a byte a chunk; on 4 bytes) when all are in the memory: without them every capture copies every live entity's pose.
 * @returns {Int32Array|null}
 */
export function captureSources(capture, cols) {
  if (!capture) return null;
  const buffer = capture.mem.buffer;
  const probe = capture.slots[0];
  const n = probe.x.length;
  const marks = MARK_COLUMNS.every((name, k) => isMarkColumn(cols[name], buffer, k === 3 ? pendingChunkCount(n) : n));
  const out = new Int32Array(SOURCES_WORDS + (marks ? MARK_COLUMNS.length * 2 : 0));
  for (let c = 0; c < COLUMNS.length; c++) {
    const col = cols[COLUMNS[c]];
    const own = probe[COLUMNS[c]];
    if (!col || col.buffer !== buffer || col.length !== own.length || col.BYTES_PER_ELEMENT !== own.BYTES_PER_ELEMENT) return null;
    out[c * 2] = col.byteOffset;
    out[c * 2 + 1] = col.byteLength;
  }
  if (marks) {
    for (let k = 0; k < MARK_COLUMNS.length; k++) {
      const col = cols[MARK_COLUMNS[k]];
      out[SOURCES_WORDS + k * 2] = col.byteOffset;
      out[SOURCES_WORDS + k * 2 + 1] = col.byteLength;
    }
  }
  return out;
}

/** A column of marks the capture can read four entities at a time: `length` bytes, in the memory, on 4 bytes. */
function isMarkColumn(col, buffer, length) {
  return !!col && col.buffer === buffer && col.BYTES_PER_ELEMENT === 1 && col.length === length &&
    (col.byteOffset & 3) === 0;
}

/**
 * E-692, logic's side: the next CAPTURE_SLOTS captures copy every live entity's pose, whatever its marks say: Transform's
 * columns were bound again (they may hold what no mark tells of), or logic ran again after a pause (writeCapture sees it).
 * @param {NonNullable<ReturnType<typeof bindCapture>>} capture
 */
export function wholeCaptures(capture) {
  Atomics.store(capture.sync, CAPTURE_SYNC.WHOLE, CAPTURE_SLOTS);
}

/**
 * Logic's side, by the last worker to end a frame: the frame begun at `time` (poseTimeOf; 0 in lockstep) into the next
 * slot, with the camera's words (read as one set under its lock, `cameraSeq`, when it has one), `sim` and
 * `inputStamp`, then READY.
 * Columns move by copyWithin (one memmove each, nothing allocated; a copy in wasm, memory.copy, was no faster: 412 µs
 * against 360 for 100 000 entities in Chrome, the memory's speed). Active first, whole; x, y, rotC, rotS and z then only
 * over each range's span from its first entity active in the slot's copy to its last (setCaptureRanges), so an entity
 * spawned during the copy is either inactive in the slot or in a span, and every entity the slot has active has its
 * pose: a reader of a held frame reads a pose only where the frame's active says so (the collect kernel's walks, the
 * halos', the lights', the parents' and the static grid's). The ring's first frames copy every column whole (the memory
 * may hold another scene's). Life is taken in the ring's first frames, and when a life ended since the slot's copy of it
 * was taken (Transform.endLife counts them): kept otherwise (a sixth of the bytes), without the births since
 * (dropGoneEntities). False, nothing written, while pre-render holds that slot
 * (its frame is not drawn: the next capture takes the slot when it is free), and when `claim` (with more than one logic
 * worker: the word LINK_FRAME_CLAIM, logicFrameClaim.js) is no longer `claimed`: a worker began a frame during the copy,
 * which may hold some of its writes.
 * E-692: with the marks in `sources`, past the ring's first frames and WHOLE's, the spans of classes without a body copy
 * only their entities whose pending bit for this slot is set, once the marks are taken into those bits (the kernel's);
 * E-699: x and y by one bit, rotC, rotS and z by the other.
 * Taking a mark clears its byte, then a fence (E-697, Fable's review: on x86 a load may pass an earlier store, and a
 * mark set again in between would be cleared after the pose was read), then the copy reads the pose; a pose is written
 * before its mark: a write the copy missed leaves its mark for the next capture. The kernel fences a chunk of entities
 * whose marks it took, takeMarks with one read-modify-write of WHOLE. On ARM a write by a thread outside the frame claim
 * (the page, a custom worker) may show its mark before its value, and a slot may keep the old pose until the entity
 * moves again (E-692, accepted: logic workers' writes are ordered by the claim). A copy dropped by the claim
 * cleared its bits too, and what it copied is no older than the marks it took: the next capture, into the same slot,
 * copies what moved since. `late` (a worker's frame may still be writing, logicWorker.js _endSharedFrame): every live
 * pose copied, marks and pending bits untouched.
 * @param {ReturnType<typeof bindCapture>} capture
 * @param {Int32Array} sources captureSources'
 * @param {number} time
 * @param {Float64Array} sim logic's simulation clock in [0] (a double crossing a call is a heap number)
 * @param {Float32Array|null} camera Camera._data
 * @param {Int32Array|null} cameraSeq Camera._followSeq
 * @param {number} livesEnded Transform's count of lives ended, read before the copy (livesEndedSince)
 * @param {Int32Array|null} claim one word, the frame claim's (null: one logic worker, nobody else writes)
 * @param {number} claimed what it held when this worker's frame end claimed the frame
 * @param {number} inputStamp E-197: the input logic acted on in the frame (latencyStamp.js STAMP_LOGIC; 0: none)
 * @param {number} staticGen the static scenery counter (staticScenery.js staticSceneryGen), read before the copy: what
 *   pre-render brings its static grid up to while it draws this frame. E-721: when it is not the slot's, the blocks' counts
 *   are copied too, after it was read and before the columns: a change they count is in the slot
 * @param {boolean} [late] E-692: another logic worker's frame may still be writing (no marks taken)
 */
export function writeCapture(capture, sources, time, sim, camera, cameraSeq, livesEnded, claim, claimed, inputStamp, staticGen,
  late) {
  const sync = capture.sync;
  const frame = (Atomics.load(sync, CAPTURE_SYNC.READY) + 1) | 0;
  const s = captureSlotOf(frame);
  const held = Atomics.load(sync, CAPTURE_SYNC.HELD);
  if (held > 0 && captureSlotOf(held) === s) return false;
  // E-692: back from a pause, a ring of whole copies (an editor may have moved entities while it lasted).
  if (Atomics.load(sync, CAPTURE_SYNC.PAUSED) !== 0) Atomics.store(sync, CAPTURE_SYNC.WHOLE, CAPTURE_SLOTS);
  const mem = capture.mem;
  const base = capture.slotBytes[s];
  const slot = capture.slots[s];
  const f = (slot.x.length * 4 + 7) & ~7;
  if (capture.staticBlocks.length !== 0 && (frame <= CAPTURE_SLOTS || slot.staticGen[0] !== (staticGen | 0))) {
    copyStaticBlocks(capture.staticBlocks, slot.staticBlocks);
  }
  // Active (the seventh column, at sources[12]) then: the spans are read from the slot's copy of it.
  const activeTo = base + f * 6;
  mem.copyWithin(activeTo, sources[12], sources[12] + sources[13]);
  // Life (the sixth, at sources[10]).
  if (frame <= CAPTURE_SLOTS || sync[CAPTURE_SYNC.LIVES_0 + s] !== (livesEnded | 0)) {
    mem.copyWithin(base + f * 5, sources[10], sources[10] + sources[11]);
  }
  const marks = sources.length > SOURCES_WORDS && late !== true && capture.markSpan !== null;
  const wholeLeft = marks ? Atomics.load(sync, CAPTURE_SYNC.WHOLE) : 0;
  if (!marks) {
    if (frame <= CAPTURE_SLOTS) copyPoses(mem, sources, base, f);
    else copyPoseSpans(mem, sources, base, f, capture.spans, findSpans(capture, activeTo));
  } else if (frame <= CAPTURE_SLOTS || wholeLeft > 0) {
    // Whole, the marks taken first into every slot's pending bits, this one's too (takeMarks).
    const m = findSpans(capture, activeTo);
    takeMarks(capture, sources, m);
    // The cleared marks seen before a pose is read (a read-modify-write is a full fence; WHOLE unchanged).
    Atomics.add(sync, CAPTURE_SYNC.WHOLE, 0);
    if (frame <= CAPTURE_SLOTS) copyPoses(mem, sources, base, f);
    else copyPoseSpans(mem, sources, base, f, capture.spans, m);
  } else {
    copyMarkedSpans(capture, sources, base, f, findSpans(capture, activeTo), s);
  }
  // N-714: the ring's first frames clear the frames the children's local poses were copied in (the memory may hold
  // another scene's); then, in the captures that follow a write of a local pose, the children under a body copy theirs,
  // one capture fewer to go (a write meanwhile stores the count again, and its store wins).
  if (frame <= CAPTURE_SLOTS) slot.localFrame.fill(0);
  if (capture.childBody.length !== 0) {
    const left = Atomics.load(capture.childWords, LINK_LOCAL_WRITES);
    if (left > 0) {
      copyChildLocals(capture, slot, frame);
      Atomics.compareExchange(capture.childWords, LINK_LOCAL_WRITES, left, left - 1);
    }
  }
  if (camera !== null) copyCamera(slot.camera, camera, cameraSeq);
  slot.sim[0] = sim[0];
  slot.stamp[0] = inputStamp | 0;
  slot.staticGen[0] = staticGen | 0;
  if (claim !== null && Atomics.load(claim, 0) !== claimed) return false;
  // The first frame after a pause (PAUSED still set) has no time: drawn as it comes, not passed over for the frame
  // before the pause (pre-render's last taken frame is none after a paused spell).
  Atomics.store(sync, CAPTURE_SYNC.TIME_0 + s, Atomics.load(sync, CAPTURE_SYNC.PAUSED) !== 0 ? 0 : time | 0);
  Atomics.store(sync, CAPTURE_SYNC.LIVES_0 + s, livesEnded | 0);
  Atomics.store(sync, CAPTURE_SYNC.READY, frame);
  Atomics.store(sync, CAPTURE_SYNC.PAUSED, 0);
  // One whole copy fewer to go, unless a rebind asked for a ring again meanwhile (its store wins).
  if (wholeLeft > 0) Atomics.compareExchange(sync, CAPTURE_SYNC.WHOLE, wholeLeft, wholeLeft - 1);
  return true;
}

/**
 * N-714: into `slot`, the local pose of each child of the published list (parents before children) whose parent has a
 * body or is such a child itself (its own copied in this frame), and `frame` as the frame it was copied in: what
 * pre-render composes it with on its parent's drawn pose (preRenderWorker.js _composeChildren). A child whose parent
 * moved out of range (unlinked since the list was published) is left out.
 */
function copyChildLocals(capture, slot, frame) {
  const list = capture.childList;
  const count = capture.childWords[LINK_LIST_COUNT];
  const end = count < list.length ? count : list.length;
  const parent = capture.childParent;
  const body = capture.childBody;
  const fromX = capture.childLocalX;
  const fromY = capture.childLocalY;
  const fromR = capture.childLocalRotation;
  const fromZ = capture.childLocalZ;
  const toX = slot.localX;
  const toY = slot.localY;
  const toR = slot.localRotation;
  const toZ = slot.localZ;
  const at = slot.localFrame;
  const n = at.length;
  for (let k = 0; k < end; k++) {
    const c = list[k];
    const p = parent[c];
    if (p < n && (body[p] !== 0 || at[p] === frame)) {
      toX[c] = fromX[c];
      toY[c] = fromY[c];
      toR[c] = fromR[c];
      toZ[c] = fromZ[c];
      at[c] = frame;
    }
  }
}

/** E-721: each count by an atomic load, so no column copied after it is read before it. */
function copyStaticBlocks(from, to) {
  for (let b = 0; b < from.length; b++) to[b] = Atomics.load(from, b);
}

/** x, y, rotC, rotS and z whole (four bytes an entity each, the first five columns). */
function copyPoses(mem, sources, base, f) {
  for (let c = 0; c < 5; c++) {
    const from = sources[c * 2];
    mem.copyWithin(base + f * c, from, from + sources[c * 2 + 1]);
  }
}

/** x, y, rotC, rotS and z over the `m` words of `spans` ([first, end) entity pairs). */
function copyPoseSpans(mem, sources, base, f, spans, m) {
  for (let c = 0; c < 5; c++) {
    const from = sources[c * 2];
    const to = base + f * c;
    for (let k = 0; k < m; k += 2) {
      const first = spans[k] << 2;
      mem.copyWithin(to + first, from + first, from + (spans[k + 1] << 2));
    }
  }
}

/**
 * E-692, before a whole copy: over the `m` words of capture.spans copied by marks, each marked entity's marks taken into
 * its pending bits (every slot, this one too; E-699, each group's), and (E-701) its chunk's summary set for every slot.
 * No bit is cleared: a word's entities past the span are taken with it and the whole copy does not copy them, so slot s
 * copies its marked entities again once the whole copies end.
 */
function takeMarks(capture, sources, m) {
  const mem = capture.mem;
  const words = capture.words;
  const spans = capture.spans;
  const spanWhole = capture.spanWhole;
  const movedAt = sources[SOURCES_WORDS];
  const movedW = movedAt >> 2;
  const pendingW = sources[SOURCES_WORDS + 2] >> 2;
  const turnedAt = sources[SOURCES_WORDS + 4];
  const turnedW = turnedAt >> 2;
  const chunksAt = sources[SOURCES_WORDS + 6];
  for (let k = 0; k < m; k += 2) {
    if (spanWhole[k >> 1] !== 0) continue;
    const wEnd = (spans[k + 1] + 3) >> 2;
    for (let w = spans[k] >> 2; w < wEnd; w++) {
      const mw = words[movedW + w];
      const tw = words[turnedW + w];
      if ((mw | tw) !== 0) {
        if (mw !== 0) clearMarks(mem, words, movedAt, w, mw);
        if (tw !== 0) clearMarks(mem, words, turnedAt, w, tw);
        words[pendingW + w] = (words[pendingW + w] & PENDING) | ((mw & BYTES_OF_WORD) * ALL_SLOTS) |
          ((tw & BYTES_OF_WORD) * ALL_SLOTS_TURNED);
        mem[chunksAt + (w >> CHUNK_OF_WORD)] = ALL_SLOTS;
      }
    }
  }
}

/**
 * E-692: into slot `s` (at byte `base`, columns `f` bytes apart), over the `m` words of capture.spans, the poses of a
 * whole span copied whole, and of a span copied by marks those of its entities whose pending bit s is set once the marks
 * are taken (E-697: wasm/captureMarks.c capture_marked_span, a call a span; E-701: a chunk its summary says has none
 * pending for s, its marks only).
 */
function copyMarkedSpans(capture, sources, base, f, m, s) {
  const mem = capture.mem;
  const spans = capture.spans;
  const spanWhole = capture.spanWhole;
  const n = capture.slots[s].x.length;
  const markSpan = capture.markSpan;
  const x = sources[0];
  const y = sources[2];
  const rotC = sources[4];
  const rotS = sources[6];
  const z = sources[8];
  const moved = sources[SOURCES_WORDS];
  const pending = sources[SOURCES_WORDS + 2];
  const turned = sources[SOURCES_WORDS + 4];
  const chunks = sources[SOURCES_WORDS + 6];
  for (let k = 0; k < m; k += 2) {
    if (spanWhole[k >> 1] !== 0) copySpan(mem, sources, base, f, spans[k], spans[k + 1]);
    else markSpan(spans[k], spans[k + 1], s, n, base, f, x, y, rotC, rotS, z, moved, turned, pending, chunks);
  }
}

/** x, y, rotC, rotS and z of entities [from, to) (copyWithin, a call a column). */
function copySpan(mem, sources, base, f, from, to) {
  const a = from << 2;
  const b = to << 2;
  for (let c = 0; c < POSE_COLUMNS; c++) {
    const src = sources[c * 2];
    mem.copyWithin(base + f * c + a, src + a, src + b);
  }
}

/**
 * The marks of word `w` (entities 4w..4w+3) of the marks at byte `movedAt`, `mw` as read, cleared: the word at once when
 * all four were set, else only the bytes that were (a mark another thread set since in a clear byte stays for the next
 * capture).
 */
function clearMarks(mem, words, movedAt, w, mw) {
  if (mw === BYTES_OF_WORD) {
    words[(movedAt >> 2) + w] = 0;
    return;
  }
  const at = movedAt + (w << 2);
  if ((mw & 0xff) !== 0) mem[at] = 0;
  if ((mw & 0xff00) !== 0) mem[at + 1] = 0;
  if ((mw & 0xff0000) !== 0) mem[at + 2] = 0;
  if ((mw & 0xff000000) !== 0) mem[at + 3] = 0;
}

/**
 * Into capture.spans, the entity spans [first, end) the slot's active column (its copy at byte `activeAt`) has live
 * entities in: in each range, from its first nonzero byte to its last, spans closer than SPAN_GAP merged (E-692: when
 * both are copied the same way, capture.spanWhole). Returns the words written.
 */
function findSpans(capture, activeAt) {
  const mem = capture.mem;
  const words = capture.words;
  const ranges = capture.ranges;
  const rangeWhole = capture.rangeWhole;
  const spans = capture.spans;
  const spanWhole = capture.spanWhole;
  let m = 0;
  for (let r = 0; r < ranges.length; r += 2) {
    const end = activeAt + ranges[r + 1];
    const first = firstNonzero(mem, words, activeAt + ranges[r], end);
    if (first < 0) continue;
    const from = first - activeAt;
    const to = lastNonzero(mem, words, first, end) + 1 - activeAt;
    const whole = rangeWhole[r >> 1];
    if (m !== 0 && from - spans[m - 1] <= SPAN_GAP && spanWhole[(m >> 1) - 1] === whole) {
      spans[m - 1] = to;
    } else {
      spans[m] = from;
      spans[m + 1] = to;
      spanWhole[m >> 1] = whole;
      m += 2;
    }
  }
  return m;
}

/** The first byte of `mem` in [at, end) that is not 0, four at a time where aligned (`words`: the same buffer); -1: none. */
function firstNonzero(mem, words, at, end) {
  let a = at;
  while (a < end && (a & 3) !== 0) {
    if (mem[a] !== 0) return a;
    a++;
  }
  if (a >= end) return -1;
  let w = a >> 2;
  const wordsEnd = end >> 2;
  while (w < wordsEnd && words[w] === 0) w++;
  a = w << 2;
  while (a < end) {
    if (mem[a] !== 0) return a;
    a++;
  }
  return -1;
}

/** The last byte of `mem` in [from, end) that is not 0 (`mem[from]` is not), four at a time where aligned. */
function lastNonzero(mem, words, from, end) {
  let a = end - 1;
  while (a > from && (a & 3) !== 3) {
    if (mem[a] !== 0) return a;
    a--;
  }
  let w = a >> 2;
  while ((w << 2) > from && words[w] === 0) w--;
  a = (w << 2) + 3;
  if (a > end - 1) a = end - 1;
  while (a > from) {
    if (mem[a] !== 0) return a;
    a--;
  }
  return from;
}

/**
 * Logic's side (logic0): its loop paused, or running again. While paused, pre-render draws Transform's live columns (an
 * editor moves entities then, and no logic frame is captured); the first capture after it runs again is drawn.
 * @param {ReturnType<typeof bindCapture>} capture
 * @param {boolean} paused
 */
export function setCapturePaused(capture, paused) {
  Atomics.store(capture.sync, CAPTURE_SYNC.PAUSED, paused ? 1 : 0);
}

/** The camera's words as one set: under its seqlock (camera.js beginWrite), four tries, then as they are. */
function copyCamera(out, camera, seq) {
  const n = camera.length < CAPTURE_CAMERA_FLOATS ? camera.length : CAPTURE_CAMERA_FLOATS;
  for (let attempt = 0; attempt < 4; attempt++) {
    const s0 = seq !== null ? Atomics.load(seq, 0) : 0;
    if (s0 & 1) continue;
    for (let i = 0; i < n; i++) out[i] = camera[i];
    if (seq === null || Atomics.load(seq, 0) === s0) return;
  }
  for (let i = 0; i < n; i++) out[i] = camera[i];
}

/**
 * Pre-render's side: the frame its frame draws (pickFrameByTime with `limit`, never older than `last`), held (HELD) so
 * logic leaves its slot alone until releaseCapture; 0 (none held: the live columns are drawn) before the first capture
 * and while logic is paused (PAUSED: an editor's moves show). Picked again when logic captured twice between the pick
 * and the hold (its slot may be being written).
 * @param {ReturnType<typeof bindCapture>} capture
 * @param {number} limit poseTimeOf time
 * @param {number} last
 */
export function holdCapture(capture, limit, last) {
  const sync = capture.sync;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ready = Atomics.load(sync, CAPTURE_SYNC.READY);
    if (!(ready > 0) || Atomics.load(sync, CAPTURE_SYNC.PAUSED) !== 0) {
      Atomics.store(sync, CAPTURE_SYNC.HELD, 0);
      return 0;
    }
    const f = pickFrameByTime(sync, ready, last, limit, CAPTURE_SYNC.TIME_0, CAPTURE_SLOTS);
    Atomics.store(sync, CAPTURE_SYNC.HELD, f);
    // Logic checked HELD before this store only for a frame past f + 2 (READY at f + 2 or more now).
    if (((Atomics.load(sync, CAPTURE_SYNC.READY) - f) | 0) < 2) return f;
    last = f;
  }
  Atomics.store(sync, CAPTURE_SYNC.HELD, 0);
  return 0;
}

/**
 * Pre-render's side, at its frame's end: the slot it held is logic's again. A frame pre-render skips (the renderer
 * behind) holds nothing, so logic keeps capturing and the next frame it draws is a new one.
 * @param {ReturnType<typeof bindCapture>} capture
 */
export function releaseCapture(capture) {
  Atomics.store(capture.sync, CAPTURE_SYNC.HELD, 0);
}

/**
 * Pre-render's side: whether a life ended (Transform.endLife) since logic captured `frame`, `livesEnded` being the count
 * now: only then can an entity of the slot be gone (dropGoneEntities). Logic read the count before it copied the
 * columns, and endLife moves it after the life: a count the same as the slot's means every life in the slot is the
 * entity's of now. A walk of every entity saved on most frames (N-701: 28 % of pre-render's time with 20 000 entities).
 * @param {NonNullable<ReturnType<typeof bindCapture>>} capture
 * @param {number} frame the held frame
 * @param {number} livesEnded
 */
export function livesEndedSince(capture, frame, livesEnded) {
  return capture.sync[CAPTURE_SYNC.LIVES_0 + captureSlotOf(frame)] !== (livesEnded | 0);
}

/**
 * The life of entity i, active in a captured slot. One born since the slot's copy of life was taken has there the number
 * before its own (Transform.beginLife), and every life's own is odd.
 * @param {{ life: Int32Array }} slot
 * @param {number} i
 */
export function capturedLife(slot, i) {
  return slot.life[i] | 1;
}

/**
 * Pre-render's side, when a life ended since the held frame (livesEndedSince): the held slot's entities that are gone
 * since (no longer active, or another entity in the slot: another life) are not drawn: their columns there are the
 * last frame's, their components the new one's. Only clears (the same slot held again is merged again). An entity a
 * setter made inactive without a despawn keeps its components: drawn as the frame captured it when no life ended.
 * One born since the slot's copy of life was taken has there the number before its own, which is odd: hence `| 1`.
 * @param {{ active: Uint8Array, life: Int32Array }} slot
 * @param {Uint8Array} liveActive
 * @param {Int32Array} liveLife
 * @param {Function|null} [kernel] wasm/captureMarks.c's drop_gone on the memory these columns are in (captureMarksClient.js
 * loadDropGoneKernel): sixteen entities a step.
 */
export function dropGoneEntities(slot, liveActive, liveLife, kernel = null) {
  const active = slot.active;
  const life = slot.life;
  const n = active.length;
  if (kernel !== null) {
    kernel(active.byteOffset, life.byteOffset, liveActive.byteOffset, liveLife.byteOffset, n);
    return;
  }
  for (let i = 0; i < n; i++) {
    if (active[i] !== 0 && (liveActive[i] === 0 || (life[i] | 1) !== (liveLife[i] | 1))) active[i] = 0;
  }
}
