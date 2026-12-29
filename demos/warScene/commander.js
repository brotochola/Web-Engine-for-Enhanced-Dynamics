// commander.js: one side's head, on the page: what stands, what is paid, what is being built and trained, and the orders its
// people get. The player's hands (controls.js, hud.js) and the rival (rival.js) both act through one of these, by the same
// rules.

import { Building, BaseState } from './base.js';
import { BUILDINGS, POWERS, building } from './buildings.js';
import { onKnobs } from './knobs.js';
import { clearLand, inTheWay } from './map.js';
import { COLUMNS, Gates, freeNear, isFree } from './nav.js';
import { wetAt } from './river.js';
import { CELL, MOST_BUILDINGS, MOST_MEN, MOST_VEHICLES, MOST_WALLS, WORLD_H, WORLD_W } from './params.js';
import { ARMY } from './soldier.js';
import { ORDER, Unit, hundredths, tell } from './unit.js';
import {
  FIRST_BUILDING, FIRST_VEHICLE, FOOD, GOLD, GOODS, MAN_ROOM, OIL, SOLDIERS, VEHICLES, VEHICLE_ROOM, WOOD, WORKER,
} from './units.js';
import { Vehicle } from './vehicle.js';
import { Wall, WallState, Walls, gateLine, wallLine, wholeOf } from './walls.js';
import { Nodes, ORDERS, War, inWorld, nearestNode } from './war.js';

const { Network, Transform } = WEED;

/** Without power everything takes this much longer. */
const DARK = 2;
const QUEUE = 30;
/** How many hands each good is worth, by the prices. */
const WANTED = [1.4, 1.1, 1.6];
const LINES = ['hq', 'barracks', 'factory'];
/** Ms that what is repeated waits for its price before the next in turn goes. */
const PATIENCE = 9000;
const MOST_STEEL_A_SIDE = Math.floor(MOST_VEHICLES / 2) - 4;

/** Everything that is trained: { name, cost, train, needs, line }, by Unit.kind. */
export const TRAINED = [
  ...SOLDIERS.map((s, k) => ({ ...s, line: k === WORKER ? 'hq' : 'barracks' })),
  ...VEHICLES.map((v) => ({ ...v, squad: 1, line: 'factory' })),
];
onKnobs(() => [...SOLDIERS, ...VEHICLES].forEach(({ train, squad = 1 }, k) => Object.assign(TRAINED[k], { train, squad })));

const _spot = [0, 0];
/** What was put a moment ago, by either side. */
const _put = [];
/** The navigation's cell at (x, y). */
const cellOf = (x, y) => Math.floor(y / CELL) * COLUMNS + Math.floor(x / CELL);

export class Commander {
  constructor(side) {
    this.side = side;
    /** How fast its people build and train, and how much of the price they pay: the rival's handicap or favour. */
    this.pace = 1;
    /** The debug panel's (debug.js): nothing is paid nor needed; and how many times as fast again. */
    this.free = false;
    this.quick = 1;
    this.reset();
  }

  reset() {
    /** { i, b, key, x, y, up } of each building that stands. */
    this.bases = [];
    /** What is being built: { b, leftMs, ready }, or null. */
    this.site = null;
    /**
     * What waits for a building of each kind: `waits`, paid already, then `loops`, over and over, by turns. Every building takes
     * one at a time: `works`, by its index: { kind, line, leftMs, loops }.
     */
    this.lines = Object.fromEntries(LINES.map((key) => [key, { waits: [], loops: [], turn: 0, shortMs: 0 }]));
    this.works = new Map();
    /** ms till each power is ready; Infinity while what it needs does not stand. */
    this.loads = POWERS.map(() => Infinity);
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
    return this.free || cost.every((n, good) => this.stock(good) >= n);
  }

  pay(cost, back = false) {
    if (this.free) return;
    cost.forEach((n, good) => n > 0 && War.stock.add(back ? n : -n, this.side * GOODS.length + good));
  }

