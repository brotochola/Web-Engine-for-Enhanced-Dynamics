// One's own character over the network (tests/bench/netOwn.mjs): a runner for each player who comes, among pillars that every
// page knows. ?predict=0 without networkPredict; ?push= every how many seconds the host alone shoves player 1's.

const { Scene, GameObject, SpriteRenderer, Component, SharedResource, Network, Transform, params } = WEED;

const PREDICT = params.get('predict') !== '0';
const PUSH = Number(params.get('push')) || 0;
const SPEED = 0.25; // px a ms
const ROW = 6;
const KEPT = 8192;

/** Where player 1's runner was after each of this page's logic frames: when (ms, epoch), x, y, and its keys as that frame read them. */
export class Trail extends SharedResource {
  static schema = { rows: { type: Float64Array, length: KEPT * ROW }, count: { type: Int32Array, length: 1 } };
}

export class Legs extends Component {
  static ARRAY_SCHEMA = { player: Uint8Array, aim: Float32Array, shove: Float32Array };
}

const isPillar = (x, y) => Math.abs((((x % 160) + 160) % 160) - 80) < 22 && Math.abs((((y % 160) + 160) % 160) - 80) < 22;

export class Runner extends GameObject {
  static components = [SpriteRenderer, Legs];
  static networkSync = { Legs: { aim: { smooth: 'angle' } } };
  static networkPredict = PREDICT ? { Legs: 'player' } : undefined;

  onSpawned({ playerId }) {
    this.legs.player = playerId;
    this.legs.aim = 0;
    this.legs.shove = 0;
    this.setSprite('_whiteCircle');
  }

  tick(dtRatio) {
    const { keyboard } = Network.getPlayerInput(this.legs.player);
    const ms = dtRatio * 16.67;
    const x = this.x + ((keyboard.d ? 1 : 0) - (keyboard.a ? 1 : 0)) * SPEED * ms;
    if (!isPillar(x, this.y)) this.x = x;
    const y = this.y + ((keyboard.s ? 1 : 0) - (keyboard.w ? 1 : 0)) * SPEED * ms;
    if (!isPillar(this.x, y)) this.y = y;
    if (keyboard.d || keyboard.a) this.legs.aim += (keyboard.d ? 1 : -1) * 0.002 * ms;
    if (PUSH > 0 && Network.isHost && this.legs.player === 1) {
      this.legs.shove += ms;
      if (this.legs.shove > PUSH * 1000) {
        this.legs.shove = 0;
        this.y += 40;
      }
    }
  }
}

/** On every page, after the runners: no class of the network's. */
export class Recorder extends GameObject {
  static components = [SpriteRenderer];

  tick() {
    let i = Runner.startIndex;
    while (i < Runner.endIndex && !(Transform.active[i] === 1 && Legs.player[i] === 1)) i++;
    if (i === Runner.endIndex) return;
    const { keyboard } = Network.getPlayerInput(1);
    const at = (Trail.count[0] % KEPT) * ROW;
    const { rows } = Trail;
    rows[at] = performance.timeOrigin + performance.now();
    rows[at + 1] = Transform.x[i];
    rows[at + 2] = Transform.y[i];
    rows[at + 3] = (keyboard.d ? 1 : 0) - (keyboard.a ? 1 : 0);
    rows[at + 4] = (keyboard.s ? 1 : 0) - (keyboard.w ? 1 : 0);
    rows[at + 5] = Legs.aim[i];
    Trail.count[0]++;
  }
}

export class OwnNetScene extends Scene {
  static config = {
    worldWidth: 40000,
    worldHeight: 40000,
    physics: { enabled: false },
    spatial: { numberOfSpatialWorkers: 0 },
    lighting: { enabled: false },
    logic: { numberOfLogicWorkers: 1 },
    renderer: { backend: 'webgl' },
  };

  static sharedResources = [[Trail, Trail.schema]];

  static entities = [[Runner, 8], [Recorder, 1]];

  create() {
    Recorder.spawn({ x: 0, y: 0 });
    Network.onPlayerJoined((playerId) => Runner.spawn({ playerId, x: 20000, y: 20000 + playerId * 160 }));
  }

  /** The page's: what was recorded since `from`. */
  trail(from = 0) {
    const count = Trail.count[0];
    const out = [];
    for (let k = Math.max(from, count - KEPT); k < count; k++) out.push(Array.from(Trail.rows.subarray((k % KEPT) * ROW, (k % KEPT) * ROW + ROW)));
    return out;
  }
}
