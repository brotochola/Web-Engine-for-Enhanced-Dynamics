// rival.js: the machine's head: it works the land, builds, trains and attacks, by the player's own rules (commander.js) and
// with the same money. The level (levels.js) changes how fast it works, how many it waits for and how long it leaves the
// player alone. ?bot=1 gives it the player's side too.

import { BaseState, Building } from './base.js';
import { BUILDINGS, POWERS, building } from './buildings.js';
import { command, isFighter, muster } from './commander.js';
import { carries } from './controls.js';
import { LEVELS } from './levels.js';
import { FIELDS, GOLD_SPOTS, STARTS } from './map.js';
import { viaNear } from './nav.js';
import { WORLD_H, WORLD_W } from './params.js';
import { ARMY } from './soldier.js';
import { CROSSINGS } from './river.js';
import { ORDER, Unit, tell } from './unit.js';
import { FIRST_VEHICLE, FOOD, GOLD, OIL, SOLDIERS, VEHICLES, WOOD, WORKER } from './units.js';
import { Vehicle, Wheels, seated } from './vehicle.js';
import { Nodes, War, nearestNode } from './war.js';

const { Transform } = WEED;
const _via = [0, 0];

/** What it builds, in order; then more of what it trains with. */
const PLAN = ['power', 'barracks', 'depot', 'pump', 'tower', 'factory', 'power', 'pump', 'radar', 'barracks', 'bunker', 'power', 'depot', 'factory', 'lab', 'power', 'coil', 'pump', 'tower', 'barracks', 'power', 'bunker', 'factory', 'coil', 'power', 'barracks'];

/** How many together are worth each power (buildings.js's POWERS). */
const CROWDS = [22, 30, 60];

/** Vehicles count for more. */
const worth = (i) => (Unit.kind[i] >= FIRST_VEHICLE ? 7 : 1);
const kindOf = (key) => SOLDIERS.findIndex((s) => s.key === key);
const steelOf = (key) => FIRST_VEHICLE + VEHICLES.findIndex((v) => v.key === key);
/** What it trains, by turns, once it can. */
const MEN = ['rifle', 'gunner', 'rifle', 'rocket', 'grenadier', 'gunner', 'rifle', 'flamer', 'rocket'].map(kindOf);
const STEEL = ['apc', 'light', 'heavy', 'light', 'rockets', 'heavy', 'titan'].map(steelOf);

export class Rival {
  /** `truce`: minutes it attacks nobody at first. */
  constructor(commander, level, truce = 0) {
    this.head = commander;
    this.play(level);
    /** It does nothing (debug.js). */
    this.asleep = false;
    /** A mission's (missions.js): it only sends whoever is idle at the enemy; and whether it builds. */
    this.horde = false;
    this.builds = true;
    this.truceMs = truce * 60000;
    this.reset();
  }

  /** It is as hard as `level` says from now on. */
  play(level) {
    this.level = { ...LEVELS[level] };
    this.head.pace = this.level.pace;
  }

  /** Everybody it has goes for the enemy now, truce or not. Returns how many. */
  charge() {
    this.truceMs = 0;
    const all = muster(this.head.side, isFighter);
    const goal = all.length > 0 ? this.prey(all) : null;
    if (goal) command(all, ORDER.HUNT, goal.x, goal.y);
    return goal ? all.length : 0;
  }

  reset() {
    this.inMs = 600;
    this.step = 0;
    this.manTurn = 0;
    this.steelTurn = 0;
    /** Vehicles ordered so far. */
    this.tanks = 0;
    this.wave = this.level.first;
    this.waves = 0;
    /** Ms till another attack may set off. */
    this.restMs = 0;
    this.alarm = 0;
    this.defendsMs = 0;
    this.noPlace = 0;
    /** A carrier behind their lines: { car, men, phase, forMs }, or null; and when the next one goes. */
    this.raid = null;
    this.raidIn = 150000 / this.level.pace;
  }

  get enemy() {
    return 1 - this.head.side;
  }

