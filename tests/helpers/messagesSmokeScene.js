import WEED from '/src/index.js';

const { Scene, GameObject } = WEED;

/**
 * DX-MESSAGES: every road a message takes, on two logic workers, so a send crosses from one to the other.
 *   - each pinger, in its first ticks, sends the next one numbers (sendFast) and an object (send);
 *   - the page sends each pinger an object, a few frames in;
 *   - a pinger that has heard all three tells the scene twice: MessagesSmokeScene.send (its scene's class, named inside
 *     a method, as the guide says) and Scene.send.
 * The scene's onMessage keeps what it heard (window.__messagesSmoke, and benchProbe() for a bench run's metadata).
 * scripts/smokeBundleBrowser.mjs runs it through each ESM bundle, whose workers give scene scripts SceneCore as their
 * Scene.
 */
const COUNT = 4;
const PING = 7;
const HEARD_FAST = 1;
const HEARD_WORKER_SEND = 2;
const HEARD_PAGE_SEND = 4;
const HEARD_ALL = HEARD_FAST | HEARD_WORKER_SEND | HEARD_PAGE_SEND;

// Per logic worker (each has its own copy of this module): an entity's messages always land on the worker that runs it.
const heard = new Int32Array(COUNT);
const told = new Uint8Array(COUNT);
const sent = new Uint8Array(COUNT);

export class MessagesSmokePinger extends GameObject {
  static components = [];

  tick() {
    const k = this.index - MessagesSmokePinger.startIndex;
    if (sent[k] !== 0) return;
    sent[k] = 1;
    const next = MessagesSmokePinger.startIndex + ((k + 1) % COUNT);
    MessagesSmokePinger.sendFast([PING, this.index], next);
    MessagesSmokePinger.send({ from: this.index }, next);
  }

  onMessage(data) {
    const k = this.index - MessagesSmokePinger.startIndex;
    if (data instanceof Float64Array) {
      if (data[0] === PING) heard[k] |= HEARD_FAST;
    } else if (data !== null && typeof data === 'object') {
      if (typeof data.from === 'number') heard[k] |= HEARD_WORKER_SEND;
      if (data.page === true) heard[k] |= HEARD_PAGE_SEND;
    }
    if (heard[k] === HEARD_ALL && told[k] === 0) {
      told[k] = 1;
      MessagesSmokeScene.send({ index: this.index, via: 'MessagesSmokeScene' });
      Scene.send({ index: this.index, via: 'Scene' });
    }
  }
}

export class MessagesSmokeScene extends Scene {
  static config = {
    worldWidth: 640,
    worldHeight: 360,
    seed: 7,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: 8, maxEntitiesPerCell: 64 },
    logic: { numberOfLogicWorkers: 2, staggeredUpdates: false },
    physics: { enabled: false },
    particle: { maxParticles: 0, decals: false },
    renderer: { backend: 'webgl', maxVisibleRenderables: 64 },
    lighting: { enabled: false },
  };
  static entities = [[MessagesSmokePinger, COUNT]];

  create() {
    this.heard = [];
    this.framesRun = 0;
    for (let i = 0; i < COUNT; i++) MessagesSmokePinger.spawn({ x: 100 + i * 120, y: 180 });
  }

  update() {
    // A page spawn is live from its logic worker's next frame: send once they run.
    if (++this.framesRun !== 30) return;
    for (let k = 0; k < COUNT; k++) MessagesSmokePinger.send({ page: true }, MessagesSmokePinger.startIndex + k);
  }

  onMessage(data) {
    this.heard.push(data);
    if (typeof window !== 'undefined') window.__messagesSmoke = this.benchProbe();
  }

  /** What the scene heard: from each pinger, one message through each scene class. */
  benchProbe() {
    const via = (name) => this.heard.filter((d) => d.via === name).map((d) => d.index).sort((a, b) => a - b);
    return { count: COUNT, viaScene: via('Scene'), viaOwnClass: via('MessagesSmokeScene') };
  }
}
