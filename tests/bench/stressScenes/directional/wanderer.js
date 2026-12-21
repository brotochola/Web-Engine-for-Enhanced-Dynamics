
const { GameObject, Component, SpriteRenderer, DirectionalSprite, RigidBody, Collider, enums } = WEED;
const { ShapeType } = enums;

const WALKS = ['walk_up', 'walk_left', 'walk_down', 'walk_right'];

/** A wanderer's heading (radians), its speed (px a frame) and, for the hand selector, the direction it drew last. */
export class WanderState extends Component {
  static ARRAY_SCHEMA = {
    heading: Float32Array,
    turn: Float32Array,
    speed: Float32Array,
    lastDir: Uint8Array,
  };
}

/** Predator's selector before DirectionalSprite: the velocity's octant by comparisons (up, left, down, right). */
function octant(vx, vy) {
  const ax = vx < 0 ? -vx : vx;
  const ay = vy < 0 ? -vy : vy;
  if (ay >= ax) return vy >= 0 ? 2 : 0;
  return vx >= 0 ? 3 : 1;
}

/** The world wanderers wrap in (the scene sets it). */
export const WORLD = { w: 1920, h: 1080 };

/**
 * `?tickInterval=`: both wanderers tick every N frames (default 1; the scene turns logic.staggeredUpdates on past 1), as
 * Predator's civilians (4) and soldiers (6) do, and each tick walks and turns N frames' worth, so the pace stays.
 */
export const TICK_INTERVAL = Math.max(1, Math.min(60, Math.floor(Number(WEED.params?.get('tickInterval')) || 1)));

/** One frame's walk along (vx, vy), wrapped at the world's edges. */
function wander(i, vx, vy) {
  let x = WEED.Transform.x[i] + vx;
  let y = WEED.Transform.y[i] + vy;
  if (x < 0) x += WORLD.w;
  else if (x >= WORLD.w) x -= WORLD.w;
  if (y < 0) y += WORLD.h;
  else if (y >= WORLD.h) y -= WORLD.h;
  WEED.Transform.setPosition(i, x, y);
}

/** Walks a slow curve across the world and wraps at its edges. The hand selector picks its frame in its tick. */
export class HandWanderer extends GameObject {
  static components = [SpriteRenderer, WanderState];
  static tickInterval = TICK_INTERVAL;

  onSpawned({ x = 0, y = 0, heading = 0, turn = 0.01, pace = 1 } = {}) {
    this.setSpritesheet('civil1');
    this.setScale(0.5);
    this.x = x;
    this.y = y;
    const s = this.wanderState;
    s.heading = heading;
    s.turn = turn;
    s.speed = pace;
    s.lastDir = 255;
    this.setAnimation('walk_down');
  }

  tick() {
    const i = this.index;
    const h = WanderState.heading[i] + WanderState.turn[i] * TICK_INTERVAL;
    WanderState.heading[i] = h;
    const vx = Math.cos(h) * WanderState.speed[i] * TICK_INTERVAL;
    const vy = Math.sin(h) * WanderState.speed[i] * TICK_INTERVAL;
    wander(i, vx, vy);
    const d = octant(vx, vy);
    if (d !== WanderState.lastDir[i]) {
      WanderState.lastDir[i] = d;
      this.setAnimation(WALKS[d]);
    }
  }
}

/** The same walk; DirectionalSprite picks its frame from where it moved, after the ticks. */
export class DirectionalWanderer extends GameObject {
  static components = [DirectionalSprite, WanderState];
  static tickInterval = TICK_INTERVAL;

  onSpawned({ x = 0, y = 0, heading = 0, turn = 0.01, pace = 1, margin = -1 } = {}) {
    this.setSpritesheet('civil1');
    this.setScale(0.5);
    this.x = x;
    this.y = y;
    const s = this.wanderState;
    s.heading = heading;
    s.turn = turn;
    s.speed = pace;
    this.directionalSprite.facingFrom = 'velocity';
    if (margin >= 0) this.directionalSprite.turnMargin = margin;
    this.setAnimation('walk');
  }

  tick() {
    const i = this.index;
    const h = WanderState.heading[i] + WanderState.turn[i] * TICK_INTERVAL;
    WanderState.heading[i] = h;
    const step = WanderState.speed[i] * TICK_INTERVAL;
    wander(i, Math.cos(h) * step, Math.sin(h) * step);
  }
}

/**
 * WS-1's arm (`?bodies=1`): the same wanderer with a body, so its facing reads RigidBody's velocity and one that stands
 * takes the facing pass's stand test, as Predator's crowd does. A pace of 0 stands for good (no tick work); a walker
 * steers its velocity along its curve and is put back inside the world when it leaves it. Its collider touches nothing.
 */
export class BodyWanderer extends GameObject {
  static components = [DirectionalSprite, WanderState, RigidBody, Collider];
  static tickInterval = TICK_INTERVAL;

  onSpawned({ x = 0, y = 0, heading = 0, turn = 0.01, pace = 1, margin = -1 } = {}) {
    this.setSpritesheet('civil1');
    this.setScale(0.5);
    this.x = x;
    this.y = y;
    const s = this.wanderState;
    s.heading = heading;
    s.turn = turn;
    s.speed = pace;
    this.collider.shapeType = ShapeType.Circle;
    this.collider.radius = 4;
    this.collider.collisionLayer = 0;
    this.collider.collisionMask = 0;
    this.rigidBody.linearDamping = 0;
    this.rigidBody.vx = Math.cos(heading) * pace * 60;
    this.rigidBody.vy = Math.sin(heading) * pace * 60;
    this.directionalSprite.facingFrom = 'velocity';
    if (margin >= 0) this.directionalSprite.turnMargin = margin;
    this.setAnimation('walk');
  }

  tick() {
    const i = this.index;
    const pace = WanderState.speed[i];
    if (pace === 0) return;
    const h = WanderState.heading[i] + WanderState.turn[i] * TICK_INTERVAL;
    WanderState.heading[i] = h;
    RigidBody.setVelocity(i, Math.cos(h) * pace * 60, Math.sin(h) * pace * 60);
    const x = WEED.Transform.x[i];
    const y = WEED.Transform.y[i];
    if (x < 0 || x >= WORLD.w || y < 0 || y >= WORLD.h) {
      WEED.Transform.setPosition(i, ((x % WORLD.w) + WORLD.w) % WORLD.w, ((y % WORLD.h) + WORLD.h) % WORLD.h);
    }
  }
}
