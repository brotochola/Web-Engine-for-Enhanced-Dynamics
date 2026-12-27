// netStateKernel.js: wasm/netState.c on one side's half of the netState region (netStateLayout.js): its table and floats
// written, and its functions with the table given.

import { loadWasmKernel } from '../../util/wasmKernel.js';
import { engineWasmUrl } from '../../wasm/engine.js';
import { NET_CLIENT_ARGS, NET_CLIENT_SLOTS, NET_HOST_ARGS, NET_HOST_SLOTS, NET_RESULTS } from '../../wasm/kernelTables.js';
import { PACKET_BYTES, positionScale } from './netStateLayout.js';
import { STATE_HEADER_BYTES } from './statePacket.js';

const EXPORTS = ['net_measure', 'net_pack', 'net_unpack', 'net_pose'];
const RESULT = Object.fromEntries(NET_RESULTS.map((name, i) => [name, i]));
/** A direction further than this from the one sent is sent: about 3 degrees, two of the 256 directions. */
const TURN_TOLERANCE = Math.fround(Math.cos((3 * Math.PI) / 180));

/** @param {WebAssembly.Memory} memory the engine block's */
export function loadNetStateKernel(memory, url = engineWasmUrl) {
  return loadWasmKernel('netState', url, memory, EXPORTS);
}

function write(slots, values, into) {
  slots.forEach((slot, i) => {
    if (!(slot in values)) throw new Error(`netState: no ${slot}`);
    into[i] = values[slot];
  });
}

function positionArgs(world) {
  const x = positionScale(world.width);
  const y = positionScale(world.height);
  return { originX: x.origin, originY: y.origin, stepX: x.step, stepY: y.step, invStepX: x.inverse, invStepY: y.inverse };
}

/** The host's half: what to send, and its packets. */
export class HostKernel {
  /**
   * @param {Record<string, Function>} exports loadNetStateKernel's
   * @param {Record<string, any>} views netStateViews'
   * @param {{ world: { width: number, height: number }, tolerance: number, maxSpeed: number }} options tolerance in px,
   *   maxSpeed in px a second
   */
  constructor(exports, views, { world, tolerance, maxSpeed }) {
    this._k = exports;
    this.views = views;
    /** Which of the two poses is this send's. */
    this.now = 0;
    this._table = views.table.byteOffset;
    this._payload = views.packet.byteOffset + STATE_HEADER_BYTES;
    this._end = views.packet.byteOffset + PACKET_BYTES;
    write(NET_HOST_ARGS, {
      ...positionArgs(world),
      maxSpeed: maxSpeed / 1000,
      invDt: 0,
      invTol2: 1 / (tolerance * tolerance),
      cosTol: TURN_TOLERANCE,
    }, views.args);
    this._writeTable();
  }

  _writeTable() {
    const v = this.views;
    const n = this.now;
    const p = 1 - n;
    const bytes = {
      nowX: v[`x${n}`], nowY: v[`y${n}`], nowC: v[`c${n}`], nowS: v[`s${n}`], nowLife: v[`life${n}`], nowActive: v[`active${n}`],
      prevX: v[`x${p}`], prevY: v[`y${p}`], prevLife: v[`life${p}`], prevActive: v[`active${p}`],
    };
    const table = {};
    for (const slot of NET_HOST_SLOTS) table[slot] = (bytes[slot] ?? v[slot]).byteOffset;
    write(NET_HOST_SLOTS, table, v.table);
  }

  /**
   * The other pose is this send's: write it into `pose()`, taken `ms` after the one before (0: no velocity from it).
   */
  turnOver() {
    this.now = 1 - this.now;
    this._writeTable();
  }

  /** This send's pose columns. */
  pose() {
    const v = this.views;
    const n = this.now;
    return { x: v[`x${n}`], y: v[`y${n}`], c: v[`c${n}`], s: v[`s${n}`], life: v[`life${n}`], active: v[`active${n}`] };
  }

  /** The ms between this send's pose and the one before. */
  setInterval(ms) {
    this.views.args[NET_HOST_ARGS.indexOf('invDt')] = ms > 0 ? 1 / ms : 0;
  }

  /** The marks of units [from, to) at the host's clock `time` (eighths of a ms), added to views.histogram. */
  measure(from, to, time) {
    this._k.net_measure(this._table, from, to, time);
  }

  /**
   * One packet's units from [from, to) after the header in views.packet; the results in this.count, first and bytes.
   * @returns {number} where the next one goes on from; `to` when there is no more
   */
  pack(from, to, time, least, turned) {
    return this._k.net_pack(this._table, from, to, time, this._payload, this._end, least, turned);
  }

  get count() {
    return this.views.results[RESULT.count];
  }

  get first() {
    return this.views.results[RESULT.first];
  }

  get bytes() {
    return this.views.results[RESULT.bytes];
  }

  /** How many units of the least mark net_pack may still take. */
  set quota(n) {
    this.views.results[RESULT.quota] = n;
  }
}

/** The client's half: what a packet says, and where each unit is drawn. */
export class ClientKernel {
  /**
   * @param {Record<string, Function>} exports
   * @param {Record<string, any>} views
   * @param {{ x: Float32Array, y: Float32Array, rotation: Float32Array, rotC: Float32Array, rotS: Float32Array,
   *   active: Uint8Array, _poseMoved: Uint8Array, _poseTurned: Uint8Array }} transform Transform, its columns in this memory
   * @param {{ world: { width: number, height: number }, maxSpeed: number, snap: number }} options snap in px
   */
  constructor(exports, views, transform, { world, maxSpeed, snap }) {
    this._k = exports;
    this.views = views;
    this._entities = views.seq.length;
    this._table = views.table.byteOffset;
    write(NET_CLIENT_ARGS, { ...positionArgs(world), maxSpeed: maxSpeed / 1000, snap2: snap * snap }, views.args);
    const columns = {
      ...views,
      x: transform.x, y: transform.y, rotation: transform.rotation, rotC: transform.rotC, rotS: transform.rotS,
      active: transform.active, moved: transform._poseMoved, turned: transform._poseTurned,
    };
    const table = {};
    for (const slot of NET_CLIENT_SLOTS) {
      const column = columns[slot];
      if (column.buffer !== views.table.buffer) throw new Error(`netState: Transform's ${slot} is not in the engine block`);
      table[slot] = column.byteOffset;
    }
    write(NET_CLIENT_SLOTS, table, views.table);
  }

  /** @returns {number} the units taken, or -1 for bytes that are not a packet of this scene's */
  unpack(byte, end, first, count, turned, send, time, now) {
    return this._k.net_unpack(this._table, byte, end, first, count, turned, send, time, now, this._entities);
  }

  /** Units [from, to) drawn at the host's time `now`; how many moved. */
  pose(from, to, now) {
    return this._k.net_pose(this._table, from, to, now);
  }
}
