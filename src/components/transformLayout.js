// Transform's block, the one layout of it: its columns and, after them, its link region (DX-PARENT). transform.js
// binds the component on it and the physics host (src/box2d/physicsHost.js) binds the same bytes; this module imports
// nothing, so the physics worker takes it without Component and the engine behind it. Appended, never moved.

/** Transform's columns in buffer order (Transform.ARRAY_SCHEMA is a copy of it). */
export const TRANSFORM_COLUMNS = Object.freeze({
  active: Uint8Array, // 0 = inactive, 1 = active, ACTIVE_DESPAWNING while its despawn runs
  entityType: Uint8Array, // Entity type ID (auto-assigned during registration)
  // DX-PARENT: the entity this one follows (entityIdNone: none; a saved game remaps it), and where it sits in its
  // parent's frame. Logic writes them and poses the children from them (src/core/childLinks.js); physics reads them for
  // its kinematic children.
  parent: Object.freeze({ type: Uint16Array, entityId: true }), // at the scene's entity id width (Transform, the host)
  localX: Float32Array,
  localY: Float32Array,
  localRotation: Float32Array,
  // DX-WORLD3D: height above the floor (px, positive up, 0 the floor). A root's is the game's; a child's is the
  // engine's, its parent's z plus its localZ (logic composes it with the child's x and y), and read-only. Every pass
  // that draws, lights or casts reads this one column: z = 0 is the flat picture.
  z: Float32Array,
  localZ: Float32Array,
});

// The link region's words (Int32).
/** Logic moves it (Atomics.add) at every link change; logic and physics rebuild their child lists when it moved. */
export const LINK_VERSION = 0;
/** Live links (logic, Atomics.add and Atomics.sub): 0 = no entity follows another. */
export const LINK_COUNT = 1;
/** The published child list's seqlock (logic, N-711; physics before): odd while the list is written. */
export const LINK_LIST_SEQ = 2;
/** Entries in the published child list. */
export const LINK_LIST_COUNT = 3;
/** Orphans logic's child walk queued, ever (its cursor, Int32 arithmetic). */
export const LINK_ORPHAN_HEAD = 4;
/** Orphans logic0 took, ever (its cursor). */
export const LINK_ORPHAN_TAIL = 5;
/**
 * N-677: pre-render's frame count (Atomics.store before each collect, never 0 once it ran): a despawn stamps it on its
 * slot (Transform.lifeEnd), so the emit finds a slot recycled since its collect without a copy of every life.
 */
export const LINK_DRAW_FRAME = 6;
/**
 * N-711: the poses of the entity trees, in twos: odd while a logic worker poses them (logicFrameClaim.js beginCompose),
 * so one worker at a time does.
 */
export const LINK_COMPOSE_SEQ = 7;
/**
 * N-701: lives ended, ever (Transform.endLife adds one after it moves the life): pre-render looks for entities gone since
 * the logic frame it draws only when this moved since that frame was captured (logicCapture.js).
 */
export const LINK_LIVES_ENDED = 8;
/**
 * N-701: the logic workers busy in a frame's work (one bit each, the low 24) and the frames begun (the top byte): the
 * worker whose frame end leaves no bit set poses the children and captures the frame (logicFrameClaim.js).
 */
export const LINK_FRAME_CLAIM = 9;
/**
 * N-711: the kinematic children in logic's child list (its walk's count when it rebuilt it): physics builds a drive list
 * of its own only when there is one.
 */
export const LINK_KINEMATIC = 10;
/**
 * N-714: a local pose (localX, localY, localRotation, localZ) was written: Transform's setters, a link that keeps the
 * child in place and the spawn keys store LOCAL_WRITE_CAPTURES (Transform._localWritten); each logic capture copies the
 * local pose of the children under a body while it is above 0, and takes one off (logicCapture.js).
 */
export const LINK_LOCAL_WRITES = 11;
export const LINK_WORDS = 12;
/**
 * N-714: the logic captures that copy the children's local poses after one was written: a pose written every other
 * tick or so keeps every capture copying.
 */
export const LOCAL_WRITE_CAPTURES = 3;
/** The orphan ring's entries (a power of two). More orphans in one step wait for the next one. */
export const LINK_ORPHAN_CAP = 1024;
/**
 * E-701: entities a chunk of the capture's pending summary is 1 << this (4 096; wasm/captureMarks.c's CHUNK, a
 * multiple of its blocks of sixteen).
 */
export const PENDING_CHUNK_SHIFT = 12;

/** E-701: the pending summary's bytes for `count` entities, a byte a chunk (PENDING_CHUNK_SHIFT). */
export function pendingChunkCount(count) {
  return ((count | 0) + (1 << PENDING_CHUNK_SHIFT) - 1) >> PENDING_CHUNK_SHIFT;
}

/**
 * The link region's parts for `count` entities, in bytes from the region's start (which is 8-aligned, after the
 * columns): the words, the life of each child's parent when it was linked (Int32), the published child list (Int32),
 * the orphan ring (Int32, LINK_ORPHAN_CAP), each entity's life (Int32), the pre-render frame each entity's life last
 * ended in (Int32), then (E-692) each entity's moved mark (x, y) and its capture's pending slots, then (E-699) its
 * turned mark (rotation, z) (a byte each, on 8 bytes: logicCapture.js), then (E-701) a byte a chunk of entities, the
 * slots any entity of the chunk may be pending in (pendingChunkCount, on 8 bytes).
 * @param {number} count
 */
export function linkRegionLayout(count) {
  const n = count | 0;
  const parentLife = LINK_WORDS * 4;
  const list = parentLife + n * 4;
  const orphans = list + n * 4;
  const life = orphans + LINK_ORPHAN_CAP * 4;
  const lifeEnd = life + n * 4;
  const moved = lifeEnd + n * 4;
  const pending = moved + ((n + 7) & ~7);
  const turned = pending + ((n + 7) & ~7);
  const pendingChunks = turned + ((n + 7) & ~7);
  return {
    parentLife, list, orphans, life, lifeEnd, moved, pending, turned, pendingChunks,
    bytes: pendingChunks + ((pendingChunkCount(n) + 7) & ~7),
  };
}

/**
 * The link region's views, for a Transform block at `byteOffset` (a multiple of 8) whose columns take `columnBytes`:
 * the region starts at the next multiple of 8 after them.
 * @param {ArrayBufferLike} buffer
 * @param {number} count
 * @param {number} byteOffset
 * @param {number} columnBytes
 */
export function bindLinkRegion(buffer, count, byteOffset, columnBytes) {
  const n = count | 0;
  const at = byteOffset + ((columnBytes + 7) & ~7);
  const layout = linkRegionLayout(n);
  return {
    words: new Int32Array(buffer, at, LINK_WORDS),
    parentLife: new Int32Array(buffer, at + layout.parentLife, n),
    list: new Int32Array(buffer, at + layout.list, n),
    orphans: new Int32Array(buffer, at + layout.orphans, LINK_ORPHAN_CAP),
    life: new Int32Array(buffer, at + layout.life, n),
    lifeEnd: new Int32Array(buffer, at + layout.lifeEnd, n),
    moved: new Uint8Array(buffer, at + layout.moved, n),
    pending: new Uint8Array(buffer, at + layout.pending, n),
    turned: new Uint8Array(buffer, at + layout.turned, n),
    pendingChunks: new Uint8Array(buffer, at + layout.pendingChunks, pendingChunkCount(n)),
  };
}
