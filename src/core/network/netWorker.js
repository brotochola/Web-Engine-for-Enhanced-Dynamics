// netWorker.js: the network on the workers, imported only by a scene played over it. The misc worker has the scene's
// state channel: on the host it compares the units with what the client has and sends (NetSender), on the client it
// puts what comes into a ring (NetReceiver) that logic0 reads at the start of its frame (NetPuppets).

import { CAPTURE_SYNC, bindCapture, captureSlotOf } from '../../util/logicCapture.js';
import { POSE_SYNC, poseSlotOf, poseTimeOf } from '../../util/poseSlots.js';
import { HostClock } from './hostClock.js';
import { ClientKernel, HostKernel, loadNetStateKernel } from './netStateKernel.js';
import { NET_BUCKETS, NET_ROLE, PACKET_BYTES, PACKET_MOST_BYTES, netStateViews, ringPut, ringTake } from './netStateLayout.js';
import { netNow } from './netProtocol.js';
import { syncedSpans } from './netSync.js';
import { STATE_HEADER_BYTES, STATE_PACKET, TIMES_A_MS, readStateHeader, writeStateHeader } from './statePacket.js';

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
/** The bytes a unit takes at most, but for one far from the one before it. */
const UNIT_BYTES = 8;
/** A quota that is none: every unit of the least mark goes. */
const ALL = 0x7fffffff;

/** What both sides need of an 'init' message. */
async function netStateOf(data, scope) {
  const { config, renderQueueMemory: memory, renderQueueLayout } = data;
  const collect = renderQueueLayout?.collect;
  if (!memory || !collect || !(collect.netStateByte > 0)) {
    throw new Error('network: a scene played over the network needs entities with a sprite, and the engine block');
  }
  return {
    settings: config.network,
    world: { width: config.worldWidth, height: config.worldHeight },
    exports: await loadNetStateKernel(memory),
    memory,
    collect,
    views: netStateViews(memory.buffer, collect.netStateByte, config.network.role, collect.entities),
    spans: syncedSpans(data.registeredClasses, (info) => scope[info.name]),
    pose: data.posePublish,
    bodies: (first) => data.registeredClasses.some((c) => first >= c.startIndex && first < c.endIndex && c.components.includes('RigidBody')),
  };
}

/** The misc worker's side for this scene's role. */
export async function createNetChannelSide(data, scope) {
  const net = await netStateOf(data, scope);
  return net.settings.role === NET_ROLE.HOST ? new NetSender(net) : new NetReceiver(net);
}

