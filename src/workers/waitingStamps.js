// The decals of GPU particles still in the air (gpuDecalStamps.js), until each lands: a wheel of half frames, each with
// its stamps in the order they came. Putting one in costs the same however many wait, and a half frame's come out
// together, so nothing is sorted: a burst leaves hundreds of thousands waiting. They lie in pages, made when none is
// free and kept for the next burst; as many can wait as the GPU layers' rings hold particles.

import { GPU_FRAME_MS } from '../util/gpuParticleLayout.js';

/** Half a frame: what a stamp may wait past its landing, of the GPU_STAMP_HOLD_FRAMES its particle is still drawn. */
export const STAMP_TICK_MS = GPU_FRAME_MS / 2;
/** The wheel's ticks, 4.3 s. A landing further off waits as many turns of it more. */
const TICKS = 512;
/** Stamps a page. */
const PAGE = 512;
/** The sim clock's readers may carry it a little past where the next main frame puts it; further back, it was set. */
const SET_BACK_TICKS = 60;
const MOST_TURNS = 0xffff;

/** A stamp that waits: words of `floats` or `words` from where place() says. */
const WAITING_WORDS = 8;
export const WAITING = Object.freeze({
  X: 0, Y: 1, SCALE_X: 2, SCALE_Y: 3, ALPHA: 4, ROTATION: 5, // floats: world px, a negative scale is a flip, rad
  TINT: 6, TEXTURE: 7, // words: 0xRRGGBB, under the bit of a stamp that multiplies; the texture's id, under the turns of the wheel it waits
});

export class WaitingStamps {
  /** @param {number} most the stamps that may wait at once */
  constructor(most) {
    this.most = most;
    /** The stamps that wait. */
    this.count = 0;
    /** The last tick whose stamps came out. */
    this.tick = 0;
    /** The page of the last stamp placed. */
    this.floats = new Float32Array(0);
    this.words = new Uint32Array(0);
    // Every page but a tick's last is full, and a page is free again once its stamps are out.
    const pages = Math.ceil(most / PAGE) + TICKS + 1;
    this._pageFloats = [];
    this._pageWords = [];
    this._used = new Int32Array(pages);
    this._next = new Int32Array(pages);
    this._free = -1;
    this._first = new Int32Array(TICKS).fill(-1);
    this._last = new Int32Array(TICKS).fill(-1);
  }

  /** The clock is at `tick`, before this frame's stamps are placed. */
  startTick(tick) {
    if (this.count > 0) {
      if (tick >= this.tick - SET_BACK_TICKS) return;
      // The clock was set back (a save): the particles they are of are not on the screen any more.
      this.clear();
    }
    this.tick = tick - 1;
  }

  /** No stamp waits any more (a set-back clock; DX-GPCLEAR, their layer's particles cleared). Their pages are kept. */
  clear() {
    for (let slot = 0; slot < TICKS; slot++) {
      for (let page = this._takePages(slot); page >= 0;) page = this._freePage(page);
    }
    this.count = 0;
  }

  /**
   * Room for a stamp due at `tick`: its words start at the returned index of `floats` and `words`. The caller writes
   * them all but WAITING.TEXTURE, to which it adds its texture's id. One already due goes with the next tick's.
   * @param {number} tick an int
   * @returns {number}
   */
  place(tick) {
    const ahead = tick > this.tick ? tick - this.tick : 1;
    const at = this._room((this.tick + ahead) & (TICKS - 1));
    this.words[at + WAITING.TEXTURE] = Math.min(((ahead - 1) / TICKS) | 0, MOST_TURNS) << 16;
    return at;
  }

  /**
   * The stamps due by `tick`, the sooner landing first, into the decal kernel's records.
   * @param {number} tick
   * @param {object} worker the particle worker: its decal kernel and textures
   * @returns {number} how many
   */
  stampDue(tick, worker) {
    let stamped = 0;
    while (this.tick < tick && this.count > 0) {
      this.tick++;
      const slot = this.tick & (TICKS - 1);
      for (let page = this._takePages(slot); page >= 0;) {
        stamped += this._stampPage(page, slot, worker);
        page = this._freePage(page);
      }
    }
    return stamped;
  }

