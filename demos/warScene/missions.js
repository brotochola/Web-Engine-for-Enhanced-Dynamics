// missions.js: the campaign: what each mission starts with, what it asks for and what happens meanwhile; and Mission, which
// runs one. A mission is played on the first world, by blue. Its steps come one after another; the goals of a step, together.
//
// A goal: { text, touch?: the same for who plays with fingers, done(field), at?(field): where it is, for the field and the map; point?: the thing of the bar to click }.

import { Building } from './base.js';
import { BUILDINGS, building } from './buildings.js';
import { TRAINED, command, isFighter, muster, slots } from './commander.js';
import { carries } from './controls.js';
import { LEVELS } from './levels.js';
import { GOLD_SPOTS, OIL_SPOTS, STARTS, landThings } from './map.js';
import { BLUE, RED, WORLD_H, WORLD_W } from './params.js';
import { Rival } from './rival.js';
import { CROSSINGS, byRiver, onBlueBank } from './river.js';
import { ARMY, BlueSoldier, RedSoldier } from './soldier.js';
import { ORDER, Unit } from './unit.js';
import { FIRST_VEHICLE, GOODS, MAN_ROOM, SOLDIERS, VEHICLES, VEHICLE_ROOM } from './units.js';
import { Vehicle, seated } from './vehicle.js';
import { Nodes, War } from './war.js';

const { Transform } = WEED;

const [BRIDGE_AT, SOUTH_FORD, NORTH_FORD] = CROSSINGS;
const kindOf = (key) => TRAINED.findIndex((it) => it.key === key);
export const clock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** What a mission works with: it puts people and buildings on the land, and asks how they are. */
export class Field {
  constructor(game, level = 3) {
    this.game = game;
    this.heads = game.heads;
    /** How hard it is: levels.js's. */
    this.level = LEVELS[level];
    this.levelIs = level;
    /** ms of the war's own clock since it began. */
    this.ms = 0;
    this.taken = [];
    this.fallen = new Set();
    /** What a mission remembers. */
    this.has = {};
  }

  // ---- it puts things ----

  /** How many there are of the `n` of `side`'s that a mission was written with. */
  many(side, n) {
    return side === BLUE ? n : Math.max(1, Math.round(n * this.level.foes));
  }

  /** `n` soldiers of `key` in ranks round (x, y); of red's, as many as the level has. Returns their indices. */
  men(side, key, n, x, y, to = 0) {
    const Soldier = side === BLUE ? BlueSoldier : RedSoldier;
    const kind = SOLDIERS.findIndex((s) => s.key === key);
    const all = [];
    for (const [px, py] of slots(this.many(side, n), x, y, side === BLUE ? 1 : -1, side === BLUE ? -0.4 : 0.4, MAN_ROOM + 2, to)) {
      const one = Soldier.spawn({ x: px, y: py, side, kind, facing: side === BLUE ? 0 : Math.PI });
      if (one) all.push(one.index);
    }
    return all;
  }

  steel(side, key, n, x, y) {
    const vehicle = VEHICLES.findIndex((v) => v.key === key);
    const all = [];
    for (const [px, py] of slots(this.many(side, n), x, y, side === BLUE ? 1 : -1, 0, VEHICLE_ROOM)) {
      const one = Vehicle.spawn({ x: px, y: py, side, vehicle, facing: side === BLUE ? -0.4 : 2.7 });
      if (one) all.push(one.index);
    }
    return all;
  }

  /** A building that stands already, at (x, y) or as near as there is room. Returns its index, -1 for none. */
  raise(side, key, x, y) {
    const b = building(key);
    const it = BUILDINGS[b];
    let node = -1;
    let at = { x, y };
    if (it.onSeep) {
      let least = Infinity;
      for (let k = 0; k < Nodes.count[0]; k++) {
        const d = (Nodes.x[k] - x) ** 2 + (Nodes.y[k] - y) ** 2;
        if (GOODS[Nodes.good[k]] !== 'oil' || d >= least) continue;
        least = d;
        node = k;
      }
      at = { x: Nodes.x[node], y: Nodes.y[node] };
    } else at = this.room(it, x, y);
    this.taken.push({ x: at.x, y: at.y, wide: it.wide, deep: it.deep });
    const stands = this.heads[side].raise(b, at.x, at.y, node, 1);
    return stands ? stands.index : -1;
  }

