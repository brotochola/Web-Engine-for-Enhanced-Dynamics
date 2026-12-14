// One .lpc character (demos/img/lpc's w01) dying, under lpcCrowdScene's `?lit=1` light (the same low sun, a warm lamp, the grass floor), to
// look at a lying character's shadow up close. The character stands a moment, plays a death, stays on the floor, then
// the next death; every death in the four directions, in turn. Open tests/bench/stressScenes/lpcDeath.html.
//   ?action=<name>  only that death (hurt, fall_forward, fall_backward, die_shot_gut, die_shot_knockback, die_shot_spin)
//   ?dir=<name>     only that direction (down, left, up, right)
//   ?rate=<r>       the deaths' playback rate (default 1; 0.25 to watch the fall slowly)
//   ?lamp=0         the sun alone (no lamp)
//   ?sun=0          the lamp alone (no sun)
//   ?sunAngle=<deg> where the sun's shadows go (degrees: 0 east, 90 south, the default 135 south-west, down-left)
//   ?zoom=<z>       the camera's zoom (default 4)
//   ?backend=webgpu the renderer (default WebGL)
//   ?hold=<n>       the death stops on its n-th frame (1-based) and stays there, no next death (pictures of one pose;
//                   ?action=idle&hold=1 stands)
//   ?lpc=<url>      the character's .lpc file (default demos/img/lpc/w01.lpc, the tests' fixture; another export, to
//                   compare)
//   ?row=<n>        n more characters standing behind the first, one after another on the lamp's ray through it, each
//                   in the lamp shadow of the one before (which should reach their legs and torso, never their heads)
//   ?rowGap=<px>    the floor px between two of the row (default 14)
//   ?depth=1        pixel depth on (renderer.pixelDepth; it needs a sheet with maps: the light bench's table, off to the
//                   right), so the characters' pixels sort by the depth test as well as by the painter
//   ?prop=1         a lamp post (LPC Blast's tallLight, no light of its own) to the character's left, casting
//   ?propAnchorY=<a> its sprite's anchorY (default 1: its foot on the picture's bottom; LPC Blast's posts take 0.9)
//   ?propShadowX=<f>, ?propShadowY=<f>  its shadowCaster.setSprite({ anchorX, anchorY }) without a frame: how far its
//                   shadow's foot moves from its anchor, in fractions of the picture
//   ?before=<n>     n small squares along the top of the view, drawn before the character in the entities' batch: they
//                   move its layers' instance numbers (pixel depth breaks a tie by an instance's low 7 bits, the painter
//                   step), e.g. ?before=126 puts a four-layer pose across 128
import { Table } from './depthSort/depthSortEntities.js';
import { benchSheets } from './light3d/benchSheets.js';

const { Scene, Camera, Sun, GameObject, LpcAnimComponent, SpriteRenderer, ShadowCaster, LightEmitter, LAYER_KIND } = WEED;

const params = WEED.params;
/** Every death the sheet has (its actions that end on the floor), in the order they play. */
const DEATHS = ['hurt', 'fall_forward', 'fall_backward', 'die_shot_gut', 'die_shot_knockback', 'die_shot_spin'];
const DIRECTIONS = ['down', 'left', 'up', 'right'];
/** The facing (world radians, y down) that draws each direction. */
const FACING_RADIANS = { right: 0, down: Math.PI * 0.5, left: Math.PI, up: Math.PI * 1.5 };
const ONLY_ACTION = params?.get('action');
const ONLY_DIRECTION = params?.get('dir');
const ACTIONS = ONLY_ACTION ? [ONLY_ACTION] : DEATHS;
const FACINGS = ONLY_DIRECTION ? [ONLY_DIRECTION] : DIRECTIONS;
const RATE = Number(params?.get('rate') ?? 1) || 1;
const LAMP = params?.get('lamp') !== '0';
const SUN = params?.get('sun') !== '0';
const ZOOM = Number(params?.get('zoom') ?? 4) || 4;
const BACKEND = params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
const HOLD = Math.max(0, Math.floor(Number(params?.get('hold') ?? 0) || 0));
const LPC_URL = params?.get('lpc') || '/demos/img/lpc/w01.lpc';
const ROW = Math.min(Math.max(0, Math.floor(Number(params?.get('row') ?? 0) || 0)), 8);
const ROW_GAP = Number(params?.get('rowGap') ?? 14) || 14;
const DEPTH = params?.get('depth') === '1';
const PROP = params?.get('prop') === '1';
const PROP_ANCHOR_Y = Number(params?.get('propAnchorY') ?? 1);
const PROP_SHADOW_X = Number(params?.get('propShadowX') ?? 0) || 0;
const PROP_SHADOW_Y = Number(params?.get('propShadowY') ?? 0) || 0;
const BEFORE = Math.min(Math.max(0, Math.floor(Number(params?.get('before') ?? 0) || 0)), 1024);

