// DX-ATLASDEDUP: frames that show the same picture are packed once. A picture is the texels a frame puts in the atlas
// (its trimmed rectangle, w × h RGBA), as a 2D canvas reads them back: the canvas keeps premultiplied texels, so a texel
// of alpha 0 reads as 0 whatever colour the file held under it. A sheet's equal frames are found while its pixels are in
// hand (SheetPictures), and before packing the rest are grouped in declaration order (markSharedPictures): each group's
// first frame is packed, the others (`aliasOf`) take its rectangle. A hash never merges two pictures alone: every merge is a byte-for-byte compare, or the same file's same
// rectangle. A frame with maps (height, normal, relief) matches only a frame whose maps' texels match too. Every frame
// keeps its own row in the atlas's tables (its trim, its size, where it stands, its maps window).

import { cutPixels } from './atlasFrames.js';

/**
 * An RGBA region's texels as 32-bit words (one a texel), for hashTexels and sameTexels.
 * @param {{ data: Uint8ClampedArray }} pixels
 * @returns {Uint32Array}
 */
export function texelWords(pixels) {
  const d = pixels.data;
  if ((d.byteOffset & 3) === 0) return new Uint32Array(d.buffer, d.byteOffset, d.length >> 2);
  return new Uint32Array(d.slice().buffer);
}

/**
 * A 32-bit hash of a w × h rectangle of texel words at (x, y) of a region `stride` texels wide (the rectangle inside it):
 * two multiply-rotate lanes, every other texel to each, then Murmur3's finalizer.
 * @param {Uint32Array} words
 * @param {number} stride
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @returns {number} 0 … 2^32 − 1
 */