  /** The place nearest to (x, y) where nothing stands. */
  room(it, x, y) {
    const things = landThings();
    const fits = (px, py) => {
      if (px < 160 || py < 200 || px > WORLD_W - 160 || py > WORLD_H - 130 || byRiver(px, py, it.wide / 2 + 30)) return false;
      const inWay = (t, r) => Math.abs(t.x - px) < it.wide / 2 + r && t.y - py < it.deep / 2 + r && py - t.y < it.deep / 2 + r + 20;
      if (things.some((t) => inWay(t, 26))) return false;
      if (GOLD_SPOTS.some(([gx, gy]) => inWay({ x: gx, y: gy }, 90)) || OIL_SPOTS.some(([ox, oy]) => inWay({ x: ox, y: oy }, 70))) return false;
      return this.taken.every((t) => Math.abs(t.x - px) > (t.wide + it.wide) / 2 + 34 || Math.abs(t.y - py) > (t.deep + it.deep) / 2 + 74);
    };
    for (let ring = 0; ring < 34; ring++) {
      for (let k = 0; k < Math.max(1, ring * 6); k++) {
        const angle = (k / Math.max(1, ring * 6)) * Math.PI * 2;
        const px = x + Math.cos(angle) * ring * 26;
        const py = y + Math.sin(angle) * ring * 21;
        if (fits(px, py)) return { x: px, y: py };
      }
    }
    return { x, y };
  }

  /** Several at once: [[key, x, y], ...], the places from the side's headquarters. */
  base(side, list) {
    const home = STARTS[side];
    const way = side === BLUE ? 1 : -1;
    return list.map(([key, dx, dy]) => this.raise(side, key, home.x + dx * way, home.y + dy * way));
  }

  purse(side, goods) {
    goods.forEach((n, good) => War.stock.store(side === BLUE ? Math.round(n * this.level.goods) : n, side * GOODS.length + good));
  }

  /** Red's own head: `horde`: it only sends whoever is idle at us; `builds: false`: it trains and attacks, and builds nothing. */
  rival({ horde = false, builds = true, truce = 0 } = {}) {
    const rival = new Rival(this.heads[RED], this.levelIs, truce);
    rival.horde = horde;
    rival.builds = builds;
    this.game.rivals.push(rival);
    return rival;
  }

  hunt(units, x, y) {
    command(units.filter((i) => Unit.alive[i] === 1), ORDER.HUNT, x, y);
  }

  // ---- it asks ----

  /** Of `list` (indices), how many are down for good. A pool gives a place to another: once down, always down. */
  down(list) {
    for (const i of list) if (Unit.alive[i] === 0 || Unit.health[i] <= 0) this.fallen.add(i);
    return list.filter((i) => this.fallen.has(i)).length;
  }

  /** Who can fight on `side`, those inside a vehicle too. */
  force(side) {
    let n = 0;
    for (const i of ARMY[side].getAllActive()) if (Unit.alive[i] !== 0 && isFighter(i)) n++;
    for (const i of Vehicle.getAllActive()) if (Unit.alive[i] === 1 && Unit.side[i] === side) n++;
    return n;
  }

  soldiers(side, x, y, r) {
    return muster(side, (i) => isFighter(i) && (Transform.x[i] - x) ** 2 + (Transform.y[i] - y) ** 2 < r * r).length;
  }

  stands(side, key) {
    return this.heads[side].count(key) > 0 && this.heads[side].has(key);
  }

  of(i) {
    return { x: Transform.x[i], y: Transform.y[i] };
  }