  /** The names of what has to stand before `needs`, and does not. */
  lacks(needs) {
    const keys = needs === undefined || this.free ? [] : Array.isArray(needs) ? needs : [needs];
    return keys.filter((key) => !this.has(key)).map((key) => BUILDINGS[building(key)].name);
  }

  // ---- it trains ----

  /** Orders a squad (or a vehicle) of `kind`: '' when it is in the queue, else why not. */
  train(kind) {
    const it = TRAINED[kind];
    const lacks = this.lacks([it.line, ...(it.needs === it.line ? [] : [it.needs])]);
    if (lacks.length > 0) return `Needs: ${lacks.join(', ')}`;
    const { waits } = this.lines[it.line];
    if (waits.length >= QUEUE) return 'The queue is full';
    if (!this.canPay(it.cost)) return 'Not enough';
    this.pay(it.cost);
    waits.push(kind);
    return '';
  }

  /** `kind` over and over, or (again) no more: '' when it did, else why not. */
  loop(kind) {
    const it = TRAINED[kind];
    const { loops } = this.lines[it.line];
    if (loops.includes(kind)) {
      loops.splice(loops.indexOf(kind), 1);
      return '';
    }
    const lacks = this.lacks([it.line, ...(it.needs === it.line ? [] : [it.needs])]);
    if (lacks.length > 0) return `Needs: ${lacks.join(', ')}`;
    loops.push(kind);
    return '';
  }

  loops(kind) {
    return this.lines[TRAINED[kind].line].loops.includes(kind);
  }

  /** `kind` is not wanted any more: no more of it over and over, else the last that waits, else one at work. Its price back. */
  untrain(kind) {
    const { waits, loops } = this.lines[TRAINED[kind].line];
    if (loops.includes(kind)) {
      loops.splice(loops.indexOf(kind), 1);
      return true;
    }
    const k = waits.lastIndexOf(kind);
    if (k >= 0) waits.splice(k, 1);
    else {
      let last = -1;
      let most = -1;
      for (const [i, work] of this.works) {
        if (work.kind !== kind || work.leftMs <= most) continue;
        last = i;
        most = work.leftMs;
      }
      if (last < 0) return false;
      this.drop(last);
      return true;
    }
    this.pay(TRAINED[kind].cost, true);
    return true;
  }

  /** What building `i` was making is not made: its price back. */
  drop(i) {
    this.pay(TRAINED[this.works.get(i).kind].cost, true);
    this.works.delete(i);
    if (Unit.alive[i] === 1) BaseState.makes[i] = 0;
  }

  /** How many of `kind` wait or are being made. */
  queued(kind) {
    let n = 0;
    for (const waits of this.lines[TRAINED[kind].line].waits) if (waits === kind) n++;
    for (const work of this.works.values()) if (work.kind === kind) n++;
    return n;
  }

  /** How many a kind of building has to make. */
  busy(line) {
    let n = this.lines[line].waits.length;
    for (const work of this.works.values()) if (work.line === line) n++;
    return n;
  }

  /** How far the first of `kind` is, 0 to 1. */
  progress(kind) {
    let most = 0;
    for (const work of this.works.values()) if (work.kind === kind) most = Math.max(most, 1 - work.leftMs / (TRAINED[kind].train * 1000));
    return most;
  }

  /** Whether there is room for one more of `kind`. */
  room(kind) {
    if (kind < FIRST_VEHICLE) return ARMY[this.side].activeCount < MOST_MEN - TRAINED[kind].squad;
    let n = 0;
    for (const i of Vehicle.getAllActive()) if (Unit.side[i] === this.side) n++;
    return n < MOST_STEEL_A_SIDE;
  }

