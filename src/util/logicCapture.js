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
 * (HELD); logic skips a capture that would write it. No engine imports (poseSlots.js imports nothing): the memory map
 * and both workers read it.
 */
import { pickFrameByTime } from './poseSlots.js';

export const CAPTURE_SLOTS = 3;

/** The header's Int32 words: READY the newest frame captured, HELD the one pre-render draws in its frame (0: none),
 * TIME_0..2 when each slot's logic frame began (poseSlots.js poseTimeOf; 0: none, a lockstep frame), LIVES_0..2
 * Transform's count of lives ended (transformLayout.js LINK_LIVES_ENDED) as each slot's copy began, PAUSED 1 while
 * logic's loop is paused (setCapturePaused; a capture clears it). */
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
});
/** Even: the slots' clocks (Float64) after the words stay on 8 bytes (word 9 unused). */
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

/** A slot's bytes in the render-queue memory for `entities` entities: seven columns, each on 8 bytes. */
export function captureSlotBytes(entities) {
  const n = entities | 0;
  const f = (n * 4 + 7) & ~7;
  return f * 6 + ((n + 7) & ~7);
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
 *   rotC: Float32Array, rotS: Float32Array, z: Float32Array, life: Int32Array, active: Uint8Array, camera: Float32Array,
 *   stamp: Int32Array, sim: Float64Array, staticGen: Int32Array }> }|null}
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
      camera: new Float32Array(buffer, h, CAPTURE_CAMERA_FLOATS),
      stamp: new Int32Array(buffer, h + STAMP_BYTE, 1),
      sim: new Float64Array(buffer, h + CAMERA_BYTES, 1),
      staticGen: new Int32Array(buffer, h + STATIC_GEN_BYTE, 1),
    });
  }
  return {
    sync: new Int32Array(buffer, headerByte, SYNC_WORDS),
    mem: new Uint8Array(buffer),
    words: new Uint32Array(buffer, 0, buffer.byteLength >> 2),
    ranges: Int32Array.of(0, n),
    spans: new Int32Array(2),
    slotBytes,
    slots,
  };
}

/**
 * Logic's side: the entity ranges a capture looks for live entities in, the scene's classes' [startIndex, endIndex)
 * (logicWorker.js registeredClasses), sorted; the entities of no class, if any, a range each stretch. A class's free
 * list hands out slots from the top of its range, so its live entities sit at one end and a pool sized for a crowd
 * leaves most of the range never spawned (Predator crowd 1: 17 577 live of 43 625).
 * @param {NonNullable<ReturnType<typeof bindCapture>>} capture
 * @param {Array<{ startIndex: number, endIndex: number }>|null} classes
 */
export function setCaptureRanges(capture, classes) {
  const n = capture.slots[0].x.length;
  const list = [];
  for (const c of classes || []) {
    const from = Math.max(0, c.startIndex | 0);
    const to = Math.min(n, c.endIndex | 0);
    if (to > from) list.push([from, to]);
  }
  list.sort((a, b) => a[0] - b[0]);
  const out = [];
  let at = 0;
  for (const [from, to] of list) {
    if (from > at) out.push(at, from);
    const start = from > at ? from : at;
    if (to > start) {
      out.push(start, to);
      at = to;
    }
  }
  if (at < n) out.push(at, n);
  capture.ranges = Int32Array.from(out);
  capture.spans = new Int32Array(out.length);
}

/**
 * Logic's side: where each column a slot copies is in the memory (`cols`: Transform's x, y, rotC, rotS, z, life,
 * active), as [byte, bytes] pairs, or null when one is not in it (or not of the slot's length): no capture then. Every
 * column is one: z is one of Transform's own (transformLayout.js), bound with life whenever x is.
 * @returns {Int32Array|null}
 */
