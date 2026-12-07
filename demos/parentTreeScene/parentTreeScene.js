// Parent Trees: entities that follow other entities (transform.parent), in trees of any depth, and kinematic bodies.
//
// Every moving part in this mine is a child of something. A child only knows its parent and where it sits in the
// parent's frame (transform.localX, localY, localRotation); the engine composes each tree once a frame, parents before
// children, so turning or moving a parent carries everything under it. What the scene shows:
//
// - The cart: a dynamic body carrying two stone wheels and a turret, and the turret carries its cannon. Three levels;
//   each part's tick touches only its own offset (a wheel rolls, the turret aims, the cannon recoils).
// - The crane: a body-less hub (a pivot with no body at all) turns a boom, which holds a magnet stone. The magnet is a
//   child with its own collider: a kinematic body, which the engine drives by velocity to where its parent puts it, so
//   it knocks crates over as it sweeps. It picks a crate up by making the crate its child (re-parenting at run time).
// - The lift: a kinematic platform moved with moveKinematicTo, carrying crates and barrels over the chasm by friction.
// - The chandelier: a body-less pivot with glowing orbs, each with its own moons. Three levels and no physics; a
//   despawn of the pivot takes the whole tree.
//
// Keys: left/right arrows drive the cart, the mouse aims, Space fires. Q/E turn the crane, G grabs or drops a crate with
// the magnet. R moves the turret between the cart and the lift. X takes the chandelier down and puts it back.
// WASD and the mouse wheel move the camera.

import WEED from '/src/index.js';

const {
  Scene,
  GameObject,
  Component,
  Camera,
  Keyboard,
  Mouse,
  RigidBody,
  Collider,
  SpriteRenderer,
  Transform,
  LAYER_KIND,
  BLEND_MODES,
  enums,
} = WEED;
const { ShapeType } = enums;

const WORLD_W = 3600;
const WORLD_H = 1800;
/** The top of the ground on both sides of the chasm. */
const GROUND_Y = 1300;
const CHASM_LEFT = 1500;
const CHASM_RIGHT = 2150;

/** The lift's path: it swings across the chasm, bobbing and tilting a little (liftPose). */
const LIFT_X = (CHASM_LEFT + CHASM_RIGHT) / 2;
const LIFT_Y = GROUND_Y - 10;
const LIFT_W = 240;
const LIFT_H = 26;
const LIFT_SWING = 170;

const CART_X = 1020;
const CART_W = 150;
const CART_H = 46;
const WHEEL_RADIUS = 22;
const CART_SPEED = 260;
const SHOT_SPEED = 1400;
/** Where the cannon rests along its turret, px; a shot kicks it back from here. */
const CANNON_REST_X = 34;
/** Where the turret sits on each vehicle (R moves it). */
const CART_SEAT_Y = -CART_H / 2 - 20;
const LIFT_SEAT_Y = -LIFT_H / 2 - 22;

const CRANE_X = 2450;
const CRANE_HUB_Y = GROUND_Y - 380;
const BOOM_LENGTH = 330;
const MAGNET_RADIUS = 32;
const MAGNET_REACH = 95;
const CRANE_SPEED = 1.1;

const CHANDELIER_X = LIFT_X;
const CHANDELIER_Y = 860;
const ORB_RING = 140;
const MOON_RING = 44;
const ORBS = 4;
const MOONS_PER_ORB = 2;

const CRATE_SIZE = 54;
/** The first view: from the cart to the crane, the chandelier above. */
const VIEW_X = 1775;
const VIEW_Y = 1150;
const VIEW_ZOOM = 0.72;
const TWO_PI = Math.PI * 2;

/** An angle brought back into (-pi, pi]: an offset that turns every frame would grow without end. */
export function wrapAngle(a) {
  let r = a % TWO_PI;
  if (r > Math.PI) r -= TWO_PI;
  else if (r <= -Math.PI) r += TWO_PI;
  return r;
}

/**
 * Where the lift is at `seconds` (the logic clock): written into `out` as [x, y, rotation]. A smooth loop, so the
 * velocity moveKinematicTo turns each step into never jumps.
 */
