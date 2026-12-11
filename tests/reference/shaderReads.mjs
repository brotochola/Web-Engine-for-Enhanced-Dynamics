// What the shaders read out of the engine's textures and words, in JS, for the tests (N-303): the engine writes these and
// only GLSL and WGSL read them back.
import { TEX_LUT_FLAGS_PER_ROW } from '../../src/render/frameBase.js';
import { GBUF_FLAGS, GBUF_FLAGS_SHIFT, GBUF_ID_MASK, GBUF_SELF_SHIFT, GBUF_UNSHADED_BIT } from '../../src/render/gbufWord.js';
import { TEX_LUT_GROUP_TEXELS, TEX_LUT_RGBA_WIDTH } from '../../src/render/instancedSpriteBatch.js';

/** The frames a row of a texture table `width` texels wide holds (what the shaders' lutPerRow computes). */
export function textureLutPerRow(width) {
  return width > TEX_LUT_GROUP_TEXELS ? Math.floor((width * TEX_LUT_FLAGS_PER_ROW) / TEX_LUT_GROUP_TEXELS) : Math.floor(width / TEX_LUT_RGBA_WIDTH);
}

/** A G-buffer word's parts (gbufWord.js): { id, normals, floor, unshaded, selfShadow }. */
export function decodeGbufWord(word) {
  const w = word >>> 0;
  return {
    id: w & GBUF_ID_MASK,
    normals: (w >>> GBUF_FLAGS_SHIFT) & 3,
    floor: ((w >>> GBUF_FLAGS_SHIFT) & GBUF_FLAGS.FLOOR) !== 0,
    unshaded: ((w >>> GBUF_UNSHADED_BIT) & 1) !== 0,
    selfShadow: (w >>> GBUF_SELF_SHIFT) & 3,
  };
}

/**
 * A byte of a normal map as the light pass reads it: the bytes 127 and 128 both read 0 (a shader writing 0.5 lands on
 * either, as the GPU rounds 127.5), so a flat normal is exactly flat.
 */
export function decodeNormalByte(b) {
  const d = b - 127.5;
  return Math.abs(d) <= 0.5 ? 0 : d / 127.5;
}

/**
 * A tile's normal as its tilemap cell draws it, Tiled's flips applied (tilemapGidNormal's twin, for the tests): the
 * pixel at a cell's (u, v) shows its tile's texel at D, then H, then V of it (tilemapGid.frag.glsl), so the picture's
 * gradient there is the tile's taken through V, then H, then D. x right and y up, as the page holds them.
 * @param {number} nx
 * @param {number} ny y up
 * @param {number} raw the cell's GID with Tiled's flip bits (H 0x80000000, V 0x40000000, D 0x20000000)
 * @param {number[]|Float32Array} out x, y
 */
export function tileNormalInCell(nx, ny, raw, out) {
  let x = nx;
  let y = -ny; // y down, as the cell's uv
  if ((raw & 0x40000000) !== 0) y = -y;
  if ((raw & 0x80000000) !== 0) x = -x;
  if ((raw & 0x20000000) !== 0) {
    const t = x;
    x = y;
    y = t;
  }
  out[0] = x;
  out[1] = -y;
  return out;
}

/**
 * The northmost floor y where a footprint's boundary crosses x (floor px around the anchor): where a cell of the frame at
 * that x, swept north at its own height, ends (the light bench's heightmap solid). Infinity when the boundary does not
 * cross x. The shaders' footprintNorth.
 * @param {Array<[number, number]>} poly
 * @param {number} x
 */
export function footprintNorthY(poly, x) {
  let ym = Infinity;
  const n = poly.length;
  for (let k = 0; k < n; k++) {
    const p = poly[k];
    const q = poly[k + 1 < n ? k + 1 : 0];
    if (x >= Math.min(p[0], q[0]) && x <= Math.max(p[0], q[0]) && Math.abs(q[0] - p[0]) > 1e-4) {
      const y = p[1] + ((x - p[0]) / (q[0] - p[0])) * (q[1] - p[1]);
      if (y < ym) ym = y;
    }
  }
  return ym;
}
