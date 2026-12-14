// Messages.js — a game's messages to its entities (DX-MESSAGES). The receiver's class is the address:
//   MySoldier.sendFast(numbers, i)  numbers through the inbox ring of the logic worker that runs i (messageRing.js):
//                                   nothing made to send or deliver
//   MySoldier.send(data, i)         anything, structured-cloned, through a MessagePort to that worker (a target on the
//                                   sender's own worker gets a structuredClone queued here)
// Both arrive as onMessage(data) on the logic worker that runs the target (its pinned worker, else target % workers),
// in its next frame, before its tick, and are dropped when the target despawned since they were sent (its spawn
// generation, stamped by the sender). The engine's own records ride the inboxes under a kind of their own (a tween's
// end, delivered as onTweenEnd(slot)).
//
// N-507: a message to an entity whose spawn is not set up yet (the page's spawn, a custom worker's, one pinned to
// another logic worker) waits for it. Each index's generation tells its slot's state by its value mod 4:
//   0 free   1 reserved (taken from the pool, not set up yet)   2 live (set up: Transform.active)
//   3 called off (despawned while reserved: callOffSpawn; the logic worker that was to set it up frees it)
// reserveGeneration (the thread that takes the index), activateGeneration (the logic worker that sets it up, after
// Transform.active) and releaseGeneration (a despawn, a spawn undone) move it to the next value of the state, so a stamp
// names one life of its slot. A sender stamps a reserved target with MESSAGE_STAMP_PENDING on top of its generation: no
// generation equals it, so the receiver's usual test (active and the same generation) sends it down its own road, which
// delivers it once the target is active, holds it until then (at most MESSAGE_HOLD_FRAMES of the receiver's frames) and
// drops it when the life it was sent to ended (logicWorker.js, _pendingFate).

import {
  createMessageInbox,
  createMessageViews,
  pushMessage,
  MESSAGE_HDR_NUMBERS,
  MESSAGE_HDR_OVERFLOW,
  MESSAGE_KIND_NUMBER,
  MESSAGE_KIND_NUMBERS,
  MESSAGE_KIND_TWEEN_END,
  MESSAGE_MAX_NUMBERS,
} from '../util/messageRing.js';
import { devChecksOn } from './debug/devChecks.js';
import { onSceneReset } from '../util/sceneReset.js';

/** sendFast's one number on its way into the ring. */
const ONE = new Float64Array(1);
/** A tween end's one number: its slot. */
const TWEEN_END = new Float64Array(1);
/** The envelope of a send(): { msg, target, gen, data }. Its own name, read only where a worker reads its send ports. */
export const SEND_ENVELOPE = 'weedSend';
/** Debug: a logic worker warns once when more send() messages than this wait for its frames. */
const SEND_QUEUE_WARN = 10000;
/**
 * N-507: on a message's stamp, its target was reserved and not set up when it was sent (the generation is the low 16
 * bits). Above every Uint16 generation, so the receiver's "same generation" test never passes for it.
 */
export const MESSAGE_STAMP_PENDING = 0x10000;
/**
 * N-507: the receiver's frames a message waits for its target to become active before it is dropped (a spawn sets up
 * the frame after the index was taken, two at most; one that never does is a spawn lost on its way).
 */
export const MESSAGE_HOLD_FRAMES = 60;

/**
 * N-507: what the sender stamps: the target's generation, with MESSAGE_STAMP_PENDING when it is not set up (odd: reserved,
 * or called off, whose messages go when its slot is freed).
 */
function stampOf(gen) {
  return gen | ((gen & 1) << 16);
}

/** What sendFast was given, when it is not numbers. */
function notNumbers(numbers) {
  const what =
    numbers === null ? 'null' : ArrayBuffer.isView(numbers) ? numbers.constructor.name : typeof numbers;
  return new TypeError(
    `WeedJS: sendFast takes a number, a numeric typed array or an array of numbers (got ${what}). Send anything else ` +
      'with send(data, i).'
  );
}

