// netWorker.js: the network on the workers, imported only by a scene played over it. The misc worker has the state channels: the
// host's one for each client, on which it compares the units with what that client has and sends (NetSender), and hears its
// controls (netControls.js); a client's, whose packets go into a ring (NetReceiver) that logic0 reads at the start of its
// frame (NetPuppets). Which units there are goes with it: netSpawns.js.

import { CAPTURE_SYNC, bindCapture, capturedLife, captureSlotOf } from '../../util/logicCapture.js';
import { POSE_SYNC, poseSlotOf, poseTimeOf } from '../../util/poseSlots.js';
import { HostClock } from './hostClock.js';
import { ControlsSender, ControlsTaker, ControlsUsed, ControlsWatcher, controlsUsedAt, heardPacket } from './netControls.js';
import { ClientKernel, HostKernel, NOTHING_ACKED, loadNetStateKernel } from './netStateKernel.js';
import { LIST_UNITS, NET_BUCKETS, NET_ROLE, PACKET_BYTES, PACKET_MOST_BYTES, RING_BYTES, netStateViews, ringPut, ringTake } from './netStateLayout.js';
import { netNow } from './netProtocol.js';
import { ViewTeller, heardView } from './netView.js';
import { FieldTaker, FieldTeller, fieldHashes, stripsOf } from './netFields.js';
import { SpawnBook, SpawnReader, SpawnWriter } from './netSpawns.js';
import { MOST_OWN, Prediction } from './netPredict.js';
import { driven, isPredicted, playerInputOf, syncedFields, syncedSpans } from './netSync.js';
import { AWAY, SEAT, SEATS, Seats } from './networkPlayers.js';
import {
  ACK_BYTES, BLOCK_UNITS, EXTRA_BYTES, HEARD_BYTES, PacketsHeard, RECORD_FINE, RECORD_NEAR, RECORD_TURNS, RECORD_YOUNG,
  STATE_HEADER_BYTES, STATE_PACKET, TIMES_A_MS, readStateHeader, writeStateHeader,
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
/**
 * What a client was told since the scene began: how many sends, and how many the link had no room for; the packets and their
 * bytes, of poses, of births and deaths, and of fields; the units told, and those that did not fit; what a send may take now, and
 * what waits to go; its changes of controls that came; the units born and gone, the bytes of cells, the times its own were told.
 */
const NOTHING_SENT = Object.freeze({
  sends: 0, skipped: 0, packets: 0, bytes: 0, poseBytes: 0, lifeBytes: 0, fieldBytes: 0, units: 0, left: 0, room: 0, queued: 0, controls: 0,
  born: 0, gone: 0, cells: 0, own: 0,
});
/** The kinds of record, a packet each. */
const KINDS = [RECORD_NEAR, RECORD_NEAR | RECORD_FINE, RECORD_NEAR | RECORD_TURNS, 0, RECORD_TURNS, RECORD_YOUNG];
/** The host sends ten times a second, if only its clock: past this with nothing (ms) it is paused, asleep or out of reach. */
const SILENT_MS = 1500;
/** What logic0 takes besides the units. */
const FOR_LOGIC = [STATE_PACKET.GONE, STATE_PACKET.NEW, STATE_PACKET.CLEAR, STATE_PACKET.FIELD, STATE_PACKET.OWN, STATE_PACKET.MET];
/** Those that wait for the packets up to the number in EXTRA. */
const WAIT = [STATE_PACKET.UNITS + RECORD_YOUNG, STATE_PACKET.FIELD, STATE_PACKET.MET];
/** An OWN packet's: before its units, and each unit. */
const OWN_HEAD_BYTES = 8;
const OWN_UNIT_BYTES = 16;
/** Of a send's room, what the new units may take when there are others to tell of. */
const NEW_SHARE = 0.7;
/** Of a block of places, that a client has what create() made there, and not what is there now. */
const MADE = 2;
/** And the fields, of what is left then. */
const FIELD_SHARE = 0.5;
/** The frames a unit's own logic worker has to set it up; past them its spawn was called off there. */
const SETTLING_FRAMES = 120;
/** Of a new unit, where it is, after its place: x, y, velocity, direction. */
const YOUNG_BYTES = 7;
/** What a new unit takes of a packet besides its spawn's bytes: its place, and where it is. */
const NEW_UNIT_BYTES = 11;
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
  const strips = stripsOf(...Object.values(syncedFields(data.registeredClasses, (info) => scope[info.name],
    (data.sharedResources ?? []).map(({ name, schema }) => ({ class: scope[name], schema })))));
  if (!units && spans.length + strips.length > 0) throw new Error('network: a scene with something in networkSync needs an entity with a sprite, and the engine block');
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
    strips,
    predicted: data.registeredClasses.filter((info) => info.endIndex > info.startIndex && scope[info.name] && isPredicted(scope[info.name], config.network))
      .map((info) => ({ first: info.startIndex, end: info.endIndex, whose: playerInputOf(scope[info.name]).playerId })),
    bodySpans: spansOf(hasBody),
    restSpans: spansOf((info) => !hasBody(info)),
    pose: data.posePublish,
    logicWorkers: config.logic?.numberOfLogicWorkers || 1,
  };
}

/** The misc worker's side for this scene's role. */
export async function createNetChannelSide(data, scope) {
  const net = await netStateOf(data, scope);
  return net.settings.role === NET_ROLE.HOST ? new NetSender(net) : new NetReceiver(net);
}

/**
 * logic0's side for this scene's role: frame(local, time) at the start of each of its frames, which began at `local` (netNow's
 * clock; `time` the same as a TIME word), before its ticks; frameEnd(local) after them.
 * @param {{ spawn: (i: number, config: object) => void, despawn: (i: number) => void, controlsChanged: () => void }} worker how
 *   a client's makes and ends a unit, and tells the misc worker that its player's controls changed
 */
export async function createNetLogicSide(data, scope, Transform, worker) {
  const net = await netStateOf(data, scope);
  if (net.settings.role === NET_ROLE.HOST) return new HostLogic(net);
  return new ClientLogic(net, Transform, worker);
}