  /**
   * A page's stamps as the kernel's records, written as stampParticleToTile (particleWorker.js) writes one: a change
   * here goes there too. Those with turns of the wheel to go wait in `slot` again.
   */
  _stampPage(page, slot, worker) {
    const floats = this._pageFloats[page];
    const words = this._pageWords[page];
    const n = this._used[page];
    this.count -= n;
    const b = worker._decalWasm;
    if (b.count + n > b.maxStamps) worker.flushDecalStamps();
    const { f64, u32, f32 } = b;
    const textures = worker.decalTextures;
    let k = b.count;
    for (let i = 0, o = 0; i < n; i++, o += WAITING_WORDS) {
      const id = words[o + WAITING.TEXTURE];
      if (id > 0xffff) {
        this._waitAnotherTurn(slot, words, o);
        continue;
      }
      const texture = textures[id];
      if (!texture) continue;
      if (texture.wasmByte < 0) {
        worker._decalTextureNotInMemory(id);
        continue;
      }
      const f = k * 9;
      const u = k * 18;
      const alpha = floats[o + WAITING.ALPHA];
      const rotation = floats[o + WAITING.ROTATION];
      f64[f] = floats[o + WAITING.X];
      f64[f + 1] = floats[o + WAITING.Y];
      f64[f + 2] = floats[o + WAITING.SCALE_X];
      f64[f + 3] = floats[o + WAITING.SCALE_Y];
      f64[f + 4] = alpha > 1 ? 1 : alpha;
      u32[u + 10] = words[o + WAITING.TINT] & 0xffffff;
      u32[u + 11] = words[o + WAITING.TINT] >>> 31;
      u32[u + 12] = texture.wasmByte;
      u32[u + 13] = texture.width;
      u32[u + 14] = texture.height;
      f32[u + 15] = rotation === 0 ? 1 : Math.cos(rotation);
      f32[u + 16] = rotation === 0 ? 0 : Math.sin(rotation);
      k++;
    }
    const stamped = k - b.count;
    b.count = k;
    return stamped;
  }

  _waitAnotherTurn(slot, words, o) {
    const at = this._room(slot);
    const room = this.words;
    for (let w = 0; w < WAITING_WORDS; w++) room[at + w] = words[o + w];
    room[at + WAITING.TEXTURE] -= 1 << 16;
  }

  /** The next room of the wheel's tick `slot`, in `floats` and `words`. */
  _room(slot) {
    let page = this._last[slot];
    if (page < 0 || this._used[page] === PAGE) page = this._addPage(slot);
    this.floats = this._pageFloats[page];
    this.words = this._pageWords[page];
    this.count++;
    return this._used[page]++ * WAITING_WORDS;
  }

  _addPage(slot) {
    let page = this._free;
    if (page >= 0) {
      this._free = this._next[page];
    } else {
      page = this._pageFloats.length;
      const floats = new Float32Array(PAGE * WAITING_WORDS);
      this._pageFloats.push(floats);
      this._pageWords.push(new Uint32Array(floats.buffer));
    }
    this._used[page] = 0;
    this._next[page] = -1;
    if (this._last[slot] < 0) this._first[slot] = page;
    else this._next[this._last[slot]] = page;
    this._last[slot] = page;
    return page;
  }

  /** The first of `slot`'s pages (-1: none), which are the caller's from now on. */
  _takePages(slot) {
    const first = this._first[slot];
    this._first[slot] = -1;
    this._last[slot] = -1;
    return first;
  }

  /** `page` is free; the one after it. */
  _freePage(page) {
    const next = this._next[page];
    this._next[page] = this._free;
    this._free = page;
    return next;
  }
}
