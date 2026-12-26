// hud.js: what the page draws over the farm, and all one does in a panel. It reads what is yours from shared memory, and asks for
// changes there (farm.js); it keeps by itself what only the page has to know: the crate, the notices and the journal.

import { Beast, BeastState, KINDS } from './beasts.js';
import { Clock, SEASONS, SEASON_DAYS, dayOfSeason, hourNow, seasonOf, today, yearOf } from './clock.js';
import { FLORA } from './crops.js';
import {
  ADOPT, ASLEEP, ATE, BURN, CHOPPED, CUT, DAWN_CAME, EAT, ENERGY_MOST, FELLED, FILLED, FLEECED, FULL, Farm, GIVE, HOTBAR, LATE, LEVEL, NOT_HERE, NO_WATER, OPEN, PAY, PICKED, PLACED, PLAYING, RAID, ROT, SAPLING,
  SLEEP, SLOTS, SOWN, SPREAD, STRAIN, SWAP, TAKE, TAKE_HEAP, TILLED, TIRED, WAITING, WATERED, ask, countOf, itemInHand, read,
} from './farm.js';
import { PEOPLE } from './farmer.js';
import { GOALS, newOrder, wantsOf } from './goals.js';
import { VIEWS } from './groundView.js';
import { forgetIcon, iconOf, loadIcons, picture } from './icons.js';
import {
  ASH, CAN, COMPOST, GRADES, GREENS, HOLDS, LENS, LIME, LIME_PRICE, PACKETS, SCARECROW, SCARECROW_PRICE, SPRINKLER, SPRINKLER_PRICE, TREES, UPGRADES, WOOD, cropOf, isCrop, isSeed, isTool,
  kindOf, nameOf, priceOf, seedsOf, sells, tellOf,
} from './items.js';
import { FRESH } from './params.js';
import { FOLK, THINGS, placeAt } from './place.js';
import { forget, load, save, saved } from './saves.js';
import { PLOT_SIDE } from './soil.js';
import { GENES, bodyOf } from './species.js';
import { STRAINS, Strains, genesOf } from './strains.js';
import { CSS } from './style.js';
import { Weather, chance, weatherOf } from './weather.js';
import { lookAt } from './look.js';

const { Camera, SoundManager, Transform } = WEED;

const BASE = [1280, 720];
/** Tags: el('div.fm-day', { textContent }, child, ...). */
function el(what, props = {}, ...children) {
  const [tag, ...classes] = what.split('.');
  const node = Object.assign(document.createElement(tag || 'div'), props);
  if (classes.length > 0) node.className = classes.join(' ');
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}
const img = (src, alt = '') => el('img', { src, alt, draggable: false });
const number = (n) => Math.round(n).toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

const SKIES = {
  sun: '<circle cx="12" cy="12" r="5" fill="#f0b23c"/><g stroke="#f0b23c" stroke-width="2" stroke-linecap="round"><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/></g>',
  moon: '<path d="M16 3a9 9 0 1 0 5 13A8 8 0 0 1 16 3z" fill="#cfd8f0"/>',
  rain: '<path d="M6 13a4 4 0 0 1 1-8 6 6 0 0 1 11 2 3.5 3.5 0 0 1 0 6z" fill="#cdd6dc"/><path d="M8 16l-1 4M13 16l-1 4M18 16l-1 4" stroke="#6cc0e0" stroke-width="2" stroke-linecap="round"/>',
  storm: '<path d="M6 13a4 4 0 0 1 1-8 6 6 0 0 1 11 2 3.5 3.5 0 0 1 0 6z" fill="#9aa6b2"/><path d="M13 12l-4 6h4l-2 5" stroke="#f0b23c" stroke-width="2" fill="none" stroke-linejoin="round"/>',
  snow: '<path d="M6 13a4 4 0 0 1 1-8 6 6 0 0 1 11 2 3.5 3.5 0 0 1 0 6z" fill="#e4ebf0"/><g fill="#fff"><circle cx="8" cy="18" r="1.5"/><circle cx="13" cy="20" r="1.5"/><circle cx="17" cy="17" r="1.5"/></g>',
};
const sky = (kind) => `<svg viewBox="0 0 24 24" aria-label="${kind}">${SKIES[kind]}</svg>`;
const kindOfDay = (day) => {
  const { rains, storm } = weatherOf(day);
  return !rains ? 'sun' : seasonOf(day) === 3 ? 'snow' : storm ? 'storm' : 'rain';
};
const TOMORROW = { sun: 'clear', rain: 'rain', storm: 'a storm', snow: 'snow' };

export class Hud {
  constructor(scene, ground) {
    this.scene = scene;
    this.ground = ground;
    this.told = Farm.told.load();
    this.counts = { watered: 0, nights: 0, looked: 0, sold: 0, rotted: 0, spread: 0, clover: 0, strains: 0, orders: 0, trees: 0, earned: 0, beasts: 0 };
    this.done = [];
    this.crate = 0;
    this.orders = [];
    this.names = {};
    this.muted = false;
    this.panel = null;
    this.view = null;
    this.shown = {};
    this.hintMs = 0;
    this.lookedMs = 0;
    this.last = performance.now();
    this.build();
    this.listen();
    this.ready = loadIcons().then(() => { this.icons = true; });
  }

  // ---- what is always there

