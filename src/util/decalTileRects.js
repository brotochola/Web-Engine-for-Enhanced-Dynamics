/**
 * E-202b: the part of each decal tile changed since Pixi last uploaded it, so Pixi uploads that rectangle, not the tile.
 * One i32 a tile in a SharedArrayBuffer beside the dirty flags (buffers.decalsTilesRect), in the stamp kernel's form
 * (wasm/decalStamp.c rect_word): in units of 2^decalRectShift(tilePixels) pixels, the bytes 255 - x0, 255 - y0, x1, y1
 * from the low one, the corners inclusive. The union of two is each byte's max; 0 is no rectangle and -1 the whole tile.
 *
 * The writers (the particle worker's stamp flush, a save's load on the main thread) grow a tile's rectangle before they
 * set its dirty flag; Pixi claims the flag, then takes the rectangle (exchanging it for 0), then reads the pixels. A
 * stamp that lands between those steps is in the rectangle Pixi takes or in the next one, whose flag it sets again.
 */

/** A tile's whole rectangle. */
export const DECAL_RECT_WHOLE = -1;

/** The unit of a rectangle's corners, as a shift: a unit index of a tile of `tilePixels` fits a byte. */
export function decalRectShift(tilePixels) {
  let shift = 0;
  while (((tilePixels - 1) >> shift) > 255) shift++;
  return shift;
}

/** Tile `i`'s rectangle grown by `word` (each byte's max), atomically: two writers' rectangles both stay. */
export function growDecalTileRect(rects, i, word) {
  let old = Atomics.load(rects, i);
  for (;;) {
    const grown =
      Math.max(old & 0xff, word & 0xff) |
      (Math.max((old >>> 8) & 0xff, (word >>> 8) & 0xff) << 8) |
      (Math.max((old >>> 16) & 0xff, (word >>> 16) & 0xff) << 16) |
      (Math.max(old >>> 24, word >>> 24) << 24);
    if (grown === old) return;
    const seen = Atomics.compareExchange(rects, i, old, grown);
    if (seen === old) return;
    old = seen;
  }
}
