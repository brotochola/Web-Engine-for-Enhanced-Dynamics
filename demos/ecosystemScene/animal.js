// animal.js: the animals. Each decides once in TICK_EVERY frames (whether it is hungry, where to go, how to keep off the
// others) and writes a velocity; Walk (walk.js) moves them all by it every frame, so they go smoothly between their ticks.
//
// Everything an animal does costs it energy: being alive, by its size, and walking, by its size and speed. Eating plants is
// the only way to get more, and at none it dies. Living costs more the older it is, so nobody lasts.
// One that ate a plant whole carries a seed of it and leaves it in its dung, wherever that is: on sand, on tired soil or
// under another plant it is lost.
// One with energy to spare gives birth on its own, and part of it goes to the young, which takes after it: its size, its speed
// and its colour, near enough. That stands in for the genes until there are some.
// There is no physics engine: two that stand too close each go half of the way apart until they next decide.

import { Census } from './census.js';
import { walkable } from './land.js';
import { MAX_ANIMALS, SIGHT } from './params.js';
import { Plant, PlantState, bitePlant, drop } from './plant.js';
import { ANIMAL_RULES } from './rules.js';
import { Soil, plotAt } from './soil.js';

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

const {
  living: LIVING, walking: WALKING, thrift: THRIFT, old: OLD, adult: ADULT, rest: REST, spare: SPARE, gives: GIVES,
  plantEnergy: PLANT_ENERGY, bites: BITES, hungry: HUNGRY, full: FULL, worth: WORTH, drops: DROPS, stroll: STROLL,
} = ANIMAL_RULES;
export const HOLDS = ANIMAL_RULES.holds;
/** How it smells what grows farther off when it sees nothing to eat: at these px, that way. */
const SMELLS = [130, 210, 300, 410, 540];
/** The square of how far a plant may be for it to go there, px². */
const KEEPS = SIGHT * SIGHT * 1.3;
/** Steps its picture fades in as it starves. */
const SHADES = 8;

export class AnimalState extends Component {
  static ARRAY_SCHEMA = {
    radius: Float32Array, // px
    mass: Float32Array, // 1 for one of 5 px
    speed: Float32Array, // px/s it can walk at
    heading: Float32Array, // radians
    hue: Float32Array, // of its colour, 0 to 1
    energy: Float32Array,
    age: Float32Array, // seconds
    rests: Float32Array, // seconds until it can give birth again
    vx: Float32Array, // px/s it goes at until its next tick: its walk and the push off its neighbours
    vy: Float32Array,
    eats: Uint8Array, // 1 from when it gets hungry until it is full
    food: Int32Array, // the plant it chose, -1 for none
    seeds: Uint8Array, // those it carries
    shade: Uint8Array, // how faded its picture is
  };
}

export class Animal extends GameObject {
  static components = [SpriteRenderer, Collider, AnimalState];
  static tickInterval = TICK_EVERY;
  /** The frames' dtRatio, smoothed (each logic worker its own). */
  static pace = 1.01;

  /** The first ones get everything by chance; a young one, from its parent (bear). */
  static onSpawned(i, { size = 4 + rng() ** 2 * 6, pace = 24 + rng() * 34, hue = rng(), energy = 0, age = rng() * ADULT * 2 } = {}) {
    const radius = Math.min(11, Math.max(3.5, size));
    const mass = (radius * radius) / 25;
    AnimalState.radius[i] = radius;
    AnimalState.mass[i] = mass;
    AnimalState.speed[i] = Math.min(70, Math.max(12, pace));
    AnimalState.hue[i] = hue - Math.floor(hue);
    AnimalState.heading[i] = rng() * Math.PI * 2;
    AnimalState.energy[i] = energy > 0 ? energy : HOLDS * mass * (0.6 + rng() * 0.3);
    AnimalState.age[i] = age;
    AnimalState.rests[i] = rng() * REST;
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
    SpriteRenderer.setTint(i, brightTint(AnimalState.hue[i]));
    // A point in the grid, with a list of whom it sees: the animals and the plants.
    Collider.active[i] = 0;
    Collider.visualRange[i] = SIGHT;
  }

