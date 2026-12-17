// The renderer's bitmaps of an atlas: its pages', as pictures, and its twin page's, as data.

/** A canvas's bitmap (an OffscreenCanvas gives its pixels up). */
function bitmapOf(canvas) {
  return typeof canvas.transferToImageBitmap === 'function' ? canvas.transferToImageBitmap() : createImageBitmap(canvas);
}

/** The bitmaps of a packed atlas's canvases, a page each, after anything read them back. */
export function pageBitmaps(canvases) {
  return Promise.all(canvases.map(bitmapOf));
}

/** The bitmaps of a packed atlas's canvases, copied: the canvases keep their pixels for what reads them after. */
export function copiedPageBitmaps(canvases) {
  return Promise.all(canvases.map((canvas) => createImageBitmap(canvas)));
}

/** A picture that holds data, not colour: no premultiplied alpha (it would round a height under a low A) and no colour space. */
export function dataBitmap(source) {
  return createImageBitmap(source, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
}

/**
 * The twin page's bitmap, from its texels.
 * @param {Uint8ClampedArray | null} texels null: no sheet has maps
 * @param {{ w: number, h: number } | null} size
 * @returns {Promise<ImageBitmap | null>}
 */
export async function mapsBitmapOf(texels, size) {
  return texels !== null ? dataBitmap(new ImageData(texels, size.w, size.h)) : null;
}
