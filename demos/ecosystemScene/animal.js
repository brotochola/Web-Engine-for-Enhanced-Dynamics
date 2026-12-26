// animal.js: the animals. Each decides once in TICK_EVERY frames (whether it is hungry, where to go, how to keep off the
// others) and writes a velocity; Walk (walk.js) moves them all by it every frame, so they go smoothly between their ticks.
//
// Everything an animal does costs it energy: being alive, by its weight, its age and the cold; walking, and running much more;
// growing, and having young. Eating is the only way to get more, and at none it dies. It lives in years, as all that lives, but
// walks in seconds (clock.js).
//
// It eats what its species does (fauna.js). It picks, of what it sees, what feeds it most for the way there, by what its genes
// tell it: that sweet is good, that bitter is bad. A leaf's poison does its harm whether it minds it or not. The seeds of
// what it ate go in its dung, with what the plant took from the soil, and fall wherever it is by then.
//
// Who hunts goes for the living and for the dead, and those who hunt together, for what one of them is after. The hunted run from as far as their fear says, for as long as their wind
// lasts, and back to their own and to where they were born when all is well. A body lies until it is eaten or rots.
// There is no physics engine: two that stand too close each go half of the way apart until they next decide.

import { Calls, call, heard } from './calls.js';
import { AGE, Census, HUNGER, THIRST, eats as ate, ends, foodOf } from './census.js';
import { Clock, haste, yearsIn } from './clock.js';
import { showsOn, wintry } from './cover.js';
import { FAUNA, animalBody } from './fauna.js';
import { SCALE, blend } from './flora.js';
import { ANIMAL_GENES, Genomes, PLANT_GENES, apart, cross } from './genes.js';
import { FLORA } from './herbarium.js';
import { SNOW, WORLD, climbable, swimmable, underWater, walkable } from './land.js';
import { NUMBERS, litter, rot } from './nutrients.js';
import { Start } from './options.js';
import { MAX_ANIMALS } from './params.js';
import {
  Plant, PlantState, biteFruit, biteLeaves, bitten, digestible, fruitOf, fruitPoison, leavesOf, offers, outOfReach, seedOf,
} from './plant.js';
import { ANIMAL_RULES as R, GENE_RULES } from './rules.js';
import { DEEP, LEVEL, PLACES, STEEP, SUNKEN, PLOT, PLOT_SIDE, Soil, dropSeed, feed, freshAt, plantOn, placeOf, plotAt, towardsWater, warmOf, wetOf } from './soil.js';
import { mutate } from './species.js';

const { GameObject, Component, Collider, Grid, SpriteRenderer, Transform, rng } = WEED;

const TICK_EVERY = 10;
/** px two of them keep between their edges. */
const GAP = 2;
/** How far it looks for water and rock ahead, px past where it will be at its next tick. */
const LOOK = 14;
const LOOK_BACK = 50;
/** Two farther apart than this, edge to edge, do not meet before the next tick, px. */
const REACH = 24;
const TURNS = [0, 0.6, -0.6, 1.2, -1.2, 1.9, -1.9, 2.6, -2.6, Math.PI];
/** It stops looking for a mate when it is down to this share of its energy. */
const TIRED = 0.3;
/** And goes to one it only hears while it has more than this. */
const ANSWERS = 0.42;
/** From how far it leaps on its prey, of what it would run until its next tick. */
const LEAP = 0.4;
/** Two this near, edge to edge, are together, px. */
const TOUCH = GAP + 6;
/** How it smells what grows farther off when it sees nothing to eat: at these px, that way. */
const SMELLS = [130, 210, 300, 430, 600, 850, 1200];
/** The most seeds it carries. */
const POUCH = 6;
/** Between how many px off it looks for a new home, how near it is there, and with how many round it, it is too many. */
const MOVES_FROM = 500;
const MOVES_TO = 2400;
const ARRIVED = 140;
const CROWD = 4;
/** px from its mother that a young one still gets to her milk: they come and go. */
const MILK_REACH = 220;
/** px/s from which it is on the move, to the eye. */
const MOVES = 7;
const DEAD = 0x6b4a40;
const WINTER_COAT = 0xf6f7fb;
/** Those who sleep the winter do from when it is this much colder than the place's mean, and burn this much of what they do. */
const WINTER = -0.08;
const ASLEEP = 0.2;
/** Each of its own that it hunts with counts for this much more prey, up to so many. */
const HELPS = 0.32;
const PACK = 4;
/** Of what a leafy plant is at its best to it, what the most demanding one asks for: a bear too has to live on something. */
const PICKY = 24;
/** How soon one of the hungry goes along with one of its own that leaves, a tick. */
const FOLLOWS_ON = 0.1;
/** How far off a fish in deep water is seen, of how far it would be where it is shallow. */
const SUNK = 0.4;
/** Out of breath, it runs again when it has got back this much of its wind. */
const WINDED = 0.25;
/** It goes round what is in its way, water or rock, if it is not much wider than this, px. */
const GOES_ROUND = 72;
const STEPS = 24;
/** How many squares off (calls.js) it hears one that looks for a mate, and it smells its prey. */
const HEARS = 7;
const NOSES = 2;
/** One alone is seen from this much of the area that a big group is, and each of its own round it adds as much again. Nobody
 * smells it from afar either. So the last of a species are the hardest to find. */
const HIDES = 0.16;

export class AnimalState extends Component {
  static ARRAY_SCHEMA = {
    seat: Int32Array, // as a plant's (plant.js)
    species: Uint8Array, // of FAUNA
    line: Uint16Array, // its generation
    tag: Float32Array, // of this one: another in its row has another
    energy: Float32Array,
    water: Float32Array, // 0 to 1
    age: Float32Array, // years
    grown: Float32Array, // 0 to 1
    kg: Float32Array, // what it weighs now
    rests: Float32Array, // years until it can breed again
    breath: Float32Array, // seconds it can still run
    heading: Float32Array, // radians
    vx: Float32Array, // px/s it goes at until its next tick: its walk and the push off its neighbours
    vy: Float32Array,
    mother: Int32Array, // while it lives off her milk; -1: no more
    motherTag: Float32Array,
    homeX: Float32Array,
    homeY: Float32Array,
    moves: Float32Array, // years it still has to get to a new home; 0: it lives in its own
    eats: Uint8Array, // 1 from when it gets hungry until it is full
    wants: Uint8Array, // 1 while it looks for a mate
    runs: Uint8Array, // 1: it ran since its last tick
    dead: Uint8Array, // 1: it is a body
    flesh: Float32Array, // the energy left in it, dead
    hurt: Float32Array, // the energy strikes took from it since its last tick
    foe: Int32Array, // who struck it last
    pack: Uint8Array, // how many of its own it had round it
    knows: Uint8Array, // the species it hunted last, plus 1: it goes for what it knows, and leaves the rare ones be
    food: Int32Array, // the plant, the body or the prey it chose, -1 for none
    does: Uint8Array, // what it does, for the panel: DOES
    pose: Uint8Array, // the picture it wears, plus 1
    place: Uint8Array, // where it is, by who gets there: soil.js's placeOf
    big: Uint8Array, // how big it is drawn, in tenths of its full size
    // What of the soil is in it:
    holdsN: Float32Array,
    holdsP: Float32Array,
    holdsK: Float32Array,
    // The seeds it carries, all of the last plant's:
    seeds: Uint8Array,
    seedKind: Uint8Array,
    seedLine: Uint16Array,
    seedKeeps: Float32Array,
    // From its genes (fauna.js):
    weight: Float32Array,
    burns: Float32Array,
    expense: Float32Array,
    radius: Float32Array,
    speed: Float32Array,
    sprint: Float32Array,
    wind: Float32Array,
    sight: Float32Array,
    bite: Float32Array,
    digests: Float32Array,
    resists: Float32Array,
    coat: Float32Array,
    adult: Float32Array,
    old: Float32Array,
    litter: Float32Array,
    gives: Float32Array,
    hungry: Float32Array,
    spares: Float32Array,
    sweetTooth: Float32Array,
    minds: Float32Array,
    bold: Float32Array,
    fear: Float32Array,
    social: Float32Array,
    home: Float32Array,
    moults: Float32Array,
    tint: Uint32Array,
    // How it looks now:
    white: Uint8Array, // how much of its winter coat it has on, in fifths, plus 1
    worn: Uint32Array, // the colour of it
    shows: Float32Array, // from how far off it is seen on that ground, of how far it could be (cover.js)
  };
}

