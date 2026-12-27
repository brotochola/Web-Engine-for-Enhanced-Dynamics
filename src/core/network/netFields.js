// netFields.js: the fields that travel besides where a unit is: a component's (`static networkSync = { Health: ['hp'] }`) and a
// SharedResource's (`static networkSync = { amount: { width: COLS } }`). Nobody says that one changed: the host's misc worker
// compares each with what it last told each client, and tells what differs, in runs of cells. What is told goes in its
// order (each packet waits on the client for the one before), and is there when the client draws the moment it was told at.

import { WordSpan, nextChange } from '../../util/changedWords.js';
import { MessageReader, MessageWriter } from './messageCodec.js';
import { BLOCK_UNITS } from './statePacket.js';

/** The cells of a SharedResource's field that one hash is of, when a client comes. */
const CHUNK_CELLS = 4096;
/** Two runs this near are one, in what has no units: a run's head is what a few cells take. */
const JOIN_CELLS = 3;
/** The most words compared for a client in one send: past it, the next goes on from there. */
const WORDS_A_SEND = 1 << 22;
/** A run's most cells, and the bytes of its head at most. */
const RUN_CELLS = 256;
const RUN_HEAD_BYTES = 5 + 2;

/**
 * An array that travels: a component's field over the places of a class, or a SharedResource's field.
 */
export class Strip {
  /**
   * @param {{ live: any, name: string, first?: number, end?: number, stride?: number, component?: Function | null,
   *   tolerance?: number, smooth?: boolean | 'angle' }} options live: its typed array; first, end and stride: its places, and the cells of each, of a
   *   component's; component: null for a SharedResource's
   */
  constructor({ live, name, first = 0, end = live.length, stride = 1, component = null, tolerance = 0, smooth = false }) {
    this.name = name;
    this.component = component;
    this.field = name.slice(name.indexOf('.') + 1);
    this.stride = stride;
    this.tolerance = tolerance;
    this.smooth = smooth;
    this.first = first;
    this.end = end;
    this.span = new WordSpan(live, first * stride, end * stride);
    this.live = live;
    this.size = live.BYTES_PER_ELEMENT;
    this.bytes = new Uint8Array(live.buffer, live.byteOffset, live.byteLength);
    /** Of a SharedResource's: what create() left in it, which a client that comes later has too. */
    this.made = null;
  }

  /** The bytes of one place's cells. */
  get placeBytes() {
    return this.size * this.stride;
  }

  /** The cells of a piece, which a client says it has or not when it comes: a block of places, or a chunk. */
  get pieceCells() {
    return this.component !== null ? BLOCK_UNITS * this.stride : CHUNK_CELLS;
  }

  /** A number of cells [from, to), the same for the same bytes. */
  hash(cells, base, from, to) {
    const { size } = this;
    const bytes = new Uint8Array(cells.buffer, cells.byteOffset + (from - base) * size, (to - from) * size);
    let hash = 2166136261 ^ from;
    for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 16777619);
    return hash >>> 0;
  }
}

/** The strips of a scene, the same list in the same order on every page: the classes' fields, and the resources'. */
export function stripsOf(classes, resources) {
  const strips = [];
  for (const { startIndex, endIndex, fields } of classes) {
    for (const { component, name, tolerance, smooth } of fields) {
      const live = component[name];
      const { length: stride } = component._schemaEntry(component.ARRAY_SCHEMA[name]);
      strips.push(new Strip({ live, name: `${component.name}.${name}`, first: startIndex, end: endIndex, stride, component, tolerance, smooth }));
    }
  }
  for (const { resource, fields } of resources) {
    for (const { name, tolerance } of fields) {
      const field = resource[name];
      strips.push(new Strip({ live: field.view && field.view.buffer ? field.view : field, name: `${resource.name}.${name}`, tolerance }));
    }
  }
  return strips;
}

const chunksOf = (strip) => Math.ceil(strip.live.length / CHUNK_CELLS);

