
const { Scene, Camera, GameObject, SpriteRenderer, ShadowCaster, Sun, LAYER_KIND } = WEED;

/**
 * DX-VOLRECEIVE: does a sprite standing in a volume's sun shadow (a ShadowCaster's setBox) get darker? One house (a box,
 * drawn as a card at its front so the picture shows where it is) and four people who cast nothing (pure receivers): one in
 * the sun, one deep in the house's shadow, one at the shadow's far end (its foot in, its head where the shadow no longer
 * reaches), one just past the shadow's far edge (its foot in the sun, its body over the shadow on the screen).
 * The people stand where the hour's shadow falls in the sun's map (roofLanding). Nothing moves: for side-by-side
 * captures.
 *
 * `?shadows=map` (default: lighting.shadows, the sun's shadow map) or `?shadows=layer` (no shadow maps: the
 * volumeShadows layer). `?hour=` (default 16), `?maxElevation=` (lighting.sun.maxElevation, default 90: at 90 the noon
 * shadow is the house's footprint, under its card; 70 casts one), `?pitch=` (default 47; 0 leaves config.camera out),
 * `?maps=1` (the people's height and normal maps), `?box=0` (the house casts nothing), `?zoom=` (default 2),
 * `?backend=webgpu`. DX-WORLD3D 1g: `?lift=` px of height (default 0), the house's Transform.z: its card drawn that
 * high, its box cast from there (the people still stand where the shadow on the floor falls at 0).
 */
const P = WEED.params;
function num(key, fallback) {
  const raw = P?.get(key);
  const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export const SHADOWS = P?.get('shadows') === 'layer' ? 'layer' : 'map';
export const HOUR = num('hour', 16);
export const MAX_ELEVATION = num('maxElevation', 90);
export const PITCH = num('pitch', 47);
export const MAPS = P?.get('maps') === '1';
/** `?box=0`: the house casts nothing (the same picture without its shadow, to compare the people with). */
export const BOX = P?.get('box') !== '0';
export const ZOOM = num('zoom', 2);
export const BACKEND = P?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
export const LIFT = num('lift', 0);
export const stressSceneConfig = {
  requested: { shadows: SHADOWS, hour: HOUR, maxElevation: MAX_ELEVATION, pitch: PITCH, maps: MAPS ? 1 : 0, box: BOX ? 1 : 0, zoom: ZOOM, backend: BACKEND, lift: LIFT },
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

/**
 * Where the sun's map lands the roof, from its foot on the screen (sunShadowMap.js sunMapTerms, worked out here from the
 * Sun's public values so that any revision runs this scene): HOUSE_H screen px are HOUSE_H / heightScaleY px of height,
 * carried along the shadows' direction on the floor by the sun's real elevation, no further than shadowMaxLengthRatio a
 * px of height, the floor's y drawn floorScaleY tall.
 */
function roofLanding() {
  const e = Sun.elevation;
  const dirX = Sun.shadowDirX;
  const dirY = Sun.shadowDirY / FLOOR_SCALE_Y;
  const across = Math.sqrt(dirX * dirX + dirY * dirY) || 1;
  const sinE = Math.max(Math.sin(e), 0.05);
  const along = Math.min(Math.cos(e) / sinE, Sun.shadowMaxLengthRatio) * (HOUSE_H / HEIGHT_SCALE_Y);
  return [(dirX / across) * along, (dirY / across) * along * FLOOR_SCALE_Y];
}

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
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { backend: BACKEND, ySort: true },
    preRender: { packGpuSprites: 'pixi', sortSprites: 'pixi' },
    ...(PITCH > 0 ? { camera: { pitch: (PITCH * Math.PI) / 180 } } : {}), // ?pitch= is degrees; the config, radians
    layers: { ground: { kind: LAYER_KIND.COVER, texture: '_white', zIndex: 0 } },
    lighting: {
      enabled: true,
      baseAmbient: 0.2,
      shadows: SHADOWS === 'map',
      maxVolumes: 2,
      resolution: 1,
      shadowResolution: 1,
      // ?maxElevation= is degrees; the config takes radians.
      sun: {
        enabled: true, startHour: HOUR, maxElevation: (MAX_ELEVATION * Math.PI) / 180, shadowAlpha: 0.7,
        dayCycle: { enabled: false },
      },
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
    ReceiveHouse.spawn({ x: HOUSE_X, y: HOUSE_Y, ...(LIFT !== 0 ? { z: LIFT } : {}) });
    // Where the roof's shadow lands (by default the sun stands behind the houses, so the shadow falls towards the camera:
    // south, east or west). A point of the front edge `along` px from its centre, moved t of the way there, is in the
    // shadow, which reaches (1 - t) · HOUSE_H up there.
    const [offX, offY] = roofLanding();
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
