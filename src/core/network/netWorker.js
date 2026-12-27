// netWorker.js: the network on the workers, imported only by a scene played over it. The misc worker has the state channels: the
// host's one for each client, on which it compares the units with what that client has and sends (NetSender), and hears its
// controls (netControls.js); a client's, whose packets go into a ring (NetReceiver) that logic0 reads at the start of its
// frame (NetPuppets).

import { CAPTURE_SYNC, bindCapture, captureSlotOf } from '../../util/logicCapture.js';
import { POSE_SYNC, poseSlotOf, poseTimeOf } from '../../util/poseSlots.js';
import { HostClock } from './hostClock.js';
import { ControlsSender, heardPacket, takeControls } from './netControls.js';
import { ClientKernel, HostKernel, NOTHING_ACKED, loadNetStateKernel } from './netStateKernel.js';
import { NET_BUCKETS, NET_ROLE, PACKET_BYTES, PACKET_MOST_BYTES, netStateViews, ringPut, ringTake } from './netStateLayout.js';
import { netNow } from './netProtocol.js';
import { syncedSpans } from './netSync.js';
import { SEAT, SEATS, Seats } from './networkPlayers.js';
import {
  ACK_BYTES, HEARD_BYTES, PacketsHeard, RECORD_FINE, RECORD_NEAR, RECORD_TURNS, STATE_HEADER_BYTES, STATE_PACKET, TIMES_A_MS,
  readStateHeader, writeStateHeader,
} from './statePacket.js';

/** The least a send may take, however poor the link: 150 units. */
const LEAST_SEND_BYTES = 1100;
/** Of each send's bytes, what the next may take: with nothing queued, with something, with more than a send. */
const GROW = 1.08;
const EASE = 0.85;
const DROP = 0.6;
/**
 * A send goes in about this many packets, each a datagram's while that is enough: past it they grow, since handing one to
 * the browser takes as long as packing four hundred units, and a link that takes so much loses little.
 */
const PACKETS_A_SEND = 32;
/** The bytes a unit takes at most, but for one far from the one before it; and what the first send counts on. */
const UNIT_BYTES = 8;
/** The kinds of record, a packet each. */
const KINDS = [RECORD_NEAR, RECORD_NEAR | RECORD_FINE, RECORD_NEAR | RECORD_TURNS, 0, RECORD_TURNS];
/** A quota that is none: every unit of the least mark goes. */
const ALL = 0x7fffffff;
/** 4.6 hours, in a packet's time. */
const REBASE = 2 ** 27;

/** What both sides need of an 'init' message. */
async function netStateOf(data, scope) {
  const { config, renderQueueMemory: memory, renderQueueLayout } = data;
  const { role, players } = config.network;
  const collect = renderQueueLayout?.collect;
  const spansOf = (of) => syncedSpans(data.registeredClasses, (info) => scope[info.name], of);
  const hasBody = (info) => info.components.includes('RigidBody');
  const spans = spansOf();
  // A scene of messages alone may have no sprite, and then none of the block.
  const units = Boolean(memory) && Boolean(collect) && collect.netStateByte > 0;
  if (!units && spans.length > 0) throw new Error('network: the entities of a class with networkSync need a sprite, and the engine block');
  return {
    settings: config.network,
    seats: new Seats(data.buffers.networkSeats),
    buffers: data.buffers,
    world: { width: config.worldWidth, height: config.worldHeight },
    exports: units ? await loadNetStateKernel(memory) : null,
    memory,
    collect,
    views: units ? netStateViews(memory.buffer, collect.netStateByte, role, collect.entities, players) : null,
    spans,
    bodySpans: spansOf(hasBody),
    restSpans: spansOf((info) => !hasBody(info)),
    pose: data.posePublish,
  };
}

/** The misc worker's side for this scene's role. */
export async function createNetChannelSide(data, scope) {
  const net = await netStateOf(data, scope);
  return net.settings.role === NET_ROLE.HOST ? new NetSender(net) : new NetReceiver(net);
}

