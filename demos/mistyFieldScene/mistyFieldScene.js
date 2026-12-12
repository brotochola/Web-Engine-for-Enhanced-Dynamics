// mistyFieldScene.js – a field before the sun comes up: people walking through mist that hides their feet, cows, camp
// fires, lanterns, fireflies, and grass everywhere. All that floats is GPU particles, each one sorted among the people,
// the trees and the grass by its place on the floor (mist.js).
//
//   Space                the sun comes up (again: it stops), and the mist lifts
//   WASD, arrows, wheel  move and zoom the camera
//   ?people=<n>          how many walk (default 400, at most 4000)
//   ?mist=<n>            puffs in the carpet of mist (default 24 000); ?mist=0 takes all the mist away
//   ?grass=<n>           tufts of grass (default 60 000)
//   ?hour=<h>            the hour of the day (default 4.8)
//   ?zoom=<n>            the camera's zoom (default 2)
//   ?backend=webgpu      the renderer's backend (default webgl)
//
// Who does what: createNewGame() places everything. On the logic worker, the Weather lays the mist and keeps it coming, and each
// Walker walks, breathes and stirs the mist at its feet. The grass is decorations: no entity, no tick.
import WEED from '/src/index.js';
import { allActionsBut } from '../img/lpc/fileActions.js';
import { FieldThing, FieldTree, fieldAssets, layStoneRing, sowGrass } from './fieldThings.js';
import { breathe, driftMist, feedFire, layMistCarpet, lightFireflies, mistLayers, mistTextures, stirMist } from './mist.js';

const { Scene, GameObject, Component, LpcAnimComponent, ShadowCaster, LightEmitter } = WEED;
const { Camera, Keyboard, Layer, Sun, seededRandom, LAYER_KIND } = WEED;

const numberParam = (name, fallback, min, max) => {
  const value = parseFloat(WEED.params?.get(name) ?? '');
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
};

const PEOPLE = Math.round(numberParam('people', 400, 0, 4000));
const MIST_PUFFS = Math.round(numberParam('mist', 24000, 0, 2 ** 20));
const GRASS_TUFTS = Math.round(numberParam('grass', 60000, 0, 300000));
const START_HOUR = numberParam('hour', 4.8, 0, 24);
const ZOOM = numberParam('zoom', 2, 0.25, 4);
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';

const WORLD_WIDTH = 4200;
const WORLD_HEIGHT = 2800;
/** Where people walk: the buildings and most trees are round it. */
const MEADOW = { left: 350, right: WORLD_WIDTH - 350, top: 620, bottom: WORLD_HEIGHT - 250 };

const CHARACTERS = ['m01', 'w01', 'm02', 'w02', 'm03', 'w03', 'm04', 'w04', 'm05', 'w05', 'm06', 'w06'];
const ACTIONS = ['walk', 'idle'];
/** One person in this many carries a lantern. */
const PEOPLE_PER_LANTERN = 25;
const LANTERNS = Math.ceil(PEOPLE / PEOPLE_PER_LANTERN);
const TREES = 70;
const COWS = 45;
/** The share of the grass that reaches the waist. */
const TALL_GRASS_SHARE = 0.05;
const FIRES = [[1150, 1150], [2050, 1500], [2900, 1050], [1500, 2150], [3150, 2050]];
/** The buildings, along the back of the field, and two rows of fence with a gap to walk through. */
const BUILDINGS = [
  { thing: 'granero', x: 820, y: 560 }, { thing: 'gallinero', x: 1250, y: 520 }, { thing: 'aljibe', x: 1560, y: 560 },
  { thing: 'granero', x: 3300, y: 520 },
];
const FENCE_LENGTH = 222;
const FENCE_ROWS = [820, 1780];
const TOWARDS_CAMERA = Math.PI / 2;

const between = (min, max) => min + Math.random() * (max - min);

