// animal.js: the animals. Each decides once in TICK_EVERY frames (whether it is hungry, where to go, how to keep off the
// others) and writes a velocity; Walk (walk.js) moves them all by it every frame, so they go smoothly between their ticks.
//
// Everything an animal does costs it energy: being alive, by its size, and walking, by its size and speed. Eating plants is
// the only way to get more, and at none it dies. Living costs more the older it is, so nobody lasts.
// One that ate a plant whole carries a seed of it and leaves it in its dung, wherever that is: on sand, on tired soil or
// under another plant it is lost.
// One with energy to spare looks for a mate of its species, and the two of them give the young part of theirs. What each is like
// comes from its genes (animalBody.js), read once, at birth.
// There is no physics engine: two that stand too close each go half of the way apart until they next decide.

import { animalBody } from './animalBody.js';
import { Census } from './census.js';
import { ANIMAL_GENES, Genomes, PLANT_GENES, apart, cross, founder, mutate } from './genes.js';
import { walkable } from './land.js';
import { MAX_ANIMALS, SEED } from './params.js';
import { Plant, PlantState, bitePlant, drop } from './plant.js';
import { ANIMAL_RULES as R, GENE_RULES } from './rules.js';
import { plantOn, plotAt } from './soil.js';

const { GameObject, Component, Collider, Grid, SpriteRenderer, Transform, rng } = WEED;

const TICK_EVERY = 10;
/** px two of them keep between their edges. */
export const GAP = 2;
/** How far it looks for water and rock ahead, px past where it will be at its next tick. */
const LOOK = 14;
const LOOK_BACK = 50;
/** Two farther apart than this, edge to edge, do not meet before the next tick, px. */
const REACH = 24;
const TURNS = [0, 0.6, -0.6, 1.2, -1.2, 1.9, -1.9, 2.6, -2.6, Math.PI];

/** The energy one of 5 px can hold. */
export const HOLDS = R.holds;
/** It stops looking for a mate when it is down to this share of its energy. */
const TIRED = 0.5;
/** Two this near, edge to edge, are together, px. */
const TOUCH = GAP + 5;
/** How it smells what grows farther off when it sees nothing to eat: at these px, that way. */
const SMELLS = [130, 210, 300, 410, 540];
/** Steps its picture fades in as it starves. */
const SHADES = 8;

export class AnimalState extends Component {
  static ARRAY_SCHEMA = {
    energy: Float32Array,
    age: Float32Array, // seconds
    rests: Float32Array, // seconds until it can breed again
    heading: Float32Array, // radians
    vx: Float32Array, // px/s it goes at until its next tick: its walk and the push off its neighbours
    vy: Float32Array,
    eats: Uint8Array, // 1 from when it gets hungry until it is full
    wants: Uint8Array, // 1 while it looks for a mate
    food: Int32Array, // the plant it chose, -1 for none
    seeds: Uint8Array, // those it carries
    shade: Uint8Array, // how faded its picture is
    // From its genes:
    radius: Float32Array, // px
    mass: Float32Array, // 1 for one of 5 px
    speed: Float32Array, // px/s it can walk at
    sight: Float32Array, // px
    bites: Float32Array, // of a plant's life a second, for one of 5 px
    digests: Float32Array, // 0 to 1, of what it eats
    resists: Float32Array, // 0 to 1, of the plants' defences
    old: Float32Array, // the age at which living costs it twice as much
    living: Float32Array, // energy a second, for one of 5 px
    hungry: Float32Array, // it looks for food under this share of its energy
    worth: Float32Array, // it chooses no plant with less life than this
    stroll: Float32Array, // its pace when it needs nothing, of its speed
    adult: Float32Array, // the age it breeds from
    gives: Float32Array, // what it gives a young one, of what it can hold
  };
}

/** The columns its body fills, each by the name animalBody gives it. */
const FROM_BODY = [
  'radius', 'speed', 'sight', 'bites', 'digests', 'resists', 'old', 'living', 'hungry', 'worth', 'stroll', 'adult', 'gives',
];

/** The genome of the next animal to spawn on this thread, and the body it makes. */
const next = new Uint8Array(ANIMAL_GENES);
const body = {};

