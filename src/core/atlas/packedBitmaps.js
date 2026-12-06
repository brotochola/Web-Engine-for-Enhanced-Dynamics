// The renderer's bitmaps of a packed atlas (atlasBuild.js buildBigAtlas's result), in the atlas worker or on the page.

/** A canvas's bitmap (an OffscreenCanvas gives its pixels up). */
function bitmapOf(canvas) {
  return typeof canvas.transferToImageBitmap === 'function' ? canvas.transferToImageBitmap() : createImageBitmap(canvas);
}

/**
 * The atlas from its pages' canvases (after anything read them back: an OffscreenCanvas gives its pixels up), a bitmap a
 * page (DX-ONEPATH step 5), the twin page from its texels as data: no premultiplied alpha, no colour space (a 2D canvas
 * would round a height under a low A).
 * @param {{ canvases: Array<HTMLCanvasElement | OffscreenCanvas>, mapsTexels: Uint8ClampedArray | null, mapsSize: { w: number, h: number } | null }} packed
 * @returns {Promise<{ imageBitmaps: ImageBitmap[], mapsBitmap: ImageBitmap | null }>}
 */
export async function packedBitmaps(packed) {
  const imageBitmaps = await Promise.all(packed.canvases.map(bitmapOf));
  const mapsBitmap = packed.mapsTexels && packed.mapsSize
    ? await createImageBitmap(new ImageData(packed.mapsTexels, packed.mapsSize.w, packed.mapsSize.h), {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    })
    : null;
  return { imageBitmaps, mapsBitmap };
}