  update(ms) {
    if (this.asleep) return;
    if (this.defendsMs > 0) this.defendsMs -= ms;
    if (this.truceMs > 0) this.truceMs = Math.max(0, this.truceMs - ms);
    if (this.restMs > 0) this.restMs -= ms;
    if ((this.inMs -= ms) > 0) return;
    this.inMs = this.level.thinkMs;
    if (War.battle[0] === 1) {
      this.fight();
      return;
    }
    if (this.horde) {
      const idle = muster(this.head.side, (i) => isFighter(i) && Unit.order[i] === ORDER.GUARD && Unit.target[i] < 0);
      const goal = idle.length > 0 ? this.prey(idle) : null;
      if (goal) command(idle, ORDER.HUNT, goal.x, goal.y);
      return;
    }
    this.work();
    if (this.builds) this.build();
    this.train();
    if (this.level.raids && this.truceMs === 0) this.drop();
    this.fight();
    if (this.level.sky && this.truceMs === 0) this.sky();
  }

  // ---- the land ----

  work() {
    const { head } = this;
    const hands = head.hands();
    const workers = hands.reduce((sum, n) => sum + n, 0);
    if (workers + head.queued(WORKER) * SOLDIERS[WORKER].squad < this.level.workers + Math.min(60, this.step * 2) && head.queued(WORKER) < 2) head.train(WORKER);
    // Some leave what there is too much of for what is short.
    const wanted = head.wants(hands);
    const [most, , least] = wanted;
    let moves = head.stock(most) < 400 && head.stock(least) > 1000 && hands[least] > 3 ? 2 : 0;
    if (hands[4] === 0 && moves === 0) return;
    for (const i of ARMY[head.side].getAllActive()) {
      if (Unit.kind[i] !== WORKER || Unit.alive[i] !== 1) continue;
      if (Unit.order[i] === ORDER.GATHER) {
        if (moves === 0 || Unit.aim[i] < 0 || Nodes.good[Unit.aim[i]] !== least) continue;
        moves--;
        hands[least]--;
      }
      for (const good of head.wants(hands)) {
        const node = nearestNode(good, Transform.x[i], Transform.y[i], 2600);
        if (node < 0) continue;
        hands[good]++;
        command([i], ORDER.GATHER, Nodes.x[node], Nodes.y[node], node);
        break;
      }
    }
  }

  // ---- the base ----

  build() {
    const { head } = this;
    if (head.site?.ready) {
      this.put(head.site.b);
      return;
    }
    if (head.site || this.wantsSteel() || (head.bases.length >= this.level.buildings && !head.dark)) return;
    // Light first.
    let key = head.dark ? 'power' : PLAN[this.step];
    if (key === undefined) {
      const more = ['barracks', 'power', 'factory', 'tower', 'coil', 'bunker'];
      key = more[this.step % more.length];
    }
    // Oil is what tanks want most.
    const dry = !head.dark && head.has('factory') && head.stock(OIL) < 150 && head.stock(GOLD) > 900 && head.count('pump') < 6 && this.seep() >= 0;
    if (dry) key = 'pump';
    if (key === 'pump' && this.seep() < 0) {
      this.step++;
      return;
    }
    if (head.start(building(key)) === '' && !head.dark && !dry) this.step++;
  }

  /** With a factory, tanks come between one building and the next. */
  wantsSteel() {
    const { head } = this;
    if (!head.has('factory') || head.dark) return false;
    return this.tanks < (this.step - 5) * 1.3 && this.steel() < this.level.tanks;
  }

  seep() {
    const { head } = this;
    const home = head.bases[0];
    if (!home) return -1;
    let best = -1;
    let least = Infinity;
    for (let k = 0; k < Nodes.count[0]; k++) {
      if (Nodes.good[k] !== OIL || Nodes.entity[k] >= 0) continue;
      if (!head.fits(building('pump'), Nodes.x[k], Nodes.y[k], true).ok) continue;
      const d = (Nodes.x[k] - home.x) ** 2 + (Nodes.y[k] - home.y) ** 2;
      if (d < least) {
        least = d;
        best = k;
      }
    }
    return best;
  }

