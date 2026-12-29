// netStateKernel.js: wasm/netState.c on one side's half of the netState region (netStateLayout.js): its table and floats
// written, and its functions with the table given.

import { loadWasmKernel } from '../../util/wasmKernel.js';
import { engineWasmUrl } from '../../wasm/engine.js';
import {
  NET_CLIENT_ARGS, NET_CLIENT_SLOTS, NET_HOST_ARGS, NET_HOST_SLOTS, NET_PATH_FIELDS, NET_RESULTS, NET_SENT_FIELDS,
} from '../../wasm/kernelTables.js';
import { blockIndex, positionScale } from './netStateLayout.js';
import { EXTRA_BYTES, RECORD_YOUNG, STATE_HEADER_BYTES } from './statePacket.js';

const EXPORTS = ['net_measure', 'net_rank', 'net_pack', 'net_new', 'net_tell', 'net_gone', 'net_unpack', 'net_pose'];
const INV_DT = NET_HOST_ARGS.indexOf('invDt');
const VIEW = NET_HOST_ARGS.indexOf('viewLeft');
const INV_TOL2 = NET_HOST_ARGS.indexOf('invTol2');
const EVERYWHERE = 3e38;
const FIELDS = NET_SENT_FIELDS.length;
const [AT, KEY] = ['at', 'key'].map((field) => NET_SENT_FIELDS.indexOf(field));
const SEQ = NET_PATH_FIELDS.indexOf('seq');
const SLOT = Object.fromEntries(NET_HOST_SLOTS.map((name, i) => [name, i]));
const RESULT = Object.fromEntries(NET_RESULTS.map((name, i) => [name, i]));
/** A direction further than this from the one sent is sent: about 3 degrees, two of the 256 directions. */
const TURN_TOLERANCE = Math.fround(Math.cos((3 * Math.PI) / 180));
/** HostKernel.measure's acked before the client says it has anything. */
export const NOTHING_ACKED = -0x80000000;
/** The key of a place nobody was seen in: no life's (NET_SENT_FIELDS); and how far the client is with a life, in its key. */
const NOBODY = -4;
const TOLD = 1;
const THERE = 2;
/** When a unit that the client made itself was told: after any send that it says it has, so not near yet. */
const NEVER = 0x7fffffff;
/** A unit's state on the client, as netState.c has it; and how long goFrom's way takes, in eighths of a ms. */
const MOVES = 1;
const TURNS = 2;
const GO_BACK = 1200;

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

function positionArgs(world, tolerance) {
  const x = positionScale(world.width, tolerance);
  const y = positionScale(world.height, tolerance);
  return {
    originX: x.origin, originY: y.origin, stepX: x.step, stepY: y.step, invStepX: x.inverse, invStepY: y.inverse,
    nearStepX: x.nearStep, nearStepY: y.nearStep, invNearX: x.nearInverse, invNearY: y.nearInverse,
    nearMostX: x.nearMost, nearMostY: y.nearMost,
  };
}

/** The host's half for one client: what to send it, and its packets. */
export class HostKernel {
  /**
   * @param {Record<string, Function>} exports loadNetStateKernel's
   * @param {Record<string, any>} views of netStateViews' clients, its own
   * @param {{ world: { width: number, height: number }, tolerance: number, outTolerance?: number, maxSpeed: number }} options
   *   tolerance in px, outTolerance that of what the client does not look at (view), maxSpeed in px a second
   */
  constructor(exports, views, { world, tolerance, outTolerance = tolerance, maxSpeed }) {
    this._k = exports;
    this.views = views;
    this._tolerance = tolerance;
    this._outTolerance = Math.max(tolerance, outTolerance);
    this._table = views.table.byteOffset;
    this._payload = views.packet.byteOffset + STATE_HEADER_BYTES;
    this._keeps = [views.keep0.byteOffset, views.keep1.byteOffset];
    write(NET_HOST_ARGS, {
      ...positionArgs(world, tolerance),
      maxSpeed: maxSpeed / 1000,
      invDt: 0,
      invTol2: 1 / (tolerance * tolerance),
      cosTol: TURN_TOLERANCE,
      viewLeft: -EVERYWHERE,
      viewTop: -EVERYWHERE,
      viewRight: EVERYWHERE,
      viewBottom: EVERYWHERE,
      invOutTol2: 1 / this._outTolerance ** 2,
    }, views.args);
    this._sent = new Int32Array(views.sent.buffer, views.sent.byteOffset, views.sent.length);
    this._list = views.list.byteOffset;
    for (const name of ['args', 'sent', 'mark', 'known', 'histogram', 'results']) views.table[SLOT[name]] = views[name].byteOffset;
    this.forget();
  }

