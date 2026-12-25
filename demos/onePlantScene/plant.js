// plant.js: one plant's life. Its leaves make sugar, as much as the place lets them; living and poison take their part, and what
// is left goes to more leaves while it is young and to its fruits when it is adult. A sweeter fruit takes more of that sugar,
// not more soil. What it does with it comes from its genes (species.js), and nothing here asks what species it is.
//
// The fruits are decorations over a plant drawn with none, in greys that take the colour of its genes. Here each is a sprite
// of its own; a field of thousands would have one for all the fruits of a plant.

import { colour } from '../ecosystemScene/genes.js';
import { BLOOM, Now, SLOTS, Spot } from './shared.js';
import { GENES, bodyOf, eggplant, mutate, typical } from './species.js';

const { GameObject, Decoration, SpriteRenderer, SpriteSheetRegistry, Transform, rng } = WEED;

const IMG = '/demos/onePlantScene/img/';
const STAGES = 12;
const FRUITS = ['fruit_round', 'fruit_plump', 'fruit_long'];
export const textures = Object.fromEntries(
  ['ground', 'flower', 'cap', ...FRUITS, ...Array.from({ length: STAGES }, (_, k) => `plant${k}`)].map((name) => [`one_${name}`, `${IMG}${name}.png`]),
);

/** Where its fruits hang from, from its foot, px. */
const HANG = [[-13, -23], [12, -27], [3, -18], [-21, -17], [20, -19], [-5, -33], [9, -12], [-11, -12]];
const LIVING = 0.1; // the sugar a year that being alive costs a full-grown one, of what its leaves can make
const POISON = 0.3; // of its sugar, for the most poisonous
const FRUIT_COST = 0.09; // the sugar a middling fruit takes
const SWEET_COST = 1.4; // and how much more a sweet one does
// Of a year: from full grown to ripe, from there until it falls, and until it is gone from the ground.
const RIPENS = 0.12;
const HOLDS = 0.35;
const ROTS = 0.6;
const DIES = 0.16;
const [WAITING, YOUNG, ADULT, DYING] = [0, 1, 2, 3];
const UNRIPE = 0x9ccf4e;
const ROTTEN = 0x5a4030;

/** What is not in the shared columns, a fruit each: its sprites, and its fall. */
const sprites = new Int32Array(SLOTS).fill(-1);
const caps = new Int32Array(SLOTS).fill(-1);
const falls = new Float32Array(SLOTS); // px a frame
const aside = new Float32Array(SLOTS);
const floor = new Float32Array(SLOTS);
const seeded = new Uint8Array(SLOTS); // 1: it fell ripe, so what is in it can sprout

const body = {};
const genes = new Uint8Array(GENES);
let texture = null; // the ids of the pictures
let stage = -1;
let phaseTime = 0; // years in this phase
let shown = -1;

