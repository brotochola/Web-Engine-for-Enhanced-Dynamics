import { lpcCharacterAssets } from './lpcCrowd/lpcCharacters.js';

const { Scene, Camera, Decoration, GameObject, LightEmitter, LpcAnimComponent, MeshRenderer, ShadowCaster, SpriteRenderer, Sun, LAYER_KIND } = WEED;

/**
 * N-532: entities in the air (Transform.z) at the places where a still capture shows what their height does
 * (compareCaptures.mjs; nothing moves):
 * - balls past each edge of the view, their feet on the floor out of it: the sun throws the shadows of two sides in, and a
 *   lamp past the right edge, beyond its ball, throws that one's in. Two characters (.lpc, drawn in layers) twice as far out
 *   and twice as high, since one's own extent reaches farther than a ball's.
 * - one ball over the shadow of a tower: in the air it is in the sun.
 * - one ball that carries a mesh (a ring of its own size): the two stay together.
 *
 * `?z=` px of height (default 320; 0: all on the floor, the picture no change of this may move), `?pitch=` config.camera.pitch
 * (default 47; 90 looks straight down and shows no height), `?backend=webgpu`. `?reuse=1` (N-505): a decoration of the
 * tower's gives its pool slot to one of the mesh ball's that looks the same (the G-buffer's ids tell them apart).
 * `?lighting=0`: unlit.
 */
const P = WEED.params;
function num(key, fallback) {
  const raw = P?.get(key);
  const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const Z = num('z', 320);
const PITCH = num('pitch', 47);
const BACKEND = P?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
const REUSE = num('reuse', 0) === 1;
const LIT = num('lighting', 1) === 1;
export const stressSceneConfig = { requested: { z: Z, pitch: PITCH, backend: BACKEND, reuse: REUSE ? 1 : 0, lighting: LIT ? 1 : 0 } };

const WORLD_W = 2600;
const WORLD_H = 2000;
const CX = WORLD_W / 2;
const CY = WORLD_H / 2;
/** Half the captures' canvas (1280 x 720), at zoom 1. */
const HALF_W = 640;
const HALF_H = 360;
const FLOOR_SCALE_Y = Math.sin((PITCH * Math.PI) / 180);

const TOWER_X = CX - 150;
const TOWER_Y = CY - 40;
const BALL_R = 24;
/** The tick the reused decoration changes hands at: long after both workers drew the first one. */
const REUSE_TICK = 60;

class Ball extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];

  onSpawned() {
    this.setSprite('ball');
    this.setScale(2);
    this.setTint(0x3070ff);
  }
}

/** A ball and a mesh around it, on one entity. */
class RingedBall extends GameObject {
  static components = [SpriteRenderer, ShadowCaster, MeshRenderer];

  onSpawned() {
    this.setSprite('ball');
    this.setScale(2);
    this.setTint(0x3070ff);
    const s = BALL_R + 14;
    this.meshRenderer.tint = 0xff3030;
    this.meshRenderer.setMesh([-s, -s, s, -s, s, s - 8, -s, s - 8, -s, -s + 8, s, -s + 8, s, s, -s, s], [0, 1, 5, 0, 5, 4, 3, 2, 6, 3, 6, 7]);
    this.setLayers(['entities', 'rings']);
  }
}

class Character extends GameObject {
  static components = [LpcAnimComponent, ShadowCaster];

  onSpawned() {
    this.lpcAnimComponent.setAsset('m01', 'walk');
    this.lpcAnimComponent.pause();
    LpcAnimComponent.animationStart[this.index] = 0;
  }
}

class Tower extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];

  onSpawned() {
    this.setSprite('box');
    this.spriteRenderer.anchorY = 1;
    this.shadowCaster.setBox(100, 100, 260, { offsetY: -50 });
  }
}

class Lamp extends GameObject {
  static components = [LightEmitter];

  onSpawned() {
    const light = this.lightEmitter;
    light.radius = 1100;
    light.brightness = 2;
    light.color = 0xffb060;
    light.elevation = 520;
    light.castShadows = 1;
  }
}

