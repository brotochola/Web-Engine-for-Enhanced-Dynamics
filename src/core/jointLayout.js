// The joint pool's buffer, the one layout of it: Joint (joint.js) sizes and binds the pool with it and the physics
// host (src/box2d/physicsHost.js) binds the same bytes. It imports nothing, so the physics worker takes it without
// Joint and the engine behind it.

/**
 * CR-19: the joint pool's columns in buffer order (append, don't move). [field, array type]: a 1-byte column pads to
 * 4 bytes after it. PAIRS is the entity pair (entityA and entityB, two Uint32 columns, when ids are 4 bytes; one packed
 * Uint32 column, pairs, when 2), META the active list's two Int32 words (activeMeta, activeCount, activeListLock), ALIGN
 * pads to 4 bytes, HEAD the per-entity list heads (entityCount Uint16, or none).
 */
const PAIRS = 1;
const META = 2;
const ALIGN = 3;
const HEAD = 4;
export const JOINT_LAYOUT = [
  ['type', Uint8Array],
  [PAIRS],
  ['localAnchorAX', Float32Array], ['localAnchorAY', Float32Array], ['localAnchorBX', Float32Array], ['localAnchorBY', Float32Array],
  ['forceThreshold', Float32Array], ['torqueThreshold', Float32Array],
  ['active', Uint8Array],
  // Distance
  ['length', Float32Array], ['enableSpring', Uint8Array], ['hertz', Float32Array], ['dampingRatio', Float32Array],
  // Revolute (and prismatic)
  ['enableLimit', Uint8Array], ['lowerAngle', Float32Array], ['upperAngle', Float32Array],
  ['enableMotor', Uint8Array], ['motorSpeed', Float32Array], ['maxMotorTorque', Float32Array],
  // Weld (linearHertz is prismatic's axis angle too)
  ['linearHertz', Float32Array], ['angularHertz', Float32Array],
  ['linearDampingRatio', Float32Array], ['angularDampingRatio', Float32Array],
  // The dense active list, revisions, the intrusive per-entity lists
  ['activeIndices', Uint16Array], ['activeIndexPositions', Uint16Array],
  [META],
  ['revision', Uint32Array], [ALIGN],
  ['nextA', Uint16Array], ['nextB', Uint16Array], [ALIGN],
  [HEAD], [ALIGN],
];

const align4 = (o) => Math.ceil(o / 4) * 4;

/**
 * Walks JOINT_LAYOUT for n joints and e entities: with a buffer, sets each column's view on `pool` (null with none: the
 * pair columns that do not apply, the heads when e is 0). Returns the bytes the pool takes.
 * @param {object | null} pool where the views go (the Joint class, or the physics host's object)
 * @param {ArrayBufferLike | null} buffer null to size only
 * @param {number} n joints
 * @param {number} e entities (0: no per-entity heads)
 * @param {boolean} wide entity ids of 4 bytes
 */
export function layJoints(pool, buffer, n, e, wide) {
  const bind = buffer !== null;
  let offset = 0;
  for (const [name, Type] of JOINT_LAYOUT) {
    if (name === PAIRS) {
      if (bind) {
        pool.entityA = wide ? new Uint32Array(buffer, offset, n) : null;
        pool.entityB = wide ? new Uint32Array(buffer, offset + n * 4, n) : null;
        pool.pairs = wide ? null : new Uint32Array(buffer, offset, n);
      }
      offset += wide ? n * 8 : n * 4;
    } else if (name === META) {
      if (bind) {
        pool.activeMeta = new Int32Array(buffer, offset, 2);
        pool.activeCount = new Int32Array(buffer, offset, 1);
        pool.activeListLock = new Int32Array(buffer, offset + 4, 1);
      }
      offset += 8;
    } else if (name === ALIGN) {
      offset = align4(offset);
    } else if (name === HEAD) {
      if (bind) pool.head = e > 0 ? new Uint16Array(buffer, offset, e) : null;
      offset += e * 2;
    } else {
      if (bind) pool[name] = new Type(buffer, offset, n);
      offset += n * Type.BYTES_PER_ELEMENT;
      if (Type.BYTES_PER_ELEMENT === 1) offset = align4(offset);
    }
  }
  return offset;
}
