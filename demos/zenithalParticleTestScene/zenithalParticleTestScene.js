// zenithalParticleTestScene.js - Test zenithal particles: Z renders as scale, decals on floor
// Click (button 0) to emit blood particles that stamp decals on the floor

import { ZenithalCar } from './gameObjects/zenithalCar.js';
import { ZenithalLight } from './gameObjects/zenithalLight.js';

const { rng, GameObject, ParticleEmitter, Scene, Camera, Mouse, Transform, RigidBody, LAYER_KIND } = WEED;

const DRAG_PICK_RADIUS_SQ = 50 * 50;

/**
 * A click's blood, emitted every frame the button is held: a preset, compiled once, so an emit passes only where it is
 * and makes no garbage. Each drop falls from its own height and kick (a fixed speed painted a perfect landing ring).
 */
const BLOOD = ParticleEmitter.define({
  z: { min: 40, max: 140 },
  texture: 'blood',
  count: 12,
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 60, max: 840 },
  vz: { min: -240, max: 720 },
  gravity: 3600,
  stayOnTheFloor: true,
  scale: { min: 0.7, max: 1.3 },
  lifespan: 10000,
});

export class ZenithalParticleTestScene extends Scene {
  static config = {
    worldWidth: 1920,
    worldHeight: 1080,

    particle: {
      maxParticlesPerThread: 2000,
      decals: true,
      decalsTileSize: 256,
      decalsResolution: 0.5,
      zenithalMaxHeight: 100,
      zenithalScaleFactor: 1,
      zenithalAlphaFade: 0.2,
    },

    logic: { noLimitFPS: false },
    physics: { gravity: { x: 0, y: 0 }, noLimitFPS: false },
    // maxEntitiesPerCell 128: createNewGame spawns its 100 cars on a diagonal that leaves the 1920 x 1080 world (about
    // 80 of them stand outside it), where the grid keeps them in its edge cells: 64 left one of them out of every list
    // (N-331). 128 holds all 100 even in one cell.
    spatial: { noLimitFPS: false, cellSize: 128, maxNeighbors: 64, maxEntitiesPerCell: 128 },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
      ySort: false,
      maxVisibleRenderables: 5000
    },

    lighting: {
      enabled: true,
      // Walls: the cars (shadowCaster.setWall) stop the lights.
      walls: true,
      // Umbra = this floor under multiply. 0.05 reads as pitch black; soft
      // casted-shadow sprites used ~0.33 alpha (much lighter). The cars are
      // walls, which cast no shadow sprites, so this is the only umbra control.
      baseAmbient: 0.15,
      shadows: true,
      maxShadowCastingLights: 5,
      maxShadowsPerLight: 10,
      resolution: 0.5,
      // shadowResolution: 0.5,
      maxPolygonVertices: 5000,
    },
    // Straight down: the floor as drawn, and no height on the screen.
    camera: { pitch: Math.PI / 2 },

    layers: {
      ground: {
        kind: LAYER_KIND.TILEMAP,
        tilemap: 'roads_tilemap',
        scale: 1,
        zIndex: 0.5,
      },
    },
  };

  static assets = {
    textures: {
      blood: '/demos/img/blood.png',
      zenithal_car: '/demos/img/zenithal_car.png',
    },
    tilemaps: {
      roads_tilemap: {
        json: '/demos/map_n_flowfield/tilemap.json',
        png: '/demos/img/tilemap/2.png',
      },
    },
  };

  static entities = [
    [ZenithalCar, 100],
    [ZenithalLight, 10],
  ];

  create() {
    Camera.centerOn(this.config.worldWidth / 2, this.config.worldHeight / 2);
    Camera.setZoom(1.2);


  }

  

  createNewGame() {
    const cx = this.config.worldWidth / 2;
    const cy = this.config.worldHeight / 2;
    for (let i = 0; i < 100; i++) {
      ZenithalCar.spawn({ x: i * 50, y: i * 80 });
    }
    ZenithalLight.spawn({ x: cx, y: cy });


  }

  update(dtRatio, deltaTime, accumulatedTime, frameNumber) {
    Camera.setZoom(Camera.zoom * (1 - Mouse.wheel * 0.001));

    // --- Drag-and-drop cars ---
    if (Mouse.isButton0Down && this._dragIdx == null) {
      let bestDist = DRAG_PICK_RADIUS_SQ;
      let bestIdx = null;
      for (const idx of ZenithalCar.getAllActive()) {
        const dx = Transform.x[idx] - Mouse.x;
        const dy = Transform.y[idx] - Mouse.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist) { bestDist = d2; bestIdx = idx; }
      }
      this._dragIdx = bestIdx;
    }

    if (this._dragIdx != null) {
      if (Mouse.isButton0Down) {
        const body = GameObject.get(this._dragIdx);
        body.setPosition(Mouse.x, Mouse.y);
        body.setVelocity(0, 0);
        RigidBody.sleeping[this._dragIdx] = 0;
      } else {
        this._dragIdx = null;
      }
    }

    // --- Blood particles on click (only when not dragging) ---
    if (Mouse.isButton0Down && this._dragIdx == null) {
      ParticleEmitter.emitPreset(BLOOD, Mouse.x, Mouse.y, 0);
    }
  }
}
