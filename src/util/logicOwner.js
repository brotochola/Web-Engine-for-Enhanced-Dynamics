/**
 * Which logic worker owns an entity. One, from its spawn to its despawn: a byte an entity (GameObject._logicOwner), so
 * any thread can tell.
 *
 * A pinned entity's is the worker it is pinned to (its class's or its spawn's forceProcessOnLogicWorker, a worker index:
 * 0 is logic0, a real worker, so "not pinned" cannot be 0). The others' comes from their slot: each type's pool is shared
 * out in as many stretches of slots as there are logic workers, one each, and a spawn takes a slot of the stretch with
 * the fewest alive (src/core/entityPool.js), so the workers have as many of the type each.
 *
 * A stretch, and not turns of so many slots, for what the ticks read: a worker that goes over every other block of a
 * column has the processor fetch ahead lines that are the other's, and the fewer ids of a block tick on a frame the more
 * of the time that is. A dozen columns, 10 000 entities that tick every 4 frames: 12 to 14 ns each in stretches and 16 to
 * 19 in turns of 16 or of 64 slots with 2 workers, 13 to 15 and 19 to 31 with 3 (tests/bench/ownerBlocksMicrobench.mjs).
 */

/** Not pinned: the entity's slot says its worker (unpinnedLogicWorker). */
export const FORCE_PROCESS_ON_LOGIC_WORKER_NONE = -1;

/** The slots of a logic worker's stretch of a pool. The last worker's has those that are left. */
export function stretchSlots(poolSize, logicWorkerCount) {
  return Math.ceil(poolSize / logicWorkerCount);
}

/**
 * The logic worker of an entity that is not pinned.
 * @param {number} slot of its type's pool, from 0
 * @param {number} poolSize
 * @param {number} logicWorkerCount
 * @returns {number}
 */
export function unpinnedLogicWorker(slot, poolSize, logicWorkerCount) {
  return Math.floor(slot / stretchSlots(poolSize, logicWorkerCount));
}

/**
 * Every entity of a type's pool given to its worker: no pool has a pinned entity before the first spawn.
 * @param {Uint8Array} owners a worker index an entity
 * @param {number} startIndex
 * @param {number} poolSize
 * @param {number} logicWorkerCount
 */
export function fillLogicOwners(owners, startIndex, poolSize, logicWorkerCount) {
  const slots = stretchSlots(poolSize, logicWorkerCount);
  const end = startIndex + poolSize;
  for (let worker = 0, first = startIndex; first < end; worker++, first += slots) {
    owners.fill(worker, first, Math.min(end, first + slots));
  }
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
 * The logic worker a spawn pins its entity to, its config's forceProcessOnLogicWorker or else its class's, or −1.
 * @param {Function} EntityClass
 * @param {object} spawnConfig
 * @param {number} logicWorkerCount
 * @returns {number}
 */
export function spawnLogicWorker(EntityClass, spawnConfig, logicWorkerCount) {
  const pin = spawnConfig?.forceProcessOnLogicWorker;
  return typeof pin === 'number'
    ? resolveForceProcessOnLogicWorker(pin, logicWorkerCount)
    : classLogicWorker(EntityClass, logicWorkerCount);
}

/**
 * Contiguous [start, end) of `count` slots for this worker (the tweens': an entity's worker is another matter).
 * Covers 0..count-1 exactly once across workers. W=1 is all of them.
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
 * One phase's ids of a worker's list of a type ([count, ids...], ascending) into `bucket`, ascending, without walking the
 * list: each id of the phase is looked for where the one before it was, plus as far as that one was from its own
 * (between two of them there are at most `interval` rows, fewer by the free slots). The ids tickBucketPhase would pick
 * from the whole list.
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
