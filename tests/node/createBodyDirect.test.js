/**
 * E-91. The physics worker (createBodyForEntity, weedjsPost.js) calls the wasm body creators with the numbers directly,
 * instead of building an options object that PhysicsWorld.create / createCircle / createBox / createPolygon spread over
 * their defaults. That option API left physicsApi.js (N-303 CR-2); its merging stays here as the reference: for random
 * bodies of every kind, written to the engine's components as a scene writes them, the worker, run whole on the shipped
 * WASM (bodySlotWorld.mjs), must pass Box2D exactly what the options API passed (a polygon's vertices compared by value,
 * read from Box2D's memory as the creator is called: the API malloc'd a copy, the direct call writes them to the
 * fixtures' heap scratch).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { ShapeType, Box2dBodyType, DEFAULT_FILTER_MASK, MAX_POLYGON_VERTICES } from '../../src/box2d/box2dConstants.js';
import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { bootBodySlotWorld } from '../helpers/bodySlotWorld.mjs';

const MAX_POLY_VERTS = MAX_POLYGON_VERTICES;
const CREATORS = ['create_body', 'create_body_box', 'create_body_circle', 'create_body_polygon'];

// The option API as physicsApi.js had it (its DEFAULT_MATERIAL and the four creators), returning the export each one
// called with its arguments. A polygon's vertex pointer is the vertex list.
const DEFAULT_MATERIAL = Object.freeze({
  density: 1.0,
  friction: 0.3,
  restitution: 0.0,
  linearDamping: 0.0,
  angularDamping: 0.0,
  gravityScale: 1.0,
  vx: 0.0,
  vy: 0.0,
  angularVelocity: 0.0,
  isSensor: false,
  enableHitEvents: false,
  categoryBits: 1,
  maskBits: DEFAULT_FILTER_MASK,
});

/** The material and filter arguments every shaped creator took after its shape's own. */
function shapedTail(o) {
  return [
    o.density, o.friction, o.restitution, o.linearDamping, o.angularDamping, o.gravityScale,
    o.vx, o.vy, o.angularVelocity, o.isSensor ? 1 : 0, o.enableHitEvents ? 1 : 0,
    o.categoryBits, o.maskBits, o.groupIndex ?? 0, o.fixedRotation ? 1 : 0, o.entity ?? o.entityIndex ?? -1,
  ];
}

function optionApi(worldId) {
  return {
    create(options) {
      const o = { ...DEFAULT_MATERIAL, ...options };
      return ['create_body', worldId, o.type ?? Box2dBodyType.DYNAMIC, o.x ?? 0, o.y ?? 0, o.angle ?? 0,
        o.linearDamping, o.angularDamping, o.gravityScale, o.vx, o.vy, o.angularVelocity,
        o.fixedRotation ? 1 : 0, o.entity ?? o.entityIndex ?? -1];
    },
    createBox(options) {
      const o = { ...DEFAULT_MATERIAL, ...options };
      return ['create_body_box', worldId, o.type ?? Box2dBodyType.DYNAMIC, o.x ?? 0, o.y ?? 0, o.angle ?? 0,
        o.hx ?? 0.5, o.hy ?? 0.5, o.offsetX ?? 0, o.offsetY ?? 0, ...shapedTail(o)];
    },
    createCircle(options) {
      const o = { ...DEFAULT_MATERIAL, ...options };
      return ['create_body_circle', worldId, o.type ?? Box2dBodyType.DYNAMIC, o.x ?? 0, o.y ?? 0, o.angle ?? 0,
        o.radius ?? 0.5, o.offsetX ?? 0, o.offsetY ?? 0, ...shapedTail(o)];
    },
    createPolygon(options) {
      const o = { ...DEFAULT_MATERIAL, ...options };
      const verts = o.verts ?? o.vertices;
      // The API copied the vertices into Box2D's heap as float32.
      const heapCopy = Array.from(Float32Array.from(verts));
      return ['create_body_polygon', worldId, o.type ?? Box2dBodyType.DYNAMIC, o.x ?? 0, o.y ?? 0, o.angle ?? 0,
        heapCopy, verts.length / 2, o.offsetX ?? 0, o.offsetY ?? 0, ...shapedTail(o), o.radius > 0 ? o.radius : 0];
    },
  };
}