  build() {
    this.style = el('style', { textContent: CSS });
    document.head.append(this.style);
    this.root = el('div.fm');
    this.day = el('b');
    this.clock = el('span');
    this.skies = el('i');
    this.coins = el('span');
    this.coinsBox = el('div.coins', {}, this.coins);
    this.card = el('div.fm-day', {}, this.day, el('div.clock', {}, this.clock, this.skies), this.coinsBox);
    const corner = (text, title, act) => el('button', { type: 'button', textContent: text, title, onclick: act });
    this.corner = el('div.fm-corner', {}, corner('Bag', 'I', () => this.showBag()), corner('Journal', 'J', () => this.showJournal()), corner('Menu', 'Esc', () => this.showMenu()));
    this.goals = el('div.fm-goals');
    this.hint = el('div.fm-hint');
    this.strength = el('div.fm-strength', { title: 'Strength' }, el('i'));
    this.slots = Array.from({ length: HOTBAR }, (_, k) => this.slot(k, () => this.choose(k)));
    this.bar = el('div.fm-bar', {}, ...this.slots);
    this.foot = el('div.fm-foot', {}, this.hint, this.strength, this.bar);
    this.says = el('div.fm-says');
    this.lens = el('div.fm-lens', { hidden: true });
    this.by = el('div.fm-by', { hidden: true });
    this.night = el('div.fm-night', { hidden: true }, el('b'), el('span', { textContent: 'You sleep, and everything grows' }));
    this.gifts = el('div.fm-ready');
    this.touch = this.thumbs();
    this.always = [this.card, this.corner, this.goals, this.foot, this.says, this.lens, this.by, this.gifts, this.touch].filter(Boolean);
    this.root.append(...this.always, this.night);
    for (const one of this.always) one.hidden = true;
    document.body.append(this.root);
  }

  slot(k, act) {
    const node = el('button.fm-slot', { type: 'button', onclick: act }, el('u', { textContent: k < HOTBAR ? String((k + 1) % 10) : '' }));
    node.stamp = '';
    return node;
  }

  /** Draws what is in a slot of the bag, if it changed. */
  fillSlot(node, k) {
    const item = Farm.many[k] > 0 ? Farm.item[k] : 0;
    const water = item === CAN ? Math.round((Farm.water[0] / HOLDS[Farm.levels[CAN]]) * 20) : 0;
    const stamp = [item, Farm.many[k], Farm.grade[k], Farm.strain[k], water, this.icons].join();
    if (node.stamp === stamp) return;
    node.stamp = stamp;
    node.querySelectorAll('img,b,s,em').forEach((one) => one.remove());
    if (item === 0 || !this.icons) {
      node.title = '';
      return;
    }
    node.title = this.called(item, Farm.strain[k]);
    node.append(img(iconOf(item, Farm.strain[k])));
    if (!isTool(item)) node.append(el('b', { textContent: number(Farm.many[k]) }));
    if (Farm.grade[k] > 0) node.append(el(`s.g${Farm.grade[k]}`));
    if (item === CAN) {
      const level = el('em', {}, el('i'));
      level.firstChild.style.width = `${water * 5}%`;
      node.append(level);
    }
  }

  /** The name of a thing; of seeds of one's own, the one they were given. */
  called(item, strain) {
    if (isTool(item) && Farm.levels[item] > 0) return UPGRADES[item][Farm.levels[item] - 1][1];
    return strain > 0 && isSeed(item) ? `${this.nameOfStrain(strain)} seeds` : nameOf(item);
  }

  nameOfStrain(k) {
    return this.names[k] ?? `${FLORA[Strains.species[k] - 1]?.name ?? 'Lost'} no. ${k}`;
  }

  thumbs() {
    if (!matchMedia('(pointer: coarse)').matches) return null;
    const knob = el('i');
    const stick = el('div.fm-stick', {}, knob);
    const move = (event) => {
      const { left, top, width } = stick.getBoundingClientRect();
      const x = ((event.clientX - left) / width) * 2 - 1;
      const y = ((event.clientY - top) / width) * 2 - 1;
      const d = Math.max(1, Math.sqrt(x * x + y * y));
      [Farm.stick[0], Farm.stick[1]] = [x / d, y / d];
      knob.style.transform = `translate(${(x / d) * 2.3}em, ${(y / d) * 2.3}em)`;
    };
    const stop = () => {
      Farm.stick.fill(0);
      knob.style.transform = '';
    };
    stick.addEventListener('pointerdown', (event) => {
      stick.setPointerCapture(event.pointerId);
      move(event);
    });
    stick.addEventListener('pointermove', (event) => { if (stick.hasPointerCapture(event.pointerId)) move(event); });
    stick.addEventListener('pointerup', stop);
    stick.addEventListener('pointercancel', stop);
    const press = el('button.fm-press', { type: 'button', textContent: 'Use' });
    press.addEventListener('pointerdown', (event) => {
      press.setPointerCapture(event.pointerId);
      Farm.press[0] = 2;
    });
    for (const end of ['pointerup', 'pointercancel']) press.addEventListener(end, () => { Farm.press[0] = 0; });
    return el('div.fm-touch', {}, stick, press);
  }

  listen() {
    this.onKey = (event) => {
      if (event.target instanceof HTMLInputElement) {
        if (event.key === 'Enter' || event.key === 'Escape') event.target.blur();
        return;
      }
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (Farm.phase[0] !== PLAYING) return;
      if (key === 'escape') {
        if (this.panel) this.close();
        else this.showMenu();
      } else if (key === 'i' || key === 'tab') {
        event.preventDefault();
        this.toggle('bag', () => this.showBag());
      } else if (key === 'j') this.toggle('journal', () => this.showJournal());
      else if (key === 'm') this.mute();
      else if (key === 'f' && !this.panel) this.eat(Farm.hand[0]);
      else if (/^\d$/.test(key) && !this.panel) this.choose((Number(key) + 9) % 10);
    };
    addEventListener('keydown', this.onKey);
    this.onSize = () => {
      const size = Math.max(11, Math.min(innerWidth / BASE[0], innerHeight / BASE[1]) * 16);
      this.root.style.fontSize = `${size}px`;
    };
    addEventListener('resize', this.onSize);
    this.onSize();
  }

  remove() {
    removeEventListener('keydown', this.onKey);
    removeEventListener('resize', this.onSize);
    this.style.remove();
    this.root.remove();
  }

  toggle(name, show) {
    if (this.panel?.name === name) this.close();
    else if (!this.panel) show();
  }

  choose(k) {
    Farm.hand[0] = k;
    this.hintOf(k);
  }

  scroll(way) {
    if (this.panel || Farm.phase[0] !== PLAYING) return;
    this.choose((Farm.hand[0] + way + HOTBAR) % HOTBAR);
  }

