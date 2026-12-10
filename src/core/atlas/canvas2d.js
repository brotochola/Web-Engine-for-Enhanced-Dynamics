// A 2D canvas on any thread: the page's own canvas element where there is a document (as util/utils.js create2dCanvas
// makes one), an OffscreenCanvas in a worker. Here so the atlas modules a worker loads do not import utils.js (and with
// it GameObject's whole graph).

/**
 * @param {number} width
 * @param {number} height
 * @returns {HTMLCanvasElement | OffscreenCanvas}
 */
export function makeCanvas2d(width = 1, height = 1) {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  if (typeof document !== 'undefined' && document.createElement) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  throw new Error('No canvas API available');
}

/**
 * A canvas holding an image (an ImageBitmap, a Blob's decode), for what reads a whole atlas on demand (the inspector,
 * its download).
 * @param {ImageBitmap | Blob} source
 * @returns {Promise<HTMLCanvasElement | OffscreenCanvas>}
 */
export async function canvasOf(source) {
  const image = typeof Blob !== 'undefined' && source instanceof Blob ? await createImageBitmap(source) : source;
  const canvas = makeCanvas2d(image.width, image.height);
  canvas.getContext('2d').drawImage(image, 0, 0);
  if (image !== source) image.close?.();
  return canvas;
}

/**
 * An image's RGBA pixels in a rectangle, clamped to the image, read back once: { data, x, y, width, height }, where
 * data holds the rows of the clamped rectangle.
 */
export function readImagePixels(img, rx = 0, ry = 0, rw = img.width, rh = img.height) {
  // DX-PRISM: maps made at build (prismMapsFor) come as pixels already read, a region of their sheet: cutPixels reads
  // any rectangle of it, outside it transparent.
  if (isReadPixels(img)) return img;
  const x = Math.max(0, Math.floor(rx));
  const y = Math.max(0, Math.floor(ry));
  const width = Math.max(1, Math.min(img.width, Math.ceil(rx + rw)) - x);
  const height = Math.max(1, Math.min(img.height, Math.ceil(ry + rh)) - y);
  const canvas = makeCanvas2d(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, x, y, width, height, 0, 0, width, height);
  return { data: ctx.getImageData(0, 0, width, height).data, x, y, width, height };
}

/** Whether `img` is pixels already read ({ data, x, y, width, height }, readImagePixels' shape), not an image. */
function isReadPixels(img) {
  return img.data instanceof Uint8ClampedArray && typeof img.x === 'number' && typeof img.y === 'number';
}
