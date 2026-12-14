// N-510: casters held still over their own shadow, to look at the floor right beside a sprite's outline: it should be as
// dark as the shadow it lies in, not a lit rim. From the left: an .lpc character (demos/img/lpc's w01) standing, one
// mid-step, a plain sprite (Predator's civil1), and two .lpc characters lying after a fall. Open casterRim.html, or run it
// with the bench tools; every capture of the same knobs draws the same picture.
//   ?sunAngle=<deg>  where the sun's shadows go (0 east, 90 south; default 135: down-left)
//   ?lamp=1          a lamp instead of the sun
//   ?pitch=<deg>     an oblique camera (47: LPC art's), with pixel depth; default: no camera.pitch, a flat floor
//   ?zoom=<z>        the camera's zoom (default 5)
//   ?lightRes=<f>, ?shadowRes=<f>, ?samples=<n>   lighting.resolution, .shadowResolution, .shadowSamples (the defaults)
//   ?lightEdges=0    lighting.lightEdges off
//   ?nearest=1       renderer.atlasScaleMode 'nearest'
//   ?backend=webgpu  the renderer (default WebGL)
// To read the light in numbers: ?albedo=1 lights every pixel by 1 over a white floor, ?floor=0 leaves the floor out (black),
// ?white=1 the white floor alone.

const { Scene, Camera, Sun, GameObject, LpcAnimComponent, SpriteRenderer, ShadowCaster, LightEmitter, LAYER_KIND } = WEED;

const params = WEED.params;
function num(key, fallback) {
  const raw = params?.get(key);
  return raw === null || raw === undefined || raw === '' || !Number.isFinite(Number(raw)) ? fallback : Number(raw);
}
const LAMP = params?.get('lamp') === '1';
/** ?sunAngle= is degrees; Sun's angles are radians. 35° above the horizon. */
const SUN_ANGLE = (num('sunAngle', 135) * Math.PI) / 180;
const SUN_ELEVATION = 0.61;
const ZOOM = num('zoom', 5);
const PITCH = num('pitch', null);
const ALBEDO = params?.get('albedo') === '1';
const WHITE_FLOOR = ALBEDO || params?.get('white') === '1';
const FLOOR = params?.get('floor') !== '0';
const WORLD_W = 1200;
const WORLD_H = 675;
const MID_X = WORLD_W / 2;
const MID_Y = WORLD_H / 2;

/** The facing (world radians, y down) that draws each direction. */
const FACING_RADIANS = { down: Math.PI * 0.5, left: Math.PI };
/** Where each caster stands (its anchor, from the view's middle), what it plays and the frame (from 1) it stops on. */
const CHARACTERS = [
  { x: -104, y: 32, action: 'idle', direction: 'down', frame: 1 },
  { x: -62, y: 32, action: 'walk', direction: 'left', frame: 3 },
  { x: 34, y: 32, action: 'hurt', direction: 'down', frame: 6 },
  { x: 90, y: 32, action: 'fall_backward', direction: 'left', frame: 99 },
];
const PLAIN_SPRITE = { x: -20, y: 32 };
const LAMP_PLACE = { x: 0, y: -50 };

/** Plays its action once and holds the frame asked for (the last one when the action is shorter). */
class RimCharacter extends GameObject {
  static components = [LpcAnimComponent, ShadowCaster];

  holdFrame = 1;
  lastFrame = 0;
  stillFor = 0;

  onSpawned({ action, direction, frame }) {
    this.shadowCaster.setSprite({ heightScale: 1 });
    this.lpcAnimComponent.setAsset('character', action);
    this.lpcAnimComponent.facing = FACING_RADIANS[direction];
    this.lpcAnimComponent.play(action, false);
    this.holdFrame = frame;
    this.lastFrame = 0;
    this.stillFor = 0;
  }

  tick() {
    if (this.holdFrame === 0) return;
    const frame = this.lpcAnimComponent.currentFrame;
    // An action played once stays on its last frame by itself: a second without a new frame is its end.
    this.stillFor = frame === this.lastFrame ? this.stillFor + 1 : 0;
    this.lastFrame = frame;
    if (frame >= this.holdFrame || this.stillFor > 60) {
      this.lpcAnimComponent.pause();
      this.holdFrame = 0;
    }
  }
}

/** A sprite of one picture, standing. */
class RimSprite extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];

  onSpawned() {
    this.setSpritesheet('civil1');
    this.setAnimation('walk_down');
    this.setAnimationSpeed(0);
    this.setAnchor(0.5, 0.98);
    this.shadowCaster.setSprite({ heightScale: 1 });
  }
}

class RimLamp extends GameObject {
  static components = [LightEmitter];

  onSpawned() {
    const light = this.lightEmitter;
    light.radius = 260;
    light.color = 0xffd08a;
    light.brightness = 14;
    light.elevation = 70;
    light.castShadows = 1;
  }
}

export class CasterRimScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    physics: { gravity: { x: 0, y: 0 } },
    particle: { maxParticlesPerThread: 0, decals: false },
    ...(PITCH === null ? {} : { camera: { pitch: (PITCH * Math.PI) / 180 } }), // ?pitch= is degrees; the config, radians
    renderer: {
      ySort: true,
      backend: params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl',
      ...(params?.get('nearest') === '1' ? { atlasScaleMode: 'nearest' } : {}),
    },
    layers: FLOOR
      ? { ground: { kind: LAYER_KIND.TILING, texture: WHITE_FLOOR ? '_white' : 'pasto', tileScale: 1, parallax: 1, zIndex: 0 } }
      : {},
    lighting: {
      enabled: true,
      baseAmbient: ALBEDO ? 1 : 0.12,
      shadows: true,
      maxLights: 16,
      maxShadowCastingLights: 8,
      maxShadowsPerLight: 64,
      resolution: num('lightRes', 0.25),
      shadowResolution: num('shadowRes', 0.5),
      shadowSamples: num('samples', 5),
      lightEdges: params?.get('lightEdges') !== '0',
      sun: {
        enabled: !LAMP, angle: SUN_ANGLE, elevation: SUN_ELEVATION, intensity: 0.6, color: 0xfff4e0,
        shadowAlpha: 0.8, dayCycle: { enabled: false },
      },
    },
  };

  static assets = {
    LpcCharacters: { character: { url: params?.get('lpc') || '/demos/img/lpc/w01.lpc' } },
    spritesheets: { civil1: { json: '/demos/img/civil1.json', png: '/demos/img/civil1.png' } },
    textures: { pasto: '/demos/lightBenchScene/assets/pasto.png' },
  };

  static entities = [[RimCharacter, CHARACTERS.length], [RimSprite, 1], [RimLamp, 1]];

  create() {
    if (!LAMP) {
      Sun.angle = SUN_ANGLE;
      Sun.elevation = SUN_ELEVATION;
    }
    for (const { x, y, ...pose } of CHARACTERS) RimCharacter.spawn({ x: MID_X + x, y: MID_Y + y, ...pose });
    RimSprite.spawn({ x: MID_X + PLAIN_SPRITE.x, y: MID_Y + PLAIN_SPRITE.y });
    if (LAMP) RimLamp.spawn({ x: MID_X + LAMP_PLACE.x, y: MID_Y + LAMP_PLACE.y });
    Camera.setZoom(ZOOM);
    Camera.centerOn(MID_X, MID_Y);
  }
}