  hintOf(k) {
    const item = Farm.many[k] > 0 ? Farm.item[k] : 0;
    this.hint.replaceChildren();
    if (item === 0) return;
    const more = isCrop(item) ? 'F to eat it: its sugar is your strength' : isSeed(item) ? (PACKETS.find(({ species }) => species === kindOf(item))?.tell ?? '') : tellOf(item);
    this.hint.append(this.called(item, Farm.strain[k]), el('small', { textContent: more }));
    this.hint.style.opacity = 1;
    this.hintMs = 3800;
  }

  say(text, bad = false, icon = null) {
    if (this.says.lastChild?.dataset.text === text) this.says.lastChild.remove();
    const node = el('div', {}, icon, el('span', { textContent: text }));
    node.dataset.text = text;
    if (bad) node.className = 'bad';
    this.says.append(node);
    while (this.says.children.length > 4) this.says.firstChild.remove();
    setTimeout(() => node.remove(), 3800);
  }

  /** Rises from a plot and is gone. */
  float(plot, grade, ...what) {
    const at = Camera.worldToScreen(((plot % PLOT_SIDE) + 0.5) * 48, Math.floor(plot / PLOT_SIDE) * 48);
    const node = el(`div.fm-float${grade > 0 ? `.g${grade}` : ''}`, {}, ...what);
    node.style.left = `${at.x}px`;
    node.style.top = `${at.y}px`;
    this.root.append(node);
    node.addEventListener('animationend', () => node.remove());
    setTimeout(() => node.remove(), 1400);
  }

  play(name) {
    if (!this.muted) SoundManager.play(name);
  }

  mute() {
    this.muted = !this.muted;
    SoundManager.setMuted(this.muted);
    this.say(this.muted ? 'Sound off' : 'Sound on');
  }

  // ---- each frame

  update() {
    const now = performance.now();
    const ms = Math.min(100, now - this.last);
    this.last = now;
    this.told = read(Farm.news, Farm.told, this.told, (...news) => this.hear(...news));
    const phase = Farm.phase[0];
    this.night.hidden = phase !== ASLEEP;
    if (phase === WAITING) {
      this.title?.wait?.();
      return;
    }
    this.air();
    this.set('day', `${SEASONS[seasonOf()]} ${dayOfSeason()}|${yearOf()}`, () => this.day.replaceChildren(`${SEASONS[seasonOf()]} ${dayOfSeason()}`, el('small', { textContent: `Year ${yearOf()}` })));
    const hour = hourNow();
    const clock = `${String(Math.floor(hour)).padStart(2, '0')}:${String(Math.floor((hour % 1) * 6) * 10).padStart(2, '0')}`;
    this.set('clock', clock, () => { this.clock.textContent = this.night.firstChild.textContent = clock; });
    const cold = Clock.warmer[0] < -0.27;
    const is = Weather.falls[0] > 0.05 ? (cold ? 'snow' : weatherOf(today()).storm ? 'storm' : 'rain') : hour < 6 || hour > 20 ? 'moon' : 'sun';
    const next = kindOfDay(today() + 1);
    this.set('sky', `${is}${next}`, () => { this.skies.innerHTML = `${sky(is)}<span title="Tomorrow: ${TOMORROW[next]}">then</span>${sky(next)}`; });
    this.set('coins', `${Farm.coins[0]}${this.icons}`, () => {
      this.coins.textContent = number(Farm.coins[0]);
      if (this.icons && this.coinsBox.children.length < 2) this.coinsBox.prepend(img(picture('farmstead', 'iCoin')));
    });
    const energy = Math.ceil((Farm.energy[0] / ENERGY_MOST) * 100);
    this.set('energy', energy, () => {
      this.strength.firstChild.style.width = `${energy}%`;
      this.strength.classList.toggle('low', energy < 25);
      this.strength.title = `Strength: ${energy} of 100`;
    });
    this.slots.forEach((node, k) => {
      this.fillSlot(node, k);
      node.classList.toggle('on', k === Farm.hand[0]);
    });
    if (this.panel?.slots) this.panel.slots.forEach((node, k) => this.fillSlot(node, k));
    if (this.hintMs > 0) {
      this.hintMs -= ms;
      if (this.hintMs <= 0) this.hint.style.opacity = 0;
    }
    this.showLens(ms);
    this.showBy();
    this.showReady();
    this.checkGoals();
  }

  set(key, value, change) {
    if (this.shown[key] === value) return;
    this.shown[key] = value;
    change();
  }

  /** The rain is heard as much as it falls. */
  air() {
    const falls = this.muted || Clock.warmer[0] < -0.27 ? 0 : Weather.falls[0];
    if (falls > 0 && !this.raining) {
      this.raining = true;
      SoundManager.play('rain');
    } else if (falls === 0 && this.raining) {
      this.raining = false;
      SoundManager.stop('rain');
    }
    if (this.raining) SoundManager.channel('air').volume = Math.min(1, falls) * 0.55;
    if (Weather.flash[0] > 0.9 && !this.flashed) setTimeout(() => this.play('thunder'), 500);
    this.flashed = Weather.flash[0] > 0.5;
  }

  /** What one is by, over it. */
  showBy() {
    const k = Farm.near[0] - 1;
    const off = k < 0 || this.panel !== null || Farm.phase[0] !== PLAYING;
    this.by.hidden = off;
    if (off) return;
    const { kind, name, at, plots } = THINGS[k];
    const [x, y] = placeAt(Farm.home[0], kind === 'house' ? [0, -1.6] : [at[0], plots[1] - 0.9]);
    const screen = Camera.worldToScreen(x, y);
    const text = kind === 'house' ? 'Go in' : kind === 'well' ? 'Fill the can' : name;
    this.set('by', k, () => this.by.replaceChildren(el('kbd', { textContent: this.touch ? 'Use' : 'E' }), text));
    this.by.style.transform = `translate(${screen.x}px, ${screen.y}px) translate(-50%, -100%)`;
  }

  /** Over each animal that has something for you, what it is. */
  showReady() {
    const mine = Farm.phase[0] === PLAYING && this.icons ? Beast.getAllActive().filter((i) => BeastState.ready[i] === 1) : [];
    while (this.gifts.children.length < mine.length) this.gifts.append(img(''));
    [...this.gifts.children].forEach((node, k) => {
      node.hidden = k >= mine.length;
      if (node.hidden) return;
      const i = mine[k];
      const { gives, picture: name } = KINDS[BeastState.kind[i]];
      const { x, y } = Camera.worldToScreen(Transform.x[i], Transform.y[i] - (name === 'sheep' ? 40 : 30));
      if (node.src !== iconOf(gives)) node.src = iconOf(gives);
      node.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    });
  }