export function liftPose(seconds, out) {
  out[0] = LIFT_X + LIFT_SWING * Math.sin(seconds * 0.45);
  out[1] = LIFT_Y + 30 * Math.sin(seconds * 0.9);
  out[2] = 0.06 * Math.sin(seconds * 0.45 + 1);
  return out;
}
const LIFT_POSE = new Float64Array(3);

/** The first live entity of a class, or -1 (this scene has one cart, one lift). */
function firstActive(EntityClass) {
  const list = EntityClass.getAllActive();
  return list && list.length > 0 ? list[0] : -1;
}

/**
 * A sprite drawn at w x h px whatever its picture's size, centred on its entity: a body's pose is its centre, and a
 * child turns about its own centre (the default anchor is the feet, for sprites that stand on a floor).
 */
function sizeSprite(entity, w, h) {
  const sr = entity.spriteRenderer;
  entity.setScale(w / (sr.originalWidth || w), h / (sr.originalHeight || h));
  entity.setAnchor(0.5, 0.5);
}

// ─── The ground ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A static block of rock (the ground, the pit, the crane's pillar), its texture repeated rather than stretched. */
export class StoneSlab extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned(config) {
    this.collider.shapeType = ShapeType.Box;
    this.collider.width = config.width;
    this.collider.height = config.height;
    this.collider.radius = 0;
    this.collider.friction = 0.8;
    this.rigidBody.static = 1;
    this.setSprite('rocky');
    sizeSprite(this, config.width, config.height);
    this.spriteRenderer.repeatX = this.spriteRenderer.originalWidth | 0;
    this.spriteRenderer.repeatY = this.spriteRenderer.originalHeight | 0;
    if (config.tint !== undefined) this.setTint(config.tint);
  }
}

/** A street lamp standing on the ground: scenery, no body. */
export class Lamp extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('lamp');
    this.setScale(1.4);
    this.setAnchor(0.5, 1);
  }
}

// ─── Cargo ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export class Crate extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned() {
    this.collider.shapeType = ShapeType.Box;
    this.collider.width = CRATE_SIZE;
    this.collider.height = CRATE_SIZE;
    this.collider.friction = 0.8;
    this.collider.restitution = 0.05;
    this.setSprite('box');
    sizeSprite(this, CRATE_SIZE, CRATE_SIZE);
  }
}

const BARREL_SPRITES = ['barrel1', 'barrel2', 'barrel3'];

export class Barrel extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned(config) {
    this.collider.shapeType = ShapeType.Box;
    this.collider.width = 38;
    this.collider.height = 52;
    this.collider.friction = 0.7;
    this.collider.restitution = 0.1;
    this.setSprite(BARREL_SPRITES[(config.look ?? 0) % BARREL_SPRITES.length]);
    sizeSprite(this, 38, 52);
  }
}

/** The cart's cannonball: it rolls away and goes after a while. */
class BallAge extends Component {
  static ARRAY_SCHEMA = { ms: Float32Array };
}

export class Ball extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer, BallAge];

  onSpawned() {
    this.collider.shapeType = ShapeType.Circle;
    this.collider.radius = 10;
    this.collider.friction = 0.5;
    this.collider.restitution = 0.3;
    this.rigidBody.mass = 6; // heavy enough to topple a crate
    this.setSprite('ball');
    sizeSprite(this, 20, 20);
    this.setTint(0x555555);
    this.ballAge.ms = 0;
  }

  tick(dtRatio, deltaTime) {
    this.ballAge.ms += deltaTime;
    if (this.ballAge.ms > 7000) this.despawn();
  }
}

/** The cargo the magnet can hold: crates and barrels. */
const CARGO = [Crate, Barrel];

/** The cargo entity whose parent is `magnet`, or -1. */
function cargoHeldBy(magnet) {
  for (const C of CARGO) {
    const list = C.getAllActive();
    for (let k = 0; k < list.length; k++) if (Transform.parent[list[k]] === magnet) return list[k];
  }
  return -1;
}

/** The nearest free cargo entity within `reach` px of (x, y), or -1. */
function nearestCargo(x, y, reach) {
  let best = -1;
  let bestD2 = reach * reach;
  for (const C of CARGO) {
    const list = C.getAllActive();
    for (let k = 0; k < list.length; k++) {
      const i = list[k];
      const dx = Transform.x[i] - x;
      const dy = Transform.y[i] - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = i;
      }
    }
  }
  return best;
}

