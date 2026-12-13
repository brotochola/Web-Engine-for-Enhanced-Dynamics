// E-203: the decorations gathered from their chunks (decorationChunks.js gather: slots in painter order and their float32
// sort keys) put into a frame's keyed instance stream (the rows and slots gpuPack.wasm's keyed pack writes, in the
// painter's order), so that a tuft is drawn where one sorted list of every row would draw it: after each row whose key is
// below or equal to its own (a decoration is collected after the entities, and the painter's sort keeps that order at
// equal keys), before each above. A frame the painter does not sort (no y-sort, no painter) gets them after its rows, as
// the collector put them there.
//
// A decoration's instance: its row word is DECO_ROW_MARK | slot (the by-row programs draw it from the GPU's copy), its
// statics row its key (keyBase + slot, E-188). With a G-buffer block of words an instance (gpuPack.c GBUF_FLOATS), a
// decoration's words are gbuf_owner_word's (an owned decoration carries its owner's id, else 0) and the foot is its own;
// with zIndex bands, each instance's band is counted again over the merged stream as the pack counts it (a decoration
// is a row of zIndex 0).
//
// The merge goes from the end of the stream back, in place: the rows already in it move up by the decorations that go
// after them, and none is overwritten before it is read.

import { DECO_ROW_MARK } from './decorationGpuSway.js';
import { GBUF_FOOT_NONE, GBUF_MAX_BANDS } from './gbufWord.js';
import { GPU_KEYED_CHANGED, GPU_KEYED_TEX_ONLY } from './gpuPackClient.js';

/** A G-buffer instance's floats (gpuPack.c GBUF_FLOATS): the word, the band (+ the id's high part · 256), the foot. */
const GBUF_FLOATS = 3;
const ROW_MASK = 0xffffff;
const KEY_NONE = 0xffffffff;
const KEY_FLAGS = (GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY) >>> 0;
/** The pack's "no zIndex yet" (gpuPack.c lastZ's start). */
const NO_Z = -32769;

/**
 * The G-buffer terms of a stream with a block of words an instance; `null` for a stream without (its words in the statics,
 * or no G-buffer).
 * @typedef {object} DecoMergeGbuf
 * @property {Float32Array} words GBUF_FLOATS an instance, the stream's
 * @property {Uint32Array} owner DecorationComponent.owner (an owned decoration's owner, entity + 1; 0: none)
 * @property {number} entities the entity count (a key under it is an entity's)
 * @property {Int16Array} zIndex SpriteRenderer.zIndex, or an empty one: no bands
 * @property {Uint32Array} key the queue's key column (a stream row's entity, gpuPack.c's raw key)
 */

/**
 * The decorations `decoSlots[0..m)` (keys `decoKeys`, in painter order) into the stream `rows`/`slots` of `n` instances.
 * Returns the new count, at most `cap`: a stream that would pass it leaves out the last decorations.
 * @param {Uint32Array} rows each instance's row word (row | layer << 24)
 * @param {Float32Array} slots each instance's statics row (a float)
 * @param {number} n
 * @param {Float32Array} sortKey the queue's sort keys by row; ignored when `sorted` is false
 * @param {Uint32Array} decoSlots
 * @param {Float32Array} decoKeys
 * @param {number} m
 * @param {number} keyBase a decoration's statics row is keyBase + its slot
 * @param {number} cap
 * @param {boolean} sorted whether the stream is in the painter's order
 * @param {DecoMergeGbuf|null} gbuf
 * @returns {number}
 */
