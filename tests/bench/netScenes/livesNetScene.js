// Units that come and go all the time (docs/internal/MULTIPLAYER_PLAN.md, stage 2): ?units= places, ?births= a second. They are
// born on the page and in a worker, to a class with one logic worker of its own and to one with any, with what their spawn is
// given in a component; some die where they stand and some of being told to. ?quiet=1 on the page stops all of it.
//
// ?odd=1 makes this page's create() another than the other's: what the host has must win.

const { Scene, GameObject, SpriteRenderer, Component, SharedResource, Transform, params, rng } = WEED;

const number = (name, fallback) => Number(params.get(name) ?? fallback);
export const UNITS = number('units', 2000);
const BIRTHS = number('births', 300);
const WORLD = 4000;

export class Born extends Component {
  static ARRAY_SCHEMA = { number: Int32Array, tint: Uint32Array, heading: Float32Array, left: Float32Array };
}

/** What changes in them while they live, and goes by itself. */
export class Mood extends Component {
  static ARRAY_SCHEMA = { hunger: Uint8Array, aim: Float32Array, own: Int32Array };
}

const COLS = 100;
/** The ground, which they eat. */
export class Ground extends SharedResource {
  static networkSync = { grass: { width: COLS, tolerance: 0.05 }, eaten: true };
}

export class Quiet extends Component {
  static ARRAY_SCHEMA = { on: Uint8Array };
}

class Mayfly extends GameObject {
  onSpawned({ number: n, tint, heading, name, path, lives }) {
    this.setSprite('_whiteCircle');
    this.setTint(tint);
    this.born.number = n;
    // Every key of the spawn is in it, so two pages say the same only where each came as it was given.
    this.born.tint = (tint + (name ?? '').length * 7 + (path ? path[1] : 0)) >>> 0;
    this.born.heading = heading;
    this.born.left = lives;
    this.mood.hunger = n & 63;
    this.mood.aim = 0;
  }

  tick(dtRatio, ms) {
    if (Quiet.on[Switch.startIndex]) return;
    this.born.left -= ms;
    if (this.born.left <= 0) {
      // Some leave another in their place, at once.
      if (this.born.number % 5 === 0) this.constructor.spawn({ ...wild(this.born.number + 1), x: this.x, y: this.y });
      this.despawn();
      return;
    }
    const { mood } = this;
    mood.aim = ((mood.aim + 0.03 * dtRatio + Math.PI) % (2 * Math.PI)) - Math.PI;
    if (rng() < 0.01) {
      mood.hunger = Math.floor(rng() * 256);
      const cell = Math.max(0, Math.min(COLS - 1, Math.floor(this.y / 40))) * COLS + Math.max(0, Math.min(COLS - 1, Math.floor(this.x / 40)));
      Ground.grass[cell] = Math.max(0, Ground.grass[cell] - 0.3);
      Ground.eaten.add(1);
    }
    this.setPosition(this.x + Math.cos(this.born.heading) * 1.2 * dtRatio, this.y + Math.sin(this.born.heading) * 1.2 * dtRatio);
  }
}

export class Gnat extends Mayfly {
  static components = [SpriteRenderer, Born, Mood];
  static networkSync = { Mood: { hunger: true, aim: { smooth: 'angle', tolerance: 0.01 } } };
}

export class Moth extends Mayfly {
  static components = [SpriteRenderer, Born, Mood];
  static networkSync = { Mood: { hunger: true, aim: { smooth: 'angle', tolerance: 0.01 } } };
  static forceProcessOnLogicWorker = 1;
}

export class Switch extends GameObject {
  static components = [SpriteRenderer, Quiet];

  onSpawned() {
    this.setSprite('_whiteCircle');
    this.quiet.on = 0;
  }
}

const wild = (n) => ({
  number: n, tint: Math.floor(rng() * 0xffffff), heading: rng() * 6.28, x: rng() * WORLD, y: rng() * WORLD, lives: 500 + rng() * 6000,
  ...(n % 3 === 0 ? { name: 'n'.repeat(n % 40), path: [n, n * 2, n & 7] } : {}),
});

export class LivesNetScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    physics: { enabled: false },
    spatial: { numberOfSpatialWorkers: 0 },
    lighting: { enabled: false },
    logic: { numberOfLogicWorkers: 2 },
    renderer: { backend: 'webgl', maxVisibleRenderables: Math.max(20000, UNITS + 100) },
    // Every unit as finely as those on the screen: the check wants them all in their place.
    network: { maxKbps: number('kbps', 3000), offScreenTolerance: 1 },
  };

  static sharedResources = [[Ground, { grass: { type: Float32Array, length: COLS * COLS }, eaten: { type: Int32Array, length: 1, atomic: true } }]];

  static entities = [[Gnat, Math.ceil(UNITS / 2)], [Moth, Math.floor(UNITS / 2)], [Switch, 1]];

  create() {
    Switch.spawn({ x: 0, y: 0 });
    for (let c = 0; c < COLS * COLS; c++) Ground.grass[c] = 0.5 + 0.5 * Math.sin(c * 0.7);
    this.count = 0;
    const odd = new URLSearchParams(location.search).has('odd');
    for (let k = 0; k < UNITS / 2; k++) this.bear(odd && k % 100 === 7 ? { tint: 5 } : {});
    this.owed = 0;
  }

  bear(more = {}) {
    const n = this.count++;
    (n & 1 ? Moth : Gnat).spawn({ ...wild(n), ...more });
  }

  update(dtRatio, ms) {
    if (!WEED.Network.isHost || Quiet.on[Switch.startIndex]) return;
    this.owed += (BIRTHS * ms) / 1000;
    for (; this.owed >= 1; this.owed--) this.bear();
    // And some are ended from here.
    if (rng() < 0.3) {
      const i = Gnat.startIndex + Math.floor(rng() * UNITS);
      if (Transform.active[i] === 1) GameObject.despawn(i);
    }
  }
}