// ─── The lift: a kinematic platform ──────────────────────────────────────────────────────────────────────────────────

export class Lift extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned() {
    this.collider.shapeType = ShapeType.Box;
    this.collider.width = LIFT_W;
    this.collider.height = LIFT_H;
    this.collider.friction = 1;
    this.setSprite('rocky');
    sizeSprite(this, LIFT_W, LIFT_H);
    this.spriteRenderer.repeatX = this.spriteRenderer.originalWidth | 0;
    this.spriteRenderer.repeatY = this.spriteRenderer.originalHeight | 0;
    this.setTint(0xc8a070);
  }

  // A kinematic body goes where moveKinematicTo says over the next physics step, by velocity: what rides on it rides
  // along, and what is in its way is pushed. Called every tick, it follows a path; no force or contact moves it.
  tick(dtRatio, deltaTime, accumulatedTime) {
    const pose = liftPose(accumulatedTime * 0.001, LIFT_POSE);
    this.moveKinematicTo(pose[0], pose[1], pose[2]);
  }
}

// ─── The cart: cart -> wheels, cart -> turret -> cannon ─────────────────────────────────────────────────────────────

export class Cart extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned() {
    // The collider reaches down to the wheels' bottom; the wheels themselves are sprites that follow the cart.
    this.collider.shapeType = ShapeType.Box;
    this.collider.width = CART_W;
    this.collider.height = CART_H / 2 + 30 + WHEEL_RADIUS;
    this.collider.offsetY = (30 + WHEEL_RADIUS - CART_H / 2) / 2;
    this.collider.friction = 0.4;
    this.rigidBody.mass = 40;
    this.fixedRotation = true;
    this.setSprite('box');
    sizeSprite(this, CART_W, CART_H);
    this.setTint(0xb98c5a);
  }

  // Only the cart's own velocity: its wheels, turret and cannon come along as its children.
  tick() {
    const dir = (Keyboard.isDown('arrowright') ? 1 : 0) - (Keyboard.isDown('arrowleft') ? 1 : 0);
    if (dir !== 0) this.setVelocity(dir * CART_SPEED, this.vy);
  }
}

export class Wheel extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('stone');
    sizeSprite(this, WHEEL_RADIUS * 2, WHEEL_RADIUS * 2);
  }

  // A wheel rolls with its cart: its turn grows by the distance covered over its radius.
  tick(dtRatio, deltaTime) {
    const cart = this.transform.parent;
    if (cart === null) return;
    const t = this.transform;
    t.localRotation = wrapAngle(t.localRotation + (RigidBody.vx[cart] * deltaTime * 0.001) / WHEEL_RADIUS);
  }
}

export class Turret extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('dome');
    sizeSprite(this, 50, 50);
  }

  tick() {
    const vehicle = this.transform.parent;
    if (vehicle === null) return;
    // Its world turn is its vehicle's plus its own, so it aims by setting its own: the aim minus the vehicle's turn.
    const aim = Math.atan2(Mouse.y - this.y, Mouse.x - this.x);
    this.transform.localRotation = wrapAngle(aim - Transform.rotation[vehicle]);
    if (Keyboard.isPressed('r')) this.changeVehicle(vehicle);
  }

  /** R: from the cart to the lift, or back. The cannon is the turret's child, so it comes along. */
  changeVehicle(vehicle) {
    const cart = firstActive(Cart);
    const lift = firstActive(Lift);
    const next = vehicle === cart ? lift : cart;
    if (next < 0) return;
    // transform.parent = ... keeps the turret where it is (its offset is taken from the two poses); then it is given
    // a seat on its new vehicle, which it takes at the next step.
    this.transform.parent = next;
    this.transform.localX = 0;
    this.transform.localY = next === lift ? LIFT_SEAT_Y : CART_SEAT_Y;
  }
}

export class Cannon extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('barrel');
    sizeSprite(this, 56, 18);
    this.setTint(0x8a8f96);
  }

  tick(dtRatio) {
    // Recoil: a shot kicks the cannon back along its turret (localX), and it eases out again.
    const t = this.transform;
    t.localX += (CANNON_REST_X - t.localX) * Math.min(1, 0.12 * dtRatio);
    if (!Keyboard.isPressed(' ')) return;
    t.localX = CANNON_REST_X - 16;
    // Its pose is the one the engine composed, cart -> turret -> cannon: the muzzle is 30 px ahead along its facing.
    const c = Transform.rotC[this.index];
    const s = Transform.rotS[this.index];
    Ball.spawn({ x: this.x + c * 30, y: this.y + s * 30, vx: c * SHOT_SPEED, vy: s * SHOT_SPEED });
  }
}

