// Push the Balls: physics for two over the network (demos/network/), or for one on its own page. Hold the button to pull what
// is around your hand, the right one to push it. Box2D runs on the host's page alone; the other's has no physics, and draws
// where the host has each ball and box. ?balls= how many, ?kbps= the most the host sends.

const { Scene, GameObject, SpriteRenderer, RigidBody, Collider, Component, Camera, Mouse, enums, params, rng } = WEED;

const number = (name, fallback, least, most) => {
  const value = Number(params.get(name) ?? fallback);
  return Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;
};
const BALLS = Math.round(number('balls', 600, 1, 20000));
/** Room for each and as much again. */
const WORLD_HEIGHT = Math.round(Math.max(900, Math.sqrt(BALLS * 1700)));
const WORLD_WIDTH = Math.round(WORLD_HEIGHT * 1.7);
const WALL = 40;
const REACH = 190;
const PULL = 1500;
const COLORS = [0x4aa3ff, 0xff6152];
const BALL_COLORS = [0xffd166, 0x9be564, 0xf4a6d7, 0xd8d8e8];

/** A player's hand: where its pointer is and what it does there (0; 1: it pulls; -1: it pushes). */
export class Grip extends Component {
  static ARRAY_SCHEMA = { x: Float32Array, y: Float32Array, does: Int8Array };
}

export class Hand extends GameObject {
  static components = [SpriteRenderer, Grip];
  static networkSync = true;

  onSpawned({ player }) {
    this.grip.x = this.x;
    this.grip.y = this.y;
    this.grip.does = 0;
    this.setSprite('_whiteCircle_64x64');
    this.setAnchor(0.5, 0.5);
    this.setTint(COLORS[player]);
    this.setAlpha(0.22);
    this.setScale((REACH * 2) / 64);
  }

  tick() {
    this.setPosition(this.grip.x, this.grip.y);
  }
}

export class Ball extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];
  static networkSync = true;

  onSpawned({ size, box, color }) {
    this.collider.friction = 0.3;
    this.collider.restitution = 0.5;
    this.rigidBody.linearDamping = 0.7;
    this.rigidBody.angularDamping = 0.7;
    if (box) {
      this.collider.shapeType = enums.ShapeType.Box;
      this.collider.width = this.collider.height = size * 1.8;
      this.setSprite('_white');
      this.setScale((size * 1.8) / 8);
    } else {
      this.collider.radius = size;
      this.setSprite('_whiteCircle_64x64');
      this.setScale((size * 2) / 64);
    }
    this.setAnchor(0.5, 0.5);
    this.setTint(color);
  }

  /** On the page with the physics. */
  tick() {
    const i = this.index;
    for (let hand = Hand.startIndex; hand < Hand.startIndex + 2; hand++) {
      const does = Grip.does[hand];
      if (does === 0) continue;
      const dx = Grip.x[hand] - this.x;
      const dy = Grip.y[hand] - this.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > REACH * REACH || d2 < 1) continue;
      const pull = (does * PULL) / Math.sqrt(d2);
      RigidBody.ax[i] += dx * pull;
      RigidBody.ay[i] += dy * pull;
    }
  }
}

/** The same on both pages and still: it needs no network. */
export class Wall extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned({ width, height }) {
    this.collider.shapeType = enums.ShapeType.Box;
    this.collider.width = width;
    this.collider.height = height;
    this.rigidBody.static = 1;
    this.setSprite('_white');
    this.setAnchor(0.5, 0.5);
    this.setScale(width / 8, height / 8);
    this.setTint(0x39404a);
  }
}

export class PushBallsScene extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    physics: { gravity: { x: 0, y: 0 }, commandRingCapacity: 32768 },
    spatial: { cellSize: 64, maxNeighbors: 8 },
    lighting: { enabled: false },
    logic: { numberOfLogicWorkers: 1 },
    renderer: { backend: 'webgl' },
    network: { maxKbps: number('kbps', 3000, 100, 1000000) },
  };

  static entities = [[Ball, BALLS], [Hand, 2], [Wall, 4]];

  create() {
    this.hands = [0, 1].map((player) => Hand.spawn({ player, x: WORLD_WIDTH * (0.35 + player * 0.3), y: WORLD_HEIGHT / 2 }).index);
    for (let k = 0; k < BALLS; k++) {
      Ball.spawn({
        x: WALL * 2 + rng() * (WORLD_WIDTH - WALL * 4), y: WALL * 2 + rng() * (WORLD_HEIGHT - WALL * 4),
        size: 8 + rng() * 10, box: rng() < 0.35, color: BALL_COLORS[Math.floor(rng() * BALL_COLORS.length)],
      });
    }
    const [w, h] = [WORLD_WIDTH, WORLD_HEIGHT];
    Wall.spawn({ x: w / 2, y: WALL / 2, width: w, height: WALL });
    Wall.spawn({ x: w / 2, y: h - WALL / 2, width: w, height: WALL });
    Wall.spawn({ x: WALL / 2, y: h / 2, width: WALL, height: h });
    Wall.spawn({ x: w - WALL / 2, y: h / 2, width: WALL, height: h });
    this.said = { x: 0, y: 0, does: 0, at: 0 };
    Camera.setFree(true);
    Camera.centerOn(w / 2, h / 2);
    Camera.setZoom(Camera.minZoom);
  }

  /** On both pages: where this one's hand is, thirty times a second at most, and at once when it grips or lets go. */
  update() {
    const { said } = this;
    const x = Math.round(Mouse.x);
    const y = Math.round(Mouse.y);
    const does = Mouse.isButton0Down ? 1 : Mouse.isButton2Down ? -1 : 0;
    if (!Mouse.isPresent && does === 0) return;
    if (does === said.does && ((x === said.x && y === said.y) || performance.now() - said.at < 33)) return;
    this.said = { x, y, does, at: performance.now() };
    this.command({ x, y, does });
  }

  onCommand(player, order) {
    const [x, y] = [Number(order?.x), Number(order?.y)];
    if (!Number.isFinite(x + y)) return;
    const hand = this.hands[player];
    Grip.x[hand] = Math.min(WORLD_WIDTH, Math.max(0, x));
    Grip.y[hand] = Math.min(WORLD_HEIGHT, Math.max(0, y));
    Grip.does[hand] = Math.sign(Number(order.does)) || 0;
  }
}
