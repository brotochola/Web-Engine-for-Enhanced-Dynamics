/**
 * Spawn/despawn command ring (MPSC writers, logic0 consumer).
 * Mirror of the Box2D command ring, no WASM.
 *
 * Header (i32): write, read, capacity, overflow.
 * Slot stride 8 i32:
 *   0 seq
 *   1 kind (1=spawn, 2=despawn)
 *   2 typeId      — values are Uint16 today; field is i32 so a later
 *                   Uint32 type ceiling does not change the protocol.
 *   3 entityIndex — values are Uint16 today (MAX_ENTITIES 65535); field
 *                   is i32 so a later Uint32 pool does not change the protocol.
 *   4–5 x, y as f32
 *   6 owner       — the spawn's resolved forceProcessOnLogicWorker (−1 = none),
 *                   so a pin passed in the config survives the trip; a despawn's
 *                   is its entity's generation when it was sent (−1 = not given)
 *   7 pad
 *
 * Only spawns whose owner is logic0 (or none) ride the ring: logic0 drains it,
 * and a spawn owned by another worker goes straight there by message.
 *
 * Capacity is the entity pool rounded up to a power of two (covers one create() of 65k). Full ring
 * returns false; callers escape to the existing postMessage spawn/despawn.
 *
 * N-484: WRITE, READ and the slot sequences are Int32 counts that wrap past 2^31 - 1 (a day or more of commands).
 * The slot is count & (capacity - 1), which a power-of-two capacity keeps in order across the wrap, and every
 * comparison of two counts goes through | 0, so the ring keeps working after it.
 *
 * A writer never waits for its slot (F13): it claims count W only while W - READ < capacity, so the slot's last
 * command (W - capacity) is behind READ, and the consumer frees a slot (seq = W) before it moves READ past it.
 */
import { onSceneReset } from './sceneReset.js';

export const SPAWN_CMD_KIND = Object.freeze({
  SPAWN: 1,
  DESPAWN: 2,
});

const SPAWN_CMD_HEADER_I32 = 4;
const SPAWN_CMD_STRIDE_I32 = 8;

const HDR_WRITE = 0;
const HDR_READ = 1;
const HDR_CAP = 2;
const HDR_OVERFLOW = 3;

let ringI32 = null;
let ringF32 = null;
let capacity = 0;

export function createSpawnCommandRingSab(entityCapacity) {
  const want = Math.max(1, entityCapacity | 0);
  let cap = 1;
  while (cap < want) cap *= 2;
  const bytes = (SPAWN_CMD_HEADER_I32 + cap * SPAWN_CMD_STRIDE_I32) * 4;
  const sab = new SharedArrayBuffer(bytes);
  const i32 = new Int32Array(sab);
  Atomics.store(i32, HDR_WRITE, 0);
  Atomics.store(i32, HDR_READ, 0);
  Atomics.store(i32, HDR_CAP, cap);
  Atomics.store(i32, HDR_OVERFLOW, 0);
  for (let i = 0; i < cap; i++) {
    i32[SPAWN_CMD_HEADER_I32 + i * SPAWN_CMD_STRIDE_I32] = i;
  }
  return sab;
}

export function bindSpawnCommandRing(sab) {
  if (!sab) {
    ringI32 = null;
    ringF32 = null;
    capacity = 0;
    return;
  }
  ringI32 = new Int32Array(sab);
  ringF32 = new Float32Array(sab);
  capacity = Atomics.load(ringI32, HDR_CAP) | 0;
}

onSceneReset(() => bindSpawnCommandRing(null));

export function isSpawnCommandRingBound() {
  return ringI32 != null && capacity > 0;
}

export function spawnCommandRingCapacity() {
  return capacity;
}

export function spawnCommandRingOverflowCount() {
  return ringI32 ? Atomics.load(ringI32, HDR_OVERFLOW) : 0;
}

function tryPush(kind, typeId, entityIndex, x, y, owner) {
  if (!ringI32) return false;
  const cap = capacity;
  for (;;) {
    const write = Atomics.load(ringI32, HDR_WRITE);
    const read = Atomics.load(ringI32, HDR_READ);
    if (((write - read) | 0) >= cap) {
      Atomics.add(ringI32, HDR_OVERFLOW, 1);
      return false;
    }
    if (Atomics.compareExchange(ringI32, HDR_WRITE, write, write + 1) !== write) {
      continue;
    }
    // The slot is free (its last lap's command is behind READ: see the header).
    const base = SPAWN_CMD_HEADER_I32 + (write & (cap - 1)) * SPAWN_CMD_STRIDE_I32;
    ringI32[base + 1] = kind | 0;
    ringI32[base + 2] = typeId | 0;
    ringI32[base + 3] = entityIndex | 0;
    ringF32[base + 4] = x;
    ringF32[base + 5] = y;
    ringI32[base + 6] = owner | 0;
    Atomics.store(ringI32, base, write + 1);
    return true;
  }
}

/** @param {number} [owner] resolved forceProcessOnLogicWorker: 0, or −1 for none */
export function tryPushSpawn(typeId, entityIndex, x, y, owner = -1) {
  return tryPush(SPAWN_CMD_KIND.SPAWN, typeId, entityIndex, x, y, owner);
}

/** @param {number} [generation] the entity's, as it is now (Messages.generationOf) */
export function tryPushDespawn(entityIndex, generation = -1) {
  return tryPush(SPAWN_CMD_KIND.DESPAWN, 0, entityIndex, 0, 0, generation);
}

/**
 * Single consumer (logic0). No alloc. Returns drained count.
 * E-351: `thisArg` is the visitor's `this`, so a caller passes a method and its object instead of making a closure
 * over them on every drain.
 * @param {(kind: number, typeId: number, entityIndex: number, x: number, y: number, owner: number) => void} visitor
 * @param {*} [thisArg]
 */
export function drainSpawnCommands(visitor, thisArg) {
  if (!ringI32 || typeof visitor !== 'function') return 0;
  const cap = capacity;
  if (!(cap > 0)) return 0;
  let n = 0;
  for (;;) {
    const read = Atomics.load(ringI32, HDR_READ);
    const base = SPAWN_CMD_HEADER_I32 + (read & (cap - 1)) * SPAWN_CMD_STRIDE_I32;
    if (Atomics.load(ringI32, base) !== ((read + 1) | 0)) break;
    visitor.call(
      thisArg,
      ringI32[base + 1] | 0,
      ringI32[base + 2] | 0,
      ringI32[base + 3] | 0,
      ringF32[base + 4],
      ringF32[base + 5],
      ringI32[base + 6] | 0,
    );
    Atomics.store(ringI32, base, read + cap);
    Atomics.store(ringI32, HDR_READ, read + 1);
    n++;
  }
  return n;
}