  showLens(ms) {
    const on = itemInHand() === LENS && !this.panel && Farm.phase[0] === PLAYING;
    if (!on) {
      if (!this.lens.hidden) {
        this.lens.hidden = true;
        this.paint(null);
      }
      return;
    }
    this.lens.hidden = false;
    this.lensMs = (this.lensMs ?? 0) - ms;
    if (this.lensMs > 0) return;
    this.lensMs = 150;
    const plot = Farm.aim[0];
    const { title, tells, bad, gauges, plant } = lookAt(plot, (strain) => this.nameOfStrain(strain));
    if (plant) this.lookedMs += 150;
    if (this.lookedMs > 600) this.counts.looked = 1;
    if (!this.lensParts) {
      const head = el('h3');
      const line = el('p');
      const box = el('div');
      const views = el('div.fm-views', {}, ...VIEWS.map((view) => el('button', {
        type: 'button', textContent: view.name === 'Organic' ? 'Org.' : view.name, title: `Paint the ground: ${view.full}`, onclick: () => this.paint(this.view === view ? null : view),
      })));
      this.lens.append(head, line, box, views);
      this.lensParts = { head, line, box, views };
    }
    const { head, line, box } = this.lensParts;
    head.textContent = title;
    line.textContent = tells;
    line.className = bad ? 'bad' : '';
    box.replaceChildren(...gauges.map(({ name, value, color, needs, from, to, says }) => {
      const track = el('i', {}, from === undefined ? null : Object.assign(el('s'), {}), Object.assign(el('b'), {}), needs === undefined ? null : el('u'));
      const fill = track.querySelector('b');
      fill.style.cssText = from === undefined ? `width:${value * 100}%;background:${color}` : `left:calc(${value * 100}% - .2em);width:.4em;background:${color}`;
      if (from !== undefined) track.querySelector('s').style.cssText = `left:${from * 100}%;width:${(to - from) * 100}%`;
      if (needs !== undefined) track.querySelector('u').style.left = `${needs * 100}%`;
      return el('div.fm-gauge', {}, el('span', { textContent: name }), track, el('span', { textContent: says }));
    }));
  }

  paint(view) {
    if (this.view === view) return;
    this.view = view;
    this.ground.show(view);
    [...(this.lensParts?.views.children ?? [])].forEach((node, k) => node.classList.toggle('on', VIEWS[k] === view));
  }

  // ---- what happened

  hear(what, a, b, c, d) {
    const n = this.counts;
    if (what === PICKED) {
      this.play('pick');
      this.float(d, c, img(iconOf(a)), `+${b}`);
      if (c === 2) this.set('goldSaid', true, () => this.say('Gold grade! It never lacked a thing, and it is worth half as much again'));
    } else if (what === TILLED) {
      this.play('hoe');
      n.clover += c;
    } else if (what === WATERED) {
      this.play('water');
      n.watered += b;
    } else if (what === FILLED) {
      this.play('fill');
      this.say(`The can is full: ${Farm.water[0]} plots`);
    } else if (what === SOWN) {
      this.play('sow');
      if (TREES.includes(b)) n.trees++;
    } else if (what === CUT) {
      this.play('reap');
      if (b > 0) this.float(a, 0, img(iconOf(GREENS)), `+${b}`);
    } else if (what === CHOPPED) this.play('chop');
    else if (what === FELLED) {
      this.play('fell');
      this.float(a, 0, img(iconOf(WOOD)), `+${b}`);
    } else if (what === SPREAD) {
      this.play('sow');
      n.spread++;
    } else if (what === PLACED) this.play('hoe');
    else if (what === TIRED) this.refuse('You are worn out. Eat something (F), or go to bed');
    else if (what === NO_WATER) this.refuse('The can is empty. Fill it at the well or in the river');
    else if (what === FULL) this.refuse('Your bag is full');
    else if (what === NOT_HERE) this.refuse(['Nothing can grow just there', 'That needs the axe', 'You sowed that. Pick it, or wait until it is dry', 'Its fruit is not ripe yet', 'Till the earth first', 'Your seed book is full. Forget a line in it', 'Something grows there already'][a]);
    else if (what === ATE) {
      this.play('pick');
      this.say(`+${Math.round(a)} strength`);
    } else if (what === STRAIN) {
      n.strains++;
      forgetIcon(seedsOf(b), a);
      delete this.names[a];
      this.play('page');
      this.float(d, 0, img(iconOf(seedsOf(b), a)), `+${c}`);
      this.say(`${this.nameOfStrain(a)}: a line of your own. See it in the bag`);
    } else if (what === FLEECED) {
      this.play('pick');
      this.float(b, 0, img(iconOf(a)), '+1');
    } else if (what === RAID) this.say('Rabbits! They are after your crops. Chase them off', true);
    else if (what === OPEN) this.openThing(THINGS[a].kind);
    else if (what === LATE) this.say('It is midnight. At two you will fall asleep where you stand', true);
    else if (what === DAWN_CAME) this.wake(a === 1);
  }

  refuse(text) {
    this.play('no');
    this.say(text, true);
  }

  async wake(late) {
    this.counts.nights++;
    const paid = this.crate;
    this.crate = 0;
    if (paid > 0) {
      ask(PAY, paid);
      this.counts.earned += paid;
    }
    this.renewOrders();
    const season = dayOfSeason() === 1 ? `${SEASONS[seasonOf()]} is here. ` : '';
    const left = SEASON_DAYS - dayOfSeason();
    const warn = left === 1 && seasonOf() === 2 ? 'Frost is two days away. ' : '';
    const card = el('div.fm-morning', {}, el('b', { textContent: `${SEASONS[seasonOf()]} ${dayOfSeason()}` }),
      paid > 0 ? el('p', { textContent: `The crate brought ${plural(paid, 'coin')}.` }) : null,
      Farm.ready[0] > 0 ? el('p', { textContent: `There is compost in the heap: ${Farm.ready[0]}.` }) : null,
      el('p', { textContent: `${season}${warn}${late ? 'You slept in the field, and wake tired. ' : ''}${{ sun: 'A clear day.', rain: 'It will rain today: no need to water.', storm: 'A storm is coming.', snow: 'Snow today.' }[kindOfDay(today())]}` }));
    this.root.append(card);
    this.play(paid > 0 ? 'coin' : 'dawn');
    setTimeout(() => card.remove(), 5200);
    try {
      await save(this.scene);
    } catch (error) {
      console.warn('The farm could not be saved', error);
      this.say('This browser did not let the farm be saved', true);
    }
  }