/** A person's walk: in a component, since it is shared memory every thread sees. */
export class WalkerState extends Component {
  static ARRAY_SCHEMA = {
    vx: Float32Array, // px a frame; 0 standing
    vy: Float32Array,
    heading: Float32Array, // radians: where it looks
    untilChangeMs: Float32Array, // the time left before it walks elsewhere, or stops
    untilBreathMs: Float32Array,
    untilStepMs: Float32Array,
  };
}

/** Somebody who walks about, stops for a moment and walks on. */
export class Walker extends GameObject {
  static components = [LpcAnimComponent, ShadowCaster, WalkerState];

  onSpawned({ character = 0 } = {}) {
    this.lpcAnimComponent.setAsset(CHARACTERS[character % CHARACTERS.length], 'idle', { playbackRate: between(0.85, 1.1) });
    // The bottom rows of the boots lie on the floor, so the shadow starts under both feet (N-492).
    this.shadowCaster.footLength = 3;
    const i = this.index;
    WalkerState.untilBreathMs[i] = between(0, 3000);
    WalkerState.untilStepMs[i] = between(0, 400);
    this.changeMind(i);
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    this.walk(i, dtRatio);

    WalkerState.untilChangeMs[i] -= deltaTimeMs;
    if (WalkerState.untilChangeMs[i] <= 0) this.changeMind(i);

    if (MIST_PUFFS === 0) return;
    WalkerState.untilBreathMs[i] -= deltaTimeMs;
    if (WalkerState.untilBreathMs[i] <= 0) {
      WalkerState.untilBreathMs[i] = between(2200, 3800);
      const heading = WalkerState.heading[i];
      breathe(this.x + Math.cos(heading) * 6, this.y + 1, 30, heading);
    }
    WalkerState.untilStepMs[i] -= deltaTimeMs;
    if (WalkerState.untilStepMs[i] <= 0) {
      WalkerState.untilStepMs[i] = between(320, 480);
      if (WalkerState.vx[i] !== 0) stirMist(this.x, this.y);
    }
  }

  walk(i, dtRatio) {
    const vx = WalkerState.vx[i];
    const vy = WalkerState.vy[i];
    if (vx === 0 && vy === 0) return;
    const x = this.x + vx * dtRatio;
    const y = this.y + vy * dtRatio;
    this.x = x;
    this.y = y;
    const leaving = (x < MEADOW.left && vx < 0) || (x > MEADOW.right && vx > 0) ||
      (y < MEADOW.top && vy < 0) || (y > MEADOW.bottom && vy > 0);
    // At the edge of the meadow it turns towards the middle.
    if (leaving) this.goTowards(i, Math.atan2(WORLD_HEIGHT / 2 - y, WORLD_WIDTH / 2 - x));
  }

  changeMind(i) {
    if (Math.random() < 0.3) this.stop(i);
    else this.goTowards(i, between(-Math.PI, Math.PI));
  }

  goTowards(i, heading) {
    const speed = between(0.45, 0.8);
    WalkerState.vx[i] = Math.cos(heading) * speed;
    WalkerState.vy[i] = Math.sin(heading) * speed;
    WalkerState.heading[i] = heading;
    WalkerState.untilChangeMs[i] = between(5000, 16000);
    this.lpcAnimComponent.facing = heading;
    this.lpcAnimComponent.play('walk', true);
  }

  stop(i) {
    WalkerState.vx[i] = 0;
    WalkerState.vy[i] = 0;
    WalkerState.untilChangeMs[i] = between(2000, 7000);
    this.lpcAnimComponent.play('idle', true);
  }
}

/** A walker with a lantern, that lights the mist round it. */
export class LanternWalker extends Walker {
  static components = [...Walker.components, LightEmitter];

  onSpawned(config) {
    super.onSpawned(config);
    const light = this.lightEmitter;
    light.color = 0xffb45a;
    light.radius = 150;
    light.brightness = 1.1;
    light.elevation = 24;
    light.glow = 0.5;
    light.glowOffsetY = -22;
    light.castShadows = 0;
  }
}

