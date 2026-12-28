/**
 * A type's pool: the slots that no entity has, which any thread takes and gives back (lock-free stacks, atomicFreeList.js).
 * On the class: freeList, a link a slot, and freeListTop, the head of the free ones.
 *
 * With several logic workers each has a stretch of the pool (logicOwner.js), and each stretch a stack of its own: their
 * heads are the class's freeListTops, a cache line apart, by worker. With one it is null.
 */
import { freeListCountHint, getFreeListCount, popEntity, pushEntity, pushFreeSet, resetEntity } from '../util/atomicFreeList.js';
import { EntityIdArray, entityIdBytes } from '../util/entityIdWidth.js';
import { stretchSlots, unpinnedLogicWorker } from '../util/logicOwner.js';

const LINE_BYTES = 64;

/** The words of a stack's head: atomicFreeList.js tells the two kinds apart by them. */
const headWords = () => (entityIdBytes() === 4 ? 4 : 2);

/** The two shared buffers of a pool, for bindEntityPool on every thread. */
export function newEntityPoolBuffers(poolSize, logicWorkerCount) {
  return {
    links: new SharedArrayBuffer(poolSize * entityIdBytes()),
    heads: new SharedArrayBuffer(logicWorkerCount > 1 ? logicWorkerCount * LINE_BYTES : headWords() * 4),
  };
}

/** The class's pool on this thread. */
export function bindEntityPool(EntityClass, links, heads) {
  const words = headWords();
  EntityClass.freeList = new (EntityIdArray())(links);
  const stacks = Math.max(1, heads.byteLength / LINE_BYTES);
  const tops = Array.from({ length: stacks }, (_, s) => new Int32Array(heads, s * LINE_BYTES, words));
  EntityClass.freeListTop = tops[0];
  EntityClass.freeListTops = stacks > 1 ? tops : null;
}

/** Every slot free. */
export function fillEntityPool(EntityClass) {
  const { freeList, freeListTop, freeListTops } = EntityClass;
  const tops = freeListTops ?? [freeListTop];
  const slots = stretchSlots(freeList.length, tops.length);
  tops.forEach((top, s) => resetEntity(top, freeList, Math.min(freeList.length, (s + 1) * slots), s * slots));
}

/**
 * A slot for an entity to be born in.
 * @param {Function} EntityClass
 * @param {number} pinned the logic worker it is pinned to, or -1
 * @returns {number} the entity's index, or -1: the pool is full
 */
export function takeSlot(EntityClass, pinned) {
  const tops = EntityClass.freeListTops;
  if (!tops) return popEntity(EntityClass.freeListTop, EntityClass.freeList, EntityClass.startIndex);
  const from = pinned >= 0 && freeListCountHint(tops[pinned]) > 0 ? pinned : stretchWithFewest(EntityClass, tops);
  // Another thread may have taken the last one there since: then any other's.
  for (let k = 0; k < tops.length; k++) {
    const i = popEntity(tops[(from + k) % tops.length], EntityClass.freeList, EntityClass.startIndex);
    if (i >= 0) return i;
  }
  return -1;
}

/**
 * The worker whose stretch has the fewest slots taken, of those with a free one. Of several, another one first for each
 * type, or one worker would have the only entity of every type.
 */
function stretchWithFewest(EntityClass, tops) {
  const { poolSize, entityType } = EntityClass;
  const slots = stretchSlots(poolSize, tops.length);
  let worker = 0;
  let fewest = Infinity;
  for (let k = 0; k < tops.length; k++) {
    const w = (entityType + k) % tops.length;
    const free = freeListCountHint(tops[w]);
    const taken = Math.min(slots, poolSize - w * slots) - free;
    if (free > 0 && taken < fewest) {
      fewest = taken;
      worker = w;
    }
  }
  return worker;
}

/** The slot of an entity that is over. */
export function giveSlot(EntityClass, index) {
  const { freeListTops, startIndex, poolSize } = EntityClass;
  const top = freeListTops
    ? freeListTops[unpinnedLogicWorker(index - startIndex, poolSize, freeListTops.length)]
    : EntityClass.freeListTop;
  pushEntity(top, EntityClass.freeList, index, startIndex);
}

/**
 * The slots of many at once (despawnAll), in one exchange a stack.
 * @param {Function} EntityClass
 * @param {Set<number>} indices none of them free
 */
export function giveSlots(EntityClass, indices) {
  const { freeList, freeListTop, freeListTops, startIndex, poolSize } = EntityClass;
  const tops = freeListTops ?? [freeListTop];
  const slots = stretchSlots(poolSize, tops.length);
  tops.forEach((top, s) => pushFreeSet(top, freeList, indices, Math.min(poolSize, (s + 1) * slots), startIndex, s * slots));
}

/** How many slots are free. */
export function freeSlots(EntityClass) {
  const tops = EntityClass.freeListTops;
  if (!tops) return getFreeListCount(EntityClass.freeListTop);
  let free = 0;
  for (const top of tops) free += getFreeListCount(top);
  return free;
}
