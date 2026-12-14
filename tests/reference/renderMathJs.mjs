// JS twins of the shaders' math, for the tests (N-303 CR-12: out of src/, where only tests read them). Each one follows
// its shader line for line; the tests compare them with the shader text and with what the programs write.
import { DEPTH_FOOT_BIAS, DEPTH_FOOT_UNITS } from '../../src/render/depthFootTerms.js';
import { PIXEL_DEPTH_BANDS, PIXEL_DEPTH_FLOOR_STEPS, PIXEL_DEPTH_PAINTER_STEPS } from '../../src/render/pixelDepth.js';

/**
 * A pixel's depth as the programs write it (for tests): band (0 back to 7 front), the floor place's u (0 north of the
 * view's span, 1 south), the painter step (an instance index). DX-FACEDEPTH: with `faces`, the continuous form (no floor()
 * of the floor place) and the painter step as given (a face's is 0; its innerZ is in u: FACE_INNER_Z_TIE).
 */
export function pixelDepthValue(band, u, instance, faces = false) {
  const b = Math.min(Math.max(band, 0), PIXEL_DEPTH_BANDS - 1);
  const uc = Math.min(Math.max(u, 0), 1) * (PIXEL_DEPTH_FLOOR_STEPS - 1);
  const q = faces ? uc : Math.floor(uc);
  const p = instance & (PIXEL_DEPTH_PAINTER_STEPS - 1);
  const d = (PIXEL_DEPTH_BANDS - 1 - b) * PIXEL_DEPTH_FLOOR_STEPS * PIXEL_DEPTH_PAINTER_STEPS
    + (PIXEL_DEPTH_FLOOR_STEPS - 1 - q) * PIXEL_DEPTH_PAINTER_STEPS
    + (PIXEL_DEPTH_PAINTER_STEPS - 1 - p);
  return d / (PIXEL_DEPTH_BANDS * PIXEL_DEPTH_FLOOR_STEPS * PIXEL_DEPTH_PAINTER_STEPS);
}

/**
 * N-258: the face pass's turnNormal in JS (faceMap.frag.glsl, faceFunctionsWgsl), for tests: a frame's normal (its own
 * camera space, x right, y up) as a sprite with rotation (cos, sin) and scale signs (sx, sy) draws it: mirrored where its
 * scale is negative, then turned with it (the screen's rotation, y down, is the opposite turn with y up).
 * @param {[number, number, number]|Float32Array} n
 * @param {number} c the sprite's rotation's cosine (1 for a shear: DX-DECOSKEW turns no normal)
 * @param {number} s its sine (0 for a shear)
 * @param {number} sx -1 for a negative scale x (flipX), else 1
 * @param {number} sy -1 for a negative scale y (flipY), else 1
 * @param {number[]|Float32Array} out
 */
export function turnFrameNormal(n, c, s, sx, sy, out) {
  const fx = n[0] * sx;
  const fy = n[1] * sy;
  out[0] = fx * c + fy * s;
  out[1] = fy * c - fx * s;
  out[2] = n[2];
  return out;
}

/**
 * JS twin of edgeLight, for the tests: the light at a canvas point `(u, v)` (0..1) from `texels` (RGBA floats, row-major,
 * `width` x `height`), the texels of kind `kind` only. None of its kind among the four: for the floor (kind 0, N-481) its
 * texels among the 4 x 4 round the point, by a tent twice as wide (1 - f, 2 - f, 1 + f, f for the offsets -1 .. 2);
 * otherwise, or none there either, all four.
 */
export function edgeLightAt(texels, width, height, u, v, kind) {
  const px = u * width - 0.5;
  const py = v * height - 0.5;
  const bx = Math.floor(px);
  const by = Math.floor(py);
  const fx = px - bx;
  const fy = py - by;
  const at = (x, y) => {
    const cx = Math.min(width - 1, Math.max(0, x));
    const cy = Math.min(height - 1, Math.max(0, y));
    return (cy * width + cx) * 4;
  };
  const taps = [[bx, by, (1 - fx) * (1 - fy)], [bx + 1, by, fx * (1 - fy)], [bx, by + 1, (1 - fx) * fy], [bx + 1, by + 1, fx * fy]];
  let sum = 0;
  const own = taps.map(([x, y, w]) => {
    const keep = Math.abs(texels[at(x, y) + 3] - kind) <= 0.5 ? w : 0;
    sum += keep;
    return keep;
  });
  if (sum < 1e-5 && kind === 0) {
    const tent = (o, f) => [1 - f, 2 - f, 1 + f, f][o + 1];
    const ring = [0, 0, 0];
    let ringSum = 0;
    for (let oy = -1; oy <= 2; oy++) {
      for (let ox = -1; ox <= 2; ox++) {
        const o = at(bx + ox, by + oy);
        if (Math.abs(texels[o + 3] - kind) > 0.5) continue;
        const w = tent(ox, fx) * tent(oy, fy);
        for (let c = 0; c < 3; c++) ring[c] += texels[o + c] * w;
        ringSum += w;
      }
    }
    if (ringSum > 0) return ring.map((v) => v / ringSum);
  }
  const weights = sum < 1e-5 ? taps.map((t) => t[2]) : own;
  const total = sum < 1e-5 ? 1 : sum;
  const out = [0, 0, 0];
  taps.forEach(([x, y], k) => {
    for (let c = 0; c < 3; c++) out[c] += (texels[at(x, y) + c] * weights[k]) / total;
  });
  return out;
}