export async function createNetPuppets(data, scope, Transform) {
  return new NetPuppets(await netStateOf(data, scope), Transform);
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

  forget() {
    this.time = NaN;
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

/** The spans of `spans` that are bodies', or that are not, as one array each. */
function splitBodies(spans, isBody) {
  const bodies = [];
  const rest = [];
  for (let k = 0; k < spans.length; k += 2) (isBody(spans[k]) ? bodies : rest).push(spans[k], spans[k + 1]);
  return [Int32Array.from(rest), Int32Array.from(bodies)];
}

/** The host's: a send every period, of the units the client has wrong. */
export class NetSender {
  constructor({ settings, world, exports, memory, collect, views, spans, pose, bodies }) {
    this.views = views;
    this.kernel = new HostKernel(exports, views, { world, tolerance: settings.tolerance, maxSpeed: settings.maxSpeed });
    const capture = bindCapture(memory.buffer, collect.logicPoseHeaderByte, collect.logicPoseBytes, collect.entities);
    this.capture = capture;
    // The kernel reads them where they are: physics' poses too are in the engine block, in a scene with physics.
    const [moved, bodied] = pose?.sync && pose.data[0] === memory.buffer ? splitBodies(spans, bodies) : [spans, new Int32Array(0)];
    /** @type {PoseSource[]} */
    this.sources = [];
    if (moved.length > 0) {
      this.sources.push(new PoseSource(moved, {
        sync: capture.sync, ready: CAPTURE_SYNC.READY, time: CAPTURE_SYNC.TIME_0, slotOf: captureSlotOf, poses: capture.slots,
      }));
    }
    if (bodied.length > 0) {
      const n = pose.capacity;
      this.sources.push(new PoseSource(bodied, {
        sync: new Int32Array(pose.sync), ready: POSE_SYNC.READY, time: POSE_SYNC.TIME_0, slotOf: poseSlotOf,
        poses: pose.data.map((sab, i) => {
          const column = (c) => new Float32Array(sab, (pose.dataByte[i] | 0) + n * 4 * c, n);
          return { x: column(0), y: column(1), rotC: column(2), rotS: column(3) };
        }),
      }));
    }
    this.period = 1000 / settings.sendsPerSecond;
    this.mostBytes = Math.max(LEAST_SEND_BYTES, (settings.maxKbps * 1000) / 8 / settings.sendsPerSecond);
    /** What this send may take: it follows the link. */
    this.room = this.mostBytes;
    this.channel = null;
    this.scene = 0;
    /** The client's misc worker hears the channel. */
    this.heard = false;
    this.nextAt = 0;
    this.send = 0;
    /** The host's clock of this send's newest pose, as its packets have it, and the TIME word it counts from. */
    this.time = 0;
    this._zero = 0;
    this._timeOf = (word) => (((word || poseTimeOf(netNow())) - this._zero) << 2) >> 3;
    this._staging = new Uint8Array(PACKET_MOST_BYTES);
    this._header = new DataView(this._staging.buffer, 0, STATE_HEADER_BYTES);
    this.stats = { sends: 0, skipped: 0, packets: 0, bytes: 0, units: 0, left: 0, room: 0, queued: 0, ms: 0 };
  }

  /** A client's state channel, in the task that brought it. */
  attach(channel, scene) {
    if (this.channel !== null) this.channel.close();
    channel.binaryType = 'arraybuffer';
    this.channel = channel;
    this.scene = scene;
    this.heard = false;
    this.send = 0;
    this.time = 0;
    this._zero = poseTimeOf(netNow());
    for (const source of this.sources) source.forget();
    this.room = this.mostBytes;
    this.kernel.forget();
    channel.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer && new Uint8Array(e.data)[0] === STATE_PACKET.READY) this.heard = true;
    };
    channel.onclose = () => {
      if (this.channel === channel) this.channel = null;
    };
  }

  /** Each frame of the misc worker. */
  frame(now) {
    if (this.channel === null || !this.heard || now < this.nextAt) return;
    this.nextAt = now - this.nextAt > this.period ? now + this.period : this.nextAt + this.period;
    const start = performance.now();
    this._send();
    this.stats.ms += performance.now() - start;
  }

  _send() {
    const { channel, stats } = this;
    const queued = channel.bufferedAmount;
    stats.queued = queued;
    this._follow(queued);
    stats.room = this.room;
    // The link has a whole send to go yet: this one is left out, and the next has the newest of everything.
    if (queued > this.room) {
      stats.skipped++;
      return;
    }
    this.send = (this.send + 1) >>> 0 || 1;
    stats.sends++;
    // The host's clock goes on every send, with units or without.
    if (!this._sendUnits()) this._post(STATE_PACKET.MOVE, this.time, 0, 0, 0);
  }

  /** A send's room, by what the link still has queued. */
  _follow(queued) {
    const room = queued === 0 ? this.room * GROW : queued <= this.room ? this.room * EASE : this.room * DROP;
    this.room = Math.min(this.mostBytes, Math.max(LEAST_SEND_BYTES, room));
  }

  /** Every unit that fits this send, the furthest off first. False when there was none. */
  _sendUnits() {
    const { kernel, sources, stats } = this;
    const frame = Atomics.load(this.capture.sync, CAPTURE_SYNC.READY);
    if (frame <= 0) return false;
    const lives = this.capture.slots[captureSlotOf(frame)];
    let marked = 0;
    for (const source of sources) {
      source.fresh = source.take(this._timeOf);
      if (!source.fresh) continue;
      const { spans, pose, which, interval, time } = source;
      if (time > this.time) this.time = time;
      kernel.use(pose, lives, which, interval);
      for (let k = 0; k < spans.length; k += 2) marked += kernel.measure(spans[k], spans[k + 1], time);
    }
    if (marked === 0) return false;
    stats.left += marked;
    const least = this._leastMark(marked);
    const size = this._packetBytes(marked);
    for (const { fresh, spans, pose, which, interval, time } of sources) {
      if (!fresh) continue;
      kernel.use(pose, lives, which, interval);
      for (let turned = 0; turned < 2; turned++) {
        for (let k = 0; k < spans.length; k += 2) {
          const to = spans[k + 1];
          for (let at = spans[k]; at < to;) {
            at = kernel.pack(at, to, time, least, turned, size);
            const count = kernel.count;
            if (count === 0) break;
            this._post(turned === 1 ? STATE_PACKET.TURN : STATE_PACKET.MOVE, time, count, kernel.first, kernel.bytes);
            stats.units += count;
            stats.left -= count;
          }
        }
      }
    }
    return true;
  }

  /** The least mark that goes in this send's room, and in kernel.quota how many of it. */
  _leastMark(marked) {
    const { kernel } = this;
    let units = Math.floor(this.room / UNIT_BYTES);
    kernel.quota = ALL;
    if (marked <= units) return 1;
    const { histogram } = this.views;
    histogram.fill(0);
    for (const { fresh, spans } of this.sources) {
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

  _post(type, time, count, first, bytes) {
    // A channel takes no shared memory: through a buffer of its own, which send() copies from before it returns.
    const length = STATE_HEADER_BYTES + bytes;
    writeStateHeader(this._header, type, this.scene, count, this.send, time, first);
    this._staging.set(this.views.packet.subarray(STATE_HEADER_BYTES, length), STATE_HEADER_BYTES);
    const packet = this._staging.subarray(0, length);
    try {
      this.channel.send(packet);
    } catch {
      return; // closing: its onclose follows
    }
    this.stats.packets++;
    this.stats.bytes += packet.length;
  }
}

/** The client's, on the misc worker: what comes, into the ring. */
export class NetReceiver {
  constructor({ views }) {
    this.views = views;
    this.channel = null;
    this.scene = 0;
    /** What found the ring full (logic0 stopped for a while), in its order. */
    this.waiting = [];
    this.stats = { packets: 0, bytes: 0, units: 0, refused: 0 };
  }

  attach(channel, scene) {
    if (this.channel !== null) this.channel.close();
    channel.binaryType = 'arraybuffer';
    this.channel = channel;
    this.scene = scene;
    channel.onmessage = (e) => this._receive(e.data);
    channel.onclose = () => {
      if (this.channel === channel) this.channel = null;
    };
    // The host sends nothing before this: a packet that came before the handler was set would be lost.
    const ready = () => channel.send(Uint8Array.of(STATE_PACKET.READY));
    if (channel.readyState === 'open') ready();
    else channel.onopen = ready;
  }

  _receive(data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < STATE_HEADER_BYTES || data.byteLength > PACKET_MOST_BYTES) {
      this.stats.refused++;
      return;
    }
    const header = readStateHeader(new DataView(data));
    if (header.scene !== this.scene || (header.type !== STATE_PACKET.MOVE && header.type !== STATE_PACKET.TURN)) {
      this.stats.refused++;
      return;
    }
    const packet = new Uint8Array(data);
    this.stats.packets++;
    this.stats.bytes += packet.length;
    this.stats.units += header.count;
    const arrival = netNow();
    if (this.waiting.length > 0 || !ringPut(this.views, packet, arrival)) this.waiting.push({ packet, arrival });
  }

  frame() {
    const { waiting } = this;
    let k = 0;
    while (k < waiting.length && ringPut(this.views, waiting[k].packet, waiting[k].arrival)) k++;
    if (k > 0) waiting.splice(0, k);
  }
}

/** The client's, on logic0: each unit where the host had it a moment ago. */
export class NetPuppets {
  constructor({ settings, world, exports, memory, views, spans, bodies: isBody }, Transform) {
    const bodies = spans.some((first, k) => k % 2 === 0 && isBody(first));
    this.views = views;
    this.spans = spans;
    this.kernel = new ClientKernel(exports, views, Transform, { world, maxSpeed: settings.maxSpeed, snap: settings.snapDistance, bodies });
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
    const turned = header.type === STATE_PACKET.TURN ? 1 : 0;
    const taken = this.kernel.unpack(byte + STATE_HEADER_BYTES, byte + length, header.first, header.count, turned, header.send, header.time, this._now);
    if (taken < 0) this.stats.refused++;
    else this.stats.units += taken;
  }
}