  /** Finds a place for `b`: guns towards the enemy, depots by the fields, the rest round the headquarters. */
  put(b) {
    const { head } = this;
    const it = BUILDINGS[b];
    if (it.onSeep) {
      const node = this.seep();
      if (node < 0 || !head.place(Nodes.x[node], Nodes.y[node])) head.cancel();
      return;
    }
    const home = head.bases.find((base) => base.key === 'hq') ?? head.bases[0];
    if (!home) return;
    let near = home;
    if (it.key === 'depot') {
      // By the gold, then by the fields, by turns.
      const depots = head.count('depot');
      const spots = depots % 2 === 0 ? GOLD_SPOTS.map(([x, y]) => ({ x, y })) : FIELDS;
      near = [...spots].sort((p, q) => (p.x - home.x) ** 2 + (p.y - home.y) ** 2 - (q.x - home.x) ** 2 - (q.y - home.y) ** 2)[Math.min(3, depots >> 1)];
    } else if (it.defence) {
      const angle = Math.atan2(WORLD_H / 2 - home.y, WORLD_W / 2 - home.x) + (Math.random() - 0.5) * 1.7;
      near = { x: home.x + Math.cos(angle) * 480, y: home.y + Math.sin(angle) * 380 };
    }
    let best = null;
    for (let tries = 0; tries < 70; tries++) {
      const angle = Math.random() * Math.PI * 2;
      const away = (it.defence ? 20 : 150) + Math.random() * (it.key === 'depot' ? 330 : it.defence ? 260 : 480);
      const at = head.fits(b, near.x + Math.cos(angle) * away, near.y + Math.sin(angle) * away * 0.8, true);
      if (!at.ok) continue;
      const worth = (at.x - near.x) ** 2 + (at.y - near.y) ** 2 + Math.random() * 9000;
      if (!best || worth < best.worth) best = { ...at, worth };
    }
    if (best && head.place(best.x, best.y)) {
      this.noPlace = 0;
      this.rally();
    } else if (++this.noPlace > 12) {
      this.noPlace = 0;
      head.cancel();
    }
  }

  /** Its people gather between the base and the enemy. */
  rally() {
    const { x, y } = this.camp();
    for (const base of this.head.bases) {
      if (base.key !== 'barracks' && base.key !== 'factory') continue;
      BaseState.rallyX[base.i] = x + (Math.random() - 0.5) * 200;
      BaseState.rallyY[base.i] = y + (Math.random() - 0.5) * 140;
    }
  }

  camp() {
    const home = this.head.bases[0] ?? STARTS[this.head.side];
    const angle = Math.atan2(WORLD_H / 2 - home.y, WORLD_W / 2 - home.x);
    return { x: home.x + Math.cos(angle) * 430, y: home.y + Math.sin(angle) * 330 };
  }

  steel() {
    return muster(this.head.side, (i) => Unit.kind[i] >= FIRST_VEHICLE).length;
  }

  train() {
    const { head } = this;
    // With those on their way: a squad is a dozen.
    if (muster(head.side, isFighter).reduce((sum, i) => sum + worth(i), 0) + head.busy('barracks') * 12 >= this.wave + this.level.guard) return;
    // Some is kept for the next building.
    const saves = PLAN[this.step] && !this.wantsSteel() ? BUILDINGS[building(PLAN[this.step])].cost : [0, 0, 0, 0];
    const spare = (cost) => cost.every((n, good) => head.stock(good) - n >= (good === FOOD ? 100 : saves[good] * 0.8));
    const most = this.level.guard < Infinity ? 1 : 2 + head.count('barracks');
    for (let tries = 0; tries < MEN.length && head.busy('barracks') < most; tries++) {
      const kind = MEN[this.manTurn % MEN.length];
      if (spare(SOLDIERS[kind].cost)) {
        head.train(kind);
        this.manTurn++;
      } else if (head.lacks(SOLDIERS[kind].needs).length > 0 || head.stock(FOOD) > 700) this.manTurn++;
      else break;
    }
    const kind = STEEL[this.steelTurn % STEEL.length];
    if (!head.has('factory') || head.busy('factory') >= 2 || this.steel() >= this.level.tanks) return;
    if (head.lacks(VEHICLES[kind - FIRST_VEHICLE].needs).length > 0) this.steelTurn++;
    else if (spare(VEHICLES[kind - FIRST_VEHICLE].cost) && head.train(kind) === '') {
      this.steelTurn++;
      this.tanks++;
    } else if (head.stock(GOLD) > 1400) this.steelTurn++;
  }

