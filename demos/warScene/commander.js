// commander.js: one side's head, on the page: what stands, what is paid, what is being built and trained, and the orders its
// people get. The player's hands (controls.js, hud.js) and the rival (rival.js) both act through one of these, by the same
// rules.

import { flatten } from '../survivorsScene/crops.js';
import { Building, BaseState } from './base.js';
import { BUILDINGS, NEAR_BASE, POWERS, building } from './buildings.js';
import { freeNear, isFree } from './nav.js';
import { wetAt } from './river.js';
import { CELL, MOST_BUILDINGS, MOST_MEN, MOST_VEHICLES, WORLD_H, WORLD_W } from './params.js';
import { ARMY } from './soldier.js';
import { ORDER, Unit, tell } from './unit.js';
import {
  FIRST_BUILDING, FIRST_VEHICLE, FOOD, GOLD, GOODS, MAN_ROOM, OIL, SOLDIERS, VEHICLES, VEHICLE_ROOM, WOOD, WORKER,
} from './units.js';
import { Vehicle } from './vehicle.js';
import { Nodes, ORDERS, War, inWorld, nearestNode } from './war.js';

const { Transform } = WEED;

/** A second building of the kind that trains goes this much faster. */
const EACH_MORE = 0.75;
/** Without power everything takes this much longer. */
const DARK = 2;
const QUEUE = 30;
/** How many hands each good is worth, by the prices. */
const WANTED = [1.4, 1.1, 1.6];
const LINES = ['hq', 'barracks', 'factory'];

/** Everything that is trained: { name, cost, train, needs, line }, by Unit.kind. */
export const TRAINED = [
  ...SOLDIERS.map((s, k) => ({ ...s, line: k === WORKER ? 'hq' : 'barracks' })),
  ...VEHICLES.map((v) => ({ ...v, squad: 1, line: 'factory' })),
];

const _spot = [0, 0];

export class Commander {
  constructor(side) {
    this.side = side;
    /** How fast its people build and train, and how much of the price they pay: the rival's handicap or favour. */
    this.pace = 1;
    this.reset();
  }

  reset() {
    /** { i, b, key, x, y, up } of each building that stands. */
    this.bases = [];
    /** What is being built: { b, leftMs, ready }, or null. */
    this.site = null;
    this.lines = { hq: [], barracks: [], factory: [] };
    /** ms till each power is ready; Infinity while what it needs does not stand. */
    this.loads = POWERS.map(() => Infinity);
    this.turns = 0;
    this.put = [];
  }

  // ---- what it has ----

  look() {
    this.bases.length = 0;
    for (const i of Building.getAllActive()) {
      if (Unit.side[i] !== this.side || Unit.alive[i] !== 1) continue;
      const b = Unit.kind[i] - FIRST_BUILDING;
      this.bases.push({ i, b, key: BUILDINGS[b].key, x: Transform.x[i], y: Transform.y[i], up: BaseState.up[i] === 1 });
    }
    let made = 0;
    let taken = 0;
    for (const { b, up } of this.bases) {
      const { power } = BUILDINGS[b];
      if (power < 0) taken -= power;
      else if (up) made += power;
    }
    War.power[this.side * 2] = made;
    War.power[this.side * 2 + 1] = taken;
  }

  count(key) {
    let n = 0;
    for (const base of this.bases) if (base.key === key) n++;
    return n;
  }

  has(key) {
    return this.bases.some((base) => base.key === key && base.up);
  }

  get dark() {
    return War.power[this.side * 2] < War.power[this.side * 2 + 1];
  }

  stock(good) {
    return War.stock.load(this.side * GOODS.length + good);
  }

  canPay(cost) {
    return cost.every((n, good) => this.stock(good) >= n);
  }

  pay(cost, back = false) {
    cost.forEach((n, good) => n > 0 && War.stock.add(back ? n : -n, this.side * GOODS.length + good));
  }

  /** The names of what has to stand before `needs`, and does not. */
  lacks(needs) {
    const keys = needs === undefined ? [] : Array.isArray(needs) ? needs : [needs];
    return keys.filter((key) => !this.has(key)).map((key) => BUILDINGS[building(key)].name);
  }