/**
 * What a client says of its fields when it comes: a number for each block of places, of every class's fields of those who are
 * there, and then one for each chunk of each SharedResource's.
 * @returns {{ blocks: Uint32Array, chunks: Uint32Array }}
 */
export function fieldHashes(strips, active, blockCount) {
  const blocks = new Uint32Array(blockCount);
  const chunks = [];
  for (const strip of strips) {
    if (strip.component === null) {
      for (let c = 0; c < chunksOf(strip); c++) chunks.push(strip.hash(strip.live, 0, c * CHUNK_CELLS, Math.min(strip.live.length, (c + 1) * CHUNK_CELLS)));
      continue;
    }
    const { stride } = strip;
    for (let i = strip.first; i < strip.end; i++) {
      if (active[i] !== 1) continue;
      const block = Math.floor(i / BLOCK_UNITS);
      blocks[block] = Math.imul(blocks[block] ^ strip.hash(strip.live, 0, i * stride, (i + 1) * stride), 16777619);
    }
  }
  return { blocks, chunks: Uint32Array.from(chunks) };
}

/** The host's: what one client was told of each strip, and what goes to it. */
export class FieldTeller {
  /** @param {Strip[]} strips */
  constructor(strips) {
    this.strips = strips;
    /** Of each, what the client has: { words, cells } as the strip's span; made when there is a client. */
    this.has = null;
    /**
     * Of each, the pieces of which nothing is known: 1 each, and how many. Such a piece is told whole when its turn comes: what
     * `has` says of it is made different from what is there, just then.
     */
    this.unknown = strips.map((strip) => new Uint8Array(Math.ceil((strip.end * strip.stride) / strip.pieceCells)));
    this.unknowns = strips.map(() => 0);
    /** Which strip the next send begins with, and where in each it goes on from. */
    this._turn = 0;
    this._from = strips.map(() => 0);
    this.writer = new MessageWriter(4096);
    this.runs = 0;
    this._cell = new Uint8Array(8);
  }

  /** A client that comes: nothing is known of what it has. */
  forget() {
    this.has ??= this.strips.map((strip) => strip.span.copy());
    this._from.fill(0);
    this._turn = 0;
    this.strips.forEach((strip, s) => {
      this.unknown[s].fill(0);
      this.unknowns[s] = 0;
      for (let p = Math.floor((strip.first * strip.stride) / strip.pieceCells); p < this.unknown[s].length; p++) {
        this.unknown[s][p] = 1;
        this.unknowns[s]++;
      }
    });
  }

  _known(s, piece) {
    this.unknowns[s] -= this.unknown[s][piece];
    this.unknown[s][piece] = 0;
  }

  /**
   * What it says it has (fieldHashes): where that is what create() made here, or what is here now, it has it.
   * @param {Uint32Array} blocks
   * @param {Uint32Array} chunks
   * @param {Uint32Array} ours fieldHashes' blocks here
   * @param {Uint8Array} knows for each block of places, 1 where it has the units that are here
   */
  meet(blocks, chunks, ours, knows) {
    let c = 0;
    this.strips.forEach((strip, s) => {
      const { live, span, stride, pieceCells } = strip;
      const { cells } = this.has[s];
      const [first, end] = [strip.first * stride, strip.end * stride];
      for (let piece = Math.floor(first / pieceCells); piece < this.unknown[s].length; piece++) {
        const [from, to] = [Math.max(first, piece * pieceCells), Math.min(end, (piece + 1) * pieceCells)];
        let had = null;
        if (strip.component !== null) {
          if (knows[piece] === 1 && blocks[piece] === ours[piece]) had = live.subarray(from, to);
        } else {
          const theirs = chunks[c++];
          if (strip.made !== null && theirs === strip.hash(strip.made.cells, span.base, from, to)) had = strip.made.cells.subarray(from - span.base, to - span.base);
          else if (theirs === strip.hash(live, 0, from, to)) had = live.subarray(from, to);
        }
        if (had === null) continue;
        cells.set(had, from - span.base);
        this._known(s, piece);
      }
    });
  }