export class Animal extends GameObject {
  static components = [SpriteRenderer, Collider, AnimalState];
  static tickInterval = TICK_EVERY;
  /** The frames' dtRatio, smoothed (each logic worker its own). */
  static pace = 1.01;

  /** `kind`: one of the species of the start, else its genome is in `next` (bear). */
  static onSpawned(i, { energy = 0, kind = -1 } = {}) {
    if (kind >= 0) mutate(founder(kind, SEED + 2, next));
    Genomes.animals.set(next, (i - this.startIndex) * ANIMAL_GENES);
    animalBody(next, 0, body);
    for (const key of FROM_BODY) AnimalState[key][i] = body[key];
    const { radius } = body;
    const mass = (radius * radius) / 25;
    AnimalState.mass[i] = mass;
    AnimalState.heading[i] = rng() * Math.PI * 2;
    AnimalState.energy[i] = kind < 0 ? energy : HOLDS * mass * (0.6 + rng() * 0.3);
    AnimalState.age[i] = kind < 0 ? 0 : rng() * 60;
    AnimalState.rests[i] = rng() * R.rest;
    AnimalState.wants[i] = 0;
    AnimalState.vx[i] = AnimalState.vy[i] = 0;
    AnimalState.eats[i] = 0;
    AnimalState.food[i] = -1;
    AnimalState.seeds[i] = 0;
    AnimalState.shade[i] = SHADES;
    SpriteRenderer.setSprite(i, '_whiteCircle_64x64');
    SpriteRenderer.setDisplaySize(i, radius * 2);
    // It stands on its place, as the plants do on theirs: who is lower on the screen is in front.
    SpriteRenderer.setAnchor(i, 0.5, 0.85);
    SpriteRenderer.setAlpha(i, 1);
    SpriteRenderer.setTint(i, body.tint);
    // A point in the grid, with a list of whom it sees: the animals and the plants.
    Collider.active[i] = 0;
    Collider.visualRange[i] = body.sight;
  }

