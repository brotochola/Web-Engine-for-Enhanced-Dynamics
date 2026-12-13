// The UV meshes' triangle rows, one 24-float row a triangle (MESH_UV_FILL_FLOATS: FILL_ROW's order, then each corner's u, v):
// packMeshUvFill, which src/render/colliderFillBatch.js held until only the tests read it. The shipped batch
// (MeshUvFillBatch) draws packMeshUvVerts' vertex records and an index buffer instead; the tests compare its triangles with
// these rows, and the corner kernels' parity tests build their expected rows with them.
import {
  COLLIDER_FILL_FLOATS, _paint, bindMeshPaint, explicitMeshOffset, sampleMeshFillPose,
} from '../../src/render/colliderFillBatch.js';

/** A UV row's u, v of corners 0, 1 and 2 (floats), after the collider fill row's 18 (N-242: these left src/). */
export const MESH_UV_ROW = Object.freeze({ UV0: COLLIDER_FILL_FLOATS, UV1: COLLIDER_FILL_FLOATS + 2, UV2: COLLIDER_FILL_FLOATS + 4 });
/** A UV row's floats: the 18 collider fill floats plus uv0, uv1, uv2. */
export const MESH_UV_FILL_FLOATS = MESH_UV_ROW.UV2 + 2;
export const MESH_UV_FILL_STRIDE = MESH_UV_FILL_FLOATS * 4;

// The target's entity list and the entity being written, as the shipped packers keep them.
let instanceEntity = null;
let packEntity = 0;

// One triangle row: -1 when `written` is past `maxOut`.
function writeUvTri(
  out, outU32, base, written, maxOut, depthDenom,
  x0, y0, x1, y1, x2, y2, wx, wy, c, s, packed,
  u0, v0, u1, v1, u2, v2,
) {
  if (written >= maxOut) return -1;
  out[base] = x0;
  out[base + 1] = y0;
  out[base + 2] = x1;
  out[base + 3] = y1;
  out[base + 4] = x2;
  out[base + 5] = y2;
  out[base + 6] = wx;
  out[base + 7] = wy;
  out[base + 8] = c;
  out[base + 9] = s;
  outU32[base + 10] = packed >>> 0;
  out[base + 11] = 1.0 - (written + 1) / depthDenom;
  out[base + 12] = _paint.texId;
  out[base + 13] = _paint.tix;
  out[base + 14] = _paint.tiy;
  out[base + 15] = _paint.tou;
  out[base + 16] = _paint.tov;
  out[base + 17] = packEntity;
  out[base + 18] = u0;
  out[base + 19] = v0;
  out[base + 20] = u1;
  out[base + 21] = v1;
  out[base + 22] = u2;
  out[base + 23] = v2;
  if (instanceEntity) instanceEntity[written] = packEntity;
  return written + 1;
}

/**
 * Per-vertex UV meshes on this MESH layer. Stride is MESH_UV_FILL_FLOATS.
 * Collider fill and tile-mode explicit meshes stay in packColliderFill.
 * E-453: MeshUvFillBatch draws packMeshUvVerts' vertex records; these rows, a triangle each, are what its tests compare
 * the indexed batch's triangles with.
 * @returns {number} instance count
 */
export function packMeshUvFill(out, cap, layerId, views) {
  const maxOut = cap | 0;
  if (!out || maxOut <= 0 || !views.meshHasUv || !views.meshVertexX) return 0;
  const entityCount = views.entityCount | 0;
  const meshActive = views.meshActive;
  const meshVisible = views.meshVisible;
  const meshMask = views.meshLayerMask;
  const meshTint = views.meshTint;
  const meshAlpha = views.meshAlpha;
  const meshBits = views.meshBits | 0;
  const outU32 = views.outU32 || new Uint32Array(out.buffer, out.byteOffset, out.length);
  instanceEntity = views.instanceEntity || null;
  const bit = 1 << (layerId | 0);
  const depthDenom = maxOut + 1;
  const mx = views.meshVertexX;
  const my = views.meshVertexY;
  const mu = views.meshUvU;
  const mv = views.meshUvV;
  const indices = views.meshIndices;
  const floorScale = views.meshFloorScale || null;
  let written = 0;
  let base = 0;

  for (let i = 0; i < entityCount; i++) {
    packEntity = i;
    if (!meshActive[i] || !meshVisible[i]) continue;
    if (!views.meshHasUv[i]) continue;
    const mask = meshMask[i] | 0;
    if (!(mask & bit) || !(mask & meshBits)) continue;
    const meshAt = explicitMeshOffset(i, views);
    if (meshAt < 0) continue;
    const vcount = views.meshVertCount ? (views.meshVertCount[i] | 0) : 0;
    if (vcount < 3 || !mu || !mv) continue;

    bindMeshPaint(i, views);
    // DX-VOLUME: a volume has no tiles, and its floor scale goes to the shader in the row's tile offset.
    if (floorScale !== null && floorScale[i] > 0) _paint.tou = floorScale[i];
    const pose = sampleMeshFillPose(i, views);
    const rc = pose[2];
    const rs = pose[3];
    let a = meshAlpha ? meshAlpha[i] : 1;
    if (a < 0) a = 0;
    else if (a > 1) a = 1;
    const a8 = (a * 255 + 0.5) | 0;
    const packed = ((a8 & 255) << 24) | ((meshTint[i] >>> 0) & 0xffffff);
    const ixAt = views.meshIndexOffset ? (views.meshIndexOffset[i] | 0) : -1;

    if (ixAt >= 0 && indices && views.meshIndexCount) {
      const triN = ((views.meshIndexCount[i] | 0) / 3) | 0;
      for (let t = 0; t < triN; t++) {
        const o = ixAt + t * 3;
        const ia = indices[o] | 0;
        const ib = indices[o + 1] | 0;
        const icx = indices[o + 2] | 0;
        if (ia < 0 || ib < 0 || icx < 0 || ia >= vcount || ib >= vcount || icx >= vcount) continue;
        const a0 = meshAt + ia;
        const b0 = meshAt + ib;
        const c0 = meshAt + icx;
        const nextW = writeUvTri(
          out, outU32, base, written, maxOut, depthDenom,
          mx[a0], my[a0], mx[b0], my[b0], mx[c0], my[c0],
          pose[0], pose[1], rc, rs, packed,
          mu[a0], mv[a0], mu[b0], mv[b0], mu[c0], mv[c0],
        );
        if (nextW < 0) {
          instanceEntity = null;
          return written;
        }
        written = nextW;
        base += MESH_UV_FILL_FLOATS;
      }
      continue;
    }
    const fans = vcount - 2;
    const a0 = meshAt;
    for (let t = 0; t < fans; t++) {
      const b0 = meshAt + t + 1;
      const c0 = meshAt + t + 2;
      const nextW = writeUvTri(
        out, outU32, base, written, maxOut, depthDenom,
        mx[a0], my[a0], mx[b0], my[b0], mx[c0], my[c0],
        pose[0], pose[1], rc, rs, packed,
        mu[a0], mv[a0], mu[b0], mv[b0], mu[c0], mv[c0],
      );
      if (nextW < 0) {
        instanceEntity = null;
        return written;
      }
      written = nextW;
      base += MESH_UV_FILL_FLOATS;
    }
  }
  instanceEntity = null;
  return written;
}