export function hashTexels(words, stride, x, y, w, h) {
  let a = Math.imul(w, 0x9e3779b1) ^ h;
  let b = 0x27d4eb2f;
  for (let row = 0; row < h; row++) {
    let at = (y + row) * stride + x;
    const end = at + w;
    for (; at + 1 < end; at += 2) {
      a = Math.imul(a ^ words[at], 0x9e3779b1);
      a = (a << 13) | (a >>> 19);
      b = Math.imul(b ^ words[at + 1], 0x85ebca77);
      b = (b << 13) | (b >>> 19);
    }
    if (at < end) {
      a = Math.imul(a ^ words[at], 0xc2b2ae3d);
      a = (a << 13) | (a >>> 19);
    }
  }
  let hash = a ^ Math.imul(b, 0x165667b1);
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * Whether two w × h rectangles of texel words hold the same texels, word for word.
 * @param {Uint32Array} a
 * @param {number} strideA
 * @param {number} ax
 * @param {number} ay
 * @param {Uint32Array} b
 * @param {number} strideB
 * @param {number} bx
 * @param {number} by
 * @param {number} w
 * @param {number} h
 */
export function sameTexels(a, strideA, ax, ay, b, strideB, bx, by, w, h) {
  for (let row = 0; row < h; row++) {
    let i = (ay + row) * strideA + ax;
    let j = (by + row) * strideB + bx;
    const end = i + w;
    for (; i < end; i++, j++) if (a[i] !== b[j]) return false;
  }
  return true;
}

/** Whether a rectangle of an image lies inside a read region. */
function insideRegion(pixels, { x, y, w, h }) {
  return x >= pixels.x && y >= pixels.y && x + w <= pixels.x + pixels.width && y + h <= pixels.y + pixels.height;
}

/**
 * Whether a frame's rectangle lies on whole pixels. A sheet exported scaled (TexturePacker) can put frames on half pixels
 * (x 0.5, w 62.5): their texels are no rectangle of words, so they are never hashed nor shared (N-520).
 */
function onWholePixels({ x, y, w, h }) {
  return Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(w) && Number.isInteger(h);
}

/** One sheet's pictures, as its frames are read: a frame on an earlier one's rectangle, or with the same texels, shows that one's. */
export class SheetPictures {
  /** @param {{ data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixels the sheet's, read */
  constructor(pixels) {
    this._pixels = pixels;
    this._words = texelWords(pixels);
    /** @type {Map<string, object>} */
    this._onRect = new Map();
    /** @type {Map<number, object[]>} */
    this._byHash = new Map();
  }

  /**
   * Gives a frame its `texelHash`, and its `aliasOf` when an earlier one has its picture. A frame past the pixels' edges,
   * or off whole pixels, has neither. One with maps is compared later, with its maps (markSharedPictures).
   * @param {import('./packedFrame.js').AtlasFrame} frame
   * @param {number} hash hashTexels of its packed part
   */
  add(frame, hash) {
    const { x, y, w, h } = frame.sourceRect;
    if (!(w > 0 && h > 0) || !onWholePixels(frame.sourceRect) || !insideRegion(this._pixels, frame.sourceRect)) return;
    frame.texelHash = hash;
    const place = `${x},${y},${w},${h}`;
    frame.aliasOf = this._onRect.get(place) ?? null;
    if (frame.aliasOf !== null) return;
    this._onRect.set(place, frame);
    if (frame.maps !== null) return;
    const alike = this._byHash.get(hash);
    if (alike === undefined) this._byHash.set(hash, [frame]);
    else {
      frame.aliasOf = alike.find((other) => this._same(other.sourceRect, frame.sourceRect)) ?? null;
      if (frame.aliasOf === null) alike.push(frame);
    }
  }

  _same(a, b) {
    const { x, y, width } = this._pixels;
    return a.w === b.w && a.h === b.h
      && sameTexels(this._words, width, a.x - x, a.y - y, this._words, width, b.x - x, b.y - y, a.w, a.h);
  }
}

/** The maps' settings that change their texels in the twin page, beside the texels (paintMapsPage's maskTwinTexels). */
function mapsSettings(maps) {
  return `${maps.maxHeight ?? 0}|${maps.reliefStrength ?? 0}|${maps.heightScale ?? 1}|${maps.heightImg ? 1 : 0}${maps.normalImg ? 1 : 0}${maps.reliefImg ? 1 : 0}`;
}

const MAP_IMAGES = ['heightImg', 'normalImg', 'reliefImg'];

/**
 * Group the atlas's frames that show the same picture (buildBigAtlas, after the loads, before the pack). Each frame of
 * `images` hashed at load has `texelHash` (−1: not hashed, never shared: a built-in, a fully transparent image, a frame
 * past its sheet's edge; a frame off whole pixels is never shared either) and may have `aliasOf` set already (by its own
 * sheet's SheetPictures). In declaration order: a frame on the same file's same rectangle as an earlier one (`sourceUrl`, the same
 * maps) takes it without a compare; the frames whose hash and size another frame shares are compared byte for byte,
 * each source read once (readPixels, as the trim read it), and their maps too. The first of each group stays (aliasOf
 * null), every other frame's `aliasOf` names it.
 * @param {import('./packedFrame.js').AtlasFrame[]} images in declaration order
 * @param {(img: object, x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray, x: number, y: number,
 *   width: number, height: number }} readPixels a source's texels in a rectangle, as the trim read them (canvas2d.js
 *   readImagePixels)
 * @returns {{ aliases: number, pictures: number, texels: number }} the frames that take another's rectangle, the pictures
 *   they share, and the texels saved (their padded size not counted)
 */
export function markSharedPictures(images, readPixels) {
  // The same file's same rectangle (a sheet declared twice, two jsons over one png): the same texels, the same maps.
  const byFile = new Map();
  const counts = new Map();
  const free = [];
  for (const d of images) {
    if (d.texelHash < 0 || d.aliasOf !== null || !onWholePixels(d.sourceRect)) continue;
    if (d.sourceUrl !== null) {
      const fileKey = `${d.sourceUrl}|${d.sourceRect.x},${d.sourceRect.y},${d.width},${d.height}|${d.maps ? d.maps.key ?? '' : ''}`;
      const first = byFile.get(fileKey);
      if (first !== undefined && (!d.maps || typeof d.maps.key === 'string')) {
        d.aliasOf = first;
        continue;
      }
      if (first === undefined) byFile.set(fileKey, d);
    }
    counts.set(d.texelHash, (counts.get(d.texelHash) ?? 0) + 1);
    free.push(d);
  }
  // The frames another frame has the hash of, compared byte for byte; each source read once over what they cover.
  const involved = [];
  const regions = new Map();
  for (const d of free) {
    if (counts.get(d.texelHash) < 2) continue;
    involved.push(d);
    const { x, y } = d.sourceRect;
    const r = regions.get(d.sourceImg);
    if (r === undefined) regions.set(d.sourceImg, [x, y, x + d.width, y + d.height]);
    else {
      if (x < r[0]) r[0] = x;
      if (y < r[1]) r[1] = y;
      if (x + d.width > r[2]) r[2] = x + d.width;
      if (y + d.height > r[3]) r[3] = y + d.height;
    }
  }
  const groups = new Map();
  let source = null;
  let pixels = null;
  let words = null;
  let mapsRead = null;
  for (const d of involved) {
    if (d.sourceImg !== source) {
      source = d.sourceImg;
      const r = regions.get(source);
      pixels = readPixels(source, r[0], r[1], r[2] - r[0], r[3] - r[1]);
      words = texelWords(pixels);
      mapsRead = null;
    }
    const key = d.texelHash;
    const left = counts.get(key) - 1;
    counts.set(key, left);
    const x = d.sourceRect.x - pixels.x;
    const y = d.sourceRect.y - pixels.y;
    let maps = null;
    if (d.maps) {
      // Its maps' texels under its rectangle (the twin page reads them through the same rectangle): each map image read
      // once for its source's frames.
      if (mapsRead === null) {
        const r = regions.get(source);
        mapsRead = MAP_IMAGES.map((k) => (d.maps[k] ? readPixels(d.maps[k], r[0], r[1], r[2] - r[0], r[3] - r[1]) : null));
      }
      maps = { settings: mapsSettings(d.maps), texels: mapsRead.map((p) => (p ? cutPixels(p, d.sourceRect.x, d.sourceRect.y, d.width, d.height) : null)) };
    }
    const list = groups.get(key);
    let match = null;
    if (list !== undefined) {
      for (const g of list) {
        if (g.w !== d.width || g.h !== d.height) continue;
        if (!sameTexels(g.words, g.w, 0, 0, words, pixels.width, x, y, d.width, d.height)) continue;
        if (!sameMaps(g.maps, maps)) continue;
        match = g;
        break;
      }
    }
    if (match !== null) {
      d.aliasOf = match.canon;
      continue;
    }
    if (left > 0) {
      const own = new Uint32Array(d.width * d.height);
      for (let row = 0; row < d.height; row++) {
        const from = (y + row) * pixels.width + x;
        own.set(words.subarray(from, from + d.width), row * d.width);
      }
      const g = { canon: d, w: d.width, h: d.height, words: own, maps };
      if (list === undefined) groups.set(key, [g]);
      else list.push(g);
    }
  }
  // Every alias names the first frame of its group (one of its sheet's may have been matched to another source's since).
  let aliases = 0;
  let texels = 0;
  const pictures = new Set();
  for (const d of images) {
    if (d.aliasOf === null) continue;
    let c = d.aliasOf;
    while (c.aliasOf !== null) c = c.aliasOf;
    d.aliasOf = c;
    aliases++;
    texels += d.width * d.height;
    pictures.add(c);
  }
  return { aliases, pictures: pictures.size, texels };
}

/** Two frames' maps (null: none) hold the same texels with the same settings. */
function sameMaps(a, b) {
  if (a === null || b === null) return a === b;
  if (a.settings !== b.settings) return false;
  for (let k = 0; k < a.texels.length; k++) {
    const p = a.texels[k];
    const q = b.texels[k];
    if (p === null || q === null) {
      if (p !== q) return false;
      continue;
    }
    if (p.length !== q.length) return false;
    for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return false;
  }
  return true;
}