const N = 64;

/** Random components for N entities, written to the engine's columns (the worker reads the same memory). */
function writeRandomComponents(seed) {
  let a = seed >>> 0;
  const rng = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const spread = () => (rng() - 0.5) * 400;
  const shapes = [ShapeType.Circle, ShapeType.Box, ShapeType.Polygon];
  for (let i = 0; i < N; i++) {
    RigidBody.active[i] = rng() < 0.8 ? 1 : 0;
    Collider.active[i] = rng() < 0.85 ? 1 : 0;
    Collider.shapeType[i] = shapes[(rng() * 3) | 0];
    RigidBody.static[i] = rng() < 0.3 ? 1 : 0;
    Collider.friction[i] = rng() < 0.2 ? -1 : rng();
    Collider.restitution[i] = rng();
    Collider.enableHitEvents[i] = rng() < 0.5 ? 1 : 0;
    RigidBody.linearDamping[i] = rng();
    RigidBody.angularDamping[i] = rng();
    Transform.rotation[i] = spread();
    Transform.x[i] = spread();
    Transform.y[i] = spread();
    Collider.offsetX[i] = spread();
    Collider.offsetY[i] = spread();
    RigidBody.vx[i] = spread();
    RigidBody.vy[i] = spread();
    RigidBody.angularVelocity[i] = spread();
    Collider.isTrigger[i] = rng() < 0.2 ? 1 : 0;
    Collider.collisionMask[i] = (rng() * 0xffffffff) >>> 0;
    Collider.collisionGroupIndex[i] = ((rng() - 0.5) * 20) | 0;
    // A circle's radius, a polygon's skin (0 for some).
    Collider.radius[i] = rng() < 0.3 ? 0 : 1 + rng() * 30;
    Collider.width[i] = 1 + rng() * 60;
    Collider.height[i] = 1 + rng() * 60;
    Collider.polyCount[i] = (rng() * (MAX_POLY_VERTS + 1)) | 0;
    for (let v = 0; v < MAX_POLY_VERTS; v++) {
      Collider.polyVertexX[i * MAX_POLY_VERTS + v] = (rng() - 0.5) * 80;
      Collider.polyVertexY[i * MAX_POLY_VERTS + v] = (rng() - 0.5) * 80;
    }
    RigidBody.fixedRotation[i] = rng() < 0.3 ? 1 : 0;
    // A layer past 31 is category 1. A polygon's mass is left 0 (density 1): the area Box2D weighs a skinned polygon
    // by is polygonSkinMass.wasm.test.js's.
    Collider.collisionLayer[i] = (rng() * 34) | 0;
    RigidBody.mass[i] = Collider.shapeType[i] === ShapeType.Polygon ? 0 : rng() * 3000;
    // DX-KINEMATIC (drawn last: the columns above keep their values).
    RigidBody.kinematic[i] = rng() < 0.2 ? 1 : 0;
  }
}