export async function createNetPuppets(data, scope, Transform) {
  const net = await netStateOf(data, scope);
  return net.views !== null ? new NetPuppets(net, Transform) : null;
}

/**
 * Where a send's poses come from: logic's captures for the units it moves, and physics' published poses for its bodies,
 * each with the vsync its frame began on. A body read from logic's capture, at logic's time, is a step of physics early or
 * late: at 150 px a second that is 2.5 px, and every ball of a table that rolls straight went on every send.
 */
class PoseSource {
  /**
   * @param {Int32Array} spans its units
   * @param {{ sync: Int32Array, ready: number, time: number, slotOf: (frame: number) => number,
   *   poses: { x: Float32Array, y: Float32Array, rotC: Float32Array, rotS: Float32Array }[] }} ring
   */
  constructor(spans, ring) {
    this.spans = spans;
    this.ring = ring;
    /** This send's poses, the one of HostKernel's two keeps they go to, when they were, how long after the last (ms). */
    this.pose = ring.poses[0];
    this.which = 0;
    this.time = NaN;
    this.interval = 0;
    /** Whether this send has a newer one than the last. */
    this.fresh = false;
  }

  /**
   * Its newest frame is this send's. False when there is none newer than the last (the game is paused). What reads it is
   * done with it long before its writer comes round to it, two frames later.
   * @param {(word: number) => number} timeOf a TIME word as a packet's time
   */
  take(timeOf) {
    const { sync, ready, slotOf, poses } = this.ring;
    const frame = Atomics.load(sync, ready);
    if (frame <= 0) return false;
    const slot = slotOf(frame);
    const time = timeOf(sync[this.ring.time + slot]);
    if (time === this.time) return false;
    this.pose = poses[slot];
    this.which = 1 - this.which;
    this.interval = Number.isNaN(this.time) ? 0 : (time - this.time) / TIMES_A_MS;
    this.time = time;
    return true;
  }
}

/** The host's for one client: its channel, what it has, and how much its link takes. */
class ClientLink {
  /**
   * @param {NetSender} host
   * @param {number} seat its player's id
   * @param {HostKernel | null} kernel null in a scene of no units
   */
  constructor(host, seat, kernel) {
    this.host = host;
    this.seat = seat;
    this.kernel = kernel;
    /** @type {RTCDataChannel | null} */
    this.channel = null;
    this.scene = 0;
    /** Its misc worker hears the channel. */
    this.heard = false;
    /** Whether this send goes to it. */
    this.goes = false;
    /** What this send may take: it follows the link. */
    this.room = 0;
    /** The last packet's number, and of each send the client has not said it has: its last packet's, and each source's time. */
    this.number = 0;
    /** @type {{ last: number, times: number[] }[]} */
    this.unheard = [];
    /** Of each source, the time of its poses in the newest send the client has, with every one before it. */
    this.acked = [];
    /** The bytes a unit took in the last send, its packets' headers with them. */
    this.unitBytes = UNIT_BYTES;
    /** What it was last told: the controls the game reads, and the newest change of them that is here. */
    this.wanted = 0;
    this.controls = 0;
    this.stats = { sends: 0, skipped: 0, packets: 0, bytes: 0, units: 0, left: 0, room: 0, queued: 0, controls: 0 };
  }

  /** Its state channel, in the task that brought it. */
  attach(channel, scene) {
    this.close();
    channel.binaryType = 'arraybuffer';
    this.channel = channel;
    this.scene = scene;
    this.heard = false;
    this.number = 0;
    this.unheard.length = 0;
    this.acked = this.host.sources.map(() => NOTHING_ACKED);
    this.unitBytes = UNIT_BYTES;
    this.wanted = 0;
    this.controls = 0;
    this.room = this.host.mostBytes;
    if (this.kernel !== null) this.kernel.forget();
    channel.onmessage = (e) => {
      if (this.channel === channel && e.data instanceof ArrayBuffer && e.data.byteLength > 0) this._hear(e.data);
    };
    channel.onclose = () => {
      if (this.channel === channel) this.channel = null;
    };
  }

  close() {
    if (this.channel !== null) this.channel.close();
    this.channel = null;
  }

