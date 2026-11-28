/**
 * DX-MAPS: a sheet's height and normal maps, packed into the atlas's twin page. E-496: the twin page holds only the frames
 * with maps, each in a window of its own (spriteSheetRegistry.js _paintMapsPage), and the maps table (mapsTable.js) says
 * where each frame's window is: a shader reads a frame's twin texel at its atlas texel plus that window's offset
 * (twinTexel.js). Sheets that name the same map files share one rectangle of it.
 *
 * What a twin texel holds (RGBA8):
 * - R, G: the height above the floor of what the pixel shows, R·256 + G in 1/HEIGHT_UNITS px (up to 1023.98 px);
 * - B, A: its normal, octahedral, one byte each from 1 to 253 (as DX-FACES writes a face's), 0 where the pixel has none.
 * A texel with no map is 0 everywhere: "flat, on the floor".
 *
 * What a sheet gives (assets.spritesheets.<name>):
 * - `heightMap`: a PNG twin of its sheet (same frames, same places). Its height is R·256 + G in 1/64 px by default; a
 *   greyscale picture says so, `heightMap: { png, gray: 120 }` (white is 120 px).
 * - `normalMap`: a PNG twin in the usual RGB encoding, in the camera's space: x right, y up, z out of the screen (OpenGL's
 *   convention, green up; DirectX's is not supported).
 * - `reliefMap` (DX-RELIEF): a greyscale PNG twin of how far the shape bulges, not how high it is (what many 2D tools give),
 *   `{ png, strength }`: white bulges `strength` px (RELIEF_STRENGTH by default). Its normals come from it (a Sobel
 *   gradient); its height above the floor is its surface's (N-257: a card standing on its foot, or the floor). The twin
 *   holds the relief where heights go, and the maps table marks the frame (mapsTable.js MAPS_RELIEF).
 * Without a normal or relief map the normals come from the height (a Sobel gradient). Normals are in the camera's space
 * throughout. A sheet with a normal map and no height map stands as its surface says too (N-257).
 */

/** Height steps a px in a twin texel (and in an rg16 heightMap). */
export const HEIGHT_UNITS = 64;
/** The largest height a twin texel holds, in px. */
export const HEIGHT_MAX = 65535 / HEIGHT_UNITS;
/** An edge pixel lower than every opaque neighbour by more than this (px) takes their height: see fixOutline. */
export const OUTLINE_STEP = 3;
/** DX-RELIEF: how far a relief map's white bulges (px) when its sheet does not say (`reliefMap: { png, strength }`). */
export const RELIEF_STRENGTH = 8;
/** E-497, E-519: the twin page's formats (twinTexel.js says what each holds; assets.twinFormat also takes 'auto'). */
export const TWIN_FORMATS = Object.freeze(['heightAndNormal', 'heightOnly', 'heightAndHalfNormal', 'normalOnly']);

/**
 * DX-MAPCAMERA: the camera a sheet's pictures and maps were drawn for (its json's meta.artCamera, or its assets entry's
 * artCamera, which wins), `{ floorScaleY, heightScaleY }`, both positive; null for anything else (the scene's own).
 * @param {unknown} spec
 * @returns {{ floorScaleY: number, heightScaleY: number } | null}
 */
export function readArtCamera(spec) {
  if (!spec || typeof spec !== 'object') return null;
  const floorScaleY = Number(spec.floorScaleY);
  const heightScaleY = Number(spec.heightScaleY);
  if (!(floorScaleY > 0) || !(heightScaleY > 0) || !Number.isFinite(floorScaleY) || !Number.isFinite(heightScaleY)) return null;
  return { floorScaleY, heightScaleY };
}

/**
 * DX-MAPCAMERA: how much a sheet's heights (and relief) are scaled at load so a pixel rises on the scene's screen as much
 * as on its art's: its art camera's heightScaleY over the scene's (a height map made for 0.752 shown with 0.866: 0.868). 1
 * without an art camera or a scene camera.
 * @param {{ heightScaleY: number } | null} artCamera
 * @param {number} sceneHeightScaleY
 */
