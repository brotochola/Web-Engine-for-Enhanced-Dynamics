/**
 * What the tracing tools are asked about when the answer is known already: toolTruthCheck.mjs runs each of them on this scene
 * and compares. Every frame, on the logic worker (toolTruth/knownWork.js):
 *
 *   4 ms of arithmetic, in functions of 0.5, 2 and 1 + 0.5 ms (two lines), and 2 ms more only while the scene warms up
 *   2 000 objects of 28 bytes and 1 000 boxed doubles of 12
 *   20 000 calls of a function that is inlined and 20 000 of one that is too big, which boxes the numbers past 31 bits
 *   a read of eight shapes; and every 60th frame one deopt, at one place
 *
 * A worker of the game's own waits 6 ms of every frame and does nothing else; its deopts come before the scene starts. One lamp
 * with shadows, so that the lighting worker runs. SPRITES sprites of one picture stand still, all of them in view.
 *
 * ?bootMs=5500: until when the warm-up's own work runs, ms from the first tick. ?leak=1: the logic worker keeps 60 KB more a
 * second, and 16 KB of shared memory. ?createMs=2000: the page works so long in create(). ?workerMs=2000: the game's own worker
 * is ready so much later. ?trouble=1: what toolTruth/knownTrouble.js does wrong.
 */
import { StressLamp } from './lampShadow/lampShadowEntities.js';
import { troubleOnThePage } from './toolTruth/knownTrouble.js';
import { TruthCounts, TruthEntity, TruthWaiter } from './toolTruth/truthWorkers.js';

const { Camera, GameObject, Scene, SpriteRenderer } = WEED;

const WIDTH = 1280;
const HEIGHT = 720;
export const SPRITES = 100;

export class TruthSprite extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('ball');
  }
}

export class ToolTruthScene extends Scene {
  static config = {
    worldWidth: WIDTH,
    worldHeight: HEIGHT,
    seed: 0x7001,
    spatial: { numberOfSpatialWorkers: 1 },
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { enabled: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { backend: WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl' },
    lighting: { enabled: true, baseAmbient: 0.3, shadows: true, maxShadowCastingLights: 1, sun: { enabled: false } },
  };

  static assets = { textures: { ball: '/demos/img/bola.png' } };

  static entities = [[TruthEntity, 1], [TruthSprite, SPRITES], [StressLamp, 1]];

  static sharedResources = [[TruthCounts, {
    ticks: { type: Int32Array, length: 1 }, deopts: { type: Int32Array, length: 1 },
    ticked: { type: Int32Array, length: 1 }, tickedMs: { type: Float64Array, length: 1 },
    waits: { type: Int32Array, length: 1 }, waitedMs: { type: Float64Array, length: 1 },
  }]];

  static customWorkers = [[TruthWaiter, {}]];

  create() {
    for (const until = performance.now() + Number(WEED.params?.get('createMs') ?? 0); performance.now() < until;);
    if (WEED.params?.get('trouble') === '1') troubleOnThePage();
    TruthEntity.spawn({ x: 1, y: 1 });
    StressLamp.spawn({ x: WIDTH / 2, y: HEIGHT / 2, elevation: 70, radius: 300, sway: 0, run: 0, track: WIDTH, phase: 0 });
    for (let i = 0; i < SPRITES; i++) TruthSprite.spawn({ x: 100 + (i % 20) * 55, y: 100 + ((i / 20) | 0) * 100 });
    Camera.setZoom(1);
    Camera.centerOn(WIDTH / 2, HEIGHT / 2);
  }

  /** In a bench run's metadata.sceneProbe. */
  benchProbe() {
    return {
      ticks: TruthCounts.ticks[0], deopts: TruthCounts.deopts[0],
      tickMs: TruthCounts.tickedMs[0] / TruthCounts.ticked[0], waitMs: TruthCounts.waitedMs[0] / TruthCounts.waits[0],
    };
  }
}
