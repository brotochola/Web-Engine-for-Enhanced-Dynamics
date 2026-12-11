// bigBlastScene.js – how many particles can one explosion have? Pick a number in the panel and click: fire, smoke, dust
// and dirt, every one of them sorted among the trees, the cows and the fences by its own place on the floor.
//
//   click / Space        a blast at the pointer
//   WASD, arrows, wheel  move and zoom the camera; H hides the panel
//   ?particles=<n>       how many a blast throws at the start (default 200 000)
//   ?radius=<px>         its fireball's radius (default 240)
//   ?auto=<ms>           a blast every <ms> somewhere in view: the scene plays by itself (films, measures)
//   ?max=<n>             the most particles on the screen at once (default 2 097 152): past it the oldest blasts go out
//   ?zoom=<n>            the camera's zoom (default 1)
//   ?backend=webgpu      the renderer's backend (default webgl)
//
// Who does what: the panel (main thread, bigBlastPanel.js) writes its choices into BlastSettings. The Detonator, on a
// logic worker, reads them and the mouse and calls bigBlast() (bigBlast.js). The GPU moves every particle and works out, pixel
// by pixel, what stands in front of what.
import WEED from '/src/index.js';
import { FieldThing, FieldTree, TURNING_THINGS, fieldAssets, sowGrass } from '../mistyFieldScene/fieldThings.js';
import { bigBlast, bigBlastLayers, bigBlastTextures } from './bigBlast.js';

const { Scene, GameObject, SharedResource, Camera, Keyboard, Mouse, LAYER_KIND } = WEED;

const numberParam = (name, fallback) => {
  const value = parseFloat(WEED.params?.get(name) ?? '');
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const MAX_PARTICLES = Math.round(numberParam('max', 2 ** 21));
const START_PARTICLES = Math.round(numberParam('particles', 200000));
const START_RADIUS = numberParam('radius', 240);
const AUTO_MS = numberParam('auto', 0);
const ZOOM = numberParam('zoom', 1);
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';

const WORLD_WIDTH = 3840;
const WORLD_HEIGHT = 2400;
const TREES = 60;
const THINGS = 90;
const GRASS_TUFTS = 9000;

/** One writer: the panel, on the main thread. */
export class BlastSettings extends SharedResource {
  static schema = {
    particles: Uint32Array, // how many a blast throws
    radius: Float32Array, // px
    blasts: Uint32Array, // the panel's button adds 1 to ask for a blast in the middle of the view
  };
}

/** Turns clicks, Space, the panel's button and ?auto into blasts. */
export class Detonator extends GameObject {
  static components = [];

  onSpawned() {
    this.blastsSeen = Atomics.load(BlastSettings.blasts, 0);
    this.untilNextMs = 500; // ?auto
  }

  tick(dtRatio, deltaTimeMs) {
    if (Mouse.isButton0Pressed || (Keyboard.isPressed('space') && Mouse.isPresent)) this.blastAt(Mouse.x, Mouse.y);

    const blasts = Atomics.load(BlastSettings.blasts, 0);
    if (blasts !== this.blastsSeen) {
      this.blastsSeen = blasts;
      this.blastAt(Camera.centerX, Camera.centerY);
    }

    if (AUTO_MS === 0) return;
    this.untilNextMs -= deltaTimeMs;
    if (this.untilNextMs > 0) return;
    this.untilNextMs += AUTO_MS;
    const view = Camera.getViewportBounds();
    this.blastAt(view.left + view.width * (0.15 + 0.5 * Math.random()), view.top + view.height * (0.45 + 0.4 * Math.random()));
  }

  blastAt(x, y) {
    bigBlast(x, y, { particles: BlastSettings.particles[0], radius: BlastSettings.radius[0] });
  }
}

export class BigBlastScene extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    seed: 11, // the same field every time
    physics: { enabled: false },
    renderer: { ySort: true, backend: BACKEND },
    particle: { decals: true }, // the burnt floor
    decoration: { maxDecorations: GRASS_TUFTS },
    lighting: { enabled: false },
    layers: {
      floor: { kind: LAYER_KIND.TILING, texture: 'fieldFloor', tileScale: 1, parallax: 1, zIndex: 0 },
      ...bigBlastLayers(MAX_PARTICLES),
    },
  };

  static entities = [
    [Detonator, 1],
    [FieldTree, TREES],
    [FieldThing, THINGS],
  ];

  static sharedResources = [[BlastSettings, BlastSettings.schema]];

  static assets = {
    textures: { ...fieldAssets.textures, ...bigBlastTextures },
    spritesheets: fieldAssets.spritesheets,
  };

  _panel = null;

  async create() {
    BlastSettings.particles[0] = Math.min(START_PARTICLES, MAX_PARTICLES);
    BlastSettings.radius[0] = START_RADIUS;

    Camera.setZoom(ZOOM);
    Camera.centerOn(WORLD_WIDTH / 2, WORLD_HEIGHT / 2);
    Camera.setFree(true, { panSpeed: 14 });

    // The panel is DOM: main thread only, so it is loaded here rather than imported by the workers.
    const { buildBigBlastPanel } = await import('./bigBlastPanel.js');
    this._panel = buildBigBlastPanel({ settings: BlastSettings, maxParticles: MAX_PARTICLES });
  }

  createNewGame() {
    Detonator.spawn();
    for (let i = 0; i < TREES; i++) {
      FieldTree.spawn({ ...this.somewhere(), kind: i, scale: 0.9 + this.rng() * 0.5 });
    }
    for (let i = 0; i < THINGS; i++) {
      // One of each building, and the rest cows and pieces of fence in turn.
      const thing = i < TURNING_THINGS.length ? TURNING_THINGS[i] : TURNING_THINGS[i % 2];
      FieldThing.spawn({ ...this.somewhere(), thing, facing: this.rng() * Math.PI * 2 });
    }
    sowGrass(this.rng, GRASS_TUFTS, WORLD_WIDTH, WORLD_HEIGHT, 0.5);
  }

  somewhere() {
    return { x: this.rng() * WORLD_WIDTH, y: this.rng() * WORLD_HEIGHT };
  }

  update() {
    if (Keyboard.isPressed('h')) this._panel?.toggle();
    this._panel?.showTimes(this.readWorkerStepMs());
  }

  async destroy() {
    this._panel?.remove();
    this._panel = null;
    await super.destroy();
  }
}