  renewOrders() {
    const day = today();
    this.orders = this.orders.filter(({ until }) => until >= day);
    if (this.orders.length < 3 && (this.orders.length === 0 || chance(day, 15) < 0.6)) this.orders.push(newOrder(day, this.orders.length));
  }

  checkGoals() {
    const open = GOALS.filter(({ key }) => !this.done.includes(key));
    for (const { key, most, has, pays, tell } of open) {
      if (has(this.counts) < most) continue;
      this.done.push(key);
      ask(PAY, pays);
      this.play('goal');
      this.say(`${tell}: done. +${pays} coins`, false, img(picture('farmstead', 'iCoin')));
      return;
    }
    const next = open.slice(0, 2);
    this.set('goals', next.map(({ key, has }) => `${key}${Math.floor(has(this.counts))}`).join(), () => this.goals.replaceChildren(...next.map(({ tell, most, has }) => el('div', {}, tell,
      most > 1 ? el('span', { textContent: `${number(Math.min(most, has(this.counts)))} / ${number(most)}` }) : null))));
  }

  // ---- panels

  /** Opens one: time waits for it. `head`: what goes by its title. */
  show(name, title, sub, body, head = null) {
    this.close();
    const panel = el('div.fm-panel', { role: 'dialog', ariaLabel: title }, el('header', {}, head, el('div', {}, el('h2', { textContent: title }), sub ? el('p', { textContent: sub }) : null),
      el('button.x', { type: 'button', textContent: '×', ariaLabel: 'Close', onclick: () => this.close() })), el('div.fm-body', {}, ...body));
    const veil = el('div.fm-veil', { onpointerdown: (event) => { if (event.target === veil) this.close(); } }, panel);
    this.root.append(veil);
    this.panel = { name, veil, body: panel.lastChild, slots: null };
    Farm.held[0] = 1;
    this.play('page');
    return this.panel;
  }

  close() {
    this.panel?.veil.remove();
    this.panel = null;
    Farm.held[0] = 0;
  }

  /** The same panel again, where it was scrolled to. */
  again(draw) {
    const at = this.panel?.body.scrollTop ?? 0;
    const { panel } = this;
    if (!panel) return;
    // Until the worker has done what was asked for, nothing here can be pressed again.
    panel.veil.style.pointerEvents = 'none';
    const wait = () => {
      if (this.panel !== panel) return;
      if (Farm.done.load() < Farm.asked.load()) {
        setTimeout(wait, 16);
        return;
      }
      draw();
      this.panel.body.scrollTop = at;
    };
    wait();
  }

  openThing(kind) {
    if (this.panel || Farm.phase[0] !== PLAYING) return;
    ({ house: () => this.showHouse(), stall: () => this.showShop('seeds'), crate: () => this.showCrate(), heap: () => this.showHeap(), pit: () => this.showPit(), board: () => this.showBoard() })[kind]?.();
  }

  go(text, act, { plain = false, off = false, big = false } = {}) {
    return el(`button.go${plain ? '.plain' : ''}${big ? '.big' : ''}`, { type: 'button', textContent: text, onclick: act, disabled: off });
  }

  row(icon, name, tell, ...act) {
    return el('div.fm-row', {}, img(icon), el('div', {}, ...(Array.isArray(name) ? name : [el('b', { textContent: name })]), tell ? el('small', { textContent: tell }) : null), el('div.act', {}, ...act));
  }

  buy(price, act) {
    if (Farm.coins[0] < price) {
      this.play('no');
      return;
    }
    ask(PAY, -price);
    act();
    this.play('coin');
  }

  showShop(tab) {
    const draw = () => this.showShop(tab);
    const season = seasonOf();
    const left = SEASON_DAYS - dayOfSeason();
    const tabs = el('div.fm-tabs', {}, ...[['seeds', 'Seeds'], ['trees', 'Saplings'], ['beasts', 'Animals'], ['more', 'Supplies and tools']].map(([key, text]) => el(`button${key === tab ? '.on' : ''}`, { type: 'button', textContent: text, onclick: () => this.showShop(key) })));
    let rows;
    if (tab === 'beasts') {
      const tells = ['Eats weeds, and has an egg for you each morning it is well fed', 'Grazes on grass and clover, and has wool every third morning'];
      rows = [el('p', { textContent: 'They go about by day, eat the weeds and leave what you sowed alone, and their dung feeds the soil.' }), ...KINDS.map(({ picture: name, name: called, price, most }, kind) => {
        const mine = Beast.countOf(kind);
        return this.row(picture('livestock', `${name}StillSide-0`), called, `${tells[kind]}. You have ${mine} of ${most}`, this.go(number(price), () => {
          this.buy(price, () => ask(ADOPT, kind));
          this.counts.beasts++;
          this.again(draw);
        }, { off: Farm.coins[0] < price || mine >= most }));
      })];
    } else if (tab === 'more') {
      const goods = [[LIME, LIME_PRICE], [SCARECROW, SCARECROW_PRICE], [SPRINKLER, SPRINKLER_PRICE]].map(([item, price]) => this.row(iconOf(item), nameOf(item), tellOf(item),
        this.go(number(price), () => { this.buy(price, () => ask(GIVE, item, 1, 0, 0)); this.again(draw); }, { off: Farm.coins[0] < price })));
      const tools = Object.entries(UPGRADES).map(([tool, levels]) => {
        const at = Farm.levels[tool];
        const next = levels[at];
        if (!next) return this.row(iconOf(Number(tool)), levels[levels.length - 1][1], 'As good as they come');
        const [price, name, tell] = next;
        return this.row(iconOf(Number(tool)), name, tell, this.go(number(price), () => { this.buy(price, () => ask(LEVEL, Number(tool), at + 1)); this.again(draw); }, { off: Farm.coins[0] < price }));
      });
      rows = [...goods, el('h4', { textContent: 'Better tools' }), ...tools];
    } else {
      rows = PACKETS.filter(({ species }) => TREES.includes(species) === (tab === 'trees')).map(({ species, price, when, tell }) => {
        const card = FLORA[species];
        const days = Math.ceil(card.grows + card.fruit + card.ripens);
        const late = !when.includes((season + 1) % 4) && days > left + 1;
        const tag = tab === 'trees' ? null : !when.includes(season) ? el('span.fm-tag.no', { textContent: `Not in ${SEASONS[season].toLowerCase()}` }) : late ? el('span.fm-tag', { textContent: 'Little time left' }) : el('span.fm-tag.yes', { textContent: 'Sow now' });
        const get = (many) => this.go(many === 1 ? number(price) : `${many} for ${number(price * many)}`, () => { this.buy(price * many, () => ask(GIVE, seedsOf(species), many, 0, 0)); this.again(draw); }, { off: Farm.coins[0] < price * many, plain: many > 1 });
        return this.row(iconOf(tab === 'trees' ? cropOf(species) : seedsOf(species)), [el('b', { textContent: nameOf(seedsOf(species)) }), tag], tell, get(1), tab === 'trees' ? null : get(5));
      });
    }
    this.show('shop', 'Mara’s stall', `You have ${plural(Farm.coins[0], 'coin')}`, [tabs, ...rows], img(picture('people', `${FOLK[0].who}_idle_down-0`)));
  }

