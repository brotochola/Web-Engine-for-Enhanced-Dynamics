// E-203: the decorations gathered from their chunks (decorationChunks.js gather: slots in painter order and their float32
// sort keys) put into a frame's keyed instance stream (the rows and slots gpuPack.wasm's keyed pack writes, in the
// painter's order), so that a tuft is drawn where one sorted list of every row would draw it: after each row whose key is
// below or equal to its own (a decoration is collected after the entities, and the painter's sort keeps that order at
// equal keys), before each above. A frame the painter does not sort (no y-sort, no painter) gets them after its rows, as
// the collector put them there.
//
// Two steps, so a frame can tell it holds the stream it drew before: each stream row's place among the decorations
// (decorationPlaces: how many go before it), then the merged stream written from the pack's rows, the decorations and
// those places into the batch's copy (writeMergedStream). The pack's own rows stay as it wrote them, so its compare with
// the frame before (the keyed pack's streamChanged) still holds; a frame whose pack, gather and places are the last
// frame's writes nothing.
//
// A decoration's instance: its row word is DECO_ROW_MARK | slot (the by-row programs draw it from the GPU's copy), its
// statics row its key (keyBase + slot, E-188). With a G-buffer block of words an instance (gpuPack.c GBUF_FLOATS), a
// decoration's words are gbuf_owner_word's (an owned decoration carries its owner's id, else 0) and the foot is its own;
// with zIndex bands, each instance's band is counted again over the merged stream as the pack counts it (a decoration
// is a row of zIndex 0).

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
 * @property {Float32Array} words GBUF_FLOATS an instance, the pack's (n instances); with byRoot, GBUF_FLOATS a drawn root
 * @property {boolean} byRoot N-719 item 2: the words are a drawn piece root's in draw order (pre-render's pack), which
 *   each of its instances takes (the first of layer 0, the rest after it)
 * @property {Float32Array} out GBUF_FLOATS an instance, the merged stream's
 * @property {Uint32Array} owner DecorationComponent.owner (an owned decoration's owner, entity + 1; 0: none)
 * @property {number} entities the entity count (a key under it is an entity's)
 * @property {Int16Array} zIndex SpriteRenderer.zIndex, or an empty one: no bands
 * @property {Uint32Array} key the queue's key column (a stream row's entity, gpuPack.c's raw key)
 */

/**
 * Each of the stream's `n` rows' place among the `m` decorations (keys `decoKeys`, ascending): into places[i], how many
 * of them go before row i, those whose key is below its own (`sortKey` by queue row; the rows ascend too). A stream the
 * painter does not sort (`sorted` false) has them all after its rows: every place 0. Returns whether a place differs
 * from what `places` held.
 * @param {Uint32Array} rows each row's word (row | layer << 24)
 * @param {number} n
 * @param {Float32Array} sortKey
 * @param {Float32Array} decoKeys
 * @param {number} m
 * @param {boolean} sorted
 * @param {Int32Array} places room for n
 * @returns {boolean}
 */
export function decorationPlaces(rows, n, sortKey, decoKeys, m, sorted, places) {
  let changed = false;
  if (!sorted) {
    for (let i = 0; i < n; i++) {
      if (places[i] !== 0) {
        places[i] = 0;
        changed = true;
      }
    }
    return changed;
  }
  let j = 0;
  for (let i = 0; i < n; i++) {
    const key = sortKey[rows[i] & ROW_MASK];
    if (j < m && decoKeys[j] < key) {
      // Galloping: few rows among many decorations step over them in a few compares.
      let lo = j + 1;
      let step = 1;
      while (lo + step <= m && decoKeys[lo + step - 1] < key) {
        lo += step;
        step += step;
      }
      let hi = lo + step - 1 < m ? lo + step - 1 : m;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (decoKeys[mid] < key) lo = mid + 1;
        else hi = mid;
      }
      j = lo;
    }
    if (places[i] !== j) {
      places[i] = j;
      changed = true;
    }
  }
  return changed;
}

/**
 * The merged stream into `outRows`/`outSlots`: the pack's `n` rows (`rows`, `slots`) with the decorations
 * `decoSlots[0..m)` before each at its place (decorationPlaces), the rest after the last. Returns n + m.
 * @param {Uint32Array} rows
 * @param {Float32Array} slots each row's statics row (a float)
 * @param {number} n
 * @param {Uint32Array} decoSlots
 * @param {number} m
 * @param {Int32Array} places
 * @param {number} keyBase a decoration's statics row is keyBase + its slot
 * @param {Uint32Array} outRows
 * @param {Float32Array} outSlots
 * @returns {number}
 */
export function writeMergedStream(rows, slots, n, decoSlots, m, places, keyBase, outRows, outSlots) {
  let w = 0;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const p = places[i];
    for (; j < p; j++) {
      const s = decoSlots[j];
      outRows[w] = (DECO_ROW_MARK | s) >>> 0;
      outSlots[w++] = keyBase + s;
    }
    outRows[w] = rows[i];
    outSlots[w++] = slots[i];
  }
  for (; j < m; j++) {
    const s = decoSlots[j];
    outRows[w] = (DECO_ROW_MARK | s) >>> 0;
    outSlots[w++] = keyBase + s;
  }
  return w;
}

