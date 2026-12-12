/**
 * DX-FLOORNORMALS: the floor's relief in the light. A floor layer under the entities can bring normals: a tilemap whose
 * assets entry has a `normalMap` or a `heightMap` (assets.tilemaps.<name>), a tiling or static layer whose config has
 * them next to its `texture` (config.layers.<name>: the picture that repeats, or the one big picture), or a worldRect
 * shader floor whose shader has a `normalFragment`. The renderer then draws those layers' normals into a target of their
 * own, the face map's size and place (lighting.js _renderFloorNormals), and the light pass tilts each lamp's and the
 * sun's light on the floor by them (lightingBasic's FLOORNORMALS block). No switch: on when a floor layer brings maps.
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

import { heightMapObjectProblem, normalsFromHeight, opaqueMask, readHeights } from './spriteMaps.js';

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
 * A tilemap entry's heightMap as { url, maxHeight }: a string is R·256 + G in 1/64 px (maxHeight 0), `{ png, maxHeight }` a
 * greyscale picture whose white is `maxHeight` px (a sheet's heightMap, spriteMaps.js readHeights). Null without one.
 * @param {object|null|undefined} entry
 * @returns {{ url: string, maxHeight: number } | null}
 */
export function floorHeightSpec(entry) {
  const spec = entry && entry.heightMap;
  if (typeof spec === 'string' && spec) return { url: spec, maxHeight: 0 };
  if (spec && typeof spec === 'object' && typeof spec.png === 'string' && spec.png) {
    const maxHeight = Number(spec.maxHeight);
    return { url: spec.png, maxHeight: maxHeight > 0 && Number.isFinite(maxHeight) ? maxHeight : 0 };
  }
  return null;
}

/**
 * Whether a scene's floor brings maps, which turns floor normals on (no switch): a tilemap whose tileset got a normal
 * page (its assets entry's normalMap or heightMap, loaded), a tiling or static layer whose picture got one (its
 * config's normalMap or heightMap, loaded), or a shader floor (worldRect) with a normalFragment.
 * @param {Record<string, { normalSource?: object|null }>|null|undefined} tilemaps the renderer's tilemap assets
 * @param {{ layers?: Array<object|null> }|null|undefined} metadata the layers' metadata
 * @param {Record<string, { source?: object|null }>|null|undefined} [pictures] the renderer's layer pictures' normal pages
 */
