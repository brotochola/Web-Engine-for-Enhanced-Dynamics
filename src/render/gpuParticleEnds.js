// DX-GPUBULLETS: the bullets' ends on the GPU (gpuParticleLayout.js GPU_ENDS), what the particle shaders read to stop a
// bullet's head where it hit. The misc worker writes the table in shared memory (bulletEnds.js) and lists each slot
// it wrote in a ring; once a frame the renderer sends the rows the ring lists since the last frame, as one span (or the
// whole table when it was away for longer than the ring holds). Every particle program binds it: a scene without bullets
// binds a table of one slot that nothing reads.

import { GpuRingArray } from './gpuRingArray.js';
import { BULLET_ENDS, bindBulletEnds } from '../util/bulletEnds.js';
import { GPU_ENDS } from '../util/gpuParticleLayout.js';

/** The table as the GPU keeps it: two words a slot, 1 << ROW_SHIFT slots a texture row on WebGL. */
export const ENDS_SHAPE = Object.freeze({ format: 'r32uint', channels: 1, texels: GPU_ENDS.WORDS, rowShift: GPU_ENDS.ROW_SHIFT });

export class GpuParticleEnds {
  /**
   * @param {SharedArrayBuffer|null} sab the bullets' ends (bulletEnds.js), or null: a scene without bullets
   * @param {import('./gpuRingArray.js').RingTextures|null} textures WebGL's; null draws with WebGPU
   */
  constructor(sab, textures) {
    this.ends = sab ? bindBulletEnds(sab) : null;
    const table = this.ends !== null ? this.ends.table : new Uint32Array(GPU_ENDS.WORDS);
    this.array = new GpuRingArray(table, ENDS_SHAPE, 'gpu-particle-ends', textures);
    /** What the shaders bind. */
    this.source = this.array.source;
    /** The ring's count this renderer has sent up to. */
    this._sent = 0;
    this._slots = table.length / GPU_ENDS.WORDS;
    // What it holds now (and on WebGL the texture's storage); a WebGPU buffer gets only what was sent (E-660).
    this.array.send(0, this._slots);
  }

  /** The rows written since the last frame, to the GPU. */
  update() {
    const ends = this.ends;
    if (ends === null) return;
    const written = Atomics.load(ends.header, BULLET_ENDS.WRITTEN) >>> 0;
    const fresh = (written - this._sent) >>> 0;
    if (fresh === 0) return;
    let low = this._slots;
    let high = -1;
    if (fresh > ends.ringSlots) {
      low = 0;
      high = this._slots - 1;
    } else {
      const ring = ends.ring;
      const mask = ends.ringSlots - 1;
      for (let k = this._sent; k !== written; k = (k + 1) >>> 0) {
        const slot = ring[k & mask];
        if (slot < low) low = slot;
        if (slot > high) high = slot;
      }
    }
    this._sent = written;
    if (high >= low) this.array.send(low, high - low + 1);
  }

  destroy() {
    this.array.destroy();
    this.ends = null;
  }
}
