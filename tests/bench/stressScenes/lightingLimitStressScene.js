import { CompoundVisIsland } from './compoundVisPoly/compoundVisIsland.js';
import { StressWalker } from './lampShadow/lampShadowEntities.js';
import { LimitLamp } from './lightingLimit/limitLamp.js';
import { SWAY_PX, WORLD_H, WORLD_W, ZOOM, lightingField } from './lightingLimit/lightingLimitField.js';
import { VisPolyOccluder } from './visPoly/visPolyOccluder.js';

const { Scene, Camera, LAYER_KIND } = WEED;

const query = (key, fallback) => {
  const n = parseFloat(WEED.params?.get(key) ?? '');
  return n >= 0 ? n : fallback;
};

/**
 * The lighting worker at its limit (plan of 2026-12-27, item 6): one lit view, everything in sight, and a knob for each thing
 * its step grows with. lightingWorkerLimit.mjs turns them until the step passes 16 ms.
 *
 * The sprites' shadows: `?sprites=` (default 5000), `?lamps=` (default 20, the engine's own cap of lamps that cast),
 * `?perLamp=` (lighting.maxShadowsPerLight, default the engine's 15), `?perSprite=` (lighting.maxShadowsPerEntity, default 0,
 * every lamp in reach). `?shadows=0`: none. `?walk=0`: the sprites stand still (the same shadows, less for the logic worker).
 * The walls: `?walls=` (default 0, none), `?wallKind=` box (default), circle or ring (a solid of 36 triangles, as a piece of
 * terrain), `?neighbours=` (spatial.maxNeighbors, default the engine's 128: the walls a lamp finds at most).
 * Both: `?reach=` (px, a lamp's radius, default 350), `?sway=0` (the lamps still), `?lightInterval=` (default 1).
 */
export const LOAD = Object.freeze({
  sprites: query('sprites', 5000),
  lamps: query('lamps', 20),
  perLamp: query('perLamp', 15),
  perSprite: query('perSprite', 0),
  shadows: query('shadows', 1),
  walk: query('walk', 1),
  walls: query('walls', 0),
  neighbours: query('neighbours', 128),
  reach: query('reach', 350),
  sway: query('sway', 1),
  lightInterval: Math.max(1, query('lightInterval', 1)),
  wallKind: ['circle', 'ring'].includes(WEED.params?.get('wallKind')) ? WEED.params.get('wallKind') : 'box',
});

export const stressSceneConfig = { requested: LOAD };

const RINGS = LOAD.wallKind === 'ring';
const RING_TRIANGLES = 36;

export class LightingLimitStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: LOAD.neighbours, maxEntitiesPerCell: 255 },
    logic: { numberOfLogicWorkers: 1 },
    physics: {
      subStepCount: 1,
      gravity: { x: 0, y: 0 },
      // Every wall and lamp is born in one frame.
      commandRingCapacity: 65536,
      ...(RINGS ? { maxFixturePoolSize: LOAD.walls * RING_TRIANGLES + 64 } : {}),
    },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { maxVisibleRenderables: LOAD.sprites + 1000 },
    camera: { pitch: 0.82 },
    layers: {
      ground: { kind: LAYER_KIND.TILING, texture: 'ground', tileScale: 1, parallax: 1, zIndex: 0 },
    },
    lighting: {
      enabled: true,
      baseAmbient: 0.15,
      shadows: LOAD.shadows > 0,
      walls: LOAD.walls > 0,
      maxShadowCastingLights: LOAD.lamps,
      maxShadowsPerLight: LOAD.perLamp,
      maxShadowsPerEntity: LOAD.perSprite,
      updateInterval: LOAD.lightInterval,
      sun: { enabled: false },
    },
  };

  static assets = {
    textures: {
      ground: '/demos/img/box_100_100.png',
      walker: '/demos/img/bola.png',
    },
  };

  static entities = [
    [LimitLamp, LOAD.lamps],
    [StressWalker, LOAD.sprites],
    [VisPolyOccluder, RINGS ? 0 : LOAD.walls],
    [CompoundVisIsland, RINGS ? LOAD.walls : 0],
  ];

  create() {
    const { lampAt, spriteAt, wallAt } = lightingField(LOAD);
    for (const lamp of lampAt) LimitLamp.spawn({ ...lamp, reach: LOAD.reach, sway: LOAD.sway * SWAY_PX });
    for (const sprite of spriteAt) StressWalker.spawn({ ...sprite, still: LOAD.walk === 0 });
    for (const wall of wallAt) {
      if (RINGS) CompoundVisIsland.spawn({ x: wall.x, y: wall.y, segments: RING_TRIANGLES / 2 });
      else VisPolyOccluder.spawn({ ...wall, circle: LOAD.wallKind === 'circle' ? 1 : 0 });
    }
    Camera.setZoom(ZOOM);
    Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
  }
}
