// E-672: the atlas bake's pixel loops as they were before their rewrite (src/render/spriteMaps.js and
// src/core/atlas/twinPage.js at aee67063): nested loops with a bounds check on each neighbour, a closure per read,
// loop-invariant branches inside the loops. tests/node/bakeLoopsParity.test.js holds the new ones to these byte for byte;
// tests/bench/bakeLoopsMicrobench.mjs times both. Nothing in src/ reads this file.

const HEIGHT_UNITS = 64;
const HEIGHT_MAX = 65535 / HEIGHT_UNITS;
const OUTLINE_STEP = 3;

/** spriteMaps.js encodeOctahedral. */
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

/** spriteMaps.js readHeights. */
export function readHeights(rgba, w, h, maxHeight = 0) {
  const out = new Float32Array(w * h);
  for (let p = 0, q = 0; p < w * h; p++, q += 4) {
    out[p] = maxHeight > 0 ? (rgba[q] / 255) * maxHeight : (rgba[q] * 256 + rgba[q + 1]) / HEIGHT_UNITS;
  }
  return out;
}

/** spriteMaps.js fixOutline. */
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

/** spriteMaps.js normalsFromHeight. */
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

/** spriteMaps.js readNormals. */
export function readNormals(rgba, w, h) {
  const out = new Float32Array(w * h * 3);
  for (let p = 0, q = 0; p < w * h; p++, q += 4) {
    out[p * 3] = rgba[q] / 127.5 - 1;
    out[p * 3 + 1] = rgba[q + 1] / 127.5 - 1;
    out[p * 3 + 2] = rgba[q + 2] / 127.5 - 1;
  }
  return out;
}

/** spriteMaps.js twinTexels. */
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

/** spriteMaps.js opaqueMask. */
export function opaqueMask(rgba, w, h, threshold = 127) {
  const out = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) out[p] = rgba[p * 4 + 3] > threshold ? 1 : 0;
  return out;
}

/**
 * twinPage.js paintMapsPage's union of a group's opaque pixels, one member's share: its colour's mask, set in the
 * group's `gw` wide rectangle at (ox, oy).
 */
export function addOpaqueMask(rgba, w, h, into, intoWidth, ox, oy) {
  const mask = opaqueMask(rgba, w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (mask[y * w + x] !== 0) into[(oy + y) * intoWidth + ox + x] = 1;
  }
}

/** twinPage.js peakHeightUnits. */
export function peakHeightUnits(texels, width, x, y, w, h) {
  let peak = 0;
  for (let j = y; j < y + h; j++) {
    for (let i = x; i < x + w; i++) {
      const at = (j * width + i) * 4;
      const z = texels[at] * 256 + texels[at + 1];
      if (z > peak) peak = z;
    }
  }
  return peak;
}