export function artCameraHeightScale(artCamera, sceneHeightScaleY) {
  if (!artCamera || !(sceneHeightScaleY > 0)) return 1;
  return artCamera.heightScaleY / sceneHeightScaleY;
}

/** A frame's heights (or relief), px, times `scale` in place (DX-MAPCAMERA); the array. */
function scaleHeights(heights, scale) {
  if (scale !== 1) for (let i = 0; i < heights.length; i++) heights[i] *= scale;
  return heights;
}

/**
 * A normal's octahedral bytes, 1..253 each (0 stays "none"). The vector need not be unit.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {Uint8Array|Uint8ClampedArray|number[]} out
 * @param {number} at where the two bytes go
 */
export function encodeOctahedral(x, y, z, out, at) {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  let u = x / s;
  let v = y / s;
  if (z / s < 0) {
    const pu = u;
    u = (1 - Math.abs(v)) * (pu >= 0 ? 1 : -1);
    v = (1 - Math.abs(pu)) * (v >= 0 ? 1 : -1);
  }
  out[at] = Math.round(u * 126 + 127);
  out[at + 1] = Math.round(v * 126 + 127);
}

/**
 * The unit normal two octahedral bytes hold (the shaders decode it the same way: faceMap.js).
 * @returns {[number, number, number]}
 */
export function decodeOctahedral(a, b) {
  const fx = (a - 127) / 126;
  const fy = (b - 127) / 126;
  let nx = fx;
  let ny = fy;
  const nz = 1 - Math.abs(fx) - Math.abs(fy);
  const t = Math.max(-nz, 0);
  nx += nx >= 0 ? -t : t;
  ny += ny >= 0 ? -t : t;
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  return [nx / l, ny / l, nz / l];
}

/**
 * A frame's heights, in px, from its heightMap's pixels.
 * @param {Uint8ClampedArray} rgba the heightMap's pixels for the frame, w·h·4
 * @param {number} w
 * @param {number} h
 * @param {number} gray 0 for R·256 + G in 1/64 px; else the px that white is (a greyscale picture, R)
 * @returns {Float32Array}
 */
export function readHeights(rgba, w, h, gray = 0) {
  const out = new Float32Array(w * h);
  for (let p = 0, q = 0; p < w * h; p++, q += 4) {
    out[p] = gray > 0 ? (rgba[q] / 255) * gray : (rgba[q] * 256 + rgba[q + 1]) / HEIGHT_UNITS;
  }
  return out;
}

/**
 * The edge pixels a heightMap mixed with the background, raised to the surface they border (in place), as the light
 * bench found them: a pixel lower than every opaque neighbour by more than `step` px (the north outline of a table, 9 px
 * lower), and a pixel with nothing above it whose pixel below is more than `step` px higher.
 * @param {Float32Array} height px, w·h
 * @param {Uint8Array|Uint8ClampedArray} opaque 1 where the frame's colour is opaque, w·h
 * @returns {number} how many pixels it raised
 */
export function fixOutline(height, opaque, w, h, step = OUTLINE_STEP) {
  const src = Float32Array.from(height);
  let raised = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!opaque[p]) continue;
      let lowest = Infinity;
      let any = false;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if ((dx === 0 && dy === 0) || xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (!opaque[q]) continue;
          any = true;
          if (src[q] < lowest) lowest = src[q];
        }
      }
      if (any && src[p] < lowest - step) {
        height[p] = lowest;
        raised++;
        continue;
      }
      const emptyAbove = y === 0 || !opaque[p - w];
      if (emptyAbove && y + 1 < h && opaque[p + w] && src[p + w] > src[p] + step) {
        height[p] = src[p + w];
        raised++;
      }
    }
  }
  return raised;
}