  showCrate() {
    const draw = () => this.showCrate();
    const sell = (slot, many) => {
      const value = (Farm.worth[slot] / Farm.many[slot]) * many;
      this.crate += value;
      this.counts.sold += many;
      ask(TAKE, slot, many);
    };
    const mine = Array.from({ length: SLOTS }, (_, k) => k).filter((k) => Farm.many[k] > 0 && sells(Farm.item[k]));
    const rows = mine.map((k) => {
      const [many, grade] = [Farm.many[k], Farm.grade[k]];
      const each = Farm.worth[k] / many;
      const name = [el('b', { textContent: nameOf(Farm.item[k]) }), grade > 0 ? el('span.fm-tag', { textContent: GRADES[grade][1] }) : null];
      return this.row(iconOf(Farm.item[k]), name, `${number(many)}, at ${number(each)} each`, this.go('1', () => { sell(k, 1); this.play('coin'); this.again(draw); }, { plain: true }),
        this.go(`All for ${number(Farm.worth[k])}`, () => { sell(k, many); this.play('coin'); this.again(draw); }));
    });
    const all = mine.reduce((sum, k) => sum + Farm.worth[k], 0);
    const body = [el('p', { textContent: this.crate > 0 ? `In the crate: ${plural(this.crate, 'coin')} worth. It is paid at dawn.` : 'What you leave here is taken to the market in the night, and paid at dawn.' }),
      ...rows, mine.length === 0 ? el('p', { textContent: 'You have nothing to sell yet. Ripe plants are picked with anything in your hand.' }) : null,
      mine.length > 1 ? this.go(`Everything for ${number(all)}`, () => { mine.forEach((k) => sell(k, Farm.many[k])); this.play('coin'); this.again(draw); }, { big: true }) : null];
    this.show('crate', 'The crate', 'Good fruit is worth more: gold grade, half as much again', body);
  }

  showHouse() {
    const hour = hourNow();
    const tomorrow = kindOfDay(today() + (hour < 6 ? 0 : 1));
    this.show('house', 'Home', `${SEASONS[seasonOf()]} ${dayOfSeason()}, year ${yearOf()}`, [
      el('p', { textContent: hour > 18 || hour < 5 ? 'It has been a long day.' : 'There is still light. You can sleep until tomorrow if there is nothing else to do.' }),
      el('div.fm-menu', {}, this.go('Sleep until morning', () => {
        this.close();
        ask(SLEEP);
      }, { big: true }), el('span', { textContent: `Tomorrow: ${TOMORROW[tomorrow]}. The farm is saved every morning.` })),
    ]);
  }

  showHeap() {
    const draw = () => this.showHeap();
    const slots = Array.from({ length: SLOTS }, (_, k) => k).filter((k) => Farm.many[k] > 0 && (Farm.item[k] === GREENS || isCrop(Farm.item[k])));
    const rows = slots.map((k) => this.row(iconOf(Farm.item[k]), nameOf(Farm.item[k]), number(Farm.many[k]), this.go('In it goes', () => {
      this.counts.rotted += Farm.many[k];
      ask(ROT, k, Farm.many[k]);
      this.play('sow');
      this.again(draw);
    })));
    const makes = Math.floor((Farm.heap[0] * 2) / 5);
    this.show('heap', 'Compost heap', 'Five of anything green make two of compost by morning', [
      Farm.ready[0] > 0 ? this.row(iconOf(COMPOST), `Compost: ${Farm.ready[0]}`, 'Ready', this.go('Take it', () => { ask(TAKE_HEAP); this.play('pick'); this.again(draw); })) : null,
      Farm.heap[0] > 0 ? el('p', { textContent: `Rotting: ${number(Farm.heap[0])}. ${makes > 0 ? `There will be ${makes} of compost tomorrow.` : 'It wants some more.'}` }) : null,
      ...rows, rows.length === 0 && Farm.ready[0] === 0 && Farm.heap[0] === 0 ? el('p', { textContent: 'Mow weeds with the scythe, and bring them here.' }) : null,
    ]);
  }

