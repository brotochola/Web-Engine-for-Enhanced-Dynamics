/**
 * Do the renderer's inputs stay together? (BACKLOG_END_PLAN.md 0.1, the review's question 3.)
 *
 * E-661 (the simulation of frame N+1 runs while frame N is drawn) and E-675 (the pacer of frames in flight) put more
 * frames between the things the renderer reads: the poses, the particles, the meshes, the decorations, the camera. If two
 * of them come from different frames, a trail or a hat lags its owner by a frame's travel. This scene makes that lag
 * plain: two movers at 1 200 px/s (20 px a frame at 60 Hz, 40 at 30 Hz), each carrying four things at fixed offsets, and
 * the camera locked on one of them. Filmed, every offset below stays the same from frame to frame (within 1 px), or
 * something is drawn from another frame. It stresses timing, not load: no knob grows anything.
 *
 * The movers (world px; the view is at zoom 1, so a world px is a screen px), 400 px apart, both inside a 1280 x 720 view
 * whichever one the camera follows:
 *   line    up and down a vertical segment 320 px long, at its ends turning back at once. The turn flips the sign of
 *           any lag: a constant lag of one frame shows as an offset that jumps by 2 x 20 px along y at each end.
 *   circle  clockwise round a circle of radius 120 px: a lag turns with the heading, so it changes every frame.
 *
 * What each mover carries and how a film finds it. Hue picks the thing (every colour is fully saturated; the floor, the
 * halo and the light's pool are grey or white), place picks the mover (each thing lies within 60 px of its sprite, the
 * movers at least 280 px apart). Lighting is on with ambient 0.5 and a white light, so a lit thing keeps its hue and only
 * its brightness changes (outside the pools: half its colour, e.g. the sprite reads about (128, 0, 0)).
 *   sprite      red (0xff0000) square, 32 x 32, centred on the entity: the reference point.
 *   mesh        yellow (0xffff00) diamond 24 px across (MeshRenderer.setMesh on a MESH layer), centred at (0, -48).
 *   decoration  cyan (0x00ffff) square, 20 x 20 (addDecoration), centred at (0, +48).
 *   trail       magenta (0xff00ff) dots (ParticleEmitter.follow: one emit a frame, 60 a second, 200 ms of life). The
 *               newest dot is the largest (16 px) and the most opaque, centred at (-48, 0); older ones shrink and fade
 *               along the path behind it.
 *   light       white (LightEmitter, offsetX 48): its halo, a white spot about 24 px across and the brightest pixels
 *               there, and its pool, the brighter disc of floor around it (half its added light 30 px from its centre),
 *               both centred at (+48, 0). The halo is packed with the sprites; the pool is drawn from the lighting
 *               worker, one or two frames late by design (E-563): its lag is written down, not a bug.
 *   camera      the followed mover's sprite stays centred in the canvas: (canvas width / 2, canvas height / 2).
 * At rest (?still=1) these are the offsets every frame shows. Filmed in motion, any of them changing by more than 1 px is a
 * thing drawn from another frame than its sprite (20 px per frame of lag at 60 Hz).
 *
 * Knobs (the page's query):
 *   ?follow=line|circle    the mover the camera follows (Camera.followEntity with no smoothing and no look-ahead),
 *                          default circle
 *   ?still=1               no motion: both movers rest where their paths start (still captures); default 0
 *   ?kinematic=1           the movers are kinematic Box2D bodies moved by moveKinematicTo, so the sprites, the meshes and
 *                          the camera read the physics pose publish; default 0: they move by Transform from the logic tick
 *                          and physics is off
 *   ?backend=webgl|webgpu  default webgl
 *   The workers' rate is the runner page's own knob: --query sceneFixedFps=30.
 *
 * Primary: renderer (Pixi) and preRender, whose inputs are compared; the lighting worker draws the pools. Load key:
 * preRender's VISIBLE_ENTITIES, always the two movers (no load knob): the verdict is the film's offsets, not a STEP_MS.
 *
 *   node tests/bench/filmScene.mjs --scene /tests/bench/stressScenes/inputsTogetherScene.js \
 *     --scene-export InputsTogetherScene --seconds 6 --out D:/tmp/films/inputsTogether.mp4 [--query follow=line]
 */