  // ---- it trains ----

  /** Orders a squad (or a vehicle) of `kind`: '' when it is in the queue, else why not. */
  train(kind) {
    const it = TRAINED[kind];
    const lacks = this.lacks([it.line, ...(it.needs === it.line ? [] : [it.needs])]);
    if (lacks.length > 0) return `Needs: ${lacks.join(', ')}`;
    const line = this.lines[it.line];
    if (line.length >= QUEUE) return 'The queue is full';
    if (!this.canPay(it.cost)) return 'Not enough';
    this.pay(it.cost);
    line.push({ kind, leftMs: it.train * 1000 });
    return '';
  }

  /** The last of `kind` in the queue is not wanted any more: its price back. */
  untrain(kind) {
    const line = this.lines[TRAINED[kind].line];
    for (let k = line.length - 1; k >= 0; k--) {
      if (line[k].kind !== kind) continue;
      line.splice(k, 1);
      this.pay(TRAINED[kind].cost, true);
      return true;
    }
    return false;
  }

  queued(kind) {
    let n = 0;
    for (const it of this.lines[TRAINED[kind].line]) if (it.kind === kind) n++;
    return n;
  }

  /** How far the first of its line is, 0 to 1, when it is of `kind`; else 0. */
  progress(kind) {
    const first = this.lines[TRAINED[kind].line][0];
    return first?.kind === kind ? 1 - first.leftMs / (TRAINED[kind].train * 1000) : 0;
  }

  /** Every frame. Returns what came to be: [{ kind }] trained, 'site' when a building is ready to be put. */
  update(ms) {
    const came = [];
    this.look();
    const slow = (this.dark ? DARK : 1) / this.pace;
    for (const line of LINES) {
      const first = this.lines[line][0];
      if (!first) continue;
      const sources = this.bases.filter((base) => base.key === line && base.up).length;
      if (sources === 0) continue;
      first.leftMs -= (ms / slow) * (1 + (sources - 1) * EACH_MORE);
      if (first.leftMs > 0) continue;
      this.lines[line].shift();
      this.deliver(first.kind, line);
      came.push(first);
    }
    if (this.site && !this.site.ready && (this.site.leftMs -= ms / slow) <= 0) {
      this.site.ready = true;
      came.push('site');
    }
    POWERS.forEach((power, k) => {
      if (!this.has(power.needs)) this.loads[k] = Infinity;
      else if (this.loads[k] === Infinity) this.loads[k] = power.load * 1000;
      else if (this.loads[k] > 0 && !this.dark) this.loads[k] = Math.max(0, this.loads[k] - ms);
    });
    return came;
  }

  /** A squad out of the door, to where the building sends its own. */
  deliver(kind, line) {
    const sources = this.bases.filter((base) => base.key === line && base.up);
    const from = sources[this.turns++ % sources.length];
    const doorX = Building.doorX(from.i);
    const doorY = Building.doorY(from.i);
    const toX = BaseState.rallyX[from.i];
    const toY = BaseState.rallyY[from.i];
    if (kind >= FIRST_VEHICLE) {
      if (Vehicle.activeCount >= MOST_VEHICLES - 4) return;
      const [spot] = slots(1, toX + (Math.random() - 0.5) * 220, toY + (Math.random() - 0.5) * 140, 0, 1, VEHICLE_ROOM);
      Vehicle.spawn({ x: doorX, y: doorY + 14, side: this.side, vehicle: kind - FIRST_VEHICLE, goalX: spot[0], goalY: spot[1], order: ORDER.HUNT, facing: Math.PI / 2 });
      return;
    }
    const { squad } = TRAINED[kind];
    if (ARMY[this.side].activeCount >= MOST_MEN - squad) return;
    let node = -1;
    if (kind === WORKER) {
      node = BaseState.rallyNode[from.i];
      if (node < 0 || Nodes.left.view[node] <= 0) node = this.nodeInNeed(from.x, from.y);
    }
    const spots = slots(squad, toX, toY, toX - doorX, toY - doorY || 1, MAN_ROOM);
    for (let k = 0; k < squad; k++) {
      ARMY[this.side].spawn({
        x: doorX + ((k % 5) - 2) * 9, y: doorY + Math.floor(k / 5) * 9, side: this.side, kind,
        ...(node >= 0 ? { order: ORDER.GATHER, aim: node } : { order: ORDER.HUNT, goalX: spots[k][0], goalY: spots[k][1] }),
      });
    }
  }

