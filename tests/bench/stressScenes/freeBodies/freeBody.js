import WEED from '/src/index.js';

const { GameObject, RigidBody, Collider } = WEED;

/** A body that drifts and turns, the same drift for all so none ever touches another; nothing draws it. */
export class FreeBody extends GameObject {
  static components = [RigidBody, Collider];

  onSpawned({ x = 0, y = 0, drift = 0, spin = 0 } = {}) {
    this.x = x;
    this.y = y;
    this.collider.radius = 4;
    this.rigidBody.linearDamping = 0;
    this.rigidBody.angularDamping = 0;
    this.setVelocity(drift, 0);
    this.rigidBody.angularVelocity = spin;
  }
}