// ─── The crane: body-less hub -> boom -> magnet (kinematic, with a collider) -> the crate it holds ──────────────────

export class CraneHub extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('stone');
    sizeSprite(this, 46, 46);
  }

  // A body-less parent: logic turns it before physics steps, and the boom and magnet follow in the same frame.
  tick(dtRatio, deltaTime) {
    const dir = (Keyboard.isDown('e') ? 1 : 0) - (Keyboard.isDown('q') ? 1 : 0);
    if (dir !== 0) this.rotation = wrapAngle(this.rotation + dir * CRANE_SPEED * deltaTime * 0.001);
  }
}

export class Boom extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('rocky');
    sizeSprite(this, BOOM_LENGTH, 22);
    this.spriteRenderer.repeatX = this.spriteRenderer.originalWidth | 0;
    this.setTint(0x9a8f88);
  }
}

export class Magnet extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned() {
    this.collider.shapeType = ShapeType.Circle;
    this.collider.radius = MAGNET_RADIUS;
    this.collider.friction = 0.6;
    this.setSprite('magnet');
    sizeSprite(this, MAGNET_RADIUS * 2.2, MAGNET_RADIUS * 2.6);
  }

  tick() {
    if (!Keyboard.isPressed('g')) return;
    const held = cargoHeldBy(this.index);
    if (held >= 0) {
      // Let go: transform.parent = null leaves it where it is, and as a dynamic body again it falls.
      const cargo = GameObject.get(held);
      cargo.transform.parent = null;
      cargo.isKinematic = false;
      return;
    }
    const near = nearestCargo(this.x, this.y, MAGNET_REACH);
    if (near < 0) return;
    // A child with a body must be kinematic (the engine drives it to its parent by velocity). Linked at run time it
    // stays where it is now: stuck to the stone at the spot it touched.
    const cargo = GameObject.get(near);
    cargo.isKinematic = true;
    cargo.transform.parent = this;
  }
}

// ─── The chandelier: body-less pivot -> orbs -> moons ───────────────────────────────────────────────────────────────

export class Chandelier extends GameObject {
  static components = [];

  tick(dtRatio, deltaTime) {
    this.rotation = wrapAngle(this.rotation + 0.35 * deltaTime * 0.001);
  }
}

export class Orb extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('glow');
    this.setLayer('glow');
    this.setScale(1.5);
    this.setAnchor(0.5, 0.5);
    this.setTint(0xffaa44);
  }

  // Its moons sit in its frame: turning itself makes them orbit it, while the pivot carries it round.
  tick(dtRatio, deltaTime) {
    const t = this.transform;
    t.localRotation = wrapAngle(t.localRotation + 1.6 * deltaTime * 0.001);
  }
}

export class Moon extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('ball');
    this.setLayer('glow');
    this.setScale(1.3);
    this.setAnchor(0.5, 0.5);
    this.setTint(0x7fe0ff);
  }
}

// ─── The scene ──────────────────────────────────────────────────────────────────────────────────────────────────────

