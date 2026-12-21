/**
 * DX-MAPS: a sheet's height and normal maps, packed into the atlas's twin page. E-496: the twin page holds only the frames
 * with maps, each in a window of its own (core/atlas/twinPage.js paintMapsPage), and the maps table (mapsTable.js) says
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
 *   greyscale picture says so, `heightMap: { png, maxHeight: 120 }` (white is 120 px, black the floor).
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
const OUTLINE_STEP = 3;
const INF = Infinity;
/** DX-RELIEF: how far a relief map's white bulges (px) when its sheet does not say (`reliefMap: { png, strength }`). */
export const RELIEF_STRENGTH = 8;
/** E-497, E-519: the twin page's formats (twinTexel.js says what each holds; core/atlas/twinPage.js twinFormatFor picks). */
export const TWIN_FORMATS = Object.freeze(['heightAndNormal', 'normalOnly']);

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
 * @param {number} maxHeight 0 for R·256 + G in 1/64 px; else the px that white is (a greyscale picture, R)
 * @returns {Float32Array}
 */
export function readHeights(rgba, w, h, maxHeight = 0) {
  const out = new Float32Array(w * h);
  // E-672: a loop for each encoding (which one is the same for every pixel).
  if (maxHeight > 0) {
    const white = +maxHeight;
    for (let p = 0, q = 0; p < out.length; p++, q += 4) out[p] = (rgba[q] / 255) * white;
    return out;
  }
  for (let p = 0, q = 0; p < out.length; p++, q += 4) out[p] = (rgba[q] * 256 + rgba[q + 1]) / HEIGHT_UNITS;
  return out;
}

/**
 * What is wrong with a heightMap written as an object, `{ png, maxHeight }` (an 8-bit greyscale picture, `maxHeight` the
 * px that white stands for, black the floor): a missing or non-positive `maxHeight`, or no `png`. Null when it is right.
 * A heightMap given as a plain URL (WeedJS's 16 bits) has no `maxHeight` and is not checked here.
 * @param {object} spec the heightMap object
 * @returns {string|null}
 */
export function heightMapObjectProblem(spec) {
  if (typeof spec.png !== 'string' || !spec.png) {
    return `heightMap { png, maxHeight }: png is the URL of the greyscale picture, not ${JSON.stringify(spec.png)} (got ${JSON.stringify(spec)})`;
  }
  const maxHeight = Number(spec.maxHeight);
  if (!(maxHeight > 0) || !Number.isFinite(maxHeight)) {
    return `heightMap { png, maxHeight }: maxHeight is how many px white stands for, a number above 0 (got ${JSON.stringify(spec)})`;
  }
  return null;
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
  const src = new Float32Array(height);
  if (w <= 0 || h <= 0) return 0;
  const s = +step;
  // E-672: the border's pixels first, each with the bounds of its neighbours checked; then the others in one loop with no
  // bound to check (the nested loops left their OSR code once a row at the atlas's bake).
  let raised = fixOutlineBorder(height, src, opaque, w, h, s);
  if (w < 3 || h < 3) return raised;
  const lastX = w - 1;
  const end = (h - 1) * w - 1;
  for (let p = w + 1, x = 1; p < end; p++, x++) {
    if (x === lastX) {
      // The right border's pixel and the next row's left one.
      x = 0;
      p++;
      continue;
    }
    if (!opaque[p]) continue;
    const a = p - w;
    const b = p + w;
    const here = src[p];
    // An opaque neighbour no more than `step` above it (v - step <= here, as the test below subtracts) rules the first
    // raise out: the lowest is no higher. Inside a surface the first neighbour read is one.
    if (!((opaque[a] && src[a] - s <= here) || (opaque[b] && src[b] - s <= here) || (opaque[p - 1] && src[p - 1] - s <= here) ||
      (opaque[p + 1] && src[p + 1] - s <= here) || (opaque[a - 1] && src[a - 1] - s <= here) ||
      (opaque[a + 1] && src[a + 1] - s <= here) || (opaque[b - 1] && src[b - 1] - s <= here) ||
      (opaque[b + 1] && src[b + 1] - s <= here))) {
      // fixOutlineAt's lowest opaque neighbour, in its order.
      let lowest = INF;
      let any = false;
      if (opaque[a - 1]) {
        any = true;
        if (src[a - 1] < lowest) lowest = src[a - 1];
      }
      if (opaque[a]) {
        any = true;
        if (src[a] < lowest) lowest = src[a];
      }
      if (opaque[a + 1]) {
        any = true;
        if (src[a + 1] < lowest) lowest = src[a + 1];
      }
      if (opaque[p - 1]) {
        any = true;
        if (src[p - 1] < lowest) lowest = src[p - 1];
      }
      if (opaque[p + 1]) {
        any = true;
        if (src[p + 1] < lowest) lowest = src[p + 1];
      }
      if (opaque[b - 1]) {
        any = true;
        if (src[b - 1] < lowest) lowest = src[b - 1];
      }
      if (opaque[b]) {
        any = true;
        if (src[b] < lowest) lowest = src[b];
      }
      if (opaque[b + 1]) {
        any = true;
        if (src[b + 1] < lowest) lowest = src[b + 1];
      }
      if (any && here < lowest - s) {
        height[p] = lowest;
        raised++;
        continue;
      }
    }
    if (!opaque[a] && opaque[b] && src[b] > here + s) {
      height[p] = src[b];
      raised++;
    }
  }
  return raised;
}

