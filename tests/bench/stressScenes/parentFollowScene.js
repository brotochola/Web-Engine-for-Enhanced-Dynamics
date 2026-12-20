/**
 * A vehicle without a body and its child, the camera on the vehicle: the owner's APC demo (2026-12-19), for N-700 (a
 * body-less child drawn a frame off its parent), N-701 (the camera on a body-less entity, and which logic frame a drawn
 * frame shows) and N-702 (the turret that vanished for a frame).
 *
 * The hull is moved by Transform from its tick (no RigidBody unless ?body=1); the turret is its child (transform.parent,
 * local (0, 0)), zIndex 1, so it is drawn over the hull whatever their sort lines; Y-sort on, zoom 2, nearest sampling, as
 * the demo has them. Physics is on with no gravity, unless ?physics=0 (no Box2D at all; before N-711 a transform.parent
 * link was refused there, so the turret stayed where it spawned).
 *
 * What should hold in every drawn frame: the turret stands where its hull is drawn (offset (0, 0)), the followed hull
 * stands at the same place on the screen (with ?follow=rigid, the view's centre), and the hull moves by one tick's travel
 * from one drawn frame to the next. tests/bench/queuePoseProbe.mjs reads all three from every queue frame pre-render
 * publishes (--entities 0,1: the hull, then its turret); filmScene.mjs --jumps films ?art=apc for a sprite missing or
 * misplaced for one frame.
 *
 * Knobs (the page's query):
 *   ?motion=steps|drive|steer  steps (default): along a horizontal lane, STEP px a logic tick (240 px/s at 60 Hz), so a drawn
 *                         x says which logic tick it was written in; back to the lane's start every TICKS_A_LANE ticks.
 *                         drive: round a circle at 240 px/s by the logic clock, the hull turning with its heading (its
 *                         directions change, as when the demo is driven); steer: the same circle as the demo drives,
 *                         from where the hull is (this.x = this.x + a step along its heading, read back each tick) and
 *                         its rotation set every tick
 *   ?follow=rigid|ease|center|once  the camera: Camera.followEntity every tick with no smoothing (rigid, default) or with
 *                         the demo's 0.2 (ease); Camera.centerOn on the hull every tick (center); one followEntity in
 *                         onSpawned and none after (once: the demo since its workaround)
 *   ?body=1               the hull has a RigidBody and a Collider (the owner's workaround), moved by its pose setters all
 *                         the same (a teleport of its body every tick); default 0
 *   ?move=velocity        with ?body=1 and ?motion=steps: the hull is moved by its body's velocity (STEP px a 60 Hz
 *                         step) instead, so its drawn travel shows how pre-render picks physics' poses with nothing from
 *                         logic in between; default pose (the setters)
 *   ?physics=0            physics off (physics.enabled false: no Box2D, no RigidBody, no Collider); default 1
 *   ?local=animated       the turret orbits its hull: a new local pose every logic tick (localX, localY on a circle of
 *                         LOCAL_RADIUS px, localRotation the orbit's angle), so its drawn offset from the hull says which
 *                         tick's local pose it was composed with (N-701: with a logic frame held, the one of the hull's
 *                         drawn pose); default fixed (local (0, 0))
 *   ?art=apc              the demo's pictures (a directional hull of 8 frames, a directional turret aiming round at 1.3
 *                         rad/s) from /tests/results/apc-repro/ (hull.json, hull_move.png, turret.json, turret_fire.png,
 *                         ground.png: copied there from the demo, not in git); default plain: a red square of 32 px and a
 *                         blue one of 16 on white
 *   ?backend=webgl|webgpu default webgl
 *
 *   node tests/bench/queuePoseProbe.mjs --scene /tests/bench/stressScenes/parentFollowScene.js \
 *     --scene-export ParentFollowScene --entities 0,1 --seconds 10 [--query follow=ease] [--rev v0.22.0]
 */

const { Scene, Camera, GameObject, SpriteRenderer, DirectionalSprite, RigidBody, Collider, LAYER_KIND } = WEED;

