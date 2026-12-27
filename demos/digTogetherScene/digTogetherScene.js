// Dig Together: a mine for as many as come, over the network (demos/network/), or for one on its own page. WASD walks, the mouse
// aims, its button digs. ?mine= the cells of its width, ?kbps= the most the host sends each one.
//
// What the network asks of it: `networkSync` on the Digger (which fields go besides where it is) and on the Earth (which of its
// arrays go), and a digger for each player who comes. What each one presses is on the host: Network.getPlayerInput(playerId).keyboard.
// And `networkPredict`, so that one's own digger does not wait for the host: its tick runs on its player's page too.

const { Scene, GameObject, SpriteRenderer, Component, SharedResource, Layer, Camera, Network, Transform, enums, params } = WEED;

const number = (name, fallback, least, most) => {
  const value = Number(params.get(name) ?? fallback);
  return Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;
};
const CELL = 8;
const COLS = Math.round(number('mine', 240, 80, 2000) / 8) * 8;
const ROWS = Math.round((COLS * 0.6) / 8) * 8;
const [WORLD_WIDTH, WORLD_HEIGHT] = [COLS * CELL, ROWS * CELL];
const SIZE = 13;
const SPEED = 0.19; // px a ms
const REACH = 34;
const HOLE = 26;
const COLORS = [0x4aa3ff, 0xff6152, 0x9be564, 0xffd166, 0xc79bff, 0x5fe0d0, 0xf4a6d7, 0xd8d8e8];

/** What is left of the ground, cell by cell: 255 whole, 0 a floor to walk on. */
export class Earth extends SharedResource {
  static schema = { left: { type: Uint8Array, length: COLS * ROWS } };
  // What create() makes of it is the same on every page and does not go; what is dug does.
  static networkSync = { left: { width: COLS } };

  static isSolid(x, y) {
    const [cx, cy] = [Math.floor(x / CELL), Math.floor(y / CELL)];
    return cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS || Earth.left[cy * COLS + cx] > 110;
  }

  /** Takes up to `bite` of each cell within `radius`, the most in the middle. How much came off, in whole cells. */
  static dig(x, y, radius, bite) {
    let taken = 0;
    const r = radius / CELL;
    const [mx, my] = [x / CELL - 0.5, y / CELL - 0.5];
    for (let cy = Math.max(0, Math.ceil(my - r)); cy <= Math.min(ROWS - 1, my + r); cy++) {
      for (let cx = Math.max(0, Math.ceil(mx - r)); cx <= Math.min(COLS - 1, mx + r); cx++) {
        const d2 = (cx - mx) ** 2 + (cy - my) ** 2;
        if (d2 > r * r) continue;
        const cell = cy * COLS + cx;
        const less = Math.min(Earth.left[cell], Math.ceil(bite * (1 - d2 / (r * r + 1))));
        Earth.left[cell] -= less;
        taken += less;
      }
    }
    return taken / 255;
  }
}

export class Miner extends Component {
  static ARRAY_SCHEMA = { player: Uint8Array, aim: Float32Array, digs: Uint8Array, dug: Float32Array };
}

export class Digger extends GameObject {
  static components = [SpriteRenderer, Miner];
  // Where it is goes by itself. Its aim turns all the time, so there it turns smoothly between one send and the next.
  static networkSync = { Miner: { aim: { smooth: 'angle' }, digs: true, dug: true } };
  // The field that says whose each digger is: that page moves it at once, and the host puts it right where it was wrong.
  static networkPredict = { Miner: 'player' };

  onSpawned({ playerId }) {
    this.miner.player = playerId;
    this.miner.aim = 0;
    this.miner.digs = 0;
    this.miner.dug = 0;
    this.setSprite('_whiteCircle_64x64');
    this.setAnchor(0.5, 0.5);
    this.setScale((SIZE * 2) / 64);
    this.setTint(COLORS[playerId % COLORS.length]);
    // Its pick is no class of the network's: each page makes its own, which follows its digger there.
    Pick.spawn({ parent: this, localX: 0, localY: 0, digger: this.index });
    if (playerId === Network.myPlayerId) Camera.followEntity(this.index);
  }

