// netSpawns.js: the lives of the synced entities. What a spawn was given (Tank.spawn({ player, x, y })) goes with the entity, so
// its onSpawned reads the same on every page; whoever comes late is told the spawns of those alive now.
//
// Each logic worker writes down the spawns it sets up (SpawnRecorder), and its frame's go to the misc worker, which keeps
// them while the entity lives (SpawnBook): the host's, to tell its clients; a client's, of what create() made there. That is
// the same on both pages when nothing in it is random but the engine's rng, so the client says a hash of each block of
// places and only the blocks that differ are told.

import { warnOnce } from '../../util/dxWarn.js';
import { capturedLife } from '../../util/logicCapture.js';
import { MessageReader, MessageWriter } from './messageCodec.js';
import { BLOCK_UNITS } from './statePacket.js';

/** Before each spawn's values: its place, its life, x, y, cos and sin where it began, its shape, the bytes of its values. */
const RECORD_BYTES = 32;

// --- A logic worker's: what its spawns were given ---

/**
 * A config's keys, in their order, are its shape: nearly every spawn of a class has the last one's, and then only its
 * values are written.
 */
export class SpawnRecorder {
  constructor() {
    this.writer = new MessageWriter(4096);
    /** Every shape seen: its keys; and those the misc worker has not heard of. @type {string[][]} */
    this.shapes = [];
    this.newShapes = [];
    /** @type {Map<Function, number[]>} the shapes of each class, the last one first */
    this._ofClass = new Map();
    this._ids = new Map();
  }

  /** Entity `i` is alive, spawned with `config`: in this thread's spawn, after its onSpawned. */
  record(EntityClass, config, i, transform) {
    const { writer } = this;
    const at = writer.length;
    writer.need(RECORD_BYTES);
    writer.length = at + RECORD_BYTES;
    const shape = this._shapeOf(EntityClass, config);
    const keys = this.shapes[shape];
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      const from = writer.length;
      try {
        writer.value(config[key]);
      } catch (error) {
        writer.length = from;
        writer.value(undefined);
        warnOnce(EntityClass.name, `spawn-${key}`, `${EntityClass.name}.spawn({ ${key} }): on the other pages it is undefined (${error.message})`);
      }
    }
    const { view } = writer;
    view.setUint32(at, i, true);
    view.setInt32(at + 4, transform.life[i], true);
    view.setFloat32(at + 8, transform.x[i], true);
    view.setFloat32(at + 12, transform.y[i], true);
    view.setFloat32(at + 16, transform.rotC[i], true);
    view.setFloat32(at + 20, transform.rotS[i], true);
    view.setUint32(at + 24, shape, true);
    view.setUint32(at + 28, writer.length - at - RECORD_BYTES, true);
  }

  /** What was written since the last time, for SpawnBook.take, or null. Its bytes are the taker's. */
  flush() {
    if (this.writer.length === 0) return null;
    const bytes = this.writer.written().slice();
    this.writer.length = 0;
    const shapes = this.newShapes;
    this.newShapes = [];
    return { bytes, shapes };
  }

  _shapeOf(EntityClass, config) {
    let known = this._ofClass.get(EntityClass);
    if (known === undefined) this._ofClass.set(EntityClass, (known = []));
    for (let k = 0; k < known.length; k++) {
      if (!hasKeys(config, this.shapes[known[k]])) continue;
      const id = known[k];
      if (k > 0) {
        known[k] = known[k - 1];
        known[k - 1] = id;
      }
      return id;
    }
    const keys = Object.keys(config).filter(travels);
    const name = keys.join('\n');
    let id = this._ids.get(name);
    if (id === undefined) {
      id = this.shapes.push(keys) - 1;
      this._ids.set(name, id);
      this.newShapes.push(keys);
    }
    known.unshift(id);
    return id;
  }
}

/** The engine's own keys (_saveRestore) are this page's. */
const travels = (key) => key[0] !== '_';

/** Whether `config`'s own keys are these, in this order. */
function hasKeys(config, keys) {
  let k = 0;
  for (const key in config) {
    if (key !== keys[k]) {
      if (!travels(key) || !Object.hasOwn(config, key)) continue;
      return false;
    }
    k++;
  }
  return k === keys.length;
}

// --- The misc worker's: the spawns of those alive ---

