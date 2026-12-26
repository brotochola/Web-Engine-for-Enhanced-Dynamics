// farmer.js: you. One walks with WASD or the arrows; what is in the hand is used on the plot one points at with the mouse, if it is
// near enough, or on the one ahead. A ripe plant is picked with anything in the hand. What each tool does is in `uses`.

import { Beast, KINDS } from './beasts.js';
import { today } from './clock.js';
import { FLORA } from './crops.js';
import {
  ADOPT, ATE, BURN, CHOPPED, CUT, EAT, ENERGY_MOST, FELLED, FILLED, FULL, Farm, GIVE, LEVEL, NOT_HERE, NO_WATER, OPEN, PAY, PICKED, PLACED, PLAYING, ROT, SAPLING, SLEEP, SOWN, SPREAD, STRAIN,
  SWAP, TAKE, TAKE_HEAP, TILLED, TIRED, WATERED, give, itemInHand, read, takeFrom, tell,
} from './farm.js';
import {
  ASH, AXE, CAN, COMPOST, ENERGY, GRADES, GREENS, HOE, HOLDS, LIME, POUCH, SCARECROW, SCYTHE, SPRINKLER, TREES, WOOD, cropOf, gradeOf, isCrop, isSeed, kindOf, priceOf, seedsOf,
} from './items.js';
import { walkable } from './land.js';
import { THINGS, placeAt, thingBy } from './place.js';
import { PlantState, next, offers, pick, plantAt, seedOf, uproot } from './plant.js';
import { LOADS, WATER_RULES } from './rules.js';
import { sleep, sprinkle } from './sky.js';
import { PLOT, PLOTS, PLOT_SIDE, Soil, arable, block, free, freshAt, leavePlot, plantOn, plotAt, plotX, plotY, spread } from './soil.js';
import { mutate } from './species.js';
import { Strains, genesOf, newStrain } from './strains.js';
import { Placed } from './things.js';

const { Camera, GameObject, Keyboard, LightEmitter, Mouse, SpriteRenderer, Sun, Transform, rng } = WEED;

export const PEOPLE = ['joe', 'ana'];
const SPEED = 132; // px/s
const WADES = 0.62; // of it, in water
const WEARY = 0.6; // and with no strength left
const RADIUS = 8;
/** From the feet to the middle of a plot, the farthest that a tool gets to, px. */
const REACH = PLOT * 1.75;
const SIDES = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

/** What each thing in the hand looks like when it is used: pictures, how long it takes (ms), and when in it the blow lands. */
const WORKS = {
  [HOE]: { act: 'hoe', steps: 8, ms: 430, lands: 0.55 },
  [CAN]: { act: 'water', steps: 6, ms: 420, lands: 0.5 },
  [SCYTHE]: { act: 'reap', steps: 6, ms: 360, lands: 0.5 },
  [AXE]: { act: 'chop', steps: 5, ms: 400, lands: 0.6 },
};
const HANDS = { act: null, steps: 1, ms: 170, lands: 0.3 };

const _at = [0, 0];

export class Farmer extends GameObject {
  static components = [SpriteRenderer, LightEmitter];
  static serializable = true;

  onSpawned() {
    const i = this.index;
    SpriteRenderer.setAnchor(i, 0.5, 0.9);
    this.side = 'down';
    this.walked = 0;
    this.restMs = 0;
    this.work = null;
    this.workMs = 0;
    this.item = 0;
    this.plots = [];
    this.landed = false;
    this.mouseMs = 0;
    this.mouse = [0, 0];
    this.blows = { plot: -1, n: 0 };
    this.asked = Farm.done.load();
    this.picture = '';
    LightEmitter.color[i] = 0xffd9a0;
    LightEmitter.radius[i] = 260;
    LightEmitter.elevation[i] = 34;
    LightEmitter.castShadows[i] = 0;
    LightEmitter.brightness[i] = 0;
    LightEmitter.active[i] = 1;
    this.wear('idle', 2, 0);
    Camera.followEntity(i, 0.14);
  }

