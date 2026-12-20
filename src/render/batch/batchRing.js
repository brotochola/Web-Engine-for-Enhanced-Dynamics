/**
 * An InstancedSpriteBatch's instance streams on the GPU, a part the batch owns (F2): the ring's two buffers over the
 * batch's rows (`data`) and, for a split batch, two over its slot pairs (the slot copy), the geometries over each ring
 * slot, and the versions that say which ring slot holds which copy, so a by-row keyed frame sends a stream only where the
 * ring slot it draws from holds an older one (DX-ONEPATH). The CPU copies stay the batch's: it writes them and counts
 * each new one here (copiesChanged).
 */

import { Buffer, Geometry } from '../../vendor/pixi.min.js';
import { GPU_GBUF_FLOATS, GPU_INDEXED_SLOT_FLOATS } from '../gpuQueueLayout.js';

/**
 * The ring's two vertex buffers over one array (`label` and `label`-ring): the instances' rows, the indexed slots or the
 * G-buffer words (DX-GBUF); `usage` theirs (E-569: storage too for the streams WebGPU's opaque pass reads).
 * @param {Float32Array} data
 * @param {string} label
 * @param {number} usage
 * @returns {Buffer[]}
 */
export function ringBuffers(data, label, usage) {
  return [
    new Buffer({ data, usage, label }),
    new Buffer({ data, usage, label: label + '-ring' }),
  ];
}

export class BatchRing {
  /**
   * @param {object} o
   * @param {Float32Array} o.data the batch's rows (its CPU copy)
   * @param {Float32Array} o.slots the slot pairs' CPU copy (a split batch's; empty for a plain one)
   * @param {string} o.label
   * @param {number} o.rowUsage the rows' buffers' usage
   * @param {number} o.slotUsage the slots' buffers'
   * @param {boolean} o.split a split batch (keyed frames, drawn by queue row) or a plain one (its rows)
   * @param {number} o.strideBytes a plain row's bytes
   * @param {Buffer[]|null} o.gbuf DX-GBUF: the G-buffer words' ring (null: none), which the row geometries read
   */
  constructor({ data, slots, label, rowUsage, slotUsage, split, strideBytes, gbuf }) {
    this._strideBytes = strideBytes;
    this._gbuf = gbuf;
    /** The quad's corners and its two triangles, every geometry's (the opaque pass's too). */
    this.quad = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    this.index = [0, 1, 2, 0, 2, 3];
    /** The rows' buffers, a ring slot each. */
    this.rows = ringBuffers(data, label, rowUsage);
    /** The slot pairs' buffers (E-162: a split batch's frames are indexed), or null. */
    this.slots = split ? ringBuffers(slots, label + '-slots', slotUsage) : null;
    /** A plain batch's geometries, its rows for the plain program; a split batch draws with the keyed ones below. */
    this.geometries = split ? [] : this.rows.map((buf) => this._geometryFor(buf));
    /**
     * E-201: a keyed frame's geometries: the queue row from the pose buffer's first floats, the slot stream: the keyed
     * programs' attributes and no other (a program bound to a geometry with attributes it lacks makes Pixi warn, per pair).
     */
    this.rowGeometries = split ? this.rows.map((buf, r) => this._withGbuf(this._rowGeometryFor(buf, this.slots[r]), r)) : [];
    /** The ring slot the next upload draws from, and the one the last drew from (its gbuf buffer takes this frame's words). */
    this._next = 0;
    this.last = 0;
    /**
     * DX-ONEPATH: the row stream's version in the batch's rows and each ring slot's (-1: another kind of frame's rows); the
     * slot pairs' CPU copy's version and each ring slot's GPU copy's (-1: none).
     */
    this.rowsVersion = 0;
    this._ringRows = new Int32Array([-1, -1]);
    this.slotsVersion = 0;
    this._ringSlots = [-1, -1];
  }

  /** The batch wrote new rows and slots into its CPU copies: every ring slot's are older now. */
  copiesChanged() {
    this.slotsVersion++;
    this.rowsVersion++;
  }