export class Plant extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    texture ??= Object.fromEntries(Object.keys(textures).map((name) => [name, SpriteSheetRegistry.getTextureId(name)]));
    SpriteRenderer.setSprite(this.index, 'one_plant0');
    SpriteRenderer.setAnchor(this.index, 0.5, 60 / 64);
    Now.generation[0] = 1;
    sprout(typical(genes));
  }

  tick(dtRatio) {
    const i = this.index;
    const x = Transform.x[i];
    const y = Transform.y[i];
    const years = dtRatio / 60 / Math.max(1, Spot.yearSeconds[0]);
    this.answer();
    phaseTime += years;
    const phase = Now.phase[0];
    if (phase === WAITING) this.wait();
    else if (phase === DYING) {
      if (phaseTime > DIES) this.gone();
    } else this.live(years);
    for (let k = 0; k < SLOTS; k++) if (Now.grown[k] > 0) carry(k, x, y, years, dtRatio);
    this.draw();
  }

  /** What the panel asked for. */
  answer() {
    const bite = Spot.bite.load();
    if (bite > 0) {
      Spot.bite.store(0);
      drop(bite - 1);
    }
    const wanted = Spot.wanted.load();
    if (wanted === 0) return;
    Spot.wanted.store(0);
    for (let k = 0; k < SLOTS; k++) drop(k);
    if (wanted === 2) {
      Now.generation[0] = 1;
      sprout(typical(genes));
    } else {
      Now.generation[0]++;
      sprout(mutate(genes, Spot.mutation[0], rng));
    }
    // Grown already, and some of its fruits ripe: they are what to look at.
    Now.phase[0] = ADULT;
    Now.life[0] = 1;
    Now.age[0] = body.adult;
    const fruits = Math.round(body.fruits);
    for (let k = 0; k < fruits; k++) {
      const ready = k < Math.ceil(fruits * 0.6);
      hang(k, ready ? 1 : 0.45 + rng() * 0.4);
      if (ready) Now.ripe[k] = 1 + rng() * 0.8;
    }
  }

  live(years) {
    const adult = Now.life[0] >= 1;
    const life = Now.life[0];
    Now.age[0] += years;
    const makes = body.vigour * (0.25 + 0.75 * life) * climate() * Spot.soil[0];
    const living = LIVING * (0.3 + 0.7 * life);
    const poison = Math.min(Math.max(0, makes - living), makes * POISON * body.poison);
    const left = makes - living - poison;
    const sweet = body.sweet * SWEET_COST;
    Now.makes[0] = makes;
    Now.living[0] = living;
    Now.poison[0] = poison;
    Now.leaves[0] = adult ? 0 : Math.max(0, left);
    Now.flesh[0] = adult ? (Math.max(0, left) * 0.5) / (0.5 + sweet) : 0;
    Now.sweetness[0] = adult ? (Math.max(0, left) * sweet) / (0.5 + sweet) : 0;
    // It eats itself when it makes less than it needs. The 2.33 takes a typical one to its full size at its adult age.
    if (left < 0 || !adult) Now.life[0] = Math.min(1, life + ((left * 2.33) / body.adult) * years);
    if (Now.age[0] > body.old || Now.life[0] < 0.02) {
      this.enter(DYING);
      // What hangs falls with it.
      for (let k = 0; k < SLOTS; k++) if (Now.grown[k] >= 1 && Now.rot[k] === 0) fall(k);
      for (let k = 0; k < SLOTS; k++) if (Now.grown[k] < 1) drop(k);
      return;
    }
    if (!adult || left <= 0) return;
    if (Now.phase[0] !== ADULT) this.enter(ADULT);
    this.fruit(left * years, sweet, years);
  }

  /** Its sugar goes to the fruits that are still to fill, and to new flowers. */
  fruit(sugar, sweet, years) {
    let filling = 0;
    let hanging = 0;
    let free = -1;
    for (let k = 0; k < SLOTS; k++) {
      if (Now.grown[k] === 0) free = free < 0 ? k : free;
      else if (Now.rot[k] === 0) {
        hanging++;
        if (Now.grown[k] < 1) filling++;
      }
    }
    // Not all at once, and none that it has no time to ripen.
    if (free >= 0 && hanging < Math.round(body.fruits) && Now.age[0] < body.old - 0.25 && rng() < years * 22) hang(free, 0.02);
    if (filling === 0) return;
    const part = sugar / filling / (FRUIT_COST * body.fruitSize * (0.5 + sweet));
    // One alone cannot take all of it.
    const most = years * 5;
    for (let k = 0; k < SLOTS; k++) {
      if (Now.grown[k] > 0 && Now.grown[k] < 1 && Now.rot[k] === 0) Now.grown[k] = Math.min(1, Now.grown[k] + Math.min(part, most));
    }
  }

  /** A seed sprouts where it can live. */
  wait() {
    if (phaseTime > 0.03 && climate() * Spot.soil[0] > 0.24) this.enter(YOUNG);
  }

  /** It is no more: of the seeds in the fruits that fell ripe, one is the next plant. */
  gone() {
    let heir = -1;
    for (let k = 0; k < SLOTS; k++) if (Now.grown[k] > 0 && seeded[k] === 1 && (heir < 0 || rng() < 0.5)) heir = k;
    if (heir >= 0) {
      drop(heir);
      Now.generation[0]++;
      sprout(mutate(genes, Spot.mutation[0], rng));
    } else {
      // Its line ends here: another begins.
      Now.generation[0] = 1;
      sprout(typical(genes));
    }
  }

  enter(phase) {
    Now.phase[0] = phase;
    phaseTime = 0;
  }

  draw() {
    const i = this.index;
    const phase = Now.phase[0];
    const now = phase === WAITING ? -1 : Math.min(STAGES - 1, Math.floor(Now.life[0] * STAGES));
    if (now !== stage) {
      stage = now;
      if (stage >= 0) SpriteRenderer.setSprite(i, `one_plant${stage}`);
      SpriteRenderer.setScale(i, body.size);
    }
    const dry = phase === DYING ? Math.min(1, phaseTime / DIES) : 0;
    // The last part of it, it fades.
    const look = Math.round(dry * 40) + (stage < 0 ? 1000 : 0) + Now.generation[0] * 10000;
    if (look === shown) return;
    shown = look;
    SpriteRenderer.setScale(i, body.size, body.size * (1 - 0.25 * dry));
    SpriteRenderer.setAlpha(i, stage < 0 ? 0 : Math.min(1, (1 - dry) * 3));
    SpriteRenderer.setTint(i, blend(leaves(), 0xb89058, Math.min(1, dry * 1.6)));
  }
}

