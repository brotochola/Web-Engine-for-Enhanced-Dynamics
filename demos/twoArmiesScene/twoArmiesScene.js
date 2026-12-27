// Two Armies: a game for two over the network (demos/network/), or for one on its own page. Click: your army forms up
// there. Press on some of yours and drag: only those go, as they stand. ?units= of the two together, ?kbps= the most the
// host sends.
//
// What the network asks of a scene is in four places here: `static networkSync` (which classes the other player sees),
// Network.sendToHost (what this page's player wants), Network.onMessage (the page that runs the game obeys) and config.network (its
// limits).

const { Scene, GameObject, SpriteRenderer, Component, Transform, Camera, Mouse, Network, enums, params, rng } = WEED;

const number = (name, fallback, least, most) => {
  const value = Number(params.get(name) ?? fallback);
  return Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;
};
const EACH = Math.round(number('units', 4000, 2, 400000) / 2);

const SPACING = 15;
/** An army forms up in a block twice as tall as it is wide. */
const FILES = Math.max(1, Math.round(Math.sqrt(EACH / 2)));
const BLOCK_WIDTH = FILES * SPACING;
const BLOCK_HEIGHT = Math.ceil(EACH / FILES) * SPACING;
const WORLD_WIDTH = Math.round(Math.max(1600, BLOCK_WIDTH * 5));
const WORLD_HEIGHT = Math.round(Math.max(900, BLOCK_HEIGHT * 1.45));
/** How far around the pointer a drag takes soldiers. */
const GRAB = Math.max(60, BLOCK_HEIGHT / 8);
const SPEED = 110;
const COLORS = [0x4aa3ff, 0xff6152];

export class March extends Component {
  static ARRAY_SCHEMA = {
    player: Uint8Array,
    place: Int32Array, // in its army's block
    // Where it goes, which the page writes, and how far beside it it stands now: soldiers do not stand still.
    toX: Float32Array, toY: Float32Array,
    besideX: Float32Array, besideY: Float32Array,
    speed: Float32Array, // px a ms
    wait: Float32Array, // ms until it shifts again
  };
}

export class Soldier extends GameObject {
  static components = [SpriteRenderer, March];
  static networkSync = true;

  onSpawned({ player, place }) {
    const { march } = this;
    march.player = player;
    march.place = place;
    march.toX = this.x;
    march.toY = this.y;
    march.besideX = march.besideY = 0;
    march.speed = (SPEED * (0.85 + rng() * 0.3)) / 1000;
    march.wait = rng() * 4000;
    this.setSprite('_whiteCircle');
    this.setAnchor(0.5, 0.5);
    this.setScale(1.25);
    this.setTint(COLORS[player]);
  }

  /** On the page that runs the game: the other one is told where they are. */
  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.67;
    const { x, y } = Transform;
    const { toX, toY, besideX, besideY, speed, wait } = March;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const dx = toX[i] + besideX[i] - x[i];
      const dy = toY[i] + besideY[i] - y[i];
      const left = dx * dx + dy * dy;
      if (left > 0.01) {
        const step = (speed[i] * ms) / Math.max(speed[i] * ms, Math.sqrt(left));
        Transform.setPosition(i, x[i] + dx * step, y[i] + dy * step);
        continue;
      }
      wait[i] -= ms;
      if (wait[i] > 0) continue;
      wait[i] = 1000 + rng() * 5000;
      besideX[i] = (rng() - 0.5) * 9;
      besideY[i] = (rng() - 0.5) * 9;
    }
  }
}

/** Where a page is told to put something: written on the page, read where the thing ticks. */
export class Mark extends Component {
  static ARRAY_SCHEMA = { x: Float32Array, y: Float32Array, size: Float32Array };
}

/** A player's last order, for both to see. */
export class Flag extends GameObject {
  static components = [SpriteRenderer, Mark];
  static networkSync = true;

  onSpawned({ player }) {
    this.mark.x = this.x;
    this.mark.y = this.y;
    this.setSprite('_whiteCircle_64x64');
    this.setAnchor(0.5, 0.5);
    this.setTint(COLORS[player]);
    this.setAlpha(0.35);
    this.setScale(Math.max(0.5, WORLD_WIDTH / 3200));
  }

  tick() {
    this.setPosition(this.mark.x, this.mark.y);
  }
}

/** What a drag would take: nobody's business but this page's, so it has no networkSync and each page has its own. */
export class Reach extends GameObject {
  static components = [SpriteRenderer, Mark];

