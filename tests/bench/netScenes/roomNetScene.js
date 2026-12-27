// A room of several (tests/bench/netRoom.mjs): a sheep for each player who comes, which its own keyboard and mouse move where it
// ticks, on the host; and messages every way there is, from the page and from a worker.

const { Scene, GameObject, SpriteRenderer, Component, PlayerInput, Network } = WEED;

export class Wool extends Component {
  static ARRAY_SCHEMA = { jumps: Int32Array, clicks: Int32Array, atX: Float32Array };
}

export class Sheep extends GameObject {
  static components = [SpriteRenderer, PlayerInput, Wool];
  static networkSync = true;

  onSpawned() {
    this.wool.jumps = this.wool.clicks = 0;
    this.setSprite('_whiteCircle');
  }

  tick(dtRatio) {
    const { playerId, keyboard, mouse } = this.playerInput;
    if (keyboard.d) this.x += 2 * dtRatio;
    if (keyboard.a) this.x -= 2 * dtRatio;
    if (keyboard.isPressed(' ')) {
      this.wool.jumps++;
      Network.sendToAllPlayers('jumped', { id: playerId, sheep: this });
      Mark.spawn({ x: this.x, y: this.y });
    }
    if (mouse.isButton0Pressed) this.wool.clicks++;
    this.wool.atX = mouse.x;
  }
}

/** What a sheep leaves where it jumps, spawned by its tick with nothing asked: one a jump, on every page. */
export class Mark extends GameObject {
  static components = [SpriteRenderer];
  static networkSync = true;

  onSpawned() {
    this.setSprite('_white');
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

  static entities = [[Sheep, 16], [Mark, 64]];

  create() {
    /** What happened, for the page that drives this one. */
    this.heard = [];
    this.sheep = new Map();
    const say = (...what) => this.heard.push(what);
    Network.onPlayerJoined((playerId) => {
      say('join', playerId);
      this.sheep.set(playerId, Sheep.spawn({ playerId, x: 100 + playerId * 100, y: 300 }));
    });
    Network.onPlayerLeft((playerId) => {
      say('leave', playerId, Network.isPlayerConnected(playerId));
      this.sheep.get(playerId).despawn();
      this.sheep.delete(playerId);
    });
    Network.onMessage('build', (data, playerId) => {
      say('build', data.what, data.at.length, playerId);
      Network.sendToPlayer(playerId, 'built', { what: data.what, ok: true });
    });
    Network.onMessage('built', (data, playerId) => say('built', data.what, playerId));
    Network.onMessage('jumped', (data) => say('jumped', data.id, data.sheep?.index ?? null));
  }
}