/** The host's, on logic0. */
class HostLogic {
  constructor({ seats }) {
    this.used = new ControlsUsed(seats);
    this.stats = {};
  }

  frame(local, time) {
    this.used.frame(time);
  }

  frameEnd() {}
}

/** The client's, on logic0: its player's controls as this frame reads them, and the units. */
class ClientLogic {
  constructor(net, Transform, worker) {
    this.watcher = new ControlsWatcher(net.seats, net.buffers);
    this.puppets = net.views !== null ? new NetPuppets(net, Transform, worker) : null;
    // With nothing of the host's to come it has it all.
    if (this.puppets === null) Atomics.store(net.seats.ints, SEATS.CATCHING_UP, 0);
    this.worker = worker;
    this.stats = this.puppets !== null ? this.puppets.stats : {};
  }

  frame(local) {
    if (this.watcher.frame(local)) this.worker.controlsChanged();
    if (this.puppets !== null) this.puppets.frame(local);
  }

  frameEnd(local) {
    if (this.puppets !== null) this.puppets.frameEnd(local);
  }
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
    /** @type {{ last: number, times: number[], born: number[] | null }[]} its new units and their keys, two and two */
    this.unheard = [];
    /** @type {number[] | null} this send's */
    this.born = null;
    /** Of each source, the time of its poses in the newest send the client has, with every one before it. */
    this.acked = [];
    /** The bytes a unit took in the last send, its packets' headers with them. */
    this.unitBytes = UNIT_BYTES;
    /** The number of the last packet with new units: the young ones' wait for it. */
    this.lastNew = 0;
    /** And of the last with new units or fields: the fields' go in their order. */
    this.lastTold = 0;
    /** Whether it was told of all that there was when it came (MET); and whether a new unit did not fit in this send. */
    this.met = false;
    this.behind = false;
    /** The number of the last view it told of. */
    this.view = 0;
    /** When something last came from it, and when watch() last ran (performance.now). */
    this.newsAt = NaN;
    this._watchedAt = NaN;
    this._sees = (i) => host.tellsAll || this.kernel.isInView(host.now.x[i], host.now.y[i]) || this._drives(i);
    this.fields = new FieldTeller(host.strips);
    this.taker = new ControlsTaker(host.seats, seat, host.predicted.length > 0);
    /** Whether the client was told of the unit that is at a place now. */
    this._knows = (i) => host.now.active[i] === 1 && (this.kernel.keyOf(i) & 3) !== 0 && this.kernel.keyOf(i) >> 2 === capturedLife(host.now, i);
    /** What it was last told: the controls the game reads, and the newest change of them that is here. */
    this.wanted = 0;
    this.controls = 0;
    this.stats = { ...NOTHING_SENT };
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
    this.lastNew = 0;
    this.lastTold = 0;
    this.met = false;
    this.view = 0;
    this.fields.forget();
    this.taker.forget();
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
    this.newsAt = performance.now();
    const type = new Uint8Array(data, 0, 1)[0];
    if (type === STATE_PACKET.READY && !this.heard && data.byteLength % 4 === 0) {
      this.heard = true;
      if (this.kernel !== null) this._meet(new Uint32Array(data, 4));
    }
    else if (type === STATE_PACKET.CONTROLS && data.byteLength >= ACK_BYTES) {
      if (this.taker.take(data, poseTimeOf(netNow()))) this.stats.controls++;
    } else if (type === STATE_PACKET.VIEW && this.kernel !== null) this.view = heardView(data, this.view, this.kernel);
    else if (type === STATE_PACKET.ACK && data.byteLength === ACK_BYTES) this._acked(new DataView(data).getUint32(4, true));
  }

  _acked(number) {
    const { unheard } = this;
    let k = 0;
    while (k < unheard.length && unheard[k].last <= number) k++;
    if (k === 0) return;
    this.acked = unheard[k - 1].times;
    for (let send = 0; send < k; send++) {
      const { born } = unheard[send];
      if (born !== null) for (let b = 0; b < born.length; b += 2) this.kernel.arrived(born[b], born[b + 1]);
    }
    unheard.splice(0, k);
  }

  /**
   * It is there, and says what its create() made, block by block (SpawnBook.blockHashes). Where that is what is here now, or
   * what create() made here (SpawnBook.made), it has those units where they began, and is told who went and who came since.
   * Where it is neither, it clears the block, and those here are new to it.
   */
  _meet(theirs) {
    const { host, kernel } = this;
    const lives = host.lives();
    const { first, pose, made } = host.book;
    const ours = lives !== null ? host.book.blockHashes(host.spans, lives) : [];
    const clear = [];
    const same = new Uint8Array(ours.length);
    for (let block = 0; block < ours.length; block++) {
      if (theirs[block] === ours[block]) same[block] = 1;
      else if (made !== null && theirs[block] === made.blocks[block]) same[block] = MADE;
      else if (theirs[block] > 0) clear.push(block);
    }
    if (lives !== null) {
      const { blocks } = fieldHashes(host.strips.filter((strip) => strip.component !== null), lives.active, ours.length);
      this.fields.meet(theirs.subarray(ours.length, ours.length * 2), theirs.subarray(ours.length * 2), blocks, same);
    }
    for (let k = 0; lives !== null && k < host.spans.length; k += 2) {
      for (let i = host.spans[k]; i < host.spans[k + 1]; i++) {
        const has = same[Math.floor(i / BLOCK_UNITS)];
        const life = has === MADE ? made.life[i - first] : has === 1 && lives.active[i] === 1 ? capturedLife(lives, i) : -1;
        if (life < 0) continue;
        const p = (i - first) * 4;
        const began = has === MADE ? made.pose : pose;
        kernel.made(i, life, began[p], began[p + 1], began[p + 2], began[p + 3]);
      }
    }
    for (let from = 0; from < clear.length; from += PACKET_BYTES / 4) {
      const some = Uint16Array.from(clear.slice(from, from + PACKET_BYTES / 4));
      this._post(STATE_PACKET.CLEAR, host.time, some.length, 0, new Uint8Array(some.buffer), 0, some.byteLength);
    }
  }

  /** Whether unit `i` is one that its player drives, and goes by itself on its page (isPredicted). */
  _drives(i) {
    for (const { first, end, whose } of this.host.predicted) if (i >= first && i < end) return whose[i] === this.seat;
    return false;
  }

  /** Nothing comes from it, though it is told ten times a second and answers: it is out of reach, and lets go of its keys. */
  watch(now) {
    const { seats } = this.host;
    const hidden = seats.isAway(this.seat, AWAY.HIDDEN);
    // Not while this page itself stood still (a pause): nobody was asked anything.
    if (hidden || now - this._watchedAt > SILENT_MS / 3) this.newsAt = now;
    this._watchedAt = now;
    const silent = !hidden && now - this.newsAt > SILENT_MS;
    if (silent !== seats.isAway(this.seat, AWAY.SILENT)) seats.setAway(this.seat, AWAY.SILENT, silent);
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

  /**
   * All it has wrong, as much as fits: who is gone, who is new, the fields, and with what is left the units that moved, the
   * furthest off first. `time`: the host's clock, which goes with none too.
   */
  send(lives, time) {
    this.stats.sends++;
    this.born = null;
    const before = this.number;
    if (lives !== null) {
      this._sendOwn(lives);
      const marked = this._sendLives(lives);
      const left = this.room - this._used;
      this._used += left - this._sendFields(time, marked > 0 ? left * FIELD_SHARE : left, left);
      if (marked > 0) this._sendUnits(lives, marked, this.room - this._used);
      if (!this.met && !this.behind && !this.fields.isBehind()) this._sendMet(time);
    }
    if (this.number === before) this._post(STATE_PACKET.UNITS, time, 0, 0, this.host.staging, 0, 0);
    this.unheard.push({ last: this.number, born: this.born, times: this.host.sources.map((source, i) => (Number.isNaN(source.time) ? this.acked[i] : source.time)) });
  }

  _sendMet(time) {
    this.met = true;
    const last = new Uint8Array(new Uint32Array([this.number]).buffer);
    this._post(STATE_PACKET.MET, time, 1, 0, last, 0, EXTRA_BYTES);
  }

  /** Where the units that its player drives were, and after which change of its controls. */
  _sendOwn(lives) {
    const { host, seat } = this;
    if (host.predicted.length === 0) return;
    const word = host.capture.sync[CAPTURE_SYNC.TIME_0 + host.capture.slots.indexOf(lives)];
    const used = controlsUsedAt(host.seats, seat, word);
    if (used === null) return;
    let count = 0;
    let at = OWN_HEAD_BYTES;
    const view = host.ownView;
    for (const { first, end, whose } of host.predicted) {
      for (let i = first; i < end && count < MOST_OWN; i++) {
        if (whose[i] !== seat || !this._knows(i)) continue;
        view.setUint32(at, i, true);
        view.setFloat32(at + 4, lives.x[i], true);
        view.setFloat32(at + 8, lives.y[i], true);
        view.setFloat32(at + 12, Math.atan2(lives.rotS[i], lives.rotC[i]), true);
        at += OWN_UNIT_BYTES;
        count++;
      }
    }
    if (count === 0) return;
    view.setUint32(0, used.number, true);
    view.setInt32(4, ((word - used.since) << 2) >> 3, true);
    this._post(STATE_PACKET.OWN, host.timeOf(word), count, 0, host.own, 0, at);
    this.stats.own += count;
  }

  /** Who is gone and who is new; every other unit's mark. How many of those have one. */
  _sendLives(lives) {
    const { kernel, stats, acked } = this;
    const { sources } = this.host;
    this._used = 0;
    this.behind = false;
    let marked = 0;
    for (let i = 0; i < sources.length; i++) {
      const { fresh, spans, pose, which, interval, time } = sources[i];
      if (!fresh) continue;
      kernel.use(pose, lives, which, interval);
      for (let k = 0; k < spans.length; k += 2) {
        this._sendGone(spans[k], spans[k + 1], time);
        marked += kernel.measure(spans[k], spans[k + 1], time, acked[i]);
      }
    }
    if (marked === 0) return 0;
    const [bornBefore, bytesBefore] = [stats.born, stats.bytes];
    for (const { fresh, spans, pose, which, interval, time } of sources) {
      if (!fresh) continue;
      kernel.use(pose, lives, which, interval);
      for (let k = 0; k < spans.length; k += 2) {
        this._sendNew(spans[k], spans[k + 1], time, lives, this.room * NEW_SHARE - (stats.bytes - bytesBefore));
      }
    }
    this._used = stats.bytes - bytesBefore;
    marked -= stats.born - bornBefore;
    stats.left += marked;
    return marked;
  }

  /** The fields that it has wrong, in `room` bytes of the `left` there are. What is left of those. */
  _sendFields(time, room, left) {
    const { stats, fields } = this;
    if (fields.strips.length === 0) return left;
    const size = room > PACKET_BYTES * PACKETS_A_SEND ? PACKET_MOST_BYTES : PACKET_BYTES;
    const before = stats.bytes;
    fields.tell(room, size - STATE_HEADER_BYTES - EXTRA_BYTES, this._knows, this._sees, (strip, runs, bytes) => {
      const whole = this.host.roomFor(STATE_HEADER_BYTES + EXTRA_BYTES + bytes.length);
      new DataView(whole.buffer).setUint32(STATE_HEADER_BYTES, this.lastTold, true);
      whole.set(bytes, STATE_HEADER_BYTES + EXTRA_BYTES);
      this._post(STATE_PACKET.FIELD, time, runs, strip, whole, STATE_HEADER_BYTES, EXTRA_BYTES + bytes.length);
      this.lastTold = this.number;
      stats.cells += bytes.length;
      this.host.fieldBytes[strip] += bytes.length;
    });
    return left - (stats.bytes - before);
  }

  _sendUnits(lives, marked, room) {
    const { kernel, stats } = this;
    const { sources } = this.host;
    const least = this._leastMark(marked, room);
    const size = this._packetBytes(marked);
    const [unitsBefore, bytesBefore] = [stats.units, stats.bytes];
    for (const { fresh, spans, pose, which, interval, time } of sources) {
      if (!fresh) continue;
      kernel.use(pose, lives, which, interval);
      for (const kind of KINDS) {
        const extra = kind === RECORD_YOUNG ? EXTRA_BYTES : 0;
        for (let k = 0; k < spans.length; k += 2) {
          const to = spans[k + 1];
          for (let at = spans[k]; at < to;) {
            at = kernel.pack(at, to, time, least, kind, size);
            const count = kernel.count;
            if (count === 0) break;
            if (extra > 0) new DataView(this.host.packet.buffer, this.host.packet.byteOffset).setUint32(STATE_HEADER_BYTES, this.lastNew, true);
            this._post(STATE_PACKET.UNITS + kind, time, count, kernel.first, this.host.packet, STATE_HEADER_BYTES, extra + kernel.bytes);
            stats.units += count;
            stats.left -= count;
          }
        }
      }
    }
    if (stats.units > unitsBefore) this.unitBytes = (stats.bytes - bytesBefore) / (stats.units - unitsBefore);
  }

  /** The units of [from, to) that it was told of and that are no more. */
  _sendGone(from, to, time) {
    const { kernel, stats } = this;
    for (let at = from; at < to;) {
      at = kernel.gone(at, to, PACKET_BYTES);
      if (kernel.count === 0) return;
      this._post(STATE_PACKET.GONE, time, kernel.count, kernel.first, this.host.packet, STATE_HEADER_BYTES, kernel.bytes);
      stats.gone += kernel.count;
    }
  }

  /**
   * The units of [from, to) that it knows nothing of, in `room` bytes: where each is, and what its spawn was given. One whose
   * spawn is not here yet (a frame's spawns may come after its poses) waits for the next send.
   */
  _sendNew(from, to, time, lives, room) {
    const { kernel, stats } = this;
    const { book, spawns, packet } = this.host;
    const { list } = kernel.views;
    const size = room > PACKET_BYTES * PACKETS_A_SEND ? PACKET_MOST_BYTES : PACKET_BYTES;
    const fields = this.fields.strips.length > 0 ? this.fields : null;
    while (from < to && room > 0) {
      const found = kernel.fresh(from, to, 0);
      if (found === 0) return;
      let count = 0;
      let k = 0;
      let bytes = STATE_HEADER_BYTES + EXTRA_BYTES;
      spawns.begin();
      for (; k < found; k++) {
        const i = list[k];
        if (!book.has(i, capturedLife(lives, i))) {
          this.behind = true;
          continue;
        }
        const more = NEW_UNIT_BYTES + spawns.sizeOf(book, i, fields !== null ? fields.bytesAt(i) : 0);
        // One larger than a packet goes in one of its own, as long as the browser takes it.
        if (count > 0 && bytes + more > size) break;
        bytes += more;
        spawns.add(book, i, capturedLife(lives, i), fields);
        list[count++] = i;
        if (bytes - STATE_HEADER_BYTES > room) {
          k++;
          break;
        }
      }
      from = k < found ? list[k] : found === LIST_UNITS ? list[found - 1] + 1 : to;
      if (count === 0) continue;
      const poses = kernel.tell(count, time, STATE_HEADER_BYTES + EXTRA_BYTES);
      const born = (this.born ??= []);
      for (let b = 0; b < count; b++) born.push(list[b], kernel.keyOf(list[b]));
      // After the header: where the second part begins, the first part, the second.
      const second = spawns.writer.written();
      const whole = this.host.roomFor(STATE_HEADER_BYTES + EXTRA_BYTES + poses + second.length);
      new DataView(whole.buffer).setUint32(STATE_HEADER_BYTES, EXTRA_BYTES + poses, true);
      whole.set(packet.subarray(STATE_HEADER_BYTES + EXTRA_BYTES, STATE_HEADER_BYTES + EXTRA_BYTES + poses), STATE_HEADER_BYTES + EXTRA_BYTES);
      whole.set(second, STATE_HEADER_BYTES + EXTRA_BYTES + poses);
      this._post(STATE_PACKET.NEW, time, count, kernel.first, whole, STATE_HEADER_BYTES, EXTRA_BYTES + poses + second.length);
      this.lastNew = this.lastTold = this.number;
      stats.born += count;
      room -= STATE_HEADER_BYTES + EXTRA_BYTES + poses + second.length;
    }
    if (from < to) this.behind = true;
  }

  /** The least mark that goes in `room`, and in kernel.quota how many of it. */
  _leastMark(marked, room) {
    const { kernel } = this;
    let units = Math.max(0, Math.floor(room / Math.min(this.unitBytes, UNIT_BYTES)));
    kernel.quota = ALL;
    if (marked <= units) return 1;
    const { histogram } = kernel.views;
    histogram.fill(0);
    for (const { fresh, spans } of this.host.sources) {
      if (fresh) for (let k = 0; k < spans.length; k += 2) kernel.rank(spans[k], spans[k + 1]);
    }
    // The last mark is of those still new: they are no record's here.
    let least = NET_BUCKETS - 1;
    while (least > 1 && histogram[least - 1] <= units) units -= histogram[--least];
    kernel.quota = units;
    return least;
  }

  _packetBytes(marked) {
    const bytes = Math.min(this.room, marked * UNIT_BYTES);
    return Math.min(PACKET_MOST_BYTES, Math.max(PACKET_BYTES, Math.ceil(bytes / PACKETS_A_SEND)));
  }

  /** A packet: its header, and `length` bytes of `from` after it (from its byte `at`). */
  _post(type, time, count, first, from, at, length) {
    // A channel takes no shared memory: through a buffer of its own, which send() copies from before it returns.
    const staging = this.host.roomFor(STATE_HEADER_BYTES + length);
    this.number++;
    writeStateHeader(this.host.header, type, this.scene, count, this.number, time, first);
    if (length > 0 && from !== staging) staging.set(from.subarray(at, at + length), STATE_HEADER_BYTES);
    const kind = type >= STATE_PACKET.UNITS || type === STATE_PACKET.OWN ? 'poseBytes' : type === STATE_PACKET.FIELD ? 'fieldBytes' : 'lifeBytes';
    this.stats[kind] += STATE_HEADER_BYTES + length;
    if (this._give(staging.subarray(0, STATE_HEADER_BYTES + length))) this.stats.packets++;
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
  constructor({ settings, seats, world, exports, memory, collect, views, spans, strips, predicted, bodySpans, restSpans, pose, logicWorkers }) {
    this.seats = seats;
    this.strips = strips;
    /** What went of each field, to everyone. */
    this.fieldBytes = new Float64Array(strips.length);
    this.predicted = predicted;
    /** Whether what a camera does not see is told as finely as what it does. */
    this.tellsAll = !(settings.offScreenTolerance > settings.tolerance);
    this.own = new Uint8Array(OWN_HEAD_BYTES + MOST_OWN * OWN_UNIT_BYTES);
    this.ownView = new DataView(this.own.buffer);
    this.logicWorkers = logicWorkers;
    /** The logic workers that have told what they made in create(). */
    this.makers = new Set();
    /** This send's captured frame: who is alive. */
    this.now = null;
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
    this.timeOf = (word) => this._zeroTime + ((((word || poseTimeOf(netNow())) - this._zeroWord) << 2) >> 3);
    this.staging = new Uint8Array(PACKET_MOST_BYTES);
    this.header = new DataView(this.staging.buffer, 0, STATE_HEADER_BYTES);
    /** The kernel's packet, in the engine block. */
    this.packet = views !== null ? views.packet : null;
    this.spans = spans;
    this.book = new SpawnBook(spans);
    this.spawns = new SpawnWriter();
    /** By seat, from 1. */
    this.links = Array.from({ length: seats.players - 1 }, (_, i) => new ClientLink(this, i + 1,
      views !== null ? new HostKernel(exports, views.clients[i], {
        world, tolerance: settings.tolerance, outTolerance: settings.offScreenTolerance, maxSpeed: settings.maxSpeed,
      }) : null));
    this.ms = 0;
  }

  attach(channel, scene, seat) {
    this.links[seat - 1].attach(channel, scene);
  }

  /** What a logic worker's spawns were given (netSpawns.js). */
  takeSpawns({ made, worker, all }) {
    if (made !== null) this.book.take(made, worker);
    if (!all) return;
    this.makers.add(worker);
    // The world as create() left it: one who comes later made the same, and is told only what is not so any more.
    if (this.makers.size === this.logicWorkers) for (const strip of this.strips) if (strip.component === null) strip.made ??= strip.span.copy();
  }

  /** The staging buffer, with room for a packet of `bytes`: one spawn may be longer than any packet of poses. */
  roomFor(bytes) {
    if (bytes > this.staging.length) {
      this.staging = new Uint8Array(bytes * 2);
      this.header = new DataView(this.staging.buffer, 0, STATE_HEADER_BYTES);
    }
    return this.staging;
  }

  /** Who is alive, in the newest captured frame; null before the first. */
  lives() {
    const frame = this.capture !== null ? Atomics.load(this.capture.sync, CAPTURE_SYNC.READY) : 0;
    return frame > 0 ? this.capture.slots[captureSlotOf(frame)] : null;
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
    if (this.book.made === null && this.makers.size === this.logicWorkers) {
      const lives = this.lives();
      if (lives !== null) this.book.keepMade(this.spans, lives);
    }
    const { links } = this;
    const wanted = Atomics.load(this.seats.ints, SEATS.WANTED);
    let any = false;
    for (let i = 0; i < links.length; i++) {
      if (links[i].channel === null || !links[i].heard) continue;
      any = true;
      links[i].answer(wanted, false);
      links[i].watch(now);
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
      // One whose page is hidden draws nothing: it hears it all when it is back.
      links[i].goes = !this.seats.isAway(i + 1, AWAY.HIDDEN) && links[i].follow();
      if (links[i].goes) any = true;
    }
    // The poses are taken when somebody is told of them: each one's velocity is from the ones before.
    if (!any) return;
    const lives = (this.now = this._take());
    for (let i = 0; i < links.length; i++) {
      if (!links[i].goes) continue;
      links[i].send(lives, this.time);
      links[i].answer(wanted, true);
    }
  }

  /** This send's poses. Who is alive, or null before logic's first frame. */
  _take() {
    if (this.capture === null) {
      this.time = this.timeOf(0);
      return null;
    }
    const lives = this.lives();
    if (lives === null) return null;
    if (this.sources.length === 0) this.time = this.timeOf(this.capture.sync[CAPTURE_SYNC.TIME_0 + this.capture.slots.indexOf(lives)]);
    for (const source of this.sources) {
      source.fresh = source.take(this.timeOf);
      if (source.fresh && source.time > this.time) this.time = source.time;
    }
    // A TIME word goes round in 18 hours: what it is counted from goes on with it.
    if (this.time - this._zeroTime > REBASE) {
      this._zeroTime += REBASE;
      this._zeroWord += REBASE * 2;
    }
    return lives;
  }

  /** What went, of all, and to each: Network.getStats(). */
  report() {
    const clients = this.links.filter((link) => link.stats.sends > 0).map((link) => ({ player: link.seat, ...link.stats }));
    const all = { ...NOTHING_SENT };
    for (const stats of clients) for (const key of Object.keys(NOTHING_SENT)) all[key] += stats[key];
    return { ms: this.ms, ...all, clients, fields: this.strips.map(({ name }, k) => ({ name, bytes: this.fieldBytes[k] })) };
  }
}

/** The client's, on the misc worker: what comes, into the ring; and its player's controls, to the host. */
export class NetReceiver {
  constructor({ views, seats, settings, spans, strips, memory, collect, logicWorkers }) {
    this.views = views;
    this.spans = spans;
    this.strips = strips;
    /** What create() made here, told to the host once every logic worker has said its own, and a frame is captured. */
    this.book = new SpawnBook(spans);
    this.makers = new Set();
    this.logicWorkers = logicWorkers;
    this.capture = views !== null ? bindCapture(memory.buffer, collect.logicPoseHeaderByte, collect.logicPoseBytes, collect.entities) : null;
    this.greeted = false;
    /** Packets that came before one they are to follow (EXTRA): { packet, arrival, after, number }. */
    this.early = [];
    this.channel = null;
    this.scene = 0;
    /** What found the ring full (logic0 stopped for a while), in its order. */
    this.waiting = [];
    this.heard = new PacketsHeard();
    /** What the host was told of them. */
    this.told = 0;
    this.seats = seats;
    this.controls = new ControlsSender(seats, settings.inputsPerSecond);
    this.view = new ViewTeller();
    this._ack = new DataView(new ArrayBuffer(ACK_BYTES));
    /** When the last packet came (netNow), and whether it is too long ago: the seats' SILENT. */
    this.newsAt = NaN;
    this.stats = { packets: 0, bytes: 0, units: 0, refused: 0 };
  }

  attach(channel, scene) {
    this.close();
    channel.binaryType = 'arraybuffer';
    this.channel = channel;
    this.scene = scene;
    this.heard = new PacketsHeard();
    this.told = 0;
    this.early.length = 0;
    this.greeted = false;
    this.controls.forget();
    this.view.forget();
    channel.onmessage = (e) => this._receive(e.data);
    channel.onclose = () => {
      if (this.channel === channel) this.channel = null;
    };
  }

  /** What a logic worker's spawns were given while create() ran. */
  takeSpawns({ made, worker, all }) {
    if (made !== null) this.book.take(made, worker);
    if (all) this.makers.add(worker);
  }

  /** It hears the channel, and this is what its create() made. The host sends nothing before: with no handler it would be lost. */
  _greet() {
    let hashes = new Float64Array(0);
    let fields = { blocks: new Uint32Array(0), chunks: new Uint32Array(0) };
    if (this.capture !== null) {
      const frame = Atomics.load(this.capture.sync, CAPTURE_SYNC.READY);
      if (frame <= 0 || this.makers.size < this.logicWorkers) return;
      const lives = this.capture.slots[captureSlotOf(frame)];
      hashes = this.book.blockHashes(this.spans, lives);
      fields = fieldHashes(this.strips, lives.active, hashes.length);
    }
    const ready = new Uint32Array(1 + hashes.length * 2 + fields.chunks.length);
    new Uint8Array(ready.buffer)[0] = STATE_PACKET.READY;
    ready.set(fields.blocks, 1 + hashes.length);
    ready.set(fields.chunks, 1 + hashes.length * 2);
    // One that is not known (NaN) is told as one that no block is, so it is cleared there.
    for (let block = 0; block < hashes.length; block++) ready[1 + block] = Number.isNaN(hashes[block]) ? 0xffffffff : hashes[block];
    this.channel.send(ready);
    this.greeted = true;
  }

  close() {
    if (this.channel !== null) this.channel.close();
    this.channel = null;
  }

  _receive(data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < HEARD_BYTES || data.byteLength > RING_BYTES / 4) {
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
    const type = view.getUint8(0);
    const waits = WAIT.includes(type);
    if (data.byteLength < STATE_HEADER_BYTES + (waits ? EXTRA_BYTES : 0) || !(FOR_LOGIC.includes(type) || KINDS.includes(type - STATE_PACKET.UNITS))) {
      this.stats.refused++;
      return;
    }
    const header = readStateHeader(view);
    const packet = new Uint8Array(data);
    this.stats.packets++;
    this.stats.bytes += packet.length;
    if (type >= STATE_PACKET.UNITS) this.stats.units += header.count;
    const arrival = netNow();
    this.newsAt = arrival;
    const after = waits ? view.getUint32(STATE_HEADER_BYTES, true) : 0;
    if (after > this.heard.all) {
      const { number } = header;
      let at = this.early.length;
      while (at > 0 && this.early[at - 1].number > number) at--;
      this.early.splice(at, 0, { packet, arrival, after, number });
    } else this._pass(packet, arrival);
    if (!this.heard.hear(header.number) || this.early.length === 0) return;
    this.early = this.early.filter((e) => {
      if (e.after > this.heard.all) return true;
      this._pass(e.packet, e.arrival);
      return false;
    });
  }

  /** To logic0, in this order. */
  _pass(packet, arrival) {
    if (this.views === null) return;
    if (this.waiting.length > 0 || !ringPut(this.views, packet, arrival)) this.waiting.push({ packet, arrival });
  }

  frame(now) {
    const { waiting } = this;
    let k = 0;
    while (k < waiting.length && ringPut(this.views, waiting[k].packet, waiting[k].arrival)) k++;
    if (k > 0) waiting.splice(0, k);
    const silent = this.views !== null && netNow() - this.newsAt > SILENT_MS ? 1 : 0;
    if (this.seats.ints[SEATS.SILENT] !== silent) Atomics.store(this.seats.ints, SEATS.SILENT, silent);
    if (this.channel === null || this.channel.readyState !== 'open') return;
    if (!this.greeted) this._greet();
    this.controls.frame(now, this.channel, this.scene);
    if (this.views !== null) this.view.frame(now, this.channel, this.scene);
    if (this.heard.all > this.told) this._tell();
  }

  /** logic0 says that its player's controls changed. */
  controlsChanged(now) {
    if (this.channel !== null && this.channel.readyState === 'open') this.controls.frame(now, this.channel, this.scene);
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

/** Of two lives' last two bytes, how much later the first is: under 0, before. */
const laterBy = (a, b) => ((a - b) << 16) >> 16;

/**
 * The client's, on logic0: the units there were on the host a moment ago, where each was. A unit appears and goes when the
 * client draws the moment it did there, but one whose place another takes meanwhile goes at once.
 */
export class NetPuppets {
  constructor({ settings, seats, world, exports, memory, views, spans, strips, predicted, bodySpans }, Transform, lives) {
    this.views = views;
    this.spans = spans;
    this.lives = lives;
    this.active = Transform.active;
    this.kernel = new ClientKernel(exports, views, Transform, {
      world, tolerance: settings.tolerance, maxSpeed: settings.maxSpeed, snap: settings.snapDistance, bodies: bodySpans.length > 0,
    });
    this.clock = new HostClock(settings.delayMs);
    this.met = () => Atomics.store(seats.ints, SEATS.CATCHING_UP, 0);
    const me = Atomics.load(seats.ints, SEATS.ME);
    this.ping = () => seats.floats[seats.at(me) + SEAT.PING];
    /** The units this page's player drives, which go by themselves here; null where no class does (isPredicted). */
    this.prediction = predicted.length > 0
      ? new Prediction({ classes: predicted, strips, seats, me, transform: Transform, kernel: this.kernel, state: views.state, snap: settings.snapDistance })
      : null;
    if (this.prediction !== null) {
      this.prediction.taken = (i) => this.fields.leave(i);
      driven.here = (i) => this.prediction.has(i);
    }
    this.memory = new DataView(memory.buffer);
    this.bytes = new Uint8Array(memory.buffer);
    this.spawns = new SpawnReader();
    this.fields = new FieldTaker(strips);
    /**
     * What is to come, in its order: { time, i, life, config, values }, config null for one that goes, i -1 for one that will
     * not come after all; and { time, i: -1, field }, a packet of fields.
     */
    this.coming = [];
    /** Those to appear, by their place; and of them, those that another logic worker sets up, which owns them. */
    this.births = new Map();
    this.settling = [];
    /** The packet that told of the unit that is, or is to be, at each place: older news is another's. */
    this.bornIn = new Uint32Array(Transform.active.length);
    this._number = 0;
    this._takes = (i) => this.active[i] === 1 && !this.births.has(i) && this._number >= this.bornIn[i] && !this._done?.has(i);
    /** Of the packet of fields at hand, this page's own units, which had it as it came. */
    this._done = null;
    this._waits = (i) => (this.births.has(i) && this._number >= this.bornIn[i] ? this.births.get(i).values : null);
    /** Of each place, the last life told, the one that lives here and the last that went; -1 none told (create()'s own). */
    this.told = new Int32Array(Transform.active.length).fill(-1);
    this.here = new Int32Array(Transform.active.length).fill(-1);
    this.went = new Int32Array(Transform.active.length).fill(-1);
    /** What a packet's units go on from: the time of this frame, null until one asks. */
    this._now = null;
    this._local = 0;
    this._take = (byte, length, arrival) => this._read(byte, length, arrival);
    for (let k = 0; k < spans.length; k += 2) views.synced.fill(1, spans[k], spans[k + 1]);
    this.stats = { units: 0, moved: 0, refused: 0, born: 0, gone: 0, prediction: this.prediction !== null ? this.prediction.stats : null };
  }

  /** At the start of logic0's frame, which began at `local` (netNow's clock). */
  frame(local) {
    this._local = local;
    this._now = null;
    ringTake(this.views, this.memory, this._take);
    const time = this.clock.draw(local);
    if (Number.isNaN(time)) return;
    const now = Math.round(time * TIMES_A_MS);
    if (this.settling.length > 0) this._settle();
    if (this.coming.length > 0) this._come(now);
    this.fields.frame(now);
    if (this.prediction !== null) this.prediction.frame(local, now);
    let moved = 0;
    for (let k = 0; k < this.spans.length; k += 2) moved += this.kernel.pose(this.spans[k], this.spans[k + 1], now);
    this.stats.moved = moved;
  }

  /** At the end of logic0's frame, after its ticks. */
  frameEnd(local) {
    if (this.prediction !== null) this.prediction.remember(local);
  }

  _read(byte, length, arrival) {
    const header = readStateHeader(new DataView(this.memory.buffer, byte, STATE_HEADER_BYTES));
    this.clock.hear(header.time / TIMES_A_MS, arrival);
    if (header.count === 0) return;
    try {
      if (header.type >= STATE_PACKET.UNITS) this._units(byte, length, header);
      else if (header.type === STATE_PACKET.NEW) this._new(this.bytes.slice(byte, byte + length), byte, header);
      else if (header.type === STATE_PACKET.FIELD) this._field(this.bytes.slice(byte + STATE_HEADER_BYTES + EXTRA_BYTES, byte + length), header);
      else if (header.type === STATE_PACKET.OWN) this._own(byte + STATE_HEADER_BYTES, header, arrival);
      else if (header.type === STATE_PACKET.MET) this.coming.push({ time: header.time, i: -1, field: null, met: true });
      else if (header.type === STATE_PACKET.GONE) this._gone(this.bytes.subarray(byte + STATE_HEADER_BYTES, byte + length), header);
      else this._clear(new Uint16Array(this.memory.buffer, byte + STATE_HEADER_BYTES, header.count), header);
    } catch (error) {
      this.stats.refused++;
      console.error(`WeedJS: a packet of the host's that cannot be read (${error.message}): is its page another version?`);
    }
  }

  _units(byte, length, header) {
    const kind = header.type - STATE_PACKET.UNITS;
    const from = byte + STATE_HEADER_BYTES + (kind === RECORD_YOUNG ? EXTRA_BYTES : 0);
    const taken = this.kernel.unpack(from, byte + length, header.first, header.count, kind, header.number, header.time, this._drawn());
    if (taken < 0) this.stats.refused++;
    else this.stats.units += taken;
  }

  /** What the last frame drew, or on the first send what this one will. */
  _drawn() {
    this._now ??= Math.round(this.clock.draw(this._local) * TIMES_A_MS);
    return this._now;
  }

  /** Cells of a field: a smooth one's are on their way at once, any other's are there when their moment comes. */
  _field(bytes, { first: strip, count: runs, number, time }) {
    this._number = number;
    const { prediction } = this;
    // This page's own units are not a moment behind.
    const done = prediction !== null && prediction.own.size > 0
      ? this.fields.takeOwn(strip, bytes, runs, (i) => prediction.has(i), (i, s, value) => prediction.isNews(i, s, value, time))
      : null;
    this._done = done;
    if (this.fields.isSmooth(strip)) this.fields.take(strip, bytes, runs, this._takes, this._drawn(), time, this._waits);
    else this.coming.push({ time, i: -1, field: { strip, bytes, runs, number, done } });
  }

  /** Where this page's own units were on the host. */
  _own(byte, { count, number, time }, arrival) {
    const { memory, prediction } = this;
    if (prediction === null || !prediction.time(number, time, memory.getUint32(byte, true), memory.getInt32(byte + 4, true), arrival, this.ping())) return;
    for (let k = 0; k < count; k++) {
      const at = byte + OWN_HEAD_BYTES + k * OWN_UNIT_BYTES;
      prediction.was(memory.getUint32(at, true), memory.getFloat32(at + 4, true), memory.getFloat32(at + 8, true), memory.getFloat32(at + 12, true));
    }
  }

  /** New units: where each is goes on its path at once, and it appears when its moment comes. */
  _new(packet, byte, { first, count, number, time }) {
    const second = STATE_HEADER_BYTES + new DataView(packet.buffer).getUint32(STATE_HEADER_BYTES, true);
    this.spawns.open(packet, second);
    let at = STATE_HEADER_BYTES + EXTRA_BYTES;
    let i = first;
    for (let k = 0; k < count; k++) {
      let jump = packet[at++];
      if (jump === 255) {
        jump = packet[at] | (packet[at + 1] << 8) | (packet[at + 2] << 16);
        at += 3;
      }
      at += YOUNG_BYTES;
      i += jump;
      if (at > second || !this._isSynced(i)) throw new RangeError('no such unit');
      const { life, config } = this.spawns.next();
      const values = this.fields.readUnit(this.spawns.reader, i);
      // An old one, that came after the next.
      if (this.told[i] >= 0 && laterBy(life, this.told[i]) <= 0) continue;
      this.told[i] = life;
      this._leave(i);
      this.kernel.another(i);
      this.bornIn[i] = number;
      const birth = { time, i, life, config, values, frames: SETTLING_FRAMES };
      this.births.set(i, birth);
      this.coming.push(birth);
    }
    if (this.kernel.unpack(byte + STATE_HEADER_BYTES + EXTRA_BYTES, byte + second, first, count, RECORD_YOUNG, number, time, this._drawn()) < 0) this.stats.refused++;
  }

  _isSynced(i) {
    return i < this.views.synced.length && this.views.synced[i] === 1;
  }

  _gone(data, { first, count, time }) {
    let at = 0;
    let i = first;
    for (let k = 0; k < count; k++) {
      let jump = data[at++];
      if (jump === 255) {
        jump = data[at] | (data[at + 1] << 8) | (data[at + 2] << 16);
        at += 3;
      }
      i += jump;
      const life = data[at] | (data[at + 1] << 8);
      at += 2;
      if (at > data.length || !this._isSynced(i)) throw new RangeError('no such unit');
      this.coming.push({ time, i, life, config: null, values: null });
    }
  }

  /** Blocks of places where create() made here what is not on the host: whatever is there and it told nothing of goes. */
  _clear(blocks, { number }) {
    for (const block of blocks) {
      for (let i = block * BLOCK_UNITS; i < (block + 1) * BLOCK_UNITS; i++) {
        if (this._isSynced(i) && this.kernel.newest(i) <= number && this.told[i] < 0) this._leave(i);
      }
    }
  }

  /** Whoever is at `i` goes now, or does not come. */
  _leave(i) {
    const birth = this.births.get(i);
    if (birth !== undefined) {
      birth.i = -1;
      this.births.delete(i);
    }
    this._end(i);
  }

  /** The one at `i` ends, set up yet or not. Whether there was one. */
  _end(i) {
    const there = this.active[i] === 1 || this.here[i] >= 0;
    if (there) this.lives.despawn(i);
    this.here[i] = -1;
    return there;
  }

  /** Its onSpawned has run on the worker that owns it: then its fields, which it was told of meanwhile too. */
  _settle() {
    this.settling = this.settling.filter((birth) => {
      if (this.births.get(birth.i) !== birth) return false;
      const done = this.active[birth.i] === 1;
      if (done) this.fields.writeUnit(birth.values);
      if (!done && --birth.frames > 0) return true;
      this.births.delete(birth.i);
      return false;
    });
  }

  /** Those whose moment is here. */
  _come(now) {
    const { coming } = this;
    let left = 0;
    for (let k = 0; k < coming.length; k++) {
      const one = coming[k];
      if (one.time > now) {
        coming[left++] = one;
        continue;
      }
      if (one.i < 0) {
        if (one.field) this._takeField(one.field, now);
        else if (one.met) this.met();
        continue;
      }
      const { i, life, config, values } = one;
      if (config !== null) {
        if (this.went[i] >= 0 && laterBy(life, this.went[i]) <= 0) { // it is over already
          this.births.delete(i);
          continue;
        }
        this.here[i] = life;
        this.lives.spawn(i, config);
        this.stats.born++;
        if (this.active[i] === 1) {
          this.births.delete(i);
          this.fields.writeUnit(values);
        } else this.settling.push(one);
        continue;
      }
      if (this.went[i] < 0 || laterBy(life, this.went[i]) > 0) this.went[i] = life;
      // The one that lives here may be a later one.
      if ((this.here[i] < 0 || laterBy(life, this.here[i]) >= 0) && this._end(i)) this.stats.gone++;
    }
    coming.length = left;
  }

  _takeField({ strip, bytes, runs, number, done }, now) {
    this._number = number;
    this._done = done;
    try {
      this.fields.take(strip, bytes, runs, this._takes, now, now, this._waits);
    } catch (error) {
      this.stats.refused++;
      console.error(`WeedJS: a packet of fields that cannot be read (${error.message}): is the host's page another version?`);
    }
  }
}
