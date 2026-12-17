import { Box2dQueryAabbTarget } from '/demos/box2dQueryAabbScene/gameObjects/box2dQueryAabbProbe.js';
import { QueryAabbChurnProbe } from './queryAabb/queryAabbChurnProbe.js';

const { Scene, Camera } = WEED;

/**
 * Box2D's QueryAABB issued from a logic tick over 200 static boxes. `?queries=N` (DX-SCORELOAD): the probe's queries a
 * tick (default 1), each a round trip to physics, so logic0's cost grows with N. `?via=box2d|async|grid` (DX-GRIDQUERY):
 * Box2D's sync call (default), its async call (a tick's queries go out once the last tick's are answered; the answers a
 * tick are logged as a [bench] line), or the spatial grid's Grid.queryAABB, which waits for no worker.
 */
const QUERIES = (() => {
  try {
    const n = Number(new URLSearchParams(globalThis.location?.search || '').get('queries'));
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
  } catch {
    return 1;
  }
})();

const VIA = (() => {
  try {
    return new URLSearchParams(globalThis.location?.search || '').get('via') || 'box2d';
  } catch {
    return 'box2d';
  }
})();

export const stressSceneConfig = { requested: { queries: QUERIES, via: VIA } };

export class QueryAabbStressScene extends Scene {
  static config = {
    worldWidth: 3000,
    worldHeight: 3000,
    seed: 42,
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 128,
      maxNeighbors: 64,
      noLimitFPS: false,
    },
    logic: { noLimitFPS: false },
    physics: {
      subStepCount: 1,
      noLimitFPS: false,
      gravity: { x: 0, y: 0 },
      sleeping: false,
    },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
    },
    lighting: { enabled: false },
  };

  static assets = {
    textures: { box: '/demos/img/box_100_100.png' },
  };

  static entities = [
    [Box2dQueryAabbTarget, 256],
    [QueryAabbChurnProbe, 1],
  ];

  create() {
    const cx = 1500;
    const cy = 1500;
    for (let i = 0; i < 200; i++) {
      const col = i % 20;
      const row = (i / 20) | 0;
      Box2dQueryAabbTarget.spawn({
        x: 900 + col * 48,
        y: 900 + row * 48,
        size: 28,
      });
    }
    QueryAabbChurnProbe.spawn({ x: cx, y: cy, queries: QUERIES, via: VIA });
    Camera.centerOn(cx, cy);
    Camera.setZoom(0.45);
  }
}