  /** Whether there are cells that it has not been told since it came. */
  isBehind() {
    for (let s = 0; s < this.unknowns.length; s++) if (this.unknowns[s] > 0) return true;
    return false;
  }

  /** What write() takes for place `i`. */
  bytesAt(i) {
    let bytes = 0;
    for (const strip of this.strips) if (strip.component !== null && i >= strip.first && i < strip.end) bytes += strip.placeBytes;
    return bytes;
  }

  /** The fields of place `i`, a new unit's, into `writer`: from now on the client has them. */
  write(writer, i) {
    for (let s = 0; s < this.strips.length; s++) {
      const strip = this.strips[s];
      if (strip.component === null || i < strip.first || i >= strip.end) continue;
      this._put(writer, s, i * strip.stride, strip.stride);
    }
  }

  /** `count` cells of strip `s` from `c`, read once: what goes is what it has from now on. */
  _put(writer, s, c, count) {
    const { size, bytes, span } = this.strips[s];
    const n = count * size;
    writer.need(n);
    const { data, length } = writer;
    const from = c * size;
    if (n <= 32) for (let k = 0; k < n; k++) data[length + k] = bytes[from + k];
    else data.set(bytes.subarray(from, from + n), length);
    const { cells } = this.has[s];
    const has = new Uint8Array(cells.buffer, (c - span.base) * size, n);
    for (let k = 0; k < n; k++) has[k] = data[length + k];
    writer.length = length + n;
  }

  /**
   * What the client has wrong, in packets of `size` bytes until `room` bytes are full: each to `post(strip's place, runs, bytes)`.
   * @param {(i: number) => boolean} knows whether the client was told of the unit at a place
   * @param {(i: number) => boolean} sees and whether it looks at it: one it does not has its smooth fields when it does
   * @returns {number} the bytes of `room` that are left
   */
  tell(room, size, knows, sees, post) {
    const { strips, writer } = this;
    for (let k = 0; k < strips.length && room > 0; k++) {
      const s = (this._turn + k) % strips.length;
      room = this._tellStrip(s, room, size, knows, sees, post);
      if (room <= 0) this._turn = s;
    }
    writer.length = 0;
    return room;
  }

  _tellStrip(s, room, size, knows, sees, post) {
    const { writer } = this;
    const strip = this.strips[s];
    const { span, stride, tolerance } = strip;
    const { words, cells } = this.has[s];
    const live = span.words;
    const perWord = strip.size < 4 ? 4 / strip.size : 1;
    const joins = strip.component === null ? JOIN_CELLS : 0;
    const [first, end] = [strip.first * stride, strip.end * stride];
    let w = this._from[s];
    const stop = Math.min(live.length, w + WORDS_A_SEND);
    const { pieceCells } = strip;
    writer.length = 0;
    let runs = 0;
    // The cell the packet's last run ends before, and the run that is open: [from, to).
    let last = first;
    let from = -1;
    let to = -1;
    const close = () => {
      if (from < 0) return;
      for (let at = from; at < to; at += RUN_CELLS) {
        const count = Math.min(RUN_CELLS, to - at);
        writer.uint(at - last);
        writer.uint(count);
        this._put(writer, s, at, count);
        last = at + count;
        runs++;
      }
      from = -1;
    };
    const flush = () => {
      close();
      if (runs === 0) return;
      const bytes = writer.written();
      room -= bytes.length + 20;
      post(s, runs, bytes);
      writer.length = 0;
      runs = 0;
      last = first;
    };
    // With a piece that is not known, piece by piece; else all of it at once.
    while (w < stop && room > 0) {
      const piece = Math.max(0, Math.floor(Math.max(first, span.cellOf(w)) / pieceCells));
      const until = this.unknowns[s] > 0 ? Math.min(stop, Math.max(w + 1, span.wordOf((piece + 1) * pieceCells))) : stop;
      const unknown = this.unknown[s][piece] === 1;
      if (unknown) for (let k = w; k < until; k++) words[k] = ~live[k];
      for (w = nextChange(live, words, w, until); w < until; w = nextChange(live, words, w + 1, until)) {
        const c0 = span.cellOf(w);
        for (let c = Math.max(c0, first); c < Math.min(c0 + perWord, end); c++) {
          const now = strip.live[c];
          const had = cells[c - span.base];
          if (now === had) continue;
          // Not within the tolerance; a NaN is told.
          if (tolerance > 0 && !unknown && Math.abs(now - had) <= tolerance) continue;
          // One not told of yet has its fields told with it.
          if (strip.component !== null && !knows(Math.floor(c / stride))) continue;
          if (strip.smooth !== false && !unknown && !sees(Math.floor(c / stride))) continue;
          if (from >= 0 && c <= to + joins) to = c + 1;
          else {
            close();
            from = c;
            to = c + 1;
          }
          if (writer.length + RUN_HEAD_BYTES * 2 + (to - from) * strip.size >= size) flush();
        }
        if (room <= 0) break;
      }
      if (unknown && w >= until) this._known(s, piece);
    }
    flush();
    // Where the next send goes on from: past the last word looked at, or the start again.
    this._from[s] = w >= live.length ? 0 : w >= stop ? stop : w;
    return room;
  }
}

