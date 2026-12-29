// netStateLayout.js: the netState region of the engine block (wasmMemoryMap.js), which only a scene played over the
// network has. The host's half (the misc worker's alone): what the client was last sent, where each unit was at the last two
// sends, the marks. The client's: the ring of packets the misc worker puts in and logic0 takes out, and logic0's paths.
// wasm/netState.c works on both. Free of engine imports, as the other layouts.

import { nextColumnByte } from '../../util/schemaLayout.js';
import {
  NET_CLIENT_ARGS, NET_CLIENT_SLOTS, NET_HOST_ARGS, NET_HOST_SLOTS, NET_PATH_FIELDS, NET_RESULTS, NET_SENT_FIELDS,
} from '../../wasm/kernelTables.js';

export const NET_ROLE = Object.freeze({ HOST: 1, CLIENT: 2 });

/** The marks a unit may have (netState.c BUCKETS), a unit the client knows nothing of among the last. */
export const NET_BUCKETS = 31;
/** What a state packet takes on a slow link: with SCTP's, DTLS's, UDP's and IP's headers it is one datagram anywhere. */
export const PACKET_BYTES = 1100;
/** The most it takes: a send of many units goes in fewer, larger ones (netWorker.js _packetBytes). */
export const PACKET_MOST_BYTES = 16384;
/** The client's ring, a power of two; what waits in it when logic0 stops for a moment. */
export const RING_BYTES = 1 << 20;
/** A packet's head in the ring: its bytes (u32; RING_WRAP: the next one is at the ring's start), and when it came in (f64). */
const RING_HEAD_BYTES = 16;
const RING_WRAP = 0xffffffff;

/** The most new units a packet has: 8 bytes each at least. */
export const LIST_UNITS = PACKET_MOST_BYTES / 8;

const F32 = Float32Array;
const I32 = Int32Array;
const U32 = Uint32Array;
const U8 = Uint8Array;

/** What each half has once, not for each entity: [name, type, length]; the host has some of it for each client. */
const HOST_BLOCKS = [
  ['args', F32, NET_HOST_ARGS.length], ['packet', U8, PACKET_MOST_BYTES], ['list', I32, LIST_UNITS],
];
const EACH_CLIENT_BLOCKS = [
  ['table', U32, NET_HOST_SLOTS.length], ['histogram', U32, NET_BUCKETS], ['results', I32, NET_RESULTS.length],
];
const CLIENT_BLOCKS = [
  ['table', U32, NET_CLIENT_SLOTS.length], ['args', F32, NET_CLIENT_ARGS.length],
  // The bytes that ever went in and that came out, mod 2^32, each its one writer's.
  ['written', U32, 1], ['read', U32, 1], ['ring', U8, RING_BYTES],
];
/** The host's columns: [name, type, values an entity]. Those of more than one are in blocks of four entities. */
const HOST_COLUMNS = [['keep0', F32, 2], ['keep1', F32, 2]];
const EACH_CLIENT_COLUMNS = [['sent', F32, NET_SENT_FIELDS.length], ['mark', U8, 1], ['known', U8, 1]];
/** The client's. */
const CLIENT_COLUMNS = [
  ['synced', U8, 1], ['state', U8, 1], ['path', F32, NET_PATH_FIELDS.length], ['aRot', F32, 1], ['dRot', F32, 1],
  // RigidBody's hot columns, which live in Box2D's memory where there is physics (box2dHotFields.js bindWeedPoseFields).
  ['bodyVx', F32, 1], ['bodyVy', F32, 1], ['bodySpeed', F32, 1], ['bodySpin', F32, 1], ['bodySleeping', U8, 1],
];

/** `take(name, Type, byte, length, client)`: client -1 for what is not one client's. */
function lay(role, entities, players, at, take) {
  const host = role === NET_ROLE.HOST;
  // The kernels work on whole blocks of sixteen, past the last entity too.
  const n = Math.ceil(entities / 16) * 16;
  let end = at;
  const put = (blocks, columns, client) => {
    for (const [name, Type, length] of [...blocks, ...columns.map(([c, T, values]) => [c, T, n * values])]) {
      const byte = nextColumnByte(end);
      if (take !== null) take(name, Type, byte, length, client);
      end = byte + Type.BYTES_PER_ELEMENT * length;
    }
  };
  put(host ? HOST_BLOCKS : CLIENT_BLOCKS, host ? HOST_COLUMNS : CLIENT_COLUMNS, -1);
  for (let client = 0; host && client < players - 1; client++) put(EACH_CLIENT_BLOCKS, EACH_CLIENT_COLUMNS, client);
  return end;
}