const P = WEED.params;
const ART = P?.get('art') === 'apc' ? 'apc' : 'plain';
const MOTIONS = ['steps', 'drive', 'steer'];
const MOTION = MOTIONS.includes(P?.get('motion')) ? P.get('motion') : 'steps';
const FOLLOWS = ['rigid', 'ease', 'center', 'once'];
const FOLLOW = FOLLOWS.includes(P?.get('follow')) ? P.get('follow') : 'rigid';
const PHYSICS = P?.get('physics') !== '0';
const BODY = PHYSICS && P?.get('body') === '1';
const VELOCITY = BODY && P?.get('move') === 'velocity';
const BACKEND = P?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
const LOCAL_ANIMATED = P?.get('local') === 'animated';

export const stressSceneConfig = {
  requested: {
    art: ART,
    motion: MOTION,
    follow: FOLLOW,
    body: BODY ? 1 : 0,
    move: VELOCITY ? 'velocity' : 'pose',
    physics: PHYSICS ? 1 : 0,
    backend: BACKEND,
    local: LOCAL_ANIMATED ? 'animated' : 'fixed',
  },
};

const WORLD = 4000;
const ZOOM = 2;
/** The demo's camera smoothing (?follow=ease). */
const EASE = 0.2;

/** steps: px a logic tick (the demo's top speed, 240 px/s, at 60 Hz) along a lane from LANE_START. */
const STEP = 4;
const LANE_START = 400;
const LANE_Y = WORLD / 2;
const TICKS_A_LANE = 800;

/** drive: the circle and the speed (px/s). */
const DRIVE_X = WORLD / 2;
const DRIVE_Y = WORLD / 2;
const DRIVE_RADIUS = 600;
const DRIVE_SPEED = 240;

/** ?local=animated: the turret's orbit round its hull (px), and its angle a logic tick (rad). */
const LOCAL_RADIUS = 24;
const LOCAL_TURN = 0.05;

/** The turret aims round at this rate (rad/ms): a new one of its 16 directions about every 0.3 s. */
const AIM_RATE = 0.0013;

/** The demo's pivot: the point of the vehicle on the floor, in its 144 px cells. */
const APC_ANCHOR_X = 70 / 144;
const APC_ANCHOR_Y = 84 / 144;
const APC_DIR = '/tests/results/apc-repro';

const HULL_COLOR = 0xff0000;
const TURRET_COLOR = 0x0000ff;

/** The hull: moved by Transform in its tick (its pose setters: a teleport of its body under ?body=1). */
class Hull extends GameObject {
  static components = [ART === 'apc' ? DirectionalSprite : SpriteRenderer, ...(BODY ? [RigidBody, Collider] : [])];

  onSpawned({ x, y }) {
    this.x = x;
    this.y = y;
    this.ticks = 0;
    this.angle = 0;
    this.localTicks = 0;
    if (BODY) {
      this.collider.width = 100;
      this.collider.height = 50;
    }
    if (ART === 'apc') {
      this.setSpritesheet('apc_hull');
      this.setAnchor(APC_ANCHOR_X, APC_ANCHOR_Y);
      this.spriteRenderer.inheritTransformRotation = 0;
      this.spriteRenderer.spriteRotation = 0;
      this.directionalSprite.facingFrom = 'manual';
      this.directionalSprite.facing = Math.PI / 2;
      this.setAnimation('move');
      this.setAnimationSpeed(0.45);
    } else {
      this.setSprite('_white');
      this.setAnchor(0.5, 0.5);
      this.setScale(4);
      this.setTint(HULL_COLOR);
    }
    if (FOLLOW === 'once') Camera.followEntity(this.index, 0, EASE, 1);
    this.turret = Turret.spawn({ parent: this, localX: LOCAL_ANIMATED ? LOCAL_RADIUS : 0, localY: 0 });
  }