  /** The client's word. */
  _hear(data) {
    const type = new Uint8Array(data, 0, 1)[0];
    if (type === STATE_PACKET.READY) this.heard = true;
    else if (type === STATE_PACKET.CONTROLS && data.byteLength >= ACK_BYTES) {
      if (takeControls(data, this.host.seats, this.seat)) this.stats.controls++;
    } else if (type === STATE_PACKET.ACK && data.byteLength === ACK_BYTES) this._acked(new DataView(data).getUint32(4, true));
  }

  _acked(number) {
    const { unheard } = this;
    let k = 0;
    while (k < unheard.length && unheard[k].last <= number) k++;
    if (k === 0) return;
    this.acked = unheard[k - 1].times;
    unheard.splice(0, k);
  }

  /** Which of its controls the game reads, and up to which change they are here: when it does not know yet. */
  answer(wanted, always) {
    const { seats } = this.host;
    const controls = seats.ints[seats.at(this.seat) + SEAT.HEARD] >>> 0;
    if (wanted === this.wanted && (!always || controls === this.controls)) return;
    this.wanted = wanted;
    this.controls = controls;
    this._give(new Uint8Array(heardPacket(this.scene, wanted, controls)));
  }

  /** Whether the link takes a send now, and in this.room how much of one. */
  follow() {
    const { stats } = this;
    if (this.channel === null || !this.heard) return false;
    const queued = this.channel.bufferedAmount;
    const room = queued === 0 ? this.room * GROW : queued <= this.room ? this.room * EASE : this.room * DROP;
    this.room = Math.min(this.host.mostBytes, Math.max(LEAST_SEND_BYTES, room));
    stats.queued = queued;
    stats.room = this.room;
    // The link has a whole send to go yet: this one is left out, and the next has the newest of everything.
    if (queued <= this.room) return true;
    stats.skipped++;
    return false;
  }

  /** The units it has wrong, the furthest off first, as many as fit; `time` the host's clock, which goes with none too. */
  send(lives, time) {
    this.stats.sends++;
    if (!this._sendUnits(lives)) this._post(0, time, 0, 0, 0);
    this.unheard.push({ last: this.number, times: this.host.sources.map((source, i) => (Number.isNaN(source.time) ? this.acked[i] : source.time)) });
  }

  _sendUnits(lives) {
    const { kernel, stats, acked } = this;
    const { sources } = this.host;
    if (lives === null) return false;
    let marked = 0;
    for (let i = 0; i < sources.length; i++) {
      const { fresh, spans, pose, which, interval, time } = sources[i];
      if (!fresh) continue;
      kernel.use(pose, lives, which, interval);
      for (let k = 0; k < spans.length; k += 2) marked += kernel.measure(spans[k], spans[k + 1], time, acked[i]);
    }
    if (marked === 0) return false;
    stats.left += marked;
    const least = this._leastMark(marked);
    const size = this._packetBytes(marked);
    const [unitsBefore, bytesBefore] = [stats.units, stats.bytes];
    for (const { fresh, spans, pose, which, interval, time } of sources) {
      if (!fresh) continue;
      kernel.use(pose, lives, which, interval);
      for (const kind of KINDS) {
        for (let k = 0; k < spans.length; k += 2) {
          const to = spans[k + 1];
          for (let at = spans[k]; at < to;) {
            at = kernel.pack(at, to, time, least, kind, size);
            const count = kernel.count;
            if (count === 0) break;
            this._post(kind, time, count, kernel.first, kernel.bytes);
            stats.units += count;
            stats.left -= count;
          }
        }
      }
    }
    if (stats.units > unitsBefore) this.unitBytes = (stats.bytes - bytesBefore) / (stats.units - unitsBefore);
    return true;
  }

