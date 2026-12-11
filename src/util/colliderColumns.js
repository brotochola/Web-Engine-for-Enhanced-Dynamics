// The columns a kernel reads to cast at the scene's colliders (wasm/rayShapes.h and the kernels that include it): the pose
// and Transform.active, Collider's shape, its fixtures (ColliderFixture) and its chain points (ChainPoints). The bullet
// tick and the line of sight keep them at slots of their own tables, under the same names.

import { putColumn } from './wasmColumnTable.js';

/**
 * Writes those columns' byte offsets into table `t`, each at `slot[name]`. Returns 0 when one the scene has is not in
 * `buffer` (the kernel's memory), or one every scene with colliders has is missing; 1 otherwise. A scene without the
 * fixtures' or the chains' pool writes 0 for its columns, which the kernels read as absent.
 * @param {Uint32Array} t
 * @param {Record<string, number>} slot
 * @param {ArrayBufferLike} buffer
 * @returns {0|1}
 */
export function putColliderColumns(t, slot, buffer, Transform, Collider, ColliderFixture, ChainPoints) {
  let ok = 1;
  ok &= putColumn(t, slot.tActive, Transform.active, true, buffer);
  ok &= putColumn(t, slot.tX, Transform.x, true, buffer);
  ok &= putColumn(t, slot.tY, Transform.y, true, buffer);
  ok &= putColumn(t, slot.tRotC, Transform.rotC, true, buffer);
  ok &= putColumn(t, slot.tRotS, Transform.rotS, true, buffer);
  ok &= putColumn(t, slot.cActive, Collider.active, true, buffer);
  ok &= putColumn(t, slot.cShape, Collider.shapeType, true, buffer);
  ok &= putColumn(t, slot.cLayer, Collider.collisionLayer, true, buffer);
  ok &= putColumn(t, slot.cOffX, Collider.offsetX, true, buffer);
  ok &= putColumn(t, slot.cOffY, Collider.offsetY, true, buffer);
  ok &= putColumn(t, slot.cRadius, Collider.radius, true, buffer);
  ok &= putColumn(t, slot.cWidth, Collider.width, true, buffer);
  ok &= putColumn(t, slot.cHeight, Collider.height, true, buffer);
  ok &= putColumn(t, slot.cPolyCount, Collider.polyCount, true, buffer);
  ok &= putColumn(t, slot.cFixtureCount, Collider.fixtureCount, true, buffer);
  ok &= putColumn(t, slot.cPvx, Collider.polyVertexX, true, buffer);
  ok &= putColumn(t, slot.cPvy, Collider.polyVertexY, true, buffer);
  ok &= putColumn(t, slot.cPnx, Collider.polyNormalX, true, buffer);
  ok &= putColumn(t, slot.cPny, Collider.polyNormalY, true, buffer);
  const fx = ColliderFixture;
  ok &= putColumn(t, slot.fActive, fx.active, false, buffer);
  ok &= putColumn(t, slot.fNext, fx.next, false, buffer);
  ok &= putColumn(t, slot.fVertCount, fx.vertCount, false, buffer);
  ok &= putColumn(t, slot.fVx, fx.vertexX, false, buffer);
  ok &= putColumn(t, slot.fVy, fx.vertexY, false, buffer);
  ok &= putColumn(t, slot.fNx, fx.normalX, false, buffer);
  ok &= putColumn(t, slot.fNy, fx.normalY, false, buffer);
  ok &= putColumn(t, slot.fHead, fx.head, false, buffer);
  t[slot.fMax] = fx.maxCount;
  const ch = ChainPoints;
  ok &= putColumn(t, slot.pXY, ch.xy, false, buffer);
  ok &= putColumn(t, slot.pBegin, ch.begin, false, buffer);
  ok &= putColumn(t, slot.pCount, ch.count, false, buffer);
  ok &= putColumn(t, slot.pLoop, ch.loop, false, buffer);
  return ok === 1 ? 1 : 0;
}
