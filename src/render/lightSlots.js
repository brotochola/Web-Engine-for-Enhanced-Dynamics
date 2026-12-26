/**
 * LW-3 (LIGHTING_WORKER_PLAN.md, "The light slots"): which of the two light slots the writer fills and which one the
 * reader takes, through one int32 state word in shared memory.
 *
 * The word: bit 0 the newest complete slot; bit 1 slot 0 held by the reader, bit 2 slot 1 held; bit 3 the other slot
 * written into since it was the newest; bits 4 and up the number of the last publish (0: nothing published yet; it wraps
 * past 0 to 1, and a reader only compares it for change).
 *
 * - The writer fills the slot that is not the newest (lightSlotToWrite, which marks it written), then makes it the newest
 *   (lightSlotPublish, which clears the mark). A slot the reader still holds is not written: lightSlotToWrite gives -1 and
 *   the writer packs nothing that step (it counts it). Only the writer's publish changes the newest slot, so while the
 *   writer fills a slot no reader can take it. A write given up (a torn pack) leaves the mark until the next publish: the
 *   slot's rows are no pack's.
 * - The reader takes the newest slot (lightSlotAcquire), reads it, and gives it back (lightSlotRelease) before it takes
 *   one again. The take is a compare-exchange: a publish between the reader's load and its mark makes it take the new
 *   newest instead.
 * - N-726: when the newest is too new for the reader, it takes the publish before it (lightSlotAcquireBefore), which the
 *   other slot holds until the writer marks it written.
 *
 * One writer and one reader. The plan's margin makes them meet only when the reader runs a whole period late.
 *
 * LW-6: the lighting worker is the writer (lightingWorker.js _packShadows: lightSlotToWrite, the pack,
 * writeLightSlotHeader, lightSlotPublish, on the newest queue frame pre-render published), and Pixi the reader: it takes
 * the newest slot when it takes a queue frame and gives it back after the frame's maps (pixiWorker.js _takeLightSlot,
 * _giveLightSlotBack). A slot Pixi holds is skipped (the worker counts it: LIGHTING_STATS.PACKS_HELD).
 * LW-7: Pixi holds it only while it reads it: in its early part before it takes a queue while it draws the maps, or after
 * the queue when the maps wait for it; it keeps a copy of the header and the stamp lights (keepLightSlot) for a frame that
 * draws the maps again after the sprites.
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

/** The state line's int32 words, a cache line of its own: word 0 the state word, the rest unused. */
export const LIGHT_STATE_WORDS = 16;
/** The newest complete slot's bit. */
export const LIGHT_SLOT_NEWEST = 1;
/** Slot 0's held bit; slot 1's is the next one up (LIGHT_SLOT_HELD_0 << slot). */
export const LIGHT_SLOT_HELD_0 = 2;
/** The slot that is not the newest was written into since it was: its rows are no pack's until the next publish. */
export const LIGHT_SLOT_WRITTEN = 8;
/** Where the publish number starts. */
export const LIGHT_SLOT_SERIAL_SHIFT = 4;
const SERIAL_ONE = 1 << LIGHT_SLOT_SERIAL_SHIFT;

/** The slot a taken state word names (lightSlotAcquire's result). */
export function lightSlotOf(taken) {
  return taken & LIGHT_SLOT_NEWEST;
}

/** The publish number a state word holds: 0 before the first publish. */
export function lightSlotSerial(state) {
  return state >>> LIGHT_SLOT_SERIAL_SHIFT;
}

/**
 * The writer's slot for its next pack (the one that is not the newest), marked written (LIGHT_SLOT_WRITTEN) so no reader
 * takes it for the publish it held, or -1 while the reader holds it.
 */
export function lightSlotToWrite(state, at) {
  for (;;) {
    const s = Atomics.load(state, at);
    const slot = (s & LIGHT_SLOT_NEWEST) ^ 1;
    if ((s & (LIGHT_SLOT_HELD_0 << slot)) !== 0) return -1;
    if ((s & LIGHT_SLOT_WRITTEN) !== 0) return slot;
    if (Atomics.compareExchange(state, at, s, s | LIGHT_SLOT_WRITTEN) === s) return slot;
  }
}

/** Makes `slot` (filled since lightSlotToWrite named it) the newest; returns the word it stored. */
export function lightSlotPublish(state, at, slot) {
  for (;;) {
    const s = Atomics.load(state, at);
    const next = lightSlotPublished(s, slot);
    if (Atomics.compareExchange(state, at, s, next) === s) return next;
  }
}

/** The word after publishing `slot` over `s`: the number one up (past 0 on a wrap), the held bits kept, none written. */
export function lightSlotPublished(s, slot) {
  let next = (s + SERIAL_ONE) | 0;
  if ((next >>> LIGHT_SLOT_SERIAL_SHIFT) === 0) next = (next + SERIAL_ONE) | 0;
  return (next & ~(LIGHT_SLOT_NEWEST | LIGHT_SLOT_WRITTEN)) | (slot & LIGHT_SLOT_NEWEST);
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

/**
 * N-726: the reader takes the publish before the newest and holds it, instead of the newest (given back first). Returns
 * its word (lightSlotOf: the slot, lightSlotSerial: its publish, one under the newest's), or 0 when there is none: a
 * single publish so far (or the number just wrapped), or the writer wrote into its slot since.
 */
export function lightSlotAcquireBefore(state, at) {
  for (;;) {
    const s = Atomics.load(state, at);
    if ((s >>> LIGHT_SLOT_SERIAL_SHIFT) < 2 || (s & LIGHT_SLOT_WRITTEN) !== 0) return 0;
    const next = s | (LIGHT_SLOT_HELD_0 << ((s & LIGHT_SLOT_NEWEST) ^ 1));
    if (Atomics.compareExchange(state, at, s, next) === s) return ((next - SERIAL_ONE) | 0) ^ LIGHT_SLOT_NEWEST;
  }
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
 * LW-7: the reader's copy of what it reads from a slot after it gave the slot back (keepLightSlot): the header, the camera,
 * and the stamp lights' entities and fades, room for `caps`' maxStampLights (gpuQueueCaps). Its regions of rows are
 * empty: a frame that draws its maps again after the sprites draws the rows its first draw sent to the GPU.
 */
export function keptLightSlotViews(caps = null) {
  const views = emptyLightSlotViews(caps);
  const lightN = caps ? caps.maxStampLights | 0 : 0;
  views.stampLightIds = new Uint32Array(lightN);
  views.stampLightFade = new Float32Array(lightN);
  return views;
}

/**
 * LW-7: `src`'s header, camera and stamp lights (as many as its header names, at most the copy's room; a fade it lacks is
 * 1) into `dst` (keptLightSlotViews), before the reader gives `src` back.
 */
export function keepLightSlot(dst, src) {
  dst.header.set(src.header);
  dst.camera.set(src.camera);
  const ids = dst.stampLightIds;
  const fades = dst.stampLightFade;
  const srcIds = src.stampLightIds;
  const srcFades = src.stampLightFade;
  let n = src.header[LIGHT_HDR_STAMP_LIGHTS] | 0;
  if (n > ids.length) n = ids.length;
  if (n > srcIds.length) n = srcIds.length;
  const faded = srcFades.length >= n ? n : 0;
  for (let i = 0; i < n; i++) ids[i] = srcIds[i];
  for (let i = 0; i < faded; i++) fades[i] = srcFades[i];
  for (let i = faded; i < n; i++) fades[i] = 1;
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