  tick(dtRatio, deltaTime) {
    if (MOTION === 'steps') {
      this.ticks = (this.ticks + 1) % TICKS_A_LANE;
      if (!VELOCITY) {
        this.x = LANE_START + STEP * this.ticks;
        this.y = LANE_Y;
      } else if (this.ticks === 1) {
        // Back to the lane's start, then on by velocity alone (px/s: STEP a 60 Hz step).
        this.x = LANE_START;
        this.y = LANE_Y;
        this.setVelocity(STEP * 60, 0);
      }
    } else if (MOTION === 'steer') {
      // The demo's way: on from the hull's own x and y (read back), along its heading, and its rotation set.
      this.angle += (DRIVE_SPEED * deltaTime) / 1000 / DRIVE_RADIUS;
      const heading = this.angle + Math.PI / 2;
      const step = (DRIVE_SPEED * deltaTime) / 1000;
      this.x = this.x + step * Math.cos(heading);
      this.y = this.y + step * Math.sin(heading);
      this.rotation = heading;
      if (ART === 'apc') this.directionalSprite.facing = heading;
    } else {
      // Clockwise (y down the screen), its heading along the circle.
      this.angle += (DRIVE_SPEED * deltaTime) / 1000 / DRIVE_RADIUS;
      this.x = DRIVE_X + DRIVE_RADIUS * Math.cos(this.angle);
      this.y = DRIVE_Y + DRIVE_RADIUS * Math.sin(this.angle);
      const heading = this.angle + Math.PI / 2;
      this.rotation = heading;
      if (ART === 'apc') this.directionalSprite.facing = heading;
    }
    if (LOCAL_ANIMATED) {
      // The turret's local pose of this tick: logic composes it on the hull's pose of this tick (N-711).
      // steps: the lane's tick, which the hull's drawn x tells; else a count of its own.
      const tick = MOTION === 'steps' ? this.ticks : (this.localTicks = (this.localTicks + 1) % 10000);
      const turn = tick * LOCAL_TURN;
      const local = this.turret.transform;
      local.localX = LOCAL_RADIUS * Math.cos(turn);
      local.localY = LOCAL_RADIUS * Math.sin(turn);
      local.localRotation = turn;
    }
    if (FOLLOW === 'rigid') Camera.followEntity(this.index, 0, 1);
    else if (FOLLOW === 'ease') Camera.followEntity(this.index, 0, EASE, dtRatio);
    else if (FOLLOW === 'center') Camera.centerOn(this.x, this.y);
  }
}

/** The turret: the hull's child, drawn over it (zIndex 1). With ?art=apc it aims round, so its picture changes. */
class Turret extends GameObject {
  static components = [ART === 'apc' ? DirectionalSprite : SpriteRenderer];

  onSpawned() {
    if (ART === 'apc') {
      this.setSpritesheet('apc_turret');
      this.setAnchor(APC_ANCHOR_X, APC_ANCHOR_Y);
      this.spriteRenderer.inheritTransformRotation = 0;
      this.spriteRenderer.spriteRotation = 0;
      this.directionalSprite.facingFrom = 'manual';
      this.setAnimation('aim');
    } else {
      this.setSprite('_white');
      this.setAnchor(0.5, 0.5);
      this.setScale(2);
      this.setTint(TURRET_COLOR);
    }
    this.spriteRenderer.zIndex = 1;
  }

  tick(dtRatio, deltaTime, accumulatedTime) {
    if (ART === 'apc') this.directionalSprite.facing = accumulatedTime * AIM_RATE;
  }
}

export class ParentFollowScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    seed: 0xa9c,
    physics: PHYSICS ? { gravity: { x: 0, y: 0 } } : { enabled: false },
    camera: ART === 'apc' ? { pitch: Math.PI / 6 } : {},
    renderer: { backend: BACKEND, ySort: true, atlasScaleMode: 'nearest' },
    layers: {
      ground: { kind: LAYER_KIND.TILING, texture: ART === 'apc' ? 'ground' : '_white', tileScale: 1, parallax: 1, zIndex: 0 },
    },
  };

  static assets =
    ART === 'apc'
      ? {
          textures: { ground: `${APC_DIR}/ground.png` },
          spritesheets: {
            apc_hull: { json: `${APC_DIR}/hull.json`, png: `${APC_DIR}/hull_move.png` },
            apc_turret: { json: `${APC_DIR}/turret.json`, png: `${APC_DIR}/turret_fire.png` },
          },
        }
      : { textures: {} };

  // The hull first (index 0): it spawns the turret (index 1) as its child.
  static entities = [
    [Hull, 1],
    [Turret, 1],
  ];

  create() {
    const x = MOTION === 'steps' ? LANE_START : DRIVE_X + DRIVE_RADIUS;
    const y = MOTION === 'steps' ? LANE_Y : DRIVE_Y;
    Hull.spawn({ x, y });
    Camera.setZoom(ZOOM);
    Camera.centerOn(x, y);
  }
}