  static tickAll(list, count, dtRatio) {
    const { radius, mass, speed, heading, energy, age, rests, vx, vy, eats, food: chosen, seeds } = AnimalState;
    const { x: X, y: Y, active } = Transform;
    const { life } = PlantState;
    const rows = Grid.neighborData;
    const plants = Plant.startIndex;
    const plantsEnd = Plant.endIndex;
    // Seconds to their next tick, at the pace the frames come: one short frame must not make a push a leap.
    this.pace += (dtRatio - this.pace) * 0.05;
    const s = (Math.max(this.pace, dtRatio) * TICK_EVERY) / 60;
    const room = this.activeCount < MAX_ANIMALS - 64;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const x = X[i];
      const y = Y[i];
      const m = mass[i];
      const holds = HOLDS * m;

      // What it spent since its last tick.
      const went = Math.sqrt(vx[i] * vx[i] + vy[i] * vy[i]);
      const years = (age[i] += s) / OLD;
      const lives = LIVING * (THRIFT + ((1 - THRIFT) * energy[i]) / holds) * (1 + years * years * years) * Math.sqrt(m);
      let left = energy[i] - (lives + WALKING * went) * Math.sqrt(m) * s;
      if (left <= 0) {
        Census.died.add(1);
        this.despawn(i);
        continue;
      }
      rests[i] -= s;
      if (left > holds * SPARE && age[i] > ADULT && rests[i] <= 0 && room && bear(i, x, y, holds * GIVES)) {
        left -= holds * GIVES;
        rests[i] = REST;
      }
      energy[i] = left;
      if (left < holds * HUNGRY) eats[i] = 1;
      else if (left > holds * FULL) eats[i] = 0;
      shadeOf(i, left / holds);

      // When it is hungry, the plant it chose, or else the nearest one worth it. It sees one from as far as it is big: a
      // sprout is easy to miss. The one it chose it eats to the end. A plant is worth the square of its life.
      const row = Grid.getNeighborOffset(i);
      const end = rows[row];
      let food = eats[i] === 1 ? chosen[i] : -1;
      if (food >= 0 && (active[food] === 0 || life[food] <= 0 || far2(x - X[food], y - Y[food]) > KEEPS)) food = -1;
      if (food < 0 && eats[i] === 1) {
        let best = KEEPS;
        for (let n = 1; n <= end; n++) {
          const j = rows[row + n];
          if (j < plants || j >= plantsEnd || active[j] === 0 || life[j] < WORTH) continue;
          const d2 = far2(X[j] - x, Y[j] - y);
          if (d2 < best && d2 < KEEPS * life[j] * life[j]) {
            best = d2;
            food = j;
          }
        }
      }
      chosen[i] = food;

      // Where it wants to go, and how far before its next tick.
      let wish = heading[i];
      let stride = speed[i] * s;
      if (food >= 0) {
        const dx = X[food] - x;
        const dy = Y[food] - y;
        const d = Math.sqrt(dx * dx + dy * dy);
        const near = radius[i] + 4;
        if (d <= near + 3) {
          const had = life[food];
          const got = bitePlant(food, BITES * Math.sqrt(m) * s);
          energy[i] = Math.min(holds, left + got * (2 * had - got) * PLANT_ENERGY);
          if (life[food] <= 0 && seeds[i] < 3) seeds[i]++;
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
        stride *= STROLL;
      }

      if (seeds[i] > 0 && stride > 0 && rng() < DROPS * s) {
        seeds[i]--;
        Census.dropped.add(1);
        if (drop(x, y)) Census.throve.add(1);
      }

      // One that a slow frame carried off the land looks farther, and walks back.
      const dry = walkable(x, y);
      let wx = 0;
      let wy = 0;
      if (stride > 0) {
        const far = food >= 0 && dry ? stride : stride + (dry ? LOOK : LOOK_BACK);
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
    if (plot >= 0) green += Soil.taken.load(plot);
  }
  return green;
}

/** A young one beside its parent, like it but for small changes. */
function bear(i, x, y, energy) {
  const { radius, speed, hue } = AnimalState;
  const a = rng() * Math.PI * 2;
  const away = radius[i] * 2;
  const at = { x: x + Math.cos(a) * away, y: y + Math.sin(a) * away };
  if (!walkable(at.x, at.y)) return false;
  const near = (v) => v * (1 + (rng() - 0.5) * 0.16);
  const born = Animal.spawnIndex({ ...at, size: near(radius[i]), pace: near(speed[i]), hue: hue[i] + (rng() - 0.5) * 0.05, energy, age: 0 });
  if (born < 0) return false;
  Census.born.add(1);
  return true;
}

const far2 = (dx, dy) => dx * dx + dy * dy;

/** It fades as it starves, in steps: a picture that stays as it was sends nothing to the GPU. */
function shadeOf(i, share) {
  const shade = Math.ceil(Math.min(1, share * 2.2) * SHADES);
  if (AnimalState.shade[i] === shade) return;
  AnimalState.shade[i] = shade;
  SpriteRenderer.setAlpha(i, 0.25 + (0.75 * shade) / SHADES);
}

/** A bright colour of hue `h`, 0 to 1. */
function brightTint(h) {
  const part = (shift) => {
    const t = Math.abs(((h + shift) % 1) * 6 - 3) - 1;
    return Math.round(255 * (0.3 + 0.7 * Math.min(1, Math.max(0, t))));
  };
  return (part(0) << 16) | (part(2 / 3) << 8) | part(1 / 3);
}
