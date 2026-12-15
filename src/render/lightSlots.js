/**
 * LW-3 (LIGHTING_WORKER_PLAN.md, "The light slots"): which of the two light slots the writer fills and which one the
 * reader takes, through one int32 state word in shared memory.
 *
 * The word: bit 0 the newest complete slot; bit 1 slot 0 held by the reader, bit 2 slot 1 held; bits 3 and up the number
 * of the last publish (0: nothing published yet; it wraps past 0 to 1, and a reader only compares it for change).
 *
 * - The writer fills the slot that is not the newest (lightSlotToWrite), then makes it the newest (lightSlotPublish). A
 *   slot the reader still holds is not written: lightSlotToWrite gives -1 and the writer packs nothing that step (it
 *   counts it). Only the writer's publish changes the newest slot, so while the writer fills a slot no reader can take it.
 * - The reader takes the newest slot (lightSlotAcquire), reads it, and gives it back (lightSlotRelease) before it takes
 *   one again. The take is a compare-exchange: a publish between the reader's load and its mark makes it take the new
 *   newest instead.
 *
 * One writer and one reader. The plan's margin makes them meet only when the reader runs a whole period late.
 *
 * LW-3, as built: pre-render is the writer, in its frame (preRenderWorker.js _packGpuShadows: lightSlotToWrite, the pack,
 * writeLightSlotHeader, lightSlotPublish), and Pixi holds no slot: it picks the one that goes with the queue frame it
 * takes (lightSlotForFrame), which the queue's backpressure keeps unwritten until it gives that frame back. The takes and
 * releases (lightSlotAcquire, lightSlotRelease) start with LW-6, when the writer no longer waits for the queue.
 *
 * A slot (createLightSlotViews) holds one shadow pack: a header (LIGHT_HDR_*), the camera the rows were made for, then the
 * regions the GPU queue held up to version 9, with the same names, so the pack's kernels and the maps read them as they
 * did: the sun's keyed rows, the scan's frame number and its casters' ways, the stamp rows, each stamp row's light, and
 * the stamp lights' entities and fades.
 */

import {
  GPU_CASTER_WAY_UPDATE_WORDS, GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS, gpuSunRegionWords,
} from './gpuQueueLayout.js';

/** The header's int32 words: a cache line. */
export const LIGHT_HEADER_INTS = 16;
/** The sun's keyed rows. */
export const LIGHT_HDR_SUN = 0;
/** The stamp rows. */
export const LIGHT_HDR_STAMP = 1;
/** The casters' ways updates the scan listed (in the sun region, after its rows and its frame number). */
export const LIGHT_HDR_CASTER_WAYS = 2;
/** The lights the stamp went to (stampLightIds, stampLightFade). */
export const LIGHT_HDR_STAMP_LIGHTS = 3;
/** LIGHT_FLAG_*. */
export const LIGHT_HDR_FLAGS = 4;
/** The queue frame the rows were made from. */
export const LIGHT_HDR_FRAME = 5;
/** LIGHT_SLOT_VERSION. */
export const LIGHT_HDR_VERSION = 6;
/**
 * The rows are keyed caster rows (a pose, a key, the shadow terms: gpuQueueLayout.js GPU_KEYED_CASTER_FLOATS), the GPU
 * queue's GPU_FLAG_KEYED_CASTERS up to its version 9.
 */
export const LIGHT_FLAG_KEYED_CASTERS = 1;
/**
 * Piece roots' codes among them, which the maps' commit expands (gpuQueueLayout.js PIECE_CAST_LAYER0), the GPU queue's
 * GPU_FLAG_PIECE_CASTERS up to its version 9.
 */
export const LIGHT_FLAG_PIECE_CASTERS = 2;
export const LIGHT_SLOT_VERSION = 1;
/** The camera the rows were made for, in doubles after the header: zoom, x, y, rotation. */
export const LIGHT_CAMERA_DOUBLES = 4;
const LIGHT_CAMERA_BYTE = LIGHT_HEADER_INTS * 4;
const LIGHT_ROWS_BYTE = LIGHT_CAMERA_BYTE + LIGHT_CAMERA_DOUBLES * 8;

function align4(n) {
  return (n + 3) & ~3;
}