/**
 * N-510: JS twin of the mixed variants' edgeLight: the light at a canvas point whose kind nothing on the canvas says, a
 * texel's alpha being how much of it the entity covers (0 the floor, else 0.5 to 1). That alpha, sharpened by the four
 * points 1.5 texels round it, gives the entity's share: none up to `from` (lightEdges.js mixedShareFrom), all of it 0.4
 * further. The plain stretch where the four texels are all the floor's or all an entity's.
 */
export function mixedLightAt(texels, width, height, u, v, from = 0.5) {
  const stretched = (of, x = u, y = v) => edgeLightAt(of.map((t, i) => (i % 4 === 3 ? 0 : t)), width, height, x, y, 0);
  const alphas = texels.map((_, i) => texels[i | 3]);
  const cover = stretched(alphas)[0];
  const kinds = texels.map((_, i) => (texels[i | 3] >= 0.5 ? 1 : 0));
  if (cover < 0.002 || cover > 1 - 0.002 || stretched(kinds)[0] > 1 - 1e-5) return stretched(texels);
  let around = 0;
  for (const dx of [-1.5, 1.5]) for (const dy of [-1.5, 1.5]) around += stretched(alphas, u + dx / width, v + dy / height)[0] / 4;
  const share = Math.min(1, Math.max(0, (cover + 2 * (cover - around) - from) / 0.4));
  const floor = edgeLightAt(texels, width, height, u, v, 0);
  const entity = edgeLightAt(texels, width, height, u, v, 1);
  return floor.map((f, c) => f + (entity[c] - f) * share);
}

/** Read back a packed light (for tests / debug). Writes into `out` and returns it. */
export function readLightDataTexel(data, maxLights, lightIndex, out = {}) {
  const i0 = lightIndex * 4;
  const i1 = maxLights * 4 + lightIndex * 4;
  out.x = data[i0];
  out.y = data[i0 + 1];
  out.intensity = data[i0 + 2];
  out.r = data[i1];
  out.g = data[i1 + 1];
  out.b = data[i1 + 2];
  return out;
}

/** The largest depth foot code: 24 bits (the GPU reads the V tile offset as code / 65536, exact in a float32). */
export const DEPTH_FOOT_MAX = 16777215;

/**
 * N-450: the depth foot code (depthFootTerms.js; src/render/decorationStatics.js decorationFootCode is this function's twin) of a
 * foot `dy` world px below the drawn y (a float32, as DecorationComponent.depthFootDy holds it); 0 when it
 * rounds to 0 or is not a number.
 * @param {number} dy
 * @returns {number}
 */
export function depthFootCode(dy) {
  const r = Math.floor(Math.fround(dy) * DEPTH_FOOT_UNITS + 0.5);
  if (!(r !== 0 && r === r)) return 0;
  if (r <= -DEPTH_FOOT_BIAS) return 1;
  if (r >= DEPTH_FOOT_MAX - DEPTH_FOOT_BIAS) return DEPTH_FOOT_MAX;
  return DEPTH_FOOT_BIAS + r;
}

/**
 * The y the depth programs stand an instance on (DEPTH_FOOT_GLSL in JS, from a render-queue row): its y, plus its foot
 * code's px where it carries one (no tile multiplier, U 0, V a code).
 * @param {number} y the row's y
 * @param {number} tileMulX
 * @param {number} tileMulY
 * @param {number} tileOffU the row's U tile offset (the queue's u32)
 * @param {number} tileOffV its V tile offset
 * @returns {number}
 */
export function depthFootY(y, tileMulX, tileMulY, tileOffU, tileOffV) {
  const fy = Math.fround(y);
  if (tileOffV === 0 || tileOffU !== 0 || tileMulX !== 0 || tileMulY !== 0) return fy;
  return Math.fround(fy + (tileOffV - DEPTH_FOOT_BIAS) / DEPTH_FOOT_UNITS);
}
