// netStateLayout.js: the netState region of the engine block (wasmMemoryMap.js), which only a scene played over the
// network has. The host's half (the misc worker's alone): the poses of the last two sends, what the client was last
// sent, the marks. The client's: the ring of packets the misc worker puts in and logic0 takes out, and logic0's paths.
// wasm/netState.c works on both. Free of engine imports, as the other layouts.

import { nextColumnByte } from '../../util/schemaLayout.js';
import { NET_CLIENT_ARGS, NET_CLIENT_SLOTS, NET_HOST_ARGS, NET_HOST_SLOTS, NET_RESULTS } from '../../wasm/kernelTables.js';

export const NET_ROLE = Object.freeze({ HOST: 1, CLIENT: 2 });

/** The marks a unit may have (netState.c BUCKETS): the last one, a unit the client knows nothing of. */
export const NET_BUCKETS = 32;
/** The most a state packet takes: with SCTP's, DTLS's, UDP's and IP's headers it is one datagram on any network. */
export const PACKET_BYTES = 1100;
/** The client's ring: the packets it holds and what each takes there (its length and arrival first). */
export const RING_PACKETS = 256;
const RING_HEAD_BYTES = 16;
const RING_STRIDE = RING_HEAD_BYTES + Math.ceil(PACKET_BYTES / 16) * 16;

const F32 = Float32Array;
const I32 = Int32Array;
const U32 = Uint32Array;
const U8 = Uint8Array;

/** The host's columns, one value an entity; two of each pose (this send's and the last one's, by turns). */
const HOST_COLUMNS = [
  ['x0', F32], ['y0', F32], ['c0', F32], ['s0', F32], ['life0', I32], ['active0', U8],
  ['x1', F32], ['y1', F32], ['c1', F32], ['s1', F32], ['life1', I32], ['active1', U8],
  ['sentX', F32], ['sentY', F32], ['sentVx', F32], ['sentVy', F32], ['sentC', F32], ['sentS', F32],
  ['sentAt', I32], ['sentKey', I32], ['mark', U8],
];
/** The client's. */
const CLIENT_COLUMNS = [
  ['synced', U8],
  ['ax', F32], ['ay', F32], ['avx', F32], ['avy', F32], ['bx', F32], ['by', F32], ['bvx', F32], ['bvy', F32],
  ['t0', I32], ['tb', I32], ['te', I32], ['aRot', F32], ['dRot', F32], ['turning', U8], ['seq', U32],
  // RigidBody's hot columns, which live in Box2D's memory where there is physics (box2dHotFields.js bindWeedPoseFields).
  ['bodyVx', F32], ['bodyVy', F32], ['bodySpeed', F32], ['bodySpin', F32], ['bodySleeping', U8],
];

/** What each half has once, not for each entity: [name, type, length]. */
const HOST_BLOCKS = [
  ['table', U32, NET_HOST_SLOTS.length], ['args', F32, NET_HOST_ARGS.length], ['histogram', U32, NET_BUCKETS],
  ['results', I32, NET_RESULTS.length], ['packet', U8, PACKET_BYTES],
];
const CLIENT_BLOCKS = [
  ['table', U32, NET_CLIENT_SLOTS.length], ['args', F32, NET_CLIENT_ARGS.length],
  // Written and read: how many packets went in and how many came out, each its one writer's.
  ['written', I32, 1], ['read', I32, 1], ['ring', U8, RING_PACKETS * RING_STRIDE],
];

function lay(role, entities, at, take) {
  const host = role === NET_ROLE.HOST;
  let end = at;
  const put = (name, Type, length) => {
    const byte = nextColumnByte(end);
    if (take !== null) take(name, Type, byte, length);
    end = byte + Type.BYTES_PER_ELEMENT * length;
  };
  for (const [name, Type, length] of host ? HOST_BLOCKS : CLIENT_BLOCKS) put(name, Type, length);
  for (const [name, Type] of host ? HOST_COLUMNS : CLIENT_COLUMNS) put(name, Type, entities);
  return end;
}

/** The region's bytes for a role (NET_ROLE), 0 without one. */
export function netStateBytes(role, entities) {
  return role === NET_ROLE.HOST || role === NET_ROLE.CLIENT ? nextColumnByte(lay(role, entities | 0, 0, null)) : 0;
}

/**
 * The region's views at byte `at` (64-aligned) of the engine block's buffer, by name.
 * @returns {Record<string, any>}
 */
export function netStateViews(buffer, at, role, entities) {
  const views = {};
  lay(role, entities | 0, at, (name, Type, byte, length) => {
    views[name] = new Type(buffer, byte, length);
  });
  return views;
}

/**
 * How a position goes in 16 bits: over the world and an eighth of it on each side.
 * @param {number} size the world's width or height
 * @returns {{ origin: number, step: number, inverse: number }} floats, the same on both pages
 */
export function positionScale(size) {
  const step = Math.fround((size * 1.25) / 65535);
  return { origin: Math.fround(size * -0.125), step, inverse: Math.fround(1 / step) };
}

// --- The client's ring: the misc worker puts packets in, logic0 takes them out ---

/**
 * A packet into the ring with the time it came in (netNow). False when the ring is full: the caller keeps it.
 * @param {ReturnType<typeof netStateViews>} views the client's
 * @param {Uint8Array} packet at most PACKET_BYTES
 * @param {number} arrival
 */
export function ringPut(views, packet, arrival) {
  const written = views.written[0];
  if (((written - Atomics.load(views.read, 0)) | 0) >= RING_PACKETS) return false;
  const slot = (written & (RING_PACKETS - 1)) * RING_STRIDE;
  const { ring } = views;
  const head = new DataView(ring.buffer, ring.byteOffset + slot, RING_HEAD_BYTES);
  head.setFloat64(0, arrival, true);
  head.setUint32(8, packet.length, true);
  ring.set(packet, slot + RING_HEAD_BYTES);
  Atomics.store(views.written, 0, (written + 1) | 0);
  return true;
}

/**
 * The packets waiting in the ring, each to `take(byte, length, arrival)`: `byte` its place in the engine block.
 * @param {ReturnType<typeof netStateViews>} views the client's
 */
export function ringTake(views, take) {
  const written = Atomics.load(views.written, 0);
  let read = views.read[0];
  const { ring } = views;
  for (; read !== written; read = (read + 1) | 0) {
    const at = ring.byteOffset + (read & (RING_PACKETS - 1)) * RING_STRIDE;
    const head = new DataView(ring.buffer, at, RING_HEAD_BYTES);
    take(at + RING_HEAD_BYTES, head.getUint32(8, true), head.getFloat64(0, true));
  }
  Atomics.store(views.read, 0, read);
}