  // ---- the war ----

  fight() {
    const { side } = this.head;
    const alarm = War.alarm.load(side);
    const idle = (i) => isFighter(i) && Unit.order[i] === ORDER.GUARD && Unit.target[i] < 0;
    if (alarm !== this.alarm && War.battle[0] === 0) {
      this.alarm = alarm;
      const x = War.alarmX[side];
      const y = War.alarmY[side];
      // Somebody is in the house: whoever is near goes there.
      if (this.defendsMs <= 0 && this.head.bases.some((b) => (b.x - x) ** 2 + (b.y - y) ** 2 < 620 ** 2)) {
        this.defendsMs = 4000;
        const near = muster(side, (i) => idle(i) && (Transform.x[i] - x) ** 2 + (Transform.y[i] - y) ** 2 < 1500 ** 2);
        command(near, ORDER.HUNT, x, y);
        return;
      }
    }
    let ready = muster(side, idle);
    const strength = ready.reduce((sum, i) => sum + worth(i), 0);
    if (War.battle[0] === 1) {
      // Each stretch of the line goes for what is before it, in the ranks it stands in.
      ready.sort((a, b) => Transform.y[a] - Transform.y[b]);
      const groups = Math.min(12, Math.ceil(ready.length / 220));
      for (let g = 0; g < groups; g++) {
        const some = ready.slice(Math.floor((g * ready.length) / groups), Math.floor(((g + 1) * ready.length) / groups));
        const goal = this.prey(some);
        if (!goal) continue;
        const y = some.reduce((sum, i) => sum + Transform.y[i], 0) / some.length;
        const x = some.reduce((sum, i) => sum + Transform.x[i], 0) / some.length;
        viaNear(goal.x, goal.y, _via);
        for (const i of some) tell(i, ORDER.HUNT, Transform.x[i] + goal.x - x, Transform.y[i] + (goal.y - y) * 0.8, _via[0], _via[1]);
      }
      return;
    }
    if (this.truceMs > 0) return;
    // Those far from home that have nothing left to do go on; the rest wait for the next wave.
    const home = this.camp();
    const abroad = ready.filter((i) => (Transform.x[i] - home.x) ** 2 + (Transform.y[i] - home.y) ** 2 > 1300 ** 2);
    if (abroad.length > 0) {
      const goal = this.prey(abroad);
      if (goal) command(abroad, ORDER.HUNT, goal.x, goal.y);
    }
    if (strength < this.wave || this.restMs > 0) return;
    if (this.level.guard < Infinity) {
      // No more than were said.
      let left = this.wave;
      ready = ready.filter((i) => left > 0 && (left -= worth(i)) > -worth(i));
    }
    const goal = this.prey(ready);
    if (!goal) return;
    this.waves++;
    this.wave = Math.min(this.level.most, this.wave * this.level.grows);
    this.restMs = this.level.restS * 1000;
    // The first comes by the bridge; then some go round by a ford, and all of them meet at the enemy's.
    const ways = CROSSINGS.slice(1);
    const share = this.waves === 1 ? 0 : 0.3 + Math.random() * 0.4;
    const round = ready.slice(0, Math.floor(ready.length * share));
    const rest = ready.slice(round.length);
    command(rest, ORDER.HUNT, goal.x, goal.y);
    if (round.length < 6) {
      command(round, ORDER.HUNT, goal.x, goal.y);
      return;
    }
    const ford = ways[Math.floor(Math.random() * ways.length)];
    command(round, ORDER.HUNT, ford.x + (this.enemy === 0 ? -240 : 240), ford.y);
  }

