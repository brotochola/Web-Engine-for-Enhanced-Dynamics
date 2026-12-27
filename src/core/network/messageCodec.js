// messageCodec.js: what Network.sendToHost, sendToAllPlayers and a spawn's config say, in bytes. The values JSON has, and typed arrays, which
// come out as views of the packet; whole numbers in as few bytes as they need, a list of them by their differences (a
// selection's indices are one or two bytes each); an entity as its index. The names a message is made of come out as the same
// string every time, so reading one makes its object and nothing else. Free of engine imports: GameObject gives itself
// (setEntityCodec).

const TAG = Object.freeze({
  UNDEFINED: 0, NULL: 1, FALSE: 2, TRUE: 3, INT: 4, F32: 5, F64: 6, STRING: 7, LIST: 8, INTS: 9, OBJECT: 10, TYPED: 11, ENTITY: 12,
});
const TYPED_ARRAYS = [
  Uint8Array, Int8Array, Uint8ClampedArray, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array,
];
/** How deep a value may go: past it, it goes round. */
const DEEPEST = 32;

/** What an entity is, set by GameObject: its index for a value, or -1; and the entity of an index. */
let indexOfEntity = () => -1;
let entityOfIndex = () => null;
export function setEntityCodec(indexOf, entityOf) {
  indexOfEntity = indexOf;
  entityOfIndex = entityOf;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Bytes written one after another, in a buffer that grows. */
export class MessageWriter {
  constructor(bytes = 256) {
    this.data = new Uint8Array(bytes);
    this.view = new DataView(this.data.buffer);
    this.length = 0;
  }

  /** Room for `bytes` more. */
  need(bytes) {
    if (this.length + bytes <= this.data.length) return;
    const data = new Uint8Array(Math.max(this.data.length * 2, this.length + bytes));
    data.set(this.data.subarray(0, this.length));
    this.data = data;
    this.view = new DataView(data.buffer);
  }

  u8(v) {
    this.need(1);
    this.data[this.length++] = v;
  }

  /** A whole number from 0 to 2^32 - 1, 7 bits a byte. */
  uint(v) {
    this.need(5);
    v >>>= 0;
    while (v > 127) {
      this.data[this.length++] = (v & 127) | 128;
      v >>>= 7;
    }
    this.data[this.length++] = v;
  }

  /** An i32: the small ones either side of 0 are the short ones. */
  int(v) {
    this.uint((v << 1) ^ (v >> 31));
  }

  f32(v) {
    this.need(4);
    this.view.setFloat32(this.length, v, true);
    this.length += 4;
  }

  f64(v) {
    this.need(8);
    this.view.setFloat64(this.length, v, true);
    this.length += 8;
  }

  string(s) {
    // Most are a name: one byte a letter. The length first, so its bytes are known only when they are ASCII.
    const n = s.length;
    this.need(n * 3 + 5);
    const start = this.length;
    this.uint(n);
    const at = this.length;
    for (let i = 0; i < n; i++) {
      const c = s.charCodeAt(i);
      if (c > 127) {
        const bytes = encoder.encode(s);
        this.length = start;
        this.uint(bytes.length);
        this.data.set(bytes, this.length);
        this.length += bytes.length;
        return;
      }
      this.data[at + i] = c;
    }
    this.length = at + n;
  }

  bytes(source) {
    this.need(source.length);
    this.data.set(source, this.length);
    this.length += source.length;
  }

  /** What was written, as a view of the buffer: gone with the next write. */
  written() {
    return this.data.subarray(0, this.length);
  }

  /**
   * Any value that goes. `what` names it for the error of one that does not.
   * @param {unknown} v
   * @param {string} what
   */
  value(v, what = 'the data', depth = 0) {
    switch (typeof v) {
      case 'undefined':
        this.u8(TAG.UNDEFINED);
        return;
      case 'boolean':
        this.u8(v ? TAG.TRUE : TAG.FALSE);
        return;
      case 'number':
        this._number(v);
        return;
      case 'string':
        this.u8(TAG.STRING);
        this.string(v);
        return;
      case 'object':
        break;
      default:
        throw new TypeError(`${what} is a ${typeof v}, which does not go over the network`);
    }
    if (v === null) {
      this.u8(TAG.NULL);
      return;
    }
    if (depth > DEEPEST) throw new TypeError(`${what} goes deeper than ${DEEPEST} levels: does it hold itself?`);
    if (Array.isArray(v)) {
      this._list(v, what, depth);
      return;
    }
    if (ArrayBuffer.isView(v)) {
      this._typed(v, what);
      return;
    }
    const entity = indexOfEntity(v);
    if (entity >= 0) {
      this.u8(TAG.ENTITY);
      this.uint(entity);
      return;
    }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError(`${what} is a ${proto.constructor?.name ?? 'class instance'}: over the network go numbers, strings, booleans, lists, typed arrays, entities and plain objects of them`);
    }
    this._object(v, what, depth);
  }

  _number(v) {
    if ((v | 0) === v && !Object.is(v, -0)) {
      this.u8(TAG.INT);
      this.int(v);
    } else if (Math.fround(v) === v) {
      this.u8(TAG.F32);
      this.f32(v);
    } else {
      this.u8(TAG.F64);
      this.f64(v);
    }
  }

  _list(v, what, depth) {
    let ints = v.length > 0;
    for (let i = 0; i < v.length && ints; i++) ints = (v[i] | 0) === v[i] && !Object.is(v[i], -0);
    this.u8(ints ? TAG.INTS : TAG.LIST);
    this.uint(v.length);
    if (ints) {
      let last = 0;
      for (let i = 0; i < v.length; i++) {
        this.int((v[i] - last) | 0);
        last = v[i];
      }
      return;
    }
    for (let i = 0; i < v.length; i++) this.value(v[i], what === 'the data' ? `data[${i}]` : `${what}[${i}]`, depth + 1);
  }

  _object(v, what, depth) {
    // Object.keys and not for-in: what it inherits is not its own.
    const keys = Object.keys(v);
    this.u8(TAG.OBJECT);
    this.uint(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      this.string(key);
      const own = v[key];
      if (typeof own === 'object' || typeof own === 'function' || typeof own === 'symbol' || typeof own === 'bigint') {
        this.value(own, what === 'the data' ? `data.${key}` : `${what}.${key}`, depth + 1);
      } else this.value(own);
    }
  }

  _typed(v, what) {
    const type = TYPED_ARRAYS.indexOf(v.constructor);
    if (type < 0) throw new TypeError(`${what} is a ${v.constructor.name}: of the typed arrays, those of 8, 16 and 32 bits and Float64Array go over the network`);
    this.u8(TAG.TYPED);
    this.u8(type);
    this.uint(v.length);
    // At its own alignment from the packet's start, so what reads it reads it where it is; how many bytes were passed over
    // is said, for one that is copied into another packet (a spawn's).
    const size = v.BYTES_PER_ELEMENT;
    this.need(size + v.byteLength);
    const pad = (size - ((this.length + 1) % size)) % size;
    this.data[this.length++] = pad;
    this.data.fill(0, this.length, this.length + pad);
    this.length += pad;
    this.data.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), this.length);
    this.length += v.byteLength;
  }
}