/** fixOutline for the frame's border (its first and last rows and columns): all of a frame 2 px wide or high. */
function fixOutlineBorder(height, src, opaque, w, h, step) {
  let raised = 0;
  for (let x = 0; x < w; x++) raised += fixOutlineAt(height, src, opaque, w, h, x, 0, step);
  if (h > 1) for (let x = 0; x < w; x++) raised += fixOutlineAt(height, src, opaque, w, h, x, h - 1, step);
  for (let y = 1; y < h - 1; y++) {
    raised += fixOutlineAt(height, src, opaque, w, h, 0, y, step);
    if (w > 1) raised += fixOutlineAt(height, src, opaque, w, h, w - 1, y, step);
  }
  return raised;
}

/** fixOutline for one pixel, its neighbours past the frame left out: 1 when it raised it. */
function fixOutlineAt(height, src, opaque, w, h, x, y, step) {
  const p = y * w + x;
  if (!opaque[p]) return 0;
  let lowest = INF;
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
    return 1;
  }
  const emptyAbove = y === 0 || !opaque[p - w];
  if (emptyAbove && y + 1 < h && opaque[p + w] && src[p + w] > src[p] + step) {
    height[p] = src[p + w];
    return 1;
  }
  return 0;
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
  if (w <= 0 || h <= 0) return out;
  const k = +strength;
  // E-672: as fixOutline, the border's pixels first, the others in one loop with no bound to check.
  normalsOnBorder(height, opaque, w, h, k, out);
  if (w < 3 || h < 3) return out;
  const lastX = w - 1;
  const end = (h - 1) * w - 1;
  for (let p = w + 1, x = 1, o = (w + 1) * 3; p < end; p++, x++, o += 3) {
    if (x === lastX) {
      x = 0;
      p++;
      o += 3;
      continue;
    }
    if (!opaque[p]) continue;
    const c = height[p];
    const a = p - w;
    const b = p + w;
    const tl = opaque[a - 1] ? height[a - 1] : c;
    const t = opaque[a] ? height[a] : c;
    const tr = opaque[a + 1] ? height[a + 1] : c;
    const l = opaque[p - 1] ? height[p - 1] : c;
    const r = opaque[p + 1] ? height[p + 1] : c;
    const bl = opaque[b - 1] ? height[b - 1] : c;
    const bc = opaque[b] ? height[b] : c;
    const br = opaque[b + 1] ? height[b + 1] : c;
    // normalAt's sums, in its order.
    const gx = (tr + 2 * r + br - tl - 2 * l - bl) / 8;
    const gy = (bl + 2 * bc + br - tl - 2 * t - tr) / 8;
    const nx = -gx * k;
    const ny = gy * k;
    const len = Math.sqrt(nx * nx + ny * ny + 1);
    out[o] = nx / len;
    out[o + 1] = ny / len;
    out[o + 2] = 1 / len;
  }
  return out;
}

