// RigidBody's columns, the one layout of its block: rigidBody.js binds the component on it and the physics host
// (src/box2d/physicsHost.js) binds the same bytes; this module imports nothing, so the physics worker takes it without
// Component and the engine behind it. Appended, never moved. vx/vy/angularVelocity/sleeping/speed are not columns: they
// live in Box2D's memory (rigidBody.js).

/** RigidBody's columns in buffer order (RigidBody.ARRAY_SCHEMA is a copy of it). */
export const RIGID_BODY_COLUMNS = Object.freeze({
  active: Uint8Array, // 0 = entity doesn't have this component, 1 = active
  static: Uint8Array, // 0 = dynamic, 1 = static, 2 = static because the collider is a chain

  ax: Float32Array,
  ay: Float32Array,

  // Previous pose (physics writes each step before world.step)
  px: Float32Array,
  py: Float32Array,
  pRotation: Float32Array,

  // Angular acceleration (rad/s²) for this step: physics applies torque =
  // angularAccel × inertia (mass for a body without inertia; N-4).
  angularAccel: Float32Array,

  // Mass properties
  mass: Float32Array,
  invMass: Float32Array,
  inertia: Float32Array,
  invInertia: Float32Array,

  // Damping (Box2D body linearDamping / angularDamping)
  linearDamping: Float32Array,
  angularDamping: Float32Array,

  /** 1 = lock Box2D angular DOF (motionLocks.angularZ); sprite stays upright */
  fixedRotation: Uint8Array,

  // Linear sleep speed (length units/s ≈ px/s). 0 = Box2D default
  sleepThreshold: Float32Array,

  // DX-KINEMATIC: 1 = a kinematic body. It moves by its velocity alone (setVelocity, angularVelocity,
  // moveKinematicTo): forces, gravity and contacts do not move it, and it pushes the dynamic bodies it meets. Static
  // and kinematic exclude each other (the last one set wins). Appended.
  kinematic: Uint8Array,
});
