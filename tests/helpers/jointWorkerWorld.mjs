/**
 * The physics worker on the shipped WASM (physicsWorkerBodies.mjs) with the scene's Joint pool: the pool's buffer laid
 * in this realm by Joint (a logic worker's view of it, its free list in order) and handed to the worker in the init's
 * `joints`, as the scene hands it. Joint.add*, update and remove act on the pool; the worker's step syncs it into Box2D
 * and publishes the joints that broke into the ring box2dReady names (jointBreakSab), which `hear` drains as a logic
 * worker does (Joint._removeMade for each break).
 *
 * What Box2D holds is read from the worker's own calls (wasmCalls): `joint_configure` names each joint it made (its
 * handle and its pool index), `destroy_joint` the handles it let go; the wrapper's get_joint_count says how many it
 * holds.
 */
import { Joint } from '../../src/core/joint.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { drainJointBreakRing } from '../../src/box2d/box2dJointBreakRing.js';
import { bootPhysicsBodies } from './physicsWorkerBodies.mjs';

/**
 * A body's components at (x, y): a box `size` wide (a circle `size` across with `circle`), dynamic unless `type` says
 * static or kinematic, touching nothing (mask 0) unless `mask` says.
 */
export function bodyAt(x, y, { type = 'dynamic', angle = 0, size = 1, circle = false, mass = 1, mask = 0 } = {}) {
  return (e) => {
    RigidBody.active[e] = 1;
    RigidBody.static[e] = type === 'static' ? 1 : 0;
    RigidBody.kinematic[e] = type === 'kinematic' ? 1 : 0;
    RigidBody.mass[e] = type === 'dynamic' ? mass : 0;
    Collider.active[e] = 1;
    Collider.shapeType[e] = circle ? ShapeType.Circle : ShapeType.Box;
    Collider.radius[e] = size / 2;
    Collider.width[e] = size;
    Collider.height[e] = size;
    Collider.collisionMask[e] = mask;
    Transform.x[e] = x;
    Transform.y[e] = y;
    Transform.rotation[e] = angle;
    Transform.rotC[e] = Math.cos(angle);
    Transform.rotS[e] = Math.sin(angle);
  };
}

/**
 * @param {number} n entities
 * @param {number} maxJoints the pool's size (physics.maxJoints)
 * @param {{ physics?: object, onLoad?: (worker: object) => void }} [options] the physics config (lengthUnitsPerMeter 1
 *   unless it says), and what runs on the loaded worker before its init
 */
export function bootJointWorker(n, maxJoints, { physics = {}, onLoad = null } = {}) {
  const data = new SharedArrayBuffer(Joint.getBufferSize(maxJoints, n));
  Joint.initializeArrays(data, maxJoints, n);
  const free = new SharedArrayBuffer(maxJoints * 2);
  const top = new SharedArrayBuffer(8);
  resetFreeList(new Int32Array(top), new Uint16Array(free), maxJoints, 1);
  Joint.initialize(maxJoints);
  Joint.initializeFreeList(free, top);
  const w = bootPhysicsBodies(
    n,
    { physics: { lengthUnitsPerMeter: 1, ...physics }, joints: { enabled: true, maxJoints, entityIdWidth: 16, data } },
    onLoad,
  );
  const breaks = new Int32Array(w.ready.jointBreakSab);
  let cursor = 0;
  const { release } = w;
  return {
    ...w,
    breaks,
    /** The pool indices of the joints Box2D holds now, from the worker's calls. */
    live() {
      const byHandle = new Map();
      for (const [name, ...args] of w.wasmCalls) {
        if (name === 'joint_configure') byHandle.set(args[0], args[1]);
        else if (name === 'destroy_joint') byHandle.delete(args[0]);
      }
      return [...byHandle.values()].sort((a, b) => a - b);
    },
    /** How many joints Box2D's wrapper holds. */
    count: () => w.fn('get_joint_count')(),
    /** The worker's calls named `name` since `from` (an index into wasmCalls). */
    calls: (name, from = 0) => w.wasmCalls.slice(from).filter((c) => c[0] === name),
    steps(count, deltaMs) {
      for (let i = 0; i < count; i++) w.step(deltaMs);
    },
    /** A logic worker's read of the breaks: each one's joint taken out of the pool (Joint._removeMade), listed. */
    hear() {
      const heard = [];
      cursor = drainJointBreakRing(breaks, cursor, (joint, a, b, genA, genB, revision) => {
        Joint._removeMade(joint, revision);
        heard.push(joint);
      }).nextCursor;
      return heard;
    },
    release() {
      release();
      Joint.reset();
    },
  };
}