  /** The nearest to our base of `list` that still stands. */
  next(list) {
    const left = list.filter((i) => !this.fallen.has(i));
    return left.length === 0 ? null : this.of(left[0]);
  }

  say(text, bad = false) {
    this.game.hud.say(text, bad, 5200);
  }
}

const HOME = STARTS[BLUE];
/** Theirs come from here, out of sight. */
const COMING = { x: WORLD_W / 2 + 1260, y: WORLD_H / 2 - 780 };

export const MISSIONS = [
  {
    key: 'harvest',
    name: 'First Harvest',
    about: 'Learn to move, to build and to fight',
    brief: ['The reds have put an outpost on our side of the river, right by our gold.', 'Raise a base, train some soldiers and send them home.'],
    begin(f) {
      f.purse(BLUE, [500, 900, 400, 0]);
      f.game.settleOne(BLUE);
      f.has.post = [f.raise(RED, 'tower', 2620, 3230), f.raise(RED, 'depot', 2520, 3370)];
      f.men(RED, 'rifle', 8, 2520, 3210);
      f.men(RED, 'grenadier', 3, 2660, 3330);
    },
    steps: [
      [{ text: 'Select your riflemen: drag a box round them', touch: 'Select your riflemen: hold a finger down, then draw a box round them', done: (f) => f.game.controls.units.some(isFighter), at: () => ({ x: HOME.x + 190, y: HOME.y - 130 }) }],
      [{ text: 'Right click by the gold to send them there', touch: 'Tap by the gold to send them there', done: (f) => f.soldiers(BLUE, 1330, 3780, 190) > 0, at: () => ({ x: 1330, y: 3780 }) }],
      [{ text: 'Build a power plant: click it in the bar, then on the ground when it is ready', touch: 'Build a power plant: tap it in the bar, then the ground when it is ready', done: (f) => f.heads[BLUE].count('power') > 0, point: { build: building('power') } }],
      [{ text: 'Now a barracks', done: (f) => f.stands(BLUE, 'barracks'), point: { build: building('barracks') } }],
      [{
        text: 'Train two squads of riflemen', done: (f) => muster(BLUE, (i) => Unit.kind[i] === 1).length >= 30, point: { train: kindOf('rifle') },
        start: (f) => f.say('Your workers harvest on their own. Food pays for soldiers.'),
      }],
      [{
        text: 'They are coming! Defend the base', done: (f) => f.has.raid && f.down(f.has.raid) >= f.has.raid.length, at: (f) => f.next(f.has.raid ?? []),
        start: (f) => {
          f.has.raid = f.men(RED, 'rifle', 9, 2300, 3500);
          setTimeout(() => f.hunt(f.has.raid, HOME.x + 200, HOME.y), 900);
        },
      }],
      [{
        text: 'Destroy their outpost: F takes all your soldiers; A and a click, they attack on the way',
        touch: 'Destroy their outpost: select your soldiers, then Attack, then tap there',
        done: (f) => f.down(f.has.post) >= f.has.post.length, at: (f) => f.next(f.has.post),
        count: (f) => `${f.down(f.has.post)} of ${f.has.post.length}`,
      }],
    ],
    won: 'The gold is ours again.',
  },
  {
    key: 'bridge',
    name: 'Hold the Bridge',
    about: 'They all come at once. Seven minutes.',
    brief: ['Their whole army is on its way to the bridge, and ours is seven minutes away.', 'You have a base, a purse and two towers. Whatever you do, keep the headquarters standing.'],
    begin(f) {
      f.purse(BLUE, [1500, 1100, 1100, 500]);
      f.game.settleOne(BLUE);
      f.base(BLUE, [['power', -330, 40], ['power', -330, -190], ['barracks', 380, 160], ['barracks', 560, 60], ['factory', 330, -330], ['depot', 620, -190], ['radar', 40, 300], ['pump', 270, 520], ['pump', -480, 460]]);
      f.raise(BLUE, 'tower', BRIDGE_AT.x - 270, BRIDGE_AT.y - 130);
      f.raise(BLUE, 'tower', BRIDGE_AT.x - 270, BRIDGE_AT.y + 190);
      f.men(BLUE, 'rifle', 16, BRIDGE_AT.x - 420, BRIDGE_AT.y);
      f.men(BLUE, 'gunner', 8, BRIDGE_AT.x - 430, BRIDGE_AT.y + 130);
      f.men(BLUE, 'rocket', 6, BRIDGE_AT.x - 520, BRIDGE_AT.y - 60);
      f.steel(BLUE, 'light', 1, BRIDGE_AT.x - 380, BRIDGE_AT.y - 200);
      f.rival({ horde: true });
      f.has.waves = 0;
    },
    /** [ms, what comes: { key: how many }] */
    waves: [
      [14000, { rifle: 20 }],
      [52000, { rifle: 28, grenadier: 10 }],
      [94000, { rifle: 36, gunner: 20, apc: 3 }],
      [138000, { rifle: 50, rocket: 12, light: 3 }],
      [184000, { gunner: 48, grenadier: 32, light: 3, apc: 3 }, 'Some go round by the south ford!'],
      [232000, { rifle: 90, flamer: 16, heavy: 3 }],
      [282000, { rifle: 90, gunner: 50, rocket: 16, light: 6, heavy: 2 }, 'Some go round by the south ford!'],
      [334000, { gunner: 90, rifle: 90, rocket: 24, flamer: 20, heavy: 4, titan: 1 }, 'A titan!'],
      [384000, { rifle: 130, gunner: 60, heavy: 4, titan: 1 }, 'That is all they have. Hold on!'],
    ],
    tick(f) {
      const wave = this.waves[f.has.waves];
      if (!wave || f.ms < wave[0]) return;
      f.has.waves++;
      const [, who, word] = wave;
      const units = [];
      for (const [key, n] of Object.entries(who)) {
        const x = COMING.x + Math.random() * 160;
        const y = COMING.y + units.length * 3;
        units.push(...(kindOf(key) >= FIRST_VEHICLE ? f.steel(RED, key, n, x - 120, y) : f.men(RED, key, n, x, y)));
      }
      f.say(word ?? (f.has.waves === 1 ? 'Here they come' : `Wave ${f.has.waves}`), true);
      const round = word?.includes('ford');
      // They exist from the next frame on.
      setTimeout(() => {
        f.hunt(round ? units.slice(units.length >> 1) : units, BRIDGE_AT.x - 340, BRIDGE_AT.y);
        if (round) f.hunt(units.slice(0, units.length >> 1), SOUTH_FORD.x - 260, SOUTH_FORD.y);
      }, 900);
    },
    steps: [[
      { text: 'Hold until help arrives', done: (f) => f.ms >= 7 * 60000, count: (f) => clock(7 * 60000 - f.ms), at: () => BRIDGE_AT },
      { text: 'Keep the headquarters standing', keeps: true, done: (f) => f.heads[BLUE].count('hq') > 0 },
    ]],
    lost: (f) => (f.heads[BLUE].count('hq') === 0 ? 'The headquarters fell.' : ''),
    won: 'Not one of them stayed on our side.',
  },
  {
    key: 'raid',
    name: 'Behind Their Lines',
    about: 'Two APCs, twenty-four soldiers and no base',
    brief: ['Their radar sees all we do, and three pumps feed their tanks.', 'Take the squad over the north ford in the APCs, blow everything up and come back. Nobody will send you more people.'],
    bare: true,
    begin(f) {
      f.steel(BLUE, 'apc', 2, 2150, 1420);
      f.men(BLUE, 'rocket', 8, 2010, 1360);
      f.men(BLUE, 'gunner', 10, 2010, 1470);
      f.men(BLUE, 'grenadier', 6, 1930, 1420);
      f.has.radar = [f.raise(RED, 'radar', 4430, 1060)];
      f.has.pumps = [f.raise(RED, 'pump', 4270, 840), f.raise(RED, 'pump', 3500, 2000), f.raise(RED, 'pump', 5500, 1970)];
      f.raise(RED, 'tower', 4560, 1150);
      f.raise(RED, 'tower', 5400, 2060);
      f.men(RED, 'rifle', 14, 4300, 1150);
      f.men(RED, 'gunner', 7, 4380, 900);
      f.men(RED, 'rifle', 10, 3620, 2050);
      f.men(RED, 'grenadier', 3, 3560, 1900);
      f.men(RED, 'rifle', 12, 5560, 2090);
      f.men(RED, 'rocket', 4, 5400, 1880);
      f.has.patrol = f.steel(RED, 'light', 1, 4900, 1500);
      f.has.beat = 0;
      f.game.controls.look(2110, 1420);
    },
    tick(f) {
      // The patrol's round.
      if (f.ms < f.has.beat) return;
      f.has.beat = f.ms + 24000;
      const round = [[3800, 1880], [4200, 1330], [5200, 1840], [4800, 1400]];
      const at = round[(f.has.turn = ((f.has.turn ?? -1) + 1) % round.length)];
      f.hunt(f.has.patrol.filter((i) => !f.fallen.has(i) && Unit.side[i] === RED), ...at);
    },
    steps: [
      [{
        text: 'Get them into the APCs: select the soldiers and right click on one', touch: 'Get them into the APCs: select the soldiers and tap one',
        at: () => ({ x: 2150, y: 1420 }),
        count: (f) => `${f.inside()} of 24`, done: (f) => f.inside() >= 20 || f.soldiers(BLUE, NORTH_FORD.x + 300, NORTH_FORD.y, 340) > 0,
      }],
      [{ text: 'Cross the river by the north ford', at: () => NORTH_FORD, done: (f) => muster(BLUE, (i) => Transform.x[i] > NORTH_FORD.x + 60 && !onBlueBank(Transform.x[i], Transform.y[i])).length > 0 }],
      [
        { text: 'Destroy the radar (U: everybody out of the APC)', touch: 'Destroy the radar (Unload: everybody out of the APC)', at: (f) => f.next(f.has.radar), done: (f) => f.down(f.has.radar) > 0 },
        { text: 'Destroy the oil pumps', at: (f) => f.next(f.has.pumps), count: (f) => `${f.down(f.has.pumps)} of 3`, done: (f) => f.down(f.has.pumps) === 3 },
      ],
      [{
        text: 'Bring six or more back over the river', at: () => ({ x: NORTH_FORD.x - 330, y: NORTH_FORD.y + 40 }), start: (f) => f.say('Well done. Now get out of there!'),
        count: (f) => `${Math.min(6, f.back())} of 6`, done: (f) => f.back() >= 6,
      }],
    ],
    lost: (f) => (f.force(BLUE) < 6 ? 'There are too few left to go on.' : ''),
    won: 'They will hear about this for years.',
  },
  {
    key: 'titans',
    name: 'Before the Titans',
    about: 'Break two war factories before the clock runs out',
    brief: ['Two of their factories are putting titans together. When the clock runs out, the first ones roll out.', 'The base is ready and so are your tanks. Do not let them finish.'],
    begin(f) {
      f.purse(BLUE, [1800, 1200, 1900, 1100]);
      f.purse(RED, [1500, 800, 900, 500]);
      f.game.settleOne(BLUE);
      f.base(BLUE, [['power', -330, 40], ['power', -330, -190], ['power', -480, -80], ['barracks', 380, 160], ['factory', 330, -330], ['depot', 620, -190], ['radar', 40, 300], ['pump', 270, 520], ['pump', -480, 460]]);
      f.steel(BLUE, 'light', 3, HOME.x + 560, HOME.y - 480);
      f.steel(BLUE, 'heavy', 2, HOME.x + 430, HOME.y - 560);
      f.men(BLUE, 'rifle', 16, HOME.x + 700, HOME.y - 420);
      f.men(BLUE, 'rocket', 8, HOME.x + 610, HOME.y - 350);
      f.game.settleOne(RED);
      f.base(RED, [['power', -330, 40], ['power', -330, -190], ['power', -480, -80], ['barracks', 380, 160], ['radar', 40, 300], ['depot', 640, -190], ['pump', 270, 520], ['pump', -480, 460], ['lab', -150, -330], ['tower', 560, 330], ['tower', 760, -340], ['bunker', 640, -20], ['tower', 420, -480]]);
      f.has.works = f.base(RED, [['factory', 330, -300], ['factory', 330, 400]]);
      f.men(RED, 'rifle', 20, STARTS[RED].x - 620, STARTS[RED].y + 180);
      f.men(RED, 'rocket', 8, STARTS[RED].x - 560, STARTS[RED].y - 90);
      f.steel(RED, 'light', 2, STARTS[RED].x - 700, STARTS[RED].y + 60);
      f.rival({ builds: false, truce: f.level.truce * 0.4 });
    },
    tick(f) {
      if (f.has.out || f.ms < 10 * 60000 * f.level.time) return;
      f.has.out = true;
      f.say('Too late: the titans are out!', true);
      const titans = f.steel(RED, 'titan', 3, STARTS[RED].x - 420, STARTS[RED].y + 330);
      setTimeout(() => f.hunt(titans, HOME.x + 160, HOME.y), 900);
    },
    steps: [[
      {
        text: 'Destroy the two war factories', at: (f) => f.next(f.has.works), done: (f) => f.down(f.has.works) === 2,
        count: (f) => `${f.down(f.has.works)} of 2${f.has.out ? '' : ` · ${clock(10 * 60000 * f.level.time - f.ms)}`}`,
      },
      { text: 'Keep the headquarters standing', keeps: true, done: (f) => f.heads[BLUE].count('hq') > 0 },
    ]],
    lost: (f) => (f.heads[BLUE].count('hq') === 0 ? 'The headquarters fell.' : ''),
    won: 'Scrap iron, all of it.',
  },
  {
    key: 'red',
    name: 'Red Harvest',
    about: 'Their base, their best soldiers, and no mercy',
    brief: ['This is the last one. They have been digging in for months.', 'Take what you need from the land and bring down every building they have.'],
    begin(f) {
      f.purse(BLUE, [2600, 2000, 2200, 800]);
      f.purse(RED, [1600, 1400, 1200, 300]);
      f.game.settleOne(BLUE);
      f.base(BLUE, [['power', -330, 40], ['barracks', 380, 160], ['depot', 620, -190]]);
      f.game.settleOne(RED);
      f.base(RED, [['power', -330, 40], ['barracks', 380, 160], ['tower', 560, 330], ['tower', 700, -300], ['bunker', 680, 0]]);
      f.raise(RED, 'tower', BRIDGE_AT.x + 290, BRIDGE_AT.y - 130);
      f.men(RED, 'gunner', 12, BRIDGE_AT.x + 380, BRIDGE_AT.y);
      f.rival({ truce: f.level.truce * 0.5 });
    },
    steps: [[
      { text: 'Bring down every building they have', done: (f) => f.heads[RED].bases.length === 0, count: (f) => `${f.heads[RED].bases.length} left`, at: () => STARTS[RED] },
      { text: 'Keep a building of ours standing', keeps: true, done: (f) => f.heads[BLUE].bases.length > 0 },
    ]],
    lost: (f) => (f.heads[BLUE].bases.length === 0 ? 'Nothing of ours is left.' : ''),
    won: 'The land is ours. All of it.',
  },
];

