// SST-5: frames cut from pixels: a sheet's as the packer reads them, and the decal textures (every frame's RGBA) of a drawn
// atlas. The atlas worker (src/workers/atlasWorker.js) runs these, and the page when it has no worker.

/**
 * A rectangle of RGBA pixels, as a canvas's getImageData returns it: what lies outside the read region is transparent.
 * @param {{ data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixels a region of an image
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @returns {Uint8ClampedArray} w × h × 4 bytes
 */
export function cutPixels(pixels, x, y, w, h) {
  const width = Math.max(0, w | 0);
  const height = Math.max(0, h | 0);
  const out = new Uint8ClampedArray(width * height * 4);
  const iw = pixels.width;
  const x0 = Math.max(x, pixels.x);
  const x1 = Math.min(x + width, pixels.x + iw);
  if (x1 <= x0) return out;
  const y0 = Math.max(y, pixels.y);
  const y1 = Math.min(y + height, pixels.y + pixels.height);
  const data = pixels.data;
  for (let row = y0; row < y1; row++) {
    const from = ((row - pixels.y) * iw + (x0 - pixels.x)) * 4;
    out.set(data.subarray(from, from + (x1 - x0) * 4), ((row - y) * width + (x0 - x)) * 4);
  }
  return out;
}

/**
 * The frame a sheet's picture was cut from, when its exporter trimmed it (TexturePacker's trimmed, spriteSourceSize and
 * sourceSize): its size, and where the picture lies in it. The picture itself when it was not trimmed.
 * @param {{ frame: { w: number, h: number }, spriteSourceSize?: { x: number, y: number }, sourceSize?: { w: number, h: number } }} frameData
 * @returns {{ x: number, y: number, w: number, h: number }}
 */
export function exportedFrame({ frame, spriteSourceSize: at, sourceSize: size }) {
  if (!at || !size || !(at.x >= 0 && at.y >= 0 && size.w >= at.x + frame.w && size.h >= at.y + frame.h)) {
    return { x: 0, y: 0, w: frame.w, h: frame.h };
  }
  return { x: at.x, y: at.y, w: size.w, h: size.h };
}

/**
 * The decal textures of an atlas, by textureId (SpriteSheetRegistry.getTextureId): each animation's first frame, then past
 * the animations every single frame's. Each frame is read once: an animation's id shares its first frame's pixels (the same
 * ArrayBuffer under both ids; nothing writes them, and a structured clone keeps one copy).
 * @param {import('./atlasTables.js').AtlasTables} atlas
 * @param {(x: number, y: number, w: number, h: number, page: number) => Uint8ClampedArray} readRect the atlas's pixels in a
 *   rectangle of a page (getImageData's, un-premultiplied), w × h × 4 bytes
 * @returns {Record<number, { width: number, height: number, rgba: ArrayBuffer }>}
 */
export function decalTexturesFrom(atlas, readRect) {
  const { animationCount, animationStart, frameCount, page, rect, textureFrame } = atlas;
  const textures = {};
  for (let f = 0; f < frameCount; f++) {
    const [x, y, width, height] = rect.subarray(f * 4, f * 4 + 4);
    textures[animationCount + f] = { width, height, rgba: readRect(x, y, width, height, page[f]).buffer };
  }
  for (let g = 0; g < animationCount; g++) {
    if (atlas.framesIn(g) > 0) textures[g] = { ...textures[animationCount + textureFrame[animationStart[g]]] };
  }
  return textures;
}

/** The ArrayBuffers of a set of decal textures, each once (a transfer list may not name one twice). */
export function decalTextureBuffers(textures) {
  return [...new Set(Object.values(textures || {}).map((t) => t.rgba))];
}

/** The decal textures of an atlas drawn into 2D contexts (willReadFrequently), one a page. */
export function decalTexturesOfPages(atlas, contexts) {
  return decalTexturesFrom(atlas, (x, y, w, h, page) => (w > 0 && h > 0
    ? contexts[page].getImageData(x, y, w, h).data
    : new Uint8ClampedArray(0)));
}

/**
 * The decal textures of a decoded atlas (a baked one's pages, the cache's): each page drawn once into a 2D canvas.
 * @param {Array<CanvasImageSource & { width: number, height: number }>} images a picture a page
 * @param {import('./atlasTables.js').AtlasTables} atlas
 * @param {(w: number, h: number) => { getContext: Function }} makeCanvas
 */
export function decalTexturesOfImages(images, atlas, makeCanvas) {
  return decalTexturesOfPages(atlas, images.map((image) => {
    const ctx = makeCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    return ctx;
  }));
}