/** A cow: it stands there and breathes. */
export class Cow extends FieldThing {
  onSpawned({ facing = 0 } = {}) {
    super.onSpawned({ thing: 'vaca', facing });
    this.headX = this.x + Math.cos(facing) * 40;
    this.headY = this.y + Math.sin(facing) * 30;
    this.facing = facing;
    this.untilBreathMs = between(0, 4000);
  }

  tick(dtRatio, deltaTimeMs) {
    this.untilBreathMs -= deltaTimeMs;
    if (this.untilBreathMs > 0 || MIST_PUFFS === 0) return;
    this.untilBreathMs = between(2600, 5200);
    breathe(this.headX, this.headY + 2, 28, this.facing);
  }
}

/** A camp fire: its flames and smoke (mist.js) and a light that flickers. Its stones are decorations (layStoneRing). */
export class CampFire extends GameObject {
  static components = [LightEmitter];

  onSpawned() {
    const light = this.lightEmitter;
    light.color = 0xff8a3c;
    light.radius = 380;
    light.elevation = 20;
    light.glow = 0.35;
    light.castShadows = 1;
    this.untilFeedMs = 0;
    this.ageMs = between(0, 10000);
  }

  tick(dtRatio, deltaTimeMs) {
    this.ageMs += deltaTimeMs;
    this.lightEmitter.brightness = 1.6 + 0.2 * Math.sin(this.ageMs * 0.011) + 0.1 * Math.sin(this.ageMs * 0.027);
    this.untilFeedMs -= deltaTimeMs;
    if (this.untilFeedMs > 0) return;
    this.untilFeedMs += 90;
    feedFire(this.x, this.y);
  }
}

/** Lays the carpet of mist once, and keeps the banks and the fireflies coming. */
export class Weather extends GameObject {
  static components = [];

  onSpawned() {
    if (MIST_PUFFS > 0) layMistCarpet(seededRandom(5), MIST_PUFFS, WORLD_WIDTH, WORLD_HEIGHT);
    this.untilNextMs = 0;
  }

  tick(dtRatio, deltaTimeMs) {
    this.untilNextMs -= deltaTimeMs;
    if (this.untilNextMs > 0) return;
    this.untilNextMs += 100;
    if (MIST_PUFFS > 0) driftMist(5, WORLD_WIDTH, WORLD_HEIGHT);
    if (Sun.nightFactor > 0.3) lightFireflies(8, WORLD_WIDTH, WORLD_HEIGHT);
  }
}