/**
 * The merged stream's G-buffer words into gbuf.out, as writeMergedStream lays the instances out (`outRows`, its rows):
 * a row's words from gbuf.words, a decoration's from its owner; then, with zIndex bands, each instance's band counted
 * again over the merged stream.
 * @param {number} n
 * @param {Uint32Array} decoSlots
 * @param {number} m
 * @param {Int32Array} places
 * @param {Uint32Array} outRows
 * @param {DecoMergeGbuf} gbuf
 */
export function writeMergedGbuf(n, decoSlots, m, places, outRows, gbuf) {
  if (gbuf.byRoot) {
    writeMergedGbufByRoot(n, decoSlots, m, places, outRows, gbuf);
    return;
  }
  const words = gbuf.words;
  const out = gbuf.out;
  const owner = gbuf.owner;
  const entities = gbuf.entities;
  let w = 0;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const p = places[i];
    for (; j < p; j++) decoWords(out, (w++) * GBUF_FLOATS, owner, entities, decoSlots[j]);
    const o = (w++) * GBUF_FLOATS;
    const f = i * GBUF_FLOATS;
    out[o] = words[f];
    out[o + 1] = words[f + 1];
    out[o + 2] = words[f + 2];
  }
  for (; j < m; j++) decoWords(out, (w++) * GBUF_FLOATS, owner, entities, decoSlots[j]);
  if (gbuf.zIndex.length !== 0) countBands(outRows, n + m, gbuf);
}

/** The least row word of a layer past 0 (row | layer << 24: spriteIndexed.js ROW_LAYER_SHIFT). */
const LAYER_ONE = 0x1000000;

/**
 * N-719 item 2: writeMergedGbuf's loop over words a drawn root's (gbuf.byRoot): a stream row of layer 0 (or the first)
 * takes the next root's words, the layers after it the same.
 */
function writeMergedGbufByRoot(n, decoSlots, m, places, outRows, gbuf) {
  const words = gbuf.words;
  const out = gbuf.out;
  const owner = gbuf.owner;
  const entities = gbuf.entities;
  let w = 0;
  let j = 0;
  let f = -GBUF_FLOATS;
  for (let i = 0; i < n; i++) {
    const p = places[i];
    for (; j < p; j++) decoWords(out, (w++) * GBUF_FLOATS, owner, entities, decoSlots[j]);
    if (outRows[w] < LAYER_ONE || i === 0) f += GBUF_FLOATS;
    const o = (w++) * GBUF_FLOATS;
    out[o] = words[f];
    out[o + 1] = words[f + 1];
    out[o + 2] = words[f + 2];
  }
  for (; j < m; j++) decoWords(out, (w++) * GBUF_FLOATS, owner, entities, decoSlots[j]);
  if (gbuf.zIndex.length !== 0) countBands(outRows, n + m, gbuf);
}

/**
 * The opaque pass's instance numbers (the pack's stream rows, `count` of them, every `stride` floats from `at` in `out`)
 * moved to their place in the merged stream: row i is instance i + places[i].
 * @param {Float32Array} out
 * @param {number} count
 * @param {number} stride
 * @param {number} at
 * @param {Int32Array} places
 */
export function placeOpaqueRows(out, count, stride, at, places) {
  for (let r = 0, o = at; r < count; r++, o += stride) {
    const i = out[o];
    out[o] = i + places[i];
  }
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

/**
 * Each instance's band counted again over the merged stream, as gpuPack.c's keyed pack counts it: a new band where the
 * zIndex changes (an entity's from its key, 0 for any other row and for a decoration), at most GBUF_MAX_BANDS; the
 * band float keeps the id's high part (· 256) it held.
 */
function countBands(rows, total, gbuf) {
  const words = gbuf.out;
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
