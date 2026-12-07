/**
 * DX-FLOORNORMALS: the floor's relief in the light. A floor layer under the entities can bring normals: a tilemap whose
 * assets entry has a `normalMap` or a `heightMap` (assets.tilemaps.<name>), or a worldRect shader floor whose shader has
 * a `normalFragment`. The renderer then draws those layers' normals into a target of their own, the face map's size and
 * place (lighting.js _renderFloorNormals), and the light pass tilts each lamp's and the sun's light on the floor by them
 * (lightingBasic's FLOORNORMALS block). No switch: on when a floor layer brings maps.
 *
 * What the floor normal target holds (RGBA8): RGB a normal in the picture's space, as a tile normal map holds it (x right,
 * y up the picture, z out of the floor; each component as n · 0.5 + 0.5, flat = 128, 128, 255), and A 1 where a layer
 * with maps drew. The picture's y is the floor's foreshortened (config.camera.floorScaleY), so the light pass turns a
 * normal into the floor's space with that scale. Heights only feed the normals: the floor stays at height 0 in the light.
 *
 * The relief lives at the light pass's resolution: where a light texel covers more than FLOOR_RELIEF_GONE_TEXEL world px
 * it can no longer be seen and would shimmer, so it fades out from FLOOR_RELIEF_FULL_TEXEL (floorReliefStrength), and the
 * target is not drawn once it is gone.
 */

import { normalsFromHeight, opaqueMask, readHeights } from './spriteMaps.js';

/** World px a light texel covers up to which the floor's relief shows whole. */
export const FLOOR_RELIEF_FULL_TEXEL = 2;
/** World px a light texel covers from which the floor's relief is gone (and its target is not drawn). */
export const FLOOR_RELIEF_GONE_TEXEL = 4;

/**
 * How much of the floor's relief shows, 0..1, from the world px a light texel covers (1 / (zoom · resolution)).
 * @param {number} zoom the camera's
 * @param {number} lightResolution lighting.resolution (the light pass's share of the canvas)
 */
