/**
 * Which logic worker owns an entity. One, from its spawn to its despawn: a byte an entity (GameObject._logicOwner), so
 * any thread can tell.
 *
 * A pinned entity's is the worker it is pinned to (its class's or its spawn's forceProcessOnLogicWorker, a worker index:
 * 0 is logic0, a real worker, so "not pinned" cannot be 0). The others' comes from their type and index: each type's ids
 * are dealt to the workers in turns (unpinnedLogicWorker).
 */

/** Not pinned: the entity's type and index say its worker (unpinnedLogicWorker). */
export const FORCE_PROCESS_ON_LOGIC_WORKER_NONE = -1;

/**
 * The ids a pool hands out go to the workers in turns, of more ids the more are alive already. Two costs pull apart:
 *   - a turn more on one worker is its entities' ticks more, and a type with few alive is often the one with long ticks: a
 *     hundred of 20 us, by blocks of 16, would leave one worker four more than the other, 80 us;
 *   - two workers that write entities of one cache line pass it to and fro. A line has 16 floats, and 64 of the marks that a
 *     move leaves (Transform._poseMoved). With many alive the ticks are short, and that is what costs: 100 000 that move,
 *     by blocks of 16 and of 64: 4.3 and 3.7 ns an entity with 2 workers, 6.2 and 5.1 with 3, 7.4 and 5.2 with 4
 *     (tests/bench/ownerBlocksMicrobench.mjs).
 * So one by one up to here, by 16 up to BY_64_FROM, and then by 64: a turn is never over a sixteenth of those alive.
 */
const BY_16_FROM = 256;
const BY_64_FROM = 4096;
/** The turn of the first block of 64: one an id, and then one a block of 16, came before it. */
const TURNS_BEFORE_64 = BY_16_FROM + ((BY_64_FROM - BY_16_FROM) >> 4);

/**
 * The logic worker of an entity that is not pinned. Its type's ids are dealt in the order the pool hands them out, from
 * the last one down, counted from the end of the last one's line of 64, for a block to start where a cache line does.
 * Each type's turns begin at another worker, or one worker would have the first entity of every type.
 * @param {number} entityIndex
 * @param {number} entityType
 * @param {number} lastIndex its type's last id
 * @param {number} logicWorkerCount
 * @param {number} [tickInterval] its class's: those that tick on the same frame are dealt evenly too (turnsForPhases)
 * @returns {number}
 */
export function unpinnedLogicWorker(entityIndex, entityType, lastIndex, logicWorkerCount, tickInterval = 1) {
  const lineEnd = lastIndex | 63;
  const before = lineEnd - entityIndex;
  let blockIds = 1;
  let block = before;
  let turn = before;
  if (before >= BY_64_FROM) {
    blockIds = 64;
    block = (before - BY_64_FROM) >> 6;
    turn = TURNS_BEFORE_64 + block;
  } else if (before >= BY_16_FROM) {
    blockIds = 16;
    block = (before - BY_16_FROM) >> 4;
    turn = BY_16_FROM + block;
  }
  if (tickInterval > 1) turn += turnsForPhases(block, blockIds, tickInterval | 0, logicWorkerCount);
  return (turn - (lineEnd - lastIndex) + entityType) % logicWorkerCount;
}

/**
 * The turns to skip up to a block of a type that ticks every `interval` frames. Those that tick on the same frame are
 * `interval` ids apart (tickBucketPhase), so the blocks they are in repeat every `repeat`, and plain turns can give one
 * worker all of them: one by one to two workers, with an interval of 2, one ticks everything on a frame and the other on
 * the next. With these skipped, each repeat begins one worker later than the one before it.
 */
function turnsForPhases(block, blockIds, interval, logicWorkerCount) {
  let a = interval;
  let b = blockIds;
  while (b !== 0) [a, b] = [b, a % b]; // a: the greatest common divisor
  const repeat = interval / a;
  const skip = (logicWorkerCount - ((repeat - 1) % logicWorkerCount)) % logicWorkerCount;
  return Math.floor(block / repeat) * skip;
}

/**
 * Every entity of a type's pool given to its worker: no pool has a pinned entity before the first spawn.
 * @param {Uint8Array} owners a worker index an entity
 * @param {number} entityType
 * @param {number} startIndex
 * @param {number} poolSize
 * @param {number} logicWorkerCount
 * @param {number} [tickInterval] its class's
 */
export function fillLogicOwners(owners, entityType, startIndex, poolSize, logicWorkerCount, tickInterval = 1) {
  const last = startIndex + poolSize - 1;
  for (let i = startIndex; i <= last; i++) {
    owners[i] = unpinnedLogicWorker(i, entityType, last, logicWorkerCount, tickInterval);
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
