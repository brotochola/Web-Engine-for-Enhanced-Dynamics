/**
 * A volley: every bullet of the pool leaves in one frame, along the rows of a dense crowd, so all of them land in the same
 * few frames, past bullet.maxImpactsPerFrame many times over. When the last one has ended, the scene counts what its
 * targets heard (onGotShot) against what each bullet had to hit, and fires the next volley.
 *
 *   ?bullets=16384  the bullets of a volley, and the pool (1 to 65 536)
 *   ?targets=1024   the crowd: rows of ?columns= circles, 32 px apart both ways, 16 in a grid cell (up to 8 192)
 *   ?columns=8      the circles of a row (1 to 8)
 *   ?cap=N          bullet.maxImpactsPerFrame (1 to 65 536; a quarter of the bullets, from 64 to 4 096)
 *   ?step=96        px a bullet flies in a frame, so the targets one step crosses: one every 32 px (1 to 1 024)
 *   ?hits=0.5       the share of the crowd the bullets hit, 0 to 1 (E-725's `hits`): the rest is in a layer they fly through.
 *                   Without it the bullets have no such key: every target stops them
 *   ?pierce=0       how many targets a bullet goes through before the one that stops it (E-725's `pierce`, 0 to 255)
 *   ?sway=0         px the crowd walks back and forth along its rows, so a target can come over a bullet at rest (0 to 3.5:
 *                   nobody leaves its grid cell)
 *   ?spread=1       steps the bullets' starts are spread over, the last ones ahead: they are half way through their rows when
 *                   the others, who are told of first, arrive and take a frame's whole cap (1 to 32)
 *   ?die=1          who is hit dies, and its slot is used again at once by one that stands ?columns= places ahead in the same
 *                   row, which the same bullet must hit. For a bullet a row, and a ?pierce= of 2 × ?columns= - 1 or more
 *
 * On an engine before E-725 bullets have no `hits` nor `pierce`: they stop at their first target whatever the query says,
 * and that is what the scene expects of them (`takesHitsAndPierce` in the probe).
 *
 * The probe, `scene.benchProbe()` (a run's metadata.sceneProbe), over the volleys that are over: `expected` hits, `hits` heard,
 * `lost` (a bullet's target that never heard it), `twice` (heard it again), `wrong` (a target the bullet should have flown
 * through, or never reached), `astray` (another row's), `late` (told after their volley was over), `unfired` (the pool was
 * full), and `framesToLand` from a volley's first hit to its last; `mostHalfWay`, the most bullets seen in a frame that wait
 * for room with somebody behind them; `deaths` of ?die=1, and how many of them left their slot to the next (`sameSlot`).
 * bulletVolleyCheck.mjs fails when any of them is off.
 *
 * Primary: misc STEP_MS (the bullets' flight and hits); the logic workers' for the hits heard. Load: ACTIVE_BULLETS, which
 * goes up and down with each volley. Two revisions do the same work only when neither loses hits: ?cap= the bullets.
 */
import {
  BULLETS, CAP, CELL_SIZE, COLUMNS, DIES, HITS_SHARE, LOGIC_WORKERS, PIERCE, ROWS, SPREAD, STEP, SWAY, VOLLEY_STATS_SCHEMA, WORLD_H, WORLD_W,
  DyingVolleyTarget, SwayingVolleyTarget, VolleyDriver, VolleyStats, VolleyTarget, volleyReport,
} from './bullets/bulletVolley.js';

const { Scene, Camera } = WEED;

const Target = DIES ? DyingVolleyTarget : SWAY > 0 ? SwayingVolleyTarget : VolleyTarget;

export const stressSceneConfig = {
  requested: {
    bullets: BULLETS, targets: ROWS * COLUMNS, cap: CAP, step: STEP, hits: HITS_SHARE, pierce: PIERCE, sway: SWAY, spread: SPREAD, die: DIES,
  },
};

export class BulletVolleyStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 0xb011e7,
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: CELL_SIZE,
      maxNeighbors: 8,
      maxEntitiesPerCell: 64,
      noLimitFPS: false,
    },
    logic: { noLimitFPS: false, numberOfLogicWorkers: LOGIC_WORKERS, staggeredUpdates: false },
    physics: { enabled: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    bullet: { maxBullets: BULLETS, maxImpactsPerFrame: CAP },
    renderer: { backend: 'webgl', noLimitFPS: false, maxVisibleRenderables: ROWS * COLUMNS + 64 },
    lighting: { enabled: false },
  };

  static assets = { textures: { ball: '/demos/img/bola.png' } };

  static entities = [
    [Target, ROWS * COLUMNS],
    [VolleyDriver, 1],
  ];

  static sharedResources = [[VolleyStats, VOLLEY_STATS_SCHEMA]];

  create() {
    for (let row = 0; row < ROWS; row++) {
      for (let place = 0; place < COLUMNS; place++) Target.spawn({ row, place });
    }
    VolleyDriver.spawn({});
    Camera.centerOn(WORLD_W / 2, WORLD_H / 2);
    Camera.setZoom(0.1);
  }

  benchProbe() {
    return volleyReport();
  }
}