/** The count of numbers in what sendFast was given (a typed array or an array); throws for anything else. */
function numbersLength(numbers) {
  let length;
  if (numbers instanceof Float64Array) {
    length = numbers.length;
  } else if (Array.isArray(numbers)) {
    length = numbers.length;
    for (let k = 0; k < length; k++) if (typeof numbers[k] !== 'number') throw notNumbers(numbers[k]);
  } else if (
    ArrayBuffer.isView(numbers) &&
    !(numbers instanceof DataView) &&
    !(numbers instanceof BigInt64Array) &&
    !(numbers instanceof BigUint64Array)
  ) {
    length = numbers.length;
  } else {
    throw notNumbers(numbers);
  }
  if (length > MESSAGE_MAX_NUMBERS) {
    throw new RangeError(
      `WeedJS: sendFast carries up to ${MESSAGE_MAX_NUMBERS} numbers a message (${length} given). Split it, or send ` +
        'the data with send(data, i).'
    );
  }
  return length;
}

export class Messages {
  /** Int32 / Float64 views of each logic worker's inbox. */
  static inboxI32 = [];
  static inboxF64 = [];
  /** Per-entity spawn generation (Uint16); bumped on every despawn. */
  static spawnGen = new Uint16Array(0);
  /** Per entity, the generation of the spawn this logic worker last handed to another one; empty until its first. */
  static handedOff = new Uint16Array(0);
  /** The consumer's arrays, one per record length (drainMessages): this realm's. */
  static views = createMessageViews();
  /** GameObject.forceProcessOnLogicWorker (Int16, −1 = not pinned), set with it. */
  static pins = null;
  /** Some entity type of the scene defines onMessage: without one, send and sendFast deliver nothing. */
  static listeners = false;
  /** send(): this realm's port to each logic worker, null for its own (the page has one to each). */
  static ports = [];
  /** The ports this logic worker hears send() on (the page's and the other logic workers'). */
  static heard = [];
  /** This realm's logic worker index, -1 on any other thread. */
  static self = -1;
  /** send() envelopes waiting for this logic worker's next frame. */
  static queue = [];
  /**
   * N-507: this logic worker's hold, the messages stamped while their target was reserved, kept until it is active (at
   * most MESSAGE_HOLD_FRAMES of its frames; logicWorker.js runs it). sendFast's records in a ring of its own, as large
   * as the inbox and made on the first one held (makeHold), with heldFastCount records in it; send's envelopes in
   * heldSends with the frames each waited. Per target, how many of each kind are held: a new message for that target
   * waits behind them. heldAgain: the targets one release held again, whose later records wait too.
   */
  static heldI32 = new Int32Array(0);
  static heldF64 = new Float64Array(0);
  static heldFastCount = 0;
  static heldFastByTarget = new Map();
  static heldSends = [];
  static heldSendFrames = [];
  static heldSendByTarget = new Map();
  static heldAgain = new Set();
  static _warnedUnbound = false;
  static _warnedNoPort = false;
  static _warnedQueue = false;
  static _warnedHoldFull = false;
  static _warnedHoldExpired = false;

  /**
   * Scene side: one inbox per logic worker, plus the generation column.
   * @param {number} numbers - logic.messageInboxNumbers: the numbers each inbox holds between two frames
   */
  static createBuffers(logicWorkerCount, numbers, entityCount) {
    const inboxes = [];
    for (let w = 0; w < logicWorkerCount; w++) inboxes.push(createMessageInbox(numbers));
    return { inboxes, spawnGen: new SharedArrayBuffer(Math.max(2, (entityCount | 0) * 2)) };
  }

