// Messages.js — entity-to-entity messages over per-logic-worker SAB inboxes.
// this.sendTo(other, 'hit', a, b, c, d) → other.onMessage('hit', from, a, b, c, d)
// on the logic worker that owns the target (its pinned worker, else target %
// workers), next frame,
// before tick. Names are the scene's `static messages`, so every realm maps a
// name to the same id. Numbers only: no allocation to send or deliver.
// The engine's own records ride the same inboxes under a kind of their own (a
// tween's end, delivered as onTweenEnd(slot)). A record is [name id, from, a, b,
// c, d] (messageRing.js holds records of any length).

import {
  createMessageInbox,
  createMessageViews,
  pushMessage,
  MESSAGE_HDR_NUMBERS,
  MESSAGE_HDR_OVERFLOW,
  MESSAGE_KIND_NUMBERS,
  MESSAGE_KIND_TWEEN_END,
} from '../util/messageRing.js';

/** A message's numbers on their way into the ring: name id, from, a, b, c, d. */
const RECORD = new Float64Array(6);
/** A tween end's one number: its slot. */
const TWEEN_END = new Float64Array(1);
/** Name ids a scene may declare. */
const MAX_NAMES = 0xffff;

export class Messages {
  /** Int32 / Float64 views of each logic worker's inbox. */
  static inboxI32 = [];
  static inboxF64 = [];
  /** id → name (the scene's static messages). */
  static names = [];
  static nameToId = new Map();
  /** Per-entity spawn generation (Uint16); bumped on every despawn. */
  static spawnGen = new Uint16Array(0);
  /** The consumer's arrays, one per record length (drainMessages): this realm's. */
  static views = createMessageViews();
  /** GameObject.forceProcessOnLogicWorker (Int16, −1 = not pinned), set with it. */
  static pins = null;
  static _warnedUnbound = false;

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
   * @param {{ inboxes: SharedArrayBuffer[], spawnGen: SharedArrayBuffer } | null} buffers
   * @param {string[]} names
   */
  static bind(buffers, names) {
    this.unbind();
    if (!buffers) return;
    for (const sab of buffers.inboxes) {
      this.inboxI32.push(new Int32Array(sab));
      this.inboxF64.push(new Float64Array(sab));
    }
    this.spawnGen = new Uint16Array(buffers.spawnGen);
    const list = names || [];
    if (list.length > MAX_NAMES) {
      throw new Error(`WeedJS: a scene declares at most ${MAX_NAMES} static messages (${list.length} here).`);
    }
    for (let i = 0; i < list.length; i++) {
      this.names.push(list[i]);
      this.nameToId.set(list[i], i);
    }
  }

  static unbind() {
    this.inboxI32 = [];
    this.inboxF64 = [];
    this.names = [];
    this.nameToId = new Map();
    this.spawnGen = new Uint16Array(0);
    this.views = createMessageViews();
    this._warnedUnbound = false;
  }

  static get enabled() {
    return this.inboxI32.length > 0;
  }

  /** A despawn: messages already sent to this slot will not reach its next occupant. */
  static bumpGeneration(index) {
    const gen = this.spawnGen;
    if (index < gen.length) gen[index]++;
  }

  /**
   * @param {number} target - entity index
   * @param {string} name - one of the scene's static messages
   * @param {number} from - sender entity index, -1 for the scene
   * @returns {boolean} false when not delivered (no listener in the scene, inbox full)
   */
  static send(target, name, from, a, b, c, d) {
    if (this.inboxI32.length === 0) {
      if (!this._warnedUnbound) {
        this._warnedUnbound = true;
        console.warn(
          `WeedJS: message '${name}' was not sent: no entity type in this scene defines onMessage.`
        );
      }
      return false;
    }
    const record = RECORD;
    record[0] = this.idOf(name);
    record[1] = from;
    record[2] = +a || 0;
    record[3] = +b || 0;
    record[4] = +c || 0;
    record[5] = +d || 0;
    return this._push(target, MESSAGE_KIND_NUMBERS, record, 6);
  }

  /** Id of a declared name; throws (with the fix) for one the scene does not list. */
  static idOf(name) {
    const id = this.nameToId.get(name);
    if (id !== undefined) return id;
    throw new Error(
      `WeedJS: message '${name}' is not declared. Add it to the scene's static messages = [${this.names
        .map((n) => `'${n}'`)
        .join(', ')}${this.names.length ? ', ' : ''}'${name}'].`
    );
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
    // A pinned entity's onMessage runs on its worker, as its tick does.
    const pins = this.pins;
    const pin = pins !== null && target < pins.length ? pins[target] : -1;
    const w = pin >= 0 ? pin : target % this.inboxI32.length;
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
