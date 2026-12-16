/**
 * Mesh-only bodies in fast motion, for films: what Pixi draws from the physics pose slots.
 *
 * A body drawn by MeshRenderer alone (no sprite in the render queue) takes its pose from the pose slot Pixi latches
 * for the queue frame it draws (pixiWorker.js, the mesh pose views). Physics writes the slots in turn, so a slot Pixi
 * reads can be rewritten while it draws (posePublish.wasm.test.js). Sprites never read a slot in Pixi, and the demos'
 * mesh bodies barely move, so this scene gives a film something to see: `count` stars (default 24) bouncing at
 * 500-900 px/s and spinning inside four walls, no gravity, no friction, full bounce, on a light physics load (a short
 * step publishes early in the vsync).
 *
 *   node tests/bench/filmScene.mjs --scene /tests/bench/stressScenes/meshBodyMotionScene.js \
 *     --scene-export MeshBodyMotionScene --seconds 8 --out D:/tmp/films/meshBodies.mp4 [--vs <rev>]
 */

const { Scene, Camera, LAYER_KIND, GameObject, RigidBody, Collider, MeshRenderer, enums, rng } = WEED;
const { ShapeType } = enums;

const WORLD_W = 1280;
const WORLD_H = 720;
const WALL = 40;

function queryNumber(name, fallback) {
  try {
    const raw = new URLSearchParams(globalThis.location?.search || '').get(name);
    const n = Number(raw);
    return raw != null && raw !== '' && Number.isFinite(n) && n > 0 ? n : fallback;
  } catch {
    return fallback;
  }
}

const COUNT = queryNumber('count', 24) | 0;

function starPoints(outer, inner, points) {
  const xy = new Float32Array(points * 4);
  let o = 0;
  for (let i = 0; i < points * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const r = (i & 1) === 0 ? outer : inner;
    xy[o++] = Math.cos(a) * r;
    xy[o++] = Math.sin(a) * r;
  }
  return xy;
}

const STAR = starPoints(26, 11, 5);

/** A wall: a static body (a collider without a RigidBody), drawn as its collider's fill. */
class MotionWall extends GameObject {
  static components = [Collider, MeshRenderer];

  onSpawned(cfg = {}) {
    this.x = cfg.x;
    this.y = cfg.y;
    this.collider.shapeType = ShapeType.Box;
    this.collider.width = cfg.w;
    this.collider.height = cfg.h;
    this.collider.friction = 0;
    this.collider.restitution = 1;
    this.collider.visualRange = 0;
    this.setLayer('mesh');
    this.meshRenderer.tint = 0x5c6b73;
  }
}

/** A star on a dynamic body: its picture is the mesh alone, so Pixi draws it from the pose slot. */
class MotionStar extends GameObject {
  static components = [RigidBody, Collider, MeshRenderer];

  onSpawned(cfg = {}) {
    this.x = cfg.x;
    this.y = cfg.y;
    this.collider.radius = 24;
    this.collider.friction = 0;
    this.collider.restitution = 1;
    this.collider.visualRange = 0;
    this.setLayer('mesh');
    this.meshRenderer.tint = cfg.tint;
    this.meshRenderer.setPolygon(STAR);
    this.setVelocity(cfg.vx, cfg.vy);
    this.angularVelocity = cfg.spin;
  }
}

export class MeshBodyMotionScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 0x5eed,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 160, maxNeighbors: 16 },
    logic: { numberOfLogicWorkers: 1 },
    physics: { subStepCount: 4, gravity: { x: 0, y: 0 }, sleeping: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { backend: 'webgl' },
    lighting: { enabled: false },
    layers: {
      mesh: { kind: LAYER_KIND.MESH, zIndex: 2 },
    },
  };

  static assets = { textures: {} };

  static entities = [
    [MotionWall, 4],
    [MotionStar, COUNT],
  ];

  create() {
    MotionWall.spawn({ x: WORLD_W * 0.5, y: WALL * 0.5, w: WORLD_W, h: WALL });
    MotionWall.spawn({ x: WORLD_W * 0.5, y: WORLD_H - WALL * 0.5, w: WORLD_W, h: WALL });
    MotionWall.spawn({ x: WALL * 0.5, y: WORLD_H * 0.5, w: WALL, h: WORLD_H });
    MotionWall.spawn({ x: WORLD_W - WALL * 0.5, y: WORLD_H * 0.5, w: WALL, h: WORLD_H });
    const cols = 8;
    for (let k = 0; k < COUNT; k++) {
      const speed = 500 + rng() * 400;
      const a = rng() * Math.PI * 2;
      MotionStar.spawn({
        x: 160 + (k % cols) * 130,
        y: 140 + ((k / cols) | 0) * 120,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed,
        spin: (rng() - 0.5) * 12,
        tint: 0xe07a5f + ((k * 0x1f3a) & 0x3f3f3f),
      });
    }
    Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
    Camera.setZoom(1);
  }
}
