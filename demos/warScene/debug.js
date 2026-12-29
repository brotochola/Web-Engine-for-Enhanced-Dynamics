// debug.js: the debug panel (F2, or ?panel=1): puts any soldier, tank, building or bomb of either side with the mouse, kills or
// takes away what is under it, and turns the numbers of the game while it goes on (knobs.js). HTML, over the field.

import { el } from '../survivorsScene/hud.js';
import { Building } from './base.js';
import { BUILDINGS, POWERS } from './buildings.js';
import { TRAINED, command, muster, slots } from './commander.js';
import { onField } from './controls.js';
import { Fog } from './fog.js';
import { armOf, asText, kindOfKnob, knobsOf, publish, turn, turned } from './knobs.js';
import { LEVELS } from './levels.js';
import { STARTS } from './map.js';
import { BLUE, MOST_BUILDINGS, RED, SIDE_NAMES } from './params.js';
import { ARMY } from './soldier.js';
import { CAUSE, ORDER, Unit } from './unit.js';
import { ARM, FIRST_BUILDING, FIRST_VEHICLE, GOODS, MAN_ROOM, RANKS, VEHICLE_ROOM, WORKER } from './units.js';
import { Vehicle } from './vehicle.js';
import { Wall } from './walls.js';
import { War } from './war.js';
import { LooseTurret, Piece, Wreck } from './wreck.js';

const { Camera, GameObject, Sun, Transform } = WEED;

const IMG = '/demos/warScene/img/';
const CAMEOS = TRAINED.length + BUILDINGS.length + POWERS.length;
const TABS = ['Units', 'War', 'Rival', 'Numbers', 'Light'];
const COUNTS = [1, 5, 20, 100, 500];
const ORDERS = [['Stay', ORDER.GUARD], ['Attack', ORDER.HUNT], ['Hold', ORDER.HOLD]];
/** How many tanks at once at most, and ms till those just put know an order. */
const MOST_STEEL = 60;
const HEEDS_MS = 500;
/** How often what the workers use is told, and what the panel shows is read again, ms. */
const TELLS_MS = 90;
const SHOWS_MS = 250;
/** The rival's numbers (levels.js) that count once a war goes on. */
const RIVAL = [
  ['pace', 'How fast it builds and trains', 0, 5, 0.05], ['workers', 'Workers it wants', 0, 150, 1], ['first', 'Its first attack', 1, 500, 1], ['grows', 'Each next one, times', 1, 3, 0.05],
  ['most', 'At most', 1, 3000, 10], ['restS', 'Rests between two, s', 0, 400, 5], ['guard', 'Stay at home', 0, 200, 1, true], ['tanks', 'Tanks at most', 0, 60, 1, true],
  ['buildings', 'Buildings at most', 1, 60, 1, true], ['thinkMs', 'Ms between thoughts', 200, 8000, 100],
];
const SHOTS = {
  [ARM.GUN]: 'bullets', [ARM.GRENADE]: 'grenades', [ARM.ROCKET]: 'bazookas', [ARM.FLAME]: 'flames', [ARM.SHELL]: 'shells', [ARM.MISSILE]: 'missiles', [ARM.BOLT]: 'lightning', [ARM.BLOW]: 'tools',
};

