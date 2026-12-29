// The network's worker sides without a browser: a host (netWorker.js NetSender) and its clients (NetReceiver and NetPuppets), each
// over a memory of its own laid out as the engine block has it, and a wire that delays, reorders and holds back. Time is the
// test's: `step(ms)`.

import { Component } from '../../src/core/component.js';
import { Gamepad } from '../../src/core/gamepad.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Mouse } from '../../src/core/mouse.js';
import { SharedResource } from '../../src/core/sharedResource.js';
import { CAPTURE_HEADER_BYTES, CAPTURE_SYNC, bindCapture, captureSlotBytes, captureSlotOf } from '../../src/util/logicCapture.js';
import { poseTimeOf } from '../../src/util/poseSlots.js';
import { NET_ROLE, netStateBytes } from '../../src/core/network/netStateLayout.js';
import { NetworkPlayer, SEATS, Seats, createSeats } from '../../src/core/network/networkPlayers.js';
import { SpawnRecorder } from '../../src/core/network/netSpawns.js';
import { createNetChannelSide, createNetLogicSide } from '../../src/core/network/netWorker.js';

const KEYS = 4;
const line = (byte) => Math.ceil(byte / 64) * 64;
const TRANSFORM = {
  x: Float32Array, y: Float32Array, rotation: Float32Array, rotC: Float32Array, rotS: Float32Array, life: Int32Array, active: Uint8Array,
  _poseMoved: Uint8Array, _poseTurned: Uint8Array,
};

export function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function partOf(name, schema, n) {
  const Part = { [name]: class extends Component {
    static ARRAY_SCHEMA = schema;
  } }[name];
  Part.initializeArrays(new SharedArrayBuffer(Part.getBufferSize(n)), n);
  Part._createInstanceProperties();
  return Part;
}

/** One page: its classes, its entities' columns, a captured frame, what its spawns were given. */
class Side {
  constructor(role, me, options) {
    const { classes, world, network, players, resources = [], spawned = () => {} } = options;
    this.spawned = spawned;
    let at = 0;
    this.registered = classes.map(({ name, count, components = [] }) => {
      const info = { name, startIndex: at, endIndex: at + count, components };
      at += count;
      return info;
    });
    const n = (this.n = at);
    const region = netStateBytes(role, n, players);
    const slot = captureSlotBytes(n);
    const header = line(64 + region);
    const slots = [0, 1, 2].map((s) => line(header + CAPTURE_HEADER_BYTES) + s * line(slot));
    let end = slots[2] + line(slot);
    const columns = Object.entries(TRANSFORM).map(([name, Type]) => {
      const byte = end;
      end = line(end + n * Type.BYTES_PER_ELEMENT) + 64;
      return [name, Type, byte];
    });
    this.memory = new WebAssembly.Memory({ initial: Math.ceil(end / 65536), maximum: Math.ceil(end / 65536), shared: true });
    const { buffer } = this.memory;
    this.transform = Object.fromEntries(columns.map(([name, Type, byte]) => [name, new Type(buffer, byte, n)]));
    this.transform.rotC.fill(1);
    this.capture = bindCapture(buffer, header, slots, n);
    this.frames = 0;
    /** As Transform.links counts them, and what the count was at each capture slot's copy of life. */
    this.livesEnded = 0;
    this.livesEndedAt = new Map();
    this.seats = new Seats(createSeats(KEYS, players));
    Atomics.store(this.seats.ints, SEATS.ME, me);
    Atomics.store(this.seats.ints, SEATS.CATCHING_UP, me > 0 ? 1 : 0);
    this.recorder = new SpawnRecorder();
    /** What each entity alive was given. */
    this.given = new Array(n).fill(null);
    this.data = {
      config: {
        worldWidth: world, worldHeight: world, logic: { numberOfLogicWorkers: 1 },
        network: { role, players, sendsPerSecond: 10, inputsPerSecond: 60, tolerance: 1, maxKbps: 3000, delayMs: 100, maxSpeed: 1000, snapDistance: 200, ...network },
      },
      renderQueueMemory: this.memory,
      renderQueueLayout: { collect: { netStateByte: 64, logicPoseHeaderByte: header, logicPoseBytes: slots, entities: n } },
      registeredClasses: this.registered,
      buffers: { networkSeats: { sab: this.seats.ints.buffer, keys: KEYS, players }, inputData: new SharedArrayBuffer(KEYS * 8), mouseData: new SharedArrayBuffer(Mouse.BUFFER_SIZE), gamepadData: new SharedArrayBuffer(Gamepad.BUFFER_SIZE) },
    };
    // Each page's own classes, by the same names: here the two are in one realm.
    const parts = (this.parts = {});
    for (const { fields = {} } of classes) {
      for (const [name, schema] of Object.entries(fields)) parts[name] ??= partOf(name, schema, n);
    }
    this.scope = Object.fromEntries(classes.map(({ name, fields = {}, networkSync = true, ticks = false }) => {
      const C = { [name]: class extends GameObject {
      static components = Object.keys(fields).map((part) => parts[part]);
      static networkSync = networkSync;
    } }[name];
      if (ticks) C.prototype.tick = () => {}; // the test's own, in step(): that there is one
      return [name, C];
    }));
    this.data.sharedResources = resources.map(({ name, schema }) => ({ name, schema }));
    for (const { name, schema, networkSync } of resources) {
      const Resource = { [name]: class extends SharedResource {
        static networkSync = networkSync;
      } }[name];
      Resource.initialize(new SharedArrayBuffer(SharedResource.getBufferSize(schema)), schema);
      this.scope[name] = this[name] = Resource;
    }
  }