/** lpcCrowdScene's `?lit=1` light: the sun's direction (degrees: 0 east, 90 south) and elevation, and its lamps'. */
/** ?sunAngle= is degrees; Sun's angles are radians. 0.49 above the horizon (28°). */
const SUN_ANGLE = (Number(params?.get('sunAngle') ?? 135) * Math.PI) / 180;
const SUN_ELEVATION = 0.49;
const LAMP_ELEVATION = 110;
const LAMP_RADIUS = 200;
/** Brighter than lpcCrowdScene's (2): alone (?sun=0) under the ambient, that lamp left the character and its shadow dark. */
const LAMP_BRIGHTNESS = 12;

const WORLD_W = 1200;
const WORLD_H = 675;
/** Where the character stands (its feet). */
const STAND_X = WORLD_W / 2;
const STAND_Y = WORLD_H / 2 + 20;

/** One step of the show, in frames at 60 fps: standing, then the death and the time on the floor. */
const STAND_FRAMES = 60;
const STEP_FRAMES = Math.round(STAND_FRAMES + 180 / Math.min(RATE, 1));

/** The character: stands, dies, lies, and goes on to the next death. */
class DyingCharacter extends GameObject {
  static components = [LpcAnimComponent, ShadowCaster];

  /** Frames since this step began. */
  clock = 0;
  /** Which (death, direction) is playing: deaths outer, directions inner. */
  step = 0;
  /** Whether this step's death has started. */
  dying = false;
  /** Whether ?hold's frame is on screen: the show stops there. */
  held = false;

  onSpawned() {
    // As lpcCrowdScene's characters cast: the root's own silhouette (a character of layers has no height map to cast:
    // setHeightMap throws on one, N-487).
    this.shadowCaster.setSprite({ heightScale: 1 });
    this.lpcAnimComponent.setAsset('character', 'idle');
    this.startStep();
  }

  /** Stand facing this step's direction; the death starts after STAND_FRAMES. */
  startStep() {
    this.clock = 0;
    this.dying = false;
    this.lpcAnimComponent.playbackRate = 1;
    this.lpcAnimComponent.facing = FACING_RADIANS[this.facing()];
    this.lpcAnimComponent.play('idle', true);
    console.log(`lpcDeathScene: ${this.action()} facing ${this.facing()} (${this.step % (ACTIONS.length * FACINGS.length) + 1} of ${ACTIONS.length * FACINGS.length})`);
  }

  action() {
    return ACTIONS[Math.floor(this.step / FACINGS.length) % ACTIONS.length];
  }

  facing() {
    return FACINGS[this.step % FACINGS.length];
  }

  tick(dtRatio) {
    if (this.held) return;
    this.clock += dtRatio;
    if (!this.dying && this.clock >= STAND_FRAMES) {
      this.dying = true;
      // Played once: the death ends on its last frame, the body on the floor, until the next step.
      this.lpcAnimComponent.playbackRate = RATE;
      this.lpcAnimComponent.play(this.action(), false);
    }
    if (this.dying && HOLD > 0 && this.lpcAnimComponent.currentFrame >= HOLD) {
      // ?hold: the frame from now on (every frame of a death lasts several ticks, so this is the one asked for).
      this.lpcAnimComponent.pause();
      this.held = true;
      console.log(`lpcDeathScene: holding ${this.action()} facing ${this.facing()} on frame ${this.lpcAnimComponent.currentFrame}`);
      return;
    }
    if (this.clock >= STEP_FRAMES) {
      this.step++;
      this.startStep();
    }
  }
}

/** ?row: a character that only stands, facing the camera, still on idle's first frame (two captures draw the same), casting
 * as the first one does. */
class StandingCharacter extends GameObject {
  static components = [LpcAnimComponent, ShadowCaster];

  onSpawned() {
    this.shadowCaster.setSprite({ heightScale: 1 });
    this.lpcAnimComponent.setAsset('character', 'idle');
    this.lpcAnimComponent.pause();
  }
}

