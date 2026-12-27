// Push the Balls: physics for two over the network (demos/network/), or for one on its own page. Hold the button to pull what
// is around your hand, the right one to push it. Box2D runs on the host's page alone; the other's has no physics, and draws
// where the host has each ball and box. The hands read their players' mice where they tick: the engine brings the other
// page's. ?balls= how many, ?kbps= the most the host sends.

const { Scene, GameObject, SpriteRenderer, RigidBody, Collider, Transform, Component, Camera, Network, enums, params, rng } = WEED;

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
const COLORS = [0x4aa3ff, 0xff6152, 0x9be564, 0xffd166, 0xc79bff, 0x5fe0d0, 0xf4a6d7, 0xd8d8e8];
const clamp = (v, most) => Math.min(most, Math.max(0, v));
const BALL_COLORS = [0xffd166, 0x9be564, 0xf4a6d7, 0xd8d8e8];

/** Whose hand it is, and what it does (0; 1: it pulls; -1: it pushes). */
export class Grip extends Component {
  static ARRAY_SCHEMA = { player: Uint8Array, does: Int8Array };
}

export class Hand extends GameObject {
  static components = [SpriteRenderer, Grip];
  static networkSync = true;
  // Its own player sees it under the mouse at once; what it pulls comes from the host, a moment later.
  static networkPredict = { Grip: 'player' };

  onSpawned({ playerId }) {
    this.grip.player = playerId;
    this.grip.does = 0;
    this.setSprite('_whiteCircle_64x64');
    this.setAnchor(0.5, 0.5);
    this.setTint(COLORS[playerId]);
    this.setAlpha(0.22);
    this.setScale((REACH * 2) / 64);
  }

  tick() {
    // Its player's mouse: this page's for the host's hand, and the other page's for the other.
    const { mouse } = Network.getPlayerInput(this.grip.player);
    if (!mouse.isPresent) {
      this.grip.does = 0;
      return;
    }
    this.setPosition(clamp(mouse.x, WORLD_WIDTH), clamp(mouse.y, WORLD_HEIGHT));
    this.grip.does = mouse.isButton0Down ? 1 : mouse.isButton2Down ? -1 : 0;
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
    for (let hand = Hand.startIndex; hand < Hand.endIndex; hand++) {
      const does = Grip.does[hand];
      if (does === 0 || Transform.active[hand] !== 1) continue;
      const dx = Transform.x[hand] - this.x;
      const dy = Transform.y[hand] - this.y;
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

  static entities = [[Ball, BALLS], [Hand, 8], [Wall, 4]];

  create() {
    // A hand for each player who comes, this page's too; the others see it by themselves.
    this.hands = new Map();
    Network.onPlayerJoined((playerId) => this.hands.set(playerId, Hand.spawn({ playerId, x: WORLD_WIDTH / 2, y: WORLD_HEIGHT / 2 })));
    Network.onPlayerLeft((playerId) => {
      this.hands.get(playerId).despawn();
      this.hands.delete(playerId);
    });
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
    Camera.setFree(true);
    Camera.centerOn(w / 2, h / 2);
    Camera.setZoom(Camera.minZoom);
  }
}