  /**
   * Scene side: the MessagePorts send() travels on. `page[w]` is the page's port to logic worker w; `logic[w]` is what
   * worker w gets in its init: `page`, the other end of the page's, `peers[v]`, its port to worker v (null for v = w),
   * and `customs`, the ports it hears the custom worker copies on. `custom[c]` is copy c's port to each logic worker
   * (DX-CUSTOMWORKER: a copy sends to entities as the page does).
   * @param {number} logicWorkerCount
   * @param {number} [customCopies] - the scene's custom worker copies, every class's
   * @returns {{ page: MessagePort[], logic: { page: MessagePort, peers: (MessagePort|null)[], customs: MessagePort[] }[],
   *   custom: MessagePort[][] }}
   */
  static createPorts(logicWorkerCount, customCopies = 0) {
    const page = [];
    const logic = [];
    const custom = [];
    for (let w = 0; w < logicWorkerCount; w++) {
      const channel = new MessageChannel();
      page.push(channel.port1);
      logic.push({ page: channel.port2, peers: new Array(logicWorkerCount).fill(null), customs: [] });
    }
    for (let c = 0; c < customCopies; c++) {
      const toLogic = [];
      for (let w = 0; w < logicWorkerCount; w++) {
        const channel = new MessageChannel();
        toLogic.push(channel.port1);
        logic[w].customs.push(channel.port2);
      }
      custom.push(toLogic);
    }
    for (let a = 0; a < logicWorkerCount; a++) {
      for (let b = a + 1; b < logicWorkerCount; b++) {
        const channel = new MessageChannel();
        logic[a].peers[b] = channel.port1;
        logic[b].peers[a] = channel.port2;
      }
    }
    return { page, logic, custom };
  }

  /**
   * The inboxes (the ports are bindPorts').
   * @param {{ inboxes: SharedArrayBuffer[], spawnGen: SharedArrayBuffer } | null} buffers
   * @param {boolean} listeners - some entity type defines onMessage
   */
  static bind(buffers, listeners) {
    this._unbindInboxes();
    if (!buffers) return;
    for (const sab of buffers.inboxes) {
      this.inboxI32.push(new Int32Array(sab));
      this.inboxF64.push(new Float64Array(sab));
    }
    this.spawnGen = new Uint16Array(buffers.spawnGen);
    this.listeners = listeners === true;
  }

  /**
   * send()'s ports. The page or a custom worker copy: its port to each logic worker (`self` -1). Logic worker `self`:
   * its { page, peers, customs } from createPorts; it sends through `peers` and queues what arrives on any of them.
   * @param {MessagePort[] | { page: MessagePort, peers: (MessagePort|null)[], customs?: MessagePort[] } | null} ports
   * @param {number} self
   */
  static bindPorts(ports, self) {
    this._closePorts();
    this.self = self | 0;
    if (!ports) return;
    if (this.self < 0) {
      this.ports = ports.slice();
      return;
    }
    this.ports = ports.peers.slice();
    const arrived = (e) => this._arrived(e.data);
    for (const port of [ports.page, ...ports.peers, ...(ports.customs || [])]) {
      if (!port) continue;
      port.onmessage = arrived;
      this.heard.push(port);
    }
  }

  static unbind() {
    this._unbindInboxes();
    this._closePorts();
    this.self = -1;
    this.queue = [];
    this._warnedNoPort = false;
    this._warnedQueue = false;
    this.heldI32 = new Int32Array(0);
    this.heldF64 = new Float64Array(0);
    this.heldFastCount = 0;
    this.heldFastByTarget = new Map();
    this.heldSends = [];
    this.heldSendFrames = [];
    this.heldSendByTarget = new Map();
    this.heldAgain = new Set();
    this._warnedHoldFull = false;
    this._warnedHoldExpired = false;
  }

  /** N-507: the hold's ring for sendFast records, as large as logic worker `w`'s inbox (made on the first one held). */
  static makeHold(w) {
    const sab = createMessageInbox(this.inboxI32[w][MESSAGE_HDR_NUMBERS]);
    this.heldI32 = new Int32Array(sab);
    this.heldF64 = new Float64Array(sab);
  }

  static _unbindInboxes() {
    this.inboxI32 = [];
    this.inboxF64 = [];
    this.spawnGen = new Uint16Array(0);
    this.handedOff = new Uint16Array(0);
    this.views = createMessageViews();
    this.listeners = false;
    this._warnedUnbound = false;
  }

  static _closePorts() {
    for (const port of this.ports) if (port) port.close();
    for (const port of this.heard) port.close();
    this.ports = [];
    this.heard = [];
  }

  static get enabled() {
    return this.inboxI32.length > 0;
  }