  static tickAll(list, count, dtRatio) {
    const {
      energy, age, rests, heading, vx, vy, eats, wants, food: chosen, seeds, radius, mass, speed, sight, bites, digests, resists, old,
      living, hungry, worth, stroll, adult,
    } = AnimalState;
    const { x: X, y: Y, active } = Transform;
    const { life, defence } = PlantState;
    const rows = Grid.neighborData;
    const plants = Plant.startIndex;
    const plantsEnd = Plant.endIndex;
    // Seconds to their next tick, at the pace the frames come: one short frame must not make a push a leap.
    this.pace += (dtRatio - this.pace) * 0.05;
    const s = (Math.max(this.pace, dtRatio) * TICK_EVERY) / 60;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const x = X[i];
      const y = Y[i];
      const m = mass[i];
      const holds = HOLDS * m;

      // What it spent since its last tick.
      const went = Math.sqrt(vx[i] * vx[i] + vy[i] * vy[i]);
      const years = (age[i] += s) / old[i];
      const lives = living[i] * (R.thrift + ((1 - R.thrift) * energy[i]) / holds) * (1 + years * years * years) * Math.sqrt(m);
      const left = energy[i] - (lives + R.walking * went) * Math.sqrt(m) * s;
      if (left <= 0) {
        Census.died.add(1);
        this.despawn(i);
        continue;
      }
      energy[i] = left;
      rests[i] -= s;
      if (left < holds * hungry[i]) eats[i] = 1;
      else if (left > holds * R.full) eats[i] = 0;
      if (left > holds * R.spare && age[i] > adult[i] && rests[i] <= 0) wants[i] = 1;
      else if (left < holds * TIRED) wants[i] = 0;
      shadeOf(i, left / holds);

      const row = Grid.getNeighborOffset(i);
      const end = rows[row];
      const mate = wants[i] === 1 ? mateOf(i, x, y, rows, row, end) : -1;

      // When it is hungry, the plant it chose, or else the nearest one worth it. It sees one from as far as it is big: a
      // sprout is easy to miss. The one it chose it eats to the end.
      const sees2 = sight[i] * sight[i];
      let food = mate < 0 && eats[i] === 1 ? chosen[i] : -1;
      if (food >= 0 && (active[food] === 0 || life[food] <= 0 || far2(x - X[food], y - Y[food]) > sees2 * 1.3)) food = -1;
      if (food < 0 && mate < 0 && eats[i] === 1) {
        let best = sees2 * 1.3;
        for (let n = 1; n <= end; n++) {
          const j = rows[row + n];
          if (j < plants || j >= plantsEnd || active[j] === 0 || life[j] < worth[i]) continue;
          const d2 = far2(X[j] - x, Y[j] - y);
          if (d2 < best && d2 < sees2 * 1.3 * life[j] * life[j]) {
            best = d2;
            food = j;
          }
        }
      }
      chosen[i] = food;

      // Where it wants to go, and how far before its next tick.
      let wish = heading[i];
      let stride = speed[i] * s;
      if (mate >= 0) {
        const dx = X[mate] - x;
        const dy = Y[mate] - y;
        const between = Math.sqrt(dx * dx + dy * dy) - radius[i] - radius[mate];
        if (between <= TOUCH) {
          breed(i, mate, x, y);
          stride = 0;
        } else {
          wish = Math.atan2(dy, dx);
          stride = Math.min(stride, between - GAP);
        }
      } else if (food >= 0) {
        const dx = X[food] - x;
        const dy = Y[food] - y;
        const d = Math.sqrt(dx * dx + dy * dy);
        const near = radius[i] + 4;
        if (d <= near + 3) {
          const eaten = bitePlant(food, bites[i] * Math.sqrt(m) * s) * R.plantEnergy;
          energy[i] = Math.min(holds, left + eaten * digests[i] * (1 - defence[food] * (1 - resists[i])));
          if (life[food] <= 0) swallowSeed(i, food);
          stride = 0;
        } else {
          wish = Math.atan2(dy, dx);
          stride = Math.min(stride, d - near);
        }
      } else if (eats[i] === 1) {
        // Nothing in sight: on, and towards where more grows.
        wish += (rng() - 0.5) * 0.35;
        const side = rng() < 0.5 ? 0.9 : -0.9;
        if (greenAlong(x, y, wish + side) > greenAlong(x, y, wish)) wish += side;
      } else {
        wish += (rng() - 0.5) * 0.7;
        stride *= stroll[i];
      }
      const aims = food >= 0 || mate >= 0;

      if (seeds[i] > 0 && stride > 0 && rng() < R.drops * s) {
        seeds[i]--;
        Census.dropped.add(1);
        if (drop(x, y, Genomes.seeds, (i - this.startIndex) * PLANT_GENES)) Census.throve.add(1);
      }

      // One that a slow frame carried off the land looks farther, and walks back.
      const dry = walkable(x, y);
      let wx = 0;
      let wy = 0;
      if (stride > 0) {
        const far = aims && dry ? stride : stride + (dry ? LOOK : LOOK_BACK);
        for (let t = 0; t < TURNS.length; t++) {
          const a = wish + TURNS[t];
          const ux = Math.cos(a);
          const uy = Math.sin(a);
          if (!walkable(x + ux * far, y + uy * far)) continue;
          wx = ux * stride;
          wy = uy * stride;
          heading[i] = a;
          break;
        }
      }

      // Where it and each neighbour will be at its next tick: if they would stand too close, it gives half of the way,
      // and the neighbour the other half when it decides.
      const mine = radius[i] + GAP;
      const toX = x + wx;
      const toY = y + wy;
      let px = 0;
      let py = 0;
      for (let n = 1; n <= end; n++) {
        const j = rows[row + n];
        if ((j >= plants && j < plantsEnd) || active[j] === 0) continue;
        const near = mine + radius[j];
        let dx = x - X[j];
        let dy = y - Y[j];
        const reach = near + REACH;
        if (dx * dx + dy * dy >= reach * reach) continue;
        dx = toX - X[j] - vx[j] * s;
        dy = toY - Y[j] - vy[j] * s;
        const d2 = dx * dx + dy * dy;
        if (d2 >= near * near) continue;
        if (d2 > 0.0001) {
          const d = Math.sqrt(d2);
          const half = (near - d) / (2 * d);
          px += dx * half;
          py += dy * half;
        } else {
          // One on top of the other: they part along a line their two ids choose.
          const a = (i + j) * 2.4;
          const side = i < j ? near / 2 : -near / 2;
          px += Math.cos(a) * side;
          py += Math.sin(a) * side;
        }
      }
      // No farther than its own size in one go: a crowd eases apart.
      const push = Math.sqrt(px * px + py * py);
      if (push > mine) {
        px *= mine / push;
        py *= mine / push;
      }

      // Its next place has to be dry: else without the push, else it stays.
      if (!dry || walkable(toX + px, toY + py)) {
        vx[i] = (wx + px) / s;
        vy[i] = (wy + py) / s;
      } else if (walkable(toX, toY)) {
        vx[i] = wx / s;
        vy[i] = wy / s;
      } else {
        vx[i] = 0;
        vy[i] = 0;
      }
    }
  }
}