/** The plant that comes out of `genes`. */
function sprout(of) {
  bodyOf(eggplant, of, body);
  Now.genes.set(of);
  Now.life[0] = 0.04;
  Now.age[0] = 0;
  Now.phase[0] = WAITING;
  phaseTime = 0;
  stage = -2;
}

/** How well the place suits it, 0 to 1. */
function climate() {
  const warm = Spot.warm[0] - body.warm;
  const wet = Spot.wet[0] - body.wet;
  return Math.exp(-(warm * warm + wet * wet) / (2 * body.stands * body.stands));
}

/** Light, over the picture's own green: poison makes it bluer and darker. */
const leaves = () => colour(body.leafHue + 0.12 * body.poison, 0.6, 0.92 - 0.14 * body.poison);
/** The colour of its ripe fruit. A dark yellow is mud: near it, it is lighter. */
export function fruitColour({ fruitHue, fruitStrong, fruitLight }) {
  const yellow = Math.max(0, Math.cos((fruitHue - 0.14) * 2 * Math.PI)) ** 2;
  return colour(fruitHue % 1, Math.min(1, fruitStrong + 0.25 * yellow), Math.min(0.85, fruitLight + 0.1 + 0.1 * yellow));
}
/** The picture of its fruit. */
export const fruitShape = (of) => (of.fruitLong < 0.3 ? 0 : of.fruitLong < 0.78 ? 1 : 2);

/** A flower opens in place k. */
function hang(k, grown) {
  Now.grown[k] = grown;
  Now.ripe[k] = Now.rot[k] = 0;
  falls[k] = aside[k] = seeded[k] = 0;
}

/** Fruit k comes off the plant. */
function fall(k) {
  if (Now.rot[k] > 0) return;
  Now.rot[k] = 0.001;
  seeded[k] = Now.ripe[k] >= 1 ? 1 : 0;
  falls[k] = 0.01;
  aside[k] = (rng() - 0.5) * 0.7;
  floor[k] = 3 + rng() * 11;
  if (caps[k] >= 0) Decoration.despawn(caps[k]);
  caps[k] = -1;
}

/** Fruit k is no more. */
function drop(k) {
  Now.grown[k] = 0;
  if (sprites[k] >= 0) Decoration.despawn(sprites[k]);
  if (caps[k] >= 0) Decoration.despawn(caps[k]);
  sprites[k] = caps[k] = -1;
}