  /**
   * A frame of `out` instances into the next ring slot, its geometry returned with that count. `byRow`: a keyed frame
   * (drawn by queue row: E-201), whose row stream and slot stream go up only when this ring slot's copy is older than the
   * CPU one (the statics are the texture's); false: a plain batch's rows (`stride` bytes each), which always go up, and
   * the ring slot then holds another kind of frame's rows.
   * @returns {Geometry}
   */
  commit(out, stride, byRow) {
    const ring = this._next;
    this._next = ring ^ 1;
    this.last = ring;
    if (!byRow) {
      this.rows[ring].update(out * stride);
      this._ringRows[ring] = -1;
    } else if (this._ringRows[ring] !== this.rowsVersion) {
      this.rows[ring].update(out * stride);
      this._ringRows[ring] = this.rowsVersion;
    }
    if (byRow) {
      if (this._ringSlots[ring] !== this.slotsVersion) {
        this.slots[ring].update(out * GPU_INDEXED_SLOT_FLOATS * 4);
        this._ringSlots[ring] = this.slotsVersion;
      }
    }
    const geometry = byRow ? this.rowGeometries[ring] : this.geometries[ring];
    geometry.instanceCount = out;
    return geometry;
  }

  /**
   * The batch's destroy: each geometry with every buffer it holds (the quad's and the index's it made from arrays, the
   * ring's, the G-buffer words' the batch made: Buffer.destroy may run twice), then the ring's own.
   */
  destroy() {
    const lists = [this.geometries, this.rowGeometries];
    for (let l = 0; l < lists.length; l++) {
      const geometries = lists[l];
      for (let r = 0; r < geometries.length; r++) geometries[r].destroy(true);
    }
    for (let r = 0; r < this.rows.length; r++) this.rows[r].destroy();
    if (this.slots !== null) for (let r = 0; r < this.slots.length; r++) this.slots[r].destroy();
  }

  /**
   * DX-GBUF: `geometry` with ring slot `ring`'s G-buffer words (aInstGbuf) when the batch carries them. Pixi files a
   * geometry's buffers as its attributes name them, so the words' stream is one more buffer; a WebGPU program that does
   * not read it still declares it (gbufAttributeWgsl), and a WebGL one leaves it unbound.
   */
  _withGbuf(geometry, ring) {
    if (this._gbuf === null) return geometry;
    geometry.addAttribute('aInstGbuf', {
      buffer: this._gbuf[ring],
      format: 'float32x3',
      stride: GPU_GBUF_FLOATS * 4,
      offset: 0,
      instance: true,
    });
    return geometry;
  }

  /** A plain batch's geometry over ring buffer `buf`: its rows, the plain program's attributes (a caster batch's shadow terms). */
  _geometryFor(buf) {
    const stride = this._strideBytes;
    const attributes = {
      aQuad: { buffer: this.quad, format: 'float32x2' },
      aInstXY: { buffer: buf, format: 'float32x2', stride, offset: 0, instance: true },
      aInstScale: { buffer: buf, format: 'float32x2', stride, offset: 8, instance: true },
      aInstAnchor: { buffer: buf, format: 'float32x2', stride, offset: 16, instance: true },
      aInstRotCS: { buffer: buf, format: 'float32x2', stride, offset: 24, instance: true },
      aInstDepth: { buffer: buf, format: 'float32', stride, offset: 32, instance: true },
      aInstTintBits: { buffer: buf, format: 'float32', stride, offset: 36, instance: true },
      aInstTexId: { buffer: buf, format: 'float32', stride, offset: 40, instance: true },
      aInstTileInv: { buffer: buf, format: 'float32x2', stride, offset: 44, instance: true },
      aInstTileOff: { buffer: buf, format: 'float32x2', stride, offset: 52, instance: true },
    };
    const geometry = new Geometry({ attributes, indexBuffer: this.index });
    geometry.instanceCount = 0;
    return geometry;
  }

  /**
   * E-201: a by-row keyed frame's geometry: each instance's queue row (aInstRow: DX-GPUANIM phase 6, a u32, row | layer
   * << 24) and slot (aInstSlot).
   */
  _rowGeometryFor(buf, slotBuf) {
    const geometry = new Geometry({
      attributes: {
        aQuad: { buffer: this.quad, format: 'float32x2' },
        aInstRow: { buffer: buf, format: 'uint32', stride: 4, offset: 0, instance: true },
        aInstSlot: { buffer: slotBuf, format: 'float32', stride: GPU_INDEXED_SLOT_FLOATS * 4, offset: 0, instance: true },
      },
      indexBuffer: this.index,
    });
    geometry.instanceCount = 0;
    return geometry;
  }
}