const { Scene, Camera, GameObject, SpriteRenderer, MeshRenderer, LightEmitter, RigidBody, Collider, ParticleEmitter, LAYER_KIND } =
  WEED;

const P = WEED.params;
export const FOLLOW = P?.get('follow') === 'line' ? 'line' : 'circle';
export const STILL = P?.get('still') === '1';
export const KINEMATIC = P?.get('kinematic') === '1';
const BACKEND = P?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';

export const stressSceneConfig = {
  requested: { follow: FOLLOW, still: STILL ? 1 : 0, kinematic: KINEMATIC ? 1 : 0, backend: BACKEND },
};

/** Both movers' speed, px/s: 20 px a frame at 60 Hz, a frame of lag is plain. */
const SPEED = 1200;

/** A world much larger than the view, so the followed camera never meets its edges (the clamp would move it). */
const WORLD_W = 4000;
const WORLD_H = 3000;
const MID_X = WORLD_W / 2;
const MID_Y = WORLD_H / 2;

/** The line mover: a vertical segment right of the middle. */
const LINE_X = MID_X + 200;
const LINE_TOP = MID_Y - 160;
const LINE_LENGTH = 320;

/** The circle mover: a circle left of the middle. */
const CIRCLE_X = MID_X - 200;
const CIRCLE_Y = MID_Y;
const CIRCLE_RADIUS = 120;

// What a mover carries (world px from its centre; nothing turns: the movers keep rotation 0).
const ATTACH_OFFSET = 48;
const SPRITE_COLOR = 0xff0000;
const MESH_COLOR = 0xffff00;
const DECORATION_COLOR = 0x00ffff;
const TRAIL_COLOR = 0xff00ff;
const LIGHT_COLOR = 0xffffff;

/** The sprite: the built-in `_white` (8 x 8) at 4 times, 32 x 32. */
const SPRITE_SCALE = 4;
/**
 * An attached decoration is placed and sized by its parent's sprite scale too (the bible's "Attached decorations"), so its
 * offset and size are given divided by it: 48 px below, 20 px wide.
 */
const DECORATION_LOCAL_Y = ATTACH_OFFSET / SPRITE_SCALE;
const DECORATION_SCALE = 20 / 8 / SPRITE_SCALE;
/** The mesh: a diamond 24 px across centred 48 px above (local px, not scaled by the sprite). */
const MESH_HALF = 12;
const DIAMOND_POINTS = [0, -ATTACH_OFFSET - MESH_HALF, MESH_HALF, -ATTACH_OFFSET, 0, -ATTACH_OFFSET + MESH_HALF, -MESH_HALF, -ATTACH_OFFSET];
const DIAMOND_TRIANGLES = [0, 1, 2, 0, 2, 3];

/** The trail's dot: `_whiteCircle_64x64` from 16 px to 6 px, opaque to faint, over 200 ms; it stays where it was left. */
const TRAIL_PRESET = ParticleEmitter.define({
  layer: 'trail',
  flat: true,
  texture: '_whiteCircle_64x64',
  lifespan: 200,
  scale: { from: 0.25, to: 0.1 },
  alpha: { from: 1, to: 0.25 },
  tint: TRAIL_COLOR,
});

/**
 * A mover: its sprite, mesh, decoration, trail and light, set up in onSpawned (on the logic worker that sets the spawn
 * up, so the trail's follower runs on that worker's frame). Subclasses say where it is at each time.
 */
class Mover extends GameObject {
  static components = KINEMATIC
    ? [SpriteRenderer, MeshRenderer, LightEmitter, RigidBody, Collider]
    : [SpriteRenderer, MeshRenderer, LightEmitter];

