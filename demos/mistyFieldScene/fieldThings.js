// fieldThings.js – what stands in a field, for the scenes that need one (Misty Field and Big Blast): trees, cows, fences,
// a barn, a well, and tufts of grass. The pictures are the Light Bench's (demos/lightBenchScene/assets) and Predator's
// grass.
import WEED from '/src/index.js';
import { BENCH_ASSETS } from '../lightBenchScene/assets/index.js';

const { GameObject, SpriteRenderer, DirectionalSprite, ShadowCaster, Decoration } = WEED;

/** The farm's things that are drawn from 32 directions: they turn to face anywhere. */
export const TURNING_THINGS = ['vaca', 'cerca', 'granero', 'gallinero', 'aljibe'];
const TREE_KINDS = ['arbol_verde', 'arbol_jacaranda'];
const GRASS_KINDS = Array.from({ length: 8 }, (_, k) => `grass${k + 1}`);
const SHORT_GRASS = GRASS_KINDS.slice(0, 3); // up to the ankle; the others reach the waist
const TALL_GRASS = GRASS_KINDS.slice(3);
const STONES = ['stone1', 'stone2'];

const sheetFiles = (name) => ({ json: `/demos/lightBenchScene/assets/${name}.json`, png: `/demos/lightBenchScene/assets/${name}.png` });

/** For a scene's static assets. */
export const fieldAssets = {
  textures: {
    ...Object.fromEntries(GRASS_KINDS.map((name, k) => [name, `/demos/img/g${k + 1}.png`])),
    ...Object.fromEntries(STONES.map((name, k) => [name, `/demos/img/rock${k + 1}.png`])),
    fieldFloor: '/demos/lightBenchScene/assets/pasto.png',
  },
  spritesheets: Object.fromEntries(['arboles', ...TURNING_THINGS].map((name) => [name, sheetFiles(name)])),
};

/** A tree, standing on its trunk's foot. */
export class FieldTree extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];

  onSpawned({ kind = 0, scale = 1 } = {}) {
    this.setSpritesheet('arboles');
    this.setAnimation(TREE_KINDS[kind % TREE_KINDS.length]);
    this.setAnchor(BENCH_ASSETS.arboles.anchorX, BENCH_ASSETS.arboles.anchorY);
    this.setScale(scale, scale);
  }
}

/** A cow, a piece of fence, the barn, the hen house or the well, facing `facing` (radians). */
export class FieldThing extends GameObject {
  static components = [DirectionalSprite, ShadowCaster];

  onSpawned({ thing = 'vaca', facing = 0 } = {}) {
    this.setSpritesheet(thing);
    this.setAnchor(BENCH_ASSETS[thing].anchorX, BENCH_ASSETS[thing].anchorY);
    this.directionalSprite.facing = facing;
    this.setAnimation('stand');
  }
}

/**
 * Tufts of grass all over a rectangle, swaying, as decorations: each sorts by its foot, as an entity does.
 * @param {() => number} rng the scene's random numbers
 * @param {number} count
 * @param {number} width
 * @param {number} height
 * @param {number} tallShare 0 to 1: how many of the tufts are tall ones
 */
export function sowGrass(rng, count, width, height, tallShare) {
  for (let i = 0; i < count; i++) {
    const scale = 0.8 + rng() * 0.5;
    const kinds = rng() < tallShare ? TALL_GRASS : SHORT_GRASS;
    Decoration.spawn({
      x: rng() * width,
      y: rng() * height,
      texture: kinds[Math.floor(rng() * kinds.length)],
      scaleX: scale,
      scaleY: scale,
      anchorX: 0.5,
      anchorY: 1,
      sway: true,
      swaySkew: true,
      swayAmplitude: 0.04 + rng() * 0.04,
      swayFrequency: 1 + rng() * 2,
    });
  }
}

/** A ring of stones on the floor round (x, y), for a camp fire. */
export function layStoneRing(rng, x, y) {
  const COUNT = 9;
  for (let k = 0; k < COUNT; k++) {
    const angle = ((k + rng() * 0.4) / COUNT) * Math.PI * 2;
    const scale = 0.2 + rng() * 0.08;
    Decoration.spawn({
      x: x + Math.cos(angle) * 19,
      y: y + Math.sin(angle) * 11 + 3,
      texture: STONES[k % STONES.length],
      scaleX: scale,
      scaleY: scale * 0.7,
      anchorX: 0.5,
      anchorY: 0.9,
    });
  }
}
