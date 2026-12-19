/**
 * The physics worker whole on the shipped WASM (physicsWorkerBodies.mjs), no gravity, sleeping off, for its force pass:
 * before each step RigidBody.ax / ay / angularAccel go to Box2D as a force (× mass) and a torque (× the rotational
 * inertia, N-4). On the 'batch' path that is one call into Box2D (the bodies_apply_accelerations export, W28); on the
 * 'per-body' path, the one a build without that export takes, a call per body (weedjsPost.js applyForcesAndTorque:
 * body_apply_force_center, body_apply_torque), which the worker's wasmCalls record.
 */
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { bootPhysicsBodies } from './physicsWorkerBodies.mjs';

export const FORCE_PATHS = ['batch', 'per-body'];

/** A step of the worker's 'step' message (1000 / 60 ms): one Box2D step of 1/60 s. */
export const DT = 1 / 60;

/**
 * @param {number} n entities
 * @param {'batch' | 'per-body'} [path]
 */
export function bootForceWorker(n, path = 'batch') {
  const withoutBatch = ({ context }) => {
    delete context.Module._bodies_apply_accelerations;
    delete context.Module._bodies_apply_accelerations_u32;
  };
  const w = bootPhysicsBodies(
    n,
    { physics: { gravity: { x: 0, y: 0 }, sleeping: false } },
    path === 'per-body' ? withoutBatch : null,
  );
  return {
    ...w,
    /**
     * Spawns a body on slot e, made by the next step: a circle of `radius`, a box of `width` × `height`, or with
     * neither a RigidBody alone (no shape); its mass set as rigidBody.mass = m sets it (invMass and the rotational
     * inertia follow from the collider).
     */
    body(e, { x = 0, y = 0, radius = 0, width = 0, height = 0, mass = 1, isStatic = false, fixedRotation = false }) {
      w.spawn(e, (i) => {
        RigidBody.active[i] = 1;
        RigidBody.static[i] = isStatic ? 1 : 0;
        RigidBody.fixedRotation[i] = fixedRotation ? 1 : 0;
        if (radius > 0 || width > 0) {
          Collider.active[i] = 1;
          Collider.collisionMask[i] = 0xffffffff;
          Collider.shapeType[i] = radius > 0 ? ShapeType.Circle : ShapeType.Box;
          Collider.radius[i] = radius;
          Collider.width[i] = width;
          Collider.height[i] = height;
        }
        Transform.x[i] = x;
        Transform.y[i] = y;
        Transform.rotC[i] = 1;
        Transform.rotS[i] = 0;
        RigidBody.setMass(i, mass);
      });
    },
    /** One step; the forces ([entity, fx, fy]) and torques ([entity, torque]) the per-body path sent Box2D in it. */
    stepForces() {
      const from = w.wasmCalls.length;
      w.step();
      const calls = w.wasmCalls.slice(from);
      return {
        forces: calls.filter((c) => c[0] === 'body_apply_force_center').map(([, e, fx, fy]) => [e, fx, fy]),
        torques: calls.filter((c) => c[0] === 'body_apply_torque').map(([, e, t]) => [e, t]),
      };
    },
  };
}