export function floorReliefStrength(zoom, lightResolution) {
  const scale = zoom * lightResolution;
  if (!(scale > 0)) return 0;
  const texel = 1 / scale;
  const t = (FLOOR_RELIEF_GONE_TEXEL - texel) / (FLOOR_RELIEF_GONE_TEXEL - FLOOR_RELIEF_FULL_TEXEL);
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

/**
 * Whether a tilemap's assets entry brings maps for the floor (normalMap or heightMap).
 * @param {object|null|undefined} entry assets.tilemaps.<name>
 */
export function tilemapHasMaps(entry) {
  return !!(entry && (entry.normalMap || floorHeightSpec(entry)));
}

/**
 * A tilemap entry's heightMap as { url, gray }: a string is R·256 + G in 1/64 px (gray 0), `{ png, gray }` a greyscale
 * picture whose white is `gray` px (a sheet's heightMap, spriteMaps.js readHeights). Null without one.
 * @param {object|null|undefined} entry
 * @returns {{ url: string, gray: number } | null}
 */
export function floorHeightSpec(entry) {
  const spec = entry && entry.heightMap;
  if (typeof spec === 'string' && spec) return { url: spec, gray: 0 };
  if (spec && typeof spec === 'object' && typeof spec.png === 'string' && spec.png) {
    const gray = Number(spec.gray);
    return { url: spec.png, gray: gray > 0 && Number.isFinite(gray) ? gray : 0 };
  }
  return null;
}

/**
 * Whether a scene's floor brings maps, which turns floor normals on (no switch): a tilemap whose tileset got a normal
 * page (its assets entry's normalMap or heightMap, loaded), or a shader floor (worldRect) with a normalFragment.
 * @param {Record<string, { normalSource?: object|null }>|null|undefined} tilemaps the renderer's tilemap assets
 * @param {{ layers?: Array<object|null> }|null|undefined} metadata the layers' metadata
 */
export function floorBringsMaps(tilemaps, metadata) {
  if (tilemaps) {
    for (const id in tilemaps) if (tilemaps[id] && tilemaps[id].normalSource) return true;
  }
  const layers = metadata && metadata.layers;
  if (!layers) return false;
  for (let i = 0; i < layers.length; i++) {
    const m = layers[i];
    if (m && !m.builtIn && m.worldRect && m.shaderNormalFragment) return true;
  }
  return false;
}

/**
 * The checks at load for a tilemap's maps: what is wrong, or null.
 * @param {string} name the tilemap's
 * @param {object} entry assets.tilemaps.<name>
 * @returns {string|null}
 */
export function tilemapMapsProblem(name, entry) {
  if (!entry) return null;
  if (entry.normalMap !== undefined && (typeof entry.normalMap !== 'string' || !entry.normalMap)) {
    return `assets.tilemaps.${name}.normalMap is the URL of a PNG twin of its tileset, not ${JSON.stringify(entry.normalMap)}`;
  }
  const h = entry.heightMap;
  if (h !== undefined && floorHeightSpec(entry) === null) {
    return `assets.tilemaps.${name}.heightMap is the URL of a PNG twin of its tileset (R·256 + G in 1/64 px) or ` +
      `{ png, gray } (a greyscale picture whose white is gray px), not ${JSON.stringify(h)}`;
  }
  if (h && typeof h === 'object' && h.gray !== undefined && !(Number(h.gray) > 0)) {
    return `assets.tilemaps.${name}.heightMap.gray is the px white stands for, above 0, not ${JSON.stringify(h.gray)}`;
  }
  return null;
}

/**
 * The floor normal page of a tileset: its normals at its own texels, as the floor normal target holds them (RGB the
 * picture's normal as n · 0.5 + 0.5, A 255 where the tileset is opaque, 0 elsewhere). From its normal map as it is, or,
 * with a height map alone, a Sobel gradient of the heights inside each tile (spriteMaps.js normalsFromHeight: a pixel past
 * the tile's edge or transparent counts as the pixel itself, so a tile's relief never leans on the tile drawn next to it
 * in the tileset). With both, the normal map's normals (as on a sheet; the heights are not read in this version).
 * @param {{ color: Uint8ClampedArray|Uint8Array, normalMap?: Uint8ClampedArray|Uint8Array|null,
 *   heightMap?: Uint8ClampedArray|Uint8Array|null, gray?: number, width: number, height: number, tileWidth: number,
 *   tileHeight: number }} spec the tileset's and its maps' pixels (RGBA, width · height · 4 each)
 * @returns {Uint8Array} width · height · 4
 */
export function tilesetNormalPage({ color, normalMap = null, heightMap = null, gray = 0, width, height, tileWidth, tileHeight }) {
  const w = width | 0;
  const h = height | 0;
  const out = new Uint8Array(w * h * 4);
  const opaque = opaqueMask(color, w, h);
  if (normalMap !== null) {
    for (let p = 0; p < w * h; p++) {
      if (!opaque[p]) continue;
      const q = p * 4;
      out[q] = normalMap[q];
      out[q + 1] = normalMap[q + 1];
      out[q + 2] = normalMap[q + 2];
      out[q + 3] = 255;
    }
    return out;
  }
  if (heightMap === null) return out;
  const heights = readHeights(heightMap, w, h, gray);
  const tw = Math.max(1, tileWidth | 0);
  const th = Math.max(1, tileHeight | 0);
  for (let ty = 0; ty < h; ty += th) {
    for (let tx = 0; tx < w; tx += tw) {
      const cw = Math.min(tw, w - tx);
      const ch = Math.min(th, h - ty);
      const tileHeights = new Float32Array(cw * ch);
      const tileOpaque = new Uint8Array(cw * ch);
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const p = (ty + y) * w + tx + x;
          tileHeights[y * cw + x] = heights[p];
          tileOpaque[y * cw + x] = opaque[p];
        }
      }
      const n = normalsFromHeight(tileHeights, tileOpaque, cw, ch, 1);
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const t = y * cw + x;
          if (!tileOpaque[t]) continue;
          const q = ((ty + y) * w + tx + x) * 4;
          out[q] = encodeNormalByte(n[t * 3]);
          out[q + 1] = encodeNormalByte(n[t * 3 + 1]);
          out[q + 2] = encodeNormalByte(n[t * 3 + 2]);
          out[q + 3] = 255;
        }
      }
    }
  }
  return out;
}

/**
 * A tileset's normal page from its pictures as fetched (tileMapLoad.js: the tilemap worker's 'tilemapNormals' job, or the
 * page where no worker runs): decoded without premultiplied alpha or colour conversion, read, checked to be the
 * tileset's twins (its size), then tilesetNormalPage.
 * @param {{ name: string, color: Blob, normalMap?: Blob|null, heightMap?: Blob|null, gray?: number, tileWidth: number,
 *   tileHeight: number }} spec
 * @returns {Promise<{ width: number, height: number, data: Uint8Array }>}
 */
export async function tilesetNormalPageFromBlobs({ name, color, normalMap = null, heightMap = null, gray = 0, tileWidth, tileHeight }) {
  const decode = (blob) => createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const [c, n, h] = await Promise.all([decode(color), normalMap ? decode(normalMap) : null, heightMap ? decode(heightMap) : null]);
  const width = c.width;
  const height = c.height;
  try {
    for (const [what, img] of [['normalMap', n], ['heightMap', h]]) {
      if (img && (img.width !== width || img.height !== height)) {
        throw new Error(`WeedJS: assets.tilemaps.${name}.${what} is ${img.width} × ${img.height} px and its tileset ${width} × ` +
          `${height}: a map is its tileset's twin, the same size, each tile in the same place.`);
      }
    }
    const data = tilesetNormalPage({
      color: bitmapPixels(c), normalMap: n ? bitmapPixels(n) : null, heightMap: h ? bitmapPixels(h) : null, gray, width, height,
      tileWidth, tileHeight,
    });
    return { width, height, data };
  } finally {
    for (const img of [c, n, h]) if (img && typeof img.close === 'function') img.close();
  }
}

