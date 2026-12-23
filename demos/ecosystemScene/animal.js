// animal.js: the animals. Each decides once in TICK_EVERY frames (whether it is hungry, where to go, how to keep off the
// others) and writes a velocity; Walk (walk.js) moves them all by it every frame, so they go smoothly between their ticks.
//
// Everything an animal does costs it energy: being alive, by its size, and walking, by its size and speed. Eating plants is
// the only way to get more, and at none it dies. Living costs more the older it is, so nobody lasts.
// One that ate a plant whole carries a seed of it and leaves it in its dung, wherever that is: on sand, on tired soil or
// under another plant it is lost.
// Who eats meat (it wears a dark rim) goes for the bodies of the dead, and for the living that it dares to: its strikes take
// their energy, and at none they fall. The hunted see it coming, run, and strike back if they are bold. A body lies there until
// it is eaten or rots, and feeds the soil.
// One with energy to spare looks for a mate of its species, and the two of them give the young part of theirs. What each is like
// comes from its genes (animalBody.js), read once, at birth.
// There is no physics engine: two that stand too close each go half of the way apart until they next decide.

import { animalBody, animalFounder } from './animalBody.js';
import { Census } from './census.js';
import { ANIMAL_GENES, Genomes, PLANT_GENES, apart, cross, mutate } from './genes.js';
import { walkable } from './land.js';
import { MAX_ANIMALS } from './params.js';
import { Plant, PlantState, bitePlant, drop } from './plant.js';
import { ANIMAL_RULES as R, GENE_RULES } from './rules.js';
import { feed, plantOn, plotAt } from './soil.js';

const { GameObject, Component, Collider, Grid, SpriteRenderer, Time, Transform, rng } = WEED;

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
/** It does not look at what it gets less than this out of. */
const LEAST = 0.12;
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
    dead: Uint8Array, // 1: it is a body
    flesh: Float32Array, // the energy left in it, dead
    hurt: Float32Array, // the energy strikes took from it since its last tick
    foe: Int32Array, // who struck it last
    food: Int32Array, // the plant, the body or the prey it chose, -1 for none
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
    leaves: Float32Array, // what it gets out of plants, 0 to 1
    meat: Float32Array, // and out of flesh
    hunts: Uint8Array, // 1: it goes for the living
    bold: Float32Array, // 0 to 1: how strong a prey it dares to attack, and how hard it strikes back
    fear: Float32Array, // how far off it runs from who hunts, of its sight
  };
}

