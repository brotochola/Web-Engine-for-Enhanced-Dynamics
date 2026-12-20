/**
 * DX-GPUSHADOWS, E-191 step 2: the renderer's copy of pre-render's keyed caster rows, which the sun's and the lamps' shadow
 * maps draw (src/render/pixi/shadowMaps.js, lampMap.js): a frame's sun or stamp rows (gpuQueueLayout.js
 * GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS) copied into the next of two ring buffers, and the geometries the maps'
 * keyed programs read them through (spriteIndexed.js casterRows). DX-GPUANIM phase 6 step 7: piece roots among them go as
 * their layers' rows, in rows of their own. DX-ONEPATH 4b's leftovers: an InstancedSpriteBatch held these rows, in room for
 * the full caster rows (22 floats a row) and with the full rows' program, until both went.
 */

import { Buffer, BufferUsage, Geometry } from '../vendor/pixi.min.js';
import { whiteAtlasSource } from './atlasPages.js';
import {
  GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS, KEYED_FRAME_MIRROR, PIECE_CAST_LAYER0, PIECE_CAST_ROOT_STEP, floatFrameWord,
  frameWordFloat,
} from './gpuQueueLayout.js';
import { dummyLutSource } from './instancedSpriteBatch.js';

/** A piece root's frame word's layers (PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP · L: L), 0 for any other word. */
function rootLayers(word) {
  return word < KEYED_FRAME_MIRROR && word >= PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP
    ? ((word - PIECE_CAST_LAYER0) / PIECE_CAST_ROOT_STEP) | 0 : 0;
}

/**
 * DX-WORLD3D 1g: the highest Transform.z (px of height) among `count` keyed caster rows of `floats` floats, a row's
 * last caster float (GPU_KEYED_CASTER_FLOATS), 0 when none is above the floor: how much higher than the atlas's
 * tallest frame a shadow can start, for the sun map's margins.
 */
export function keyedRowsTallestZ(src, count, floats = GPU_KEYED_CASTER_FLOATS) {
  let tallest = 0;
  const f = floats | 0;
  const n = count | 0;
  if (!src || n <= 0 || n * f > src.length) return 0;
  for (let k = 0, at = GPU_KEYED_CASTER_FLOATS - 1; k < n; k++, at += f) {
    if (src[at] > tallest) tallest = src[at];
  }
  return tallest;
}

export class KeyedCasterRows {
  /**
   * @param {object} opts
   * @param {number} opts.capacity the rows a frame sends at most (the GPU queue's maxSun and maxStamp)
   * @param {string} [opts.label]
   * @param {object} [opts.atlasSource] the atlas the maps' programs sample (their uTexture)
   * @param {object} [opts.lutSource] the texture table (their uTexLut)
   * @param {boolean} [opts.useWebGpu] the backend (an empty texture table till the atlas's)
   * @param {object} [opts.arena] a private memory the copies out of the render-queue memory run in as memory.copy
   *   (sharedCopy.createPrivateArena), or null
   */
  constructor({ capacity, label = 'keyed-casters', atlasSource = null, lutSource = null, useWebGpu = true, arena = null }) {
    this.capacity = Math.max(1, capacity | 0);
    this._label = label;
    // A stamp row a slot: a sun row takes the first eight floats of one.
    const floats = this.capacity * GPU_KEYED_STAMP_FLOATS;
    this.data = (arena && arena.f32(floats)) || new Float32Array(floats);
    // W30: the arena's copy, the shared buffer it copies from and the arena's own (null: TypedArray.set).
    this._copy = arena ? arena.copy : null;
    this._copySource = arena ? arena.source : null;
    this._arenaBuffer = arena ? arena.buffer : null;
    const atlas = atlasSource || whiteAtlasSource();
    // The textures the maps' keyed programs take (uTexture, uSampler, uTexLut).
    this.resources = { uTexture: atlas, uSampler: atlas.style, uTexLut: lutSource || dummyLutSource(useWebGpu) };
    this._quad = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    this._index = [0, 1, 2, 0, 2, 3];
    this._vertexUsage = BufferUsage.VERTEX | BufferUsage.COPY_DST;
    this._buffers = this._ringBuffers(this.data, label);
    this._ring = 0;
    // A ring slot's geometries (sun rows', stamp rows'), made on first use.
    this._geometries = null;
    // DX-GPUANIM phase 6 step 7: the rows with piece roots expanded into their layers' rows (_commitPieces): a CPU array
    // that grows as the layers ask, two ring buffers over it and their geometries, made on first use.
    this._pieceData = new Float32Array(0);
    this._pieceBuffers = [];
    this._pieceGeometries = [];
    this._pieceRing = 0;
    // The rows the last commit wrote (`data`, or the expanded rows), which the keyed columns pass reads.
    this.rowsData = this.data;
    // LW-7: one up each time a larger piece array replaced the one both piece ring buffers send (_ensurePieceRows): the
    // rows an earlier commit left in a ring buffer's GPU copy are gone then, and a draw of them again must not read it.
    this.generation = 0;
    /** Whether destroy let go of the rows' GPU resources. */
    this.destroyed = false;
  }