/** A decoded picture's RGBA, through a 2D canvas (as the atlas reads sheets' maps). */
function bitmapPixels(img) {
  const canvas = new OffscreenCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, img.width, img.height).data;
}

/** A normal's component, -1..1, as a byte of a normal map (n · 0.5 + 0.5): 0 is 128. */
export function encodeNormalByte(v) {
  const b = Math.round(127.5 + v * 127.5);
  return b < 0 ? 0 : b > 255 ? 255 : b;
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
 * A floor layer's normalFragment (GLSL ES 3.00, a whole fragment shader like its `fragment`) for the floor normal target:
 * its main kept under another name and called by one that discards where it wrote alpha under 0.5 and writes the rest
 * opaque, so a layer with maps covers the ones under it where it says and nowhere else.
 * @param {string} source
 * @param {string} layerName
 */
export function floorNormalFragmentGlsl(source, layerName) {
  const mains = source.match(/\bvoid\s+main\s*\(\s*(?:void\s*)?\)/g) || [];
  const outs = [...source.matchAll(/^\s*(?:layout\s*\([^)]*\)\s*)?out\s+(?:(?:highp|mediump|lowp)\s+)?vec4\s+(\w+)\s*;/gm)];
  if (mains.length !== 1 || outs.length !== 1) {
    throw new Error(
      `WeedJS: layer "${layerName}": shader.normalFragment (GLSL) is a fragment shader with one main() and one ` +
        '`out vec4`, as its fragment: it writes the floor\'s normal as n · 0.5 + 0.5 (x right, y up, z out of the floor), ' +
        'alpha under 0.5 where it has none.',
    );
  }
  const out = outs[0][1];
  return `${source.replace(/\bvoid\s+main\s*\(\s*(?:void\s*)?\)/, 'void weedFloorNormalMain()')}
// DX-FLOORNORMALS: the layer's normal where it wrote alpha 0.5 or more, opaque; nothing elsewhere.
void main() {
  weedFloorNormalMain();
  if (${out}.a < 0.5) discard;
  ${out} = vec4(${out}.rgb, 1.0);
}
`;
}

/**
 * floorNormalFragmentGlsl's WGSL twin: its `@fragment fn mainFrag(in: VertexOut) -> @location(0) vec4<f32>` kept as a
 * plain function under another name, called by the engine's mainFrag.
 * @param {string} source
 * @param {string} layerName
 */
export function floorNormalFragmentWgsl(source, layerName) {
  const entry = /@fragment\s+fn\s+mainFrag\s*\(([^)]*)\)\s*->\s*@location\(\s*0\s*\)\s*(vec4<f32>|vec4f)/g;
  const found = source.match(entry) || [];
  if (found.length !== 1) {
    throw new Error(
      `WeedJS: layer "${layerName}": shader.normalFragment (WGSL) has one \`@fragment fn mainFrag(in: VertexOut) -> ` +
        '@location(0) vec4<f32>\`, as its fragment: it returns the floor\'s normal as n · 0.5 + 0.5 (x right, y up, z out ' +
        'of the floor), alpha under 0.5 where it has none.',
    );
  }
  return `${source.replace(entry, (_, params, type) => `fn weedFloorNormalMain(${params}) -> ${type}`)}
// DX-FLOORNORMALS: the layer's normal where it returned alpha 0.5 or more, opaque; nothing elsewhere.
@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let n = weedFloorNormalMain(in);
  if (n.a < 0.5) { discard; }
  return vec4<f32>(n.rgb, 1.0);
}
`;
}

/**
 * What the floor normal target was last drawn for. Doubles start as NaN, so the first frame draws.
 * @returns {{ drawn: boolean, zoom: number, x: number, y: number, rot: number, w: number, h: number, signature: number }}
 */
export function createFloorNormalsCache() {
  return { drawn: false, zoom: NaN, x: NaN, y: NaN, rot: NaN, w: 0, h: 0, signature: 0 };
}

/**
 * Whether the floor normal target must be drawn again (and, when so, this view recorded): the camera, the target's size,
 * the layers that draw into it (`signature`), or `changed` (a layer's uniforms, pictures or tiles changed).
 * @param {ReturnType<typeof createFloorNormalsCache>} c
 */
export function floorNormalsStale(c, zoom, x, y, rot, w, h, signature, changed) {
  if (!changed && c.drawn && c.zoom === zoom && c.x === x && c.y === y && c.rot === rot && c.w === w && c.h === h
    && c.signature === signature) {
    return false;
  }
  c.drawn = true;
  c.zoom = zoom;
  c.x = x;
  c.y = y;
  c.rot = rot;
  c.w = w;
  c.h = h;
  c.signature = signature;
  return true;
}