/** How a client puts what it is told where it goes. */
export class FieldTaker {
  /** @param {Strip[]} strips */
  constructor(strips) {
    this.strips = strips;
    this.reader = new MessageReader();
    this._scratch = strips.map((strip) => new strip.live.constructor(1));
    this._scratchBytes = this._scratch.map((cell) => new Uint8Array(cell.buffer));
    /**
     * Of a component's, one instance to write through: its setters, the game's or the engine's, do whatever goes with it.
     * A sprite's are marked for the renderer besides, as a column written by hand is.
     */
    this._through = strips.map(({ component }) => {
      if (component === null) return null;
      const one = Object.create(component.prototype);
      Object.defineProperty(one, 'index', { value: 0, writable: true });
      return one;
    });
    this.smoothing = strips.map(({ smooth, first, end }) => (smooth ? new Smoothing(end - first, smooth === 'angle') : null));
  }

  /** One place's fields, a new unit's, from `reader` (a SpawnReader's): they are its from its first moment. */
  readUnit(reader, i) {
    const out = [];
    for (let s = 0; s < this.strips.length; s++) {
      const strip = this.strips[s];
      if (strip.component === null || i < strip.first || i >= strip.end) continue;
      for (let k = 0; k < strip.stride; k++) out.push(s, i * strip.stride + k, this._read(reader, s));
    }
    return out;
  }

  /** What readUnit gave, written: after its onSpawned. */
  writeUnit(values) {
    for (let k = 0; k < values.length; k += 3) {
      const s = values[k];
      this._write(s, values[k + 1], values[k + 2]);
      if (this.smoothing[s] !== null) this.smoothing[s].stop(Math.floor(values[k + 1] / this.strips[s].stride) - this.strips[s].first);
    }
  }

  /** Unit `i`'s smooth fields go nowhere more: they are written by its tick from now on. */
  leave(i) {
    this.strips.forEach((strip, s) => {
      if (this.smoothing[s] !== null && i >= strip.first && i < strip.end) this.smoothing[s].stop(i - strip.first);
    });
  }

  _read(reader, s) {
    const { size } = this.strips[s];
    const at = reader._take(size);
    const bytes = this._scratchBytes[s];
    for (let k = 0; k < size; k++) bytes[k] = reader.data[at + k];
    return this._scratch[s][0];
  }

  _write(s, c, value) {
    const strip = this.strips[s];
    if (strip.component === null || strip.stride > 1) {
      strip.live[c] = value;
      return;
    }
    const one = this._through[s];
    one.index = c;
    one[strip.field] = value;
    const { renderDirty, keyedDirty } = strip.component;
    if (renderDirty !== undefined) {
      renderDirty[c] = 1;
      if (keyedDirty) keyedDirty[c] = 1;
    }
  }

