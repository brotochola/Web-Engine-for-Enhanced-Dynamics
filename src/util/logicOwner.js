/**
 * Which logic worker owns an entity. One, from its spawn to its despawn: a byte an entity (GameObject._logicOwner), so
 * any thread can tell.
 *
 * A pinned entity's is the worker it is pinned to (its class's or its spawn's forceProcessOnLogicWorker, a worker index:
 * 0 is logic0, a real worker, so "not pinned" cannot be 0). The others' comes from their index: each type's pool goes
 * to the workers by blocks of ids, in turns.
 */

/** Not pinned: the entity's block of ids says its worker (blockLogicWorker). */
export const FORCE_PROCESS_ON_LOGIC_WORKER_NONE = -1;

/** The largest block: 64 ids. They fill the cache lines of every column, a byte one too. */
const OWNER_BLOCK_SHIFT_MAX = 6;

/**
 * The blocks of ids a type's pool goes to the logic workers by, as a power of two: up to 64 ids, so two workers that write
 * their own entities' columns do not write the same cache line, and at least eight blocks a worker, so a pool that is small
 * or nearly empty (it hands out its ids one after another, from the last down) is shared out too. Thirty tanks go id by id.
 * @param {number} poolSize
 * @param {number} logicWorkerCount
 * @returns {number} 0 to 6
 */
export function ownerBlockShift(poolSize, logicWorkerCount) {
  const ids = Math.floor(poolSize / (logicWorkerCount * 8));
  return ids < 2 ? 0 : Math.min(31 - Math.clz32(ids), OWNER_BLOCK_SHIFT_MAX);
}

/**
 * The logic worker of an entity that is not pinned. A block starts at a multiple of its size, whatever id the pool starts
 * at: the columns' cache lines do. The pool's first block may be a short one, and is worker 0's.
 * @param {number} entityIndex
 * @param {number} startIndex its type's first id
 * @param {number} shift its type's ownerBlockShift
 * @param {number} logicWorkerCount
 * @returns {number}
 */
export function blockLogicWorker(entityIndex, startIndex, shift, logicWorkerCount) {
  return ((entityIndex >> shift) - (startIndex >> shift)) % logicWorkerCount;
}

/**
 * Every entity of a type's pool given to its block's worker: no pool has a pinned entity before the first spawn.
 * @param {Uint8Array} owners a worker index an entity
 * @param {number} startIndex
 * @param {number} poolSize
 * @param {number} logicWorkerCount
 */
export function fillLogicOwners(owners, startIndex, poolSize, logicWorkerCount) {
  const shift = ownerBlockShift(poolSize, logicWorkerCount);
  const end = startIndex + poolSize;
  for (let i = startIndex; i < end; i++) owners[i] = blockLogicWorker(i, startIndex, shift, logicWorkerCount);
}

/**
 * Clamp a spawn request. One worker or a negative request → not forced.
 * @param {number} requestedWorkerIndex
 * @param {number} logicWorkerCount
 * @returns {number}
 */
export function resolveForceProcessOnLogicWorker(requestedWorkerIndex, logicWorkerCount) {
  const n = logicWorkerCount | 0;
  const r = requestedWorkerIndex | 0;
  if (n <= 1 || r < 0) return FORCE_PROCESS_ON_LOGIC_WORKER_NONE;
  return r % n;
}

/**
 * The logic worker a class pins its entities to (its static forceProcessOnLogicWorker), or −1.
 * @param {Function} EntityClass
 * @param {number} logicWorkerCount
 * @returns {number}
 */
export function classLogicWorker(EntityClass, logicWorkerCount) {
  const pin = EntityClass.forceProcessOnLogicWorker; // GameObject's own is the array of every entity's pin
  return resolveForceProcessOnLogicWorker(
    typeof pin === 'number' ? pin : FORCE_PROCESS_ON_LOGIC_WORKER_NONE,
    logicWorkerCount,
  );
}

/**
 * Which logic worker should tick this active-list slot.
 * If this entity has a forced worker, that worker ticks it; otherwise
 * worker `activeListSlot % logicWorkerCount` ticks it.
 *
 * @param {number} activeListSlot
 * @param {number} entityIndex
 * @param {number} logicWorkerCount
 * @param {Int16Array} forceProcessOnLogicWorker
 * @returns {number}
 */
export function logicWorkerThatShouldTick(
  activeListSlot,
  entityIndex,
  logicWorkerCount,
  forceProcessOnLogicWorker,
) {
  const forced = forceProcessOnLogicWorker[entityIndex];
  if (forced >= 0) return forced;
  return activeListSlot % logicWorkerCount;
}

/**
 * Contiguous [start, end) of an active list for this worker.
 * Covers 0..count-1 exactly once across workers. W=1 is the whole list.
 * @param {number} count
 * @param {number} workerIndex
 * @param {number} workerCount
 * @returns {{ start: number, end: number }}
 */
export function logicBlockRange(count, workerIndex, workerCount) {
  const n = count | 0;
  const w = workerCount | 0;
  const i = workerIndex | 0;
  if (w <= 1 || n <= 0) return { start: 0, end: n };
  const span = (n / w) | 0;
  const rem = n - span * w;
  const start = i * span + (i < rem ? i : rem);
  const len = span + (i < rem ? 1 : 0);
  return { start, end: start + len };
}

/**
 * Frame phase for tickInterval buckets.
 * Matches the countdown: next starts at (id % interval) + 1, first frame is 1,
 * tick when the pre-decrement hits 0, then reset to interval.
 * @param {number} entityIndex
 * @param {number} interval
 * @returns {number}
 */
export function tickBucketPhase(entityIndex, interval) {
  const n = interval | 0;
  if (n <= 1) return 0;
  return ((entityIndex % n) + 1) % n;
}

/**
 * One phase's ids of a type's active list ([count, ids...], ascending) into `bucket`, ascending, without walking the
 * list: each id of the phase is looked for where the one before it was, plus as far as that one was from its own
 * (between two of them there are at most `interval` rows, fewer by the free slots). The ids tickBucketPhase would pick
 * from the whole list. Another worker may be moving the list's rows meanwhile: it ends, and never past the bucket.
 * @param {Uint16Array|Uint32Array} bucket room for every id of the phase in the type's pool
 * @param {Uint16Array|Uint32Array} list
 * @param {number} count the list's ids
 * @param {number} interval above 1
 * @param {number} phase
 * @returns {number} how many ids the bucket got
 */
export function fillTickBucket(bucket, list, count, interval, phase) {
  if (count <= 0) return 0;
  const room = bucket.length;
  const first = list[1];
  const last = list[count];
  let id = first + ((phase + interval - tickBucketPhase(first, interval)) % interval);
  let at = 1; // the row of the last id looked for, or of the next one alive after it
  let stride = 0;
  let n = 0;
  while (id <= last && n < room) {
    let row = at + stride;
    if (row > count) row = count;
    while (row > at && list[row] > id) row--;
    while (row < count && list[row] < id) row++;
    const found = list[row];
    stride = row - at;
    at = row;
    if (found === id) bucket[n++] = id;
    // The next id of the phase, past the ones a stretch of free slots holds.
    id += found > id ? (((found - id + interval - 1) / interval) | 0) * interval : interval;
  }
  return n;
}