/**
 * Normals in the camera's space from a frame's heights: a Sobel gradient over its opaque pixels (a transparent neighbour
 * counts as the pixel itself, so an outline does not lean towards the background). Screen y runs down, the normal's up.
 * @param {Float32Array} height px, w·h
 * @param {Uint8Array|Uint8ClampedArray} opaque w·h
 * @param {number} [strength] how much a px of height over a px of screen tilts it (1: as drawn)
 * @returns {Float32Array} x, y, z per pixel (0 where transparent)
 */
export function normalsFromHeight(height, opaque, w, h, strength = 1) {
  const out = new Float32Array(w * h * 3);
  const at = (x, y, here) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return here;
    const q = y * w + x;
    return opaque[q] ? height[q] : here;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!opaque[p]) continue;
      const c = height[p];
      const gx = (at(x + 1, y - 1, c) + 2 * at(x + 1, y, c) + at(x + 1, y + 1, c) - at(x - 1, y - 1, c) - 2 * at(x - 1, y, c) - at(x - 1, y + 1, c)) / 8;
      const gy = (at(x - 1, y + 1, c) + 2 * at(x, y + 1, c) + at(x + 1, y + 1, c) - at(x - 1, y - 1, c) - 2 * at(x, y - 1, c) - at(x + 1, y - 1, c)) / 8;
      // A surface z = h(x, y) with y down: (-∂h/∂x, +∂h/∂y, 1), the second sign turned for y up.
      const nx = -gx * strength;
      const ny = gy * strength;
      const l = Math.sqrt(nx * nx + ny * ny + 1);
      out[p * 3] = nx / l;
      out[p * 3 + 1] = ny / l;
      out[p * 3 + 2] = 1 / l;
    }
  }
  return out;
}

/**
 * A frame's normals from its normalMap's pixels (RGB in [0, 1] → [-1, 1], OpenGL's y up).
 * @returns {Float32Array} x, y, z per pixel
 */
export function readNormals(rgba, w, h) {
  const out = new Float32Array(w * h * 3);
  for (let p = 0, q = 0; p < w * h; p++, q += 4) {
    out[p * 3] = rgba[q] / 127.5 - 1;
    out[p * 3 + 1] = rgba[q + 1] / 127.5 - 1;
    out[p * 3 + 2] = rgba[q + 2] / 127.5 - 1;
  }
  return out;
}

/**
 * A frame's twin texels: its heights (R, G) and normals (B, A) where its colour is opaque, 0 elsewhere.
 * @param {Float32Array|null} height px, w·h (null: on the floor)
 * @param {Float32Array|null} normals x, y, z per pixel (null: none, the shader keeps its own)
 * @param {Uint8Array|Uint8ClampedArray} opaque w·h
 * @returns {Uint8ClampedArray} w·h·4
 */
export function twinTexels(height, normals, opaque, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    if (!opaque[p]) continue;
    const q = p * 4;
    if (height !== null) {
      const z = Math.round(Math.min(Math.max(height[p], 0), HEIGHT_MAX) * HEIGHT_UNITS);
      out[q] = z >> 8;
      out[q + 1] = z & 255;
    }
    if (normals !== null) encodeOctahedral(normals[p * 3], normals[p * 3 + 1], normals[p * 3 + 2], out, q + 2);
  }
  return out;
}

/**
 * A frame's opaque pixels from its colour (alpha past `threshold`).
 * @param {Uint8ClampedArray} rgba w·h·4
 * @returns {Uint8Array}
 */
export function opaqueMask(rgba, w, h, threshold = 127) {
  const out = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) out[p] = rgba[p * 4 + 3] > threshold ? 1 : 0;
  return out;
}

/**
 * Everything above for one frame: its colour, its maps (either may be null), and the twin texels for its rectangle.
 * @param {{ color: Uint8ClampedArray, height: Uint8ClampedArray|null, normal: Uint8ClampedArray|null,
 *   relief?: Uint8ClampedArray|null, w: number, h: number, gray?: number, strength?: number, reliefStrength?: number,
 *   heightScale?: number }} frame
 * @returns {Uint8ClampedArray|null} null when the frame has no map
 */