/** The columns its body fills, each by the name animalBody gives it. */
const FROM_BODY = [
  'weight', 'burns', 'expense', 'radius', 'speed', 'sprint', 'wind', 'sight', 'bite', 'digests', 'resists', 'coat', 'adult', 'old', 'litter',
  'gives', 'hungry', 'spares', 'sweetTooth', 'minds', 'bold', 'fear', 'social', 'home', 'moults', 'tint',
];

export const DOES = ['resting', 'looking for food', 'going to eat', 'eating', 'chasing', 'running away', 'looking for a mate', 'keeping by its mother', 'leaving for a new place', 'going to drink', 'drinking', 'sleeping', 'dead'];
const [RESTS, LOOKS, GOES, EATS, CHASES, FLEES, COURTS, FOLLOWS, LEAVES, SEEKS_WATER, DRINKS, SLEEPS, IS_DEAD] = DOES.keys();

/** The pictures of each species, by what it does and where it faces (art/fauna.py). */
const POSES = FAUNA.map(({ picture, swims }) => ['Still', 'Eat', 'Go', ...(swims ? ['Swim'] : [])].flatMap((act) => ['Side', 'Down', 'Up'].map((view) => `${picture}${act}${view}`)));

/** The genome of the next animal to spawn on this thread, and the body it makes. */
export const nextAnimal = new Uint8Array(ANIMAL_GENES);
const seed = new Uint8Array(PLANT_GENES);
const body = {};

/** What it found when it looked round: the way out, x and y; how many of its own there are, and their middle. */
const seen = { awayX: 0, awayY: 0, own: 0, ownX: 0, ownY: 0, mate: -1, food: -1, leads: -1 };
/** Where those who fly may be: anywhere but off the world. */
const inTheAir = (x, y) => x > 30 && y > 30 && x < WORLD - 30 && y < WORLD - 30;

/** And where the rest are when they have nothing to do there: not in the water. */
function onLand(x, y) {
  if (!walkable(x, y)) return false;
  const plot = plotAt(x, y);
  return plot >= 0 && !freshAt(plot);
}

// What is asked of the cards of all those around, thousands of times a frame: by species, in plain numbers.
const flags = (key) => Uint8Array.from(FAUNA, (card) => (card[key] === true ? 1 : 0));
const HUNTS = flags('hunts');
const SWIMS = flags('swims');
/** Where each may go. */
const GOES_ON = FAUNA.map(({ flies, climbs, swims, wet }) => (wet === true ? underWater : flies === true ? inTheAir : climbs === true ? climbable : swims === true ? swimmable : walkable));
/** Whether one of that species can be put down at (x, y): on land, but for those who cannot live on it. */
export const comesTo = (species, x, y) => (WET[species] === 1 ? underWater(x, y) : walkable(x, y));
/** And whether it gets to who is in each of soil.js's places. */
const GETS_TO = Uint8Array.from(FAUNA.flatMap(({ flies, climbs, swims, wet, fishes }) => [1, flies || swims, flies || climbs, flies || wet || fishes].map((gets) => (gets ? 1 : 0))));
const FLIES = flags('flies');
const WET = flags('wet');
const GUARDS = flags('guards');
const WEIGHS = Float32Array.from(FAUNA, ({ traits }) => traits.weight[0]);

const far2 = (dx, dy) => dx * dx + dy * dy;

export class Animal extends GameObject {
  static components = [SpriteRenderer, Collider, AnimalState];
  static serializable = true;
  static tickInterval = TICK_EVERY;
  /** The frames' dtRatio, smoothed (each logic worker its own). */
  static pace = 1.01;

  /** Its genome is in `nextAnimal`. `age`, of its life, for those of the start; the rest are born. */
  static onSpawned(i, { species = 0, line = 1, energy = 0, age = 0 } = {}) {
    const S = AnimalState;
    Genomes.animals.set(nextAnimal, (i - this.startIndex) * ANIMAL_GENES);
    animalBody(species, nextAnimal, 0, body);
    for (const key of FROM_BODY) S[key][i] = body[key];
    S.seat[i] = i;
    S.species[i] = species;
    S.line[i] = line;
    S.tag[i] = rng();
    S.age[i] = age * body.old;
    S.grown[i] = Math.min(1, S.age[i] / body.adult);
    S.kg[i] = kilos(i);
    S.energy[i] = energy > 0 ? energy : R.holds * S.kg[i] * (0.6 + rng() * 0.3);
    S.water[i] = 0.7 + rng() * 0.3;
    S.rests[i] = rng() * R.rest * body.old;
    S.breath[i] = body.wind;
    S.heading[i] = rng() * Math.PI * 2;
    S.homeX[i] = Transform.x[i];
    S.homeY[i] = Transform.y[i];
    S.vx[i] = S.vy[i] = S.eats[i] = S.wants[i] = S.runs[i] = S.pack[i] = S.moves[i] = S.knows[i] = S.dead[i] = S.flesh[i] = S.hurt[i] = S.seeds[i] = S.pose[i] = S.big[i] = S.place[i] = 0;
    S.holdsN[i] = S.holdsP[i] = S.holdsK[i] = 0;
    S.does[i] = RESTS;
    S.food[i] = S.foe[i] = S.mother[i] = -1;
    SpriteRenderer.setSpritesheet(i, 'fauna');
    SpriteRenderer.setAnchor(i, 0.5, 0.9);
    SpriteRenderer.setAlpha(i, 1);
    S.white[i] = 0;
    S.shows[i] = 1;
    dress(i, plotAt(Transform.x[i], Transform.y[i]));
    pose(i, 0, 0, false);
    size(i);
    // A point in the grid, with a list of whom it sees: the animals and the plants.
    Collider.active[i] = 0;
    Collider.visualRange[i] = body.sight;
  }