  /** On the host, for every one, each with its own player's keys and mouse; and on each player's page, for their own. */
  tick(dtRatio) {
    const { keyboard, mouse } = Network.getPlayerInput(this.miner.player);
    const ms = dtRatio * 16.67;
    let dx = (keyboard.d || keyboard.arrowright ? 1 : 0) - (keyboard.a || keyboard.arrowleft ? 1 : 0);
    let dy = (keyboard.s || keyboard.arrowdown ? 1 : 0) - (keyboard.w || keyboard.arrowup ? 1 : 0);
    if (dx !== 0 && dy !== 0) {
      dx *= Math.SQRT1_2;
      dy *= Math.SQRT1_2;
    }
    // One axis and then the other, so it slides along a wall.
    const x = this.x + dx * SPEED * ms;
    if (this.fits(x, this.y)) this.x = x;
    const y = this.y + dy * SPEED * ms;
    if (this.fits(this.x, y)) this.y = y;

    this.miner.aim = Math.atan2(mouse.y - this.y, mouse.x - this.x);
    this.miner.digs = mouse.isButton0Down ? 1 : 0;
    // What is of all is the host's to change: the earth opens here when its word comes.
    if (this.miner.digs && Network.isHost) {
      const { aim } = this.miner;
      this.miner.dug += Earth.dig(this.x + Math.cos(aim) * REACH, this.y + Math.sin(aim) * REACH, HOLE, 0.9 * ms);
    }
  }

  fits(x, y) {
    const r = SIZE * 0.8;
    return !(Earth.isSolid(x - r, y - r) || Earth.isSolid(x + r, y - r) || Earth.isSolid(x - r, y + r) || Earth.isSolid(x + r, y + r));
  }
}

/** Which digger a pick is of. */
export class Handle extends Component {
  static ARRAY_SCHEMA = { digger: Int32Array, swing: Float32Array };
}

export class Pick extends GameObject {
  static components = [SpriteRenderer, Handle];

  onSpawned({ digger }) {
    this.handle.digger = digger;
    this.handle.swing = 0;
    this.setSprite('_white');
    this.setAnchor(0, 0.5);
    this.setScale(REACH / 8, 0.7);
    this.setTint(0xe8e2d0);
  }

  /** On every page: what the network brings is in its digger's fields, and the swing is each page's own. */
  tick(dtRatio) {
    const { digger } = this.handle;
    this.handle.swing = Miner.digs[digger] ? this.handle.swing + 0.35 * dtRatio : 0;
    this.transform.localRotation = Miner.aim[digger] + Math.sin(this.handle.swing) * 0.5;
  }
}

export class DigTogetherScene extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    physics: { enabled: false },
    spatial: { numberOfSpatialWorkers: 0 },
    lighting: { enabled: false },
    logic: { numberOfLogicWorkers: 1 },
    renderer: { backend: 'webgl' },
    layers: {
      earth: {
        zIndex: 0,
        shader: {
          fragment: 'earth',
          worldRect: { width: WORLD_WIDTH, height: WORLD_HEIGHT },
          textures: [{ name: 'left', format: 'r8unorm', size: { width: COLS, height: ROWS } }],
          uniforms: { uCell: { value: CELL, type: 'f32' } },
        },
      },
    },
    network: { maxKbps: number('kbps', 3000, 100, 1000000) },
  };

  static assets = { shaders: { earth: '/demos/digTogetherScene/earth.frag' } };

  static sharedResources = [[Earth, Earth.schema]];

  static entities = [[Digger, 16], [Pick, 16]];

  create() {
    Earth.left.fill(255);
    // A cave to begin in.
    Earth.dig(WORLD_WIDTH / 2, WORLD_HEIGHT / 2, 150, 100000);
    this.diggers = new Map();
    Network.onPlayerJoined((playerId) => {
      const angle = playerId * 2.4;
      this.diggers.set(playerId, Digger.spawn({ playerId, x: WORLD_WIDTH / 2 + Math.cos(angle) * 60, y: WORLD_HEIGHT / 2 + Math.sin(angle) * 60 }));
    });
    Network.onPlayerLeft((playerId) => {
      this.diggers.get(playerId).despawn();
      this.diggers.delete(playerId);
    });
    Camera.setZoom(1.6);
  }

  /** On every page: the picture of the earth, where it changed, whoever dug there. */
  update() {
    const area = Earth.changed('left');
    if (area) Layer.get('earth').updateTexture('left', Earth.left, area.x, area.y, area.width, area.height);
  }
}
