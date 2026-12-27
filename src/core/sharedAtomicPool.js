// SharedAtomicPool.js - Base class for thread-safe object pools
// Provides atomic free list operations shared by DecorationPool, BulletPool, Joint
//
// THREAD SAFETY:
// - freeList and freeListTop are backed by SharedArrayBuffer
// - The free list is a lock-free Treiber stack (see atomicFreeList.js):
//   freeListTop[0] is the CAS-updated packed head, freeListTop[1] the free
//   count, and freeList holds the per-slot next links
// - E-129: a pool whose slot ids follow its maximum (slotIdsFromMax:
//   decorations, bullets) takes the FL4 stack past 65 535 slots: Uint32 links,
//   freeListTop[0] the head, [2] the free count. initializeFreeList binds the
//   operations once; up to 65 535 slots they are the u16 stack's, as always.
// - Any worker or the main thread can safely acquire/return indices
//
// ARCHITECTURE:
// - LIFO linked stack for O(1) allocation and deallocation
// - Subclasses implement spawn() to set their specific component data

import {
  resetU16,
  popU16,
  popIndicesU16,
  pushU16,
  pushIndicesU16,
  resetFl4,
  popFl4,
  popIndicesFl4,
  pushFl4,
  pushIndicesFl4,
  getFreeListCount,
} from '../util/atomicFreeList.js';
import { debugWorkerLog } from '../util/debugLog.js';
import { poolSlotWide } from '../util/poolSlotWidth.js';
import { acquireWordLock, releaseWordLock } from '../util/wordLock.js';

/**
 * Base class for atomic object pools backed by SharedArrayBuffer.
 * Provides thread-safe index allocation and deallocation.
 *
 * Subclasses must:
 * - Call super methods for pool management
 * - Implement their own spawn() method to set component data
 * - Use acquireIndex() to get a free slot
 * - Use returnToPool() when items die/despawn
 */
export class SharedAtomicPool {
    // Pool size (set during initialization)
    static maxCount = 0;
    static initialized = false;

    // Free list for O(1) allocation (lock-free linked stack backed by SAB)
    // Shared between all workers and main thread
    static freeList = null; // Uint16Array - per-slot next links (Uint32Array with FL4)
    static freeListTop = null; // Int32Array[2] - [0]=packed head, [1]=free count (Int32Array[4] with FL4)

    // E-129: true for a pool whose slot ids are 32-bit past 65 535 slots (poolSlotWidth.js).
    static slotIdsFromMax = false;
    // The free-list operations, bound by initializeFreeList: the u16 stack's, or FL4's for a wide pool.
    static _popSlot = popU16;
    static _popSlots = popIndicesU16;
    static _pushSlot = pushU16;
    static _pushSlots = pushIndicesU16;
    static _resetSlots = resetU16;

    // Pool name for logging (override in subclass)
    static poolName = 'SharedAtomicPool';

    /** A list lock in word 0 of `lockView` (the joints'): spins briefly, then a worker sleeps on it (N-669, wordLock.js). */
    static acquireSpinLock(lockView) {
        if (lockView) acquireWordLock(lockView, 0);
    }

    static releaseSpinLock(lockView) {
        if (lockView) releaseWordLock(lockView, 0);
    }

    /**
     * Initialize the pool with max count
     * @param {number} maxCount - Maximum number of items in pool
     */
    static initialize(maxCount) {
        this.maxCount = maxCount;
        this.initialized = true;
        debugWorkerLog(
            `${this.poolName}: Initialized with ${maxCount} items (indices 0-${maxCount - 1})`
        );
    }