/** normalsFromHeight for the frame's border (its first and last rows and columns): all of a frame 2 px wide or high. */
function normalsOnBorder(height, opaque, w, h, strength, out) {
  for (let x = 0; x < w; x++) normalAt(height, opaque, w, h, x, 0, strength, out);
  if (h > 1) for (let x = 0; x < w; x++) normalAt(height, opaque, w, h, x, h - 1, strength, out);
  for (let y = 1; y < h - 1; y++) {
    normalAt(height, opaque, w, h, 0, y, strength, out);
    if (w > 1) normalAt(height, opaque, w, h, w - 1, y, strength, out);
  }
}

/** A neighbour's height for normalAt: the pixel itself (`here`) past the frame or where transparent. */
function heightOrHere(height, opaque, w, h, x, y, here) {
  if (x < 0 || y < 0 || x >= w || y >= h) return here;
  const q = y * w + x;
  return opaque[q] ? height[q] : here;
}

/** normalsFromHeight for one pixel, a neighbour past the frame read as the pixel itself. */
function normalAt(height, opaque, w, h, x, y, strength, out) {
  const p = y * w + x;
  if (!opaque[p]) return;
  const c = height[p];
  const gx = (heightOrHere(height, opaque, w, h, x + 1, y - 1, c) + 2 * heightOrHere(height, opaque, w, h, x + 1, y, c) +
    heightOrHere(height, opaque, w, h, x + 1, y + 1, c) - heightOrHere(height, opaque, w, h, x - 1, y - 1, c) -
    2 * heightOrHere(height, opaque, w, h, x - 1, y, c) - heightOrHere(height, opaque, w, h, x - 1, y + 1, c)) / 8;
  const gy = (heightOrHere(height, opaque, w, h, x - 1, y + 1, c) + 2 * heightOrHere(height, opaque, w, h, x, y + 1, c) +
    heightOrHere(height, opaque, w, h, x + 1, y + 1, c) - heightOrHere(height, opaque, w, h, x - 1, y - 1, c) -
    2 * heightOrHere(height, opaque, w, h, x, y - 1, c) - heightOrHere(height, opaque, w, h, x + 1, y - 1, c)) / 8;
  // A surface z = h(x, y) with y down: (-∂h/∂x, +∂h/∂y, 1), the second sign turned for y up.
  const nx = -gx * strength;
  const ny = gy * strength;
  const l = Math.sqrt(nx * nx + ny * ny + 1);
  out[p * 3] = nx / l;
  out[p * 3 + 1] = ny / l;
  out[p * 3 + 2] = 1 / l;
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
 * opaqueMask's 1s set in a wider mask (twinPage.js: the union of the opaque pixels of the frames that share a window), the
 * frame's top left at (ox, oy) there; its transparent pixels leave what is there. E-672: one loop, x wraps to the next row.
 * @param {Uint8ClampedArray} rgba w·h·4
 * @param {Uint8Array} into intoWidth wide
 */
export function addOpaqueMask(rgba, w, h, into, intoWidth, ox, oy, threshold = 127) {
  if (w <= 0 || h <= 0) return;
  if (w !== intoWidth) {
    addOpaqueMaskPart(rgba, w, h, into, intoWidth, ox, oy, +threshold);
    return;
  }
  // As wide as the mask: its rows follow each other there too (a window of one frame).
  const t = +threshold;
  for (let q = 3, o = oy * intoWidth + ox, end = o + w * h; o < end; q += 4, o++) if (rgba[q] > t) into[o] = 1;
}

/** addOpaqueMask of a frame narrower than the mask: x wraps to its next row there. */
function addOpaqueMaskPart(rgba, w, h, into, intoWidth, ox, oy, threshold) {
  const skip = intoWidth - w;
  for (let q = 3, o = oy * intoWidth + ox, x = 0, end = q + w * h * 4; q < end; q += 4, o++) {
    if (rgba[q] > threshold) into[o] = 1;
    if (++x === w) {
      x = 0;
      o += skip;
    }
  }
}

/** maskTwinTexels' outline fix and Sobel in JavaScript. */
const BAKE_LOOPS_JS = Object.freeze({ fixOutline, normalsFromHeight });

/**
 * Everything above for one frame: its opaque pixels (E-496: for the twin page's rectangle that several sheets share, the
 * union of their frames'), its maps (either may be null), and the twin texels for its rectangle. DX-RELIEF: a relief map (greyscale, white `reliefStrength` px) gives the normals
 * unless a normal map does, and where the frame has no height map its relief goes where the heights go. DX-MAPCAMERA: the
 * heights and the relief times `heightScale` (artCameraHeightScale), before anything reads them, the Sobel's normals too.
 * @param {{ opaque: Uint8Array, height: Uint8ClampedArray|null, normal: Uint8ClampedArray|null,
 *   relief?: Uint8ClampedArray|null, w: number, h: number, maxHeight?: number, strength?: number, reliefStrength?: number,
 *   heightScale?: number }} frame
 * @param {{ fixOutline: Function, normalsFromHeight: Function }} [loops] the outline fix and the Sobel: these, or (WS-9)
 *   the atlas's bake in C (core/atlas/bakeLoops.js BAKE_LOOPS_IN_KERNEL), which gives their bytes
 * @returns {Uint8ClampedArray|null} null when the frame has no map
 */
export function maskTwinTexels({
  opaque, height, normal, relief = null, w, h, maxHeight = 0, strength = 1, reliefStrength = RELIEF_STRENGTH, heightScale = 1,
}, loops = BAKE_LOOPS_JS) {
  if (height === null && normal === null && relief === null) return null;
  let heights = null;
  if (height !== null) {
    heights = scaleHeights(readHeights(height, w, h, maxHeight), heightScale);
    loops.fixOutline(heights, opaque, w, h, OUTLINE_STEP);
  }
  const reliefs = relief !== null
    ? scaleHeights(readHeights(relief, w, h, reliefStrength > 0 ? reliefStrength : RELIEF_STRENGTH), heightScale)
    : null;
  const normals = normal !== null
    ? readNormals(normal, w, h)
    : reliefs !== null ? loops.normalsFromHeight(reliefs, opaque, w, h, 1) : loops.normalsFromHeight(heights, opaque, w, h, strength);
  return twinTexels(heights !== null ? heights : reliefs, normals, opaque, w, h);
}

/**
 * E-497: a heightAndNormal twin page (RGBA8: height R·256 + G, the octahedral normal in B, A) in another format
 * (twinTexel.js says each): E-519's 'normalOnly' the octahedral normals alone, two to an RGBA8 texel (x even in R, G; x odd in
 * B, A; 0, 0: no map), the page half as wide. 'heightAndNormal' as it is. The page's width and height are even (core/atlas/twinPage.js paintMapsPage), so no
 * packing splits a rectangle.
 * @param {Uint8ClampedArray} texels heightAndNormal, width·height·4
 * @param {number} width
 * @param {number} height
 * @param {'heightAndNormal'|'normalOnly'} format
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
  return { texels, width, height };
}

/**
 * E-497: what a twin page of any format holds at full-resolution twin texel (x, y), as the shaders read it (twinTexel.js
 * twinRaw, twinStoredNormal): whether it holds a map, its height (px), and its stored normal (null where it holds none).
 * normalOnly keeps no height: 0, as heightAndNormal keeps a normal map alone.
 * @param {Uint8ClampedArray} texels the page in `format`
 * @param {number} width the page's width in texels (normalOnly: half the full resolution's)
 * @param {number} height the page's height in texels
 * @param {number} x
 * @param {number} y
 * @param {'heightAndNormal'|'normalOnly'} format
 * @returns {{ present: boolean, z: number, normal: [number, number, number] | null }}
 */
export function twinPageTexel(texels, width, height, x, y, format) {
  if (format === 'normalOnly') {
    const o = (y * width + (x >> 1)) * 4 + (x & 1) * 2;
    const present = texels[o] + texels[o + 1] > 0;
    return { present, z: 0, normal: present ? decodeOctahedral(texels[o], texels[o + 1]) : null };
  }
  const a = (y * width + x) * 4;
  const present = texels[a + 2] + texels[a + 3] > 0;
  return {
    present,
    z: (texels[a] * 256 + texels[a + 1]) / HEIGHT_UNITS,
    normal: present ? decodeOctahedral(texels[a + 2], texels[a + 3]) : null,
  };
}