  /**
   * N-507: entity `index` was taken from its pool (the page's spawn, a custom worker's, a logic worker's): its generation
   * moves to the next reserved value (1 mod 4), a new life. The thread that took it calls this before the index leaves it.
   */
  static reserveGeneration(index) {
    const gen = this.spawnGen;
    if (index < gen.length) {
      const g = gen[index];
      gen[index] = (g & 3) === 0 ? g + 1 : (g | 3) + 2;
    }
  }

  /**
   * N-507: entity `index` is set up (Transform.active was just written): reserved becomes live (2 mod 4), the same life.
   * From free (an index placed without a reservation: a hot restore) it moves to the next life's live value.
   * @returns {boolean} false: another thread called the spawn off just before. It is live now, and the caller despawns it
   */
  static activateGeneration(index) {
    const gen = this.spawnGen;
    if (index >= gen.length) return true;
    const g = gen[index];
    const state = g & 3;
    if (state === 1 && Atomics.compareExchange(gen, index, g, g + 1) === g) return true;
    if (state === 0) gen[index] = g + 2;
    else if (state !== 2) gen[index] = (g & ~3) + 2;
    return state === 0 || state === 2;
  }

  /**
   * A despawn of entity `index` before its setup (the two go by different roads): its spawn is called off. The logic
   * worker that was to set it up finds it so, and frees the slot.
   * @returns {boolean} false when it is not reserved: free, or set up since
   */
  static callOffSpawn(index) {
    const gen = this.spawnGen;
    if (index >= gen.length) return false;
    const g = gen[index];
    return (g & 3) === 1 && Atomics.compareExchange(gen, index, g, g + 2) === g;
  }

  /**
   * This logic worker is about to hand entity `index`'s spawn to the one it is pinned to: until it is set up there, a
   * despawn of it here calls it off (callOffHandedOff).
   */
  static noteHandedOff(index) {
    const gen = this.spawnGen;
    if (this.handedOff.length !== gen.length) this.handedOff = new Uint16Array(gen.length);
    if (index < gen.length) this.handedOff[index] = gen[index];
  }

  /**
   * callOffSpawn for a despawn by a logic worker's own code, which names an index and no life: only of a spawn this
   * worker handed off. Any other spawn under way in that slot is the next entity's, and the despawn is a second one of
   * the last (two entities that kill the same one in a frame).
   */
  static callOffHandedOff(index) {
    return index < this.handedOff.length && this.handedOff[index] === this.spawnGen[index] && this.callOffSpawn(index);
  }

  /** Entity `index`'s spawn was called off before its setup (callOffSpawn). */
  static isCalledOff(index) {
    const gen = this.spawnGen;
    return index < gen.length && (gen[index] & 3) === 3;
  }

  /** What a despawn sent to logic0 carries: entity `index`'s generation now, -1 where none are kept. */
  static generationOf(index) {
    const gen = this.spawnGen;
    return index < gen.length ? gen[index] : -1;
  }

  /** A copy of the generations of entities start to end - 1, for a despawnAll sent to logic0 (empty where none are kept). */
  static generationsOf(start, end) {
    return this.spawnGen.slice(start, end);
  }

  /** The life of entity `index` that had generation `gen` (generationOf) ended since. */
  static lifeOver(index, gen) {
    if (!(gen >= 0)) return false;
    const now = this.spawnGen[index];
    return now !== gen && !((gen & 3) === 1 && now === gen + 1);
  }

  /**
   * A despawn, or a spawn undone: the generation moves to the next free value (0 mod 4), so messages already sent to this
   * slot reach neither it nor its next occupant.
   */
  static releaseGeneration(index) {
    const gen = this.spawnGen;
    if (index < gen.length) gen[index] = (gen[index] | 3) + 1;
  }

  /** N-507: entity `index` is taken from its pool and not set up yet (a message to it waits for it). */
  static isReserved(index) {
    const gen = this.spawnGen;
    return index < gen.length && (gen[index] & 3) === 1;
  }

  /** The logic worker that runs entity `target`: a pinned entity's onMessage runs on its worker, as its tick does. */
  static workerOf(target) {
    const pins = this.pins;
    const pin = pins !== null && target < pins.length ? pins[target] : -1;
    return pin >= 0 ? pin : target % this.inboxI32.length;
  }