function hashBytes(hash, data, from, to) {
  for (let i = from; i < to; i++) hash = Math.imul(hash ^ data[i], 16777619);
  return hash;
}

export class SpawnBook {
  /** @param {Int32Array} spans [first, end) pairs: the synced classes' places */
  constructor(spans) {
    this.first = spans.length > 0 ? spans[0] : 0;
    const n = spans.length > 0 ? spans[spans.length - 1] - this.first : 0;
    this.life = new Int32Array(n).fill(-1);
    /** x, y, cos and sin where each began. */
    this.pose = new Float32Array(n * 4);
    this._shape = new Uint32Array(n);
    this._at = new Uint32Array(n);
    this._bytes = new Uint32Array(n);
    this._data = new Uint8Array(1 << 16);
    this._end = 0;
    /** The bytes of `_data` that are somebody's. */
    this._used = 0;
    /** @type {string[][]} every shape; each worker's own, by its number there */
    this.shapes = [];
    this._hashes = [];
    this._ids = new Map();
    /** @type {number[][]} */
    this._ofWorker = [];
    /**
     * Who was there once create() was over: each one's life (-1, nobody) and where it began, and the blocks' numbers. One who
     * comes later made the same.
     * @type {{ life: Int32Array, pose: Float32Array, blocks: Float64Array } | null}
     */
    this.made = null;
  }

  /** Every spawn of create()'s is here: those alive in `lives` are who it made. */
  keepMade(spans, lives) {
    const life = this.life.slice();
    for (let e = 0; e < life.length; e++) if (lives.active[e + this.first] !== 1 || capturedLife(lives, e + this.first) !== life[e]) life[e] = -1;
    this.made = { life, pose: this.pose.slice(), blocks: this.blockHashes(spans, lives) };
  }

  /** What SpawnRecorder.flush gave on logic worker `worker`. */
  take({ bytes, shapes }, worker) {
    const ids = (this._ofWorker[worker] ??= []);
    for (const keys of shapes) ids.push(this._shapeId(keys));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    for (let at = 0; at < bytes.length;) {
      const e = view.getUint32(at, true) - this.first;
      const length = view.getUint32(at + 28, true);
      const from = at + RECORD_BYTES;
      const life = view.getInt32(at + 4, true);
      at = from + length;
      // Two workers may set up two lives of a place in one frame: the later one stays, whichever is heard first.
      if (e < 0 || e >= this.life.length || life < this.life[e]) continue;
      this._used += length - this._bytes[e];
      this.life[e] = life;
      for (let k = 0; k < 4; k++) this.pose[e * 4 + k] = view.getFloat32(from - RECORD_BYTES + 8 + k * 4, true);
      this._shape[e] = ids[view.getUint32(from - 8, true)];
      this._at[e] = this._place(bytes, from, length);
      this._bytes[e] = length;
    }
  }

  _shapeId(keys) {
    const name = keys.join('\n');
    let id = this._ids.get(name);
    if (id === undefined) {
      id = this.shapes.push(keys) - 1;
      this._ids.set(name, id);
      let hash = 2166136261;
      for (let i = 0; i < name.length; i++) hash = Math.imul(hash ^ name.charCodeAt(i), 16777619);
      this._hashes.push(hash);
    }
    return id;
  }

  /** Room for `length` bytes, at the end; when half of what is there is nobody's, what is somebody's moves together first. */
  _place(bytes, from, length) {
    if (this._end + length > this._data.length) {
      const data = new Uint8Array(Math.max(this._used * 2, this._used + length, 1 << 16));
      let end = 0;
      for (let e = 0; e < this.life.length; e++) {
        const n = this._bytes[e];
        // The one that moves in is not there yet: its old bytes are nobody's.
        if (n === 0) continue;
        data.set(this._data.subarray(this._at[e], this._at[e] + n), end);
        this._at[e] = end;
        end += n;
      }
      this._data = data.length >= end + length ? data : grown(data, end + length);
      this._end = end;
    }
    const at = this._end;
    this._data.set(bytes.subarray(from, from + length), at);
    this._end = at + length;
    return at;
  }

  /** Whether the spawn of the life that entity `i` has now is here: a frame's spawns may be heard after its capture. */
  has(i, life) {
    return this.life[i - this.first] === life;
  }