  static tickAll(list, count, dtRatio) {
    const S = AnimalState;
    const { energy, age, grown, kg, rests, breath, heading, vx, vy, eats, wants, dead, hurt, foe, radius, speed, does } = S;
    const { x: X, y: Y, active } = Transform;
    const rows = Grid.neighborData;
    // Seconds to their next tick, at the pace the frames come: one short frame must not make a push a leap.
    this.pace += (dtRatio - this.pace) * 0.05;
    const s = (Math.max(this.pace, dtRatio) * TICK_EVERY) / 60;
    // And what goes by between two of them, which adds up to the time there is.
    const due = (this.pace * TICK_EVERY) / 60;
    const years = yearsIn(due);
    const quick = haste();
    /** Seconds, for what it does in them. */
    const h = due * quick;
    const warmer = Clock.warmer[0];
    const living = R.living * Start.cost[0];
    const thirst = R.thirst * Start.thirst[0];
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const x = X[i];
      const y = Y[i];
      const plot = plotAt(x, y);
      const warmth = plot < 0 ? 0.5 : warmOf(plot) + warmer;
      if (dead[i] === 1) {
        decay(i, plot, years, warmth);
        continue;
      }
      const card = FAUNA[S.species[i]];

      // What it spent since its last tick, and what was taken from it.
      const holds = R.holds * kg[i];
      const share = energy[i] / holds;
      const light = kg[i] / S.weight[i];
      const burns = S.burns[i] * Math.sqrt(light) * Math.sqrt(Math.sqrt(light));
      const old = (age[i] += years) / S.old[i];
      const chill = Math.max(0, R.mild - warmth) * (1 - S.coat[i]) * R.cold;
      const went = (Math.sqrt(vx[i] * vx[i] + vy[i] * vy[i]) / quick) * (card.flies ? R.flying : S.runs[i] === 1 ? R.running : 1);
      const asleep = card.sleeps === true && warmer < WINTER && hurt[i] === 0;
      let left = energy[i] - (asleep ? ASLEEP : 1) * living * burns * S.expense[i] * (R.thrift + (1 - R.thrift) * share) * (1 + old * old * old) * (1 + chill) * years;
      left -= R.walking * burns * went * years;
      if (thirst > 0 && !asleep) {
        // The heat dries it, and one with no water left burns itself.
        S.water[i] = Math.max(0, S.water[i] - thirst * (0.5 + warmth) * years);
        if (card.swims === true && plot >= 0 && freshAt(plot)) S.water[i] = 1;
        if (S.water[i] === 0) left -= living * burns * R.parched * years;
      }
      const mother = S.mother[i] < 0 ? -1 : nurse(i, burns, share, years);
      if (mother >= 0 && milk > 0) {
        left += milk;
        sip(i, milk * 3);
      }
      if (grown[i] < 1 && share > 0.3) {
        // It grows, out of what it eats, and slower if it is little.
        const more = Math.min(1 - grown[i], (years / S.adult[i]) * Math.min(1, (share - 0.3) * 3));
        grown[i] += more;
        left -= more * (1 - R.young) * S.weight[i] * R.flesh;
        kg[i] = kilos(i);
        size(i);
      }
      const struck = hurt[i] > 0;
      dress(i, plot);
      // On foot, everybody gets to it.
      const goes = GOES_ON[S.species[i]];
      S.place[i] = goes === underWater ? (placeOf(plot) === DEEP ? DEEP : SUNKEN) : goes === walkable || (goes !== inTheAir && walkable(x, y)) ? LEVEL : placeOf(plot);
      // One that runs is seen by everybody.
      S.shows[i] = S.runs[i] === 1 ? 1 : showsOn(plot, S.worn[i]);
      // Down in the deep, a fish is hard to see whatever it does.
      if (card.wet === true && S.place[i] === DEEP) S.shows[i] *= SUNK;
      if (left - hurt[i] <= 0 || old > 1.7) {
        die(i, struck, left);
        continue;
      }
      energy[i] = left -= hurt[i];
      hurt[i] = 0;
      rests[i] -= years;
      if (left < holds * S.hungry[i]) eats[i] = 1;
      else if (left > holds * R.full) eats[i] = 0;
      if (left > holds * R.spare && grown[i] >= 1 && rests[i] <= 0) wants[i] = 1;
      else if (left < holds * TIRED) wants[i] = 0;
      if (asleep) {
        lieDown(i, card);
        continue;
      }
      if (rng() < R.dungs * years) dung(i, plot);
      if (S.moves[i] > 0) {
        S.moves[i] = far2(S.homeX[i] - x, S.homeY[i] - y) < ARRIVED * ARRIVED ? 0 : Math.max(0, S.moves[i] - years);
        // It did not get there, or there is no way: here will do.
        if (S.moves[i] > 0 && does[i] === LEAVES && vx[i] === 0 && vy[i] === 0 && rng() < 0.2) S.moves[i] = 0;
        if (S.moves[i] === 0 && footing(i, x, y)) {
          S.homeX[i] = x;
          S.homeY[i] = y;
        }
      } else if (share < R.poor && mother < 0 && grown[i] > R.weaned && S.pack[i] > CROWD && rng() < R.leaves * years) moveOut(i, x, y, card);

      const row = Grid.getNeighborOffset(i);
      const end = rows[row];
      lookRound(i, x, y, rows, row, end, card);
      if (struck && foe[i] >= 0 && active[foe[i]] === 1) {
        seen.awayX += (x - X[foe[i]]) * 0.01;
        seen.awayY += (y - Y[foe[i]]) * 0.01;
        // Caught: a bold one strikes back.
        if (dead[foe[i]] === 0) hurt[foe[i]] += strength(i) * S.bold[i] * 0.5 * h;
      }
      const flees = seen.awayX !== 0 || seen.awayY !== 0;
      if (seen.leads >= 0 && S.moves[i] === 0 && mother < 0 && rng() < S.social[i] * FOLLOWS_ON * (1 - share)) goWith(i, seen.leads);
      // Nobody in sight: it goes to the one it hears, unless it is hungry by now.
      if (!flees && wants[i] === 1 && seen.mate < 0 && left > holds * ANSWERS) seen.mate = heard(Calls.courts, S.species[i], x, y, HEARS, (j) => suitsMe(i, j) && canWalk(i, x, y, X[j], Y[j]));
      // After it listened: what is kept of its square may have been the other.
      call(i, S.species[i], x, y, wants[i] === 1);
      // To the water, before it is too late, or when it is by it anyway.
      const dry = S.water[i];
      const drinks = thirst > 0 && !flees && plot >= 0 && Soil.toWater[plot] !== 0 &&
        // The worse of the two first.
        ((dry < R.thirsty + Math.min(0.35, Soil.waterFar[plot] * 0.012) && (dry < share || seen.food < 0)) || (dry < 0.75 && Soil.waterFar[plot] < 4) || (does[i] === DRINKS && dry < 0.98));
      const mate = flees || drinks ? -1 : seen.mate;
      const food = flees || drinks || mate >= 0 ? -1 : seen.food;
      S.food[i] = food;

      // Where it wants to go, and how far before its next tick.
      let wish = heading[i];
      let stride = speed[i] * (0.7 + 0.3 * grown[i]) * h;
      let runs = false;
      let bites = false;
      if (flees) {
        wish = Math.atan2(seen.awayY, seen.awayX);
        // Who has somewhere that the other does not get to goes there.
        if (goes === climbable || goes === swimmable) wish = refuge(x, y, wish, goes === climbable);
        runs = true;
        does[i] = FLEES;
      } else if (drinks) {
        if (Soil.waterFar[plot] <= 1) {
          S.water[i] = Math.min(1, dry + R.drinks * h);
          stride = 0;
          bites = true;
          does[i] = DRINKS;
        } else {
          const to = towardsWater(plot, 3);
          wish = Math.atan2((Math.floor(to / PLOT_SIDE) + 0.5) * PLOT - y, ((to % PLOT_SIDE) + 0.5) * PLOT - x);
          stride *= 1.15;
          does[i] = SEEKS_WATER;
        }
      } else if (mate >= 0) {
        const dx = X[mate] - x;
        const dy = Y[mate] - y;
        const between = Math.sqrt(dx * dx + dy * dy) - radius[i] - radius[mate];
        does[i] = COURTS;
        if (between <= TOUCH) {
          breed(i, mate, x, y);
          stride = 0;
        } else {
          wish = Math.atan2(dy, dx);
          stride = Math.min(stride, between - GAP);
        }
      } else if (food >= 0) {
        const isPlant = food >= Plant.startIndex && food < Plant.endIndex;
        const chases = !isPlant && dead[food] === 0;
        // One that runs is met where it will be.
        const dx = X[food] - x + (chases ? vx[food] * s : 0);
        const dy = Y[food] - y + (chases ? vy[food] * s : 0);
        const d = Math.sqrt(dx * dx + dy * dy);
        const near = radius[i] + (isPlant ? 5 : radius[food] + GAP);
        // It walks up to its prey, and runs when that does, or when it is near enough.
        runs = chases && (does[food] === FLEES || d < S.sight[i] * 0.45);
        does[i] = chases ? CHASES : GOES;
        if (d <= near + (chases ? 9 + LEAP * speed[i] * S.sprint[i] * h : 4)) {
          if (isPlant) graze(i, food, h, card);
          else if (chases) strike(i, food, h);
          else tear(i, food, h, card);
          bites = !chases;
          if (bites) {
            stride = 0;
            does[i] = EATS;
          }
        }
        wish = Math.atan2(dy, dx);
        stride = Math.min(runs ? Infinity : stride, Math.max(0, d - near));
      } else if (S.moves[i] > 0) {
        // On its way to a new home, it does not stop but to eat.
        wish = Math.atan2(S.homeY[i] - y, S.homeX[i] - x);
        stride *= 1.25;
        does[i] = LEAVES;
      } else if (mother >= 0) {
        const dx = X[mother] - x;
        const dy = Y[mother] - y;
        const d = Math.sqrt(dx * dx + dy * dy);
        wish = Math.atan2(dy, dx);
        stride = Math.min(stride * 1.3, Math.max(0, d - radius[mother] - 22));
        does[i] = FOLLOWS;
      } else if (eats[i] === 1 && card.eats.grubs > 0 && plot >= 0 && (goes === inTheAir ? walkable : goes)(x, y) && litter(Soil.ground, plot * NUMBERS) > R.wormy) {
        // Nothing in sight, but there may be something in the ground.
        const rich = Math.min(1, litter(Soil.ground, plot * NUMBERS) * 8);
        rot(Soil.ground, plot * NUMBERS, Math.min(0.5, R.turns * h));
        const got = R.grubs * card.eats.grubs * rich * S.burns[i] * h;
        energy[i] = Math.min(holds, left + got);
        ate(S.species[i], foodOf.grubs, got);
        stride = 0;
        bites = true;
        does[i] = EATS;
      } else if (eats[i] === 1) {
        // Nothing in sight. Who hunts goes to the nearest it can smell; and the rest on, and towards where more grows.
        const prey = card.hunts ? scented(i, x, y) : -1;
        if (prey >= 0) wish = Math.atan2(Y[prey] - y, X[prey] - x);
        else {
          wish += (rng() - 0.5) * 0.35;
          const side = rng() < 0.5 ? 0.9 : -0.9;
          if (greenAlong(x, y, wish + side, card) > greenAlong(x, y, wish, card)) wish += side;
        }
        does[i] = LOOKS;
      } else if (card.swims === true && plot >= 0 && Soil.waterFar[plot] > 0 && Soil.toWater[plot] !== 0 && !freshAt(plot)) {
        // All is well, and better on the water.
        const to = towardsWater(plot, 3);
        wish = Math.atan2((Math.floor(to / PLOT_SIDE) + 0.5) * PLOT - y, ((to % PLOT_SIDE) + 0.5) * PLOT - x);
        does[i] = RESTS;
      } else {
        // All is well: it stands for a while, and strolls for a while, with its own, and not far from home.
        const stood = vx[i] * vx[i] + vy[i] * vy[i] < 9;
        if (rng() < (stood ? 0.94 : 0.12) && (card.swims === true ? freshAt(plot) || Soil.toWater[plot] === 0 : card.climbs === true || onLand(x, y))) stride = 0;
        else {
          wish = strolls(i, x, y, wish);
          stride *= card.flies ? 0.8 : 0.5;
        }
        does[i] = RESTS;
      }
      // The water is slow to wade through.
      if (plot >= 0 && card.flies !== true && card.swims !== true && freshAt(plot)) stride *= 0.6;
      // It runs while its wind lasts, and gets it back at three times the time.
      if (runs && breath[i] > (S.runs[i] === 1 ? 0 : WINDED * S.wind[i])) {
        const most = speed[i] * S.sprint[i] * (0.7 + 0.3 * grown[i]) * h;
        stride = flees ? most : Math.min(most, stride);
        breath[i] -= h;
        // Out of it, it has to stop for a while.
        if (breath[i] <= 0) breath[i] = -0.35 * S.wind[i];
      } else {
        runs = false;
        stride = Math.min(stride, speed[i] * 1.15 * h);
        breath[i] = Math.min(S.wind[i], breath[i] + h / 3);
      }
      S.runs[i] = runs ? 1 : 0;

      // One that a slow frame carried off the land looks farther, and walks back.
      const can = goes === walkable && does[i] === RESTS && plot >= 0 && !freshAt(plot) ? onLand : goes;
      const footed = can(x, y);
      let wx = 0;
      let wy = 0;
      if (stride > 0) {
        const far = (food >= 0 || mate >= 0) && footed ? stride : stride + (footed ? LOOK : LOOK_BACK);
        // One in the middle of a lake whose ice is gone looks farther and farther.
        for (let t = 0; t < TURNS.length * (footed ? 1 : 4); t++) {
          const a = wish + TURNS[t % TURNS.length];
          const ux = Math.cos(a);
          const uy = Math.sin(a);
          const off = far + Math.floor(t / TURNS.length) * 90;
          // Where it will be at its next tick too: a corner may be nearer than that.
          if (!can(x + ux * off, y + uy * off) || (footed && !can(x + ux * stride, y + uy * stride))) continue;
          wx = ux * stride;
          wy = uy * stride;
          heading[i] = a;
          break;
        }
      } else heading[i] = wish;

      keepApart(i, x, y, wx, wy, s, rows, row, end, footed, can);
      pose(i, vx[i], vy[i], bites);
    }
  }
}