export function frameTwinTexels({
  color, height, normal, relief = null, w, h, gray = 0, strength = 1, reliefStrength = RELIEF_STRENGTH, heightScale = 1,
}) {
  if (height === null && normal === null && relief === null) return null;
  return maskTwinTexels({ opaque: opaqueMask(color, w, h), height, normal, relief, w, h, gray, strength, reliefStrength, heightScale });
}

/**
 * frameTwinTexels over an opaque mask instead of a colour (E-496: the twin page's rectangle that several sheets share, the
 * union of their frames' opaque pixels). DX-RELIEF: a relief map (greyscale, white `reliefStrength` px) gives the normals
 * unless a normal map does, and where the frame has no height map its relief goes where the heights go. DX-MAPCAMERA: the
 * heights and the relief times `heightScale` (artCameraHeightScale), before anything reads them, the Sobel's normals too.
 * @param {{ opaque: Uint8Array, height: Uint8ClampedArray|null, normal: Uint8ClampedArray|null,
 *   relief?: Uint8ClampedArray|null, w: number, h: number, gray?: number, strength?: number, reliefStrength?: number,
 *   heightScale?: number }} frame
 * @returns {Uint8ClampedArray|null} null when the frame has no map
 */
export function maskTwinTexels({
  opaque, height, normal, relief = null, w, h, gray = 0, strength = 1, reliefStrength = RELIEF_STRENGTH, heightScale = 1,
}) {
  if (height === null && normal === null && relief === null) return null;
  let heights = null;
  if (height !== null) {
    heights = scaleHeights(readHeights(height, w, h, gray), heightScale);
    fixOutline(heights, opaque, w, h);
  }
  const reliefs = relief !== null
    ? scaleHeights(readHeights(relief, w, h, reliefStrength > 0 ? reliefStrength : RELIEF_STRENGTH), heightScale)
    : null;
  const normals = normal !== null
    ? readNormals(normal, w, h)
    : reliefs !== null ? normalsFromHeight(reliefs, opaque, w, h, 1) : normalsFromHeight(heights, opaque, w, h, strength);
  return twinTexels(heights !== null ? heights : reliefs, normals, opaque, w, h);
}

/**
 * E-497: a heightAndNormal twin page (RGBA8: height R·256 + G, the octahedral normal in B, A) in another format
 * (twinTexel.js says each): 'heightOnly' two heights to an RGBA8 texel (x even in R, G; x odd in B, A), each the height's
 * code + 1 (0: no map), the page half as wide; 'heightAndHalfNormal' those heights and, in the rows below them (half the
 * page's height more), the normals at half resolution (the mean of each 2 x 2 block's, octahedral), packed two to a texel
 * as the heights are; E-519's 'normalOnly' the octahedral normals alone, two to a texel as heightOnly packs heights (0, 0:
 * no map). 'heightAndNormal' as it is. The page's width and height are even (spriteSheetRegistry.js _paintMapsPage), so no
 * packing splits a rectangle.
 * @param {Uint8ClampedArray} texels heightAndNormal, width·height·4
 * @param {number} width
 * @param {number} height
 * @param {'heightAndNormal'|'heightOnly'|'heightAndHalfNormal'|'normalOnly'} format
 * @returns {{ texels: Uint8ClampedArray, width: number, height: number }}
 */