  /** The client knows nothing: another one, or its scene began again. */
  forget() {
    const { mark, known } = this.views;
    for (let e = 0; e < mark.length; e++) this._sent[blockIndex(e, FIELDS, KEY)] = NOBODY;
    mark.fill(0);
    known.fill(0);
    this.view(-EVERYWHERE, -EVERYWHERE, EVERYWHERE, EVERYWHERE);
  }

  /**
   * What the client looks at, in the world, and its zoom: it has what is there within `tolerance` px of its screen (of the world,
   * when it is nearer), and the rest within outTolerance.
   */
  view(left, top, right, bottom, zoom = 1) {
    const { args } = this.views;
    args[INV_TOL2] = 1 / Math.min(this._outTolerance, this._tolerance / Math.min(1, zoom)) ** 2;
    args[VIEW] = left;
    args[VIEW + 1] = top;
    args[VIEW + 2] = right;
    args[VIEW + 3] = bottom;
  }

  /** Whether that is where a place is. */
  isInView(x, y) {
    const { args } = this.views;
    return x >= args[VIEW] && x <= args[VIEW + 2] && y >= args[VIEW + 1] && y <= args[VIEW + 3];
  }

  /** The client has unit `e` of this life as the scene's create() made it on both pages: standing at x, y, facing c, s. */
  made(e, life, x, y, c, s) {
    const { sent, known } = this.views;
    [x, y, 0, 0, c, s].forEach((v, field) => {
      sent[blockIndex(e, FIELDS, field)] = v;
    });
    this._sent[blockIndex(e, FIELDS, AT)] = NEVER;
    this._sent[blockIndex(e, FIELDS, KEY)] = (life << 2) | THERE;
    known[e] = 1;
  }

  /** The key of unit `e` as it is told: what arrived() wants to know that it is that life's still. */
  keyOf(e) {
    return this._sent[blockIndex(e, FIELDS, KEY)];
  }

  /** The client has unit `e`, told when its key was `key`: from now on it is told as any other. */
  arrived(e, key) {
    const at = blockIndex(e, FIELDS, KEY);
    if (this._sent[at] === key && (key & 3) === TOLD) this._sent[at] = key + THERE - TOLD;
  }

  /**
   * What the calls after it read: a source's poses (columns in this memory), which of its two keeps this send's go to,
   * and the ms from the ones in the other (0: no velocity from them).
   * @param {{ x: Float32Array, y: Float32Array, rotC: Float32Array, rotS: Float32Array }} pose
   * @param {{ life: Int32Array, active: Uint8Array }} lives
   * @param {number} keep 0 or 1
   * @param {number} ms
   */
  use(pose, lives, keep, ms) {
    const { table, args } = this.views;
    table[SLOT.x] = pose.x.byteOffset;
    table[SLOT.y] = pose.y.byteOffset;
    table[SLOT.c] = pose.rotC.byteOffset;
    table[SLOT.s] = pose.rotS.byteOffset;
    table[SLOT.life] = lives.life.byteOffset;
    table[SLOT.active] = lives.active.byteOffset;
    table[SLOT.keep] = this._keeps[keep];
    table[SLOT.kept] = this._keeps[1 - keep];
    args[INV_DT] = ms > 0 ? 1 / ms : 0;
  }

  /**
   * The marks of units [from, to) at the host's clock `time` (eighths of a ms). How many have one.
   * @param {number} acked the time of the newest send the client has, and every one before it: a unit last sent by then may
   *   go in a near record. NOTHING_ACKED: none
   */
  measure(from, to, time, acked) {
    return this._k.net_measure(this._table, from, to, time, acked);
  }

  /** The marks of units [from, to) counted into views.histogram. */
  rank(from, to) {
    this._k.net_rank(this._table, from, to);
  }