Object.assign(Field.prototype, {
  /** How many of ours are inside a vehicle. */
  inside() {
    let n = 0;
    for (const i of Vehicle.getAllActive()) if (Unit.alive[i] === 1 && Unit.side[i] === BLUE && carries(i)) n += seated(i);
    return n;
  },
  /** How many of ours are on our bank, away from the water. */
  back() {
    const home = (i) => onBlueBank(Transform.x[i], Transform.y[i]) && !byRiver(Transform.x[i], Transform.y[i], 60);
    let n = 0;
    for (const i of muster(BLUE, (j) => isFighter(j) && home(j))) n += 1 + (Unit.kind[i] >= FIRST_VEHICLE ? seated(i) : 0);
    return n;
  },
});

/** Whether it is played with fingers. */
const FINGERS = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
const textOf = (goal) => (FINGERS && goal.touch) || goal.text;

/** Ms before its goals are looked at: what was put is there from the next frames on. */
const SETTLES = 1600;

/** One being played. */
export class Mission {
  constructor(game, spec, level = 3) {
    this.spec = spec;
    this.level = level;
    this.field = new Field(game, level);
    this.at = 0;
    this.over = '';
    this.why = '';
    this.doneBefore = [];
  }

  begin() {
    this.spec.begin(this.field);
    for (const goal of this.spec.steps[0]) goal.start?.(this.field);
  }