/** How many of the places it smells that way have a plant. */
function greenAlong(x, y, a) {
  const ux = Math.cos(a);
  const uy = Math.sin(a);
  let green = 0;
  for (let n = 0; n < SMELLS.length; n++) {
    const plot = plotAt(x + ux * SMELLS[n], y + uy * SMELLS[n]);
    if (plot >= 0 && plantOn(plot) >= 0) green++;
  }
  return green;
}

const genesOf = (i) => (i - Animal.startIndex) * ANIMAL_GENES;

/** The nearest on its list that looks for a mate too and is of its species, or -1. */
function mateOf(i, x, y, rows, row, end) {
  const { wants } = AnimalState;
  let best = Infinity;
  let mate = -1;
  for (let n = 1; n <= end; n++) {
    const j = rows[row + n];
    if (j < Animal.startIndex || j >= Animal.endIndex || wants[j] === 0 || Transform.active[j] === 0) continue;
    const d2 = far2(Transform.x[j] - x, Transform.y[j] - y);
    if (d2 < best && apart(Genomes.animals, genesOf(i), Genomes.animals, genesOf(j), ANIMAL_GENES) < GENE_RULES.species) {
      best = d2;
      mate = j;
    }
  }
  return mate;
}

/** A young one of i and j, beside i. Each gives it part of its energy, and both rest. */
function breed(i, j, x, y) {
  const { radius, energy, mass, gives, wants, rests } = AnimalState;
  if (Animal.activeCount > MAX_ANIMALS - 64) return;
  const a = rng() * Math.PI * 2;
  const at = { x: x + Math.cos(a) * radius[i] * 2, y: y + Math.sin(a) * radius[i] * 2 };
  if (!walkable(at.x, at.y)) return;
  mutate(cross(Genomes.animals, genesOf(i), Genomes.animals, genesOf(j), next));
  const mine = gives[i] * HOLDS * mass[i] * 0.5;
  const its = gives[j] * HOLDS * mass[j] * 0.5;
  if (Animal.spawnIndex({ ...at, energy: mine + its }) < 0) return;
  Census.born.add(1);
  // The other's energy from here: its own tick may be writing it on another worker, and then it gives nothing this once.
  energy[i] -= mine;
  energy[j] -= its;
  wants[i] = wants[j] = 0;
  rests[i] = rests[j] = R.rest;
}

/** It ate plant j whole: it carries a seed of it, up to three, all of the last one's kind. */
function swallowSeed(i, j) {
  if (AnimalState.seeds[i] < 3) AnimalState.seeds[i]++;
  const from = (j - Plant.startIndex) * PLANT_GENES;
  Genomes.seeds.set(Genomes.plants.subarray(from, from + PLANT_GENES), (i - Animal.startIndex) * PLANT_GENES);
}

const far2 = (dx, dy) => dx * dx + dy * dy;

/** It fades as it starves, in steps: a picture that stays as it was sends nothing to the GPU. */
function shadeOf(i, share) {
  const shade = Math.ceil(Math.min(1, share * 2.2) * SHADES);
  if (AnimalState.shade[i] === shade) return;
  AnimalState.shade[i] = shade;
  SpriteRenderer.setAlpha(i, 0.25 + (0.75 * shade) / SHADES);
}