  /** What more hands should go to, the most wanted first: by how many are at it, and by how much of it there is. */
  wants(hands) {
    const worth = [FOOD, WOOD, GOLD].map((good) => {
      const stock = this.stock(good);
      return { good, by: hands[good] / (WANTED[good] * (stock < 250 ? 1.7 : stock > 2500 ? 0.25 : stock > 1200 ? 0.6 : 1)) };
    });
    return worth.sort((a, b) => a.by - b.by).map(({ good }) => good);
  }

  /** The nearest node of what is wanted most. */
  nodeInNeed(x, y) {
    for (const good of this.wants(this.hands())) {
      const node = nearestNode(good, x, y, 2200);
      if (node >= 0) return node;
    }
    return -1;
  }

  /** How many of its workers are at each good, and those at nothing in the last place. */
  hands() {
    const hands = [0, 0, 0, 0, 0];
    for (const i of ARMY[this.side].getAllActive()) {
      if (Unit.kind[i] !== WORKER || Unit.alive[i] !== 1) continue;
      if (Unit.order[i] === ORDER.GATHER && Unit.aim[i] >= 0) hands[Nodes.good[Unit.aim[i]]]++;
      else hands[4]++;
    }
    return hands;
  }

  // ---- it builds ----

  /** Starts building `b`: '' when it did, else why not. */
  start(b) {
    if (this.site) return this.site.ready ? 'Put the one that is ready first' : 'One at a time';
    const it = BUILDINGS[b];
    const lacks = this.lacks(it.needs);
    if (lacks.length > 0) return `Needs: ${lacks.join(', ')}`;
    if (Building.activeCount >= MOST_BUILDINGS - 2) return 'There is no room for more';
    if (!this.canPay(it.cost)) return 'Not enough';
    this.pay(it.cost);
    this.site = { b, leftMs: it.build * 1000, ready: false };
    return '';
  }

  cancel() {
    if (!this.site) return;
    this.pay(BUILDINGS[this.site.b].cost, true);
    this.site = null;
  }

  /** Whether building `b` fits at (x, y): { ok, x, y, node, why }. A pump snaps to its seep. */
  fits(b, x, y) {
    const it = BUILDINGS[b];
    let node = -1;
    if (it.onSeep) {
      node = seepAt(x, y, 90);
      if (node < 0) return { ok: false, x, y, node, why: 'It goes on an oil seep' };
      x = Nodes.x[node];
      y = Nodes.y[node];
      if (Nodes.entity[node] >= 0) return { ok: false, x, y, node, why: 'There is a pump on it' };
    }
    if (!inWorld(x, y, 120)) return { ok: false, x, y, node, why: 'Too near the edge' };
    const reach = NEAR_BASE + (it.onSeep || it.key === 'depot' ? 520 : 0);
    if (!this.bases.some((base) => (base.x - x) ** 2 + (base.y - y) ** 2 < reach * reach)) return { ok: false, x, y, node, why: 'Too far from the base' };
    // Its floor, and a way round it.
    for (let dy = -it.deep / 2 - 26; dy <= it.deep / 2 + 34; dy += 15) {
      for (let dx = -it.wide / 2 - 26; dx <= it.wide / 2 + 26; dx += 15) if (!isFree(x + dx, y + dy) || wetAt(x + dx, y + dy) > 0) return { ok: false, x, y, node, why: 'Something is in the way' };
    }
    // Where the harvest is brought in, and where squads come out, stays open: a door shut in starves a base.
    for (const base of this.bases) {
      const its = BUILDINGS[base.b];
      if (!its.depot && its.key !== 'barracks' && its.key !== 'factory') continue;
      const gap = y - it.deep / 2 - (base.y + its.deep / 2);
      if (gap > -its.deep && gap < 64 && Math.abs(base.x - x) < (its.wide + it.wide) / 2 + 4) return { ok: false, x, y, node, why: 'It would shut a door' };
    }
    for (const put of this.put) if (Math.abs(put.x - x) < (put.wide + it.wide) / 2 + 26 && Math.abs(put.y - y) < (put.deep + it.deep) / 2 + 30) return { ok: false, x, y, node, why: 'Something is in the way' };
    return { ok: true, x, y, node, why: '' };
  }