export function twinPageInFormat(texels, width, height, format) {
  if (format === 'normalOnly') {
    const ow = Math.max(1, Math.ceil(width / 2));
    const out = new Uint8ClampedArray(ow * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const a = (y * width + x) * 4;
        const o = (y * ow + (x >> 1)) * 4 + (x & 1) * 2;
        out[o] = texels[a + 2];
        out[o + 1] = texels[a + 3];
      }
    }
    return { texels: out, width: ow, height };
  }
  if (format !== 'heightOnly' && format !== 'heightAndHalfNormal') return { texels, width, height };
  const ow = Math.max(1, Math.ceil(width / 2));
  const hw = Math.ceil(width / 2);
  const hh = Math.ceil(height / 2);
  const oh = format === 'heightAndHalfNormal' ? height + hh : height;
  const out = new Uint8ClampedArray(ow * oh * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = (y * width + x) * 4;
      if (texels[a + 2] + texels[a + 3] === 0) continue;
      const v = Math.min(texels[a] * 256 + texels[a + 1] + 1, 65535);
      const o = (y * ow + (x >> 1)) * 4 + (x & 1) * 2;
      out[o] = v >> 8;
      out[o + 1] = v & 255;
    }
  }
  if (format === 'heightAndHalfNormal') {
    const pair = [0, 0];
    for (let v = 0; v < hh; v++) {
      for (let u = 0; u < hw; u++) {
        let nx = 0;
        let ny = 0;
        let nz = 0;
        let any = false;
        for (let dy = 0; dy < 2; dy++) {
          const y = 2 * v + dy;
          if (y >= height) continue;
          for (let dx = 0; dx < 2; dx++) {
            const x = 2 * u + dx;
            if (x >= width) continue;
            const a = (y * width + x) * 4;
            if (texels[a + 2] + texels[a + 3] === 0) continue;
            const n = decodeOctahedral(texels[a + 2], texels[a + 3]);
            nx += n[0];
            ny += n[1];
            nz += n[2];
            any = true;
          }
        }
        if (!any) continue;
        encodeOctahedral(nx, ny, nz, pair, 0);
        const o = ((height + v) * ow + (u >> 1)) * 4 + (u & 1) * 2;
        out[o] = pair[0];
        out[o + 1] = pair[1];
      }
    }
  }
  return { texels: out, width: ow, height: oh };
}

/**
 * E-497: what a twin page of any format holds at full-resolution twin texel (x, y), as the shaders read it (twinTexel.js
 * twinRaw, twinStoredNormal): whether it holds a map, its height (px), and its stored normal (null in heightOnly).
 * normalOnly keeps no height: 0, as heightAndNormal keeps a normal map alone.
 * @param {Uint8ClampedArray} texels the page in `format`
 * @param {number} width the page's width in texels (heightOnly, heightAndHalfNormal, normalOnly: half the full
 *   resolution's)
 * @param {number} height the page's height in texels (heightAndHalfNormal: the heights' and the normals' rows)
 * @param {number} x
 * @param {number} y
 * @param {'heightAndNormal'|'heightOnly'|'heightAndHalfNormal'|'normalOnly'} format
 * @returns {{ present: boolean, z: number, normal: [number, number, number] | null }}
 */
export function twinPageTexel(texels, width, height, x, y, format) {
  if (format === 'normalOnly') {
    const o = (y * width + (x >> 1)) * 4 + (x & 1) * 2;
    const present = texels[o] + texels[o + 1] > 0;
    return { present, z: 0, normal: present ? decodeOctahedral(texels[o], texels[o + 1]) : null };
  }
  if (format !== 'heightOnly' && format !== 'heightAndHalfNormal') {
    const a = (y * width + x) * 4;
    const present = texels[a + 2] + texels[a + 3] > 0;
    return {
      present,
      z: (texels[a] * 256 + texels[a + 1]) / HEIGHT_UNITS,
      normal: present ? decodeOctahedral(texels[a + 2], texels[a + 3]) : null,
    };
  }
  const o = (y * width + (x >> 1)) * 4 + (x & 1) * 2;
  const v = texels[o] * 256 + texels[o + 1];
  if (v === 0) return { present: false, z: 0, normal: null };
  let normal = null;
  if (format === 'heightAndHalfNormal') {
    const top = (height * 2) / 3;
    const u = x >> 1;
    const n = ((top + (y >> 1)) * width + (u >> 1)) * 4 + (u & 1) * 2;
    normal = decodeOctahedral(texels[n], texels[n + 1]);
  }
  return { present: true, z: (v - 1) / HEIGHT_UNITS, normal };
}