/** The energy nurse found for the last one it was asked for. */
let milk = 0;

/** What its mother gives i, in `milk`: as much as it takes, while she can spare it. Returns her, or -1 when it is on its own. */
function nurse(i, burns, share, years) {
  const { mother, motherTag, tag, dead, grown, energy, kg } = AnimalState;
  const m = mother[i];
  milk = 0;
  const card = FAUNA[AnimalState.species[i]];
  if (grown[i] >= (card.hunts === true ? R.hunts : R.weaned)) {
    // On its own: most go to look for a place of theirs, and those of one mind with their home stay round it.
    if (rng() < (1 - AnimalState.home[i] * 0.6) * (1 - AnimalState.social[i] * 0.8)) moveOut(i, Transform.x[i], Transform.y[i], card);
    return (mother[i] = -1);
  }
  if (Transform.active[m] === 0 || tag[m] !== motherTag[i] || dead[m] === 1) return (mother[i] = -1);
  const near = far2(Transform.x[m] - Transform.x[i], Transform.y[m] - Transform.y[i]) < MILK_REACH * MILK_REACH;
  if (near && share < 0.9 && energy[m] > R.holds * kg[m] * 0.35) energy[m] -= milk = R.milk * burns * years;
  return m;
}

/** It leaves for another place: of some it might go to, the one with the most to eat. */
function moveOut(i, x, y) {
  const { homeX, homeY, moves, heading, species } = AnimalState;
  let most = -1;
  for (let n = 0; n < 7; n++) {
    const a = rng() * Math.PI * 2;
    const d = MOVES_FROM + rng() * (MOVES_TO - MOVES_FROM);
    const hx = x + Math.cos(a) * d;
    const hy = y + Math.sin(a) * d;
    if (!footing(i, hx, hy) || !canWalk(i, x, y, hx, hy)) continue;
    const far = Soil.waterFar[plotAt(hx, hy)];
    // Not out of reach of the water.
    const good = plenty(hx, hy, FAUNA[species[i]]) * (Start.thirst[0] === 0 || WET[species[i]] === 1 || far < 22 ? 1 : far < 45 ? 0.5 : 0.15);
    if (good <= most) continue;
    most = good;
    homeX[i] = hx;
    homeY[i] = hy;
    heading[i] = a;
    moves[i] = R.moving;
  }
}

