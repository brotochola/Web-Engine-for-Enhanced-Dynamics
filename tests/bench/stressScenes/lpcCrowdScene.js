// DX-GPUANIM: N characters of the owner's rati.lpc (tests/fixtures/lpc), each playing one of the LPC fork bench's
// actions (three walks, a shot, a death) at a seeded rate; the walkers go back and forth and turn. Phase 5 draws them on
// the CPU path (one queue row per layer); phase 6 will on the GPU.
//   ?count=<n>   the characters (default 2000, at most 200 000)
//   ?zoom=<z>    the camera's zoom (default 1)
//   ?seed=<n>    the layout's seed (default 1)
//   ?walk=0      the walkers play their walks standing
import WEED from '/src/index.js';
import { LPC_CROWD_ACTIONS, LpcCrowdCharacter } from './lpcCrowd/lpcCrowdEntities.js';

const { Scene, Camera, seededRandom } = WEED;

const COUNT = Math.min(Math.max(parseInt(WEED.params?.get('count') ?? '', 10) || 2000, 1), 200000);
const ZOOM = Number(WEED.params?.get('zoom') ?? 1) || 1;
const SEED = (parseInt(WEED.params?.get('seed') ?? '', 10) || 1) >>> 0;
/** A character every 48 px of a square, with a margin. */
const SIDE = Math.max(2000, Math.ceil(Math.sqrt(COUNT)) * 48 + 400);

export const stressSceneConfig = {
  requested: { count: COUNT, zoom: ZOOM, seed: SEED },
};

export class LpcCrowdScene extends Scene {
  static config = {
    worldWidth: SIDE,
    worldHeight: SIDE,
    physics: { gravity: { x: 0, y: 0 } },
    particle: { maxParticles: 0, decals: false },
    renderer: { ySort: true },
    lighting: { enabled: false },
  };

  static assets = {
    LpcCharacters: { rati: '/tests/fixtures/lpc/rati.lpc' },
  };

  static entities = [[LpcCrowdCharacter, COUNT]];

  create() {
    // The layout's numbers, the same every run of a seed.
    const rng = seededRandom(SEED);
    const cols = Math.ceil(Math.sqrt(COUNT));
    const start = (SIDE - cols * 48) * 0.5;
    for (let i = 0; i < COUNT; i++) {
      const action = LPC_CROWD_ACTIONS[(rng() * LPC_CROWD_ACTIONS.length) | 0];
      const angle = rng() * Math.PI * 2;
      const speed = 0.6 + rng() * 0.6;
      LpcCrowdCharacter.spawn({
        x: start + (i % cols) * 48 + 24,
        y: start + Math.floor(i / cols) * 48 + 48,
        action,
        direction: (rng() * 4) | 0,
        rate: 0.8 + rng() * 0.4,
        walkVx: Math.cos(angle) * speed,
        walkVy: Math.sin(angle) * speed,
      });
    }
    // A still camera on the crowd's centre (a free one eases in from the origin: captures would catch it on its way).
    const c = SIDE * 0.5;
    Camera.centerOn(c, c);
    Camera.setZoom(ZOOM);
  }
}