/** ?prop: a lamp post that only casts (LPC Blast's picture), its anchor and its shadow's foot from the knobs. */
class Post extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];

  onSpawned() {
    this.setSprite('tallLight');
    this.setAnchor(0.5, PROP_ANCHOR_Y);
    if (PROP_SHADOW_X !== 0 || PROP_SHADOW_Y !== 0) this.shadowCaster.setSprite({ anchorX: PROP_SHADOW_X, anchorY: PROP_SHADOW_Y });
  }
}

/** ?before: a 2 px square of the grass, above the character (sorted before it), only to come first in the batch. */
class Filler extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('pasto');
    this.setScale(2 / 128, 2 / 128);
  }
}

/** lpcCrowdScene's lamp, brighter: warm, casting shadows. */
class Lamp extends GameObject {
  static components = [LightEmitter];

  onSpawned() {
    const light = this.lightEmitter;
    light.radius = LAMP_RADIUS;
    light.color = 0xffd08a;
    light.brightness = LAMP_BRIGHTNESS;
    light.elevation = LAMP_ELEVATION;
    light.castShadows = 1;
  }
}

export class LpcDeathScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    physics: { gravity: { x: 0, y: 0 } },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { ySort: true, backend: BACKEND, ...(DEPTH ? { pixelDepth: true } : {}) },
    layers: { ground: { kind: LAYER_KIND.TILING, texture: 'pasto', tileScale: 1, parallax: 1, zIndex: 0 } },
    lighting: {
      enabled: true,
      baseAmbient: 0.12,
      shadows: true,
      maxLights: 16,
      maxShadowCastingLights: 8,
      maxShadowsPerLight: 64,
      sun: {
        enabled: SUN, angle: SUN_ANGLE, elevation: SUN_ELEVATION, intensity: 0.45, color: 0xfff4e0,
        shadowAlpha: 0.75, dayCycle: { enabled: false },
      },
    },
  };

  static assets = {
    LpcCharacters: { character: { url: LPC_URL } },
    textures: { pasto: '/demos/lightBenchScene/assets/pasto.png', ...(PROP ? { tallLight: '/demos/img/tallLight.png' } : {}) },
    ...(DEPTH ? { spritesheets: benchSheets(['mesa']) } : {}),
  };

  static entities = [
    [DyingCharacter, 1], [StandingCharacter, Math.max(ROW, 1)], [Lamp, 1], ...(DEPTH ? [[Table, 1]] : []), ...(PROP ? [[Post, 1]] : []),
    ...(BEFORE > 0 ? [[Filler, BEFORE]] : []),
  ];

  create() {
    if (SUN) {
      Sun.angle = SUN_ANGLE;
      Sun.elevation = SUN_ELEVATION;
    }
    DyingCharacter.spawn({ x: STAND_X, y: STAND_Y });
    // Up and to the left of the character, so its lamp shadow falls the other way from the sun's.
    const lampX = STAND_X - 70;
    const lampY = STAND_Y - 50;
    if (LAMP) Lamp.spawn({ x: lampX, y: lampY });
    // ?row: the others go on along the lamp's ray through the first one's feet, away from the lamp.
    const rayX = STAND_X - lampX;
    const rayY = STAND_Y - lampY;
    const rayLength = Math.sqrt(rayX * rayX + rayY * rayY);
    for (let k = 1; k <= ROW; k++) {
      StandingCharacter.spawn({
        x: STAND_X + (rayX / rayLength) * ROW_GAP * k,
        y: STAND_Y + (rayY / rayLength) * ROW_GAP * k,
      });
    }
    // ?depth=1: the sheet with maps pixel depth needs, out of the way.
    if (DEPTH) Table.spawn({ x: STAND_X + 160, y: STAND_Y - 40, scale: 0.5 });
    if (PROP) Post.spawn({ x: STAND_X - 50, y: STAND_Y + 10 });
    // ?before: along the view's top edge (at zoom 4 it is 180 world px high), clear of the character.
    for (let k = 0; k < BEFORE; k++) Filler.spawn({ x: STAND_X - 150 + (300 * k) / BEFORE, y: STAND_Y - 100 });
    Camera.centerOn(STAND_X, STAND_Y - 16);
    Camera.setZoom(ZOOM);
    Camera.centerOn(STAND_X, STAND_Y - 16);
  }
}
