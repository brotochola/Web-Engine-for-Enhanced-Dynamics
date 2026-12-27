// A room of several (tests/bench/netRoom.mjs): a sheep for each player who comes, which its own keyboard and mouse move where it
// ticks, on the host; and messages every way there is, from the page and from a worker.

const { Scene, GameObject, SpriteRenderer, Component, Network } = WEED;

export class Wool extends Component {
  static ARRAY_SCHEMA = { player: Uint8Array, jumps: Int32Array, clicks: Int32Array, atX: Float32Array };
}

export class Sheep extends GameObject {
  static components = [SpriteRenderer, Wool];
  static networkSync = true;

  onSpawned({ player }) {
    this.wool.player = player;
    this.wool.jumps = this.wool.clicks = 0;
    this.setSprite('_whiteCircle');
  }

  tick(dtRatio) {
    const player = Network.getPlayer(this.wool.player);
    const { keyboard, mouse } = player;
    if (keyboard.d) this.x += 2 * dtRatio;
    if (keyboard.a) this.x -= 2 * dtRatio;
    if (keyboard.isPressed(' ')) {
      this.wool.jumps++;
      Network.broadcast('jumped', { id: player.id, sheep: this });
    }
    if (mouse.isButton0Pressed) this.wool.clicks++;
    this.wool.atX = mouse.x;
  }
}

export class RoomNetScene extends Scene {
  static config = {
    worldWidth: 1000,
    worldHeight: 600,
    physics: { enabled: false },
    spatial: { numberOfSpatialWorkers: 0 },
    lighting: { enabled: false },
    logic: { numberOfLogicWorkers: 2 },
    renderer: { backend: 'webgl' },
  };

  static entities = [[Sheep, 16]];

  create() {
    /** What happened, for the page that drives this one. */
    this.heard = [];
    this.sheep = new Map();
    const say = (...what) => this.heard.push(what);
    Network.on('join', (player) => {
      say('join', player.id);
      this.sheep.set(player.id, Sheep.spawn({ player: player.id, x: 100 + player.id * 100, y: 300 }));
    });
    Network.on('leave', (player) => {
      say('leave', player.id, player.connected);
      this.sheep.get(player.id).despawn();
      this.sheep.delete(player.id);
    });
    Network.on('build', (data, player) => {
      say('build', data.what, data.at.length, player.id);
      player.send('built', { what: data.what, ok: true });
    });
    Network.on('built', (data, player) => say('built', data.what, player.id));
    Network.on('jumped', (data) => say('jumped', data.id, data.sheep?.index ?? null));
  }
}