  showPit() {
    const draw = () => this.showPit();
    const wood = countOf(WOOD);
    const slot = Farm.item.findIndex((item, k) => item === WOOD && Farm.many[k] > 0);
    const burn = (many) => this.go(`Burn ${many}`, () => { ask(BURN, slot, many); this.play('chop'); this.again(draw); }, { off: wood < many, plain: many > 1 });
    this.show('pit', 'Fire pit', 'Wood ash is potassium, and sweetens a sour soil', [
      wood > 0 ? this.row(iconOf(WOOD), `Wood: ${wood}`, 'One of ash for each', burn(1), wood >= 5 ? burn(5) : null) : el('p', { textContent: 'There is no wood in your bag. Fell a tree with the axe.' }),
      countOf(ASH) > 0 ? this.row(iconOf(ASH), `Wood ash: ${countOf(ASH)}`, 'Hold it and use it on a plot') : null,
    ]);
  }

  /** How many of what is asked for there are in the bag, as good as that or better. */
  stockOf({ species, grade }) {
    const item = cropOf(species);
    return Array.from({ length: SLOTS }, (_, k) => k).filter((k) => Farm.item[k] === item && Farm.many[k] > 0 && Farm.grade[k] >= grade).sort((a, b) => Farm.grade[a] - Farm.grade[b]);
  }

  showBoard() {
    const draw = () => this.showBoard();
    const notices = this.orders.map((order) => {
      const slots = this.stockOf(order);
      const have = slots.reduce((sum, k) => sum + Farm.many[k], 0);
      const left = order.until - today();
      return el('div.fm-notice', {}, Object.assign(img(picture('people', `${order.who}_idle_down-0`)), { className: 'face' }),
        el('div', {}, el('b', { textContent: wantsOf(order) }), el('div', { textContent: `${order.by}. ` }, el('q', { textContent: order.says })), el('small', { textContent: `You have ${number(Math.min(have, order.many))}. ${left <= 0 ? 'Today is the last day' : `${plural(left, 'day')} left`}` })),
        this.go(`${number(order.pays)}`, () => {
          let need = order.many;
          for (const k of slots) {
            const some = Math.min(need, Farm.many[k]);
            if (some > 0) ask(TAKE, k, some);
            need -= some;
          }
          ask(PAY, order.pays);
          this.counts.orders++;
          this.counts.earned += order.pays;
          this.orders = this.orders.filter((one) => one !== order);
          this.play('coin');
          this.again(draw);
        }, { off: have < order.many }));
    });
    this.show('board', 'Notices', 'They pay more than the market does', notices.length > 0 ? notices : [el('p', { textContent: 'Nobody asks for anything today. There are new notices most mornings.' })]);
  }

  /** What a strain is like, against the seed that is sold: [trait, how, better]. */
  traitsOf(strain) {
    const species = Strains.species[strain] - 1;
    if (species < 0) return [];
    const { traits } = FLORA[species];
    const body = bodyOf(FLORA[species], genesOf(strain), 0, {});
    const usual = bodyOf(FLORA[species], new Uint8Array(GENES).fill(128), 0, {});
    const than = (trait) => Math.round((body[trait] / usual[trait] - 1) * 100);
    const says = (name, value, better) => [name, value === 0 ? 'as usual' : `${value > 0 ? '+' : '−'}${Math.abs(value)} %`, value === 0 ? 0 : value > 0 === better ? 1 : -1];
    const price = Math.round((priceOf(species, body.fruitSize, body.sweet) / priceOf(species, usual.fruitSize, usual.sweet) - 1) * 100);
    const span = traits.frost[2] - traits.frost[1];
    return [says('worth', price, true), says('fruits', Math.round((Math.round(body.fruits) / Math.round(usual.fruits) - 1) * 100), true), says('days to grow', than('adult'), false),
      says('nitrogen', than('needsN'), false), says('potassium', than('needsK'), false), says('stands cold', Math.round(((usual.frost - body.frost) / span) * 100), true)];
  }

  traits(strain) {
    return el('div.fm-traits', {}, ...this.traitsOf(strain).map(([name, how, better]) => el('span', {}, el('i', { textContent: `${name} ` }), el(`span${better > 0 ? '.up' : better < 0 ? '.down' : ''}`, { textContent: how }))));
  }

  showBag(tab = 'bag') {
    const tabs = el('div.fm-tabs', {}, ...[['bag', 'Bag'], ['seeds', 'Seed book']].map(([key, text]) => el(`button${key === tab ? '.on' : ''}`, { type: 'button', textContent: text, onclick: () => this.showBag(key) })));
    if (tab === 'seeds') {
      this.showSeeds(tabs);
      return;
    }
    let from = -1;
    const tell = el('div.fm-tell');
    const describe = (k) => {
      const item = Farm.many[k] > 0 ? Farm.item[k] : 0;
      if (item === 0) {
        tell.replaceChildren(el('span', { textContent: 'Click a thing, and then where it should go.' }));
        return;
      }
      const strain = Farm.strain[k];
      const text = isCrop(item) ? `Worth ${number(Farm.worth[k] / Farm.many[k])} each. Eat one for strength.` : isSeed(item) ? (PACKETS.find(({ species }) => species === kindOf(item))?.tell ?? '') : tellOf(item);
      tell.replaceChildren(el('div', {}, el('b', { textContent: this.called(item, strain) }), el('div', { textContent: text }), strain > 0 ? this.traits(strain) : null), el('div.act', {},
        isCrop(item) ? this.go('Eat one', () => { this.eat(k); setTimeout(() => describe(k), 60); }) : null));
    };
    const slots = Array.from({ length: SLOTS }, (_, k) => this.slot(k, () => {
      if (from >= 0 && from !== k) {
        ask(SWAP, from, k);
        slots[from].classList.remove('from');
        from = -1;
        setTimeout(() => describe(k), 60);
        return;
      }
      if (from === k) {
        slots[k].classList.remove('from');
        from = -1;
        return;
      }
      if (Farm.many[k] > 0) {
        from = k;
        slots[k].classList.add('from');
      }
      describe(k);
    }));
    describe(Farm.hand[0]);
    this.show('bag', 'Your bag', 'The first row is what you carry at hand', [tabs, el('div.fm-bag', {}, ...slots), tell]).slots = slots;
  }