  /** What a building of `line` with nothing to do takes: { kind, loops }, or null. */
  next(line, ms) {
    const it = this.lines[line];
    if (it.waits.length > 0) return { kind: it.waits.shift(), loops: false };
    if (it.loops.length === 0) return null;
    const kind = it.loops[it.turn % it.loops.length];
    if (this.lacks(TRAINED[kind].needs).length === 0 && this.room(kind) && this.canPay(TRAINED[kind].cost)) {
      this.pay(TRAINED[kind].cost);
      it.turn++;
      it.shortMs = 0;
      return { kind, loops: true };
    }
    // The next one may be cheaper.
    if ((it.shortMs += ms) > PATIENCE) {
      it.turn++;
      it.shortMs = 0;
    }
    return null;
  }

  /** Every frame. Returns what came to be: { kind, loops } trained, 'site' when a building is ready to be put. */
  update(ms) {
    const came = [];
    this.look();
    const slow = (this.dark ? DARK : 1) / (this.pace * this.quick);
    for (const i of this.works.keys()) if (!this.bases.some((base) => base.i === i)) this.drop(i);
    for (const base of this.bases) {
      if (!base.up || !(base.key in this.lines)) continue;
      let work = this.works.get(base.i);
      if (!work) {
        const next = this.next(base.key, ms);
        if (!next) continue;
        work = { ...next, line: base.key, leftMs: TRAINED[next.kind].train * 1000 };
        this.works.set(base.i, work);
      }
      work.leftMs = Math.max(0, work.leftMs - ms / slow);
      BaseState.makes[base.i] = Math.max(0.01, 1 - work.leftMs / (TRAINED[work.kind].train * 1000));
      // With no room for it, it waits inside.
      if (work.leftMs > 0 || !this.room(work.kind)) continue;
      this.works.delete(base.i);
      BaseState.makes[base.i] = 0;
      this.deliver(work.kind, base);
      came.push(work);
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

  /** A squad out of the door of `from`, to where it sends its own. */
  deliver(kind, from) {
    let doorX = Building.doorX(from.i);
    let doorY = Building.doorY(from.i);
    // Something was put against the door: out by where there is room.
    if (!isFree(doorX, doorY) && freeNear(doorX, doorY, _spot)) [doorX, doorY] = _spot;
    const toX = BaseState.rallyX[from.i];
    const toY = BaseState.rallyY[from.i];
    if (kind >= FIRST_VEHICLE) {
      const [spot] = slots(1, toX + (Math.random() - 0.5) * 220, toY + (Math.random() - 0.5) * 140, 0, 1, VEHICLE_ROOM);
      Vehicle.spawn({ x: doorX, y: doorY + 14, side: this.side, vehicle: kind - FIRST_VEHICLE, goalX: spot[0], goalY: spot[1], order: ORDER.HUNT, facing: Math.PI / 2 });
      return;
    }
    const { squad } = TRAINED[kind];
    let node = -1;
    if (kind === WORKER) {
      node = BaseState.rallyNode[from.i];
      if (node < 0 || Nodes.left.view[node] <= 0) node = this.nodeInNeed(from.x, from.y);
    }
    const spots = slots(squad, toX, toY, toX - doorX, toY - doorY || 1, MAN_ROOM);
    for (let k = 0; k < squad; k++) {
      ARMY[this.side].spawn({
        x: doorX + ((k % 5) - 2) * 13, y: doorY + Math.floor(k / 5) * 13, kind,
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

  /**
   * Whether building `b` fits at (x, y): { ok, x, y, node, why }. A pump snaps to its seep. Anywhere there is floor for it, and
   * against another if one likes; `roomy` (the rival's): with a way round it, and no door shut.
   */
  fits(b, x, y, roomy = false) {
    const it = BUILDINGS[b];
    let node = -1;
    const no = (why) => ({ ok: false, x, y, node, why });
    if (it.onSeep) {
      node = seepAt(x, y, 90);
      if (node < 0) return no('It goes on an oil seep');
      x = Nodes.x[node];
      y = Nodes.y[node];
      if (Nodes.entity[node] >= 0) return no('There is a pump on it');
    }
    if (!inWorld(x, y, 120)) return no('Too near the edge');
    for (let dy = -it.deep / 2; dy <= it.deep / 2; dy += 14) for (let dx = -it.wide / 2; dx <= it.wide / 2; dx += 14) if (wetAt(x + dx, y + dy) > 0) return no('Not on the water');
    if (this.taken(x, y, it.wide, it.deep) || inTheWay(x, y, it.wide, it.deep, node)) return no('Something is in the way');
    if (roomy) {
      for (let dy = -it.deep / 2 - 26; dy <= it.deep / 2 + 34; dy += 15) for (let dx = -it.wide / 2 - 26; dx <= it.wide / 2 + 26; dx += 15) if (!isFree(x + dx, y + dy)) return no('Something is in the way');
      if (this.taken(x, y, it.wide + 52, it.deep + 60)) return no('Something is in the way');
      // Where the harvest is brought in, and where squads come out, stays open: a door shut in starves a base.
      for (const base of this.bases) {
        const its = BUILDINGS[base.b];
        if (!its.depot && its.key !== 'barracks' && its.key !== 'factory') continue;
        const gap = y - it.deep / 2 - (base.y + its.deep / 2);
        if (gap > -its.deep && gap < 64 && Math.abs(base.x - x) < (its.wide + it.wide) / 2 + 4) return no('It would shut a door');
      }
    }
    return { ok: true, x, y, node, why: '' };
  }

  /** Whether a building or a wall of either side stands on the floor `wide` by `deep` round (x, y). */
  taken(x, y, wide, deep) {
    const over = (ox, oy, w, d) => Math.abs(ox - x) < (w + wide) / 2 - 1 && Math.abs(oy - y) < (d + deep) / 2 - 1;
    for (const i of Building.getAllActive()) {
      if (Unit.alive[i] !== 1) continue;
      const it = BUILDINGS[Unit.kind[i] - FIRST_BUILDING];
      if (it && over(Transform.x[i], Transform.y[i], it.wide, it.deep)) return true;
    }
    if (_put.some((put) => over(put.x, put.y, put.wide, put.deep))) return true;
    if (Wall.activeCount === 0) return false;
    for (let py = y - deep / 2 + 2; py < y + deep / 2 + CELL - 2; py += CELL) {
      for (let px = x - wide / 2 + 2; px < x + wide / 2 + CELL - 2; px += CELL) if (Walls.of[cellOf(Math.min(px, x + wide / 2 - 2), Math.min(py, y + deep / 2 - 2))] !== 0) return true;
    }
    return false;
  }

  /**
   * What wall `b` would do on each cell of a line (walls.js): 'new', 'over' (a harder one over a softer, a gate over a wall), 'is'
   * there, or 'no'.
   */
  wallAt(b, { cell, x, y }) {
    if (Walls.of[cell] !== 0) {
      const old = BUILDINGS[Unit.kind[Walls.entity[cell]] - FIRST_BUILDING];
      if (Walls.of[cell] !== this.side + 1 || !old) return 'no';
      const it = BUILDINGS[b];
      // A line of a harder wall leaves the gates it goes through.
      if (!it.gate && old.gate) return 'is';
      return (it.gate && !old.gate) || old.health < it.health ? 'over' : 'is';
    }
    return inWorld(x, y, 70) && wetAt(x, y) === 0 && !this.taken(x, y, CELL, CELL) && !inTheWay(x, y, CELL, CELL, -1) ? 'new' : 'no';
  }

  /** The cells of wall or gate `b` from (x0, y0) to (x1, y1): { line, upward }. */
  wallCells(b, x0, y0, x1, y1) {
    return BUILDINGS[b].gate ? gateLine(this.side, x0, y0, x1, y1) : { line: wallLine(x0, y0, x1, y1), upward: 0 };
  }

  /** Puts wall `b` from (x0, y0) to (x1, y1), as far as it can be paid; a gate, whole or not at all. Returns { put, why }. */
  wall(b, x0, y0, x1, y1) {
    const it = BUILDINGS[b];
    const lacks = this.lacks(it.needs);
    if (lacks.length > 0) return { put: 0, why: `Needs: ${lacks.join(', ')}` };
    let put = 0;
    const { line, upward } = this.wallCells(b, x0, y0, x1, y1);
    if (it.gate) {
      const does = line.map((at) => this.wallAt(b, at));
      if (does.includes('no')) return { put, why: 'Something is in the way' };
      const pieces = does.filter((what) => what !== 'is').length;
      if (pieces === 0) return { put, why: 'There is one' };
      if (!this.canPay(it.cost.map((n) => n * pieces))) return { put, why: 'Not enough' };
    }
    for (const at of line) {
      const does = this.wallAt(b, at);
      if (does === 'no' || does === 'is') continue;
      if (Wall.activeCount >= MOST_WALLS - 4) return { put, why: 'There is no room for more' };
      if (!this.canPay(it.cost)) return { put, why: 'Not enough' };
      this.pay(it.cost);
      put++;
      if (does === 'over') {
        const i = Walls.entity[at.cell];
        const worn = Unit.health[i] / Unit.full[i];
        Unit.kind[i] = FIRST_BUILDING + b;
        Unit.full[i] = hundredths(it.health);
        Unit.health[i] = hundredths(it.health * worn);
        if (it.gate) {
          WallState.upward[i] = upward;
          Gates.of[at.cell] = this.side + 1;
          Gates.entity[at.cell] = i;
          War.solids.add(1);
        }
        continue;
      }
      this.raiseWall(b, at, upward);
    }
    return { put, why: put > 0 ? '' : 'Something is in the way' };
  }

  /** A piece of wall `b` goes up; `ready`: it stands already. */
  raiseWall(b, { cell, x, y }, upward = 0, ready = 0, health = 1) {
    if (!Wall.spawn({ x, y, side: this.side, building: b, cell, upward, ready, health })) return;
    Walls.of[cell] = this.side + 1;
    if (BUILDINGS[b].gate) Gates.of[cell] = this.side + 1;
    clearLand(x, y, CELL, CELL);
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
    // Till it says itself that it is there.
    const put = { x, y, wide: it.wide, deep: it.deep };
    _put.push(put);
    setTimeout(() => _put.splice(_put.indexOf(put), 1), 3000);
    clearLand(x, y, Math.max(it.wide, it.size[0] * it.scale), it.deep, it.rise * it.scale);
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
    this.call(k, x, y);
    return true;
  }

  /** Power `k` comes down on (x, y), ready or not. */
  call(k, x, y) {
    const slot = War.asked.load() % ORDERS;
    War.askKind[slot] = k;
    War.askSide[slot] = this.side;
    War.askX[slot] = x;
    War.askY[slot] = y;
    War.asked.add(1);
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
 * soldiers behind them, each to the place of the formation it has the shortest way to. From the other page of a war for two, the
 * host is asked to (room.js, obey).
 */
export function command(units, order, x, y, aim = -1) {
  if (units.length === 0) return;
  if (!Network.isHost) {
    Network.sendToHost('command', { units: Int32Array.from(units), order, x, y, aim });
    return;
  }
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

/** Building or wall `i`, or the whole gate, comes down, by its own side's hand: a third of its price back. */
export function demolish(head, i) {
  if (Unit.alive[i] !== 1 || Unit.side[i] !== head.side) return;
  const it = BUILDINGS[Unit.kind[i] - FIRST_BUILDING];
  for (const piece of it.gate ? wholeOf(i) : [i]) {
    head.pay(it.cost.map((n) => Math.floor(n / 3)), true);
    Unit.health[piece] = 0;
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
/** Whether it has something to hit with: all but who mends. */
export const isArmed = (i) => Unit.kind[i] < FIRST_BUILDING && TRAINED[Unit.kind[i]].weapon !== undefined;
