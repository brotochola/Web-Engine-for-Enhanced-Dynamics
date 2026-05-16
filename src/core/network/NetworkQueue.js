/**
 * NetworkQueue — worker-safe static class for the spawn/despawn event ring buffer.
 *
 * Follows the Camera / DebugDraw pattern: a single SharedArrayBuffer is created
 * by the Scene, passed to every worker via the standard init message, and each
 * worker calls NetworkQueue.initialize(sab) to set up its own typed-array views
 * over the same memory.
 *
 * Producer: logic workers write spawn/despawn events via registerSpawn / registerDespawn.
 * Consumer: NetworkHostWorker drains the queue each frame and sends binary messages
 *           to all connected client peers over their reliable DataChannel ports.
 *
 * Ring buffer layout (SAB):
 *   Bytes  0– 3   Int32   writeHead  (atomic counter, wraps mod CAPACITY)
 *   Bytes  4– 7   Int32   readHead   (only written by NetworkHostWorker)
 *   Bytes  8–end  entries (CAPACITY × ENTRY_BYTES)
 *
 * Each 16-byte entry (Uint16 view, 8 slots at base = 2 + slot*8):
 *   [base+0]  Uint16   type        1 = SPAWN, 2 = DESPAWN
 *   [base+1]  Uint16   entityTypeId
 *   [base+2]  Uint16   entityIndex
 *   [base+3]  Uint16   padding
 *   Float32 at (2 + slot*4)+2   x   (only meaningful for SPAWN)
 *   Float32 at (2 + slot*4)+3   y   (only meaningful for SPAWN)
 *
 * NOTE: This file must remain free of any browser or Node.js APIs so it can
 * be imported in both worker and main-thread scopes.
 */

import { NET_QUEUE } from './NetworkWorkerProtocol.js';

export class NetworkQueue {
  /** @type {Int32Array|null}  [writeHead, readHead] */
  static _hdr = null;
  /** @type {Uint16Array|null}  full SAB view for type/entityType/entityIndex fields */
  static _i16 = null;
  /** @type {Float32Array|null}  full SAB view for x/y fields */
  static _f32 = null;

  /**
   * Initializes the typed-array views over the shared SAB.
   * Called once per worker by AbstractWorker.initializeCommonBuffers.
   * @param {SharedArrayBuffer} sab
   */
  static initialize(sab) {
    if (!sab) return;
    NetworkQueue._hdr = new Int32Array(sab, 0, 2);
    NetworkQueue._i16 = new Uint16Array(sab);
    NetworkQueue._f32 = new Float32Array(sab);
  }

  /**
   * Records a spawn event in the ring buffer.
   * Called from gameObject.js immediately after instance.setup() runs.
   * Thread-safe: Atomics.add on writeHead ensures each caller gets a unique slot.
   *
   * @param {number} entityIndex   Global entity index
   * @param {number} entityTypeId  EntityClass.entityType
   * @param {number} x             Transform.x at spawn time
   * @param {number} y             Transform.y at spawn time
   */
  static registerSpawn(entityIndex, entityTypeId, x, y) {
    if (!NetworkQueue._hdr) return;
    console.log("#NetworkQueue.registerSpawn entityIndex", entityIndex);
    // Atomic increment gives each caller a unique slot (wraps at CAPACITY).
    const slot = Atomics.add(NetworkQueue._hdr, 0, 1) & (NET_QUEUE.CAPACITY - 1);
    // Each entry occupies 8 Uint16 slots; header = 2 Int32s = 4 bytes = 2 Uint32s = 4 Uint16s
    const base = NET_QUEUE.HEADER_INTS * 2 + slot * (NET_QUEUE.ENTRY_BYTES >> 1);
    NetworkQueue._i16[base + 0] = 1;            // type = SPAWN
    NetworkQueue._i16[base + 1] = entityTypeId;
    NetworkQueue._i16[base + 2] = entityIndex;
    NetworkQueue._i16[base + 3] = 0;            // padding
    // Float32 view: header = 2 Int32s = 2 floats; each entry = 16 bytes = 4 floats
    const fbase = NET_QUEUE.HEADER_INTS + slot * (NET_QUEUE.ENTRY_BYTES >> 2);
    NetworkQueue._f32[fbase + 2] = x;
    NetworkQueue._f32[fbase + 3] = y;
  }

  /**
   * Records a despawn event in the ring buffer.
   * Called from gameObject.despawn() after Transform.active[i] = 0.
   * Thread-safe: same Atomics.add slot acquisition as registerSpawn.
   *
   * @param {number} entityIndex  Global entity index
   */
  static registerDespawn(entityIndex) {
    if (!NetworkQueue._hdr) return;
    const slot = Atomics.add(NetworkQueue._hdr, 0, 1) & (NET_QUEUE.CAPACITY - 1);
    const base = NET_QUEUE.HEADER_INTS * 2 + slot * (NET_QUEUE.ENTRY_BYTES >> 1);
    NetworkQueue._i16[base + 0] = 2; // type = DESPAWN
    NetworkQueue._i16[base + 1] = 0;
    NetworkQueue._i16[base + 2] = entityIndex;
    NetworkQueue._i16[base + 3] = 0;
  }
}