/** Fruit k goes on: it ripens, falls and rots; and its sprites show it. */
function carry(k, x, y, years, dtRatio) {
  const grown = Now.grown[k];
  const hx = x + HANG[k][0] * body.size;
  const hy = y + HANG[k][1] * body.size;
  if (sprites[k] < 0) {
    Now.x[k] = hx;
    Now.y[k] = hy;
    // In front of the leaves, whose picture sorts by its lower edge.
    const at = { x: hx, y: hy, anchorX: 0.5, sortOffsetY: y - hy + 8 * body.size, sway: true, swayAmplitude: 0.07, swayFrequency: 0.7 + rng() * 0.5 };
    sprites[k] = Decoration.spawn({ ...at, texture: 'one_flower', anchorY: 0.5, innerZ: 2 });
    caps[k] = Decoration.spawn({ ...at, texture: 'one_cap', anchorY: 0.3, innerZ: 3, alpha: 0 });
  }
  if (Now.rot[k] === 0) {
    if (grown >= 1) Now.ripe[k] += years / RIPENS;
    if (Now.ripe[k] > 1 + HOLDS / RIPENS) fall(k);
  } else {
    Now.rot[k] += years / ROTS;
    // On the ground at last, once it has bounced.
    const ground = y + floor[k];
    if (falls[k] !== 0) {
      falls[k] += 0.09 * dtRatio;
      Now.y[k] += falls[k] * dtRatio;
      Now.x[k] += aside[k] * dtRatio;
      if (Now.y[k] >= ground) {
        Now.y[k] = ground;
        falls[k] = falls[k] > 0.7 ? falls[k] * -0.35 : 0;
      }
    }
    if (Now.rot[k] >= 1 && Now.phase[0] !== DYING) {
      drop(k);
      return;
    }
  }
  look(k, y);
}

function look(k, y) {
  const id = sprites[k];
  const grown = Now.grown[k];
  const rot = Now.rot[k];
  if (grown < BLOOM) {
    Decoration.setTextureId(id, texture.one_flower);
    Decoration.setAnchorY(id, 0.5);
    Decoration.setScale(id, 0.35 + 0.4 * Math.min(1, grown / BLOOM) * 1.4);
    Decoration.setTint(id, blend(0xffffff, fruitColour(body), 0.35));
    return;
  }
  const size = 0.72 * body.fruitSize * (0.28 + 0.72 * Math.sqrt((grown - BLOOM) / (1 - BLOOM)));
  const tint = blend(blend(UNRIPE, fruitColour(body), Math.min(1, Now.ripe[k])), ROTTEN, Math.min(1, rot * 1.3));
  Decoration.setTextureId(id, texture[`one_${FRUITS[fruitShape(body)]}`]);
  Decoration.setTint(id, tint);
  if (rot === 0) {
    Decoration.setAnchorY(id, 1 / 32);
    Decoration.setScale(id, size);
    Decoration.setAlpha(caps[k], 1);
    Decoration.setScale(caps[k], Math.max(0.45, size * 1.15));
    return;
  }
  // Lying where it fell, and smaller as it goes.
  const lies = Math.min(1, rot * 60) * (aside[k] < 0 ? 1.25 : -1.25);
  Decoration.setAnchorY(id, 0.36);
  Decoration.setSway(id, false);
  Decoration.setRotation(id, lies);
  Decoration.setScale(id, size * (1 - 0.45 * rot));
  Decoration.setPosition(id, Now.x[k], Now.y[k]);
  Decoration.setSortOffsetY(id, y + floor[k] - Now.y[k]);
  Decoration.setAlpha(id, Math.min(1, (1 - rot) * 5));
}

/** From colour a to b. */
function blend(a, b, t) {
  const part = (shift) => {
    const from = (a >> shift) & 255;
    return Math.round(from + (((b >> shift) & 255) - from) * t) << shift;
  };
  return part(16) | part(8) | part(0);
}