  onSpawned() {
    this.setSprite('_whiteCircle_64x64');
    this.setAnchor(0.5, 0.5);
    this.setAlpha(0.18);
  }

  tick() {
    this.setPosition(this.mark.x, this.mark.y);
    this.setScale((this.mark.size * 2) / 64);
  }
}

export class TwoArmiesScene extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    physics: { enabled: false },
    spatial: { numberOfSpatialWorkers: 0 },
    lighting: { enabled: false },
    logic: { numberOfLogicWorkers: EACH > 20000 ? 2 : 1 },
    renderer: { backend: 'webgl', maxVisibleRenderables: Math.max(20000, EACH * 2 + 100) },
    layers: { ground: { kind: enums.LAYER_KIND.TILING, texture: 'ground', tileScale: 1, parallax: 1, zIndex: 0 } },
    network: { maxKbps: number('kbps', 3000, 100, 1000000) },
  };

  static assets = { textures: { ground: '/demos/apcScene/assets/ground.png' } };

  static entities = [[Soldier, EACH * 2], [Flag, 2], [Reach, 1]];

  create() {
    // Both pages make the same ones, in the same order: the engine's rng has the scene's seed on both.
    this.flags = [];
    for (const player of [0, 1]) {
      const [x, y] = [WORLD_WIDTH * (player === 0 ? 0.2 : 0.8), WORLD_HEIGHT / 2];
      for (let k = 0; k < EACH; k++) Soldier.spawn({ player, place: k, x: x + slotX(k), y: y + slotY(k) });
      this.flags.push(Flag.spawn({ player, x, y }).index);
    }
    Reach.spawn({ x: 0, y: 0 });
    this.pressed = null;
    Network.onMessage('go', (order, playerId) => this.obey(order, playerId));
    Camera.setFree(true);
    Camera.centerOn(WORLD_WIDTH / 2, WORLD_HEIGHT / 2);
    Camera.setZoom(Camera.minZoom);
  }

  /** On both pages: this one's player says what it wants. */
  update() {
    const { x, y } = Mouse;
    if (Mouse.isButton0Pressed) this.pressed = { x, y };
    if (this.pressed !== null) {
      const { x: fromX, y: fromY } = this.pressed;
      const dragged = (x - fromX) ** 2 + (y - fromY) ** 2 > (12 / Camera.zoom) ** 2;
      const reach = Reach.startIndex;
      Mark.x[reach] = dragged ? fromX : 0;
      Mark.y[reach] = dragged ? fromY : 0;
      Mark.size[reach] = dragged ? GRAB : 0;
      if (!Mouse.isButton0Down) {
        Network.sendToHost('go', dragged ? { fromX, fromY, x, y } : { x, y });
        this.pressed = null;
        Mark.size[reach] = 0;
      }
    }
  }

  /** On the page that runs the game. An order says what a player wants, never which soldiers are whose. */
  obey(order, playerId) {
    if (playerId > 1) return;
    const x = Math.min(WORLD_WIDTH, Math.max(0, Number(order?.x)));
    const y = Math.min(WORLD_HEIGHT, Math.max(0, Number(order?.y)));
    if (!Number.isFinite(x + y)) return;
    const { toX, toY, place } = March;
    const [first, end] = [Soldier.startIndex, Soldier.startIndex + EACH * 2];
    if (order.fromX === undefined) {
      for (let i = first; i < end; i++) {
        if (March.player[i] !== playerId) continue;
        toX[i] = x + slotX(place[i]);
        toY[i] = y + slotY(place[i]);
      }
    } else {
      const [fromX, fromY] = [Number(order.fromX), Number(order.fromY)];
      if (!Number.isFinite(fromX + fromY)) return;
      for (let i = first; i < end; i++) {
        if (March.player[i] !== playerId) continue;
        const [dx, dy] = [Transform.x[i] - fromX, Transform.y[i] - fromY];
        if (dx * dx + dy * dy > GRAB * GRAB) continue;
        toX[i] = x + dx;
        toY[i] = y + dy;
      }
    }
    Mark.x[this.flags[playerId]] = x;
    Mark.y[this.flags[playerId]] = y;
  }
}

/** The place of an army's soldier `k` in its block, from the block's middle. */
function slotX(k) {
  return ((k % FILES) - (FILES - 1) / 2) * SPACING;
}
function slotY(k) {
  return (Math.floor(k / FILES) + 0.5) * SPACING - BLOCK_HEIGHT / 2;
}
