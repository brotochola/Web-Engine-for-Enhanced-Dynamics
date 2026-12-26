// beasts.js: the animals of the farm. The ducks and the sheep are yours: by day they go about the yard and the field and eat the
// weeds, never what you sowed, and what they leave feeds the plot where they are. One that has eaten has something for you: an
// egg each morning, wool every third. The rabbits are nobody's: they come out of the wild at dawn and at dusk, to what is
// sown and green. They run from who comes near, and keep away from a scarecrow.

import { FLORA } from './crops.js';
import { dayOfSeason, hourNow, today } from './clock.js';
import { FLEECED, Farm, FULL, PLAYING, RAID, give, tell } from './farm.js';
import { EGG, WOOL } from './items.js';
import { walkable } from './land.js';
import { FIELD, YARD, plotOf, within } from './place.js';
import { PlantState, uproot } from './plant.js';
import { PLOT, PLOTS, PLOT_SIDE, Soil, feed, plantOn, plotAt, plotX, plotY } from './soil.js';

const { Component, GameObject, SpriteRenderer, Transform, rng } = WEED;

export const [DUCK, SHEEP] = [0, 1];
/** `takes`: what it eats a day, to have something; `every`: days between two; `eats`: the weeds it does. */
export const KINDS = [
  { picture: 'duck', name: 'Duck', many: 'ducks', price: 220, most: 6, pace: 34, takes: 1, every: 1, gives: EGG, worth: 46, eats: (j) => PlantState.life[j] < 0.75, dung: 0.012 },
  { picture: 'sheep', name: 'Sheep', many: 'sheep', price: 700, most: 4, pace: 30, takes: 2, every: 3, gives: WOOL, worth: 210, eats: (j) => ['Grass', 'Clover', 'Wild flower', 'Thistle'].includes(FLORA[PlantState.species[j]].name), dung: 0.022 },
];
/** By night they do not go about. */
const SLEEPS = [20.4, 5.6];

export class BeastState extends Component {
  static ARRAY_SCHEMA = {
    kind: Uint8Array,
    ready: Uint8Array, // 1: it has something to give
    waits: Uint8Array, // days until it may have again
    fed: Float32Array, // of what it needs today
  };
}

const VIEWS = ['Side', 'Down', 'Up'];
/** Draws an animal: `act` of Still, Eat or Go, and the way it looks. */
function wear(self, picture, act, k) {
  const view = Math.abs(self.dx) > Math.abs(self.dy) * 0.8 ? 0 : self.dy > 0 ? 1 : 2;
  const key = `${picture}${act}${VIEWS[view]}`;
  if (self.shown === key + k && self.flip === (view === 0 && self.dx < 0)) return;
  self.shown = key + k;
  self.flip = view === 0 && self.dx < 0;
  SpriteRenderer.setSprite(self.index, 'livestock', key, k);
  SpriteRenderer.setFlip(self.index, self.flip);
}

const open = (x, y) => {
  const plot = plotAt(x, y);
  return plot >= 0 && walkable(x, y) && Soil.who[plot] !== 1;
};

/** Steps towards its goal: true once it is there, or cannot go on. */
function go(self, pace, ms) {
  const dx = self.gx - self.x;
  const dy = self.gy - self.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d < 3) return true;
  const step = Math.min(d, (pace * ms) / 1000);
  [self.dx, self.dy] = [dx / d, dy / d];
  const x = self.x + self.dx * step;
  const y = self.y + self.dy * step;
  if (open(x, y)) {
    self.x = x;
    self.y = y;
  } else if (open(x, self.y)) self.x = x;
  else if (open(self.x, y)) self.y = y;
  else return true;
  self.walked += step;
  self.goneMs += ms;
  return self.goneMs > 12000;
}

export class Beast extends GameObject {
  static components = [SpriteRenderer, BeastState];
  static serializable = true;

  onSpawned({ kind = 0 } = {}) {
    BeastState.kind[this.index] = kind;
    BeastState.ready[this.index] = 0;
    BeastState.waits[this.index] = 1;
    BeastState.fed[this.index] = 0;
    SpriteRenderer.setAnchor(this.index, 0.5, 0.9);
    [this.dx, this.dy] = [1, 0];
    [this.gx, this.gy] = [this.x, this.y];
    this.shown = '';
    this.flip = false;
    this.walked = 0;
    this.goneMs = 0;
    this.restMs = 500 + rng() * 2500;
    this.eatMs = 0;
    this.prey = -1;
    // One that comes out of a save has its own by now, but not in this call.
    SpriteRenderer.setSprite(this.index, 'livestock', `${KINDS[kind].picture}StillSide`, 0);
  }