/** The way to the nearest place that only who climbs or swims gets to, if it is not through whom it runs from; else, `away`. */
function refuge(x, y, away, climbs) {
  let second = away;
  for (let far = 60; far <= 300; far += 80) {
    for (let k = 0; k < 7; k++) {
      // Straight away first, and then more and more to the sides.
      const a = away + (((k + 1) >> 1) * (k % 2 === 0 ? 0.42 : -0.42));
      const plot = plotAt(x + Math.cos(a) * far, y + Math.sin(a) * far);
      if (plot < 0) continue;
      if (placeOf(plot) === (climbs ? STEEP : DEEP)) return a;
      // Where it is shallow they wade in after it, but the deep is that way.
      if (!climbs && second === away && freshAt(plot)) second = a;
    }
  }
  return second;
}

/** It goes along with j, which is on its way to a new home. */
function goWith(i, j) {
  const { homeX, homeY, moves } = AnimalState;
  homeX[i] = homeX[j] + (rng() - 0.5) * 160;
  homeY[i] = homeY[j] + (rng() - 0.5) * 160;
  if (!footing(i, homeX[i], homeY[i])) [homeX[i], homeY[i]] = [homeX[j], homeY[j]];
  moves[i] = R.moving;
}

/** Whether i can live round (x, y). */
const footing = (i, x, y) => inTheAir(x, y) && comesTo(AnimalState.species[i], x, y);

/** Whether i gets from (x, y) to (tx, ty): over water or rock only if it flies, but a short way, which it goes round. */
function canWalk(i, x, y, tx, ty) {
  const can = GOES_ON[AnimalState.species[i]];
  if (can === inTheAir) return true;
  const steps = Math.ceil(Math.sqrt(far2(tx - x, ty - y)) / STEPS);
  let off = 0;
  for (let k = 1; k <= steps; k++) {
    const px = x + ((tx - x) * k) / steps;
    const py = y + ((ty - y) * k) / steps;
    off = can(px, py) ? 0 : off + STEPS;
    // A river has no end to go round.
    if (off > GOES_ROUND || (off > 0 && can !== underWater && underWater(px, py))) return false;
  }
  return true;
}

/** It has young ones' weight at birth, and its own once it is grown. */
const kilos = (i) => AnimalState.weight[i] * (R.young + (1 - R.young) * AnimalState.grown[i]);
/** What its strikes take a second. */
const strength = (i) => R.strikes * AnimalState.bite[i] * AnimalState.burns[i];
const genesOf = (i) => (i - Animal.startIndex) * ANIMAL_GENES;

/**
 * Goes once over whom it sees, and writes in `seen`: whom it has to run from and where to, its own, the nearest that looks for a
 * mate too, and what feeds it most for the way there: leaves, ripe fruit, bodies, or somebody to hunt.
 */
function lookRound(i, x, y, rows, row, end, card) {
  const S = AnimalState;
  const { species, dead, kg, sight, wants, eats, flesh, does, food, vx, vy } = S;
  const { x: X, y: Y, active } = Transform;
  const plants = Plant.startIndex;
  const plantsEnd = Plant.endIndex;
  const mine = species[i];
  const hungry = eats[i] === 1;
  const courts = wants[i] === 1;
  const fears = (S.fear[i] * sight[i]) ** 2;
  const sees = sight[i] * sight[i] * 1.2;
  const meat = card.eats.meat > 0;
  const hunts = card.hunts === true;
  const { keen = 1 } = card;
  const dares = most(i);
  const had = food[i];
  let near = Infinity;
  let best = 0;
  let helps = -1;
  seen.awayX = seen.awayY = seen.own = seen.ownX = seen.ownY = 0;
  seen.mate = seen.food = seen.leads = -1;
  for (let n = 1; n <= end; n++) {
    const j = rows[row + n];
    if (active[j] === 0) continue;
    const dx = X[j] - x;
    const dy = Y[j] - y;
    const d2 = dx * dx + dy * dy;
    let feeds = 0;
    if (j >= plants && j < plantsEnd) {
      if (!hungry || d2 > sees || GETS_TO[mine * PLACES + PlantState.place[j]] === 0) continue;
      feeds = tastes(i, j, card);
    } else if (species[j] === mine) {
      if (dead[j] === 1 || j === i) continue;
      seen.own++;
      seen.ownX += dx;
      seen.ownY += dy;
      if (does[j] === CHASES && S.social[i] > 0.5) helps = food[j];
      if (S.moves[j] > 0) seen.leads = j;
      if (courts && d2 < near && suitsMe(i, j) && canWalk(i, x, y, X[j], Y[j])) {
        near = d2;
        seen.mate = j;
      }
      continue;
    } else if (dead[j] === 1) {
      if (hungry && meat && flesh[j] > 3 && GETS_TO[mine * PLACES + S.place[j]] === 1) feeds = flesh[j] * 1.3;
    } else {
      const theirs = species[j];
      // One that is after somebody is feared from far, and one that goes by, from near: from very near, if it goes by up there.
      const alarm = does[j] === CHASES ? 1 : FLIES[theirs] === 1 ? 0.06 : 0.35;
      if (HUNTS[theirs] === 1 && d2 < fears * alarm * S.shows[j] * S.shows[j] && kg[j] > kg[i] * 0.6 && GETS_TO[theirs * PLACES + S.place[i]] === 1 && does[j] !== SLEEPS) {
        seen.awayX -= dx / (d2 + 1);
        seen.awayY -= dy / (d2 + 1);
      }
      const aloft = FLIES[theirs] === 1 && vx[j] * vx[j] + vy[j] * vy[j] > MOVES * MOVES;
      // Those who hunt leave each other alone, alive. And one with none of its own round it lies low.
      if (hungry && hunts && HUNTS[theirs] === 0 && d2 < sees * S.shows[j] * S.shows[j] * Math.min(1, HIDES * keen * (1 + S.pack[j])) && stands(j) < dares && (!aloft || FLIES[mine] === 1) && GETS_TO[mine * PLACES + S.place[j]] === 1) feeds = R.flesh * kg[j] * known(i, j) * S.shows[j];
    }
    if (feeds <= 0) continue;
    // What it chose before is worth more, and much more if it runs: it does not waver. And each has its own whims, so a group that sees the same
    // plants does not queue for one of them.
    const worth = (feeds * (j === had ? (j < plantsEnd && j >= plants ? 1.6 : 3) : whim(i, j))) / (Math.sqrt(d2) + 34);
    if (worth > best) {
      best = worth;
      seen.food = j;
    }
  }
  S.pack[i] = Math.min(255, seen.own);
  // All after the same one, if there is enough of it for all.
  if (helps >= 0 && hungry && hunts && active[helps] === 1 && helps >= Animal.startIndex && dead[helps] === 0 && GETS_TO[mine * PLACES + S.place[helps]] === 1 && kg[helps] > kg[i] * 0.4) seen.food = helps;
}