  /** Whether strip `s` goes to its new values little by little, so its packets are taken as they come. */
  isSmooth(s) {
    return this.smoothing[s] !== null;
  }

  /**
   * A packet's `runs`, in `bytes`. `takes(i)`: whether the unit at a place is the one it was told of; `waits(i)`: what
   * readUnit gave of one that is to appear yet, which takes the value along.
   * @param {number} now the time the client draws, and @param {number} then the packet's: what a smooth one goes between
   */
  take(s, bytes, runs, takes, now, then, waits = null) {
    const strip = this.strips[s];
    this._each(s, bytes, runs, (i, c, value) => {
      const yet = waits !== null ? waits(i) : null;
      if (yet !== null) {
        yet.push(s, c, value);
        return;
      }
      if (strip.component !== null && !takes(i)) return;
      if (this.smoothing[s] !== null && now < then) this.smoothing[s].go(i - strip.first, strip.live[c], value, now, then);
      else this._write(s, c, value);
    });
  }

  /** Of a packet's runs, the cells of the units that `isOwn` says go by themselves here: written where `isNews` says so. Those units. */
  takeOwn(s, bytes, runs, isOwn, isNews) {
    let done = null;
    if (this.strips[s]?.component === null) return done;
    this._each(s, bytes, runs, (i, c, value) => {
      if (!isOwn(i)) return;
      (done ??= new Set()).add(i);
      if (isNews(i, s, value)) this._write(s, c, value);
    });
    return done;
  }

  _each(s, bytes, runs, fn) {
    const strip = this.strips[s];
    if (strip === undefined) throw new RangeError('no such field');
    const { reader } = this;
    const { stride } = strip;
    reader.open(bytes);
    let c = strip.first * stride;
    const end = strip.end * stride;
    for (let r = 0; r < runs; r++) {
      c += reader.uint();
      const count = reader.uint();
      if (c + count > end) throw new RangeError('past the end of the field');
      for (let k = 0; k < count; k++, c++) fn(Math.floor(c / stride), c, this._read(reader, s));
    }
  }

  /** The smooth ones where they are at `now`. */
  frame(now) {
    for (let s = 0; s < this.smoothing.length; s++) {
      const smoothing = this.smoothing[s];
      if (smoothing !== null && smoothing.count > 0) smoothing.frame(now, (k, value) => this._write(s, this.strips[s].first + k, value));
    }
  }
}

const TURN = 2 * Math.PI;

/** Values on their way from what is drawn to what was told, which they reach when its moment is drawn. */
class Smoothing {
  constructor(n, angle) {
    this.angle = angle;
    this.from = new Float64Array(n);
    this.way = new Float64Array(n);
    this.to = new Float64Array(n);
    this.t0 = new Int32Array(n);
    this.te = new Int32Array(n);
    /** Those on their way: the first `count` of `list`; `at`: each one's place there, -1 for none. */
    this.list = new Int32Array(n);
    this.at = new Int32Array(n).fill(-1);
    this.count = 0;
  }

  go(k, from, to, now, then) {
    let way = to - from;
    if (this.angle) way -= Math.round(way / TURN) * TURN;
    this.from[k] = from;
    this.way[k] = way;
    this.to[k] = to;
    this.t0[k] = now;
    this.te[k] = then;
    if (this.at[k] >= 0) return;
    this.at[k] = this.count;
    this.list[this.count++] = k;
  }

  stop(k) {
    const at = this.at[k];
    if (at < 0) return;
    const last = this.list[--this.count];
    this.list[at] = last;
    this.at[last] = at;
    this.at[k] = -1;
  }

  frame(now, write) {
    for (let p = this.count - 1; p >= 0; p--) {
      const k = this.list[p];
      const w = now >= this.te[k] ? 1 : Math.max(0, (now - this.t0[k]) / (this.te[k] - this.t0[k]));
      write(k, w === 1 ? this.to[k] : this.from[k] + this.way[k] * w);
      if (w === 1) this.stop(k);
    }
  }
}
