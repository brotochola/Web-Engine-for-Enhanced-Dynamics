// Minimal entity pool so Scene allocates Transform/RigidBody/Collider SABs.
// Physics host requires those buffers even when nothing is spawned.

const { GameObject, RigidBody, Collider } = WEED;

export class ParticleLabStub extends GameObject {
  static components = [RigidBody, Collider];
}