export function mergeDecorationStream(rows, slots, n, sortKey, decoSlots, decoKeys, m, keyBase, cap, sorted, gbuf) {
  if (m > cap - n) m = cap - n > 0 ? cap - n : 0;
  if (m === 0) return n;
  const total = n + m;
  if (gbuf !== null) {
    if (sorted) mergeGbuf(rows, slots, n, sortKey, decoSlots, decoKeys, m, keyBase, gbuf);
    else appendGbuf(rows, slots, n, decoSlots, m, keyBase, gbuf);
    if (gbuf.zIndex.length !== 0) countBands(rows, total, gbuf);
    return total;
  }
  if (!sorted) {
    for (let j = 0; j < m; j++) {
      const s = decoSlots[j];
      rows[n + j] = (DECO_ROW_MARK | s) >>> 0;
      slots[n + j] = keyBase + s;
    }
    return total;
  }
  let i = n - 1;
  let j = m - 1;
  let w = total - 1;
  // Until the decorations run out: the rows below them are where they were.
  while (j >= 0) {
    if (i >= 0 && sortKey[rows[i] & ROW_MASK] > decoKeys[j]) {
      rows[w] = rows[i];
      slots[w] = slots[i];
      i--;
    } else {
      const s = decoSlots[j];
      rows[w] = (DECO_ROW_MARK | s) >>> 0;
      slots[w] = keyBase + s;
      j--;
    }
    w--;
  }
  return total;
}

/** Decoration slot s's G-buffer word and high part, as gpuPack.c gbuf_owner_word, into out[o], out[o + 1], out[o + 2]. */
function decoWords(out, o, owner, entities, s) {
  const own = s < owner.length ? owner[s] : 0;
  let word = 0;
  let high = 0;
  if (own !== 0 && own <= entities) {
    word = (own - 1) % 65535 + 1;
    high = Math.floor((own - 1) / 65535);
  }
  out[o] = word;
  out[o + 1] = high * 256;
  out[o + 2] = GBUF_FOOT_NONE;
}

/** mergeDecorationStream's sorted merge with a block of G-buffer words an instance, moved with their rows. */
function mergeGbuf(rows, slots, n, sortKey, decoSlots, decoKeys, m, keyBase, gbuf) {
  const words = gbuf.words;
  const owner = gbuf.owner;
  const entities = gbuf.entities;
  let i = n - 1;
  let j = m - 1;
  let w = n + m - 1;
  while (j >= 0) {
    const o = w * GBUF_FLOATS;
    if (i >= 0 && sortKey[rows[i] & ROW_MASK] > decoKeys[j]) {
      const f = i * GBUF_FLOATS;
      rows[w] = rows[i];
      slots[w] = slots[i];
      words[o] = words[f];
      words[o + 1] = words[f + 1];
      words[o + 2] = words[f + 2];
      i--;
    } else {
      const s = decoSlots[j];
      rows[w] = (DECO_ROW_MARK | s) >>> 0;
      slots[w] = keyBase + s;
      decoWords(words, o, owner, entities, s);
      j--;
    }
    w--;
  }
}

/** mergeDecorationStream's unsorted stream with G-buffer words: the decorations after its rows. */
function appendGbuf(rows, slots, n, decoSlots, m, keyBase, gbuf) {
  for (let j = 0; j < m; j++) {
    const s = decoSlots[j];
    rows[n + j] = (DECO_ROW_MARK | s) >>> 0;
    slots[n + j] = keyBase + s;
    decoWords(gbuf.words, (n + j) * GBUF_FLOATS, gbuf.owner, gbuf.entities, s);
  }
}

/**
 * Each instance's band counted again over the merged stream, as gpuPack.c's keyed pack counts it: a new band where the
 * zIndex changes (an entity's from its key, 0 for any other row and for a decoration), at most GBUF_MAX_BANDS; the
 * band float keeps the id's high part (· 256) it held.
 */
function countBands(rows, total, gbuf) {
  const words = gbuf.words;
  const key = gbuf.key;
  const zIndex = gbuf.zIndex;
  const entities = gbuf.entities;
  let band = 0;
  let lastZ = NO_Z;
  for (let k = 0; k < total; k++) {
    const row = rows[k];
    let z = 0;
    if ((row >>> 24) !== 0xff) {
      const raw = key[row & ROW_MASK];
      const e = (raw & ~KEY_FLAGS) >>> 0;
      if (raw !== KEY_NONE && e < entities) z = zIndex[e];
    }
    if (z !== lastZ) {
      if (lastZ !== NO_Z && band < GBUF_MAX_BANDS - 1) band++;
      lastZ = z;
    }
    const o = k * GBUF_FLOATS + 1;
    const high = Math.floor(words[o] / 256);
    words[o] = band + high * 256;
  }
}