  tick(dtRatio, deltaTimeMs) {
    const ms = Math.min(deltaTimeMs || 16.67, 100);
    this.asked = read(Farm.asks, Farm.asked, this.asked, (what, ...of) => this.answer(what, of));
    Farm.done.store(this.asked);
    Farm.at[0] = this.x;
    Farm.at[1] = this.y;
    LightEmitter.brightness[this.index] = 0.9 * Sun.nightFactor;
    const playing = Farm.phase[0] === PLAYING && Farm.held[0] === 0;
    if (!playing) {
      Farm.aim[0] = -1;
      this.rest(ms);
      return;
    }
    if (this.work !== null) {
      this.carryOn(ms);
      return;
    }
    this.walk(ms);
    this.point(ms);
    const by = thingBy(Farm.home[0], this.x, this.y, PLOT * 0.95);
    Farm.near[0] = by + 1;
    const clicked = Mouse.isButton0Pressed;
    const pressed = Keyboard.isPressed(' ') || Keyboard.isPressed('e') || Farm.press[0] === 2;
    if (Farm.press[0] === 2) Farm.press[0] = 1;
    const beast = clicked ? Beast.near(Mouse.x, Mouse.y, 24) : pressed ? Beast.near(this.x, this.y - 8, 46) : -1;
    if (beast >= 0 && near(this, beast)) Beast.collect(beast);
    else if (pressed && by >= 0 && !this.busyAhead()) this.open(by);
    else if (clicked && this.openAt(Mouse.x, Mouse.y)) return;
    else if (Mouse.isButton0Down || Keyboard.isDown(' ') || Keyboard.isDown('e') || Farm.press[0] === 1) this.start(clicked || pressed);
  }

  /** Whether there is something ripe ahead: it goes before opening what one is by. */
  busyAhead() {
    const j = plantOn(Farm.aim[0]);
    return j >= 0 && offers(j);
  }

  open(k) {
    const { kind } = THINGS[k];
    if (kind === 'well') this.fill();
    else tell(OPEN, k);
  }

  /** A click on a thing one is near enough to. */
  openAt(x, y) {
    const [hx, hy] = placeAt(Farm.home[0], [0, 0]);
    for (let k = 0; k < THINGS.length; k++) {
      const { plots: [col, row, wide, tall], door, kind } = THINGS[k];
      const [x0, y0] = [hx + (col - 0.5) * PLOT, hy + row * PLOT];
      const high = kind === 'house' ? 0 : PLOT * 0.7;
      if (x < x0 || x > x0 + wide * PLOT || y < y0 - high || y > y0 + tall * PLOT) continue;
      const [fx, fy] = door ? [hx, hy + PLOT * 0.4] : [Math.max(x0, Math.min(this.x, x0 + wide * PLOT)), y0 + tall * PLOT];
      const far = Math.sqrt((this.x - fx) ** 2 + (this.y - fy) ** 2);
      if (far > PLOT * 1.7) return false;
      this.open(k);
      return true;
    }
    return false;
  }

