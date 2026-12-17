// The chain points' buffer, the one layout of it: ChainPoints (chainPoints.js) sizes and binds it with this and the
// physics host (src/box2d/physicsHost.js) binds the same bytes (it reads xy, begin, count and loop). It imports
// nothing, so the physics worker takes it without ChainPoints and the engine behind it.

const align4 = (o) => (o + 3) & ~3;

/**
 * Walks the chain columns for n points and e entities from `byteOffset`: the points (Float32 x, y), each entity's
 * first point (Int32), count and capacity (Uint16), loop flag (Uint8), the free spans' begins (Int32) and capacities
 * (Uint16), the free stack's top and the bump cursor (Int32 each). With a buffer, sets each view on `pool`. Returns the
 * byte past the end.
 * @param {object | null} pool where the views go (the ChainPoints class, or the physics host's object)
 * @param {ArrayBufferLike | null} buffer null to size only
 * @param {number} maxPoints
 * @param {number} entityCount
 * @param {number} byteOffset where the columns start (the engine block's byte, or 0)
 */
export function layChainPoints(pool, buffer, maxPoints, entityCount, byteOffset) {
  const bind = buffer !== null;
  const n = maxPoints | 0;
  const e = entityCount | 0;
  let offset = byteOffset | 0;
  if (bind) pool.xy = new Float32Array(buffer, offset, n * 2);
  offset += n * 2 * 4;
  if (bind) pool.begin = new Int32Array(buffer, offset, e);
  offset += e * 4;
  if (bind) pool.count = new Uint16Array(buffer, offset, e);
  offset = align4(offset + e * 2);
  if (bind) pool.cap = new Uint16Array(buffer, offset, e);
  offset = align4(offset + e * 2);
  if (bind) pool.loop = new Uint8Array(buffer, offset, e);
  offset = align4(offset + e);
  if (bind) pool.freeBegin = new Int32Array(buffer, offset, e);
  offset += e * 4;
  if (bind) pool.freeCap = new Uint16Array(buffer, offset, e);
  offset = align4(offset + e * 2);
  if (bind) pool.freeTop = new Int32Array(buffer, offset, 1);
  offset += 4;
  if (bind) pool.bump = new Int32Array(buffer, offset, 1);
  return offset + 4;
}