// --- Reading ---

/** Names seen, by a hash of their bytes: the same letters give the same string, and make none. */
const NAMES = 1024;
const LONGEST_NAME = 32;
const names = new Array(NAMES).fill('');

function nameAt(data, at, length) {
  let hash = 2166136261;
  for (let i = 0; i < length; i++) hash = Math.imul(hash ^ data[at + i], 16777619);
  const slot = (hash ^ (hash >>> 15)) & (NAMES - 1);
  const known = names[slot];
  if (known.length === length) {
    let i = 0;
    while (i < length && known.charCodeAt(i) === data[at + i]) i++;
    if (i === length) return known;
  }
  // The slice is a copy, which a decoder asks for over shared memory.
  const made = decoder.decode(data.slice(at, at + length));
  if (made.length === length) names[slot] = made;
  return made;
}

/** Bytes read one after another. A read past the end throws a RangeError: they are not a message of ours. */
export class MessageReader {
  constructor() {
    this.data = new Uint8Array(0);
    this.view = new DataView(this.data.buffer);
    this.at = 0;
    this.end = 0;
  }

  /** Reads `bytes` from `at` on. What it gives as typed arrays are views of `bytes`'s buffer. */
  open(bytes, at = 0) {
    if (this.data.buffer !== bytes.buffer || this.data.byteOffset !== bytes.byteOffset || this.data.length !== bytes.length) {
      this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    }
    this.data = bytes;
    this.at = at;
    this.end = bytes.length;
    return this;
  }