  /** Where one goes, by the keys, the pad's stick or a thumb; and slides along what is in the way. */
  walk(ms) {
    let dx = (Keyboard.isDown('d') || Keyboard.isDown('arrowright') ? 1 : 0) - (Keyboard.isDown('a') || Keyboard.isDown('arrowleft') ? 1 : 0);
    let dy = (Keyboard.isDown('s') || Keyboard.isDown('arrowdown') ? 1 : 0) - (Keyboard.isDown('w') || Keyboard.isDown('arrowup') ? 1 : 0);
    if (dx === 0 && dy === 0) [dx, dy] = [Farm.stick[0], Farm.stick[1]];
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < 0.2) {
      this.rest(ms);
      return;
    }
    const pace = SPEED * Math.min(1, d) * (Farm.energy[0] <= 0 ? WEARY : 1) * (freshAt(plotAt(this.x, this.y)) ? WADES : 1);
    const step = (pace * ms) / 1000;
    this.side = Math.abs(dx) > Math.abs(dy) * 1.05 ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
    const x = this.x + (dx / d) * step;
    const y = this.y + (dy / d) * step;
    if (stands(x, this.y)) this.x = x;
    if (stands(this.x, y)) this.y = y;
    this.mouseMs += ms;
    this.walked += step;
    this.wear('walk', 9, 1 + (Math.floor(this.walked / 13) % 8));
  }

  rest(ms) {
    this.restMs += ms;
    this.wear('idle', 2, this.restMs % 900 < 620 ? 0 : 1);
  }

  wear(act, steps, k) {
    const picture = `${PEOPLE[Farm.who[0]]}_${act}_${this.side}`;
    if (this.picture === picture + k) return;
    this.picture = picture + k;
    SpriteRenderer.setSprite(this.index, 'people', picture, Math.min(steps - 1, k));
  }

  /** The plot that what is in the hand is for. */
  point(ms) {
    if (Mouse.isPresent && (Math.abs(Mouse.canvasXAt(0) - this.mouse[0]) + Math.abs(Mouse.canvasYAt(0) - this.mouse[1]) > 2 || Mouse.isButton0Down)) {
      this.mouse = [Mouse.canvasXAt(0), Mouse.canvasYAt(0)];
      this.mouseMs = 0;
    }
    let plot = -1;
    if (Mouse.isPresent && this.mouseMs < 2500) {
      const under = plotAt(Mouse.x, Mouse.y);
      middle(under);
      const [dx, dy] = [_at[0] - this.x, _at[1] - this.y];
      if (under >= 0 && dx * dx + dy * dy < REACH * REACH) plot = under;
      else {
        // Too far: the next one that way.
        const a = Math.atan2(Mouse.y - this.y, Mouse.x - this.x);
        plot = plotAt(this.x + Math.cos(a) * PLOT * 0.95, this.y - 4 + Math.sin(a) * PLOT * 0.95);
      }
    } else {
      const [sx, sy] = SIDES[this.side];
      plot = plotAt(this.x + sx * PLOT * 0.8, this.y - 4 + sy * PLOT * 0.85);
    }
    Farm.aim[0] = plot;
  }

  /** Looks that way. */
  turnTo(plot) {
    middle(plot);
    const [dx, dy] = [_at[0] - this.x, _at[1] - this.y];
    if (Math.abs(dx) < 12 && Math.abs(dy) < 16) return;
    this.side = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
  }

  /** Starts to use what is in the hand. `fresh`: the button was just pressed; what goes on while it is held does not repeat what fails. */
  start(fresh) {
    const plot = Farm.aim[0];
    if (plot < 0) return;
    const item = itemInHand();
    const j = plantOn(plot);
    if (j >= 0 && offers(j) && item !== POUCH) {
      this.begin(HANDS, 0, plot, [plot]);
      return;
    }
    const plots = plotsOf(plot, item, this.sideTo(plot));
    const why = uses(item, plots, plot);
    if (why !== true) {
      if (fresh && why) tell(...why);
      return;
    }
    if ((ENERGY[item] ?? 0) > 0 && Farm.energy[0] <= 0) {
      if (fresh) tell(TIRED, item);
      return;
    }
    this.begin(WORKS[item] ?? HANDS, item, plot, plots);
  }

  sideTo(plot) {
    this.turnTo(plot);
    return this.side;
  }

  begin(work, item, plot, plots) {
    this.turnTo(plot);
    this.work = work;
    this.workMs = 0;
    this.landed = false;
    this.item = item;
    this.plots = plots;
  }

  carryOn(ms) {
    const { act, steps, ms: takes, lands } = this.work;
    this.workMs += ms;
    const t = this.workMs / takes;
    if (act !== null) this.wear(act, steps, Math.floor(Math.min(0.999, t) * steps));
    else this.wear('idle', 2, 0);
    if (t >= lands && !this.landed) {
      this.landed = true;
      this.land();
    }
    if (t >= 1) this.work = null;
  }

  /** The blow lands. */
  land() {
    const { item, plots } = this;
    const [plot] = plots;
    if (item === 0) {
      gather(plot);
      return;
    }
    Farm.energy[0] = Math.max(0, Farm.energy[0] - (ENERGY[item] ?? 0) * (item === CAN || item === HOE ? 1 + 0.25 * (plots.length - 1) : 1));
    if (item === HOE) till(plots);
    else if (item === CAN) water(plots);
    else if (item === SCYTHE) mow(plots);
    else if (item === AXE) this.chop(plot);
    else if (item === POUCH) keepSeeds(plot);
    else if (isSeed(item)) sowSeed(plot, item);
    else if (LOADS_OF[item]) dress(plot, item);
    else if (item === SPRINKLER || item === SCARECROW) setDown(plot, item);
  }

  chop(plot) {
    if (Soil.placed[plot] > 0) {
      give(Soil.placed[plot] === 1 ? SPRINKLER : SCARECROW);
      Soil.placed[plot] = 0;
      leavePlot(plot);
      Placed.clear(plot);
      tell(PLACED, plot, 0);
      return;
    }
    const j = plantOn(plot);
    if (j < 0) return;
    const { life, species, size } = PlantState;
    const tall = FLORA[species[j]].tall === true;
    if (this.blows.plot !== plot) this.blows = { plot, n: 0 };
    this.blows.n += Farm.levels[AXE] > 0 ? 2 : 1;
    if (this.blows.n < (tall ? 2 + 6 * life[j] : 2)) {
      tell(CHOPPED, plot);
      return;
    }
    const wood = tall ? 1 + Math.round(9 * life[j] * size[j]) : 1 + Math.round(life[j]);
    if (offers(j)) gather(plot);
    // Its roots and its leaves stay there to rot.
    PlantState.holdsN[j] *= 0.5;
    uproot(j, true);
    give(WOOD, wood);
    Camera.shake(tall ? 4 : 2, 160);
    tell(FELLED, plot, wood);
    this.blows = { plot: -1, n: 0 };
  }

  fill() {
    Farm.water[0] = HOLDS[Farm.levels[CAN]];
    tell(FILLED, 0);
  }

  /** What the page asked for. */
  answer(what, [a, b, c, d]) {
    if (what === GIVE) give(a, b, { grade: 0, strain: c, worth: d });
    else if (what === TAKE) takeFrom(a, b);
    else if (what === PAY) Farm.coins[0] += a;
    else if (what === SLEEP) sleep();
    else if (what === LEVEL) {
      Farm.levels[a] = b;
      if (a === CAN) this.fill();
    } else if (what === SAPLING) Strains.species[a] = 0;
    else if (what === ROT) {
      Farm.heap[0] += b;
      takeFrom(a, b);
    } else if (what === BURN) {
      takeFrom(a, b);
      give(ASH, b);
    } else if (what === TAKE_HEAP) {
      const left = give(COMPOST, Farm.ready[0]);
      if (left > 0) tell(FULL, 0);
      Farm.ready[0] = left;
    } else if (what === EAT) eat(a);
    else if (what === SWAP) swap(a, b);
    else if (what === ADOPT && Beast.countOf(a) < KINDS[a].most) {
      const [x, y] = placeAt(Farm.home[0], [-6 + rng() * 2, 1.5]);
      Beast.spawn({ x, y, kind: a });
    }
  }
}