export function captureSources(capture, cols) {
  if (!capture) return null;
  const buffer = capture.mem.buffer;
  const probe = capture.slots[0];
  const out = new Int32Array(COLUMNS.length * 2);
  for (let c = 0; c < COLUMNS.length; c++) {
    const col = cols[COLUMNS[c]];
    const own = probe[COLUMNS[c]];
    if (!col || col.buffer !== buffer || col.length !== own.length || col.BYTES_PER_ELEMENT !== own.BYTES_PER_ELEMENT) return null;
    out[c * 2] = col.byteOffset;
    out[c * 2 + 1] = col.byteLength;
  }
  return out;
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
 * may hold another scene's). Life moves only in Transform.endLife, which counts
 * it: the slot's copy of life is kept while no life ended since it was taken (a sixth of the bytes), and taken in the
 * ring's first frames (the memory may hold another scene's). False, nothing written, while pre-render holds that slot
 * (its frame is not drawn: the next capture takes the slot when it is free), and when `claim` (with more than one logic
 * worker: the word LINK_FRAME_CLAIM, logicFrameClaim.js) is no longer `claimed`: a worker began a frame during the copy,
 * which may hold some of its writes.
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
 *   pre-render bins its static grid against while it draws this frame
 */
export function writeCapture(capture, sources, time, sim, camera, cameraSeq, livesEnded, claim, claimed, inputStamp, staticGen) {
  const sync = capture.sync;
  const frame = (Atomics.load(sync, CAPTURE_SYNC.READY) + 1) | 0;
  const s = captureSlotOf(frame);
  const held = Atomics.load(sync, CAPTURE_SYNC.HELD);
  if (held > 0 && captureSlotOf(held) === s) return false;
  const mem = capture.mem;
  const base = capture.slotBytes[s];
  const slot = capture.slots[s];
  const f = (slot.x.length * 4 + 7) & ~7;
  // Active (the seventh column, at sources[12]) first: the spans are read from the slot's copy of it.
  const activeTo = base + f * 6;
  mem.copyWithin(activeTo, sources[12], sources[12] + sources[13]);
  // Life (the sixth, at sources[10]).
  if (frame <= CAPTURE_SLOTS || sync[CAPTURE_SYNC.LIVES_0 + s] !== (livesEnded | 0)) {
    mem.copyWithin(base + f * 5, sources[10], sources[10] + sources[11]);
  }
  if (frame <= CAPTURE_SLOTS) copyPoses(mem, sources, base, f);
  else copyPoseSpans(mem, sources, base, f, capture.spans, findSpans(capture, activeTo));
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
  return true;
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
 * Into capture.spans, the entity spans [first, end) the slot's active column (its copy at byte `activeAt`) has live
 * entities in: in each range, from its first nonzero byte to its last, spans closer than SPAN_GAP merged. Returns the
 * words written.
 */
function findSpans(capture, activeAt) {
  const mem = capture.mem;
  const words = capture.words;
  const ranges = capture.ranges;
  const spans = capture.spans;
  let m = 0;
  for (let r = 0; r < ranges.length; r += 2) {
    const end = activeAt + ranges[r + 1];
    const first = firstNonzero(mem, words, activeAt + ranges[r], end);
    if (first < 0) continue;
    const from = first - activeAt;
    const to = lastNonzero(mem, words, first, end) + 1 - activeAt;
    if (m !== 0 && from - spans[m - 1] <= SPAN_GAP) {
      spans[m - 1] = to;
    } else {
      spans[m] = from;
      spans[m + 1] = to;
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
 * Pre-render's side, when a life ended since the held frame (livesEndedSince): the held slot's entities that are gone
 * since (no longer active, or another entity in the slot: its life moved) are not drawn: their columns there are the
 * last frame's, their components the new one's. Only clears (the same slot held again is merged again). An entity a
 * setter made inactive without a despawn keeps its components: drawn as the frame captured it when no life ended.
 */
export function dropGoneEntities(slot, liveActive, liveLife) {
  const active = slot.active;
  const life = slot.life;
  const n = active.length;
  for (let i = 0; i < n; i++) {
    if (active[i] !== 0 && (liveActive[i] === 0 || life[i] !== liveLife[i])) active[i] = 0;
  }
}
