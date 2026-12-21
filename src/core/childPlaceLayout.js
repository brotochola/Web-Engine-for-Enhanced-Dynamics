// WS-7: the children passes' region in the engine block (wasmMemoryMap.js 'childPlace'), pre-render's alone: each child's
// drawn pose, its localRotation's cos and sin, the local pose its compose took, its mark, the list of the children
// composed this frame, the list of those whose row's sort key the JavaScript writes, the results words and the kernel's
// column table (wasm/childPlace.c, src/workers/childPlaceClient.js). Float32 columns, as logic's walk composes (N-711).
// Free of engine imports, as the other layouts.

import { CHILD_PLACE_SLOTS } from '../wasm/kernelTables.js';

/**
 * The results words: the children marked by the compose; whether the placement changed a row; the z words and the turn
 * words of the rows it wrote, or-ed (preRenderWorker.js POSE_SEEN_*); the children handed back for their sort key; the
 * child and the localRotation (its float's bits) the compose stopped at for Math's cos and sin (past musl's reduction).
 */
export const PLACE_MARKED = 0;
export const PLACE_MOVED = 1;
export const PLACE_ALOFT = 2;
export const PLACE_TURNED = 3;
export const PLACE_BACK = 4;
export const PLACE_ANGLE_CHILD = 5;
export const PLACE_ANGLE = 6;
const RESULT_WORDS = 8;
const HEADER_BYTES = RESULT_WORDS * 4;
/** The kernel's column table, after the results: a u32 a slot, in whole doubles. */
const TABLE_BYTE = HEADER_BYTES;
const TABLE_BYTES = ((CHILD_PLACE_SLOTS.length * 4 + 7) & ~7) >>> 0;

/** A cache line. Each column starts on one, a line past the end of the one before (E-691). */
const LINE = 64;
const lineUp = (byte) => (byte + LINE - 1) & ~(LINE - 1);
/** The float and int columns, then the byte columns. */
const WORD_COLUMNS = ['poseX', 'poseY', 'poseC', 'poseS', 'turn', 'cos', 'sin', 'locX', 'locY', 'locZ', 'marked', 'back'];
const BYTE_COLUMNS = ['mark', 'zeros'];
const COLUMNS = WORD_COLUMNS.length + BYTE_COLUMNS.length;

/** The region's bytes for `entities` slots: results, table, then each column a line on from the one before. */
export function childPlaceBytes(entities) {
  const e = entities | 0;
  const words = WORD_COLUMNS.length * e * 4 + BYTE_COLUMNS.length * e;
  return (HEADER_BYTES + TABLE_BYTES + LINE - 1 + COLUMNS * (2 * LINE - 1) + words + 7) & ~7;
}

/**
 * The region's views at byte `at` of `buffer` (8-aligned), for `entities` slots. Each column starts a line past the end
 * of the one before: with an entity count that is a multiple of 1024 they would otherwise start at one address mod 4 KB.
 * `zeros` is a byte column the kernel reads as RigidBody.active in a scene without bodies.
 * @returns {{ results: Int32Array, resultsByte: number, table: Uint32Array, tableByte: number, poseX: Float32Array,
 *   poseY: Float32Array, poseC: Float32Array, poseS: Float32Array, turn: Float32Array, cos: Float32Array,
 *   sin: Float32Array, locX: Float32Array, locY: Float32Array, locZ: Float32Array, marked: Int32Array,
 *   back: Int32Array, mark: Uint8Array, zeros: Uint8Array }}
 */
export function childPlaceViews(buffer, at, entities) {
  const e = entities | 0;
  const views = {
    results: new Int32Array(buffer, at, RESULT_WORDS),
    resultsByte: at,
    table: new Uint32Array(buffer, at + TABLE_BYTE, CHILD_PLACE_SLOTS.length),
    tableByte: at + TABLE_BYTE,
  };
  let byte = lineUp(at + HEADER_BYTES + TABLE_BYTES);
  for (const name of WORD_COLUMNS) {
    views[name] = name === 'marked' || name === 'back' ? new Int32Array(buffer, byte, e) : new Float32Array(buffer, byte, e);
    byte = lineUp(byte + e * 4) + LINE;
  }
  for (const name of BYTE_COLUMNS) {
    views[name] = new Uint8Array(buffer, byte, e);
    byte = lineUp(byte + e) + LINE;
  }
  return /** @type {any} */ (views);
}