  classOf(i) {
    return this.scope[this.registered.find((r) => i < r.endIndex).name];
  }

  /** A spawn, as GameObject's leaves it. */
  spawn(i, config, noted = true) {
    const { transform: t } = this;
    t.x[i] = config.x ?? 0;
    t.y[i] = config.y ?? 0;
    t.rotation[i] = config.rotation ?? 0;
    t.rotC[i] = Math.cos(t.rotation[i]);
    t.rotS[i] = Math.sin(t.rotation[i]);
    t.life[i] = (t.life[i] + 1) | 1; // Transform.beginLife
    t.active[i] = 1;
    this.given[i] = config;
    this.spawned(this, i, config);
    if (noted) this.recorder.record(this.classOf(i), config, i, t);
  }

  despawn(i) {
    this.transform.active[i] = 0;
    this.transform.life[i] = (this.transform.life[i] | 1) + 1; // Transform.endLife
    this.livesEnded++;
    this.given[i] = null;
  }

  /** A logic frame's end: its spawns told, its poses captured at `now`. */
  captureFrame(now) {
    this.misc.takeSpawns({ made: this.recorder.flush(), worker: 0, all: true });
    const frame = ++this.frames;
    const slot = this.capture.slots[captureSlotOf(frame)];
    for (const name of ['x', 'y', 'rotC', 'rotS', 'active']) slot[name].set(this.transform[name]);
    // As logicCapture.js: a slot's copy of life is kept while no life ended, so it has not the births since.
    if (this.livesEndedAt.get(slot) !== this.livesEnded) slot.life.set(this.transform.life);
    this.livesEndedAt.set(slot, this.livesEnded);
    this.capture.sync[CAPTURE_SYNC.TIME_0 + captureSlotOf(frame)] = poseTimeOf(now);
    Atomics.store(this.capture.sync, CAPTURE_SYNC.READY, frame);
  }
}

/**
 * @param {{ mock: any }} t the test's: performance.now is the pair's clock
 * @param {{ classes: { name: string, count: number, components?: string[], fields?: Record<string, object>, networkSync?: any,
 *   ticks?: boolean }[],
 *   resources?: { name: string, schema: object, networkSync?: any }[], spawned?: (side: any, i: number, config: any) => void, world?: number, players?: number,
 *   network?: object, seed?: number, late?: (rnd: () => number) => number }} options late: how long a packet takes, ms
 */