  onSpawned() {
    this.setSprite('_white');
    this.setAnchor(0.5, 0.5);
    this.setScale(SPRITE_SCALE);
    this.setTint(SPRITE_COLOR);
    // The sprite stays on the entities' layer; the mesh goes to the MESH layer.
    this.setLayers(['entities', 'meshes']);
    this.meshRenderer.tint = MESH_COLOR;
    this.meshRenderer.setMesh(DIAMOND_POINTS, DIAMOND_TRIANGLES);
    this.addDecoration('_white', 0, DECORATION_LOCAL_Y, DECORATION_SCALE, DECORATION_SCALE, 1, {
      tint: DECORATION_COLOR,
      anchorY: 0.5, // a decoration hangs from its foot by default
    });
    // One dot a frame at 60 Hz, at a place that keeps the world's frame (turn: false), not the mover's heading.
    ParticleEmitter.follow(this, TRAIL_PRESET, { rate: 60, offsetX: -ATTACH_OFFSET, offsetY: 0, turn: false });
    const light = this.lightEmitter;
    light.color = LIGHT_COLOR;
    // Half its light 30 px from its centre (I / (I + d²), I = (radius / 10)²); 0.5 ambient + 0.35 keeps the pool's
    // middle under white, so the halo is the only white there.
    light.radius = 300;
    light.brightness = 0.35;
    light.offsetX = ATTACH_OFFSET;
    light.glow = 1;
    light.glowRadius = 12;
    light.castShadows = 0;
    if (KINEMATIC) {
      this.isKinematic = true;
      this.collider.radius = 16;
    }
  }

  /** Puts the mover at (x, y) for this frame, the way ?kinematic says. */
  placeAt(x, y) {
    if (KINEMATIC) {
      this.moveKinematicTo(x, y);
    } else {
      this.x = x;
      this.y = y;
    }
  }
}

/** Up and down the line, turning back at its ends; its place is a function of the logic clock alone. */
class LineMover extends Mover {
  tick(dtRatio, deltaTime, accumulatedTime) {
    const travelled = STILL ? 0 : (SPEED * accumulatedTime) / 1000;
    const along = travelled % (2 * LINE_LENGTH);
    this.placeAt(LINE_X, LINE_TOP + (along <= LINE_LENGTH ? along : 2 * LINE_LENGTH - along));
    if (FOLLOW === 'line') Camera.followEntity(this.index, 0, 1);
  }
}

/** Clockwise round the circle (y points down the screen), from its rightmost point. */
class CircleMover extends Mover {
  tick(dtRatio, deltaTime, accumulatedTime) {
    const angle = STILL ? 0 : (SPEED * accumulatedTime) / 1000 / CIRCLE_RADIUS;
    this.placeAt(CIRCLE_X + CIRCLE_RADIUS * Math.cos(angle), CIRCLE_Y + CIRCLE_RADIUS * Math.sin(angle));
    if (FOLLOW === 'circle') Camera.followEntity(this.index, 0, 1);
  }
}

export class InputsTogetherScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 0x1d0,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 256, maxNeighbors: 8 },
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: KINEMATIC ? { gravity: { x: 0, y: 0 }, subStepCount: 1 } : { enabled: false },
    // No particles among the entities: the trails have a layer of their own.
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: 8 },
    renderer: { backend: BACKEND, ySort: false, maxMeshVerts: 64, maxMeshIndices: 128 },
    layers: {
      // A white floor, grey under the ambient: the pools show on it, and every carried thing stands out by its hue.
      ground: { kind: LAYER_KIND.TILING, texture: '_white', tileScale: 1, parallax: 1, zIndex: 0 },
      // Over the entities (3), under the lighting (4): lit like the sprites.
      meshes: { kind: LAYER_KIND.MESH, zIndex: 3.4 },
      // Two followers' dots: a few dozen emits alive at once.
      trail: { kind: LAYER_KIND.PARTICLES, zIndex: 3.6, maxParticlesPerThread: 2048 },
    },
    lighting: {
      enabled: true,
      baseAmbient: 0.5,
      shadows: false,
      maxLights: 4,
      sun: { enabled: false },
    },
  };

  static assets = { textures: {} };

  static entities = [
    [LineMover, 1],
    [CircleMover, 1],
  ];

  create() {
    // Where each path starts (the logic clock moves them from the first tick on).
    LineMover.spawn({ x: LINE_X, y: LINE_TOP });
    CircleMover.spawn({ x: CIRCLE_X + CIRCLE_RADIUS, y: CIRCLE_Y });
    Camera.setZoom(1);
    if (FOLLOW === 'line') Camera.centerOn(LINE_X, LINE_TOP);
    else Camera.centerOn(CIRCLE_X + CIRCLE_RADIUS, CIRCLE_Y);
  }
}