export class MistyFieldScene extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    seed: 21, // the same field every time
    physics: { enabled: false },
    renderer: { ySort: true, backend: BACKEND },
    particle: { maxParticles: 0, decals: false },
    decoration: { maxDecorations: GRASS_TUFTS + FIRES.length * 9 }, // and the fires' stones
    layers: {
      floor: { kind: LAYER_KIND.TILING, texture: 'fieldFloor', tileScale: 1, parallax: 1, zIndex: 0 },
      ...mistLayers(MIST_PUFFS),
    },
    lighting: {
      enabled: true,
      baseAmbient: 0.05,
      shadows: true,
      maxShadowCastingLights: FIRES.length,
      sun: {
        enabled: true,
        maxElevation: 65,
        shadowAlpha: 0.6,
        dayCycle: { enabled: false, dayDurationMinutes: 6 }, // Space starts it: an hour in 15 seconds
        // The blue light before dawn.
        night: { intensity: 0.5, color: 0x86a0f0, from: 0.6, to: 0.2 },
        colors: [
          { hour: 0, color: 0x1a2440 },
          { hour: 4.8, color: 0x3c5290 },
          { hour: 5.6, color: 0x8a7a9c },
          { hour: 6.4, color: 0xff9a60 },
          { hour: 8, color: 0xffe6c4 },
          { hour: 12, color: 0xffffff },
          { hour: 18, color: 0xff9a55 },
          { hour: 20.5, color: 0x3a4a78 },
          { hour: 24, color: 0x1a2440 },
        ],
      },
    },
  };

  static entities = [
    [Weather, 1],
    [FieldThing, BUILDINGS.length + FENCE_ROWS.length * Math.ceil(WORLD_WIDTH / FENCE_LENGTH)],
    [Walker, PEOPLE],
    [LanternWalker, LANTERNS],
    [Cow, COWS],
    [FieldTree, TREES],
    [CampFire, FIRES.length],
  ];

  static assets = {
    textures: { ...fieldAssets.textures, ...mistTextures },
    spritesheets: fieldAssets.spritesheets,
    LpcCharacters: Object.fromEntries(CHARACTERS.map((name) => [
      name,
      { url: `/demos/img/lpc/${name}.lpc`, excludedActions: allActionsBut(ACTIONS) },
    ])),
  };

  _rising = false;
  _mistAlpha = -1;

  create() {
    Sun.setTimeOfDay(START_HOUR); // sun.startHour sets it only where the clock runs from the start
    Camera.setZoom(ZOOM);
    Camera.centerOn(FIRES[1][0], FIRES[1][1]);
    Camera.setFree(true, { panSpeed: 10 });
  }

  createNewGame() {
    Weather.spawn();
    for (const [x, y] of FIRES) {
      CampFire.spawn({ x, y });
      layStoneRing(this.rng, x, y);
    }
    for (const { thing, x, y } of BUILDINGS) FieldThing.spawn({ x, y, thing, facing: TOWARDS_CAMERA });
    this.putUpFences();
    for (let i = 0; i < TREES; i++) {
      FieldTree.spawn({ ...this.atTheEdges(i), kind: this.rng() < 0.7 ? 0 : 1, scale: 0.9 + this.rng() * 0.6 });
    }
    for (let i = 0; i < COWS; i++) Cow.spawn({ ...this.inTheMeadow(), facing: this.rng() * Math.PI * 2 });
    for (let i = 0; i < PEOPLE; i++) {
      const Person = i % PEOPLE_PER_LANTERN === 0 ? LanternWalker : Walker;
      Person.spawn({ ...this.inTheMeadow(), character: i });
    }
    sowGrass(this.rng, GRASS_TUFTS, WORLD_WIDTH, WORLD_HEIGHT, TALL_GRASS_SHARE);
  }

  /** Rows of fence across the field, some pieces missing. */
  putUpFences() {
    for (const y of FENCE_ROWS) {
      for (let x = FENCE_LENGTH / 2; x < WORLD_WIDTH; x += FENCE_LENGTH) {
        if (this.rng() < 0.35) continue;
        FieldThing.spawn({ x, y, thing: 'cerca', facing: TOWARDS_CAMERA });
      }
    }
  }

  inTheMeadow() {
    return {
      x: MEADOW.left + this.rng() * (MEADOW.right - MEADOW.left),
      y: MEADOW.top + this.rng() * (MEADOW.bottom - MEADOW.top),
    };
  }

  /** Most trees stand round the meadow, one in five in it. */
  atTheEdges(i) {
    if (i % 5 === 0) return this.inTheMeadow();
    const alongTheBack = this.rng() < 0.5;
    if (alongTheBack) return { x: this.rng() * WORLD_WIDTH, y: 120 + this.rng() * 260 };
    const left = this.rng() * MEADOW.left;
    return { x: this.rng() < 0.5 ? left : WORLD_WIDTH - left, y: MEADOW.top + this.rng() * (WORLD_HEIGHT - MEADOW.top) };
  }

  update() {
    if (Keyboard.isPressed(' ')) {
      this._rising = !this._rising;
      this.config.lighting.sun.dayCycle.enabled = this._rising;
    }
    this.liftMist();
  }

  /** The mist thins out from 7 to 9 in the morning. Written only when it moves. */
  liftMist() {
    const gone = Math.min(Math.max((Sun.hour - 7) / 2, 0), 1);
    const alpha = Math.round((1 - gone * 0.85) * 100) / 100;
    if (alpha === this._mistAlpha) return;
    this._mistAlpha = alpha;
    Layer.get('mistCarpet').alpha = alpha;
  }
}
