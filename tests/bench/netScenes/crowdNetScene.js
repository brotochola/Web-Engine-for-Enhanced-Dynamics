// Stage 1 of the network (docs/internal/MULTIPLAYER_PLAN.md): a crowd that walks on the host and is only drawn on the
// client. ?units=, ?mix= (steer: they turn a little all the time, as a battle does; straight; every: a new heading on
// every send, the worst there is), ?tanks= of them with a rotation. Both pages make the same crowd (the engine's rng has the
// scene's seed): the host does not tell of spawns until stage 2.

const { Scene, GameObject, SpriteRenderer, Collider, RigidBody, Component, Transform, params, rng, Network } = WEED;

const number = (name, fallback) => Number(params.get(name) ?? fallback);
export const UNITS = number('units', 4000);
export const TANKS = number('tanks', 200);
const MIX = params.get('mix') || 'steer';
const WORLD_W = 6400;
const WORLD_H = 4800;
const SPEED = 90;

export class Walk extends Component {
  static ARRAY_SCHEMA = { heading: Float32Array, speed: Float32Array, wait: Float32Array };
}

function walk(i, ms) {
  Walk.wait[i] -= ms;
  if (MIX === 'steer') {
    if (Walk.wait[i] <= 0) {
      // Half stand, as in a battle; the rest go on for a while.
      Walk.wait[i] = 400 + rng() * 2600;
      Walk.speed[i] = rng() < 0.5 ? 0 : SPEED;
      Walk.heading[i] += (rng() - 0.5) * 2;
    }
    Walk.heading[i] += (rng() - 0.5) * 0.1;
  } else if (MIX === 'every' && Walk.wait[i] <= 0) {
    Walk.wait[i] = 80;
    Walk.heading[i] = rng() * 2 * Math.PI;
  }
  const x = Transform.x[i];
  const y = Transform.y[i];
  if (x < 50 || x > WORLD_W - 50 || y < 50 || y > WORLD_H - 50) Walk.heading[i] = Math.atan2(WORLD_H / 2 - y, WORLD_W / 2 - x);
  const step = (Walk.speed[i] * ms) / 1000;
  Transform.setPosition(i, x + Math.cos(Walk.heading[i]) * step, y + Math.sin(Walk.heading[i]) * step);
}

export class Man extends GameObject {
  static components = [SpriteRenderer, Collider, Walk];
  static networkSync = true;

  onSpawned({ heading }) {
    this.setSprite('_whiteCircle');
    this.collider.radius = 4;
    this.walk.heading = heading;
    this.walk.speed = SPEED;
    this.walk.wait = 0;
  }

  tick(dtRatio, deltaTime) {
    walk(this.index, deltaTime);
  }
}

/** One with a rotation, which goes with it; and a body, which the client must do without. */
export class Tank extends GameObject {
  static components = [SpriteRenderer, Collider, Walk];
  static networkSync = true;

  onSpawned({ heading }) {
    this.setSprite('_white');
    this.setScale(3, 1.5);
    this.collider.radius = 10;
    this.walk.heading = heading;
    this.walk.speed = SPEED;
    this.walk.wait = 0;
  }

  tick(dtRatio, deltaTime) {
    walk(this.index, deltaTime);
    this.rotation = Math.atan2(Math.sin(this.walk.heading), Math.cos(this.walk.heading));
  }

  tickOnAllScreens() {
    if (!Network.isHost) Walk.wait[this.index] += 1; // the client's own: the page sees it ran
  }
}

/** A body the physics of the host moves (?balls=), and the client has none for. */
export class Ball extends GameObject {
  static components = [SpriteRenderer, Collider, RigidBody];
  static networkSync = true;

  onSpawned({ vx, vy }) {
    this.setSprite('_whiteCircle');
    this.collider.radius = 8;
    this.collider.restitution = 1;
    this.setVelocity(vx, vy);
  }

  tick() {
    // No walls: it turns back at the world's edge.
    const { x, y, vx, vy } = this;
    if ((x < 50 && vx < 0) || (x > WORLD_W - 50 && vx > 0) || (y < 50 && vy < 0) || (y > WORLD_H - 50 && vy > 0)) {
      this.setVelocity(x < 50 ? Math.abs(vx) : x > WORLD_W - 50 ? -Math.abs(vx) : vx, y < 50 ? Math.abs(vy) : y > WORLD_H - 50 ? -Math.abs(vy) : vy);
    }
  }
}

export class CrowdNetScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    physics: { enabled: number('balls', 0) > 0, gravity: { x: 0, y: 0 } },
    spatial: { cellSize: 64, maxNeighbors: 8 },
    lighting: { enabled: false },
    logic: { numberOfLogicWorkers: number('logic', 1) },
  };

  static entities = [
    [Man, UNITS],
    [Tank, TANKS],
    [Ball, Math.max(1, number('balls', 0))],
  ];

  create() {
    const at = () => ({ x: 100 + rng() * (WORLD_W - 200), y: 100 + rng() * (WORLD_H - 200) });
    for (let i = 0; i < UNITS; i++) Man.spawn({ ...at(), heading: rng() * 2 * Math.PI });
    for (let i = 0; i < TANKS; i++) Tank.spawn({ ...at(), heading: rng() * 2 * Math.PI });
    for (let i = 0; i < number('balls', 0); i++) Ball.spawn({ ...at(), vx: (rng() - 0.5) * 300, vy: (rng() - 0.5) * 300 });
    WEED.Camera.setZoom?.(0.25);
  }
}