/** The options createBodyForEntity built before E-91 from entity i's components, passed to the options API. */
function referenceCalls(api, i) {
  const rb = RigidBody.active[i] !== 0;
  const col = Collider.active[i] !== 0;
  const shape = Collider.shapeType[i] | 0;
  const isStatic = !rb || RigidBody.static[i] !== 0 || shape === ShapeType.Chain;
  const rawFriction = Collider.friction[i];
  const fixedRotation = RigidBody.fixedRotation[i] !== 0;
  const layer = Collider.collisionLayer[i];
  // RigidBody.mass over the shape's area (1 without a mass).
  const area = shape === ShapeType.Circle ? Math.PI * Collider.radius[i] * Collider.radius[i]
    : shape === ShapeType.Box ? Collider.width[i] * Collider.height[i] : 0;
  const mass = RigidBody.mass[i];
  const moving = RigidBody.kinematic[i] !== 0 ? Box2dBodyType.KINEMATIC : Box2dBodyType.DYNAMIC;
  const opts = {
    type: isStatic ? Box2dBodyType.STATIC : moving,
    x: Transform.x[i],
    y: Transform.y[i],
    angle: fixedRotation ? 0 : Transform.rotation[i],
    offsetX: Collider.offsetX[i],
    offsetY: Collider.offsetY[i],
    density: mass > 0 && area > 0 ? mass / area : 1,
    friction: rawFriction >= 0 ? rawFriction : 0,
    restitution: Collider.restitution[i] || 0,
    linearDamping: RigidBody.linearDamping[i] || 0,
    angularDamping: RigidBody.angularDamping[i] || 0,
    gravityScale: 1,
    vx: RigidBody.vx[i],
    vy: RigidBody.vy[i],
    angularVelocity: RigidBody.angularVelocity[i],
    isSensor: Collider.isTrigger[i] !== 0,
    enableHitEvents: Collider.enableHitEvents[i] !== 0,
    categoryBits: layer <= 31 ? 1 << layer : 1,
    maskBits: Collider.collisionMask[i] >>> 0,
    groupIndex: Collider.collisionGroupIndex[i] | 0,
    fixedRotation,
    entityIndex: i,
  };
  if (rb && !col) return [api.create(opts)];
  if (!col) return [];
  const radius = Collider.radius[i];
  // A circle without a radius makes no body (radius doubles as a polygon's skin, 0 for some here).
  if (shape === ShapeType.Circle) return radius > 0 ? [api.createCircle({ ...opts, radius })] : [];
  if (shape === ShapeType.Box) {
    return [api.createBox({ ...opts, hx: Collider.width[i] * 0.5, hy: Collider.height[i] * 0.5 })];
  }
  const count = Collider.polyCount[i] | 0;
  if (count < 3) return [];
  const verts = [];
  const base = i * MAX_POLY_VERTS;
  for (let v = 0; v < count; v++) verts.push(Collider.polyVertexX[base + v], Collider.polyVertexY[base + v]);
  return [api.createPolygon({ ...opts, verts, radius: radius > 0 ? radius : 0 })];
}

test('the physics worker passes the wasm creators what the options API passed', () => {
  const kinds = new Set();
  for (const seed of [1, 2, 3, 4]) {
    let worldId = NaN;
    const polygonVertices = new Map();
    const w = bootBodySlotWorld(N, {
      wrap: {
        create_world: (exported) => (...args) => (worldId = exported(...args)),
        // The vertices the pointer holds as the creator reads them (the entity is the second last argument).
        create_body_polygon: (exported) => (...args) => {
          const [, , , , , pointer, count] = args;
          const at = pointer >> 2;
          polygonVertices.set(args.at(-2), Array.from(w.context.Module.HEAPF32.subarray(at, at + count * 2)));
          return exported(...args);
        },
      },
    });
    try {
      for (let i = 0; i < N; i++) w.spawn(i, () => {});
      writeRandomComponents(seed);
      // Read before the step, which moves the bodies it makes.
      const wanted = Array.from({ length: N }, (_, i) => referenceCalls(optionApi(worldId), i));
      const since = w.wasmCalls.length;
      w.step();
      const made = new Map();
      for (const call of w.wasmCalls.slice(since)) {
        if (!CREATORS.includes(call[0])) continue;
        const entity = call[0] === 'create_body_polygon' ? call.at(-2) : call.at(-1);
        const got = call.slice();
        if (call[0] === 'create_body_polygon') got[6] = polygonVertices.get(entity);
        assert.ok(!made.has(entity), `seed ${seed}: entity ${entity} made once`);
        made.set(entity, got);
      }
      for (let i = 0; i < N; i++) {
        const want = wanted[i];
        assert.deepEqual(made.has(i) ? [made.get(i)] : [], want, `seed ${seed} entity ${i}`);
        if (want[0]) kinds.add(want[0][0]);
      }
    } finally {
      w.release();
    }
  }
  assert.deepEqual([...kinds].sort(), CREATORS);
});
