// Collider's columns, the one layout of its block: collider.js binds the component on it and the physics host
// (src/box2d/physicsHost.js) binds the same bytes. It imports only box2dConstants.js (no imports of its own), so the
// physics worker takes it without Component and the engine behind it. Appended, never moved.

import { MAX_POLYGON_VERTICES } from '../box2d/box2dConstants.js';

/** Collider's columns in buffer order (Collider.ARRAY_SCHEMA is a copy of it). */
export const COLLIDER_COLUMNS = Object.freeze({
  active: Uint8Array, // 0 = entity doesn't have this component, 1 = active

  // Shape type
  shapeType: Uint8Array, // ShapeType: Box=0, Circle=1, Polygon=2 (WASM C)

  // Offset from entity position
  offsetX: Float32Array,
  offsetY: Float32Array,

  // Circle shape (also polygon skin radius; 0 = sharp)
  radius: Float32Array,

  // Box shape (local AABB extents; rotates with Transform unless fixedRotation)
  width: Float32Array,
  height: Float32Array,

  // Trigger mode
  isTrigger: Uint8Array, // trigger=only events, no physical response

  // Collision filtering (32 layers max; layer is index 0-31, mask is bitmask)
  // collisionGroupIndex: Box2D-style group (0 = ignore; same negative = never; same positive = always)
  collisionLayer: Uint8Array,
  collisionMask: Uint32Array,
  collisionGroupIndex: Int32Array,

  // Box2D fixture friction (μ). Pair μ = min(μi, μj); 0 = off
  friction: Float32Array,

  // Box2D restitution (bounce), typically 0..1
  restitution: Float32Array,

  // Opt-in contact hit events (impact above world hit threshold)
  enableHitEvents: Uint8Array,

  // Perception / neighbour radius: an entity with one gets a neighbour list (SST-21), which its code reads. The shadow
  // stamp finds its casters itself (LightEmitter.shadowRange); under lighting.walls a casting light on an entity with a
  // visualRange looks for its walls within it (E-529: the lists once fed the CPU shadows, no longer).
  visualRange: Float32Array,

  // Convex polygon (local space) — appended so Circle/AABB field offsets stay stable
  polyCount: Uint8Array, // 0 or 3..MAX_POLYGON_VERTICES
  polyCentroidX: Float32Array,
  polyCentroidY: Float32Array,
  // Strided: index = entity * MAX_POLYGON_VERTICES + vert
  polyVertexX: Object.freeze({ type: Float32Array, length: MAX_POLYGON_VERTICES }),
  polyVertexY: Object.freeze({ type: Float32Array, length: MAX_POLYGON_VERTICES }),
  polyNormalX: Object.freeze({ type: Float32Array, length: MAX_POLYGON_VERTICES }),
  polyNormalY: Object.freeze({ type: Float32Array, length: MAX_POLYGON_VERTICES }),

  // Compute-layer feed (append-only so prior field offsets stay stable)
  layerMask: Uint16Array, // bit i = Layer.id; compute pack uses matching bits
  feedBits: Uint8Array, // opaque shader flags; engine ORs COMPUTE_FLAG_STATIC at pack

  // Compound extras (ColliderFixture pool). 0 = single-shape path.
  fixtureCount: Uint16Array,
});