  /** The least mark that goes in this send's room, and in kernel.quota how many of it. */
  _leastMark(marked) {
    const { kernel } = this;
    let units = Math.floor(this.room / Math.min(this.unitBytes, UNIT_BYTES));
    kernel.quota = ALL;
    if (marked <= units) return 1;
    const { histogram } = kernel.views;
    histogram.fill(0);
    for (const { fresh, spans } of this.host.sources) {
      if (fresh) for (let k = 0; k < spans.length; k += 2) kernel.rank(spans[k], spans[k + 1]);
    }
    let least = NET_BUCKETS;
    while (histogram[least - 1] <= units) units -= histogram[--least];
    kernel.quota = units;
    return least;
  }

  _packetBytes(marked) {
    const bytes = Math.min(this.room, marked * UNIT_BYTES);
    return Math.min(PACKET_MOST_BYTES, Math.max(PACKET_BYTES, Math.ceil(bytes / PACKETS_A_SEND)));
  }

  /** A packet: its header, and the `bytes` the kernel left after it. */
  _post(kind, time, count, first, bytes) {
    // A channel takes no shared memory: through a buffer of its own, which send() copies from before it returns.
    const { staging, header } = this.host;
    const length = STATE_HEADER_BYTES + bytes;
    this.number++;
    writeStateHeader(header, STATE_PACKET.UNITS + kind, this.scene, count, this.number, time, first);
    if (bytes > 0) staging.set(this.kernel.views.packet.subarray(STATE_HEADER_BYTES, length), STATE_HEADER_BYTES);
    if (this._give(staging.subarray(0, length))) this.stats.packets++;
  }

  _give(packet) {
    try {
      this.channel.send(packet);
    } catch {
      return false; // closing: its onclose follows
    }
    this.stats.bytes += packet.length;
    return true;
  }
}

/** The host's, on the misc worker: a send every period to each client, of the units that one has wrong. */
export class NetSender {
  constructor({ settings, seats, world, exports, memory, collect, views, spans, bodySpans, restSpans, pose }) {
    this.seats = seats;
    this.capture = null;
    /** @type {PoseSource[]} */
    this.sources = [];
    if (views !== null) {
      const capture = bindCapture(memory.buffer, collect.logicPoseHeaderByte, collect.logicPoseBytes, collect.entities);
      this.capture = capture;
      // The kernel reads them where they are: physics' poses too are in the engine block, in a scene with physics.
      const physics = Boolean(pose?.sync) && pose.data[0] === memory.buffer;
      const moved = physics ? restSpans : spans;
      if (moved.length > 0) {
        this.sources.push(new PoseSource(moved, {
          sync: capture.sync, ready: CAPTURE_SYNC.READY, time: CAPTURE_SYNC.TIME_0, slotOf: captureSlotOf, poses: capture.slots,
        }));
      }
      if (physics && bodySpans.length > 0) {
        const n = pose.capacity;
        this.sources.push(new PoseSource(bodySpans, {
          sync: new Int32Array(pose.sync), ready: POSE_SYNC.READY, time: POSE_SYNC.TIME_0, slotOf: poseSlotOf,
          poses: pose.data.map((sab, i) => {
            const column = (c) => new Float32Array(sab, (pose.dataByte[i] | 0) + n * 4 * c, n);
            return { x: column(0), y: column(1), rotC: column(2), rotS: column(3) };
          }),
        }));
      }
    }
    this.period = 1000 / settings.sendsPerSecond;
    this.mostBytes = Math.max(LEAST_SEND_BYTES, (settings.maxKbps * 1000) / 8 / settings.sendsPerSecond);
    this.nextAt = 0;
    /** The host's clock of this send's newest pose, as its packets have it: counted from a TIME word and what it was then. */
    this.time = 0;
    this._zeroWord = poseTimeOf(netNow());
    this._zeroTime = 0;
    this._timeOf = (word) => this._zeroTime + ((((word || poseTimeOf(netNow())) - this._zeroWord) << 2) >> 3);
    this.staging = new Uint8Array(PACKET_MOST_BYTES);
    this.header = new DataView(this.staging.buffer, 0, STATE_HEADER_BYTES);
    /** By seat, from 1. */
    this.links = Array.from({ length: seats.players - 1 }, (_, i) => new ClientLink(this, i + 1,
      views !== null ? new HostKernel(exports, views.clients[i], { world, tolerance: settings.tolerance, maxSpeed: settings.maxSpeed }) : null));
    this.ms = 0;
  }