/** A slot's bytes for `caps` (gpuQueueCaps' maxSun, maxStamp, maxStampLights), on whole cache lines. */
export function computeLightSlotBytes(caps) {
  const sunN = caps ? caps.maxSun | 0 : 0;
  const stampN = caps ? caps.maxStamp | 0 : 0;
  const lightN = caps ? caps.maxStampLights | 0 : 0;
  let offset = LIGHT_ROWS_BYTE;
  offset += gpuSunRegionWords(sunN) * 4;
  offset += stampN * GPU_KEYED_STAMP_FLOATS * 4;
  offset = align4(offset + stampN * 2);
  offset += lightN * 4 * 2;
  return (offset + 63) & ~63;
}

/**
 * A slot's views on `sab` from byte `base` (on a cache line): the header, the camera, and the regions by the GPU queue's
 * names (sun, sunU32, sunWaysFrame, sunWays, stamp, stampU32, stampLightIdx, stampLightIds, stampLightFade).
 */
export function createLightSlotViews(sab, caps, base) {
  const start = base | 0;
  const sunN = caps ? caps.maxSun | 0 : 0;
  const stampN = caps ? caps.maxStamp | 0 : 0;
  const lightN = caps ? caps.maxStampLights | 0 : 0;
  const header = new Int32Array(sab, start, LIGHT_HEADER_INTS);
  const camera = new Float64Array(sab, start + LIGHT_CAMERA_BYTE, LIGHT_CAMERA_DOUBLES);
  let offset = start + LIGHT_ROWS_BYTE;
  const sunFloats = sunN * GPU_KEYED_CASTER_FLOATS;
  const sun = new Float32Array(sab, offset, sunFloats);
  const sunU32 = new Uint32Array(sab, offset, sunFloats);
  const waysByte = offset + sunFloats * 4;
  const sunWaysFrame = sunN > 0 ? new Uint32Array(sab, waysByte, 1) : new Uint32Array(0);
  const sunWays = sunN > 0 ? new Uint32Array(sab, waysByte + 4, sunN * GPU_CASTER_WAY_UPDATE_WORDS) : new Uint32Array(0);
  offset += gpuSunRegionWords(sunN) * 4;
  const stamp = new Float32Array(sab, offset, stampN * GPU_KEYED_STAMP_FLOATS);
  const stampU32 = new Uint32Array(sab, offset, stampN * GPU_KEYED_STAMP_FLOATS);
  offset += stampN * GPU_KEYED_STAMP_FLOATS * 4;
  const stampLightIdx = new Uint16Array(sab, offset, stampN);
  offset = align4(offset + stampN * 2);
  const stampLightIds = new Uint32Array(sab, offset, lightN);
  offset += lightN * 4;
  const stampLightFade = new Float32Array(sab, offset, lightN);
  offset += lightN * 4;
  return {
    header,
    camera,
    sun,
    sunU32,
    sunWaysFrame,
    sunWays,
    stamp,
    stampU32,
    stampLightIdx,
    stampLightIds,
    stampLightFade,
    caps,
    byteLength: offset - start,
  };
}

/** The state line's int32 words, a cache line of its own: word 0 the state word (LW-6 takes word 1). */
export const LIGHT_STATE_WORDS = 16;
/** The newest complete slot's bit. */
export const LIGHT_SLOT_NEWEST = 1;
/** Slot 0's held bit; slot 1's is the next one up (LIGHT_SLOT_HELD_0 << slot). */
export const LIGHT_SLOT_HELD_0 = 2;
/** Where the publish number starts. */
export const LIGHT_SLOT_SERIAL_SHIFT = 3;
const SERIAL_ONE = 1 << LIGHT_SLOT_SERIAL_SHIFT;

/** The slot a taken state word names (lightSlotAcquire's result). */
export function lightSlotOf(taken) {
  return taken & LIGHT_SLOT_NEWEST;
}

/** The publish number a state word holds: 0 before the first publish. */
export function lightSlotSerial(state) {
  return state >>> LIGHT_SLOT_SERIAL_SHIFT;
}

/** The writer's slot for its next pack (the one that is not the newest), or -1 while the reader holds it. */
export function lightSlotToWrite(state, at) {
  const s = Atomics.load(state, at);
  const slot = (s & LIGHT_SLOT_NEWEST) ^ 1;
  return (s & (LIGHT_SLOT_HELD_0 << slot)) !== 0 ? -1 : slot;
}

/** Makes `slot` (filled since lightSlotToWrite named it) the newest; returns the word it stored. */
export function lightSlotPublish(state, at, slot) {
  for (;;) {
    const s = Atomics.load(state, at);
    const next = lightSlotPublished(s, slot);
    if (Atomics.compareExchange(state, at, s, next) === s) return next;
  }
}