  _take(bytes) {
    const at = this.at;
    if (bytes < 0 || at + bytes > this.end) throw new RangeError('a message ends before its data');
    this.at = at + bytes;
    return at;
  }

  u8() {
    return this.data[this._take(1)];
  }

  uint() {
    let v = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = this.u8();
      v |= (byte & 127) << shift;
      if (byte < 128) return v >>> 0;
    }
    throw new RangeError('a number longer than any');
  }

  int() {
    const v = this.uint();
    return (v >>> 1) ^ -(v & 1);
  }

  f32() {
    return this.view.getFloat32(this._take(4), true);
  }

  f64() {
    return this.view.getFloat64(this._take(8), true);
  }

  string() {
    const length = this.uint();
    const at = this._take(length);
    return length <= LONGEST_NAME ? nameAt(this.data, at, length) : decoder.decode(this.data.slice(at, at + length));
  }

  value(depth = 0) {
    if (depth > DEEPEST + 1) throw new RangeError('a message deeper than any');
    const tag = this.u8();
    switch (tag) {
      case TAG.UNDEFINED: return undefined;
      case TAG.NULL: return null;
      case TAG.FALSE: return false;
      case TAG.TRUE: return true;
      case TAG.INT: return this.int();
      case TAG.F32: return this.f32();
      case TAG.F64: return this.f64();
      case TAG.STRING: return this.string();
      case TAG.LIST: {
        const n = this._count(1);
        const out = [];
        for (let i = 0; i < n; i++) out.push(this.value(depth + 1));
        return out;
      }
      case TAG.INTS: {
        const n = this._count(1);
        const out = new Array(n);
        let last = 0;
        for (let i = 0; i < n; i++) out[i] = last = (last + this.int()) | 0;
        return out;
      }
      case TAG.OBJECT: {
        const n = this._count(2);
        const out = {};
        for (let i = 0; i < n; i++) {
          const key = this.string();
          const v = this.value(depth + 1);
          // Its own property and never a prototype's setter, whatever the other page wrote.
          if (key === '__proto__') Object.defineProperty(out, key, { value: v, enumerable: true, configurable: true, writable: true });
          else out[key] = v;
        }
        return out;
      }
      case TAG.TYPED: return this._typed();
      case TAG.ENTITY: return entityOfIndex(this.uint());
      default: throw new RangeError(`${tag} is no kind of value`);
    }
  }

  /** How many follow, each of `least` bytes or more: a count past the end is no message, and makes no list. */
  _count(least) {
    const n = this.uint();
    if (n * least > this.end - this.at) throw new RangeError('a message with more in it than its bytes');
    return n;
  }

  _typed() {
    const Type = TYPED_ARRAYS[this.u8()];
    if (Type === undefined) throw new RangeError('no such typed array');
    const n = this.uint();
    const size = Type.BYTES_PER_ELEMENT;
    this._take(this.u8());
    const at = this._take(n * size) + this.data.byteOffset;
    // Where it lies, or a copy when the packet itself is not aligned.
    if (at % size === 0) return new Type(this.data.buffer, at, n);
    return new Type(this.data.buffer.slice(at, at + n * size));
  }
}
