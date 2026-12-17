// The collider fixture pool's buffer, the one layout of it: ColliderFixture (colliderFixture.js) sizes and binds the
// pool with it and the physics host (src/box2d/physicsHost.js) binds the same bytes. It imports only box2dConstants.js
// (no imports of its own), so the physics worker takes it without ColliderFixture and the engine behind it.

import { MAX_POLYGON_VERTICES } from '../box2d/box2dConstants.js';

const V = MAX_POLYGON_VERTICES;
const align4 = (o) => Math.ceil(o / 4) * 4;

/**
 * Walks the pool's columns for n fixtures and e entities from `byteOffset`: active (Uint8), entity (an entity id of
 * `idBytes`), next (Uint16), vertCount (Uint8), the vertices and normals (Float32, MAX_POLYGON_VERTICES a fixture), the
 * per-entity heads (Uint16, none when e is 0) and the revision word. With a buffer, sets each view on `pool`. Returns
 * the byte past the end.
 * @param {object | null} pool where the views go (the ColliderFixture class, or the physics host's object)
 * @param {ArrayBufferLike | null} buffer null to size only
 * @param {number} maxFixtures
 * @param {number} entityCount
 * @param {number} idBytes 2 or 4 (the scene's entity id width)
 * @param {number} byteOffset where the columns start (the engine block's byte, or 0)
 */
export function layColliderFixtures(pool, buffer, maxFixtures, entityCount, idBytes, byteOffset) {
  const bind = buffer !== null;
  const n = maxFixtures | 0;
  const e = entityCount | 0;
  let offset = byteOffset | 0;
  if (bind) pool.active = new Uint8Array(buffer, offset, n);
  offset = align4(offset + n);
  if (bind) pool.entity = idBytes === 4 ? new Uint32Array(buffer, offset, n) : new Uint16Array(buffer, offset, n);
  offset += n * idBytes;
  if (bind) pool.next = new Uint16Array(buffer, offset, n);
  offset += n * 2;
  if (bind) pool.vertCount = new Uint8Array(buffer, offset, n);
  offset = align4(offset + n);
  if (bind) pool.vertexX = new Float32Array(buffer, offset, n * V);
  offset += n * V * 4;
  if (bind) pool.vertexY = new Float32Array(buffer, offset, n * V);
  offset += n * V * 4;
  if (bind) pool.normalX = new Float32Array(buffer, offset, n * V);
  offset += n * V * 4;
  if (bind) pool.normalY = new Float32Array(buffer, offset, n * V);
  offset += n * V * 4;
  offset = align4(offset);
  if (bind) pool.head = e > 0 ? new Uint16Array(buffer, offset, e) : null;
  offset += e * 2;
  offset = align4(offset);
  if (bind) pool.revision = new Uint32Array(buffer, offset, 1);
  return offset + 4;
}
