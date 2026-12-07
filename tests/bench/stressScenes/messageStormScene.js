/**
 * DX-MESSAGES (MSG-1): entity messages in a storm. N entities on two logic workers each send K messages of four
 * numbers a frame to random entities of their type, and count what they get.
 *
 *   ?kind=fast   StormSender.sendFast(numbers, i): the inbox ring (the default)
 *   ?kind=send   StormSender.send(data, i): a structured clone through the logic workers' ports
 *   ?n=4000      the entities (senders and receivers)
 *   ?k=8         messages each sends a frame
 *
 * On an engine before DX-MESSAGES (the A side of an ABAB) there is no sendFast: the scene sends the same four numbers
 * through today's GameObject.sendTo with the name 'storm', whatever ?kind says.
 *
 * Primary: logic0_STEP_MS − WAIT_MS (and logic1's). Load: ENTITIES_PROCESSED (the senders). The probe is
 * `scene.benchProbe()`, in a bench run's metadata.sceneProbe: deliveredPerFrame (messages delivered by both logic
 * workers before their last ticks: N × K when nothing was dropped) and road (0 today's sendTo, 1 sendFast, 2 send).
 */
import WEED from '/src/index.js';
import { LOGIC_DEFAULTS } from '/src/util/configDefaults.js';
import { StormSender, StormStats, MESSAGES_PER_SENDER, ROAD, ROAD_SEND_TO } from './messageStorm/stormSender.js';

const { Scene, Camera } = WEED;

const params = WEED.params;
export const SENDERS = Math.min(Math.max(parseInt(params?.get('n') ?? '', 10) || 4000, 2), 60000);
const LOGIC_WORKERS = 2;
/** Each inbox holds a frame's storm with room to spare: messages per worker, four numbers each, times two. */
const PER_INBOX = Math.ceil((SENDERS * MESSAGES_PER_SENDER) / LOGIC_WORKERS) * 2;
const COLUMNS = 200;
/** Today's inbox counts messages (logic.maxMessages), DX-MESSAGES' counts numbers: each engine gets the key it reads. */
const INBOX_CONFIG = 'messageInboxNumbers' in LOGIC_DEFAULTS ? { messageInboxNumbers: PER_INBOX * 4 } : { maxMessages: PER_INBOX };

export const stressSceneConfig = {
  requested: { senders: SENDERS, messagesPerSender: MESSAGES_PER_SENDER },
};

export class MessageStormScene extends Scene {
  static config = {
    worldWidth: 4000,
    worldHeight: 4000,
    seed: 0x5707,
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 128,
      maxNeighbors: 8,
      maxEntitiesPerCell: 64,
      noLimitFPS: false,
    },
    logic: {
      noLimitFPS: false,
      numberOfLogicWorkers: LOGIC_WORKERS,
      staggeredUpdates: false,
      ...INBOX_CONFIG,
    },
    physics: { enabled: false },
    particle: { maxParticles: 0, decals: false },
    renderer: { backend: 'webgl', noLimitFPS: false, maxVisibleRenderables: 64 },
    lighting: { enabled: false },
  };

  static assets = { textures: {} };

  static entities = [[StormSender, SENDERS]];

  // Today's engine maps message names through the scene (the A side); DX-MESSAGES has no names.
  static messages = ROAD === ROAD_SEND_TO ? ['storm'] : undefined;

  static sharedResources = [[StormStats, { delivered: { type: Int32Array, length: 8 }, road: Int32Array }]];

  create() {
    for (let i = 0; i < SENDERS; i++) {
      StormSender.spawn({ x: 20 + (i % COLUMNS) * 19, y: 20 + ((i / COLUMNS) | 0) * 19 });
    }
    Camera.centerOn(2000, 2000);
    Camera.setZoom(0.25);
  }

  /** The bench's probe: what was delivered a frame, and which road (see the header). */
  benchProbe() {
    let deliveredPerFrame = 0;
    for (let w = 0; w < LOGIC_WORKERS; w++) deliveredPerFrame += StormStats.delivered[w] | 0;
    return {
      deliveredPerFrame,
      expectedPerFrame: SENDERS * MESSAGES_PER_SENDER,
      road: StormStats.road[0] | 0,
      roadAsked: ROAD,
    };
  }
}