export function floorBringsMaps(tilemaps, metadata, pictures = null) {
  if (tilemaps) {
    for (const id in tilemaps) if (tilemaps[id] && tilemaps[id].normalSource) return true;
  }
  if (pictures) {
    for (const name in pictures) if (pictures[name] && pictures[name].source) return true;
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
 * The checks at load for a floor's maps (a tilemap's on its assets entry, a tiling or static layer's on its config):
 * what is wrong, or null.
 * @param {string} owner where they are written, e.g. `assets.tilemaps.town` or `layers.ground`
 * @param {object} entry the object that holds normalMap and heightMap
 * @param {string} picture what they are twins of: 'tileset' or 'picture'
 * @returns {string|null}
 */
export function floorMapsProblem(owner, entry, picture) {
  if (!entry) return null;
  if (entry.normalMap !== undefined && (typeof entry.normalMap !== 'string' || !entry.normalMap)) {
    return `${owner}.normalMap is the URL of a PNG twin of its ${picture}, not ${JSON.stringify(entry.normalMap)}`;
  }
  const h = entry.heightMap;
  if (h !== undefined && floorHeightSpec(entry) === null) {
    return `${owner}.heightMap is the URL of a PNG twin of its ${picture} (R·256 + G in 1/64 px) or ` +
      `{ png, maxHeight } (a greyscale picture whose white is maxHeight px), not ${JSON.stringify(h)}`;
  }
  if (h && typeof h === 'object') {
    const problem = heightMapObjectProblem(h);
    if (problem !== null) return `${owner}.${problem}`;
  }
  return null;
}

/**
 * The checks at load for a tilemap's maps: what is wrong, or null.
 * @param {string} name the tilemap's
 * @param {object} entry assets.tilemaps.<name>
 * @returns {string|null}
 */
export function tilemapMapsProblem(name, entry) {
  return floorMapsProblem(`assets.tilemaps.${name}`, entry, 'tileset');
}

/**
 * The floor normal page of a tileset: its normals at its own texels, as the floor normal target holds them (RGB the
 * picture's normal as n · 0.5 + 0.5, A 255 where the tileset is opaque, 0 elsewhere). From its normal map as it is, or,
 * with a height map alone, a Sobel gradient of the heights inside each tile (spriteMaps.js normalsFromHeight: a pixel past
 * the tile's edge or transparent counts as the pixel itself, so a tile's relief never leans on the tile drawn next to it
 * in the tileset). With both, the normal map's normals (as on a sheet; the heights are not read in this version).
 * @param {{ color: Uint8ClampedArray|Uint8Array, normalMap?: Uint8ClampedArray|Uint8Array|null,
 *   heightMap?: Uint8ClampedArray|Uint8Array|null, maxHeight?: number, width: number, height: number, tileWidth: number,
 *   tileHeight: number }} spec the tileset's and its maps' pixels (RGBA, width · height · 4 each)
 * @returns {Uint8Array} width · height · 4
 */
export function tilesetNormalPage({ color, normalMap = null, heightMap = null, maxHeight = 0, width, height, tileWidth, tileHeight }) {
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
  const heights = readHeights(heightMap, w, h, maxHeight);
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
 * @param {{ name: string, color: Blob, normalMap?: Blob|null, heightMap?: Blob|null, maxHeight?: number, tileWidth: number,
 *   tileHeight: number }} spec
 * @returns {Promise<{ width: number, height: number, data: Uint8Array }>}
 */
export async function tilesetNormalPageFromBlobs({ name, color, normalMap = null, heightMap = null, maxHeight = 0, tileWidth, tileHeight }) {
  return twinPixels(`assets.tilemaps.${name}`, 'tileset', ', each tile in the same place', color, normalMap, heightMap,
    (px, width, height) => tilesetNormalPage({ ...px, maxHeight, width, height, tileWidth, tileHeight }));
}

/**
 * The floor normal page of a tiling or static layer's picture (pictureNormalPage) from its pictures as fetched
 * (floorPictureLoad.js: the tilemap worker's 'pictureNormals' job, or the page where no worker runs): decoded as a
 * tileset's are, checked to be the picture's twins (its size), then pictureNormalPage.
 * @param {{ name: string, color: Blob, normalMap?: Blob|null, heightMap?: Blob|null, maxHeight?: number, wrap?: boolean }} spec
 *   name: the layer's
 * @returns {Promise<{ width: number, height: number, data: Uint8Array }>}
 */
export async function pictureNormalPageFromBlobs({ name, color, normalMap = null, heightMap = null, maxHeight = 0, wrap = false }) {
  return twinPixels(`layers.${name}`, 'picture', '', color, normalMap, heightMap, (px, width, height) => {
    if (wrap) {
      const edge = transparentEdge(px.color, width, height);
      if (edge !== null) {
        throw new Error(`WeedJS: layers.${name} repeats a picture whose ${edge} edge is transparent: the atlas trims it, ` +
          'so the repeat would not be its maps\' size. A tiling floor with normalMap or heightMap takes an opaque picture.');
      }
    }
    return pictureNormalPage({ ...px, maxHeight, width, height, wrap });
  });
}

/**
 * The first edge of a picture whose texels are all transparent (alpha 0, what the atlas trims), or null (N-514).
 * @param {Uint8ClampedArray|Uint8Array} rgba width · height · 4
 * @param {number} width
 * @param {number} height
 * @returns {'top'|'bottom'|'left'|'right'|null}
 */
export function transparentEdge(rgba, width, height) {
  const clearRow = (y) => {
    for (let x = 0; x < width; x++) if (rgba[(y * width + x) * 4 + 3] !== 0) return false;
    return true;
  };
  const clearColumn = (x) => {
    for (let y = 0; y < height; y++) if (rgba[(y * width + x) * 4 + 3] !== 0) return false;
    return true;
  };
  if (clearRow(0)) return 'top';
  if (clearRow(height - 1)) return 'bottom';
  if (clearColumn(0)) return 'left';
  if (clearColumn(width - 1)) return 'right';
  return null;
}

/**
 * A picture and its maps decoded (no premultiplied alpha, no colour conversion), the maps checked to be its size, and
 * `make` run on their pixels.
 * @param {string} owner where the maps are written, for the error
 * @param {string} picture what they are twins of
 * @param {string} more the error's last words
 * @param {Blob} color
 * @param {Blob|null} normalMap
 * @param {Blob|null} heightMap
 * @param {(px: { color: Uint8ClampedArray, normalMap: Uint8ClampedArray|null, heightMap: Uint8ClampedArray|null },
 *   width: number, height: number) => Uint8Array} make
 */
async function twinPixels(owner, picture, more, color, normalMap, heightMap, make) {
  const decode = (blob) => createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const [c, n, h] = await Promise.all([decode(color), normalMap ? decode(normalMap) : null, heightMap ? decode(heightMap) : null]);
  const width = c.width;
  const height = c.height;
  try {
    for (const [what, img] of [['normalMap', n], ['heightMap', h]]) {
      if (img && (img.width !== width || img.height !== height)) {
        throw new Error(`WeedJS: ${owner}.${what} is ${img.width} × ${img.height} px and its ${picture} ${width} × ` +
          `${height}: a map is its ${picture}'s twin, the same size${more}.`);
      }
    }
    const px = { color: bitmapPixels(c), normalMap: n ? bitmapPixels(n) : null, heightMap: h ? bitmapPixels(h) : null };
    return { width, height, data: make(px, width, height) };
  } finally {
    for (const img of [c, n, h]) if (img && typeof img.close === 'function') img.close();
  }
}

/**
 * The floor normal page of a tiling or static layer's picture: its normals at its own texels, as the floor normal target
 * holds them (RGB the picture's normal as n · 0.5 + 0.5, A 255 where the picture is opaque; flat with A 0 elsewhere, so a
 * linear sample at its edge does not lean). From its normal map as it is, or, with a height map alone, a Sobel gradient
 * of its heights: a transparent neighbour counts as the pixel itself, and past the picture's edge the neighbour is the
 * pixel across it (`wrap`: a picture that repeats, so its seams do not show) or the pixel itself (a picture drawn once).
 * With both, the normal map's normals, as a tileset's.
 * @param {{ color: Uint8ClampedArray|Uint8Array, normalMap?: Uint8ClampedArray|Uint8Array|null,
 *   heightMap?: Uint8ClampedArray|Uint8Array|null, maxHeight?: number, width: number, height: number, wrap?: boolean }} spec
 *   the picture's and its maps' pixels (RGBA, width · height · 4 each)
 * @returns {Uint8Array} width · height · 4
 */
export function pictureNormalPage({ color, normalMap = null, heightMap = null, maxHeight = 0, width, height, wrap = false }) {
  const w = width | 0;
  const h = height | 0;
  const out = new Uint8Array(w * h * 4);
  const opaque = opaqueMask(color, w, h);
  for (let p = 0, q = 0; p < w * h; p++, q += 4) {
    out[q] = 128;
    out[q + 1] = 128;
    out[q + 2] = 255;
  }
  if (normalMap !== null) {
    for (let p = 0, q = 0; p < w * h; p++, q += 4) {
      if (!opaque[p]) continue;
      out[q] = normalMap[q];
      out[q + 1] = normalMap[q + 1];
      out[q + 2] = normalMap[q + 2];
      out[q + 3] = 255;
    }
    return out;
  }
  if (heightMap === null) return out;
  pictureHeightNormals(readHeights(heightMap, w, h, maxHeight), opaque, w, h, wrap, out);
  return out;
}

/** A neighbour's height for pictureHeightNormals: the pixel itself (`here`) past the edge (x or y -1) or where transparent. */
function heightOr(heights, opaque, w, x, y, here) {
  if (x < 0 || y < 0) return here;
  const q = y * w + x;
  return opaque[q] ? heights[q] : here;
}

/**
 * pictureNormalPage's Sobel (normalsFromHeight's, strength 1), written as bytes into `out` where the picture is opaque.
 * @param {Float32Array} heights px, w · h
 * @param {Uint8Array} opaque w · h
 * @param {boolean} wrap past an edge, the pixel across it (else the pixel itself)
 * @param {Uint8Array} out w · h · 4
 */
function pictureHeightNormals(heights, opaque, w, h, wrap, out) {
  for (let y = 0; y < h; y++) {
    const up = y > 0 ? y - 1 : wrap ? h - 1 : -1;
    const down = y < h - 1 ? y + 1 : wrap ? 0 : -1;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!opaque[p]) continue;
      const left = x > 0 ? x - 1 : wrap ? w - 1 : -1;
      const right = x < w - 1 ? x + 1 : wrap ? 0 : -1;
      const c = heights[p];
      const tl = heightOr(heights, opaque, w, left, up, c);
      const t = heightOr(heights, opaque, w, x, up, c);
      const tr = heightOr(heights, opaque, w, right, up, c);
      const l = heightOr(heights, opaque, w, left, y, c);
      const r = heightOr(heights, opaque, w, right, y, c);
      const bl = heightOr(heights, opaque, w, left, down, c);
      const b = heightOr(heights, opaque, w, x, down, c);
      const br = heightOr(heights, opaque, w, right, down, c);
      const gx = (tr + 2 * r + br - tl - 2 * l - bl) / 8;
      const gy = (bl + 2 * b + br - tl - 2 * t - tr) / 8;
      // A surface z = h(x, y) with y down: (-∂h/∂x, +∂h/∂y, 1), the second sign turned for y up.
      const len = Math.sqrt(gx * gx + gy * gy + 1);
      const q = p * 4;
      out[q] = encodeNormalByte(-gx / len);
      out[q + 1] = encodeNormalByte(gy / len);
      out[q + 2] = encodeNormalByte(1 / len);
      out[q + 3] = 255;
    }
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
