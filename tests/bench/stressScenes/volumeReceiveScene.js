import WEED from '/src/index.js';

const { Scene, Camera, GameObject, SpriteRenderer, ShadowCaster, Sun, LAYER_KIND } = WEED;

/**
 * DX-VOLRECEIVE: does a sprite standing in a volume's sun shadow (a ShadowCaster's setBox) get darker? One house (a box,
 * drawn as a card at its front so the picture shows where it is) and four people who cast nothing (pure receivers): one in
 * the sun, one deep in the house's shadow, one at the shadow's far end (its foot in, its head where the shadow no longer
 * reaches), one just past the shadow's far edge (its foot in the sun, its body over the shadow on the screen).
 * The people stand where the hour's shadow falls by the volume layer's own projection (Sun.shadowDirX, shadowDirY,
 * shadowLengthRatio: meshUvFill.vert.glsl). The sun's map throws a longer shadow (at 16 h and pitch 47 about 1.2 times
 * the layer's), so there the last two stand a little deeper in it. Nothing moves: for side-by-side captures.
 *
 * `?shadows=map` (default: lighting.shadowsEnabled, the sun's shadow map) or `?shadows=layer` (no shadow maps: the
 * volumeShadows layer). `?hour=` (default 16), `?pitch=` (default 47; 0 leaves config.camera out), `?maps=1` (the
 * people's height and normal maps), `?box=0` (the house casts nothing), `?zoom=` (default 2), `?backend=webgpu`.
 */
const P = WEED.params;
function num(key, fallback) {
  const raw = P?.get(key);
  const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export const SHADOWS = P?.get('shadows') === 'layer' ? 'layer' : 'map';
export const HOUR = num('hour', 16);
export const PITCH = num('pitch', 47);
export const MAPS = P?.get('maps') === '1';
/** `?box=0`: the house casts nothing (the same picture without its shadow, to compare the people with). */
export const BOX = P?.get('box') !== '0';
export const ZOOM = num('zoom', 2);
export const BACKEND = P?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
export const stressSceneConfig = {
  requested: { shadows: SHADOWS, hour: HOUR, pitch: PITCH, maps: MAPS ? 1 : 0, box: BOX ? 1 : 0, zoom: ZOOM, backend: BACKEND },
};

const WORLD_W = 1280;
const WORLD_H = 720;
/** The house's front edge, centred: its box runs HOUSE_D floor px north of it. */
const HOUSE_X = 560;
const HOUSE_Y = 420;
const HOUSE_W = 160;
const HOUSE_D = 80;
const HOUSE_H = 120;
/** config.camera's two scales, as the engine works them out from the pitch (1 and 1 without one). */
const FLOOR_SCALE_Y = PITCH > 0 ? Math.sin((PITCH * Math.PI) / 180) : 1;
const HEIGHT_SCALE_Y = PITCH > 0 ? Math.cos((PITCH * Math.PI) / 180) : 1;

/** The house: a box for the sun, and a card the box's size on the screen (its front and its roof) to show where it is. */
class ReceiveHouse extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];

  onSpawned() {
    this.setSprite('box');
    this.spriteRenderer.anchorX = 0.5;
    this.spriteRenderer.anchorY = 1;
    this.spriteRenderer.scaleX = HOUSE_W / 100;
    this.spriteRenderer.scaleY = (HOUSE_H * HEIGHT_SCALE_Y + HOUSE_D * FLOOR_SCALE_Y) / 100;
    if (BOX) this.shadowCaster.setBox(HOUSE_W, HOUSE_D, HOUSE_H, { offsetY: -HOUSE_D / 2 });
    else this.shadowCaster.clear();
  }
}

/** A person standing still, facing the camera; no ShadowCaster: it only receives. */
class ReceivePerson extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSpritesheet('civil1');
    this.setAnimation('walk_down');
    this.setAnimationSpeed(0);
    this.spriteRenderer.anchorX = 0.5;
    this.spriteRenderer.anchorY = 0.98;
  }
}

export class VolumeReceiveScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 0x5e7,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: 8, maxEntitiesPerCell: 255 },
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { subStepCount: 1, gravity: { x: 0, y: 0 } },
    particle: { maxParticles: 0, decals: false },
    renderer: { backend: BACKEND, ySort: true },
    preRender: { packGpuSprites: 'pixi', sortSprites: 'pixi' },
    ...(PITCH > 0 ? { camera: { pitch: PITCH } } : {}),
    layers: { ground: { kind: LAYER_KIND.COVER, texture: '_white', zIndex: 0 } },
    lighting: {
      enabled: true,
      baseAmbient: 0.2,
      shadowsEnabled: SHADOWS === 'map',
      maxVolumes: 2,
      resolution: 1,
      shadowResolution: 1,
      sun: { enabled: true, startHour: HOUR, shadowAlpha: 0.7, dayCycle: { enabled: false } },
    },
  };

  static assets = {
    textures: { box: '/demos/img/box_100_100.png' },
    spritesheets: {
      civil1: {
        json: '/demos/img/civil1.json',
        png: '/demos/img/civil1.png',
        ...(MAPS ? { heightMap: '/demos/img/civil1_h.png', normalMap: '/demos/img/civil1_n.png' } : {}),
      },
    },
  };

  static entities = [
    [ReceiveHouse, 1],
    [ReceivePerson, 4],
  ];

  create() {
    Sun.setTimeOfDay(HOUR);
    ReceiveHouse.spawn({ x: HOUSE_X, y: HOUSE_Y });
    // The roof's shadow lands HOUSE_H · L · dir from the roof (by default the sun stands behind the houses, so the shadow
    // falls towards the camera: south, east or west). A point of the front edge `along` px from its centre, moved t of the
    // way to where the roof's shadow lands, is in the shadow, which reaches (1 - t) · HOUSE_H up there.
    const len = Sun.shadowLengthRatio;
    const offX = HOUSE_H * len * Sun.shadowDirX;
    const offY = HOUSE_H * len * Sun.shadowDirY;
    const at = (along, t) => [HOUSE_X + along + offX * t, HOUSE_Y + offY * t];
    const [inX, inY] = at(HOUSE_W * 0.25, 0.4);
    const [farX, farY] = at(-HOUSE_W * 0.25, 0.9);
    const [nearX, nearY] = at(HOUSE_W * 0.3, 1);
    // In the sun: beside the house, on the side away from its shadow.
    ReceivePerson.spawn({ x: HOUSE_X - Math.sign(offX || 1) * (HOUSE_W / 2 + 60), y: HOUSE_Y + 20 });
    ReceivePerson.spawn({ x: inX, y: inY }); // deep in the shadow
    ReceivePerson.spawn({ x: farX, y: farY }); // the shadow's far end: its foot in, its head out
    ReceivePerson.spawn({ x: nearX, y: nearY + 12 }); // its foot 12 px past the shadow, its body over it on the screen
    // The zoom first: centerOn centres the view at the zoom it has.
    Camera.setZoom(ZOOM);
    Camera.centerOn(HOUSE_X, HOUSE_Y - 20);
  }
}
