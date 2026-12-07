import WEED from '/src/index.js';

const { SharedResource } = WEED;

// The street's granite grain: 64 x 64 bytes of noise in shared memory, which the scene writes once and copies into the
// street layer's picture `grain` (Layer.updateTexture copies from a SharedResource). Both of the layer's fragments read
// it: the colour speckles and mottles the stones with it, the normalFragment bumps their faces with the same values.

export const GRAIN_SIZE = 64;

export class StreetGrain extends SharedResource {
  static schema = {
    grain: { type: Uint8Array, length: GRAIN_SIZE * GRAIN_SIZE },
  };
}

/**
 * Fills `out` (GRAIN_SIZE² bytes) with white noise from a fixed seed, the same on every load.
 * @param {Uint8Array} out
 */
export function fillGrain(out) {
  let h = 0x9e3779b9;
  for (let i = 0; i < out.length; i++) {
    // xorshift32: cheap, and plenty for a granite's speckle.
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    out[i] = (h >>> 0) & 255;
  }
  return out;
}