  get goals() {
    return this.spec.steps[this.at] ?? [];
  }

  /** Every frame of the war, `ms` later. Returns 'step' when a step was done, 'won' or 'lost' once, else ''. */
  update(ms) {
    const { field, spec } = this;
    field.ms += ms;
    if (this.over !== '' || field.ms < SETTLES) return '';
    spec.tick?.(field);
    this.why = spec.lost?.(field) ?? (field.heads[BLUE].bases.length === 0 ? 'Nothing of ours is left.' : '');
    if (this.why !== '') {
      this.over = 'lost';
      return 'lost';
    }
    if (!this.goals.every((goal) => goal.keeps || goal.done(field))) return '';
    this.doneBefore.push(...this.goals.filter((goal) => !goal.keeps).map(textOf));
    this.at++;
    if (this.at >= spec.steps.length) {
      this.over = 'won';
      return 'won';
    }
    for (const goal of this.goals) goal.start?.(field);
    return 'step';
  }

  /** For the panel: [{ text, count, done, keeps }], the last that were done first. */
  list() {
    const { field } = this;
    const live = field.ms >= SETTLES;
    return [
      ...this.doneBefore.slice(-1).map((text) => ({ text, count: '', done: true })),
      ...this.goals.map((goal) => ({ text: textOf(goal), count: live ? goal.count?.(field) ?? '' : '', done: live && goal.done(field), keeps: goal.keeps === true })),
    ];
  }