  /** Puts what is ready at (x, y). Returns whether it stands. */
  place(x, y) {
    if (!this.site?.ready) return false;
    const { b } = this.site;
    const at = this.fits(b, x, y);
    if (!at.ok || !this.raise(b, at.x, at.y, at.node)) return false;
    this.site = null;
    return true;
  }

  /** Building `b` goes up at (x, y); `ready`: it stands already. Returns it, or false. */
  raise(b, x, y, node = -1, ready = 0) {
    const it = BUILDINGS[b];
    const entity = Building.spawn({ x, y, side: this.side, building: b, node, ready });
    if (!entity) return false;
    // Till the navigation knows of it.
    const put = { x, y, wide: it.wide, deep: it.deep };
    this.put.push(put);
    setTimeout(() => this.put.splice(this.put.indexOf(put), 1), 3000);
    flatten(x, y, Math.max(it.wide, it.deep) * 0.62);
    // What grew there is gone for good.
    for (let k = 0; k < Nodes.count[0]; k++) {
      if (Nodes.good[k] !== FOOD || Math.abs(Nodes.x[k] - x) > it.wide / 2 + 30 || Math.abs(Nodes.y[k] - y) > it.deep / 2 + 30) continue;
      Nodes.left.store(0, k);
      Nodes.backMs[k] = 0;
    }
    War.solids.add(1);
    return entity;
  }

  /** Power `k` on (x, y). */
  strike(k, x, y) {
    if (this.loads[k] !== 0) return false;
    this.loads[k] = POWERS[k].load * 1000;
    const slot = War.asked.load() % ORDERS;
    War.askKind[slot] = k;
    War.askSide[slot] = this.side;
    War.askX[slot] = x;
    War.askY[slot] = y;
    War.asked.add(1);
    return true;
  }
}

/** The oil seep within `reach` px of (x, y), -1 for none. */
export function seepAt(x, y, reach) {
  let best = -1;
  let least = reach * reach;
  for (let k = 0; k < Nodes.count[0]; k++) {
    if (Nodes.good[k] !== OIL) continue;
    const d2 = (Nodes.x[k] - x) ** 2 + (Nodes.y[k] - y) ** 2;
    if (d2 < least) {
      least = d2;
      best = k;
    }
  }
  return best;
}

// ---- formations ----

/**
 * `n` free places round (x, y) in ranks across (dx, dy), the way they come: the first rank ahead. [[x, y], ...], by ranks,
 * each from left to right.
 */
export function slots(n, x, y, dx, dy, room, back = 0) {
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const ux = dx / d;
  const uy = dy / d;
  const columns = Math.max(1, Math.ceil(Math.sqrt(n) * 1.35));
  const ranks = Math.ceil(n / columns);
  const spots = [];
  for (let r = 0; spots.length < n && r < ranks * 4 + 8; r++) {
    // The middle of the block on the point; with `back`, behind another block.
    const along = back > 0 ? -back - r * room : ((ranks - 1) / 2 - r) * room;
    for (let c = 0; c < columns && spots.length < n; c++) {
      const across = (c - (columns - 1) / 2) * room + (r % 2) * room * 0.5;
      const sx = x + ux * along - uy * across;
      const sy = y + (uy * along + ux * across) * 0.85;
      if (inWorld(sx, sy, 70) && isFree(sx, sy)) spots.push([sx, sy]);
    }
  }
  while (spots.length < n) spots.push([x + (Math.random() - 0.5) * CELL * 2, y + (Math.random() - 0.5) * CELL * 2]);
  return spots;
}