  bytesOf(i) {
    return this._bytes[i - this.first];
  }

  shapeOf(i) {
    return this._shape[i - this.first];
  }

  valuesOf(i) {
    const at = this._at[i - this.first];
    return this._data.subarray(at, at + this._bytes[i - this.first]);
  }

  /**
   * A number for each block of BLOCK_UNITS places from place 0, of who is there and how each began: 0 for nobody, the same
   * on two pages where all of them are the same, NaN where one's spawn is not here.
   * @param {Int32Array} spans
   * @param {{ life: Int32Array, active: Uint8Array }} lives a captured frame's
   * @returns {Float64Array}
   */
  blockHashes(spans, lives) {
    const out = new Float64Array(spans.length > 0 ? Math.ceil(spans[spans.length - 1] / BLOCK_UNITS) : 0);
    const poses = new Uint32Array(this.pose.buffer);
    for (let k = 0; k < spans.length; k += 2) {
      for (let i = spans[k]; i < spans[k + 1]; i++) {
        if (lives.active[i] !== 1) continue;
        const block = Math.floor(i / BLOCK_UNITS);
        const e = i - this.first;
        if (this.life[e] !== capturedLife(lives, i)) {
          out[block] = NaN;
          continue;
        }
        let hash = this._hashes[this._shape[e]] ^ i;
        for (let p = 0; p < 4; p++) hash = Math.imul(hash ^ poses[e * 4 + p], 16777619) ^ (hash >>> 15);
        hash = hashBytes(hash, this._data, this._at[e], this._at[e] + this._bytes[e]);
        // Never 0, which is nobody. Added, not chained: the places are in the hash of each.
        if (!Number.isNaN(out[block])) out[block] = ((out[block] + (hash >>> 0)) % 4294967291) + 1;
      }
    }
    return out;
  }
}

function grown(data, length) {
  const out = new Uint8Array(length * 2);
  out.set(data);
  return out;
}

// --- The packet (STATE_PACKET.NEW): after where each is, what each was given ---

/** What the units of a NEW packet were given: the two last bytes of each one's life, its shape, its values. */
export class SpawnWriter {
  constructor() {
    this.writer = new MessageWriter(4096);
    /** The shapes this packet has said, in their order. */
    this._said = [];
  }

  begin() {
    this.writer.length = 0;
    this._said.length = 0;
  }

  /** The most bytes entity `i` may take here. */
  sizeOf(book, i, fieldBytes = 0) {
    const shape = book.shapeOf(i);
    let bytes = 2 + 5 + book.bytesOf(i) + fieldBytes;
    if (!this._said.includes(shape)) for (const key of book.shapes[shape]) bytes += key.length * 3 + 5;
    return bytes;
  }

  /** `fields`: its fields as they are now, after them (FieldTeller.write). */
  add(book, i, life, fields = null) {
    const { writer, _said: said } = this;
    writer.u8(life & 255);
    writer.u8((life >> 8) & 255);
    const shape = book.shapeOf(i);
    const known = said.indexOf(shape);
    if (known >= 0) writer.uint(known);
    else {
      writer.uint(said.push(shape) - 1);
      const keys = book.shapes[shape];
      writer.uint(keys.length);
      for (let k = 0; k < keys.length; k++) writer.string(keys[k]);
    }
    writer.bytes(book.valuesOf(i));
    if (fields !== null) fields.write(writer, i);
  }
}

/** SpawnWriter's bytes, one unit after another. */
export class SpawnReader {
  constructor() {
    this.reader = new MessageReader();
    this._shapes = [];
  }

  open(bytes, at) {
    this.reader.open(bytes, at);
    this._shapes.length = 0;
  }

  /** @returns {{ life: number, config: Record<string, unknown> }} */
  next() {
    const { reader, _shapes: shapes } = this;
    const life = reader.u8() | (reader.u8() << 8);
    const shape = reader.uint();
    if (shape === shapes.length) {
      const keys = [];
      for (let n = reader.uint(); n > 0; n--) keys.push(reader.string());
      shapes.push(keys);
    }
    const config = {};
    // One of another shape than those said is no packet of ours: a TypeError, as for any that cannot be read.
    for (const key of shapes[shape]) config[key] = reader.value();
    return { life, config };
  }
}
