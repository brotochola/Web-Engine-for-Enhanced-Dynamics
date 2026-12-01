// DX-GPUANIM: N characters of the owner's rati.lpc (tests/fixtures/lpc), each playing one of the LPC fork bench's
// actions (three walks, a shot, a death) at a seeded rate; the walkers go back and forth and turn. Phase 5 draws them on
// the CPU path (one queue row per layer); phase 6 will on the GPU.
//   ?characters=<n>   the characters (default 2000, at most 200 000; the bench runner takes ?count for itself)
//   ?zoom=<z>    the camera's zoom (default 1)
//   ?seed=<n>    the layout's seed (default 1)
//   ?walk=0      the walkers play their walks standing
//   ?keyed=1     Pixi packs and sorts the sprites (preRender.packGpuSprites 'pixi'), so its frames go keyed: the mode
//                phase 6 expands the pieces on the GPU in
//   ?backend=webgpu   the renderer's backend (default webgl)
//   ?still=1     a still crowd for captures (compareCaptures): nobody walks, and each action is held at a seeded point
//                of its clock
import WEED from '/src/index.js';
import { LPC_CROWD_ACTIONS, LpcCrowdCharacter } from './lpcCrowd/lpcCrowdEntities.js';

const { Scene, Camera, seededRandom } = WEED;

const COUNT = Math.min(Math.max(parseInt(WEED.params?.get('characters') ?? '', 10) || 2000, 1), 200000);
const ZOOM = Number(WEED.params?.get('zoom') ?? 1) || 1;
const SEED = (parseInt(WEED.params?.get('seed') ?? '', 10) || 1) >>> 0;
const KEYED = WEED.params?.get('keyed') === '1';
const STILL = WEED.params?.get('still') === '1';
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
/** A character every 48 px of a 16:9 grid in a 16:9 world with a margin: zoomed out as far as the world allows (the
 * camera stops at its edges), a 16:9 view shows every character. */
const COLS = Math.ceil(Math.sqrt((COUNT * 16) / 9));
const ROWS = Math.ceil(COUNT / COLS);
const WORLD_W = Math.max(2000, COLS * 48 + 400, Math.ceil(((ROWS * 48 + 400) * 16) / 9));
const WORLD_H = Math.ceil((WORLD_W * 9) / 16);

export const stressSceneConfig = {
  requested: { characters: COUNT, zoom: ZOOM, seed: SEED, keyed: KEYED ? 1 : 0, still: STILL ? 1 : 0, backend: BACKEND },
};

export class LpcCrowdScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    physics: { gravity: { x: 0, y: 0 } },
    particle: { maxParticles: 0, decals: false },
    renderer: { ySort: true, backend: BACKEND },
    lighting: { enabled: false },
    ...(KEYED ? { preRender: { packGpuSprites: 'pixi', sortSprites: 'pixi' } } : {}),
  };

  static assets = {
    LpcCharacters: { rati: '/tests/fixtures/lpc/rati.lpc' },
  };

  static entities = [[LpcCrowdCharacter, COUNT]];

  create() {
    // The layout's numbers, the same every run of a seed.
    const rng = seededRandom(SEED);
    const startX = (WORLD_W - COLS * 48) * 0.5;
    const startY = (WORLD_H - ROWS * 48) * 0.5;
    for (let i = 0; i < COUNT; i++) {
      const action = LPC_CROWD_ACTIONS[(rng() * LPC_CROWD_ACTIONS.length) | 0];
      const angle = rng() * Math.PI * 2;
      const speed = 0.6 + rng() * 0.6;
      LpcCrowdCharacter.spawn({
        x: startX + (i % COLS) * 48 + 24,
        y: startY + Math.floor(i / COLS) * 48 + 48,
        action,
        direction: (rng() * 4) | 0,
        rate: 0.8 + rng() * 0.4,
        walkVx: STILL ? 0 : Math.cos(angle) * speed,
        walkVy: STILL ? 0 : Math.sin(angle) * speed,
        // One more draw of the seed a character: a still crowd's layout is its own.
        ...(STILL ? { stillUnits: Math.floor(rng() * 3000) } : {}),
      });
    }
    // A still camera on the crowd's centre (a free one eases in from the origin: captures would catch it on its way).
    Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
    Camera.setZoom(ZOOM);
  }
}