/** Whether an animal is within reach. */
const near = ({ x, y }, i) => (Transform.x[i] - x) ** 2 + (Transform.y[i] - y) ** 2 < (PLOT * 1.6) ** 2;

/** The middle of a plot, in _at. */
function middle(plot) {
  _at[0] = ((plot % PLOT_SIDE) + 0.5) * PLOT;
  _at[1] = (Math.floor(plot / PLOT_SIDE) + 0.5) * PLOT;
}

/** Whether one fits at (x, y): on land or in shallow water, and clear of what is built and of the trunks. */
export function stands(x, y) {
  for (let k = 0; k < 4; k++) {
    const px = x + (k & 1 ? RADIUS : -RADIUS);
    const py = y + (k & 2 ? RADIUS * 0.5 : -RADIUS * 0.7);
    const plot = plotAt(px, py);
    if (plot < 0 || !walkable(px, py) || (Soil.who[plot] === 1)) return false;
  }
  const plot = plotAt(x, y);
  for (let r = -1; r <= 1; r++) {
    for (let c = -1; c <= 1; c++) {
      const at = plot + r * PLOT_SIDE + c;
      const j = at >= 0 && at < PLOTS ? plantOn(at) : -1;
      if (j < 0 || PlantState.life[j] < 0.3 || FLORA[PlantState.species[j]].tall !== true) continue;
      const dx = plotX(at) - x;
      const dy = (plotY(at) - y) * 1.5;
      if (dx * dx + dy * dy < (RADIUS + 9) ** 2) return false;
    }
  }
  return true;
}

