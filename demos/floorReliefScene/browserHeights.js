// The terrace's third way to its relief (floorLayout.js, TERRACE_WAYS): heights the page makes from the tileset's own
// pixels while the scene's module loads, handed to the engine as a tilemap's heightMap by URL. The engine needs nothing
// more than what a shipped map uses: a heightMap is a URL, and a page can make one (URL.createObjectURL of a PNG blob).
//
// What it shows is the quick way for a tileset that came without maps: dark is low (joints, grout, cracks), light is
// high (faces). It reads relief where the picture has it painted in, and is fooled where a dark stain is only colour.

/**
 * Heights from a tileset's pixels, tile by tile. A pixel's height is how much lighter it is than its neighbourhood: a
 * 3 x 3 blur of the luminance minus a wide one (so a paver's own tone does not lift it whole), both read inside the
 * pixel's own tile only, as the engine derives a tileset's normals inside each tile. Transparent pixels get height 0.
 * @param {Uint8ClampedArray|Uint8Array} rgba the tileset's pixels, straight alpha
 * @param {number} width
 * @param {number} height
 * @param {number} tile the tiles' size in px (square)
 * @param {{ wide?: number, contrast?: number }} [opts] the wide blur's radius in px; how many greys a luminance step makes
 * @returns {Uint8ClampedArray} RGBA, each pixel's grey its height (0..255, 128 = as light as around it), alpha 255
 */
export function heightsFromTileset(rgba, width, height, tile, { wide = 5, contrast = 4 } = {}) {
  const n = width * height;
  const luma = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const o = p * 4;
    luma[p] = rgba[o + 3] < 128 ? 0 : (0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]) / 255;
  }
  const out = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < height; y++) {
    const ty0 = y - (y % tile);
    const ty1 = Math.min(ty0 + tile, height) - 1;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      out[o + 3] = 255;
      if (rgba[o + 3] < 128) continue;
      const tx0 = x - (x % tile);
      const tx1 = Math.min(tx0 + tile, width) - 1;
      const fine = boxMean(luma, width, x, y, 1, tx0, ty0, tx1, ty1);
      const around = boxMean(luma, width, x, y, wide, tx0, ty0, tx1, ty1);
      const grey = Math.round(128 + 255 * contrast * (fine - around));
      out[o] = grey;
      out[o + 1] = grey;
      out[o + 2] = grey;
    }
  }
  return out;
}

/** The mean of `values` over the square of radius `r` round (x, y), cut to the tile [x0, x1] x [y0, y1]. */
function boxMean(values, width, x, y, r, x0, y0, x1, y1) {
  const xa = Math.max(x - r, x0);
  const xb = Math.min(x + r, x1);
  const ya = Math.max(y - r, y0);
  const yb = Math.min(y + r, y1);
  let sum = 0;
  for (let j = ya; j <= yb; j++) {
    for (let i = xa; i <= xb; i++) sum += values[j * width + i];
  }
  return sum / ((xb - xa + 1) * (yb - ya + 1));
}

/**
 * In a page: the tileset at `url` fetched, its heights made (heightsFromTileset) and encoded as a PNG, and a blob: URL
 * for it, to name as a heightMap. Elsewhere `fallback`: the engine's workers import the scene's module too, and so do
 * the Node tests, and neither loads assets. If making them fails, `fallback` too, with an error in the console.
 * @param {string} url the tileset
 * @param {number} tile its tiles' size in px
 * @param {string} fallback a height map shipped with it
 * @returns {Promise<string>}
 */
export async function heightMapUrlFromTileset(url, tile, fallback) {
  if (typeof document === 'undefined' || typeof OffscreenCanvas === 'undefined') return fallback;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const heights = heightsFromTileset(pixels, canvas.width, canvas.height, tile);
    context.putImageData(new ImageData(heights, canvas.width, canvas.height), 0, 0);
    return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }));
  } catch (error) {
    console.error(`Floor relief: no heights made from ${url}; the shipped height map stands in for them.`, error);
    return fallback;
  }
}
