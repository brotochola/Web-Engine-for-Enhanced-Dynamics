// SST-5: frames cut from pixels, as the packer reads a sheet's. The atlas worker (src/workers/atlasWorker.js) runs these, and
// the page when it has no worker. (The decal textures, every frame's RGBA, went with the CPU stamp: DX-GPUDECALS.)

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