/** The plots that something is used on at once, by the level of the tool: one; three in a row, away from one; or nine. */
export function plotsOf(plot, item, side) {
  const [sx, sy] = SIDES[side];
  const ahead = sx + sy * PLOT_SIDE;
  const across = sy + sx * PLOT_SIDE;
  const level = item === SCYTHE ? 1 : item === HOE || item === CAN ? Farm.levels[item] : 0;
  if (item === SCYTHE) return [plot, plot + across, plot - across].filter(onLand);
  if (level === 1) return [plot, plot + ahead, plot + 2 * ahead].filter(onLand);
  if (level === 2) return [0, 1, 2].flatMap((a) => [0, 1, -1].map((c) => plot + a * ahead + c * across)).filter(onLand);
  return [plot];
}
const onLand = (plot) => plot >= 0 && plot < PLOTS;

const LOADS_OF = { [COMPOST]: LOADS.compost, [ASH]: LOADS.ash, [LIME]: LOADS.lime };
const tilledIn = (j) => PlantState.sown[j] === 0 || PlantState.dies[j] > 0 || FLORA[PlantState.species[j]].name === 'Clover';
const woody = (j) => FLORA[PlantState.species[j]].sort === 'wood';
const canTill = (plot) => arable(plot) && Soil.who[plot] !== 1 && Soil.trodden[plot] === 0;

/** Whether what is in the hand can be used on some of those plots: true; or what to tell of why not, or false if there is nothing to say. */
function uses(item, plots, plot) {
  const j = plantOn(plot);
  if (item === HOE) {
    if (plots.some((p) => canTill(p) && (plantOn(p) < 0 ? Soil.tilled[p] === 0 : tilledIn(plantOn(p)) && !woody(plantOn(p))))) return true;
    return j >= 0 && woody(j) ? [NOT_HERE, 1] : j >= 0 && !tilledIn(j) ? [NOT_HERE, 2] : false;
  }
  if (item === CAN) {
    if (freshAt(plot)) return Farm.water[0] < HOLDS[Farm.levels[CAN]];
    if (Farm.water[0] <= 0) return [NO_WATER];
    return plots.some((p) => arable(p) && Soil.damp[p] < 0.76 && (Soil.tilled[p] === 1 || plantOn(p) >= 0));
  }
  if (item === SCYTHE) return plots.some((p) => mows(plantOn(p)));
  if (item === AXE) return Soil.placed[plot] > 0 || (j >= 0 && woody(j));
  if (item === POUCH) return j < 0 ? false : offers(j) ? true : [NOT_HERE, 3];
  if (isSeed(item)) {
    if (!arable(plot) || Soil.who[plot] === 1) return false;
    if (!free(plot)) return [NOT_HERE, 6];
    const species = kindOf(item);
    if (TREES.includes(species) || FLORA[species].name === 'Clover') return Soil.trodden[plot] === 0;
    return Soil.tilled[plot] === 1 ? true : [NOT_HERE, 4];
  }
  if (LOADS_OF[item]) return arable(plot) && Soil.who[plot] !== 1 && Soil.trodden[plot] === 0;
  if (item === SPRINKLER || item === SCARECROW) return arable(plot) && free(plot) && Soil.trodden[plot] === 0;
  return false;
}
const mows = (j) => j >= 0 && !woody(j) && (PlantState.sown[j] === 0 || PlantState.dies[j] > 0);

/** Picks all that is ripe on a plot. */
function gather(plot) {
  const j = plantOn(plot);
  if (j < 0 || !offers(j)) return;
  const { species, care, sown, hangs, fruitSize, sweet } = PlantState;
  const grade = sown[j] === 1 ? gradeOf(care[j]) : 0;
  const n = hangs[j];
  const each = priceOf(species[j], fruitSize[j], sweet[j]) * GRADES[grade][2];
  const item = cropOf(species[j]);
  if (give(item, n, { grade, worth: each * n }) > 0) {
    tell(FULL, plot);
    return;
  }
  pick(j);
  if (sown[j] === 1) {
    Farm.picked[0] += n;
    if (grade === 2) Farm.gold[0] += n;
  }
  tell(PICKED, item, n, grade, plot);
}