/** The most that one it can bring down weighs: a bold one dares with a bigger one, and so does one that is not alone. */
const most = (i) => AnimalState.kg[i] * (0.5 + AnimalState.bold[i]) * (1 + HELPS * Math.min(PACK, AnimalState.pack[i]) * AnimalState.social[i]);

/**
 * And what one weighs to who hunts it: its own weight, and if it is of those who close ranks, part of that of those round it. So
 * a lamb in its flock is out of a fox's reach, and out of it, lost.
 */
function stands(j) {
  const { kg, pack, social, species } = AnimalState;
  const theirs = species[j];
  return GUARDS[theirs] === 1 ? kg[j] + WEIGHS[theirs] * HELPS * Math.min(PACK, pack[j]) * social[j] : kg[j];
}
/** How much more it goes for those it knows how to hunt, and less for those that are a mouthful: they are for the small hunters. */
function known(i, j) {
  const { knows, species, kg } = AnimalState;
  return (knows[i] === species[j] + 1 ? 1.6 : 0.6) * (kg[j] < kg[i] * 0.28 ? 0.3 : 1);
}

/** How far apart two genomes may be and still breed: farther where they change more, or no family would be of one kind. */
export const breedsWithin = () => GENE_RULES.apart * Math.max(0.6 + 2 * Clock.mutation[0], 0.4 + 0.6 * Start.variety[0]);

/** Whether j is a mate for i: of its species, looking for one as well, and not too far from it in their genes. */
function suitsMe(i, j) {
  const { species, wants, dead } = AnimalState;
  if (j === i || species[j] !== species[i] || wants[j] !== 1 || dead[j] === 1) return false;
  return apart(Genomes.animals, genesOf(i), Genomes.animals, genesOf(j), ANIMAL_GENES) < breedsWithin();
}

/** 0.65 to 1.35, always the same for these two. */
const whim = (i, j) => 0.65 + (Math.imul(i ^ Math.imul(j, 0x9e3779b1), 0x85ebca6b) >>> 16) / 93622;

/** What it has to get off a plant to go for it. The hungrier it is, the less it asks. */
const least = (i, { leaves }) => Math.min(R.mouthful * AnimalState.burns[i], PICKY * leaves * AnimalState.digests[i]) * (AnimalState.moves[i] > 0 ? 1.2 : 1) * Math.min(1, (AnimalState.energy[i] / (R.holds * AnimalState.kg[i])) * 4);

/** Of a fruit, what a gut like its gets: more than of leaves. */
const juicy = (i) => 0.55 + 0.48 * AnimalState.digests[i];

/** What plant j seems to be worth to it, by its own taste. */
function tastes(i, j, { eats }) {
  const { digests, sweetTooth, minds } = AnimalState;
  let worth = 0;
  if (eats.fruit > 0 && offers(j, eats)) {
    worth = fruitOf(j) * eats.fruit * juicy(i) * (0.7 + sweetTooth[i] * PlantState.sweet[j]) * (1 - minds[i] * fruitPoison(j));
  }
  if (eats.leaves > 0) {
    const leaves = Math.min(70, leavesOf(j) * (PlantState.life[j] - keepsOff(i, j, eats))) * eats.leaves * digests[i] * digestible(j, eats) * (1 - minds[i] * PlantState.poison[j]);
    // What is left of a plant that others ate of is not worth the walk: where there is only that, it goes elsewhere.
    if (leaves > worth && leaves > least(i, eats)) worth = leaves;
  }
  return worth;
}

/** The share of plant j that it leaves: what it spares, with little energy left less, and what it cannot get to. */
function keepsOff(i, j, eats) {
  const { spares, energy, kg } = AnimalState;
  return Math.max(outOfReach(j, eats), eats.roots === true ? 0 : spares[i] * Math.min(1, (energy[i] / (R.holds * kg[i])) * 3.5));
}

/** It eats of plant j: a ripe fruit if there is one, else its leaves. */
function graze(i, j, s, { eats }) {
  const { energy, kg, burns, bite, digests, resists } = AnimalState;
  const most = R.holds * kg[i];
  const harm = (1 - resists[i]) * R.poison;
  if (eats.fruit > 0 && offers(j, eats)) {
    pocket(i, j);
    const got = biteFruit(j);
    energy[i] = Math.min(most, energy[i] + got * eats.fruit * juicy(i) * (1 - fruitPoison(j) * harm) * R.feeds);
    sip(i, got * 1.5);
    ate(AnimalState.species[i], foodOf.plant(PlantState.species[j]), got);
  } else if (eats.leaves > 0) {
    const spared = keepsOff(i, j, eats);
    if (PlantState.life[j] <= spared) return;
    // Of what goes to seed it takes seeds too.
    if (PlantState.hangs[j] > 0 && PlantState.ripe[j] >= 1 && rng() < 0.4) pocket(i, j);
    const good = eats.leaves * digests[i] * digestible(j, eats) * (1 - PlantState.poison[j] * harm);
    const got = biteLeaves(j, R.chews * burns[i] * bite[i] * s, spared);
    energy[i] = Math.min(most, energy[i] + got * good * R.feeds);
    // There is water in the leaves too, where it rains.
    sip(i, got * wetOf(PlantState.plot[j]));
    if (got > 0) ate(AnimalState.species[i], foodOf.plant(PlantState.species[j]), got * good);
  } else return;
  AnimalState.holdsN[i] += bitten[0];
  AnimalState.holdsP[i] += bitten[1];
  AnimalState.holdsK[i] += bitten[2];
}