/** The reused decoration: the tower's, then at REUSE_TICK the ringed ball's in the slot it left. */
class Recycler extends GameObject {
  static components = [SpriteRenderer];

  onSpawned(config = {}) {
    this.setSprite('box');
    this.setScale(0.1);
    this.owners = config.owners;
    this.ticks = 0;
    this.deco = REUSE ? this.decorate(0) : null;
  }

  decorate(k) {
    return Decoration.spawn({ x: CX + 200, y: CY - 200, texture: 'box', owner: this.owners[k] });
  }

  tick() {
    if (!REUSE || ++this.ticks !== REUSE_TICK) return;
    Decoration.despawn(this.deco);
    this.decorate(1);
  }
}

export class FlyerCaptureScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 0x532,
    camera: { pitch: (PITCH * Math.PI) / 180 }, // ?pitch= is degrees; the config, radians
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: 8, maxEntitiesPerCell: 64 },
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { gravity: { x: 0, y: 0 } },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: 8 },
    renderer: { backend: BACKEND, ySort: true, maxMeshVerts: 256, maxMeshIndices: 512 },
    layers: {
      ground: { kind: LAYER_KIND.COVER, texture: '_white', zIndex: 0 },
      rings: { kind: LAYER_KIND.MESH, zIndex: 3 },
    },
    lighting: {
      enabled: LIT,
      baseAmbient: 0.15,
      shadows: true,
      maxLights: 8,
      maxShadowCastingLights: 4,
      maxShadowsPerLight: 32,
      maxVolumes: 1,
      sun: {
        enabled: true, angle: (3 * Math.PI) / 4, elevation: Math.PI / 4, intensity: 0.6, shadowAlpha: 0.7,
        dayCycle: { enabled: false },
      },
    },
  };

  static assets = {
    textures: { ball: '/demos/img/bola.png', box: '/demos/img/box_100_100.png' },
    LpcCharacters: lpcCharacterAssets(['m01']),
  };

  static entities = [[Ball, 16], [RingedBall, 1], [Character, 2], [Tower, 1], [Lamp, 1], [Recycler, 1]];

  create() {
    Sun.angle = (3 * Math.PI) / 4;
    Sun.elevation = Math.PI / 4;
    // Past the cull's own margin too, a tenth of the view on each side.
    const pastX = 160;
    const pastY = 110;
    for (let i = 0; i < 3; i++) {
      const along = (i - 1) * 300;
      Ball.spawn({ x: CX + along, y: CY - HALF_H - pastY, z: Z });
      Ball.spawn({ x: CX + along, y: CY + HALF_H + pastY, z: Z });
      Ball.spawn({ x: CX - HALF_W - pastX, y: CY + along * 0.7, z: Z });
      Ball.spawn({ x: CX + HALF_W + pastX, y: CY + along * 0.7, z: Z });
    }
    Character.spawn({ x: CX + 250, y: CY - HALF_H - 2 * pastY, z: 2 * Z });
    Character.spawn({ x: CX + HALF_W + 2 * pastY, y: CY - 150, z: 2 * Z });
    const tower = Tower.spawn({ x: TOWER_X, y: TOWER_Y });
    // Over the shadow the tower lays along the sun's direction on the floor, 130 px from its middle.
    const dx = Sun.shadowDirX;
    const dy = Sun.shadowDirY / FLOOR_SCALE_Y;
    const k = 130 / (Math.sqrt(dx * dx + dy * dy) || 1);
    Ball.spawn({ x: TOWER_X + dx * k, y: TOWER_Y - 50 * FLOOR_SCALE_Y + dy * k * FLOOR_SCALE_Y, z: Z });
    const ringed = RingedBall.spawn({ x: CX + 300, y: CY + 120, z: Z / 4 });
    Lamp.spawn({ x: CX + HALF_W + 330, y: CY });
    Recycler.spawn({ x: CX + 200, y: CY - 100, owners: [tower.index, ringed.index] });
    Camera.centerOn(CX, CY);
  }
}