  /** Now and then a carrier full of soldiers goes round by a ford and lets them out among the enemy's workers. */
  drop() {
    const { side } = this.head;
    if (!this.raid) {
      if ((this.raidIn -= this.level.thinkMs) > 0) return;
      const idle = (i) => Unit.order[i] === ORDER.GUARD && Unit.target[i] < 0;
      const [car] = muster(side, (i) => carries(i) && idle(i));
      if (car === undefined) return;
      const men = muster(side, (i) => isFighter(i) && Unit.kind[i] < FIRST_VEHICLE && idle(i) && (Transform.x[i] - Transform.x[car]) ** 2 + (Transform.y[i] - Transform.y[car]) ** 2 < 700 ** 2)
        .slice(0, VEHICLES[Unit.kind[car] - FIRST_VEHICLE].seats);
      if (men.length < 8) return;
      command([car], ORDER.HOLD, 0, 0);
      command(men, ORDER.BOARD, Transform.x[car], Transform.y[car], car);
      this.raid = { car, phase: 'board', forMs: 0 };
      this.raidIn = (170000 + Math.random() * 60000) / this.level.pace;
      return;
    }
    const { raid } = this;
    const { car } = raid;
    raid.forMs += this.level.thinkMs;
    if (Unit.alive[car] !== 1 || Unit.side[car] !== side || raid.forMs > 120000) {
      this.raid = null;
      return;
    }
    const x = Transform.x[car];
    const y = Transform.y[car];
    if (raid.phase === 'board') {
      if (seated(car) < 8 && raid.forMs < 15000) return;
      if (seated(car) === 0) {
        this.raid = null;
        return;
      }
      // By the ford farther from the bridge's fight, to a field of theirs.
      const ways = CROSSINGS.slice(1);
      const ford = ways[Math.floor(Math.random() * ways.length)];
      const home = STARTS[this.enemy];
      raid.to = [...FIELDS].sort((a, b) => (a.x - home.x) ** 2 + (a.y - home.y) ** 2 - (b.x - home.x) ** 2 - (b.y - home.y) ** 2)[Math.floor(Math.random() * 3)];
      raid.phase = 'ford';
      raid.ford = ford;
      command([car], ORDER.MOVE, ford.x, ford.y);
    } else if (raid.phase === 'ford') {
      if ((x - raid.ford.x) ** 2 + (y - raid.ford.y) ** 2 > 120 ** 2 && Unit.order[car] !== ORDER.GUARD) return;
      raid.phase = 'go';
      command([car], ORDER.MOVE, raid.to.x, raid.to.y);
    } else if (Unit.order[car] === ORDER.GUARD || (x - raid.to.x) ** 2 + (y - raid.to.y) ** 2 < 150 ** 2) {
      Wheels.opens[car]++;
      this.raid = null;
    }
  }

  /** What to go for: the enemy's building nearest to them; else its people. */
  prey(units) {
    let x = 0;
    let y = 0;
    for (const i of units) {
      x += Transform.x[i];
      y += Transform.y[i];
    }
    x /= units.length;
    y /= units.length;
    let best = null;
    const nearest = (list, step = 1) => {
      for (let k = 0; k < list.length; k += step) {
        const i = list[k];
        if (Unit.side[i] !== this.enemy || Unit.alive[i] !== 1) continue;
        const d = (Transform.x[i] - x) ** 2 + (Transform.y[i] - y) ** 2;
        if (!best || d < best.d) best = { d, x: Transform.x[i], y: Transform.y[i] };
      }
    };
    nearest(Building.getAllActive());
    if (best) return { x: best.x, y: best.y + 60 };
    nearest(Vehicle.getAllActive());
    const men = ARMY[this.enemy].getAllActive();
    nearest(men, Math.max(1, Math.floor(men.length / 200)));
    return best;
  }

  /** Napalm and bombs on the thick of them, when there is a crowd worth it. */
  sky() {
    const { head } = this;
    POWERS.forEach((power, k) => {
      if (head.loads[k] !== 0 || Math.random() > 0.3) return;
      const all = ARMY[this.enemy].getAllActive();
      let best = null;
      for (let tries = 0; tries < 14; tries++) {
        const i = all[Math.floor(Math.random() * all.length)];
        if (i === undefined || Unit.side[i] !== this.enemy) continue;
        let round = 0;
        for (let n = 0; n < 60; n++) {
          const j = all[Math.floor(Math.random() * all.length)];
          if ((Transform.x[j] - Transform.x[i]) ** 2 + (Transform.y[j] - Transform.y[i]) ** 2 < 150 ** 2) round++;
        }
        if (!best || round > best.round) best = { round, x: Transform.x[i], y: Transform.y[i] };
      }
      if (best && (best.round / 60) * all.length >= CROWDS[k]) head.strike(k, best.x, best.y);
    });
  }
}