/** The water there is in so much food. */
function sip(i, food) {
  const { water, kg } = AnimalState;
  water[i] = Math.min(1, water[i] + (food * R.juice) / (R.holds * kg[i]));
}

/** It carries seeds of plant j. */
function pocket(i, j) {
  const { seeds, seedKind, seedLine, seedKeeps } = AnimalState;
  seedOf(j, seed);
  Genomes.seeds.set(seed, (i - Animal.startIndex) * PLANT_GENES);
  seedKind[i] = PlantState.species[j];
  seedLine[i] = PlantState.line[j] + 1;
  seedKeeps[i] = PlantState.keeps[j];
  seeds[i] = Math.min(POUCH, seeds[i] + 2);
}

/** Some of what it took from the soil goes back to it, wherever it is, and a seed or two with it. */
function dung(i, plot) {
  if (plot < 0) return;
  const { holdsN, holdsP, holdsK, seeds, seedKind, seedKeeps, seedLine } = AnimalState;
  feed(plot, holdsN[i] * R.dung, holdsP[i] * R.dung, holdsK[i] * R.dung);
  holdsN[i] *= 1 - R.dung;
  holdsP[i] *= 1 - R.dung;
  holdsK[i] *= 1 - R.dung;
  if (seeds[i] === 0) return;
  seeds[i]--;
  Census.dropped.add(1);
  dropSeed(plot, seedKind[i], Genomes.seeds, (i - Animal.startIndex) * PLANT_GENES, seedKeeps[i], seedLine[i], rng);
}

/** It strikes j, which counts it at its next tick (two strikes of one instant on two workers may count as one). */
function strike(i, j, s) {
  AnimalState.hurt[j] += strength(i) * s;
  AnimalState.foe[j] = i;
  AnimalState.knows[i] = AnimalState.species[j] + 1;
}

/** It eats of j's body, and what was in it goes on in the eater. */
function tear(i, j, s, { eats }) {
  const { energy, kg, burns, bite, digests, flesh, holdsN, holdsP, holdsK } = AnimalState;
  const got = Math.min(flesh[j], R.tears * burns[i] * bite[i] * s);
  const part = flesh[j] > 0 ? got / flesh[j] : 0;
  flesh[j] -= got;
  move(holdsN, i, j, part);
  move(holdsP, i, j, part);
  move(holdsK, i, j, part);
  energy[i] = Math.min(R.holds * kg[i], energy[i] + got * eats.meat * digests[i]);
  sip(i, got * 0.6);
  if (got > 0) ate(AnimalState.species[i], foodOf.animal(AnimalState.species[j]), got);
}

/** That part of what j has of it goes to i. */
function move(holds, i, j, part) {
  const some = holds[j] * part;
  holds[j] -= some;
  holds[i] += some;
}

/** It falls: from here on it is a body. */
function die(i, killed, left) {
  const { dead, flesh, energy, wants, eats, vx, vy, kg, does, food, worn } = AnimalState;
  const { species, foe } = AnimalState;
  if (killed) {
    Census.killed.add(1);
    if (foe[i] >= 0) ends(species[i], species[foe[i]]);
  } else if (AnimalState.age[i] > AnimalState.old[i]) {
    Census.aged.add(1);
    ends(species[i], AGE);
  } else {
    Census.starved.add(1);
    ends(species[i], Start.thirst[0] > 0 && AnimalState.water[i] === 0 ? THIRST : HUNGER);
  }
  Census.bodies.add(1);
  dead[i] = 1;
  does[i] = IS_DEAD;
  food[i] = -1;
  // One that starved is thin.
  flesh[i] = R.flesh * kg[i] * (killed ? 1 : 0.55) + Math.max(0, left) * 0.7;
  energy[i] = wants[i] = eats[i] = vx[i] = vy[i] = 0;
  Collider.visualRange[i] = 0;
  SpriteRenderer.setAnimation(i, `${FAUNA[AnimalState.species[i]].picture}Dead`);
  SpriteRenderer.setTint(i, blend(worn[i], DEAD, 0.45));
}

/** A body's tick: it goes little by little, and when nothing is left what was in it goes to the soil. */
function decay(i, plot, years, warmth) {
  const { flesh, kg, holdsN, holdsP, holdsK } = AnimalState;
  flesh[i] -= R.rots * R.flesh * kg[i] * Math.max(0.15, warmth * 2) * years;
  if (flesh[i] > 2) return;
  if (plot >= 0) feed(plot, holdsN[i], holdsP[i], holdsK[i]);
  Census.bodies.add(-1);
  Animal.despawn(i);
}

/** A litter of i and j, beside i. Each gives part of its energy: as many are born as it is enough for. */
function breed(i, j, x, y) {
  const { radius, energy, weight, gives, litter, wants, rests, species, line, homeX, homeY, home } = AnimalState;
  // No room for more: they try again later.
  if (Animal.activeCount > MAX_ANIMALS - 64) {
    wants[i] = 0;
    rests[i] = R.rest * AnimalState.old[i];
    return;
  }
  const mine = gives[i] * energy[i];
  const its = gives[j] * energy[j];
  const most = Math.max(1, Math.round((litter[i] + litter[j]) / 2));
  // What a body of its size takes, and something to start with.
  const each = R.young * weight[i] * (R.flesh + R.holds * 0.55);
  const born = Math.min(most, Math.floor((mine + its) / each));
  if (born < 1) return;
  const can = GOES_ON[species[i]];
  let here = 0;
  for (let n = 0; n < born * 3 && here < born; n++) {
    const a = rng() * Math.PI * 2;
    const px = x + Math.cos(a) * radius[i] * 2;
    const py = y + Math.sin(a) * radius[i] * 2;
    if (!can(px, py)) continue;
    mutate(cross(Genomes.animals, genesOf(i), Genomes.animals, genesOf(j), nextAnimal), Clock.mutation[0], rng);
    const young = Animal.spawnIndex({ x: px, y: py, species: species[i], line: line[i] + 1, energy: R.young * weight[i] * R.holds * 0.55 });
    if (young < 0) break;
    here++;
    Census.born.add(1);
    AnimalState.mother[young] = i;
    AnimalState.motherTag[young] = AnimalState.tag[i];
    // Those who keep to a place hand it on.
    if (rng() < home[i]) {
      homeX[young] = homeX[i];
      homeY[young] = homeY[i];
    }
  }
  const spent = (here * each) / (mine + its);
  // The other's energy from here: its own tick may be writing it on another worker, and then it gives nothing this once.
  energy[i] -= mine * spent;
  energy[j] -= its * spent;
  wants[i] = wants[j] = 0;
  rests[i] = R.rest * AnimalState.old[i];
  rests[j] = R.rest * AnimalState.old[j];
}

