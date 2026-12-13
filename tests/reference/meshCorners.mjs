// The mesh corner rewrite in JavaScript: rewriteExplicitMeshCorners (src/render/colliderFillBatch.js) as Pixi ran it
// until meshCorners.wasm (E-76 W11) became its only rewrite. Kept as the parity reference the kernel is tested
// against, and the subject of the rewrite's semantic tests (WASM_HYPOTHESES L12); the engine does not use it.

import { COLLIDER_FILL_FLOATS } from '../../src/render/colliderFillBatch.js';

/**
 * Rewrite aV0..aV2 of the collider fill rows for entities whose vertGen moved. Returns -1 when the packed
 * triangle count no longer matches. (N-242: the UV batch's 24-float rows, uv0..uv2 and the UV generations of E-118,
 * are gone with the kernel's UV path; the UV meshes' rewrite is rewriteMeshUvVerts, tests/reference/meshUvVerts.mjs.)
 * @returns {number} 1 ok, -1 topology mismatch, 0 nothing to do
 */
export function rewriteExplicitMeshCorners(out, count, entityOfInstance, views, stride, lastVertGen, genNow) {
  const n = count | 0;
  // genNow: generations captured before any vertex read (see pixiWorker
  // _captureVertGen). The live array works for a single-threaded caller.
  const gen = genNow || views.meshVertGen;
  if (!out || n <= 0 || !entityOfInstance || !gen || !lastVertGen) return 0;
  const step = (stride | 0) > 0 ? (stride | 0) : COLLIDER_FILL_FLOATS;
  const vx = views.meshVertexX;
  const vy = views.meshVertexY;
  const indices = views.meshIndices;
  let k = 0;
  while (k < n) {
    const i = entityOfInstance[k] | 0;
    let end = k + 1;
    while (end < n && (entityOfInstance[end] | 0) === i) end++;
    const run = end - k;
    const vertDirty = i >= 0 && i < gen.length && (gen[i] >>> 0) !== ((lastVertGen[i] >>> 0));
    const vOff = views.meshVertOffset && i >= 0 ? (views.meshVertOffset[i] | 0) : -1;
    if (vertDirty && vOff >= 0) {
      const vN = views.meshVertCount ? (views.meshVertCount[i] | 0) : 0;
      const iAt = views.meshIndexOffset ? (views.meshIndexOffset[i] | 0) : -1;
      const need = iAt >= 0
        ? ((views.meshIndexCount[i] >>> 0) / 3) | 0
        : (vN >= 3 ? vN - 2 : 0);
      if (need !== run || vN < 3 || !vx || !vy) return -1;
      if (iAt >= 0) {
        if (!indices) return -1;
        for (let t = 0; t < run; t++) {
          const o = iAt + t * 3;
          const a = indices[o] | 0;
          const b = indices[o + 1] | 0;
          const c = indices[o + 2] | 0;
          if (a < 0 || b < 0 || c < 0 || a >= vN || b >= vN || c >= vN) return -1;
          const ia = vOff + a;
          const ib = vOff + b;
          const ic = vOff + c;
          const base = (k + t) * step;
          out[base] = vx[ia];
          out[base + 1] = vy[ia];
          out[base + 2] = vx[ib];
          out[base + 3] = vy[ib];
          out[base + 4] = vx[ic];
          out[base + 5] = vy[ic];
        }
      } else {
        for (let t = 0; t < run; t++) {
          const ib = vOff + t + 1;
          const ic = vOff + t + 2;
          const base = (k + t) * step;
          out[base] = vx[vOff];
          out[base + 1] = vy[vOff];
          out[base + 2] = vx[ib];
          out[base + 3] = vy[ib];
          out[base + 4] = vx[ic];
          out[base + 5] = vy[ic];
        }
      }
    }
    k = end;
  }
  return 1;
}