/**
 * Sends `units` (indices) to (x, y) with `order`, or at `aim` (an enemy, or a node to harvest). The vehicles go ahead, the
 * soldiers behind them, each to the place of the formation it has the shortest way to.
 */
export function command(units, order, x, y, aim = -1) {
  if (units.length === 0) return;
  freeNear(x, y, _spot);
  const [viaX, viaY] = _spot;
  let cx = 0;
  let cy = 0;
  for (const i of units) {
    cx += Transform.x[i];
    cy += Transform.y[i];
  }
  cx /= units.length;
  cy /= units.length;
  const dx = viaX - cx;
  const dy = viaY - cy;
  if (order === ORDER.ATTACK || order === ORDER.GATHER || order === ORDER.BOARD) {
    for (const i of units) tell(i, order, x, y, viaX, viaY, aim);
    return;
  }
  if (order === ORDER.HOLD || (order === ORDER.GUARD && aim === -2)) {
    // Where they stand.
    for (const i of units) tell(i, order, Transform.x[i], Transform.y[i]);
    return;
  }
  const steel = units.filter((i) => Unit.kind[i] >= FIRST_VEHICLE);
  const men = units.filter((i) => Unit.kind[i] < FIRST_VEHICLE);
  // Those that stand together go as they stand: an army keeps its ranks. The scattered form up where they are sent.
  const room = Math.sqrt(men.length * MAN_ROOM ** 2 + steel.length * VEHICLE_ROOM ** 2);
  const spread = Math.sqrt(units.reduce((sum, i) => sum + (Transform.x[i] - cx) ** 2 + (Transform.y[i] - cy) ** 2, 0) / units.length);
  if (spread < room * 0.95 + 20 && dx * dx + dy * dy > spread * spread * 1.4) {
    for (const i of units) {
      let toX = Transform.x[i] + dx;
      let toY = Transform.y[i] + dy;
      if (!inWorld(toX, toY, 70) || !isFree(toX, toY)) {
        freeNear(Math.min(WORLD_W - 90, Math.max(90, toX)), Math.min(WORLD_H - 80, Math.max(110, toY)), _spot, 5);
        [toX, toY] = _spot;
      }
      tell(i, order, toX, toY, viaX, viaY);
    }
    return;
  }
  if (steel.length > 0) form(steel, slots(steel.length, viaX, viaY, dx, dy, VEHICLE_ROOM));
  if (men.length > 0) {
    const depth = steel.length > 0 ? Math.ceil(steel.length / Math.ceil(Math.sqrt(steel.length) * 1.35)) * VEHICLE_ROOM * 0.5 + 40 : 0;
    form(men, slots(men.length, viaX, viaY, dx, dy, MAN_ROOM, depth));
  }

  function form(list, spots) {
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    const ux = dx / d;
    const uy = dy / d;
    const columns = Math.max(1, Math.ceil(Math.sqrt(list.length) * 1.35));
    // Those ahead take the first ranks; in each, the leftmost its left end.
    const line = list.map((i) => ({ i, along: (Transform.x[i] - cx) * ux + (Transform.y[i] - cy) * uy, across: (Transform.y[i] - cy) * ux - (Transform.x[i] - cx) * uy }));
    line.sort((a, b) => b.along - a.along);
    for (let from = 0; from < line.length; from += columns) {
      const rank = line.slice(from, from + columns).sort((a, b) => a.across - b.across);
      rank.forEach(({ i }, k) => tell(i, order, spots[from + k][0], spots[from + k][1], viaX, viaY));
    }
  }
}

/** Every living soldier and vehicle of `side` that `wants` takes. */
export function muster(side, wants = () => true) {
  const units = [];
  for (const i of ARMY[side].getAllActive()) if (Unit.alive[i] === 1 && wants(i)) units.push(i);
  for (const i of Vehicle.getAllActive()) if (Unit.alive[i] === 1 && Unit.side[i] === side && wants(i)) units.push(i);
  return units;
}
export const isFighter = (i) => Unit.kind[i] !== WORKER && Unit.kind[i] < FIRST_BUILDING;