/** The columns its body fills, each by the name animalBody gives it. */
const FROM_BODY = [
  'radius', 'speed', 'sight', 'bites', 'digests', 'resists', 'old', 'living', 'hungry', 'worth', 'stroll', 'adult', 'gives',
  'leaves', 'meat', 'hunts', 'bold', 'fear',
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
    if (kind >= 0) mutate(animalFounder(kind, next));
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
    AnimalState.food[i] = AnimalState.foe[i] = -1;
    AnimalState.dead[i] = AnimalState.flesh[i] = AnimalState.hurt[i] = 0;
    AnimalState.seeds[i] = 0;
    AnimalState.shade[i] = SHADES;
    SpriteRenderer.setSprite(i, body.hunts === 1 ? 'hunter' : '_whiteCircle_64x64');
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
      energy, age, rests, heading, vx, vy, eats, wants, food: chosen, seeds, radius, mass, speed, old, living, hungry, stroll, adult, dead,
      hurt, foe,
    } = AnimalState;
    const { x: X, y: Y, active } = Transform;
    const rows = Grid.neighborData;
    const plants = Plant.startIndex;
    const plantsEnd = Plant.endIndex;
    // Seconds to their next tick, at the pace the frames come: one short frame must not make a push a leap.
    this.pace += (dtRatio - this.pace) * 0.05;
    const s = (Math.max(this.pace, dtRatio) * TICK_EVERY) / 60;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (dead[i] === 1) {
        rot(i, s);
        continue;
      }
      const x = X[i];
      const y = Y[i];
      const m = mass[i];
      const holds = HOLDS * m;

      // What it spent since its last tick, and what was taken from it.
      const went = Math.sqrt(vx[i] * vx[i] + vy[i] * vy[i]);
      const over = went / speed[i] - 1;
      const years = (age[i] += s) / old[i];
      const lives = living[i] * (R.thrift + ((1 - R.thrift) * energy[i]) / holds) * (1 + years * years * years) * Math.sqrt(m);
      const walks = R.walking * went * (over > 0 ? 1 + over * R.effort : 1);
      const left = energy[i] - (lives + walks) * Math.sqrt(m) * s - hurt[i];
      if (left <= 0) {
        die(i, hurt[i] > 0);
        continue;
      }
      energy[i] = left;
      const struck = hurt[i] > 0;
      hurt[i] = 0;
      rests[i] -= s;
      if (left < holds * hungry[i]) eats[i] = 1;
      else if (left > holds * R.full) eats[i] = 0;
      if (left > holds * R.spare && age[i] > adult[i] && rests[i] <= 0) wants[i] = 1;
      else if (left < holds * TIRED) wants[i] = 0;
      shadeOf(i, left / holds);

      const row = Grid.getNeighborOffset(i);
      const end = rows[row];
      const runs = threatsTo(i, x, y, rows, row, end, struck);
      const mate = !runs && wants[i] === 1 ? mateOf(i, x, y, rows, row, end) : -1;
      const food = !runs && mate < 0 && eats[i] === 1 ? foodFor(i, x, y, rows, row, end) : -1;
      chosen[i] = food;

      // Where it wants to go, and how far before its next tick.
      let wish = heading[i];
      let stride = speed[i] * s;
      if (runs) {
        wish = Math.atan2(away[1], away[0]);
        stride *= R.sprint;
        // Caught: a bold one strikes back.
        if (struck && active[foe[i]] === 1 && dead[foe[i]] === 0) hurt[foe[i]] += strength(i) * AnimalState.bold[i] * R.fightsBack * s;
      } else if (mate >= 0) {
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
        const isPlant = food >= plants && food < plantsEnd;
        const chases = !isPlant && dead[food] === 0;
        // One that runs is met where it will be.
        const dx = X[food] - x + (chases ? vx[food] * s : 0);
        const dy = Y[food] - y + (chases ? vy[food] * s : 0);
        const d = Math.sqrt(dx * dx + dy * dy);
        const near = radius[i] + (isPlant ? 4 : radius[food] + GAP);
        if (chases) stride *= R.sprint;
        if (d <= near + (chases ? 7 : 3)) {
          if (isPlant) graze(i, food, s);
          else if (chases) strike(i, food, s);
          else tear(i, food, s);
          if (!chases) stride = 0;
        }
        wish = Math.atan2(dy, dx);
        stride = Math.min(stride, Math.max(0, d - near));
      } else if (eats[i] === 1) {
        // Nothing in sight: on, and towards where more grows. Who eats meat goes there too: it is where the others are.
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
        if ((j >= plants && j < plantsEnd) || active[j] === 0 || dead[j] === 1) continue;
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
const sameSpecies = (i, j) => apart(Genomes.animals, genesOf(i), Genomes.animals, genesOf(j), ANIMAL_GENES) < GENE_RULES.species;
/** What its strikes take a second. */
const strength = (i) => R.strikes * (AnimalState.bites[i] / R.bites) * AnimalState.mass[i];

/** The way out threatsTo found: x, y. */
const away = new Float64Array(2);

/** Whether i has to run, and where (`away`): from those that hunt, are not of its species and could with it, and from who struck it. */
function threatsTo(i, x, y, rows, row, end, struck) {
  const { hunts, dead, fear, sight, foe, mass } = AnimalState;
  const { x: X, y: Y, active } = Transform;
  const reach = fear[i] * sight[i];
  let ax = 0;
  let ay = 0;
  for (let n = 1; n <= end; n++) {
    const j = rows[row + n];
    if (j < Animal.startIndex || j >= Animal.endIndex || hunts[j] === 0 || active[j] === 0 || dead[j] === 1) continue;
    const dx = x - X[j];
    const dy = y - Y[j];
    const d2 = dx * dx + dy * dy;
    if (d2 > reach * reach || mass[j] < mass[i] * 0.6 || sameSpecies(i, j)) continue;
    ax += dx / (d2 + 1);
    ay += dy / (d2 + 1);
  }
  if (struck && foe[i] >= 0 && active[foe[i]] === 1) {
    ax += (x - X[foe[i]]) * 0.01;
    ay += (y - Y[foe[i]]) * 0.01;
  }
  away[0] = ax;
  away[1] = ay;
  return ax !== 0 || ay !== 0;
}

/**
 * What a hungry one goes for: what it chose before, while it is there and in sight, or the nearest of what it can eat, the
 * better it feeds on it the farther it goes for it. Plants worth it (it sees one from as far as it is big: a sprout is easy to miss),
 * bodies, and the living of other species that it dares to attack.
 */
function foodFor(i, x, y, rows, row, end) {
  const { food, sight, worth, leaves, meat, hunts, bold, dead, flesh, mass } = AnimalState;
  const { x: X, y: Y, active } = Transform;
  const { life } = PlantState;
  const plants = Plant.startIndex;
  const plantsEnd = Plant.endIndex;
  const sees2 = sight[i] * sight[i] * 1.3;
  const had = food[i];
  if (had >= 0 && active[had] === 1 && far2(X[had] - x, Y[had] - y) <= sees2) {
    if (had >= plants && had < plantsEnd ? life[had] > 0 : dead[had] === 0 || flesh[had] > 0) return had;
  }
  const forLeaves = leaves[i] > LEAST ? 1 / (leaves[i] * leaves[i]) : 0;
  const forMeat = meat[i] > LEAST ? 1 / (meat[i] * meat[i]) : 0;
  const dares = strength(i) * (0.5 + 1.3 * bold[i]);
  let best = Infinity;
  let found = -1;
  for (let n = 1; n <= end; n++) {
    const j = rows[row + n];
    if (active[j] === 0) continue;
    const d2 = far2(X[j] - x, Y[j] - y);
    if (j >= plants && j < plantsEnd) {
      if (forLeaves === 0 || life[j] < worth[i] || d2 > sees2 * life[j] * life[j] || d2 * forLeaves >= best) continue;
      best = d2 * forLeaves;
      found = j;
    } else if (forMeat !== 0) {
      if (d2 > sees2 || d2 * forMeat >= best) continue;
      if (dead[j] === 1 ? flesh[j] <= 2 : hunts[i] === 0 || mass[j] * R.strikes > dares || sameSpecies(i, j)) continue;
      best = d2 * forMeat;
      found = j;
    }
  }
  return found;
}

/** It eats of plant j. */
function graze(i, j, s) {
  const { energy, mass, bites, leaves, resists } = AnimalState;
  const eaten = bitePlant(j, bites[i] * Math.sqrt(mass[i]) * s) * R.plantEnergy;
  energy[i] = Math.min(HOLDS * mass[i], energy[i] + eaten * leaves[i] * (1 - PlantState.defence[j] * (1 - resists[i])));
  if (PlantState.life[j] <= 0) swallowSeed(i, j);
}

/** It strikes j, which counts it at its next tick (two strikes of one instant on two workers may count as one). */
function strike(i, j, s) {
  AnimalState.hurt[j] += strength(i) * s;
  AnimalState.foe[j] = i;
}

/** It eats of j's body. */
function tear(i, j, s) {
  const { energy, mass, bites, meat, flesh } = AnimalState;
  const got = Math.min(flesh[j], R.tears * (bites[i] / R.bites) * Math.sqrt(mass[i]) * s);
  flesh[j] -= got;
  energy[i] = Math.min(HOLDS * mass[i], energy[i] + got * meat[i]);
}

/** It falls: from here on it is a body. */
function die(i, killed) {
  const { dead, flesh, energy, wants, eats, vx, vy, mass, radius } = AnimalState;
  if (killed) Census.killed.add(1);
  else Census.starved.add(1);
  Census.bodies.add(1);
  dead[i] = 1;
  // One that starved is thin.
  flesh[i] = R.flesh * mass[i] * (killed ? 1 : 0.6);
  energy[i] = wants[i] = eats[i] = vx[i] = vy[i] = 0;
  Collider.visualRange[i] = 0;
  SpriteRenderer.setDisplaySize(i, radius[i] * 2.2, radius[i] * 1.1);
  SpriteRenderer.setTint(i, killed ? 0x7a2a22 : 0x5b4a3c);
  SpriteRenderer.setAlpha(i, 0.9);
}

/** A body's tick: it goes little by little, and when nothing is left it feeds the soil. */
function rot(i, s) {
  const { flesh, mass } = AnimalState;
  flesh[i] -= R.rots * mass[i] * s;
  if (flesh[i] > 0) return;
  const plot = plotAt(Transform.x[i], Transform.y[i]);
  if (plot >= 0) feed(plot, R.carcass, (Time.simNowMs / 1000) | 0);
  Census.bodies.add(-1);
  Animal.despawn(i);
}

/** The nearest on its list that looks for a mate too and is of its species, or -1. */
function mateOf(i, x, y, rows, row, end) {
  const { wants } = AnimalState;
  let best = Infinity;
  let mate = -1;
  for (let n = 1; n <= end; n++) {
    const j = rows[row + n];
    if (j < Animal.startIndex || j >= Animal.endIndex || wants[j] === 0 || Transform.active[j] === 0) continue;
    const d2 = far2(Transform.x[j] - x, Transform.y[j] - y);
    if (d2 < best && sameSpecies(i, j)) {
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
