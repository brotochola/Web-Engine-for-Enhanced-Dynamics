/**
 * E-496: the maps table, a texture of its own beside the texture table (instancedSpriteBatch.js textureLutLayout): one
 * RGBA32F texel a textureId, read by the passes that read the twin page (the G-buffer's, pixel depth, the sun's and the
 * lamps' columns, the glow):
 * - x, y: the offset from the frame's rectangle in the atlas to its window in the twin page, in texels (a frame's twin texel
 *   is its atlas texel plus this: twinTexel.js twinCoord);
 * - z: the frame's marks, MAPS_* below (0: no maps at all);
 * - w: 0.
 * Every frame has its own window, also where several share a rectangle of the twin (the sheets that name the same map
 * files: their trims differ). The texture table's layout stays as every other reader has it (the shaders' lutPerRow).
 *
 * The atlas's tables give each frame with maps its window (atlasTables.js mapsAt, the twin page's texel of the frame's top
 * left) and every frame these marks (flags).
 */

import { HEIGHT_UNITS } from './spriteMaps.js';

/** The frame has a window in the twin page (its texels say where it has a map: twinTexel.js twinPresent). */
export const MAPS_TWIN = 1;
/** Its sheet has a height map: the twin's heights are the pixels' heights above the floor. */
export const MAPS_HEIGHTS = 2;
/**
 * DX-RELIEF: its sheet has a relief map and no height map: the twin's heights are how far the shape bulges (its normals
 * come from them), and its height above the floor is its surface's (a card standing on its foot, or the floor).
 */
export const MAPS_RELIEF = 4;
/** DX-UNSHADED: its sheet is unshaded (no light touches its pixels): a mark without a window. */
export const MAPS_UNSHADED = 8;
const MAPS_MARKS = MAPS_TWIN | MAPS_HEIGHTS | MAPS_RELIEF | MAPS_UNSHADED;

/** Texels of zeros around each rectangle of the twin page: 1 for the Sobel's taps, 2 and even for E-497's half resolution. */
export const TWIN_PAD = 2;

/** The table's most rows: the texture table's (N-111), so it uploads on every GPU. */
export const MAPS_TABLE_MAX_ROWS = 2048;

/**
 * The table's texture for `count` textureIds: `width` texels a row (1 until count passes `maxRows`), `height` rows;
 * textureId t at (t % width, t / width).
 * @param {number} count
 * @param {number} [maxRows]
 * @returns {{ width: number, height: number }}
 */
export function mapsTableLayout(count, maxRows = MAPS_TABLE_MAX_ROWS) {
  const n = Math.max(1, count | 0);
  const width = Math.ceil(n / maxRows);
  return { width, height: Math.ceil(n / width) };
}

/**
 * The table's texels for an atlas's textures, at the layout mapsTableLayout gives; the slots past them stay 0.
 * @param {import('../core/atlas/atlasTables.js').AtlasTables | null} atlas null: a table of nothing
 * @returns {{ data: Float32Array, width: number, height: number, mapped: number, heights: number, peaks: Float32Array }}
 *   mapped: the textureIds with a window; heights: those marked MAPS_HEIGHTS (E-500: with none, no instance's frame has
 *   heights); peaks (E-461, on the CPU only): each textureId's highest height in px (Infinity where the atlas does not say)
 */
export function packMapsTable(atlas) {
  const n = atlas === null ? 0 : atlas.textureCount;
  const { width, height } = mapsTableLayout(n);
  const data = new Float32Array(width * height * 4);
  const peaks = new Float32Array(n);
  const peakOf = atlas !== null && atlas.mapsPeak ? atlas.mapsPeak : null;
  let mapped = 0;
  let heights = 0;
  for (let t = 0; t < n; t++) {
    const frame = atlas.textureFrame[t];
    peaks[t] = peakOf !== null ? peakOf[frame] / HEIGHT_UNITS : Infinity;
    const marks = atlas.flags[frame] & MAPS_MARKS;
    if (marks === 0) continue;
    data[t * 4 + 2] = marks;
    if ((marks & MAPS_TWIN) === 0) continue;
    data[t * 4] = atlas.mapsAt[frame * 2] - atlas.rect[frame * 4];
    data[t * 4 + 1] = atlas.mapsAt[frame * 2 + 1] - atlas.rect[frame * 4 + 1];
    mapped++;
    if ((marks & MAPS_HEIGHTS) !== 0) heights++;
  }
  return { data, width, height, mapped, heights, peaks };
}

/** A size rounded up to an even number of texels (E-497's half resolution). */
export function evenTexels(n) {
  return (n + 1) & ~1;
}
