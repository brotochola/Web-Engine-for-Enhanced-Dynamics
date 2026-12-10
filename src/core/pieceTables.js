// E-601: what a piece character (.lpc or Adobe Animate) draws, without repeats. A layer of a frame is two indexes: its piece
// (a picture and the anchor it turns about) and its placement. Characters of one generator place thousands of pieces in the
// same few spots, so the placements are one table for the whole scene, and the tables that came out equal (timings, events,
// steps) are one array. All of them live in one SharedArrayBuffer: a worker's init carries references, not copies.
//
//   layerPiece, layerPlace        by layer (a frame's run: framePieceStart, framePieceCount)
//   pieceSpriteNames              by piece: its sheet's picture (the page's, until finalizeTextureIds)
//   pieceTextureId, pieceAnchor   by piece: its global frame id; the anchor's x, y as fractions of the picture
//   places                        by placement, PLACE_FLOATS each

/** A placement's floats: the pivot's x and y, the turn's cosine and sine, the scales, the alpha. */
export const PLACE_FLOATS = 7;

const FNV_SEED = 0x811c9dc5 | 0;
const FNV_PRIME = 0x01000193;

/** The hash of `n` 32-bit words from `at` (equal words, equal hash). */
function hashWords(words, at, n) {
  let h = FNV_SEED;
  for (let i = at; i < at + n; i++) h = Math.imul(h ^ words[i], FNV_PRIME) ^ (h >>> 15);
  return h;
}

/** Distinct placements in the order they first appear. */
export class PlaceTable {
  constructor() {
    this.count = 0;
    this._floats = new Float32Array(256 * PLACE_FLOATS);
    this._words = new Int32Array(this._floats.buffer);
    /** @type {Map<number, number[]>} the placements of each hash */
    this._byHash = new Map();
  }

  /** The placement's index; one the table lacks is added. */
  indexOf(x, y, rotC, rotS, scaleX, scaleY, alpha) {
    const at = this.count * PLACE_FLOATS;
    if (at + PLACE_FLOATS > this._floats.length) this._grow();
    const f = this._floats;
    // + 0: a -0 is a 0, so their words compare equal.
    f[at] = x + 0;
    f[at + 1] = y + 0;
    f[at + 2] = rotC + 0;
    f[at + 3] = rotS + 0;
    f[at + 4] = scaleX + 0;
    f[at + 5] = scaleY + 0;
    f[at + 6] = alpha + 0;
    const hash = hashWords(this._words, at, PLACE_FLOATS);
    const alike = this._byHash.get(hash);
    if (alike !== undefined) {
      for (const place of alike) if (this._equal(place * PLACE_FLOATS, at)) return place;
      alike.push(this.count);
    } else {
      this._byHash.set(hash, [this.count]);
    }
    return this.count++;
  }

  /** The table, PLACE_FLOATS a placement. */
  floats() {
    return this._floats.slice(0, this.count * PLACE_FLOATS);
  }

  _equal(a, b) {
    const w = this._words;
    for (let k = 0; k < PLACE_FLOATS; k++) if (w[a + k] !== w[b + k]) return false;
    return true;
  }

  _grow() {
    const floats = new Float32Array(this._floats.length * 2);
    floats.set(this._floats);
    this._floats = floats;
    this._words = new Int32Array(floats.buffer);
  }
}

/** `values` as indexes into a table of `size` entries: 16 bits while they reach. */
function indexArray(values, size) {
  return size <= 0x10000 ? Uint16Array.from(values) : Uint32Array.from(values);
}

/** A character's layers as its compiler meets them: add a frame's layers, close its run, and take the tables. */
export class PieceLayers {
  constructor() {
    this._places = new PlaceTable();
    this._pieceOf = new Map();
    this._sprites = [];
    this._anchors = [];
    this._layerPiece = [];
    this._layerPlace = [];
    /** @type {Map<number, number[]>} the first layers of the runs of each hash */
    this._runs = new Map();
    this._runCount = [];
  }

  /** The layers so far: the next one's index, a new run's start. */
  get count() {
    return this._layerPiece.length;
  }

  /** The piece of a picture and an anchor: its index, which `add` takes. */
  pieceOf(sprite, anchorX, anchorY) {
    const key = `${sprite}|${anchorX}|${anchorY}`;
    let piece = this._pieceOf.get(key);
    if (piece === undefined) {
      piece = this._sprites.length;
      this._pieceOf.set(key, piece);
      this._sprites.push(sprite);
      this._anchors.push(anchorX, anchorY);
    }
    return piece;
  }

  add(piece, x, y, rotC, rotS, scaleX, scaleY, alpha) {
    this._layerPiece.push(piece);
    this._layerPlace.push(this._places.indexOf(x, y, rotC, rotS, scaleX, scaleY, alpha));
  }