  /**
   * sendFast: `numbers` (a number, a numeric typed array or an array of numbers, up to MESSAGE_MAX_NUMBERS) to entity
   * `target`'s inbox. Throws for anything else.
   * @returns {boolean} false when not sent (no type defines onMessage, or the inbox is full)
   */
  static sendFast(target, numbers) {
    if (!this.listeners) return this._noListener();
    if (typeof numbers === 'number') {
      ONE[0] = numbers;
      return this._push(target, MESSAGE_KIND_NUMBER, ONE, 1);
    }
    return this._push(target, MESSAGE_KIND_NUMBERS, numbers, numbersLength(numbers));
  }

  /**
   * send: `data` (anything structured-cloneable) to entity `target`, through the port to its logic worker, or queued
   * here as a copy when this logic worker runs it.
   * @returns {boolean} false when not sent (no type defines onMessage, or this thread has no way to that worker)
   */
  static send(target, data) {
    if (!this.listeners) return this._noListener();
    const w = this.workerOf(target);
    const gen = target < this.spawnGen.length ? stampOf(this.spawnGen[target]) : 0;
    if (w === this.self) {
      this._arrived({ msg: SEND_ENVELOPE, target, gen, data: structuredClone(data) });
      return true;
    }
    const port = w < this.ports.length ? this.ports[w] : null;
    if (!port) {
      if (!this._warnedNoPort) {
        this._warnedNoPort = true;
        console.warn(
          'WeedJS: send(data, i) to an entity works from the page, the logic workers and the custom workers; nothing ' +
            'was sent.',
        );
      }
      return false;
    }
    port.postMessage({ msg: SEND_ENVELOPE, target, gen, data });
    return true;
  }

  /** A send() for this logic worker: queued until its next frame delivers it. */
  static _arrived(envelope) {
    if (envelope === null || typeof envelope !== 'object' || envelope.msg !== SEND_ENVELOPE) return;
    const queue = this.queue;
    queue.push(envelope);
    if (queue.length > SEND_QUEUE_WARN && !this._warnedQueue && devChecksOn()) {
      this._warnedQueue = true;
      console.warn(
        `WeedJS: ${queue.length} messages from send() wait for logic${this.self}'s next frame (the game is paused, or ` +
          'they come faster than frames). send is for occasional messages: numbers sent often go by sendFast, data ' +
          'every frame in a SharedResource.'
      );
    }
  }

  static _noListener() {
    if (!this._warnedUnbound) {
      this._warnedUnbound = true;
      console.warn('WeedJS: a message was not sent: no entity type in this scene defines onMessage.');
    }
    return false;
  }

  /**
   * DX-TWEENEND: tween `slot` of entity `target` ended. An engine record on the target's inbox (a kind of its own), so
   * its worker runs onTweenEnd(slot) whether or not any type defines onMessage.
   */
  static sendTweenEnd(target, slot) {
    if (this.inboxI32.length === 0) return false;
    TWEEN_END[0] = slot;
    return this._push(target, MESSAGE_KIND_TWEEN_END, TWEEN_END, 1);
  }

  /** One record of `length` numbers from `src` into the inbox of the worker that runs `target`. */
  static _push(target, kind, src, length) {
    const w = this.workerOf(target);
    const i32 = this.inboxI32[w];
    const gen = target < this.spawnGen.length ? stampOf(this.spawnGen[target]) : 0;
    if (pushMessage(i32, this.inboxF64[w], target, gen, kind, src, length)) return true;
    if (Atomics.add(i32, MESSAGE_HDR_OVERFLOW, 1) === 0) {
      console.warn(
        `WeedJS: logic${w}'s message inbox is full (logic.messageInboxNumbers = ${i32[MESSAGE_HDR_NUMBERS]}); messages ` +
          'are dropped until it drains. Raise logic.messageInboxNumbers or send fewer per frame.'
      );
    }
    return false;
  }
}

onSceneReset(() => {
  Messages.pins = null;
  Messages.unbind();
});