  showSeeds(tabs) {
    const mine = Array.from({ length: STRAINS }, (_, k) => k).filter((k) => Strains.species[k] > 0);
    const rows = mine.map((k) => {
      const species = Strains.species[k] - 1;
      const seeds = Farm.item.reduce((sum, item, slot) => sum + (item === seedsOf(species) && Farm.strain[slot] === k ? Farm.many[slot] : 0), 0);
      const from = Strains.from[k];
      const input = el('input', { value: this.nameOfStrain(k), maxLength: 24, ariaLabel: 'Its name', onchange: () => { this.names[k] = input.value.trim() || undefined; } });
      return el('div.fm-row', {}, img(iconOf(cropOf(species), k)), el('div', {}, input, this.traits(k), el('small', { textContent: `${FLORA[species].name}${from > 0 && Strains.species[from] > 0 ? `, from ${this.nameOfStrain(from)}` : ''}. ${plural(seeds, 'seed')} in the bag` })),
        el('div.act', {}, seeds === 0 ? this.go('Forget', () => {
          ask(SAPLING, k);
          delete this.names[k];
          this.again(() => this.showBag('seeds'));
        }, { plain: true }) : null));
    });
    this.show('bag', 'Seed book', 'The lines you keep, against the seed that is sold', [tabs, ...rows,
      rows.length === 0 ? el('p', { textContent: 'Use the seed pouch on a ripe plant instead of picking it. Its seeds have its genes, crossed with a neighbour’s of its kind if there is one within two plots. Sow the best, and choose again.' }) : null]);
  }

  showJournal() {
    this.show('journal', 'Journal', `${this.done.length} of ${GOALS.length}`, GOALS.map(({ key, tell, most, has, pays }) => {
      const done = this.done.includes(key);
      return el('div.fm-row', {}, img(picture('farmstead', done ? 'iCoin' : 'iPacket')), el('div', {}, el('b', { textContent: tell }), done || most === 1 ? null : el('small', { textContent: `${number(Math.min(most, has(this.counts)))} of ${number(most)}` })), el('div', { textContent: done ? 'Done' : `${pays} coins` }));
    }));
  }

  showMenu() {
    const keys = [['WASD', 'walk'], ['Click / E', 'use what is in your hand'], ['1–0, wheel', 'choose it'], ['I', 'bag and seed book'], ['J', 'journal'], ['F', 'eat what is in your hand'], ['M', 'sound'], ['Esc', 'close']];
    this.show('menu', 'The farm waits', 'It is saved every morning', [
      el('ul.fm-keys', {}, ...keys.map(([key, text]) => el('li', {}, el('kbd', { textContent: key }), text))),
      el('h4', { textContent: 'How the soil works' }),
      el('p', { textContent: 'Every crop takes nitrogen, phosphorus and potassium out of its plot, and they leave with what you sell. What it lacks most is what holds it back. Straw left to dry gives some back; clover and beans bring nitrogen from the air; compost has a little of all; ash has potassium. A bed that only grows one thing is tired in a year.' }),
      el('div.fm-buttons', {}, this.go('Go on', () => this.close(), { big: true }), this.go(this.muted ? 'Sound on' : 'Sound off', () => { this.mute(); this.close(); }, { plain: true })),
    ]);
  }

  eat(k) {
    if (Farm.many[k] > 0 && isCrop(Farm.item[k])) ask(EAT, k);
  }

  // ---- the first screen

  open(fresh) {
    if (fresh || FRESH) {
      this.ready.then(() => this.whenSettled(() => this.begin(0)));
      return;
    }
    const note = saved();
    let who = note?.who ?? 1;
    const bar = el('p', { textContent: 'The valley is growing…' });
    const buttons = el('div.fm-buttons', { hidden: true });
    const people = el('div.fm-who');
    const pick = () => people.replaceChildren(...PEOPLE.map((name, k) => el(`button${k === who ? '.on' : ''}`, { type: 'button', onclick: () => { who = k; pick(); } }, img(picture('people', `${name}_idle_down-0`)), name[0].toUpperCase() + name.slice(1))));
    const start = async () => {
      if (note) await forget();
      this.begin(who);
    };
    let sure = false;
    const fresher = this.go('New farm', (event) => {
      if (note && !sure) {
        sure = true;
        event.target.textContent = 'Start over, and lose the old one?';
        return;
      }
      start();
    }, { big: true, plain: Boolean(note) });
    if (note) buttons.append(this.go('Go on', () => { this.title.node.style.pointerEvents = 'none'; load(this.scene).catch((error) => { console.warn(error); this.say('That farm could not be opened', true); }); }, { big: true }));
    buttons.append(fresher, el('small', { textContent: note ? `${note.when}, ${plural(note.coins, 'coin')}` : 'WASD to walk, click to work. It is saved every morning.' }));
    const node = el('div.fm-title', {}, el('h1', { textContent: 'Good Soil' }), el('p', { textContent: 'A farm where the ground remembers what you grew in it.' }), people, bar, buttons);
    this.root.append(node);
    this.ready.then(pick);
    this.title = {
      node, wait: () => {
        const done = Farm.settled[0];
        bar.textContent = `The valley is growing… ${Math.round(done * 100)} %`;
        if (done < 1 || !this.icons) return;
        bar.hidden = true;
        buttons.hidden = false;
        this.title.wait = null;
      },
    };
  }

  whenSettled(act) {
    const wait = () => (Farm.settled[0] >= 1 ? act() : setTimeout(wait, 50));
    wait();
  }

  begin(who) {
    Farm.who[0] = who;
    for (const [name, many] of [['Strawberry', 6], ['Bean', 6], ['Clover', 4]]) ask(GIVE, seedsOf(FLORA.findIndex((card) => card.name === name)), many, 0, 0);
    this.orders = [newOrder(0, 0)];
    this.enter();
    this.say('The earth by your door is tilled. Your seeds are in your bag');
  }

  enter() {
    this.title?.node.remove();
    this.title = null;
    for (const one of this.always) one.hidden = false;
    this.lens.hidden = this.by.hidden = true;
    Farm.phase[0] = PLAYING;
    this.play('dawn');
  }

  keeps() {
    const { counts, done, crate, orders, names } = this;
    return { counts, done, crate, orders, names };
  }

  goOn(kept) {
    Object.assign(this, kept);
    this.told = Farm.told.load();
    this.ready.then(() => this.enter());
  }
}