  /**
   * N-703: the rows let go of where they go (the shadow maps' casters made again, the scene's end), once: each ring slot's
   * geometries with every buffer they hold (the ring's, the quad's and the index's they made from arrays: a ring buffer
   * two geometries share may be destroyed twice), the piece rows' alike. What it was given stays (the atlas, the LUT).
   */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    const slots = this._geometries === null ? this._pieceGeometries : [...this._geometries, ...this._pieceGeometries];
    for (let r = 0; r < slots.length; r++) {
      for (let g = 0; g < slots[r].length; g++) slots[r][g].destroy(true);
    }
    for (let r = 0; r < this._buffers.length; r++) this._buffers[r].destroy();
    for (let r = 0; r < this._pieceBuffers.length; r++) this._pieceBuffers[r].destroy();
  }

  /** The atlas the maps' programs sample: for the programs made after (the ones made keep the source they took). */
  setAtlasSource(source) {
    if (!source) return;
    this.resources.uTexture = source;
    this.resources.uSampler = source.style;
  }

  /** The texture table, as setAtlasSource. */
  setLutSource(source) {
    if (source) this.resources.uTexLut = source;
  }

  /**
   * `count` keyed caster rows of `floats` floats (GPU_KEYED_CASTER_FLOATS, or GPU_KEYED_STAMP_FLOATS with the light) from
   * `src` into the next ring slot, and their geometry (the maps' keyed programs' attributes over them), or null for none
   * or more than it holds. E-395: `tiles`, a stamp row's lamp's tile (stampLightIdx), goes into its light's z + 1, which
   * the lamps' programs read as the tile. `pieces` (the light slot's LIGHT_FLAG_PIECE_CASTERS) when piece roots'
   * rows are among them.
   * @returns {Geometry|null}
   */
  commit(src, count, floats, tiles = null, pieces = false) {
    if (pieces) return this._commitPieces(src, count, floats, tiles);
    const f = floats | 0;
    const n = count | 0;
    const keep = n > this.capacity ? this.capacity : n;
    if (keep <= 0 || !src || keep * f > this.data.length) return null;
    this.copyIn(this.data, src, keep * f);
    this.rowsData = this.data;
    if (tiles !== null) {
      const data = this.data;
      for (let k = 0, at = GPU_KEYED_CASTER_FLOATS + 2; k < keep; k++, at += f) data[at] = tiles[k] + 1;
    }
    const ring = this._ring;
    this._ring = ring ^ 1;
    this._buffers[ring].update(keep * f * 4);
    const geometry = this.geometry(f > GPU_KEYED_CASTER_FLOATS, ring);
    geometry.instanceCount = keep;
    return geometry;
  }

  /**
   * DX-GPUANIM phase 6 step 7: commit for rows among which are piece roots the GPU expands (gpuPack.c casters_keyed_scan):
   * a root's row (frame word PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP · L) goes as L rows, layer j's frame word
   * PIECE_CAST_LAYER0 + j, every other row as it is, so the shadow programs cast each layer (spriteIndexed.js
   * PIECE_CAST_GLSL). The capacity counts the rows pre-render sent (characters, as maxSun and a lamp's casters do); the
   * layers go into rows of their own, which grow as they ask, with geometries of their own.
   * @returns {Geometry|null}
   */
  _commitPieces(src, count, floats, tiles) {
    const f = floats | 0;
    const n = count | 0;
    const keep = n > this.capacity ? this.capacity : n;
    if (keep <= 0 || !src || keep * f > src.length) return null;
    let rows = 0;
    for (let k = 0, at = 3; k < keep; k++, at += f) rows += rootLayers(floatFrameWord(src[at])) || 1;
    if (rows <= 0) return null;
    this._ensurePieceRows(rows * f);
    const data = this._pieceData;
    const tileAt = GPU_KEYED_CASTER_FLOATS + 2;
    let w = 0;
    for (let k = 0; k < keep; k++) {
      const at = k * f;
      const layers = rootLayers(floatFrameWord(src[at + 3]));
      if (layers === 0) {
        for (let i = 0; i < f; i++) data[w + i] = src[at + i];
        // E-395: a stamp row's light z, its lamp's tile + 1.
        if (tiles !== null) data[w + tileAt] = tiles[k] + 1;
        w += f;
        continue;
      }
      for (let j = 0; j < layers; j++) {
        for (let i = 0; i < f; i++) data[w + i] = src[at + i];
        data[w + 3] = frameWordFloat(PIECE_CAST_LAYER0 + j);
        if (tiles !== null) data[w + tileAt] = tiles[k] + 1;
        w += f;
      }
    }
    this.rowsData = data;
    const ring = this._pieceRing;
    this._pieceRing = ring ^ 1;
    this._pieceBuffers[ring].update(w * 4);
    const geometry = this._pieceGeometries[ring][f > GPU_KEYED_CASTER_FLOATS ? 1 : 0];
    geometry.instanceCount = rows;
    return geometry;
  }

  /** DX-GPUANIM phase 6 step 7: room for `floats` floats of expanded caster rows, the ring and its geometries made once. */
  _ensurePieceRows(floats) {
    if (this._pieceData.length >= floats) return;
    // Grown by half again at least, whole stamp rows: a frame or two of growth, not one a frame.
    const want = Math.max(floats, Math.ceil(this._pieceData.length * 1.5), 64 * GPU_KEYED_STAMP_FLOATS);
    this._pieceData = new Float32Array(Math.ceil(want / GPU_KEYED_STAMP_FLOATS) * GPU_KEYED_STAMP_FLOATS);
    if (this._pieceBuffers.length === 0) {
      this._pieceBuffers = this._ringBuffers(this._pieceData, `${this._label}-pieces`);
      this._pieceGeometries = this._pieceBuffers.map((buf) => [
        this._geometryFor(buf, GPU_KEYED_CASTER_FLOATS, false),
        this._geometryFor(buf, GPU_KEYED_STAMP_FLOATS, true),
      ]);
      return;
    }
    // A larger array: Pixi makes each buffer's GPU copy again, and the geometries over them stay.
    for (let r = 0; r < this._pieceBuffers.length; r++) this._pieceBuffers[r].data = this._pieceData;
    this.generation++;
  }

  /** A ring slot's geometry for keyed caster rows (the stamps' with `light`), made on first use. */
  geometry(light, ring = 0) {
    if (this._geometries === null) {
      this._geometries = this._buffers.map((buf) => [
        this._geometryFor(buf, GPU_KEYED_CASTER_FLOATS, false),
        this._geometryFor(buf, GPU_KEYED_STAMP_FLOATS, true),
      ]);
    }
    return this._geometries[ring & 1][light ? 1 : 0];
  }

  /**
   * A ring slot's keyed caster rows of `floats` floats: x and y, the key's slot, the frame a light sees, the shadow terms
   * and the caster's height (aInstShadow.w, DX-WORLD3D 1c: its Transform.z, px of height above the floor).
   */
  _geometryFor(buf, floats, light) {
    const ds = floats * 4;
    const attributes = {
      aQuad: { buffer: this._quad, format: 'float32x2' },
      aInstXY: { buffer: buf, format: 'float32x2', stride: ds, offset: 0, instance: true },
      aInstSlot: { buffer: buf, format: 'float32', stride: ds, offset: 8, instance: true },
      // DX-SHADOW3D (plan §17.2): the frame the light sees, 0 the sprite's own (pre-render writes it). B3: a u32 word in
      // the float's bits (gpuQueueLayout.js KEYED_FRAME_ID).
      aInstFrame: { buffer: buf, format: 'uint32', stride: ds, offset: 12, instance: true },
      aInstShadow: { buffer: buf, format: 'float32x4', stride: ds, offset: 16, instance: true },
    };
    if (light) attributes.aInstLight = { buffer: buf, format: 'float32x4', stride: ds, offset: GPU_KEYED_CASTER_FLOATS * 4, instance: true };
    const geometry = new Geometry({ attributes, indexBuffer: this._index });
    geometry.instanceCount = 0;
    return geometry;
  }

  _ringBuffers(data, label) {
    return [
      new Buffer({ data, usage: this._vertexUsage, label }),
      new Buffer({ data, usage: this._vertexUsage, label: label + '-ring' }),
    ];
  }

  /**
   * dst[0..floats) = src[0..floats). W30: by memory.copy when dst is in the arena and src in the shared memory the arena
   * copies from; else TypedArray.set.
   */
  copyIn(dst, src, floats) {
    if (this._copy !== null && dst.buffer === this._arenaBuffer && src.buffer === this._copySource) {
      this._copy(dst.byteOffset, src.byteOffset, floats * 4);
    } else {
      dst.set(src.subarray(0, floats));
    }
  }
}