    /**
     * Initialize the shared free list buffers
     * Called by workers to connect to the shared free list, after initialize(maxCount): a pool with
     * slotIdsFromMax past 65 535 slots binds FL4 (E-129), every other pool the u16 stack.
     * @param {SharedArrayBuffer} freeListBuffer - Buffer for next links (Uint16Array, or Uint32Array with FL4)
     * @param {SharedArrayBuffer} freeListTopBuffer - Buffer for head + count (Int32Array[2], or [4] with FL4)
     */
    static initializeFreeList(freeListBuffer, freeListTopBuffer) {
        const wide = this.slotIdsFromMax && poolSlotWide(this.maxCount);
        this.freeList = wide ? new Uint32Array(freeListBuffer) : new Uint16Array(freeListBuffer);
        this.freeListTop = new Int32Array(freeListTopBuffer);
        if (wide && (this.freeListTop.length < 4 || this.freeList.length < this.maxCount)) {
            throw new Error(`${this.poolName}: ${this.maxCount} slots need FL4 buffers (4 bytes a link, a 16-byte head)`);
        }
        this._popSlot = wide ? popFl4 : popU16;
        this._popSlots = wide ? popIndicesFl4 : popIndicesU16;
        this._pushSlot = wide ? pushFl4 : pushU16;
        this._pushSlots = wide ? pushIndicesFl4 : pushIndicesU16;
        this._resetSlots = wide ? resetFl4 : resetU16;
        debugWorkerLog(
            `${this.poolName}: Free list initialized (free: ${getFreeListCount(this.freeListTop)})`
        );
    }

    /**
     * Atomically acquire a free index from the pool
     * Thread-safe: lock-free CAS pop, safe against concurrent returns
     *
     * @returns {number} Free index (0 to maxCount-1), or -1 if pool exhausted
     */
    static acquireIndex() {
        if (!this.initialized || !this.freeList || !this.freeListTop) {
            return -1;
        }
        return this._popSlot(this.freeListTop, this.freeList);
    }

    /**
     * Batch acquire. Returns how many indices were written into outArray.
     */
    static acquireIndices(maxToPop, outArray, outOffset = 0) {
        if (!this.initialized || !this.freeList || !this.freeListTop || maxToPop <= 0) {
            return 0;
        }
        return this._popSlots(this.freeListTop, this.freeList, maxToPop, outArray, outOffset);
    }

    /**
     * Return an index to the free list (called when items die/despawn)
     * Thread-safe: lock-free CAS push, safe against concurrent acquires
     *
     * @param {number} index - Index to return to pool
     */
    static returnToPool(index) {
        if (!this.freeList || !this.freeListTop) return;
        if (index < 0 || index >= this.maxCount) return;
        this._pushSlot(this.freeListTop, this.freeList, index);
    }

    /**
     * Return the first `count` of `indices` at once: the free list is left as returnToPool leaves it for each in order,
     * in one exchange. All of them must be the pool's and taken, each once.
     *
     * @param {Uint16Array|Uint32Array} indices
     * @param {number} count
     */
    static returnAllToPool(indices, count) {
        if (count <= 0 || !this.freeList || !this.freeListTop) return;
        this._pushSlots(this.freeListTop, this.freeList, indices, count);
    }

    /**
     * Get the number of active items (total - free)
     * Eventually consistent - for stats and heuristics only
     *
     * @returns {number} Count of active items
     */
    static getActiveCount() {
        if (!this.initialized || !this.freeListTop) return 0;
        return this.maxCount - getFreeListCount(this.freeListTop);
    }

    /**
     * Get the number of free slots available
     * Eventually consistent - for stats and heuristics only
     *
     * @returns {number} Count of free slots
     */
    static getFreeCount() {
        if (!this.freeListTop) return 0;
        return getFreeListCount(this.freeListTop);
    }

    /**
     * Check if the pool is fully exhausted
     * @returns {boolean} True if no free slots available
     */
    static isExhausted() {
        if (!this.freeListTop) return true;
        return getFreeListCount(this.freeListTop) <= 0;
    }

    /**
     * Check if the pool has available capacity
     * @returns {boolean} True if at least one slot is free
     */
    static hasCapacity() {
        if (!this.freeListTop) return false;
        return getFreeListCount(this.freeListTop) > 0;
    }

    /**
     * Reset the pool to uninitialized state
     * Called when switching scenes to clear stale static state
     */
    static reset() {
        this.maxCount = 0;
        this.initialized = false;
        this.freeList = null;
        this.freeListTop = null;
        this._popSlot = popU16;
        this._popSlots = popIndicesU16;
        this._pushSlot = pushU16;
        this._pushSlots = pushIndicesU16;
        this._resetSlots = resetU16;
    }

    /**
     * Reset the free list to full, in a fresh pool's order (atomicFreeList.js chainLinks). Used by despawnAll().
     *
     * NOT thread-safe: only call while no other thread spawns/despawns.
     */
    static resetFreeList() {
        if (!this.freeList || !this.freeListTop || this.maxCount === 0) return;
        this._resetSlots(this.freeListTop, this.freeList, this.maxCount);
    }
}