const CSS = `
.rh-debug { position: absolute; left: .7em; top: 3.2em; width: min(24em, calc(var(--field) - 1.4em)); max-height: calc(100% - 3.9em); display: flex; flex-direction: column; gap: .45em; z-index: 3; pointer-events: auto; background: #10161cf2; border: .1em solid #0a0e13; box-shadow: inset 0 .08em 0 #3c4650; border-radius: .25em; padding: .5em .6em .6em; box-sizing: border-box; font-size: .94em; }
.rh-debug.over { max-height: calc(100% - 8.6em); } .rh-debug .head { display: flex; align-items: baseline; gap: .7em; } .rh-debug .head b { font-size: 1.15em; color: #ffd24a; } .rh-debug .head span { flex: 1; font-weight: 600; color: #b9c4cd; font-variant-numeric: tabular-nums; } .rh-debug i { font-style: normal; }
.rh-debug .body { overflow-y: auto; scrollbar-width: thin; display: grid; gap: .5em; align-content: start; padding-right: .3em; }
.rh .rh-debug button { padding: .3em .55em .34em; } .rh .rh-debug button.on { background: linear-gradient(#d8621c, #7a2f08); } .rh .rh-debug button.blue.on { background: linear-gradient(#4c86ff, #16264a); } .rh .rh-debug button.red.on { background: linear-gradient(#ff5140, #4a1614); }
.rh-debug .line { display: flex; gap: .25em; align-items: center; flex-wrap: wrap; } .rh-debug .line > span { min-width: 4.6em; color: #b9c4cd; font-weight: 600; } .rh-debug .tabs { flex-wrap: nowrap; } .rh .rh-debug .tabs button { flex: auto; padding: .3em .2em .34em; }
.rh-debug .cells { display: grid; grid-template-columns: repeat(8, 1fr); gap: .2em; } .rh .rh-debug .rh-thing { padding: 0; } .rh .rh-debug .rh-thing.on { box-shadow: 0 0 0 .15em #ffd24a; }
.rh-debug h4 { margin: .3em 0 0; font-size: 1.05em; color: #ffd24a; border-top: .08em solid #2c3640; padding-top: .45em; } .rh-debug h4 small { color: #b9c4cd; font-weight: 600; } .rh-debug p { margin: 0; color: #b9c4cd; font-weight: 600; }
.rh-knob { display: grid; grid-template-columns: 1fr 6.4em 3.9em; gap: .5em; align-items: center; } .rh-knob span { font-weight: 600; color: #d7dde2; cursor: default; } .rh-knob.turned span { color: #ffd24a; cursor: pointer; } .rh-knob.turned span::after { content: ' \\21BA'; }
.rh-knob input { font: inherit; min-width: 0; margin: 0; } .rh-knob input[type=range] { width: 100%; accent-color: #e0702a; } .rh-knob input[type=text] { width: 100%; box-sizing: border-box; background: #0a0e13; color: #fff; border: .08em solid #46525d; border-radius: .15em; padding: .1em .3em; text-align: right; font-variant-numeric: tabular-nums; }
.rh-brush { position: absolute; left: 0; top: 0; border: .12em dashed #ffd24a; border-radius: 50%; box-sizing: border-box; } .rh-brush.hurts { border-color: #ff5140; }
`;

const shown = (v) => (v === Infinity ? '&#8734;' : String(Math.round(v * 1000) / 1000));
/** Every soldier, tank, building and piece of wall there is, of `side` (-1: both). */
function everybody(side = -1) {
  const all = [...ARMY[BLUE].getAllActive(), ...ARMY[RED].getAllActive(), ...Vehicle.getAllActive(), ...Building.getAllActive(), ...Wall.getAllActive()];
  return side < 0 ? all : all.filter((i) => Unit.side[i] === side);
}

export class Debug {
  constructor(scene) {
    this.scene = scene;
    this.open = false;
    /** What a click on the field does: 'put', 'kill', 'remove', or '' for the game's own. */
    this.tool = '';
    /** What is put: { kind } (Unit.kind) or { sky } (POWERS); whose, how many, what they do, and how they come. */
    this.thing = { kind: 1 };
    this.side = RED;
    this.count = 5;
    this.order = ORDER.GUARD;
    this.health = 100;
    this.rank = 0;
    this.brush = 60;
    this.tab = 'Units';
    /** The hour that is held, -1: it goes on. */
    this.hour = -1;
    this.rows = [];
    this.last = null;
    this.telling = 0;
    this.shows = 0;
    this.frames = 0;
    this.framesAt = 0;
    this.listen();
  }

  destroy() {
    this.stop();
    clearTimeout(this.telling);
    this.root?.remove();
  }

  show(on) {
    this.open = on;
    if (on && !this.root) this.build();
    if (this.root) this.root.hidden = !on;
    if (on) this.fill();
    else this.layDown();
  }

  /** Nothing in the hand. Returns whether there was something. */
  layDown() {
    if (this.tool === '') return false;
    this.take('');
    return true;
  }