/** The region's bytes for a role (NET_ROLE), 0 without one; `players` the most there may be, the host among them. */
export function netStateBytes(role, entities, players = 2) {
  return role === NET_ROLE.HOST || role === NET_ROLE.CLIENT ? nextColumnByte(lay(role, entities | 0, players, 0, null)) : 0;
}

/**
 * The region's views at byte `at` (64-aligned) of the engine block's buffer, by name. The host's: clients[i] has the ones
 * of player i + 1, with those they share.
 * @returns {Record<string, any>}
 */
export function netStateViews(buffer, at, role, entities, players = 2) {
  const views = {};
  /** @type {Record<string, any>[]} */
  const clients = [];
  lay(role, entities | 0, players, at, (name, Type, byte, length, client) => {
    if (client < 0) views[name] = new Type(buffer, byte, length);
    else (clients[client] ??= { ...views })[name] = new Type(buffer, byte, length);
  });
  return role === NET_ROLE.HOST ? { ...views, clients } : views;
}

/** Where field `field` of entity `e` is in blocks of four entities with `fields` fields each. */
export function blockIndex(e, fields, field) {
  return (e >> 2) * 4 * fields + field * 4 + (e & 3);
}

/**
 * How a position goes in 16 bits: over the world and an eighth of it on each side. And in a near record, in 8: the last 8
 * bits of its steps from the origin, for a unit the client has within 120 of them; steps of a quarter of the tolerance at
 * most, twice or more the others' in a small world, so that 120 of them are 15 to 30 tolerances.
 * @param {number} size the world's width or height
 * @param {number} tolerance px
 * @returns {{ origin: number, step: number, inverse: number, nearStep: number, nearInverse: number, nearMost: number }}
 *   floats, the same on both pages
 */
export function positionScale(size, tolerance) {
  const step = Math.fround((size * 1.25) / 65535);
  let shift = 0;
  while (shift < 8 && step * 2 ** (shift + 1) <= tolerance / 4) shift++;
  const nearStep = Math.fround(step * 2 ** shift);
  return {
    origin: Math.fround(size * -0.125), step, inverse: Math.fround(1 / step),
    nearStep, nearInverse: Math.fround(1 / nearStep), nearMost: 65535 >> shift,
  };
}

// --- The client's ring: the misc worker puts packets in, logic0 takes them out ---

const slotBytes = (length) => RING_HEAD_BYTES + ((length + 15) & ~15);

/**
 * A packet into the ring with the time it came in (netNow). False when it does not fit: the caller keeps it.
 * @param {ReturnType<typeof netStateViews>} views the client's
 * @param {Uint8Array} packet at most PACKET_MOST_BYTES
 * @param {number} arrival
 */
export function ringPut(views, packet, arrival) {
  const { ring } = views;
  let written = views.written[0];
  const free = RING_BYTES - ((written - Atomics.load(views.read, 0)) >>> 0);
  const bytes = slotBytes(packet.length);
  const at = written & (RING_BYTES - 1);
  // It lies in one piece: what is left at the end is passed over.
  const skip = at + bytes > RING_BYTES ? RING_BYTES - at : 0;
  if (skip + bytes > free) return false;
  if (skip > 0) {
    new U32(ring.buffer, ring.byteOffset + at, 1)[0] = RING_WRAP;
    written = (written + skip) >>> 0;
  }
  const slot = ring.byteOffset + (written & (RING_BYTES - 1));
  const head = new DataView(ring.buffer, slot, RING_HEAD_BYTES);
  head.setUint32(0, packet.length, true);
  head.setFloat64(8, arrival, true);
  ring.set(packet, slot - ring.byteOffset + RING_HEAD_BYTES);
  Atomics.store(views.written, 0, written + bytes);
  return true;
}

/**
 * The packets waiting in the ring, each to `take(byte, length, arrival)`: `byte` its place in the engine block.
 * @param {ReturnType<typeof netStateViews>} views the client's
 * @param {DataView} memory the engine block's
 */
export function ringTake(views, memory, take) {
  const written = Atomics.load(views.written, 0);
  let read = views.read[0];
  if (read === written) return;
  const base = views.ring.byteOffset;
  while (read !== written) {
    const at = read & (RING_BYTES - 1);
    const length = memory.getUint32(base + at, true);
    if (length === RING_WRAP) {
      read = (read + RING_BYTES - at) >>> 0;
      continue;
    }
    take(base + at + RING_HEAD_BYTES, length, memory.getFloat64(base + at + 8, true));
    read = (read + slotBytes(length)) >>> 0;
  }
  Atomics.store(views.read, 0, read);
}
