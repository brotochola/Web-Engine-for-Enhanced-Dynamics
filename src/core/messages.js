// Messages.js — a game's messages to its entities (DX-MESSAGES). The receiver's class is the address:
//   MySoldier.sendFast(numbers, i)  numbers through the inbox ring of the logic worker that runs i (messageRing.js):
//                                   nothing made to send or deliver
//   MySoldier.send(data, i)         anything, structured-cloned, through a MessagePort to that worker (a target on the
//                                   sender's own worker gets a structuredClone queued here)
// Both arrive as onMessage(data) on the logic worker that runs the target (its pinned worker, else target % workers),
// in its next frame, before its tick, and are dropped when the target despawned since they were sent (its spawn
// generation, stamped by the sender). The engine's own records ride the inboxes under a kind of their own (a tween's
// end, delivered as onTweenEnd(slot)).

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

/** sendFast's one number on its way into the ring. */
const ONE = new Float64Array(1);
/** A tween end's one number: its slot. */
const TWEEN_END = new Float64Array(1);
/** The envelope of a send(): { msg, target, gen, data }. Its own name, read only where a worker reads its send ports. */
export const SEND_ENVELOPE = 'weedSend';
/** Debug: a logic worker warns once when more send() messages than this wait for its frames. */
const SEND_QUEUE_WARN = 10000;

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
  static _warnedUnbound = false;
  static _warnedNoPort = false;
  static _warnedQueue = false;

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
  }

  static _unbindInboxes() {
    this.inboxI32 = [];
    this.inboxF64 = [];
    this.spawnGen = new Uint16Array(0);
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

  /** A despawn: messages already sent to this slot will not reach its next occupant. */
  static bumpGeneration(index) {
    const gen = this.spawnGen;
    if (index < gen.length) gen[index]++;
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
    const gen = target < this.spawnGen.length ? this.spawnGen[target] : 0;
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
    const gen = target < this.spawnGen.length ? this.spawnGen[target] : 0;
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