/** The word after publishing `slot` over `s`: the number one up (past 0 on a wrap), the held bits kept. */
export function lightSlotPublished(s, slot) {
  let next = (s + SERIAL_ONE) | 0;
  if ((next >>> LIGHT_SLOT_SERIAL_SHIFT) === 0) next = (next + SERIAL_ONE) | 0;
  return (next & ~LIGHT_SLOT_NEWEST) | (slot & LIGHT_SLOT_NEWEST);
}

/**
 * The reader takes the newest slot and holds it. Returns the word as taken (lightSlotOf: the slot, lightSlotSerial: its
 * publish), or 0 when nothing was published yet. The reader holds one slot at a time: it gives the last one back first.
 */
export function lightSlotAcquire(state, at) {
  for (;;) {
    const s = Atomics.load(state, at);
    const taken = lightSlotTryAcquire(state, at, s);
    if (taken !== -1) return taken;
  }
}

/**
 * One try of lightSlotAcquire from the word `seen` the reader loaded: the word as taken, 0 if nothing was published, -1
 * if the word changed since `seen` (a publish came in between: load again).
 */
export function lightSlotTryAcquire(state, at, seen) {
  if ((seen >>> LIGHT_SLOT_SERIAL_SHIFT) === 0) return 0;
  const next = seen | (LIGHT_SLOT_HELD_0 << (seen & LIGHT_SLOT_NEWEST));
  return Atomics.compareExchange(state, at, seen, next) === seen ? next : -1;
}

/** The reader gives back the slot it took. */
export function lightSlotRelease(state, at, slot) {
  Atomics.and(state, at, ~(LIGHT_SLOT_HELD_0 << (slot & LIGHT_SLOT_NEWEST)));
}

/**
 * An empty slot's views: an all-zero header (no rows), no regions, and `caps` the real slots' (gpuQueueCaps' maxSun,
 * maxStamp, maxStampLights, or null), for a reader that sizes by them. A reader's slot before the first publish.
 */
export function emptyLightSlotViews(caps = null) {
  const views = createLightSlotViews(new ArrayBuffer(computeLightSlotBytes(null)), null, 0);
  views.caps = caps;
  return views;
}

/**
 * The writer's header for the pack in `slot` (createLightSlotViews), written before its publish: the counts and flags of
 * `res` (ShadowPack.pack's result: sun, stamp, ways, stampLights, keyed, pieces), the queue frame the rows were made from
 * and the camera [zoom, x, y, rotation] they were made with (a Float64Array: no double crosses as an argument).
 */
export function writeLightSlotHeader(slot, res, frame, camera) {
  const h = slot.header;
  h[LIGHT_HDR_SUN] = res.sun | 0;
  h[LIGHT_HDR_STAMP] = res.stamp | 0;
  h[LIGHT_HDR_CASTER_WAYS] = res.ways | 0;
  h[LIGHT_HDR_STAMP_LIGHTS] = res.stampLights | 0;
  h[LIGHT_HDR_FLAGS] = (res.keyed ? LIGHT_FLAG_KEYED_CASTERS : 0) | (res.pieces ? LIGHT_FLAG_PIECE_CASTERS : 0);
  h[LIGHT_HDR_FRAME] = frame | 0;
  h[LIGHT_HDR_VERSION] = LIGHT_SLOT_VERSION;
  const c = slot.camera;
  c[0] = camera[0];
  c[1] = camera[1];
  c[2] = camera[2];
  c[3] = camera[3];
}

/**
 * LW-3's pick, while pre-render still writes the slots in its frame (no holds): the slot whose rows go with queue frame
 * `frame`. The newest if it was made from a frame no newer than `frame` (LIGHT_HDR_FRAME), else the other one: the writer
 * may already have packed `frame` + 1, and the queue's backpressure keeps it off the other slot until the reader gives
 * `frame` back. That is the pack of `frame` or, at lighting.updateInterval above 1, the last pack before it. -1 before
 * the first publish (no rows). `headerA`, `headerB`: slot 0's and slot 1's headers.
 */
export function lightSlotForFrame(state, at, headerA, headerB, frame) {
  const s = Atomics.load(state, at);
  if ((s >>> LIGHT_SLOT_SERIAL_SHIFT) === 0) return -1;
  const newest = s & LIGHT_SLOT_NEWEST;
  const made = (newest === 0 ? headerA : headerB)[LIGHT_HDR_FRAME];
  return made <= frame ? newest : newest ^ 1;
}