  /** Where the open goals are. */
  places() {
    const { field } = this;
    if (field.ms < SETTLES || this.over !== '') return [];
    return this.goals.filter((goal) => goal.at && !goal.done(field)).map((goal) => goal.at(field)).filter((at) => at !== null);
  }

  /** The thing of the bar to click, or null. */
  get point() {
    return this.goals.find((goal) => goal.point)?.point ?? null;
  }
}

// ---- what is kept from one visit to the next ----

const KEPT = 'red-harvest';
/** { done: { mission: its best time, s }, levels: { mission: the hardest it was won at }, picks: what the title's pickers say } */
export function kept() {
  try {
    return { done: {}, levels: {}, picks: {}, ...JSON.parse(localStorage.getItem(KEPT) ?? '{}') };
  } catch {
    return { done: {}, levels: {}, picks: {} };
  }
}
function store(all) {
  try {
    localStorage.setItem(KEPT, JSON.stringify(all));
  } catch { /* A browser that keeps nothing: the mission is won all the same. */ }
}
export function keepPicks(picks) {
  store({ ...kept(), picks });
}

/** `mission` was won in `s` seconds at `level`. Returns whether it is its best time. */
export function keep(mission, s, level = 0) {
  const all = kept();
  const best = !(all.done[mission] <= s);
  if (best) all.done[mission] = Math.round(s);
  all.levels[mission] = Math.max(level, all.levels[mission] ?? 0);
  store(all);
  return best;
}

/** A mission is open once the one before it was won. */
export const isOpen = (k, done = kept().done) => k === 0 || done[MISSIONS[k - 1].key] !== undefined || done[MISSIONS[k].key] !== undefined;