  attach(channel, scene, seat) {
    this.links[seat - 1].attach(channel, scene);
  }

  /** The player of a seat is gone. */
  detach(seat) {
    this.links[seat - 1].close();
  }

  close() {
    for (const link of this.links) link.close();
  }

  /** Each frame of the misc worker. */
  frame(now) {
    const { links } = this;
    const wanted = Atomics.load(this.seats.ints, SEATS.WANTED);
    let any = false;
    for (let i = 0; i < links.length; i++) {
      if (links[i].channel === null || !links[i].heard) continue;
      any = true;
      links[i].answer(wanted, false);
    }
    if (!any || now < this.nextAt) return;
    this.nextAt = now - this.nextAt > this.period ? now + this.period : this.nextAt + this.period;
    const start = performance.now();
    this._send(wanted);
    this.ms += performance.now() - start;
  }

  _send(wanted) {
    const { links } = this;
    let any = false;
    for (let i = 0; i < links.length; i++) {
      links[i].goes = links[i].follow();
      if (links[i].goes) any = true;
    }
    // The poses are taken when somebody is told of them: each one's velocity is from the ones before.
    if (!any) return;
    const lives = this._take();
    for (let i = 0; i < links.length; i++) {
      if (!links[i].goes) continue;
      links[i].send(lives, this.time);
      links[i].answer(wanted, true);
    }
  }

  /** This send's poses. Who is alive, or null before logic's first frame. */
  _take() {
    if (this.capture === null) {
      this.time = this._timeOf(0);
      return null;
    }
    const frame = Atomics.load(this.capture.sync, CAPTURE_SYNC.READY);
    if (frame <= 0) return null;
    for (const source of this.sources) {
      source.fresh = source.take(this._timeOf);
      if (source.fresh && source.time > this.time) this.time = source.time;
    }
    // A TIME word goes round in 18 hours: what it is counted from goes on with it.
    if (this.time - this._zeroTime > REBASE) {
      this._zeroTime += REBASE;
      this._zeroWord += REBASE * 2;
    }
    return this.capture.slots[captureSlotOf(frame)];
  }

  /** What went, of all, and to each: Network.stats(). */
  report() {
    const clients = this.links.filter((link) => link.stats.sends > 0).map((link) => ({ player: link.seat, ...link.stats }));
    const all = { ms: this.ms, sends: 0, skipped: 0, packets: 0, bytes: 0, units: 0, left: 0, room: 0, queued: 0, controls: 0, clients };
    for (const stats of clients) for (const key of Object.keys(this.links[0].stats)) all[key] += stats[key];
    return all;
  }
}

/** The client's, on the misc worker: what comes, into the ring; and its player's controls, to the host. */
export class NetReceiver {
  constructor({ views, seats, buffers, settings }) {
    this.views = views;
    this.channel = null;
    this.scene = 0;
    /** What found the ring full (logic0 stopped for a while), in its order. */
    this.waiting = [];
    this.heard = new PacketsHeard();
    /** What the host was told of them. */
    this.told = 0;
    this.controls = new ControlsSender(seats, buffers, settings.inputsPerSecond);
    this._ack = new DataView(new ArrayBuffer(ACK_BYTES));
    this.stats = { packets: 0, bytes: 0, units: 0, refused: 0 };
  }

  attach(channel, scene) {
    this.close();
    channel.binaryType = 'arraybuffer';
    this.channel = channel;
    this.scene = scene;
    this.heard = new PacketsHeard();
    this.told = 0;
    this.controls.forget();
    channel.onmessage = (e) => this._receive(e.data);
    channel.onclose = () => {
      if (this.channel === channel) this.channel = null;
    };
    // The host sends nothing before this: a packet that came before the handler was set would be lost.
    const ready = () => channel.send(Uint8Array.of(STATE_PACKET.READY));
    if (channel.readyState === 'open') ready();
    else channel.onopen = ready;
  }

  close() {
    if (this.channel !== null) this.channel.close();
    this.channel = null;
  }