function till(plots) {
  let n = 0;
  let clover = 0;
  for (const plot of plots) {
    if (!canTill(plot)) continue;
    const j = plantOn(plot);
    if (j >= 0) {
      if (woody(j) || !tilledIn(j)) continue;
      // Turned in, it feeds the soil.
      if (PlantState.sown[j] === 1 && PlantState.dies[j] === 0) clover++;
      uproot(j, true);
    } else if (Soil.tilled[plot] === 1) continue;
    Soil.tilled[plot] = 1;
    Soil.seed[plot] = 0;
    Farm.tilled[0]++;
    n++;
  }
  tell(TILLED, plots[0], n, clover);
}

function water(plots) {
  if (freshAt(plots[0])) {
    Farm.water[0] = HOLDS[Farm.levels[CAN]];
    tell(FILLED, 0);
    return;
  }
  for (const plot of plots) {
    if (Farm.water[0] <= 0 || !arable(plot) || Soil.damp[plot] >= 0.76) continue;
    Soil.damp[plot] = WATER_RULES.can;
    Farm.water[0]--;
  }
  tell(WATERED, plots[0], plots.length);
}

function mow(plots) {
  let greens = 0;
  for (const plot of plots) {
    const j = plantOn(plot);
    if (!mows(j)) continue;
    greens += PlantState.life[j] > 0.7 ? 2 : 1;
    uproot(j, false);
  }
  if (greens > 0 && give(GREENS, greens) > 0) tell(FULL, plots[0]);
  tell(CUT, plots[0], greens);
}

/** The seeds of a ripe plant, with its genes, go in the bag as a strain of one's own. */
function keepSeeds(plot) {
  const j = plantOn(plot);
  if (j < 0 || !offers(j)) return;
  const { species, strain } = PlantState;
  const k = newStrain();
  if (k < 0) {
    tell(NOT_HERE, 5);
    return;
  }
  genesOf(k).set(seedOf(j, next));
  const many = TREES.includes(species[j]) ? 2 : 6;
  if (give(seedsOf(species[j]), many, { strain: k }) > 0) {
    tell(FULL, plot);
    return;
  }
  Strains.species[k] = species[j] + 1;
  Strains.born[k] = today();
  Strains.from[k] = strain[j];
  pick(j);
  tell(STRAIN, k, species[j], many, plot);
}

function sowSeed(plot, item) {
  const species = kindOf(item);
  const strain = Farm.strain[Farm.hand[0]];
  if (strain === 0) {
    next.fill(128);
    mutate(next, 0.3, rng);
  } else {
    next.set(genesOf(strain));
    mutate(next, 0.04, rng);
  }
  Soil.seed[plot] = 0;
  if (!plantAt(plot, species, 0, strain, 1)) {
    tell(NOT_HERE, 0);
    return;
  }
  takeFrom(Farm.hand[0], 1);
  Farm.sown[0]++;
  tell(SOWN, plot, species);
}

function dress(plot, item) {
  spread(plot, LOADS_OF[item]);
  takeFrom(Farm.hand[0], 1);
  tell(SPREAD, plot, item);
}

function setDown(plot, item) {
  block(plot);
  Soil.placed[plot] = item === SPRINKLER ? 1 : 2;
  takeFrom(Farm.hand[0], 1);
  Placed.set(plot);
  if (item === SPRINKLER) sprinkle(plot);
  tell(PLACED, plot, 1);
}

/** The sugar in what one eats is one's own. */
function eat(slot) {
  if (!isCrop(Farm.item[slot]) || Farm.many[slot] === 0) return;
  const value = takeFrom(slot, 1);
  const gets = Math.min(ENERGY_MOST - Farm.energy[0], 6 + value * 0.32);
  Farm.energy[0] += gets;
  tell(ATE, gets);
}

function swap(a, b) {
  for (const key of ['item', 'many', 'grade', 'strain', 'worth']) [Farm[key][a], Farm[key][b]] = [Farm[key][b], Farm[key][a]];
}