  /** A war is over: nothing in the hand, and the day goes on. */
  rest() {
    this.layDown();
    this.hour = -1;
  }

  take(tool) {
    this.tool = tool;
    this.last = null;
    // One thing in the hand at a time.
    if (tool !== '') this.scene.letGo();
    this.refresh();
  }

  // ---- the hands ----

  listen() {
    /** Whether the field is the panel's now. */
    const mine = (event) => this.tool !== '' && this.scene.running() && onField(event);
    const down = (event) => {
      if (!mine(event) || event.button === 1) return;
      event.stopPropagation();
      Object.assign(this.scene.controls.pointer, { x: event.clientX, y: event.clientY, on: true });
      if (event.button === 2) {
        this.layDown();
        return;
      }
      this.use(event, true);
    };
    const move = (event) => {
      if (this.last) this.use(event, false);
    };
    const up = (event) => {
      if (!this.last) return;
      event.stopPropagation();
      this.last = null;
    };
    // Before the game's (controls.js), which hear of the rest.
    const listeners = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up]];
    for (const [type, listener] of listeners) addEventListener(type, listener, true);
    this.stop = () => listeners.forEach(([type, listener]) => removeEventListener(type, listener, true));
  }

  /** How far round the pointer it works, px of world. */
  reach() {
    if (this.tool !== 'put') return this.brush;
    const { kind, sky } = this.thing;
    if (sky !== undefined) return 90;
    if (kind >= FIRST_BUILDING) return BUILDINGS[kind - FIRST_BUILDING].wide / 2;
    const room = kind < FIRST_VEHICLE ? MAN_ROOM : VEHICLE_ROOM;
    return Math.max(room, Math.sqrt(this.count) * room * 0.62);
  }

  use(event, first) {
    const at = this.scene.controls.under(event.clientX, event.clientY);
    const from = first ? at : this.last;
    const far = Math.sqrt((at.x - from.x) ** 2 + (at.y - from.y) ** 2);
    if (this.tool !== 'put') {
      this.last = at;
      this.strike(at);
      return;
    }
    const { kind, sky } = this.thing;
    const wall = kind >= FIRST_BUILDING && BUILDINGS[kind - FIRST_BUILDING].wall;
    if (first) this.last = at;
    else if ((sky !== undefined || kind >= FIRST_BUILDING) && !wall) return;
    else if (far < (wall ? 16 : this.reach() * 1.5)) return;
    this.last = at;
    this.put(at, from);
  }

  /** Puts what was picked at `at`; a wall, from `from`. */
  put(at, from) {
    const { scene, side, count, thing: { kind, sky } } = this;
    const { hud } = scene;
    const head = scene.heads[side];
    if (sky !== undefined) {
      head.call(sky, at.x, at.y);
      return;
    }
    if (kind >= FIRST_BUILDING) {
      const b = kind - FIRST_BUILDING;
      const { free } = head;
      head.free = true;
      let why = '';
      if (BUILDINGS[b].wall) ({ why } = head.wall(b, from.x, from.y, at.x, at.y));
      else if (Building.activeCount >= MOST_BUILDINGS - 2) why = 'There is no room for more';
      else {
        const fit = head.fits(b, at.x, at.y);
        ({ why } = fit);
        if (fit.ok) head.raise(b, fit.x, fit.y, fit.node, 1);
      }
      head.free = free;
      if (why !== '') hud.say(why, true);
      return;
    }
    const steel = kind >= FIRST_VEHICLE;
    const n = steel ? Math.min(count, MOST_STEEL) : count;
    const to = side === BLUE ? 1 : -1;
    const out = [];
    for (const [x, y] of slots(n, at.x, at.y, to, 0, steel ? VEHICLE_ROOM : MAN_ROOM)) {
      const as = { x, y, health: this.health / 100, rank: this.rank, order: this.order === ORDER.HOLD ? ORDER.HOLD : ORDER.GUARD, facing: to > 0 ? 0 : Math.PI };
      const node = kind === WORKER && this.order === ORDER.GUARD ? head.nodeInNeed(x, y) : -1;
      const one = steel ? Vehicle.spawn({ ...as, side, vehicle: kind - FIRST_VEHICLE }) : ARMY[side].spawn({ ...as, kind, ...(node >= 0 ? { order: ORDER.GATHER, aim: node } : {}) });
      if (one) out.push(one.index);
    }
    if (out.length < n) hud.say('There is no room for more', true);
    if (this.order !== ORDER.HUNT) return;
    // All by one way, once they are there.
    const goal = scene.heads[1 - side].bases[0] ?? STARTS[1 - side];
    setTimeout(() => {
      if (scene.hud) command(out.filter((i) => Unit.alive[i] === 1 && Unit.kind[i] === kind && Unit.side[i] === side), ORDER.HUNT, goal.x, goal.y);
    }, HEEDS_MS);
  }

  /** Kills or takes away whoever is round `at`, of either side. */
  strike(at) {
    const near = everybody().filter((i) => (Transform.x[i] - at.x) ** 2 + (Transform.y[i] - at.y) ** 2 < (this.brush + Math.min(40, Unit.radius[i])) ** 2);
    if (this.tool === 'kill') this.kill(near);
    else this.remove(near);
  }

  kill(units) {
    for (const i of units) {
      if (Unit.alive[i] !== 1) continue;
      Unit.health[i] = 0;
      Unit.cause[i] = CAUSE.SHOT;
    }
  }

  remove(units) {
    if (units.length === 0) return;
    for (const i of units) GameObject.despawn(i);
    if (units.some((i) => Unit.kind[i] >= FIRST_BUILDING)) setTimeout(() => War.solids.add(1), HEEDS_MS);
  }

  // ---- the numbers ----

  /** A knob of the game's is turned: here at once, and a moment later in the workers. */
  turn(one, value) {
    const was = one.of[one.prop];
    turn(one, value);
    const kind = kindOfKnob(one);
    if (kind >= 0 && one.prop === 'health' && was > 0) {
      // Those that live already are as hurt as they were.
      for (const i of everybody()) {
        if (Unit.kind[i] !== kind) continue;
        Unit.full[i] *= value / was;
        Unit.health[i] *= value / was;
      }
    }
    this.telling ||= setTimeout(() => {
      this.telling = 0;
      publish();
    }, TELLS_MS);
    this.refresh();
  }

  // ---- what it looks like ----

  build() {
    this.root = el('div', 'rh-debug');
    this.root.append(el('style', '', CSS));
    this.stats = el('span', '');
    const close = this.button('&#10005;', () => this.show(false));
    close.title = 'Close (F2)';
    const head = el('div', 'head', '<b>Debug</b>');
    head.append(this.stats, close);
    const tabs = el('div', 'line tabs');
    tabs.append(...TABS.map((name) => this.button(name, () => {
      this.tab = name;
      this.fill();
    }, () => this.tab === name)));
    this.body = el('div', 'body');
    this.foot = el('div', 'line');
    this.words = el('span', '');
    this.foot.append(
      this.words,
      this.button('Copy link', () => this.copy(this.link(), 'A link with these numbers')),
      this.button('Copy list', () => this.copy(turned().map(({ key, of, prop, first }) => `${key}: ${first} -> ${of[prop]}`).join('\n'), 'The numbers that were turned')),
      this.button('Reset all', () => {
        for (const one of turned()) this.turn(one, one.first);
      }),
    );
    this.ring = el('div', 'rh-brush');
    this.ring.hidden = true;
    this.root.append(head, tabs, this.body, this.foot);
    this.scene.hud.root.append(this.root);
    this.scene.hud.root.prepend(this.ring);
    // A slider keeps no key for itself.
    this.root.addEventListener('change', (event) => event.target.blur());
    this.root.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === 'Escape') event.target.blur();
    });
  }

  link() {
    const url = new URL(location.href);
    url.searchParams.set('knobs', asText());
    return url.href.replaceAll('%3A', ':').replaceAll('%2C', ',');
  }

  async copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      this.scene.hud.say(`${what}: copied`);
    } catch {
      prompt(what, text);
    }
  }

  /** `is`: whether it is lit, read again now and then. */
  button(what, does, is = null, kind = '') {
    const button = el('button', kind, what);
    button.addEventListener('click', () => {
      does();
      this.refresh();
    });
    if (is) {
      button.show = () => button.classList.toggle('on', is());
      button.show();
    }
    return button;
  }

  line(name, ...parts) {
    const line = el('div', 'line', name === '' ? '' : `<span>${name}</span>`);
    line.append(...parts);
    return line;
  }

  /** One of `list` [name, value], this[key]. */
  pick(name, key, list, kinds = () => '') {
    return this.line(name, ...list.map(([what, value]) => this.button(what, () => { this[key] = value; }, () => this[key] === value, kinds(value))));
  }

  /** A number: { name, get, set, first, min, max, step, open }; `open`: at its end it has no end. */
  slider({ name, get, set, first, min, max, step, open = false }) {
    const row = el('label', 'rh-knob', `<span>${name}</span>`);
    const range = el('input');
    Object.assign(range, { type: 'range', min, max, step });
    const box = el('input');
    Object.assign(box, { type: 'text', inputMode: 'decimal' });
    row.append(range, box);
    const word = row.firstChild;
    word.title = first === undefined ? '' : `Back to ${first === Infinity ? 'no end' : first}`;
    word.addEventListener('click', (event) => {
      event.preventDefault();
      if (first !== undefined && get() !== first) set(first);
      this.refresh();
    });
    range.addEventListener('input', () => {
      const v = Number(range.value);
      set(open && v >= max ? Infinity : v);
      row.show();
    });
    box.addEventListener('change', () => {
      const v = Number(box.value.replace(',', '.'));
      if (box.value.trim() !== '' && Number.isFinite(v)) set(Math.max(min, v));
      row.show(true);
    });
    row.show = (always = false) => {
      const v = get();
      if (document.activeElement !== range) range.value = Math.min(max, v);
      if (always || document.activeElement !== box) box.value = v === Infinity ? '\u221e' : shown(v);
      row.classList.toggle('turned', first !== undefined && Math.abs(v - first) > 1e-6);
    };
    row.show();
    return row;
  }

  knob(one) {
    return this.slider({ ...one, get: () => one.of[one.prop], set: (v) => this.turn(one, v) });
  }

  knobs(title, group) {
    return [el('h4', '', title), ...knobsOf(group).map((one) => this.knob(one))];
  }

  /** What the open tab holds. */
  fill() {
    this.body.replaceChildren(...this[`fill${this.tab}`]());
    this.refresh();
  }

  refresh() {
    if (!this.open) return;
    for (const part of this.root.querySelectorAll('button, .rh-knob, .live')) part.show?.();
    const n = turned().length;
    this.foot.hidden = n === 0;
    this.words.textContent = `${n} turned`;
  }

  /** A line of words that is read again now and then. */
  live(read) {
    const line = el('p', 'live');
    line.show = () => { line.innerHTML = read(); };
    line.show();
    return line;
  }

  /** The picture of { kind } or { sky }, a button. */
  cell(thing) {
    const { kind, sky } = thing;
    const it = sky !== undefined ? POWERS[sky] : kind < FIRST_BUILDING ? TRAINED[kind] : BUILDINGS[kind - FIRST_BUILDING];
    const same = () => this.thing.kind === kind && this.thing.sky === sky;
    const cell = this.button('<div class="pic"></div>', () => {
      const again = same() && this.tool === 'put';
      this.thing = thing;
      this.take(again ? '' : 'put');
      this.fill();
    }, () => same() && this.tool === 'put', 'rh-thing');
    cell.title = it.name;
    const pic = cell.firstChild;
    pic.style.backgroundPosition = `${((sky !== undefined ? FIRST_BUILDING + BUILDINGS.length + sky : kind) / (CAMEOS - 1)) * 100}% 25%`;
    pic.style.backgroundImage = `url(${IMG}cameos_${SIDE_NAMES[this.side]}.webp)`;
    return cell;
  }

  fillUnits() {
    const cells = el('div', 'cells');
    for (let kind = 0; kind < FIRST_BUILDING + BUILDINGS.length; kind++) cells.append(this.cell({ kind }));
    POWERS.forEach((_, sky) => cells.append(this.cell({ sky })));
    const sides = this.line('Whose', ...[BLUE, RED].map((side) => this.button(side === BLUE ? 'Blue' : 'Red', () => {
      this.side = side;
      this.fill();
    }, () => this.side === side, SIDE_NAMES[side])));
    const tools = this.line('', ...[['put', 'Put'], ['kill', 'Kill'], ['remove', 'Take away']].map(([tool, name]) => this.button(name, () => {
      this.take(this.tool === tool ? '' : tool);
      this.fill();
    }, () => this.tool === tool)));
    tools.prepend(el('span', '', 'A click'));
    const help = el('p', '', { put: 'Click or drag on the field. The right button lets go.', kill: 'Whoever is in the ring, of either side.', remove: 'Whoever is in the ring, with no trace.' }[this.tool] ?? 'Pick a picture, then click on the field.');
    if (this.tool === 'kill' || this.tool === 'remove') {
      return [tools, help, this.slider({ name: 'The ring, px', min: 10, max: 500, step: 5, first: 60, get: () => this.brush, set: (v) => { this.brush = v; } }), this.fillChosen()];
    }
    const { kind, sky } = this.thing;
    const parts = [tools, help, sides, cells];
    if (kind < FIRST_BUILDING) {
      parts.push(
        this.pick('How many', 'count', COUNTS.map((n) => [`${n}`, n])), this.pick('They', 'order', ORDERS), this.pick('Rank', 'rank', RANKS.map((_, k) => [`${k}`, k])),
        this.slider({ name: 'Health, %', min: 1, max: 100, step: 1, first: 100, get: () => this.health, set: (v) => { this.health = Math.min(1000, v); } }),
      );
    }
    parts.push(this.fillChosen());
    if (sky !== undefined) return [...parts, el('h4', '', `${POWERS[sky].name} <small>${POWERS[sky].about}</small>`)];
    const { name } = kind < FIRST_BUILDING ? TRAINED[kind] : BUILDINGS[kind - FIRST_BUILDING];
    const arm = armOf(kind);
    return [...parts, ...this.knobs(`${name} <small>of both sides</small>`, `kind${kind}`), ...(arm === '' ? [] : this.knobs(`What ${SHOTS[arm.slice(3)]} do <small>whoever fires them</small>`, arm))];
  }

  /** What is selected in the game. */
  fillChosen() {
    const { controls } = this.scene;
    const chosen = () => (controls.building >= 0 ? [controls.building] : controls.units);
    const words = this.live(() => {
      const units = chosen();
      if (units.length === 0) return '';
      const share = Math.round((units.reduce((sum, i) => sum + Unit.health[i] / Unit.full[i], 0) / units.length) * 100);
      if (units.length > 1) return `${units.length} selected, ${share}% of their health`;
      const [i] = units;
      const kind = Unit.kind[i];
      const order = Object.keys(ORDER).find((key) => ORDER[key] === Unit.order[i])?.toLowerCase();
      return `${kind < FIRST_BUILDING ? TRAINED[kind].name : BUILDINGS[kind - FIRST_BUILDING].name} #${i}: health ${Math.round(Unit.health[i] / 100)} of ${Math.round(Unit.full[i] / 100)}, rank ${Unit.rank[i]}, ${order}, target ${Unit.target[i] < 0 ? 'none' : `#${Unit.target[i]}`}`;
    });
    const box = el('div', 'body live');
    box.show = () => { box.hidden = chosen().length === 0; };
    box.append(
      el('h4', '', 'Selected'), words,
      this.line(
        '',
        this.button('Heal', () => { for (const i of chosen()) Unit.health[i] = Unit.full[i]; }),
        this.button('Half its health', () => { for (const i of chosen()) Unit.health[i] *= 0.5; }),
        this.button('Promote', () => {
          for (const i of controls.units) {
            Unit.rank[i] = Math.min(RANKS.length - 1, Unit.rank[i] + 1);
            Unit.fought[i] = Math.max(Unit.fought[i], RANKS[Unit.rank[i]].after);
          }
        }),
        this.button('Kill', () => this.kill(chosen())),
        this.button('Take away', () => this.remove(chosen())),
      ),
    );
    box.show();
    return box;
  }

  fillWar() {
    const { scene } = this;
    const flag = (name, get, set) => this.button(name, () => set(!get()), get);
    const both = (name, make) => this.line(name, ...[BLUE, RED].map(make));
    const color = (side) => (side === BLUE ? 'Blue' : 'Red');
    const goods = (side, n) => GOODS.forEach((_, good) => (n === 0 ? War.stock.store(0, side * GOODS.length + good) : War.stock.add(n, side * GOODS.length + good)));
    const clear = (side) => {
      scene.endless = true;
      this.remove(everybody(side));
      // What is left of the tanks is nobody's.
      if (side < 0) for (const Class of [Wreck, LooseTurret, Piece]) Class.despawnAll();
    };
    return [
      this.line(
        'Time', flag('Stands still', () => scene.frozen, (on) => {
          scene.frozen = on;
          scene.tick();
        }), flag('Nobody wins', () => scene.endless, (on) => { scene.endless = on; }), flag('Fog of war', () => Fog.on[0] === 1, (on) => {
          Fog.on[0] = on ? 1 : 0;
          scene.hud.fog.reset();
        }),
      ),
      this.slider({
        name: 'Speed, times', min: 0.1, max: 4, step: 0.05, first: 1, get: () => scene.pace, set: (v) => {
          scene.pace = v;
          scene.tick();
        },
      }),
      el('h4', '', 'Each side'),
      both('You are', (side) => this.button(color(side), () => scene.takeSide(side), () => scene.head.side === side, SIDE_NAMES[side])),
      both('All free', (side) => flag(color(side), () => scene.heads[side].free, (on) => { scene.heads[side].free = on; })),
      both('At once', (side) => flag(color(side), () => scene.heads[side].quick > 1, (on) => { scene.heads[side].quick = on ? 60 : 1; })),
      both('Goods +5000', (side) => this.button(color(side), () => goods(side, 5000))),
      both('Goods to 0', (side) => this.button(color(side), () => goods(side, 0))),
      ...[BLUE, RED].map((side) => this.slider({ name: `${color(side)} takes damage, times`, min: 0, max: 4, step: 0.05, first: 1, get: () => War.takes[side], set: (v) => { War.takes[side] = v; } })),
      el('h4', '', 'The field'),
      this.line('Clear it', this.button('Of all', () => clear(-1)), this.button('Of blue', () => clear(BLUE)), this.button('Of red', () => clear(RED))),
      this.live(() => `Losses: blue ${War.lostMen.load(0)} men, ${War.lostSteel.load(0)} tanks, ${War.lostBase.load(0)} buildings; red ${War.lostMen.load(1)}, ${War.lostSteel.load(1)}, ${War.lostBase.load(1)}`),
    ];
  }

  fillRival() {
    const { scene } = this;
    const rival = scene.rivals.find(({ head }) => head !== scene.head) ?? scene.rivals[0];
    if (!rival) return [el('p', '', 'Nobody plays the other side.')];
    const { side } = rival.head;
    const minutes = (ms) => (ms > 0 ? `${Math.ceil(ms / 6000) / 10} min` : 'none');
    return [
      this.live(() => `${side === BLUE ? 'Blue' : 'Red'}'s head. Truce: ${minutes(rival.truceMs)}. Attacks so far: ${rival.waves}; the next one with ${Math.round(rival.wave)}, it has ${muster(side, (i) => Unit.kind[i] !== WORKER).length}.`),
      this.line('', this.button('Asleep', () => { rival.asleep = !rival.asleep; }, () => rival.asleep), this.button('Attack now', () => scene.hud.say(`${rival.charge()} of them are coming`, true)), this.button('End the truce', () => { rival.truceMs = 0; }), this.button('5 min more', () => { rival.truceMs += 300000; })),
      this.line('As hard as', ...LEVELS.map(({ name, takes }, level) => this.button(name, () => {
        rival.play(level);
        if (War.battle[0] === 0) War.takes[1 - side] = takes;
        this.fill();
      }))),
      ...RIVAL.map(([key, name, min, max, step, open]) => this.slider({
        name, min, max, step, open, first: rival.level[key], get: () => rival.level[key], set: (v) => {
          rival.level[key] = v;
          if (key === 'pace') rival.head.pace = v;
        },
      })),
      this.line('It', this.button('Throws bombs', () => { rival.level.sky = !rival.level.sky; }, () => rival.level.sky), this.button('Raids with carriers', () => { rival.level.raids = !rival.level.raids; }, () => rival.level.raids)),
    ];
  }

  fillNumbers() {
    return [
      ...this.knobs('Soldiers in a crowd', 'crowd'), ...this.knobs('Tanks', 'steel'), ...this.knobs('Work', 'work'), ...this.knobs('What flies', 'guns'),
      ...this.knobs('Veterans', 'ranks'), ...this.knobs('The dead', 'gore'), ...this.knobs('The view', 'view'),
    ];
  }

  fillLight() {
    this.sun ??= Object.fromEntries(['shadowAlpha', 'skyLight', 'shadowMaxLengthRatio', 'maxElevation', 'shadowAngleOffset', 'nightIntensity'].map((key) => [key, Sun[key]]));
    const sun = (key, name, min, max, step) => this.slider({ name, min, max, step, first: this.sun[key], get: () => Sun[key], set: (v) => { Sun[key] = v; } });
    const hour = (v) => {
      if (this.hour >= 0) this.hour = v;
      Sun.setTimeOfDay(v);
    };
    return [
      this.slider({ name: 'The hour', min: 0, max: 23.95, step: 0.05, get: () => Sun.hour, set: hour }),
      this.line(
        '', this.button('It stands still', () => { this.hour = this.hour < 0 ? Sun.hour : -1; }, () => this.hour >= 0),
        ...[['Dawn', 6.5], ['Noon', 12], ['Dusk', 18.5], ['Night', 23]].map(([name, h]) => this.button(name, () => hour(h))),
      ),
      sun('shadowAlpha', 'How dark a shadow is', 0, 1, 0.01), sun('shadowMaxLengthRatio', 'The longest, in heights', 0.5, 20, 0.1), sun('maxElevation', 'The sun at noon, rad', 0.2, 1.57, 0.01),
      sun('shadowAngleOffset', 'Where it goes round, rad', 0, 6.28, 0.02), sun('skyLight', 'Light of the sky, share', 0, 1, 0.01), sun('nightIntensity', 'Light at night', 0, 2, 0.01),
    ];
  }

  // ---- every frame ----

  update(now) {
    if (this.hour >= 0) Sun.setTimeOfDay(this.hour);
    if (!this.open) return;
    this.frames++;
    this.showRing();
    if (now - this.shows < SHOWS_MS) return;
    const fps = Math.round((this.frames * 1000) / (now - this.framesAt));
    this.frames = 0;
    this.framesAt = this.shows = now;
    const steel = [0, 0];
    for (const i of Vehicle.getAllActive()) steel[Unit.side[i]]++;
    this.stats.innerHTML = `${fps} fps &nbsp; <i style="color:#7fb0ff">${ARMY[BLUE].activeCount}+${steel[0]}</i> &nbsp; <i style="color:#ff8a7a">${ARMY[RED].activeCount}+${steel[1]}</i>`;
    this.root.classList.toggle('over', !this.scene.hud.chosen.hidden);
    this.refresh();
  }

  showRing() {
    const { pointer } = this.scene.controls;
    this.ring.hidden = this.tool === '' || !pointer.on || !this.scene.running();
    if (this.ring.hidden) return;
    const r = this.reach() * Camera.zoom;
    this.ring.classList.toggle('hurts', this.tool !== 'put');
    this.ring.style.width = this.ring.style.height = `${r * 2}px`;
    this.ring.style.transform = `translate(${pointer.x - r}px, ${pointer.y - r - (this.scene.hud.topPx ?? 0)}px)`;
  }
}
