// What the benches of the atlas's two kernels time, in Node (atlasPackMicrobench.mjs, atlasFrameScanMicrobench.mjs) and in
// Chrome (chrome/atlasKernels.mjs): a pack of an atlas's rectangles, and a sheet of characters to scan. Browser-safe.
import { decodeAtlasFile } from '../../src/core/atlas/atlasFile.js';
import { mulberry32 } from './benchMath.js';

/**
 * A baked atlas's distinct rectangles in the order the pack places them (largest side first), for an 8192 px page.
 * @param {ArrayBuffer} bytes its bigAtlas.bin
 */
export async function rectsOfBakedAtlas(bytes, rects = Infinity) {
  const { atlas } = await decodeAtlasFile(bytes, 'the atlas');
  const seen = new Map();
  for (let frame = 0; frame < atlas.frameCount; frame++) {
    const [x, y, w, h] = atlas.rect.subarray(frame * 4, frame * 4 + 4);
    seen.set(`${atlas.page[frame]},${x},${y}`, [w, h]);
  }
  const sizes = [...seen.values()].sort((a, b) => Math.max(...b) - Math.max(...a)).slice(0, rects).flat();
  return { width: 8192, height: 8192, padding: 2, sizes, count: sizes.length >> 1 };
}

/** Packs `data` with `Packer`; returns placements [x, y, …] (-1 where a rectangle did not fit) and how many free rectangles are left. */
export function packAtlasRects(Packer, data, count = data.count) {
  const packer = new Packer(data.width, data.height, data.padding);
  const sizes = data.sizes.slice(0, 2 * count);
  if (typeof packer.insertAll === 'function') return { placed: packer.insertAll(sizes), free: packer.freeCount };
  const placed = new Int32Array(2 * count).fill(-1);
  for (let i = 0; i < 2 * count; i += 2) {
    const r = packer.insert(sizes[i], sizes[i + 1]);
    if (r !== null) placed.set([r.x, r.y], i);
  }
  return { placed, free: packer.freeCount };
}

/**
 * A character's sheet as an .lpc gives it: 13 columns of 64 px frames, each a figure of about 26 x 46 px, solid, with a
 * soft edge of one texel and a shadow of half alpha at its feet.
 */
export function characterSheet(rows, seed = 1) {
  const r = mulberry32(seed);
  const width = 13 * 64;
  const height = rows * 64;
  const data = new Uint8ClampedArray(width * height * 4);
  const frames = [];
  for (let k = 0; k < 13 * rows; k++) {
    const x = (k % 13) * 64;
    const y = Math.floor(k / 13) * 64;
    frames.push({ x, y, w: 64, h: 64 });
    const cx = 32 + r() * 6 - 3;
    const halfWidth = 11 + r() * 4;
    const top = 12 + r() * 4;
    for (let row = Math.ceil(top); row < 62; row++) {
      const half = halfWidth * (row < top + 14 ? 0.7 : 1) * (0.85 + r() * 0.15);
      for (let col = Math.ceil(cx - half - 1); col <= cx + half + 1; col++) {
        const at = ((y + row) * width + x + col) * 4;
        const edge = half - Math.abs(col - cx);
        data[at] = r() * 256;
        data[at + 1] = r() * 256;
        data[at + 2] = r() * 256;
        data[at + 3] = row > 59 ? 128 : edge > 0 ? 255 : 90;
      }
    }
  }
  return { pixels: { data, x: 0, y: 0, width, height }, frames };
}
