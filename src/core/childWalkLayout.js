// N-711: the child walk's region in the engine block (wasmMemoryMap.js 'childWalk'): the depth-ordered child list the
// composing logic worker builds from Transform's links (childLinks.js), each entry's kind and its localRotation's cached
// cos and sin, the orphans queued since the list was built, and the walk kernel's column table (wasm/childCompose.c,
// childComposeClient.js). One for every logic worker: one at a time composes (the last to finish a frame's ticks), so
// the list lives here with the link version and the counts it was built with, and a worker that did not build it takes
// it as it is. Free of engine imports, as the other layouts.

import { CHILD_COMPOSE_SLOTS } from '../wasm/kernelTables.js';

/** The header's words: the link version the list was built from, its entries, those with a body, the kinematic ones. */
export const WALK_BUILT = 0;
export const WALK_COUNT = 1;
export const WALK_BODIED = 2;
export const WALK_KINEMATIC = 3;
const HEADER_BYTES = 16;
/** The kernel's column table, after the header: a u32 a slot, in whole doubles. */
const TABLE_BYTE = HEADER_BYTES;
const TABLE_BYTES = ((CHILD_COMPOSE_SLOTS.length * 4 + 7) & ~7) >>> 0;

/** A cache line. Each float or int array starts on one, a line past the end of the one before (see childWalkViews). */
const LINE = 64;
const lineUp = (byte) => (byte + LINE - 1) & ~(LINE - 1);
/** The most the line starts and gaps add: the first array's start, and three more each a line on and a line apart. */
const LINES_BYTES = LINE - 1 + 3 * (2 * LINE - 1);

/**
 * The region's bytes for `entities` slots: header, table, then cos and sin (f32), list (i32), turn (f32), kind, queued.
 */
export function childWalkBytes(entities) {
  const e = entities | 0;
  return (HEADER_BYTES + TABLE_BYTES + LINES_BYTES + e * 18 + 7) & ~7;
}

/**
 * The region's views at byte `at` of `buffer` (8-aligned), for `entities` slots. cos, sin, list and turn each start a line
 * past the end of the one before: with an entity count that is a multiple of 1024 they would otherwise start at one
 * address mod 4 KB, where the CPU takes a store to one for a store to the others (4K aliasing).
 * @returns {{ built: Int32Array, tableByte: number, table: Uint32Array, cos: Float32Array, sin: Float32Array,
 *   list: Int32Array, turn: Float32Array, kind: Uint8Array, queued: Uint8Array }}
 */
export function childWalkViews(buffer, at, entities) {
  const e = entities | 0;
  let byte = lineUp(at + HEADER_BYTES + TABLE_BYTES);
  const cos = new Float32Array(buffer, byte, e);
  byte = lineUp(byte + e * 4) + LINE;
  const sin = new Float32Array(buffer, byte, e);
  byte = lineUp(byte + e * 4) + LINE;
  const list = new Int32Array(buffer, byte, e);
  byte = lineUp(byte + e * 4) + LINE;
  const turn = new Float32Array(buffer, byte, e);
  byte += e * 4;
  const kind = new Uint8Array(buffer, byte, e);
  byte += e;
  const queued = new Uint8Array(buffer, byte, e);
  return {
    built: new Int32Array(buffer, at, 4),
    tableByte: at + TABLE_BYTE,
    table: new Uint32Array(buffer, at + TABLE_BYTE, CHILD_COMPOSE_SLOTS.length),
    cos,
    sin,
    list,
    turn,
    kind,
    queued,
  };
}