  tick(dtRatio, deltaTimeMs) {
    const kind = KINDS[BeastState.kind[this.index]];
    const ms = Math.min(deltaTimeMs, 100);
    const hour = hourNow();
    if (Farm.phase[0] !== PLAYING || Farm.held[0] === 1 || hour > SLEEPS[0] || hour < SLEEPS[1]) {
      wear(this, kind.picture, 'Still', 0);
      return;
    }
    if (this.eatMs > 0) {
      this.eatMs -= ms;
      wear(this, kind.picture, 'Eat', Math.floor(this.eatMs / 260) % 2);
      if (this.eatMs <= 0) this.swallow(kind);
      return;
    }
    if (this.restMs > 0) {
      this.restMs -= ms;
      wear(this, kind.picture, 'Still', 0);
      if (this.restMs <= 0) this.choose(kind);
      return;
    }
    const there = go(this, kind.pace, ms);
    wear(this, kind.picture, 'Go', Math.floor(this.walked / 7) % 4);
    if (!there) return;
    this.goneMs = 0;
    if (this.prey >= 0 && this.wants(plantOn(this.prey), kind)) this.eatMs = 1500;
    else this.restMs = 900 + rng() * 4200;
  }

  /** What is sown is not for it. */
  wants(j, kind) {
    return j >= 0 && PlantState.sown[j] === 0 && FLORA[PlantState.species[j]].sort !== 'wood' && kind.eats(j);
  }

  /** Where to: a weed, or just somewhere. */
  choose(kind) {
    const home = Farm.home[0];
    this.prey = -1;
    for (let tries = 0; tries < 26; tries++) {
      const [col, row, wide, tall] = tries % 4 === 0 ? YARD : FIELD;
      const plot = plotOf(home, col + Math.floor(rng() * wide), row + Math.floor(rng() * tall));
      const far = Math.abs(plotX(plot) - this.x) + Math.abs(plotY(plot) - this.y);
      if (far > PLOT * 9 || !this.wants(plantOn(plot), kind)) continue;
      this.prey = plot;
      break;
    }
    if (this.prey >= 0) [this.gx, this.gy] = [plotX(this.prey) - 14, plotY(this.prey) + 3];
    else {
      const x = this.x + (rng() - 0.5) * PLOT * 6;
      const y = this.y + (rng() - 0.5) * PLOT * 5;
      const at = plotAt(x, y);
      if (at >= 0 && (within(home, at, YARD) || within(home, at, FIELD)) && open(x, y)) [this.gx, this.gy] = [x, y];
      else [this.gx, this.gy] = [plotX(plotOf(home, Math.floor(rng() * 9) - 4, 3)), plotY(plotOf(home, 0, 2)) + rng() * PLOT * 2];
    }
  }

  swallow(kind) {
    const j = plantOn(this.prey);
    this.restMs = 500 + rng() * 1500;
    if (!this.wants(j, kind)) return;
    BeastState.fed[this.index] += 0.5;
    if (kind.picture === 'duck' || PlantState.life[j] < 0.5) uproot(j, false);
    else PlantState.life[j] *= 0.45;
    // And what comes out of it.
    const here = plotAt(this.x, this.y);
    if (here >= 0) feed(here, kind.dung, kind.dung * 0.7, kind.dung);
  }

  /** At dawn: whether it has something. Hungry, it does not. */
  static dawn() {
    for (const i of this.getAllActive()) {
      const { fed, ready, waits, kind } = BeastState;
      const { takes, every } = KINDS[kind[i]];
      if (waits[i] > 0) waits[i]--;
      if (waits[i] === 0 && ready[i] === 0 && fed[i] >= takes * 0.5) {
        ready[i] = 1;
        waits[i] = every;
      }
      fed[i] = 0;
    }
  }

  /** One with something to give near a place, or -1. */
  static near(x, y, reach) {
    for (const i of this.getAllActive()) {
      if (BeastState.ready[i] === 0) continue;
      const dx = Transform.x[i] - x;
      const dy = Transform.y[i] - 12 - y;
      if (dx * dx + dy * dy < reach * reach) return i;
    }
    return -1;
  }

  static collect(i) {
    const { gives, worth } = KINDS[BeastState.kind[i]];
    if (give(gives, 1, { worth }) > 0) {
      tell(FULL, 0);
      return;
    }
    BeastState.ready[i] = 0;
    tell(FLEECED, gives, plotAt(Transform.x[i], Transform.y[i]));
  }

  static countOf(kind) {
    return this.getAllActive().filter((i) => BeastState.kind[i] === kind).length;
  }
}

