// Where each picture of an atlas goes: MaxRects (maxRectsPacker.js) into one page sized to them, or into several when one
// does not hold them.

import { MaxRectsPacker } from './maxRectsPacker.js';

/** Below this share of its bounding box filled by its frames (with their padding), an atlas is packed again (packAtlasImages). */
const PACK_REFILL_FILL = 0.7;
/** The second bin's first size: a square of this many times the frames' padded area. */
const PACK_REFILL_START = 1.25;

/**
 * Places the atlas's images, in their order (largest first), with MaxRectsPacker: in the maxWidth × maxHeight bin; and,
 * when the atlas that gives is under PACK_REFILL_FILL full (many small frames, which the packer spreads over a large bin:
 * a .lpc character's 1 395 pieces came out 714 × 2 028 px, 45 % full), again in a square bin sized to them
 * (PACK_REFILL_START times their padded area, grown 5 % until all fit, within the maximum). The one with fewer texels is
 * kept. An atlas packed well the first time (the Buenos Aires demo's, 83 %) is packed once, as before.
 * DX-ONEPATH step 5: images that do not all fit the bin go on pages, each a maxWidth × maxHeight bin (placeAtlasPages:
 * each image on the first page it fits, a new page when none holds it), the layers of one texture array.
 * @param {Array<{ width: number, height: number, fullName?: string }>} images
 * @param {number} maxWidth a page's
 * @param {number} maxHeight
 * @param {number} padding
 * @returns {{ rects: Array<{ x: number, y: number, width: number, height: number, page: number }>, width: number,
 *   height: number, pages: Array<{ width: number, height: number }> }} width and height: the largest page's (each page's
 *   frames' bounding box in `pages`)
 */
export function packAtlasImages(images, maxWidth, maxHeight, padding) {
  const sizes = sizesOf(images);
  const first = placeAtlasImages(sizes, maxWidth, maxHeight, padding);
  if (first.failed >= 0) return placeAtlasPages(images, maxWidth, maxHeight, padding);
  let area = 0;
  let widest = 0;
  let tallest = 0;
  for (const d of images) {
    area += (d.width + padding) * (d.height + padding);
    if (d.width > widest) widest = d.width;
    if (d.height > tallest) tallest = d.height;
  }
  if (area >= PACK_REFILL_FILL * first.width * first.height) return first;
  let side = Math.ceil(Math.sqrt(area * PACK_REFILL_START));
  for (;;) {
    const w = Math.min(maxWidth, Math.max(side, widest + padding));
    const h = Math.min(maxHeight, Math.max(side, tallest + padding));
    const next = placeAtlasImages(sizes, w, h, padding);
    if (next.failed < 0) return next.width * next.height < first.width * first.height ? next : first;
    if (w === maxWidth && h === maxHeight) return first;
    side = Math.ceil(side * 1.05);
  }
}

/**
 * N-488: an atlas's sides are multiples of this (2^6, past its frames' bounding box, transparent), so the GPU's mip
 * levels 1-6 halve it exactly: each texel of a level is the mean of the four under it in the level above, at the same
 * place, wherever a frame sits. With a side that is not (an odd height, say), generateMipmap's floor(size / 2) levels,
 * read through coordinates normalised by the atlas's size, drift against the frames by up to a texel of the level above
 * (most at the far side of the atlas), and a sprite drawn smaller than its frame changed when the atlas only grew a row
 * (light3dCompare ?still=1 at 630 619 px).
 */
export const ATLAS_MIP_ALIGN = 64;

/**
 * N-488: an atlas side of `used` texels (its frames' bounding box) rounded up to ATLAS_MIP_ALIGN, within `max` (a
 * maximum that is not a multiple of it gives the maximum itself).
 * @param {number} used
 * @param {number} max
 * @returns {number}
 */
export function mipAlignedSide(used, max) {
  const aligned = Math.ceil(Math.max(1, used) / ATLAS_MIP_ALIGN) * ATLAS_MIP_ALIGN;
  return aligned <= max ? aligned : Math.max(used, max);
}

/** Each image's width and height, as MaxRectsPacker.insertAll takes them. */
function sizesOf(images) {
  const sizes = new Float64Array(images.length * 2);
  for (let k = 0; k < images.length; k++) {
    sizes[2 * k] = images[k].width;
    sizes[2 * k + 1] = images[k].height;
  }
  return sizes;
}

/**
 * Every image (its width and height in `sizes`) into a binW × binH bin, in order: the rectangles (page 0) and their
 * bounding box, or the first that did not fit.
 */
function placeAtlasImages(sizes, binW, binH, padding) {
  const corners = new MaxRectsPacker(binW, binH, padding).insertAll(sizes, true);
  const rects = new Array(sizes.length >> 1);
  const page = { width: 0, height: 0 };
  let failed = -1;
  for (let k = 0; k < rects.length && failed < 0; k++) {
    if (corners[2 * k] < 0) failed = k;
    else rects[k] = rectOnPage(corners, k, sizes[2 * k], sizes[2 * k + 1], 0, page);
  }
  return { rects, width: page.width, height: page.height, failed, pages: [page] };
}

/** The k-th corner's rectangle, of page `p`, whose bounding box (`page`) grows to hold it. */
function rectOnPage(corners, k, width, height, p, page) {
  const x = corners[2 * k];
  const y = corners[2 * k + 1];
  if (x + width > page.width) page.width = x + width;
  if (y + height > page.height) page.height = y + height;
  return { x, y, width, height, page: p };
}

/**
 * DX-ONEPATH step 5: the most pages an atlas has: the layers a texture array is sure to hold (WebGL 2's least
 * MAX_ARRAY_TEXTURE_LAYERS, WebGPU's default maxTextureArrayLayers), and what the texture table's page keeps exactly
 * (instancedSpriteBatch.js TEX_LUT_PAGE_STRIDE).
 */
export const ATLAS_MAX_PAGES = 256;

/**
 * DX-ONEPATH step 5: images on pages of binW × binH, in order: each on the first page it fits, a new page when none holds
 * it. A page at a time: what one leaves goes to the next, in the same order.
 * @returns {{ rects: Array<{ x: number, y: number, width: number, height: number, page: number }>, width: number,
 *   height: number, pages: Array<{ width: number, height: number }> }}
 */
export function placeAtlasPages(images, binW, binH, padding) {
  const pages = [];
  const rects = new Array(images.length);
  for (let left = images.map((_, k) => k); left.length > 0;) {
    if (pages.length === ATLAS_MAX_PAGES) {
      throw new Error(`The atlas needs more than ${ATLAS_MAX_PAGES} pages of ${binW}x${binH} px, the most a texture array holds.`);
    }
    const corners = new MaxRectsPacker(binW, binH, padding).insertAll(sizesOf(left.map((k) => images[k])));
    if (corners[0] < 0) {
      const d = images[left[0]];
      throw new Error(`The atlas cannot hold "${d.fullName}" (${d.width}x${d.height} px): its pages are ${binW}x${binH} ` +
        '(assets.maxAtlasWidth and maxAtlasHeight, within the GPU\'s largest texture).');
    }
    const page = { width: 0, height: 0 };
    left = left.filter((k, i) => {
      if (corners[2 * i] < 0) return true;
      rects[k] = rectOnPage(corners, i, images[k].width, images[k].height, pages.length, page);
      return false;
    });
    pages.push(page);
  }
  const widest = (side) => pages.reduce((most, page) => Math.max(most, page[side]), 0);
  return { rects, width: widest('width'), height: widest('height'), pages };
}