/** Where it strolls to when all is well: on, with its own if it is one for company, and home if it is one for that. */
function strolls(i, x, y, wish) {
  const { social, home, homeX, homeY } = AnimalState;
  let ux = Math.cos(wish) * 0.8 + (rng() - 0.5) * 0.9;
  let uy = Math.sin(wish) * 0.8 + (rng() - 0.5) * 0.9;
  if (seen.own > 0) {
    const d = Math.sqrt(far2(seen.ownX, seen.ownY)) / seen.own;
    // Near enough, it is with them already.
    if (d > 26) {
      ux += (seen.ownX / seen.own / d) * social[i];
      uy += (seen.ownY / seen.own / d) * social[i];
    }
  }
  const hx = homeX[i] - x;
  const hy = homeY[i] - y;
  const away = Math.sqrt(hx * hx + hy * hy);
  if (away > R.roams) {
    ux += (hx / away) * home[i] * 1.6;
    uy += (hy / away) * home[i] * 1.6;
  }
  return Math.atan2(uy, ux);
}

/** What there is for that species on plant j, 0 to 1; and for a hunter, for those it hunts. */
function feeds(j, { eats, hunts }) {
  if (offers(j, eats)) return 1;
  return eats.leaves > 0 || hunts === true ? (1 - outOfReach(j, eats)) * digestible(j, eats) * PlantState.life[j] : 0;
}

/** How much there is to eat for it round a place: of who hunts, the same, for there will be the others. */
function plenty(x, y, card) {
  let green = 0;
  for (let n = 0; n < 14; n++) {
    const plot = plotAt(x + (rng() - 0.5) * 520, y + (rng() - 0.5) * 520);
    const j = plot < 0 ? -1 : plantOn(plot);
    if (j >= 0) green += feeds(j, card);
    if (card.eats.grubs > 0 && plot >= 0) green += Math.min(1, litter(Soil.ground, plot * NUMBERS) * 8) * card.eats.grubs * 0.5;
  }
  return green;
}

/** How much of what grows that way is for it. */
function greenAlong(x, y, a, card) {
  const ux = Math.cos(a);
  const uy = Math.sin(a);
  let green = 0;
  for (let n = 0; n < SMELLS.length; n++) {
    const plot = plotAt(x + ux * SMELLS[n], y + uy * SMELLS[n]);
    const j = plot < 0 ? -1 : plantOn(plot);
    if (j >= 0) green += feeds(j, card);
  }
  return green;
}

/** Of those whose smell gets to it and it can bring down, the one that is most worth the way, or -1. */
function scented(i, x, y) {
  let found = -1;
  let best = 0;
  const dares = most(i);
  for (let species = 0; species < FAUNA.length; species++) {
    if (FAUNA[species].hunts === true || FAUNA[species].flies === true) continue;
    const j = heard(Calls.is, species, x, y, NOSES, (k) => AnimalState.species[k] === species && AnimalState.dead[k] === 0 && AnimalState.pack[k] > 1 && stands(k) < dares && GETS_TO[AnimalState.species[i] * PLACES + AnimalState.place[k]] === 1 && canWalk(i, x, y, Transform.x[k], Transform.y[k]));
    if (j < 0) continue;
    const worth = (AnimalState.kg[j] * known(i, j)) / (Math.sqrt(far2(Transform.x[j] - x, Transform.y[j] - y)) + 300);
    if (worth > best) [best, found] = [worth, j];
  }
  return found;
}

/**
 * Its velocity until its next tick: where it goes, (wx, wy), and off whoever would stand too close there. Where it and each
 * neighbour will be: if they would, it gives half of the way, and the neighbour the other half when it decides.
 */
function keepApart(i, x, y, wx, wy, s, rows, row, end, dry, can) {
  const { radius, vx, vy, dead, species } = AnimalState;
  const { x: X, y: Y, active } = Transform;
  const plants = Plant.startIndex;
  const plantsEnd = Plant.endIndex;
  const flies = FLIES[species[i]];
  const wet = WET[species[i]];
  const mine = radius[i] + GAP;
  const toX = x + wx;
  const toY = y + wy;
  let px = 0;
  let py = 0;
  for (let n = 1; n <= end; n++) {
    const j = rows[row + n];
    if ((j >= plants && j < plantsEnd) || active[j] === 0 || dead[j] === 1) continue;
    // Who flies is over the rest, and who is under the water, under them.
    if (FLIES[species[j]] !== flies || WET[species[j]] !== wet) continue;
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
  if (!dry || can(toX + px, toY + py)) {
    vx[i] = (wx + px) / s;
    vy[i] = (wy + py) / s;
  } else if (can(toX, toY)) {
    vx[i] = wx / s;
    vy[i] = wy / s;
  } else {
    vx[i] = 0;
    vy[i] = 0;
  }
}

/** Its coat, whiter in the winter if it is one that moults. */
function dress(i, plot) {
  const { white, moults, tint, worn } = AnimalState;
  const now = Math.round(moults[i] * wintry(plot) * 5) + 1;
  if (now === white[i]) return;
  white[i] = now;
  worn[i] = blend(tint[i], WINTER_COAT, (now - 1) / 5);
  SpriteRenderer.setTint(i, worn[i]);
}

/** It sleeps where it is. */
function lieDown(i, { picture }) {
  const { vx, vy, does, food } = AnimalState;
  vx[i] = vy[i] = 0;
  food[i] = -1;
  if (does[i] === SLEEPS) return;
  does[i] = SLEEPS;
  AnimalState.pose[i] = 0;
  SpriteRenderer.setAnimation(i, `${picture}Sleep`);
}

/** Whether it is on the water, and not on its ice. */
function afloat(i) {
  const plot = plotAt(Transform.x[i], Transform.y[i]);
  return plot >= 0 && freshAt(plot) && warmOf(plot) + Clock.warmer[0] >= SNOW - 0.03;
}

/** Its picture, by where it goes and what it does. */
function pose(i, vx, vy, bites) {
  const { heading, species, runs } = AnimalState;
  const moves = vx * vx + vy * vy > MOVES * MOVES;
  const a = heading[i];
  const dx = moves ? vx : Math.cos(a);
  const dy = moves ? vy : Math.sin(a);
  const view = Math.abs(dx) > Math.abs(dy) * 0.8 ? 0 : dy > 0 ? 1 : 2;
  const act = SWIMS[species[i]] === 1 && WET[species[i]] === 0 && afloat(i) ? 3 : moves ? 2 : bites ? 1 : 0;
  const now = act * 3 + view + (view === 0 && dx < 0 ? 12 : 0) + (runs[i] === 1 ? 24 : 0);
  if (AnimalState.pose[i] === now + 1) return;
  AnimalState.pose[i] = now + 1;
  SpriteRenderer.setAnimation(i, POSES[species[i]][act * 3 + view]);
  SpriteRenderer.setAnimationSpeed(i, act === 2 ? (runs[i] === 1 ? PACE.runs : PACE.walks) : act === 3 ? PACE.swims : PACE.eats);
  SpriteRenderer.setFlip(i, view === 0 && dx < 0);
}
/** How fast the pictures go by. */
const PACE = { walks: 0.13, runs: 0.26, eats: 0.05, swims: 0.06 };

/** Drawn as big as it is by now. */
function size(i) {
  const { species, weight, grown, big } = AnimalState;
  const now = Math.round(4 + 6 * grown[i]);
  if (now === big[i]) return;
  big[i] = now;
  const { drawn = 1 } = FAUNA[species[i]];
  const scale = SCALE * drawn * Math.cbrt(weight[i] / FAUNA[species[i]].traits.weight[0]) * (now / 10);
  SpriteRenderer.setScale(i, scale);
}