export async function netPair(t, { world = 4000, players = 2, seed = 1, late = () => 0, ...options }) {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const rnd = random(seed);
  /** @type {{ at: number, order: number, give: () => void }[]} */
  const wire = [];
  let order = 0;
  const all = { ...options, world, players };
  const host = new Side(NET_ROLE.HOST, 0, all);
  host.misc = await createNetChannelSide(host.data, host.scope);
  host.logic = await createNetLogicSide(host.data, host.scope, host.transform, {});
  host.players = Array.from({ length: players }, (_, id) => new NetworkPlayer(id, id === 0, host.seats));
  const clients = [];

  /** Two ends of a channel. */
  const channel = () => {
    const ends = [0, 1].map(() => ({
      readyState: 'open', bufferedAmount: 0, binaryType: '', onmessage: null, onclose: null, sent: 0,
      close() {
        if (this.readyState === 'closed') return;
        for (const end of ends) end.readyState = 'closed';
        ends[1 - ends.indexOf(this)].onclose?.();
      },
      send(packet) {
        if (this.readyState !== 'open') throw new Error('closed');
        const data = ArrayBuffer.isView(packet) ? packet.buffer.slice(packet.byteOffset, packet.byteOffset + packet.byteLength) : packet.slice(0);
        this.sent += data.byteLength;
        const other = ends[1 - ends.indexOf(this)];
        wire.push({ at: now + pair.late(rnd), order: order++, give: () => other.readyState === 'open' && other.onmessage?.({ data }) });
      },
    }));
    return ends;
  };

  const pair = {
    host, clients, rnd, late,
    get now() {
      return now;
    },
    /** A client's page with its scene up: `make(side)` its create(). Its channel opens when it says so (connect). */
    async client(make = () => {}) {
      const seat = clients.length + 1;
      const side = new Side(NET_ROLE.CLIENT, seat, all);
      side.misc = await createNetChannelSide(side.data, side.scope);
      side.born = 0;
      side.ended = 0;
      side.logic = await createNetLogicSide(side.data, side.scope, side.transform, {
        controlsChanged: () => side.misc.controlsChanged(now),
        spawn: (i, config) => {
          if (side.transform.active[i] === 1) throw new Error(`a second one at ${i}`);
          side.spawn(i, config, false);
          side.born++;
        },
        despawn: (i) => {
          side.despawn(i);
          side.ended++;
        },
      });
      side.puppets = side.logic.puppets;
      make(side);
      clients.push(side);
      return side;
    },
    connect(side) {
      const seat = clients.indexOf(side) + 1;
      host.seats.seat(seat, true);
      const [a, b] = channel();
      side.captureFrame(now);
      host.misc.attach(a, 1, seat);
      side.misc.attach(b, 1);
      side.channel = a;
    },
    /** `ms` of frames of 10 ms: `each()` is the host's game's, `theirs(side)` each client's. */
    step(ms, each = () => {}, theirs = () => {}) {
      for (const until = now + ms; now < until;) {
        now += 10;
        const time = poseTimeOf(performance.timeOrigin + now);
        for (const player of host.players) player._beginFrame(false, time);
        host.logic.frame(performance.timeOrigin + now, time);
        each(now);
        host.captureFrame(performance.timeOrigin + now);
        // What is due, in its order of coming.
        for (;;) {
          const due = wire.filter((w) => w.at <= now).sort((a, b) => a.at - b.at || a.order - b.order)[0];
          if (!due) break;
          wire.splice(wire.indexOf(due), 1);
          due.give();
        }
        host.misc.frame(now);
        for (const side of clients) {
          side.misc.frame(now);
          side.logic.frame(performance.timeOrigin + now, 0);
          theirs(side, now);
          side.logic.frameEnd(performance.timeOrigin + now);
          side.captureFrame(performance.timeOrigin + now);
        }
      }
    },
  };
  return pair;
}
