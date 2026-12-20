// APC: an eight-wheeled armoured car you drive over a field, its turret aiming at the mouse.
//
// Keys: W A S D drive, the mouse aims the turret.
//
// What the scene shows:
//
// - A hull moved by its own tick, with no body and no physics at all: it sets this.x, this.y and this.rotation every
//   frame, as a game without Box2D does. The scene declares no RigidBody and no Collider, so it runs without the physics
//   worker.
// - A turret that is the hull's child (transform.parent). It rides on the hull and only turns by itself, towards the
//   mouse. The engine places a child at the end of every logic frame, from its parent's pose in that same frame, so
//   the turret never trails its hull by a frame, with physics or without.
// - A camera that follows the hull: one Camera.followEntity call when the hull spawns, and nothing after. From then on
//   the engine eases the view every drawn frame toward where the hull is drawn, so the hull, its turret and the view
//   never shake against each other while it drives and turns, at any frame rate.
// - Directional sprites: 16 pictures per vehicle part, one per direction, rendered from 30 degrees above the floor.
//   The camera's pitch squeezes the floor to match, and nearest-neighbour sampling keeps the pixel art sharp.
//
// The pictures (assets/hull.json, hull_move.png, turret.json, turret_fire.png) are cells of 144 px, 16 directions by
// 8 frames, with the vehicle's point on the floor at (70, 84) in each cell.

const { Scene, GameObject, DirectionalSprite, Keyboard, Mouse, Camera, Transform, LAYER_KIND } = WEED;

const WORLD_SIZE = 4000; // px, a square field
/** Kept this far from the field's edge, so the camera never shows past it. */
const EDGE_MARGIN = 200;
const ZOOM = 2; // pixel art: a whole-number zoom keeps every pixel the same size

// The pivot of every cell: the vehicle's point on the floor (70, 84) in a 144 px cell.
const ANCHOR_X = 70 / 144;
const ANCHOR_Y = 84 / 144;

const MAX_SPEED = 240; // px/s
const ACCELERATION = 4; // how fast the speed catches up with the keys (1/s)
const TURN_RATE = 3; // rad/s the hull turns towards where it is going
const CAMERA_SMOOTHING = 0.2; // the share of the way to the hull the camera closes in a 60 Hz frame (1: locked on it)
const WHEEL_ANIMATION_SPEED = 0.45; // wheel frames per 1/60 s at full speed
const TAU = Math.PI * 2;

/** The turret: a child of the hull. It rides on it and turns by itself towards the mouse. */
class ApcTurret extends GameObject {
  static components = [DirectionalSprite];

  onSpawned() {
    this.setSpritesheet('apc_turret');
    this.setAnchor(ANCHOR_X, ANCHOR_Y);
    // The picture never turns: the direction it shows picks the frame row instead.
    this.spriteRenderer.inheritTransformRotation = 0;
    this.spriteRenderer.spriteRotation = 0;
    // Drawn over the hull whatever their y (the y-sort could tie them: they share the hull's point on the floor).
    this.spriteRenderer.zIndex = 1;
    // It faces where tick says, not where the hull does.
    this.directionalSprite.facingFrom = 'manual';
    this.setAnimation('aim');
  }

  tick() {
    const i = this.index;
    // From the turret to the cursor on the floor, in world radians like rotation.
    this.directionalSprite.facing = Math.atan2(Mouse.y - Transform.y[i], Mouse.x - Transform.x[i]);
  }
}

/** The hull: no body, its tick moves it. */
class Apc extends GameObject {
  static components = [DirectionalSprite];