  _receive(data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < HEARD_BYTES || data.byteLength > PACKET_MOST_BYTES) {
      this.stats.refused++;
      return;
    }
    const view = new DataView(data);
    if (view.getUint8(1) !== this.scene) {
      this.stats.refused++;
      return;
    }
    if (view.getUint8(0) === STATE_PACKET.HEARD) {
      this.controls.hear(view);
      return;
    }
    if (data.byteLength < STATE_HEADER_BYTES || !KINDS.includes(view.getUint8(0) - STATE_PACKET.UNITS)) {
      this.stats.refused++;
      return;
    }
    const header = readStateHeader(view);
    const packet = new Uint8Array(data);
    this.stats.packets++;
    this.stats.bytes += packet.length;
    this.stats.units += header.count;
    if (this.views !== null) {
      const arrival = netNow();
      if (this.waiting.length > 0 || !ringPut(this.views, packet, arrival)) this.waiting.push({ packet, arrival });
    }
    this.heard.hear(header.number);
  }

  frame(now) {
    const { waiting } = this;
    let k = 0;
    while (k < waiting.length && ringPut(this.views, waiting[k].packet, waiting[k].arrival)) k++;
    if (k > 0) waiting.splice(0, k);
    if (this.channel === null || this.channel.readyState !== 'open') return;
    this.controls.frame(now, this.channel, this.scene);
    if (this.heard.all > this.told) this._tell();
  }

  /** What came goes to logic0 in this order, before anything that comes after: the host may count on it. */
  _tell() {
    this.told = this.heard.all;
    this._ack.setUint8(0, STATE_PACKET.ACK);
    this._ack.setUint8(1, this.scene);
    this._ack.setUint32(4, this.told, true);
    this.channel.send(this._ack);
  }

  report() {
    return { ...this.stats, controls: { ...this.controls.stats } };
  }
}

/** The client's, on logic0: each unit where the host had it a moment ago. */
export class NetPuppets {
  constructor({ settings, world, exports, memory, views, spans, bodySpans }, Transform) {
    this.views = views;
    this.spans = spans;
    this.kernel = new ClientKernel(exports, views, Transform, {
      world, tolerance: settings.tolerance, maxSpeed: settings.maxSpeed, snap: settings.snapDistance, bodies: bodySpans.length > 0,
    });
    this.clock = new HostClock(settings.delayMs);
    this.memory = new DataView(memory.buffer);
    /** What a packet's units go on from: the time of this frame, null until one asks. */
    this._now = null;
    this._local = 0;
    this._take = (byte, length, arrival) => this._unpack(byte, length, arrival);
    for (let k = 0; k < spans.length; k += 2) views.synced.fill(1, spans[k], spans[k + 1]);
    this.stats = { units: 0, moved: 0, refused: 0 };
  }

  /** At the start of logic0's frame, which began at `local` (netNow's clock). */
  frame(local) {
    this._local = local;
    this._now = null;
    ringTake(this.views, this.memory, this._take);
    const time = this.clock.draw(local);
    if (Number.isNaN(time)) return;
    const now = Math.round(time * TIMES_A_MS);
    let moved = 0;
    for (let k = 0; k < this.spans.length; k += 2) moved += this.kernel.pose(this.spans[k], this.spans[k + 1], now);
    this.stats.moved = moved;
  }

  _unpack(byte, length, arrival) {
    const header = readStateHeader(new DataView(this.memory.buffer, byte, STATE_HEADER_BYTES));
    this.clock.hear(header.time / TIMES_A_MS, arrival);
    if (header.count === 0) return;
    // What the last frame drew, or on the first send what this one will.
    if (this._now === null) this._now = Math.round(this.clock.draw(this._local) * TIMES_A_MS);
    const kind = header.type - STATE_PACKET.UNITS;
    const taken = this.kernel.unpack(byte + STATE_HEADER_BYTES, byte + length, header.first, header.count, kind, header.number, header.time, this._now);
    if (taken < 0) this.stats.refused++;
    else this.stats.units += taken;
  }
}