/** Plots from a scarecrow that no rabbit goes. */
const SCARED = 5;
const scared = (plot) => {
  for (let r = -SCARED; r <= SCARED; r++) {
    for (let c = -SCARED; c <= SCARED; c++) {
      const at = plot + r * PLOT_SIDE + c;
      if (at >= 0 && at < PLOTS && Soil.placed[at] === 2 && r * r + c * c <= SCARED * SCARED) return true;
    }
  }
  return false;
};
/** What a rabbit goes for: something of yours, up, and not a tree. */
const tasty = (j) => j >= 0 && PlantState.sown[j] === 1 && PlantState.dies[j] === 0 && PlantState.life[j] > 0.12 && FLORA[PlantState.species[j]].sort !== 'wood';

function findCrop() {
  const home = Farm.home[0];
  const [col, row, wide, tall] = FIELD;
  for (let tries = 0; tries < 60; tries++) {
    const plot = plotOf(home, col + Math.floor(rng() * wide), row + Math.floor(rng() * tall));
    if (tasty(plantOn(plot)) && !scared(plot)) return plot;
  }
  return -1;
}

const [HOPS, CHEWS, FLEES] = [0, 1, 2];
const RABBIT = { pace: 74, runs: 190, sees: 105, chews: 0.075, eats: 0.75 };

export class Rabbit extends GameObject {
  static components = [SpriteRenderer];

  onSpawned({ plot = -1 } = {}) {
    SpriteRenderer.setAnchor(this.index, 0.5, 0.9);
    [this.dx, this.dy] = [1, 0];
    this.shown = '';
    this.flip = false;
    this.walked = 0;
    this.goneMs = 0;
    this.prey = plot;
    this.eaten = 0;
    this.does = HOPS;
    this.ms = 0;
    [this.gx, this.gy] = plot >= 0 ? [plotX(plot) - 15, plotY(plot) + 2] : [this.x, this.y];
    [this.hx, this.hy] = [this.x, this.y];
    SpriteRenderer.setSprite(this.index, 'livestock', 'rabbitStillSide', 0);
  }

  tick(dtRatio, deltaTimeMs) {
    const ms = Math.min(deltaTimeMs, 100);
    if (Farm.phase[0] !== PLAYING) {
      this.despawn();
      return;
    }
    if (Farm.held[0] === 1) return;
    this.ms += ms;
    const dx = Farm.at[0] - this.x;
    const dy = Farm.at[1] - this.y;
    if (this.does !== FLEES && dx * dx + dy * dy < RABBIT.sees * RABBIT.sees) this.leave();
    if (this.does === CHEWS) {
      const j = plantOn(this.prey);
      if (!tasty(j) || this.eaten > RABBIT.eats) {
        this.next();
        return;
      }
      wear(this, 'rabbit', 'Eat', Math.floor(this.ms / 220) % 2);
      const bite = Math.min(PlantState.life[j], (RABBIT.chews * ms) / 1000);
      PlantState.life[j] -= bite;
      this.eaten += bite;
      if (PlantState.life[j] < 0.1) uproot(j, false);
      return;
    }
    const there = go(this, this.does === FLEES ? RABBIT.runs : RABBIT.pace, ms);
    wear(this, 'rabbit', 'Go', Math.floor(this.walked / 11) % 4);
    if (!there) return;
    this.goneMs = 0;
    if (this.does === FLEES) this.despawn();
    else this.does = CHEWS;
  }

  next() {
    const plot = this.eaten > RABBIT.eats ? -1 : findCrop();
    if (plot < 0) {
      this.leave();
      return;
    }
    this.prey = plot;
    this.does = HOPS;
    [this.gx, this.gy] = [plotX(plot) - 15, plotY(plot) + 2];
  }

  /** Back where it came from. */
  leave() {
    this.does = FLEES;
    this.goneMs = 0;
    [this.gx, this.gy] = [this.hx, this.hy];
  }
}

/** Hours at which they come, and the days there are none at the start. */
const COMES = [[5.8, 9], [17.5, 21]];
const PEACE = 6;

/** Asked now and then by the Sky: whether some come. `hours`, since it last asked. */
export function raid(hours) {
  const hour = hourNow();
  if (today() < PEACE || !COMES.some(([from, to]) => hour > from && hour < to)) return;
  const winter = dayOfSeason() > 0 && today() % 40 >= 30 ? 1.6 : 1;
  if (Rabbit.getAllActive().length >= 3 || rng() > hours * 0.32 * winter) return;
  const plot = findCrop();
  if (plot < 0) return;
  const many = 1 + Math.floor(rng() * 2);
  const a = rng() * Math.PI * 2;
  for (let k = 0; k < many; k++) {
    const x = plotX(plot) + Math.cos(a) * PLOT * 13 + k * 30;
    const y = plotY(plot) + Math.abs(Math.sin(a)) * PLOT * 9 + k * 18;
    if (open(x, y)) Rabbit.spawn({ x, y, plot });
  }
  tell(RAID, plot);
}