  onSpawned() {
    // spawn() has put it at the x and y it was given.
    this.velocityX = 0;
    this.velocityY = 0;
    this.heading = Math.PI / 2; // facing south, towards the camera
    this.rotation = this.heading;

    this.setSpritesheet('apc_hull');
    this.setAnchor(ANCHOR_X, ANCHOR_Y);
    this.spriteRenderer.inheritTransformRotation = 0;
    this.spriteRenderer.spriteRotation = 0;
    this.directionalSprite.facingFrom = 'manual';
    this.directionalSprite.facing = this.heading;
    this.setAnimation('move');
    this.setAnimationSpeed(0);
    // The turret stands on the hull's point on the floor: its picture already has the height.
    ApcTurret.spawn({ parent: this, localX: 0, localY: 0 });

    // The view starts on the hull (a follow's first frame is on it), then follows it until something else moves the
    // camera. One call is enough: the follow is a mode, not a per-frame step.
    Camera.followEntity(this.index, CAMERA_SMOOTHING);
  }

  tick(_dtRatio, deltaTime) {
    const dt = deltaTime * 0.001;

    // The keys give the velocity we want, the same top speed on a diagonal.
    const right = (Keyboard.isDown('d') ? 1 : 0) - (Keyboard.isDown('a') ? 1 : 0);
    const down = (Keyboard.isDown('s') ? 1 : 0) - (Keyboard.isDown('w') ? 1 : 0);
    const keyLength = Math.sqrt(right * right + down * down) || 1;
    const wantX = (right / keyLength) * MAX_SPEED;
    const wantY = (down / keyLength) * MAX_SPEED;

    // The velocity catches up with it at the same pace at any frame rate.
    const catchUp = 1 - Math.exp(-ACCELERATION * dt);
    this.velocityX += (wantX - this.velocityX) * catchUp;
    this.velocityY += (wantY - this.velocityY) * catchUp;
    const speed = Math.sqrt(this.velocityX * this.velocityX + this.velocityY * this.velocityY);

    this.x = Math.min(WORLD_SIZE - EDGE_MARGIN, Math.max(EDGE_MARGIN, this.x + this.velocityX * dt));
    this.y = Math.min(WORLD_SIZE - EDGE_MARGIN, Math.max(EDGE_MARGIN, this.y + this.velocityY * dt));

    // The hull turns towards where it goes, at its own pace, the short way round. Its rotation turns its child
    // with it; its sprite shows the direction instead of turning.
    if (speed > 10) {
      let diff = Math.atan2(this.velocityY, this.velocityX) - this.heading;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff)); // in (-PI, PI]
      const step = TURN_RATE * dt;
      this.heading += Math.max(-step, Math.min(step, diff));
      this.heading = ((this.heading % TAU) + TAU) % TAU;
      this.rotation = this.heading;
      this.directionalSprite.facing = this.heading;
    }

    // The wheels turn as fast as it goes.
    this.setAnimationSpeed((speed / MAX_SPEED) * WHEEL_ANIMATION_SPEED);
  }
}

export class ApcScene extends Scene {
  static config = {
    worldWidth: WORLD_SIZE,
    worldHeight: WORLD_SIZE,
    // The art is rendered from 30 degrees above the horizon: the floor is squeezed to half its height on the screen.
    camera: { pitch: Math.PI / 6 },
    renderer: { ySort: true, atlasScaleMode: 'nearest' },
    layers: { ground: { kind: LAYER_KIND.TILING, texture: 'ground', tileScale: 1, parallax: 1, zIndex: 0 } },
  };

  static assets = {
    textures: { ground: '/demos/apcScene/assets/ground.png' },
    spritesheets: {
      apc_hull: { json: '/demos/apcScene/assets/hull.json', png: '/demos/apcScene/assets/hull_move.png' },
      apc_turret: { json: '/demos/apcScene/assets/turret.json', png: '/demos/apcScene/assets/turret_fire.png' },
    },
  };

  // The hull first: it spawns its turret, as its child.
  static entities = [
    [Apc, 1],
    [ApcTurret, 1],
  ];

  create() {
    Camera.setZoom(ZOOM);
  }

  createNewGame() {
    Apc.spawn({ x: WORLD_SIZE / 2, y: WORLD_SIZE / 2 });
  }
}