  /**
   * One packet's units from [from, to) after the header in views.packet, of `size` bytes at most with it; the results in
   * this.count, first and bytes.
   * @param {number} kind RECORD_TURNS, RECORD_NEAR and RECORD_FINE (statePacket.js): the units whose record is that one
   * @returns {number} where the next one goes on from; `to` when there is no more
   */
  pack(from, to, time, least, kind, size) {
    const extra = kind === RECORD_YOUNG ? EXTRA_BYTES : 0;
    return this._k.net_pack(this._table, from, to, time, this._payload + extra, this._payload + size - STATE_HEADER_BYTES, least, kind);
  }

  /** The units of [from, to) that the client knows nothing of, into views.list from `at`: how many, up to its end. */
  fresh(from, to, at) {
    return this._k.net_new(this._table, from, to, this._list + at * 4, this.views.list.length - at);
  }

  /** The first `count` of views.list at `byte` of views.packet: where each is; told, from now on. The bytes. */
  tell(count, time, byte) {
    return this._k.net_tell(this._table, this._list, count, time, this.views.packet.byteOffset + byte);
  }

  /** As pack(): those of [from, to) that the client was told of, and that are no more. */
  gone(from, to, size) {
    return this._k.net_gone(this._table, from, to, this._payload, this._payload + size - STATE_HEADER_BYTES);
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
   * @param {{ world: { width: number, height: number }, tolerance: number, maxSpeed: number, snap: number,
   *   bodies?: boolean }} options tolerance and maxSpeed the host's; snap in px; bodies: whether a synced class has a RigidBody, whose velocity is then the host's
   */
  constructor(exports, views, transform, { world, tolerance, maxSpeed, snap, bodies = false }) {
    this._k = exports;
    this.views = views;
    this._entities = transform.x.length;
    this._path = new Int32Array(views.path.buffer, views.path.byteOffset, views.path.length);
    this._table = views.table.byteOffset;
    write(NET_CLIENT_ARGS, { ...positionArgs(world, tolerance), maxSpeed: maxSpeed / 1000, snap2: snap * snap }, views.args);
    const columns = {
      ...views,
      x: transform.x, y: transform.y, rotation: transform.rotation, rotC: transform.rotC, rotS: transform.rotS,
      active: transform.active, moved: transform._poseMoved, turned: transform._poseTurned,
    };
    const table = {};
    for (const slot of NET_CLIENT_SLOTS) {
      const column = columns[slot];
      if (column.buffer !== views.table.buffer) throw new Error(`netState: Transform's ${slot} is not in the engine block`);
      table[slot] = slot.startsWith('body') && !bodies ? 0 : column.byteOffset;
    }
    write(NET_CLIENT_SLOTS, table, views.table);
  }

  /** Unit `e` is another from here on: what was told of the one before moves it no more. */
  another(e) {
    this._path[blockIndex(e, NET_PATH_FIELDS.length, SEQ)] = 0;
    this.views.state[e] = 0;
  }

  /** Unit `e`, which is at x, y and went by itself until now, goes on the path that was told from here on. */
  goFrom(e, x, y, now) {
    const { path, state } = this.views;
    const put = (field, v, into) => {
      into[blockIndex(e, NET_PATH_FIELDS.length, NET_PATH_FIELDS.indexOf(field))] = v;
    };
    put('ax', x, path);
    put('ay', y, path);
    put('avx', 0, path);
    put('avy', 0, path);
    put('t0', now, this._path);
    put('te', now + GO_BACK, this._path);
    state[e] = MOVES | TURNS;
  }

  /** The number of the packet with the newest news of unit `e`, 0 for none. */
  newest(e) {
    return this._path[blockIndex(e, NET_PATH_FIELDS.length, SEQ)] >>> 0;
  }

  /** @returns {number} the units taken, or -1 for bytes that are not a packet of this scene's */
  unpack(byte, end, first, count, kind, number, time, now) {
    return this._k.net_unpack(this._table, byte, end, first, count, kind, number, time, now, this._entities);
  }

  /** Units [from, to) drawn at the host's time `now`; how many moved. */
  pose(from, to, now) {
    return this._k.net_pose(this._table, from, to, now);
  }
}