  /**
   * End a frame's run of layers, begun at `start`. A run like an earlier one (a held frame) is dropped.
   * @returns {number} the run's first layer
   */
  closeRun(start) {
    const n = this.count - start;
    if (n === 0) return start;
    let hash = FNV_SEED;
    for (let p = start; p < start + n; p++) {
      hash = Math.imul(hash ^ this._layerPiece[p], FNV_PRIME) ^ (hash >>> 15);
      hash = Math.imul(hash ^ this._layerPlace[p], FNV_PRIME) ^ (hash >>> 15);
    }
    const alike = this._runs.get(hash);
    if (alike === undefined) this._runs.set(hash, [start]);
    else {
      for (const first of alike) {
        if (this._runCount[first] !== n || !this._equalRuns(first, start, n)) continue;
        this._layerPiece.length = start;
        this._layerPlace.length = start;
        return first;
      }
      alike.push(start);
    }
    this._runCount[start] = n;
    return start;
  }

  /** The tables this character's asset holds. */
  tables() {
    const pieces = this._sprites.length;
    return {
      layerPiece: indexArray(this._layerPiece, pieces),
      layerPlace: indexArray(this._layerPlace, this._places.count),
      pieceSpriteNames: this._sprites,
      pieceTextureId: new Uint32Array(pieces),
      pieceAnchor: Float32Array.from(this._anchors),
      places: this._places.floats(),
    };
  }

  _equalRuns(a, b, n) {
    for (let k = 0; k < n; k++) {
      if (this._layerPiece[a + k] !== this._layerPiece[b + k] || this._layerPlace[a + k] !== this._layerPlace[b + k]) return false;
    }
    return true;
  }
}

/** One placement table for all the assets: each one's layers point into it. */
function shareOnePlaceTable(assets) {
  const shared = new PlaceTable();
  const moved = assets.map(({ places }) => {
    const to = new Uint32Array(places.length / PLACE_FLOATS);
    for (let i = 0; i < to.length; i++) {
      const f = i * PLACE_FLOATS;
      to[i] = shared.indexOf(places[f], places[f + 1], places[f + 2], places[f + 3], places[f + 4], places[f + 5], places[f + 6]);
    }
    return to;
  });
  const places = shared.floats();
  assets.forEach((asset, i) => {
    asset.layerPlace = indexArray(asset.layerPlace.map((place) => moved[i][place]), shared.count);
    asset.places = places;
  });
}

const NAME_LISTS = ['clipNames', 'clipNameToId', 'lpcActions', 'lpcActionIndex', 'lpcExcludedActions', 'eventNames', 'pointNames'];

/** An asset's lists of names and maps by name, equal in the characters of one generator: one object each, sent once. */
function shareEqualLists(asset, seen) {
  for (const field of NAME_LISTS) {
    if (asset[field] === undefined) continue;
    const key = JSON.stringify(asset[field]);
    if (seen.has(key)) asset[field] = seen.get(key);
    else seen.set(key, asset[field]);
  }
}

const bytesOf = (view) => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

function equalBytes(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The scene's piece assets without repeats between them, every typed array of theirs a view of one SharedArrayBuffer. In place:
 * called once they are all compiled.
 * @param {object[]} assets in declaration order (the tables' order follows it)
 * @returns {SharedArrayBuffer | null} null with no assets
 */
export function sharePieceTables(assets) {
  if (assets.length === 0) return null;
  shareOnePlaceTable(assets);
  const lists = new Map();
  /** The distinct arrays: the first one seen, its byte, and the fields that read it. */
  const distinct = [];
  const byHash = new Map();
  let bytes = 0;
  for (const asset of assets) {
    shareEqualLists(asset, lists);
    for (const [field, view] of Object.entries(asset)) {
      if (!ArrayBuffer.isView(view)) continue;
      const b = bytesOf(view);
      // The texture ids are all 0 until finalizeTextureIds: each asset keeps its own.
      const key = field === 'pieceTextureId' ? asset : `${view.constructor.name}:${view.length}:${hashWords(b, 0, b.length)}`;
      const alike = byHash.get(key) ?? [];
      byHash.set(key, alike);
      let entry = alike.find((e) => equalBytes(bytesOf(e.view), b));
      if (entry === undefined) {
        entry = { view, byte: bytes, readers: [] };
        bytes += Math.ceil(view.byteLength / 8) * 8;
        alike.push(entry);
        distinct.push(entry);
      }
      entry.readers.push([asset, field]);
    }
  }
  const buffer = new SharedArrayBuffer(Math.max(8, bytes));
  for (const { view, byte, readers } of distinct) {
    const shared = new view.constructor(buffer, byte, view.length);
    shared.set(view);
    for (const [asset, field] of readers) asset[field] = shared;
  }
  return buffer;
}