export class ParentTreeScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    // Nothing reads neighbours (the magnet looks through its few crates itself).
    spatial: { numberOfSpatialWorkers: 0, maxNeighbors: 0 },
    logic: { noLimitFPS: false },
    particle: { maxParticles: 0, decals: false },
    physics: { subStepCount: 4, noLimitFPS: false, gravity: { x: 0, y: 1800 }, sleeping: true },
    renderer: { noLimitFPS: false },
    lighting: { enabled: false },
    layers: {
      cave: { kind: LAYER_KIND.COVER, texture: 'cave', parallax: 0.2, zoomParallax: 0.3, margin: 0.2, zIndex: 0 },
      glow: { kind: LAYER_KIND.SPRITES, zIndex: 3.5, blendMode: BLEND_MODES.ADD, ySort: false },
    },
  };

  static assets = {
    textures: {
      cave: '/demos/img/background_lanscape.jpg',
      rocky: '/demos/img/rocky.jpg',
      box: '/demos/img/box_100_100.png',
      barrel1: '/demos/img/barrel1.png',
      barrel2: '/demos/img/barrel2.png',
      barrel3: '/demos/img/barrel3.png',
      ball: '/demos/img/bola.png',
      stone: '/demos/img/rock3.png',
      dome: '/demos/img/rock4.png',
      magnet: '/demos/img/rock1.png',
      barrel: '/demos/img/bullet.png',
      glow: '/demos/img/smoke.png',
      lamp: '/demos/img/tallLight.png',
    },
  };

  static entities = [
    [StoneSlab, 8],
    [Lamp, 3],
    [Crate, 24],
    [Barrel, 10],
    [Ball, 40],
    [Lift, 1],
    [Cart, 1],
    [Wheel, 2],
    [Turret, 1],
    [Cannon, 1],
    [CraneHub, 1],
    [Boom, 1],
    [Magnet, 1],
    [Chandelier, 1],
    [Orb, ORBS],
    [Moon, ORBS * MOONS_PER_ORB],
  ];

  constructor(game) {
    super(game);
    this._chandelier = -1;
    this._hud = null;
  }

  create() {
    this.buildGround();
    this.buildCart();
    this.buildCrane();
    this.buildLift();
    this.buildChandelier();
    this.stackCargo();

    // The zoom first: centerOn places the view for the zoom it finds.
    Camera.setFree(true, { panSpeed: 14, arrows: false, maxZoom: 2 });
    Camera.setZoom(VIEW_ZOOM);
    Camera.setFreeTarget(VIEW_X, VIEW_Y);
    Camera.centerOn(VIEW_X, VIEW_Y);
    this.createHud();
  }

  buildGround() {
    const depth = WORLD_H - GROUND_Y;
    StoneSlab.spawn({ x: CHASM_LEFT / 2, y: GROUND_Y + depth / 2, width: CHASM_LEFT, height: depth });
    const rightW = WORLD_W - CHASM_RIGHT;
    StoneSlab.spawn({ x: CHASM_RIGHT + rightW / 2, y: GROUND_Y + depth / 2, width: rightW, height: depth });
    StoneSlab.spawn({ x: (CHASM_LEFT + CHASM_RIGHT) / 2, y: WORLD_H - 40, width: CHASM_RIGHT - CHASM_LEFT, height: 80 });
    StoneSlab.spawn({ x: 20, y: WORLD_H / 2, width: 40, height: WORLD_H });
    StoneSlab.spawn({ x: WORLD_W - 20, y: WORLD_H / 2, width: 40, height: WORLD_H });
    // The crane's pillar, from the ground up to its hub.
    StoneSlab.spawn({ x: CRANE_X, y: (CRANE_HUB_Y + GROUND_Y) / 2, width: 46, height: GROUND_Y - CRANE_HUB_Y, tint: 0xb0a49a });
    Lamp.spawn({ x: 400, y: GROUND_Y });
    Lamp.spawn({ x: 910, y: GROUND_Y });
    Lamp.spawn({ x: 2720, y: GROUND_Y });
  }

  /** cart -> two wheels, cart -> turret -> cannon. The spawn keys place each child in its parent's frame. */
  buildCart() {
    const bottom = CART_H / 2 + 30 + WHEEL_RADIUS; // from the cart's centre down to the wheels' bottom
    const cart = Cart.spawn({ x: CART_X, y: GROUND_Y - bottom });
    Wheel.spawn({ parent: cart, localX: -48, localY: 30 });
    Wheel.spawn({ parent: cart, localX: 48, localY: 30 });
    const turret = Turret.spawn({ parent: cart, localX: 0, localY: CART_SEAT_Y });
    Cannon.spawn({ parent: turret, localX: CANNON_REST_X, localY: 0 });
  }

  /** A body-less hub on the pillar -> the boom -> the magnet stone at its end, a kinematic child with a collider. */
  buildCrane() {
    const hub = CraneHub.spawn({ x: CRANE_X, y: CRANE_HUB_Y, rotation: 2.3 });
    const boom = Boom.spawn({ parent: hub, localX: BOOM_LENGTH / 2, localY: 0 });
    Magnet.spawn({ parent: boom, localX: BOOM_LENGTH / 2, localY: 0, isKinematic: true });
  }

  buildLift() {
    const pose = liftPose(0, LIFT_POSE);
    Lift.spawn({ x: pose[0], y: pose[1], rotation: pose[2], isKinematic: true });
  }

  /** A body-less pivot -> orbs round it -> moons round each orb. */
  buildChandelier() {
    const pivot = Chandelier.spawn({ x: CHANDELIER_X, y: CHANDELIER_Y });
    this._chandelier = pivot.index;
    for (let k = 0; k < ORBS; k++) {
      const turn = (k / ORBS) * TWO_PI;
      const orb = Orb.spawn({ parent: pivot, localX: Math.cos(turn) * ORB_RING, localY: Math.sin(turn) * ORB_RING });
      for (let m = 0; m < MOONS_PER_ORB; m++) {
        const moonTurn = (m / MOONS_PER_ORB) * TWO_PI;
        Moon.spawn({ parent: orb, localX: Math.cos(moonTurn) * MOON_RING, localY: Math.sin(moonTurn) * MOON_RING });
      }
    }
  }

  /** Crates and barrels: a pile by the chasm, a load on the lift, and a stack in the crane's sweep. */
  stackCargo() {
    const onGround = GROUND_Y - CRATE_SIZE / 2;
    for (let row = 0; row < 3; row++) {
      for (let k = 0; k < 3 - row; k++) {
        Crate.spawn({ x: 1290 + k * (CRATE_SIZE + 2) + row * (CRATE_SIZE / 2), y: onGround - row * CRATE_SIZE });
      }
    }
    const liftTop = LIFT_Y - LIFT_H / 2;
    Crate.spawn({ x: LIFT_X - 80, y: liftTop - CRATE_SIZE / 2 });
    Crate.spawn({ x: LIFT_X - 22, y: liftTop - CRATE_SIZE / 2 });
    Crate.spawn({ x: LIFT_X - 51, y: liftTop - CRATE_SIZE * 1.5 });
    Barrel.spawn({ x: LIFT_X + 40, y: liftTop - 26, look: 0 });
    Barrel.spawn({ x: LIFT_X + 84, y: liftTop - 26, look: 1 });
    // Under the crane, where the magnet sweeps low.
    for (let k = 0; k < 3; k++) {
      Crate.spawn({ x: 2330, y: onGround - k * CRATE_SIZE });
      Barrel.spawn({ x: 2540 + k * 44, y: GROUND_Y - 26, look: k });
    }
    Crate.spawn({ x: 2388, y: onGround });
  }

  update() {
    if (Keyboard.isPressed('x')) this.toggleChandelier();
  }

  /** X: the pivot's despawn takes its orbs and their moons with it (within a frame); X again builds it anew. */
  toggleChandelier() {
    const i = this._chandelier;
    if (i >= 0 && Transform.active[i] === 1) {
      GameObject.despawn(i);
      this._chandelier = -1;
      return;
    }
    // Its children leave a frame after it: build again once they are gone (the pools hold one chandelier).
    if (firstActive(Orb) >= 0 || firstActive(Moon) >= 0) return;
    this.buildChandelier();
  }

  async destroy() {
    if (this._hud) this._hud.remove();
    this._hud = null;
    await super.destroy();
  }

  createHud() {
    if (typeof document === 'undefined') return;
    const el = document.createElement('div');
    el.style.cssText =
      'position:fixed;left:12px;bottom:12px;z-index:900;color:#fff;font:13px/1.5 sans-serif;max-width:560px;' +
      'background:rgba(0,0,0,0.65);padding:8px 12px;border-radius:6px;pointer-events:none;white-space:pre-line;';
    el.textContent =
      'Parent trees (transform.parent) and kinematic bodies\n' +
      'Cart (dynamic body) → wheels, turret → cannon · Crane: body-less hub → boom → magnet (a kinematic child with ' +
      'its own collider) → the crate it holds · Lift: kinematic platform (moveKinematicTo) · Chandelier: body-less ' +
      'pivot → orbs → moons\n' +
      '←/→ drive · mouse aims · Space fire · Q/E crane · G grab/drop · R turret to lift/cart · X chandelier · ' +
      'WASD + wheel camera';
    document.body.appendChild(el);
    this._hud = el;
  }
}
