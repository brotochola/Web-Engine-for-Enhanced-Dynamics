// hud.js: what the page draws over the war: the goods, the side bar (the map, what can be built and trained, the sky's powers),
// what is selected, and the screens that stop the game; and, on a canvas over the field, the health bars, the selection's box
// and the marks of the orders. Everything is sized in em and the root's font follows the window, so it fits any screen.

import { el } from '../survivorsScene/hud.js';
import { ROLL } from './aim.js';
import { BaseState } from './base.js';
import { BUILDINGS, POWERS } from './buildings.js';
import { TRAINED } from './commander.js';
import { carries } from './controls.js';
import { Fog, FogPicture, shown } from './fog.js';
import { drawLand } from './map.js';
import { SIDE_NAMES, WORLD_H, WORLD_W } from './params.js';
import { ARMY } from './soldier.js';
import { Unit } from './unit.js';
import { FIRST_BUILDING, FIRST_VEHICLE, GOODS, SOLDIERS } from './units.js';
import { seated } from './vehicle.js';
import { War } from './war.js';

const { Camera, Transform } = WEED;

const IMG = '/demos/warScene/img/';
const BASE_W = 1280;
const BASE_H = 720;
/** Every picture of a cameo strip, in order: what is trained, then what is built, then the powers. */
const CAMEOS = TRAINED.length + BUILDINGS.length + POWERS.length;
const number = (n) => Math.round(n).toLocaleString('en-US');

/** The bar's pages: what each lists. A thing is { train: kind } or { build: b }. */
const PAGES = [
  { key: 'q', name: 'Base', things: BUILDINGS.map((b, k) => ({ build: k, it: b })).filter((t) => !t.it.defence) },
  { key: 'w', name: 'Guns', things: BUILDINGS.map((b, k) => ({ build: k, it: b })).filter((t) => t.it.defence) },
  { key: 'e', name: 'Soldiers', things: TRAINED.map((t, k) => ({ train: k, it: t })).filter((t) => t.train < FIRST_VEHICLE) },
  { key: 'r', name: 'Tanks', things: TRAINED.map((t, k) => ({ train: k, it: t })).filter((t) => t.train >= FIRST_VEHICLE) },
];
export const THING_KEYS = ['z', 'x', 'c', 'v', 'b', 'n', 'm', ',', '.'];

const CSS = `
.rh { --team: #4c86ff; --deep: #16264a; --side: 15.4em; position: fixed; inset: var(--bar, 0px) 0 0 0; z-index: 40; pointer-events: none; user-select: none; -webkit-user-select: none; overflow: hidden;
  font-family: 'Arial Narrow', 'Roboto Condensed', 'Helvetica Neue', Arial, sans-serif; font-weight: 700; color: #e9eef2; text-shadow: 0 .07em 0 #06090d; line-height: 1.15; }
.rh.red { --team: #ff5140; --deep: #4a1614; }
.rh [hidden] { display: none !important; }
.rh canvas.over { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
.rh button { font: inherit; color: inherit; text-shadow: inherit; cursor: pointer; pointer-events: auto; background: linear-gradient(#39424c, #232a32); border: .1em solid #0a0e13; box-shadow: inset 0 .1em 0 #5a6672; border-radius: .2em; padding: .45em .8em; touch-action: manipulation; }
.rh button:hover { filter: brightness(1.2); } .rh button:focus-visible { outline: .12em solid #ffd24a; }
.rh-top { position: absolute; left: .5em; top: .5em; display: flex; gap: .35em; align-items: stretch; font-variant-numeric: tabular-nums; }
.rh-good, .rh-info { display: flex; align-items: center; gap: .3em; background: #141a21e6; border: .1em solid #0a0e13; box-shadow: inset 0 .08em 0 #3c4650; border-radius: .2em; padding: .22em .6em .22em .35em; font-size: 1.12em; min-width: 4.4em; }
.rh-good img { width: 1.35em; height: 1.35em; image-rendering: pixelated; } .rh-good.short { color: #ff8a7a; animation: rh-blink .25s 4 alternate; }
.rh-info { min-width: 0; padding-left: .6em; font-size: 1em; color: #b9c4cd; }
@keyframes rh-blink { to { background: #7a1c14; } }
.rh-side { position: absolute; right: 0; top: 0; bottom: 0; width: var(--side); pointer-events: auto; display: flex; flex-direction: column; background: linear-gradient(90deg, #0a0e13, #20272f .35em, #171d24 60%, #10151a); border-left: .15em solid var(--team); box-sizing: border-box; padding: .5em .5em .5em .6em; gap: .4em; }
.rh-map { position: relative; border: .15em solid #0a0e13; box-shadow: 0 0 0 .08em #46525d; line-height: 0; } .rh-map canvas { width: 100%; image-rendering: pixelated; cursor: crosshair; touch-action: none; }
.rh-power { height: .8em; background: #0a0e13; border-radius: .15em; position: relative; overflow: hidden; } .rh-power i { position: absolute; left: 0; top: 0; bottom: 0; background: linear-gradient(#a8f08a, #3f9a2c); }
.rh-power u { position: absolute; top: 0; bottom: 0; width: .16em; background: #fff; } .rh-power.dark i { background: linear-gradient(#ff9a70, #c2301c); }
.rh-powerline { display: flex; justify-content: space-between; font-size: .86em; color: #aab6c0; margin-bottom: -.15em; } .rh-powerline.dark { color: #ff8a7a; }
.rh-tabs { display: grid; grid-template-columns: repeat(4, 1fr); gap: .2em; } .rh .rh-tabs button { padding: .4em 0 .35em; font-size: .92em; position: relative; }
.rh .rh-tabs button.on { background: linear-gradient(var(--team), var(--deep)); box-shadow: inset 0 .1em 0 #ffffff50; } .rh-tabs u { text-decoration-color: #ffffff80; text-underline-offset: .12em; }
.rh-tabs button.news::after { content: ''; position: absolute; right: .25em; top: .25em; width: .5em; height: .5em; border-radius: 50%; background: #ffd24a; }
.rh-grid { display: grid; grid-template-columns: 1fr 1fr; gap: .28em; align-content: start; grid-auto-rows: calc((var(--side) - 1.6em) * .375); overflow-y: auto; flex: 1; scrollbar-width: thin; }
.rh .rh-thing { position: relative; padding: 0; aspect-ratio: 112 / 84; overflow: hidden; background: #0d1218; border-radius: .15em; }
.rh-thing .pic { position: absolute; inset: 0; background-size: ${CAMEOS * 100}% 100%; }
.rh-thing .name { position: absolute; left: 0; right: 0; bottom: 0; font-size: .78em; background: #06090dc4; padding: .12em .1em .14em; text-align: center; white-space: nowrap; }
.rh-thing .key { position: absolute; right: .25em; top: .15em; font-size: .75em; color: #cdd7df; opacity: .75; } .rh-thing .many { position: absolute; left: .25em; top: .1em; font-size: 1.25em; color: #ffe08a; }
.rh-thing .shade { position: absolute; inset: 0; background: conic-gradient(#0000 var(--done, 100%), #05080cb8 0); } .rh-thing .ready { position: absolute; inset: 32% 0 auto; text-align: center; font-size: 1.25em; color: #a8f08a; animation: rh-ready .5s infinite alternate; }
@keyframes rh-ready { to { color: #fff; } }
.rh .rh-thing.off .pic { filter: grayscale(1) brightness(.45); } .rh .rh-thing.poor .pic { filter: brightness(.6) saturate(.6); } .rh .rh-thing.on { box-shadow: 0 0 0 .15em #ffd24a; }
.rh-sky { display: grid; grid-template-columns: repeat(3, 1fr); gap: .28em; }
.rh-tip { position: absolute; right: calc(var(--side) + .4em); width: 17em; background: #10161cf5; border: .1em solid var(--team); border-radius: .25em; padding: .5em .65em .6em; font-size: 1em; font-weight: 600; } .rh-tip b { font-size: 1.15em; } .rh-tip .cost { display: flex; gap: .7em; margin: .3em 0; font-variant-numeric: tabular-nums; }
.rh-tip .cost span { display: flex; align-items: center; gap: .2em; } .rh-tip .cost img { width: 1.1em; height: 1.1em; image-rendering: pixelated; } .rh-tip .no { color: #ff8a7a; }
.rh-chosen { position: absolute; left: .5em; bottom: .5em; display: flex; gap: .3em; align-items: flex-end; } .rh .rh-chip { position: relative; width: 4.6em; padding: 0; aspect-ratio: 112/84; overflow: hidden; border-radius: .15em; } .rh-chip b { position: absolute; right: .2em; bottom: .05em; font-size: 1.2em; }
.rh-chip i { position: absolute; left: 0; bottom: 0; height: .22em; background: #7dff6a; }
.rh-orders { display: grid; grid-template-columns: repeat(4, auto); gap: .2em; } .rh .rh-orders button { font-size: .92em; padding: .4em .6em; } .rh .rh-orders button.on { background: linear-gradient(#d8621c, #7a2f08); }
.rh-groups { position: absolute; left: 50%; top: .5em; transform: translateX(-50%); display: flex; gap: .2em; } .rh .rh-groups button { padding: .2em .5em; font-size: .92em; } .rh-groups small { display: block; color: #aab6c0; font-size: .8em; }

.rh-goals { position: absolute; left: .5em; top: 3.1em; max-width: 22em; background: #10161cd9; border-left: .22em solid #ffd24a; border-radius: .15em; padding: .45em .8em .5em .65em; font-size: 1.02em; display: grid; gap: .32em; }
.rh-goals b { color: #ffd24a; font-size: .84em; letter-spacing: .02em; } .rh-goals div { display: grid; grid-template-columns: 1.15em 1fr; font-weight: 600; } .rh-goals div::before { content: ''; width: .5em; height: .5em; margin-top: .3em; border: .1em solid #ffd24a; border-radius: .1em; box-sizing: content-box; }
.rh-goals .done { color: #92a19a; } .rh-goals .done::before { background: #7dff6a; border-color: #7dff6a; } .rh-goals .keeps::before { border-color: #92a19a; border-radius: 50%; } .rh-goals em { font-style: normal; font-weight: 700; color: #ffd24a; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rh-goals.new { animation: rh-new .9s; } @keyframes rh-new { from { background: #8a5a10; transform: translateX(-1.5em); } }
.rh button[data-point] { z-index: 2; animation: rh-point .7s infinite alternate; } @keyframes rh-point { from { box-shadow: 0 0 0 .1em #ffd24a; } to { box-shadow: 0 0 0 .22em #ffd24a, 0 0 1.4em .3em #ffd24ab0; } }
.rh-say { position: absolute; left: calc(50% - var(--side) / 2.8); transform: translateX(-50%); top: 19%; max-width: 22em; text-align: center; font-size: 1.4em; opacity: 0; transition: opacity .3s; background: #0a0e13b8; border-radius: .2em; padding: .3em .8em .36em; } .rh-say.bad { color: #ff9a8a; }
.rh-ghost { position: absolute; left: 0; top: 0; opacity: .72; } .rh-ghost.bad { opacity: .45; filter: grayscale(1) sepia(1) hue-rotate(-50deg) saturate(4); }
.rh-screen { position: absolute; inset: 0; pointer-events: auto; display: flex; flex-direction: column; align-items: center; justify-content: safe center; gap: .9em; padding: 1.4em; box-sizing: border-box; background: #080c12cc; overflow: auto; }
.rh-screen.splash { background: #14100c url(${IMG}splash.webp) 50% 0 / cover no-repeat; justify-content: flex-end; } .rh-screen.splash::before { content: ''; position: absolute; inset: 52% 0 0; background: linear-gradient(#0b0a0800, #0b0a08ee 55%); pointer-events: none; }
.rh-screen.splash > * { position: relative; } .rh-screen.splash h1 { position: absolute; left: -99em; } .rh-screen h2 { margin: 0; font-size: 2.4em; } .rh-screen p { margin: 0; font-size: 1.06em; font-weight: 600; text-align: center; max-width: 50em; color: #d7dde2; }
.rh-row { display: flex; gap: .6em; flex-wrap: wrap; justify-content: center; align-items: stretch; } .rh-row small { display: block; font-size: .66em; font-weight: 600; opacity: .85; }
.rh .rh-go { font-size: 1.35em; padding: .5em 1.2em; background: linear-gradient(#e0702a, #8a3208); box-shadow: inset 0 .08em 0 #ffb47a; } .rh .rh-pick.on { background: linear-gradient(var(--team), var(--deep)); } .rh .rh-pick.blue.on { --team: #4c86ff; --deep: #16264a; } .rh .rh-pick.red.on { --team: #ff5140; --deep: #4a1614; }

.rh-missions { display: grid; gap: .35em; width: min(34em, 94%); } .rh .rh-mission { display: grid; grid-template-columns: 1.5em 1fr auto; gap: .7em; align-items: center; text-align: left; padding: .42em .9em; } .rh-mission b { font-size: 1.5em; color: #ffd24a; text-align: center; } .rh-mission span { font-size: 1.12em; } .rh-mission small { display: block; font-size: .8em; font-weight: 600; color: #b9c4cd; } .rh-mission i { font-style: normal; color: #a8f08a; font-variant-numeric: tabular-nums; } .rh .rh-mission:disabled { filter: brightness(.6) saturate(.3); cursor: default; }
.rh-lines { display: grid; gap: .45em; } .rh-line { display: grid; grid-template-columns: 9em auto; gap: .9em; align-items: center; font-size: 1.05em; } .rh-line > span { text-align: right; color: #d7dde2; } .rh-line .rh-row { justify-content: flex-start; flex-wrap: nowrap; } .rh-time { color: #ffd24a !important; font-size: 1.3em !important; }
.rh-table { display: grid; grid-template-columns: auto auto auto; gap: .25em 1.8em; font-size: 1.15em; font-variant-numeric: tabular-nums; } .rh-table span:not(:nth-child(3n+1)) { text-align: right; }
.rh-keys { display: grid; grid-template-columns: auto auto; gap: .2em 1.2em; font-size: 1em; font-weight: 600; text-align: left; } .rh-keys b { color: #ffd24a; text-align: right; }
@media (pointer: coarse) { .rh-thing .key, .rh-orders small { display: none; } }
@media (max-aspect-ratio: 4/5) { .rh { --side: 12em; } .rh-top { flex-wrap: wrap; max-width: calc(100% - var(--side) - 1em); } .rh .rh-tabs button { font-size: .74em; } .rh-groups { top: 3.4em; } .rh-goals { max-width: 15em; top: 5.4em; } }
`;

const goodPicture = (good) => `${IMG}good_${GOODS[good]}.png`;

/** Gold stripes: one that has fought a lot. */
function chevrons(context, x, y, rank, size) {
  for (let k = 0; k < rank; k++) {
    const up = y - k * 4 * size;
    for (const [color, wide] of [['#05080c', 4 * size], ['#ffd24a', 2 * size]]) {
      context.strokeStyle = color;
      context.lineWidth = wide;
      context.beginPath();
      context.moveTo(x - 4 * size, up);
      context.lineTo(x, up - 3.5 * size);
      context.lineTo(x + 4 * size, up);
      context.stroke();
    }
  }
}

export class Hud {
  /** `act`: what its buttons do (warScene.js). */
  constructor(act) {
    this.act = act;
    this.side = 0;
    this.page = 0;
    this.root = el('div', 'rh');
    this.root.append(el('style', '', CSS));
    this.over = el('canvas', 'over');
    this.ghost = el('img', 'rh-ghost');
    // The goods and the clock.
    this.top = el('div', 'rh-top');
    this.goods = GOODS.map((name, good) => {
      const box = el('div', 'rh-good', `<img src="${goodPicture(good)}" alt="${name}"><span>0</span>`);
      box.title = name;
      this.top.append(box);
      return box;
    });
    this.info = el('div', 'rh-info');
    this.pause = el('button', '', 'Menu');
    this.pause.addEventListener('click', act.pause);
    this.speed = el('button', '', '1x');
    this.speed.title = 'How fast it goes (+ and -)';
    this.speed.addEventListener('click', act.speed);
    this.top.append(this.info, this.speed, this.pause);
    // The side bar.
    this.bar = el('div', 'rh-side');
    const map = el('div', 'rh-map');
    this.map = el('canvas');
    this.map.width = 200;
    this.map.height = Math.round((200 * WORLD_H) / WORLD_W);
    map.append(this.map);
    this.powerLine = el('div', 'rh-powerline', '<span>Power</span><span></span>');
    this.power = el('div', 'rh-power', '<i></i><u></u>');
    this.tabs = el('div', 'rh-tabs');
    this.tabButtons = PAGES.map((page, k) => {
      const button = el('button', '', `${page.name}`);
      button.title = `${page.name} (${page.key.toUpperCase()})`;
      button.addEventListener('click', () => this.open(k));
      this.tabs.append(button);
      return button;
    });
    this.grid = el('div', 'rh-grid');
    this.sky = el('div', 'rh-sky');
    this.bar.append(map, this.powerLine, this.power, this.tabs, this.grid, this.sky);
    this.things = PAGES.map((page) => page.things.map((thing, k) => this.makeThing(thing, THING_KEYS[k])));
    this.skies = POWERS.map((power, k) => this.makeThing({ sky: k, it: power }, ''));
    this.sky.append(...this.skies.map((t) => t.button));
    this.tip = el('div', 'rh-tip');
    this.chosen = el('div', 'rh-chosen');
    this.orders = el('div', 'rh-orders');
    this.orderButtons = [['hunt', 'Attack', 'A'], ['stop', 'Stop', 'S'], ['hold', 'Hold', 'H'], ['open', 'Unload', 'U']].map(([key, name, letter]) => {
      const button = el('button', '', `${name} <small>${letter}</small>`);
      button.addEventListener('click', () => act.order(key));
      this.orders.append(button);
      return button;
    });
    this.chips = el('div', 'rh-chosen');
    this.chips.style.position = 'static';
    this.chosen.append(this.chips, this.orders);
    this.groups = el('div', 'rh-groups');
    this.goalBox = el('div', 'rh-goals');
    this.sayBox = el('div', 'rh-say');
    this.screen = el('div', 'rh-screen');
    this.root.append(this.over, this.ghost, this.top, this.groups, this.goalBox, this.sayBox, this.chosen, this.bar, this.tip, this.screen);
    this.screen.hidden = this.tip.hidden = this.ghost.hidden = this.goalBox.hidden = true;
    /** No base to show in the bar: a battle, or a mission without one. */
    this.bare = false;
    this.places = [];
    document.body.append(this.root);
    this.shown = new Map();
    this.marks = [];
    this.pings = [];
    this.fog = new FogPicture();
    this.fogAt = 0;
    this.land = document.createElement('canvas');
    this.land.width = this.map.width;
    this.land.height = this.map.height;
    drawLand(this.land.getContext('2d'), this.map.width / WORLD_W);
    this.listenMap();
    this.fit = () => {
      const scale = Math.max(0.62, Math.min(3, Math.min(innerWidth / BASE_W, innerHeight / BASE_H)));
      this.em = 16 * scale;
      this.root.style.fontSize = `${this.em}px`;
      const dense = Math.min(2, devicePixelRatio || 1);
      this.dense = dense;
      this.over.width = Math.round(innerWidth * dense);
      this.over.height = Math.round(innerHeight * dense);
    };
    addEventListener('resize', this.fit);
    this.fit();
    this.open(0);
    this.run(false);
  }

  destroy() {
    removeEventListener('resize', this.fit);
    clearTimeout(this.sayUntil);
    this.root.remove();
  }

  /** Whose war it is: the bar's colours and pictures. */
  dress(side) {
    this.side = side;
    this.root.classList.toggle('red', side === 1);
    for (const { pic } of [...this.things.flat(), ...this.skies]) pic.style.backgroundImage = `url(${IMG}cameos_${SIDE_NAMES[side]}.webp)`;
    this.shown.clear();
  }

  run(on, bare = false) {
    this.bare = bare;
    for (const part of [this.top, this.bar, this.chosen, this.groups]) part.hidden = !on;
    if (!on) this.ghost.hidden = this.tip.hidden = true;
    this.goalBox.hidden = true;
    this.places = [];
    this.point(null);
    for (const part of [...this.goods, this.powerLine, this.power, this.tabs, this.grid, this.sky]) part.hidden = bare;
    this.bar.style.bottom = bare ? 'auto' : '0';
  }

  /** A mission's goals (missions.js Mission.list), and where they are. */
  showGoals(name, goals, places) {
    this.places = places;
    this.goalBox.hidden = false;
    const texts = goals.map((goal) => goal.text).join('|');
    this.set('goals', `${texts}|${goals.map((goal) => `${goal.count}${goal.done}`).join('|')}`, () => {
      this.goalBox.replaceChildren(el('b', '', name), ...goals.map((goal) => el('div', `${goal.keeps ? 'keeps' : goal.done ? 'done' : ''}`, `<span>${goal.text}${goal.count ? ` <em>${goal.count}</em>` : ''}</span>`)));
    });
    this.set('goalTexts', texts, () => {
      this.goalBox.classList.remove('new');
      void this.goalBox.offsetWidth;
      this.goalBox.classList.add('new');
    });
  }

  /** Shows where to click: `thing` { build } or { train } of the bar, or its page while another is open; null for nowhere. */
  point(thing) {
    let to = null;
    if (thing) {
      const page = PAGES.findIndex((p) => p.things.some((t) => t.build === thing.build && t.train === thing.train));
      to = page === this.page ? this.things[page].find((t) => t.thing.build === thing.build && t.thing.train === thing.train).button : this.tabButtons[page];
    }
    if (to === this.pointed) return;
    this.pointed?.removeAttribute('data-point');
    to?.setAttribute('data-point', '');
    this.pointed = to;
  }

  set(key, value, write) {
    if (this.shown.get(key) === value) return;
    this.shown.set(key, value);
    write(value);
  }

  // ---- the things ----

  makeThing(thing, key) {
    const { it } = thing;
    const button = el('button', 'rh-thing', `<div class="pic"></div><div class="shade"></div><span class="many"></span><span class="key">${key.toUpperCase()}</span><span class="ready" hidden>READY</span><span class="name">${it.name}${it.squad > 1 ? ` ×${it.squad}` : ''}</span>`);
    const picture = thing.sky !== undefined ? TRAINED.length + BUILDINGS.length + thing.sky : thing.train ?? TRAINED.length + thing.build;
    const pic = button.querySelector('.pic');
    pic.style.backgroundPosition = `${(picture / (CAMEOS - 1)) * 100}% 0`;
    button.addEventListener('click', (event) => this.act.thing(thing, false, event.shiftKey));
    button.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.act.thing(thing, true, event.shiftKey);
    });
    button.addEventListener('pointerenter', (event) => event.pointerType === 'mouse' && this.explain(thing, button));
    button.addEventListener('pointerleave', () => { this.tip.hidden = true; });
    return { thing, button, pic, shade: button.querySelector('.shade'), many: button.querySelector('.many'), ready: button.querySelector('.ready') };
  }

  open(k) {
    this.page = k;
    this.tabButtons.forEach((button, n) => button.classList.toggle('on', n === k));
    this.tabButtons[k].classList.remove('news');
    this.grid.replaceChildren(...this.things[k].map((t) => t.button));
    this.tip.hidden = true;
  }

  /** The thing of the open page behind key `key`. */
  thingAt(key) {
    return this.things[this.page][THING_KEYS.indexOf(key)]?.thing;
  }

  explain(thing, button) {
    const { head } = this.act;
    const { it } = thing;
    const cost = it.cost?.map((n, good) => (n > 0 ? `<span class="${head().stock(good) < n ? 'no' : ''}"><img src="${goodPicture(good)}" alt="">${n}</span>` : '')).join('') ?? '';
    const lacks = head().lacks(thing.train !== undefined ? [it.line, it.needs] : it.needs);
    const power = it.power ? `<div>Power ${it.power > 0 ? '+' : ''}${it.power}</div>` : '';
    this.tip.innerHTML = `<b>${it.name}</b><div>${it.about}</div><div class="cost">${cost}<span>${it.train ?? it.build ?? it.load} s</span></div>${power}${lacks.length > 0 ? `<div class="no">Needs: ${[...new Set(lacks)].join(', ')}</div>` : ''}`;
    this.tip.hidden = false;
    const at = button.getBoundingClientRect();
    this.tip.style.top = `${Math.min(at.top - (this.topPx ?? 0), innerHeight - this.tip.offsetHeight - 12 - (this.topPx ?? 0))}px`;
  }

  /** Every frame: the numbers and the bar. */
  update(head, holding, speed) {
    const battle = War.battle[0] === 1;
    const side = head.side;
    const men = ARMY[side].activeCount;
    let steel = 0;
    for (const i of ROLL.vehicles.getAllActive()) if (Unit.side[i] === side) steel++;
    this.set('info', battle
      ? `${number(men)} men, ${steel} ${steel === 1 ? 'tank' : 'tanks'} <span style="color:#ff9a8a">against ${number(ARMY[1 - side].activeCount)}, ${ROLL.vehicles.activeCount - steel}</span>`
      : `${number(men)} men, ${steel} ${steel === 1 ? 'tank' : 'tanks'}`, (v) => { this.info.innerHTML = v; });
    this.set('speed', speed, (v) => { this.speed.textContent = `${v}x`; });
    const bar = document.querySelector('.debug-ui-header')?.offsetHeight ?? 0;
    this.set('bar', bar, (v) => this.root.style.setProperty('--bar', `${v}px`));
    this.topPx = bar;
    if (this.bare) return;
    for (let good = 0; good < GOODS.length; good++) this.set(`good${good}`, head.stock(good), (v) => { this.goods[good].lastChild.textContent = number(v); });
    const made = War.power[side * 2];
    const taken = War.power[side * 2 + 1];
    this.set('power', `${made}|${taken}`, () => {
      const most = Math.max(made, taken, 1) * 1.1;
      this.power.firstChild.style.width = `${(made / most) * 100}%`;
      this.power.lastChild.style.left = `${(taken / most) * 100}%`;
      const dark = made < taken;
      this.power.classList.toggle('dark', dark);
      this.powerLine.classList.toggle('dark', dark);
      this.powerLine.lastChild.textContent = dark ? `${taken} of ${made}: everything is slow` : `${taken} of ${made}`;
    });
    for (const t of this.things[this.page]) this.showThing(t, head, holding);
    this.skies.forEach((t, k) => {
      const left = head.loads[k];
      const off = left === Infinity;
      const done = off ? 1 : 1 - left / (POWERS[k].load * 1000);
      this.set(`sky${k}`, `${off}|${Math.floor(done * 200)}|${holding?.power === k}`, () => {
        t.button.className = `rh-thing${off ? ' off' : ''}${holding?.power === k ? ' on' : ''}`;
        t.shade.style.setProperty('--done', `${done * 100}%`);
        t.ready.hidden = off || left > 0;
      });
    });
  }

  showThing(t, head, holding) {
    const { train, build, it } = t.thing;
    let done = 1;
    let many = 0;
    let ready = false;
    let on = false;
    let off = false;
    let waits = false;
    if (train !== undefined) {
      many = head.queued(train);
      done = many > 0 ? head.progress(train) : 1;
      off = head.lacks([it.line, it.needs]).length > 0;
    } else {
      const { site } = head;
      off = head.lacks(it.needs).length > 0;
      if (site?.b === build) {
        done = 1 - Math.max(0, site.leftMs) / (it.build * 1000);
        ready = site.ready;
        on = holding?.build === build;
      } else if (site) waits = true;
    }
    const poor = !off && !ready && !head.canPay(it.cost) && many === 0;
    this.set(`thing${train ?? `b${build}`}`, `${Math.floor(done * 200)}|${many}|${ready}|${on}|${off}|${poor}|${waits}`, () => {
      t.button.className = `rh-thing${off ? ' off' : ''}${poor || waits ? ' poor' : ''}${on ? ' on' : ''}`;
      t.shade.style.setProperty('--done', `${done * 100}%`);
      t.many.textContent = many > 0 ? many : '';
      t.ready.hidden = !ready;
    });
  }

  /** What is short, when something could not be paid. */
  lackOf(head, cost) {
    cost.forEach((n, good) => {
      if (head.stock(good) >= n) return;
      this.goods[good].classList.remove('short');
      void this.goods[good].offsetWidth;
      this.goods[good].classList.add('short');
    });
  }

  /** Something new on a page that is not open. */
  news(k) {
    if (k !== this.page) this.tabButtons[k].classList.add('news');
  }

  // ---- what is selected ----

  showChosen(units, building, mode) {
    this.chosen.hidden = units.length === 0 && building < 0;
    this.orders.hidden = units.length === 0;
    this.orderButtons[0].classList.toggle('on', mode === 'hunt');
    this.orderButtons[3].hidden = !units.some((i) => carries(i) && seated(i) > 0);
    if (this.chosen.hidden) return;
    const counts = new Map();
    const worn = new Map();
    for (const i of building >= 0 ? [building] : units) {
      const kind = Unit.kind[i];
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
      worn.set(kind, (worn.get(kind) ?? 0) + Unit.health[i] / Unit.full[i]);
    }
    const kinds = [...counts.keys()].sort((a, b) => a - b);
    this.set('chosen', kinds.map((k) => `${k}:${counts.get(k)}`).join(), () => {
      this.chips.replaceChildren(...kinds.map((kind) => {
        const chip = el('button', 'rh-chip rh-thing', `<div class="pic"></div><b>${counts.get(kind) > 1 ? number(counts.get(kind)) : ''}</b><i></i>`);
        const pic = chip.firstChild;
        pic.style.backgroundImage = `url(${IMG}cameos_${SIDE_NAMES[this.side]}.webp)`;
        pic.style.backgroundPosition = `${(kind / (CAMEOS - 1)) * 100}% 0`;
        chip.title = `${kind < FIRST_BUILDING ? TRAINED[kind].name : BUILDINGS[kind - FIRST_BUILDING].name}: click for these alone, Shift to leave them out`;
        chip.addEventListener('click', (event) => this.act.only(kind, event.shiftKey));
        chip.dataset.kind = kind;
        return chip;
      }));
    });
    for (const chip of this.chips.children) {
      const kind = Number(chip.dataset.kind);
      const share = (worn.get(kind) ?? 0) / Math.max(1, counts.get(kind) ?? 1);
      chip.lastChild.style.width = `${share * 100}%`;
      chip.lastChild.style.background = share > 0.6 ? '#7dff6a' : share > 0.3 ? '#ffd23a' : '#ff4a3a';
    }
  }

  showGroups(groups) {
    this.set('groups', groups.map((g) => g.length).join(), () => {
      this.groups.replaceChildren(...groups.flatMap((group, k) => {
        if (k === 0 || group.length === 0) return [];
        const button = el('button', '', `${k}<small>${number(group.length)}</small>`);
        button.addEventListener('click', () => this.act.group(k));
        return [button];
      }));
    });
  }

  // ---- over the field ----

  /** Px of page a px of world, and where world (x, y) is on the page. */
  place(x, y) {
    const ratio = innerWidth / (Camera.canvasWidth || innerWidth);
    const at = Camera.worldToScreen(x, y);
    return { x: at.x * ratio, y: at.y * ratio, zoom: Camera.zoom * ratio };
  }

  /** A mark where an order went: 'go', 'hunt', 'attack' or 'gather'. */
  mark(x, y, kind) {
    this.marks.push({ x, y, kind, at: performance.now() });
    if (this.marks.length > 12) this.marks.shift();
  }

  /** `scene`: { units, building, box, hover, side } */
  draw({ units, building, box, hover, side, places }) {
    const context = this.over.getContext('2d');
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, this.over.width, this.over.height);
    context.setTransform(this.dense, 0, 0, this.dense, 0, -(this.topPx ?? 0) * this.dense);
    const zoom = this.place(0, 0).zoom;
    const now = performance.now();
    if (Fog.on[0] === 1) {
      if (now - this.fogAt > 33) {
        this.fog.update(now - this.fogAt);
        this.fogAt = now;
      }
      this.fog.draw(context, innerWidth, innerHeight);
    }
    const known = (i) => Unit.side[i] === side || shown(Transform.x[i], Transform.y[i]);
    const bar = (i, wide, up) => {
      const at = this.place(Transform.x[i], Transform.y[i]);
      if (at.x < -60 || at.y < -60 || at.x > innerWidth + 60 || at.y > innerHeight + 160) return;
      const w = wide * zoom;
      const share = Math.max(0, Unit.health[i] / Unit.full[i]);
      const x = Math.round(at.x - w / 2);
      const y = Math.round(at.y - up * zoom);
      const h = Math.max(3, Math.min(6, 4 * zoom));
      context.fillStyle = '#05080cd0';
      context.fillRect(x - 1, y - 1, w + 2, h + 2);
      context.fillStyle = share > 0.6 ? '#6fe85a' : share > 0.3 ? '#ffd23a' : '#ff4a3a';
      context.fillRect(x, y, w * share, h);
      // Its rank, and who is inside.
      const rank = Unit.rank[i];
      if (rank > 0 && zoom > 0.5) chevrons(context, x + w + 6, y + h, rank, Math.min(1.5, Math.max(0.8, zoom)));
      const inside = Unit.kind[i] >= FIRST_VEHICLE && Unit.kind[i] < FIRST_BUILDING ? seated(i) : 0;
      for (let k = 0; k < inside; k++) {
        context.fillStyle = '#05080cd0';
        context.fillRect(x + (k % 12) * 5 - 1, y - 7, 5, 5);
        context.fillStyle = '#7fd0ff';
        context.fillRect(x + (k % 12) * 5, y - 6, 3, 3);
      }
    };
    const barOf = (i) => {
      const kind = Unit.kind[i];
      if (kind >= FIRST_BUILDING) {
        const b = BUILDINGS[kind - FIRST_BUILDING];
        bar(i, Math.max(50, b.wide * 0.8), (b.size[1] - b.rise) * b.scale + 8);
      } else if (kind >= FIRST_VEHICLE) bar(i, 46, 56);
      else bar(i, 16, 36);
    };
    for (const i of ROLL.vehicles.getAllActive()) if (Unit.alive[i] === 1 && (Unit.chosen[i] === 1 || Unit.health[i] < Unit.full[i] || Unit.rank[i] > 0) && known(i)) barOf(i);
    for (const i of ROLL.buildings.getAllActive()) if (Unit.alive[i] === 1 && (i === building || Unit.health[i] < Unit.full[i]) && known(i)) barOf(i);
    if (units.length <= 90) for (const i of units) if (Unit.alive[i] === 1 && Unit.kind[i] < FIRST_VEHICLE) barOf(i);
    if (hover >= 0 && Unit.alive[hover] === 1 && Unit.kind[hover] < FIRST_VEHICLE) barOf(hover);
    if (building >= 0 && Unit.alive[building] === 1) this.drawCorners(context, building, zoom, side);
    context.lineWidth = 2;
    for (let k = this.marks.length - 1; k >= 0; k--) {
      const mark = this.marks[k];
      const age = (now - mark.at) / 520;
      if (age >= 1) {
        this.marks.splice(k, 1);
        continue;
      }
      const at = this.place(mark.x, mark.y);
      const r = (26 - 20 * age) * Math.max(0.7, zoom);
      context.strokeStyle = { go: '#8dff7a', hunt: '#ff9a3a', attack: '#ff4a3a', gather: '#ffe06a' }[mark.kind];
      context.globalAlpha = 1 - age * age;
      context.beginPath();
      context.ellipse(at.x, at.y, r, r * 0.72, 0, 0, 7);
      context.stroke();
      context.beginPath();
      context.ellipse(at.x, at.y, r * 0.4, r * 0.29, 0, 0, 7);
      context.stroke();
      context.globalAlpha = 1;
    }
    for (const at of places) this.drawPlace(context, at, now);
    if (box) {
      const x = Math.min(box.x0, box.x1);
      const y = Math.min(box.y0, box.y1);
      context.fillStyle = '#8dff7a1c';
      context.strokeStyle = '#8dff7a';
      context.lineWidth = 1.5;
      context.fillRect(x, y, Math.abs(box.x1 - box.x0), Math.abs(box.y1 - box.y0));
      context.strokeRect(x, y, Math.abs(box.x1 - box.x0), Math.abs(box.y1 - box.y0));
    }
  }

  /** Where a goal is: an arrow over it, or at the edge of the view towards it. */
  drawPlace(context, { x, y }, now) {
    const at = this.place(x, y);
    const em = this.em;
    const right = innerWidth - (this.bare ? 2 : 17.4) * em;
    const [left, top, bottom] = [2 * em, (this.topPx ?? 0) + 2.6 * em, innerHeight - 2.6 * em];
    const inside = at.x > left && at.x < right && at.y > top && at.y < bottom;
    const swing = Math.sin(now * 0.006);
    let angle = Math.PI / 2;
    let px = at.x;
    let py = at.y - 34 - 6 * swing;
    if (inside) {
      const r = 24 * Math.max(0.6, at.zoom) * (1 + ((now * 0.0011) % 1) * 0.9);
      context.globalAlpha = 1 - ((now * 0.0011) % 1);
      context.strokeStyle = '#ffd24a';
      context.lineWidth = 3;
      context.beginPath();
      context.ellipse(at.x, at.y, r, r * 0.7, 0, 0, 7);
      context.stroke();
      context.globalAlpha = 1;
    } else {
      const cx = (left + right) / 2;
      const cy = (top + bottom) / 2;
      const dx = at.x - cx;
      const dy = at.y - cy;
      const k = Math.min(Math.abs((right - left) / 2 / (dx || 1e-6)), Math.abs((bottom - top) / 2 / (dy || 1e-6)));
      angle = Math.atan2(dy, dx);
      px = cx + dx * k + Math.cos(angle) * 5 * swing;
      py = cy + dy * k + Math.sin(angle) * 5 * swing;
    }
    context.save();
    context.translate(px, py);
    context.rotate(angle);
    context.scale(em / 16, em / 16);
    context.beginPath();
    context.moveTo(15, 0);
    context.lineTo(-7, -13);
    context.lineTo(-2, 0);
    context.lineTo(-7, 13);
    context.closePath();
    context.lineWidth = 5;
    context.strokeStyle = '#05080c';
    context.stroke();
    context.fillStyle = '#ffd24a';
    context.fill();
    context.restore();
  }

  drawCorners(context, i, zoom) {
    const b = BUILDINGS[Unit.kind[i] - FIRST_BUILDING];
    const at = this.place(Transform.x[i], Transform.y[i]);
    const w = b.wide * 0.56 * zoom;
    const h = b.deep * 0.72 * zoom;
    const n = 12;
    context.strokeStyle = '#ffffff';
    context.lineWidth = 2;
    context.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const x = at.x + sx * w;
      const y = at.y + sy * h;
      context.moveTo(x - sx * n, y);
      context.lineTo(x, y);
      context.lineTo(x, y - sy * n);
    }
    context.stroke();
    if (!['hq', 'barracks', 'factory'].includes(b.key)) return;
    const to = this.place(BaseState.rallyX[i], BaseState.rallyY[i]);
    context.setLineDash([7, 6]);
    context.strokeStyle = '#ffffffb0';
    context.beginPath();
    context.moveTo(at.x, at.y + h);
    context.lineTo(to.x, to.y);
    context.stroke();
    context.setLineDash([]);
    context.fillStyle = this.side === 0 ? '#4c86ff' : '#ff5140';
    context.beginPath();
    context.moveTo(to.x, to.y);
    context.lineTo(to.x, to.y - 24);
    context.lineTo(to.x + 16, to.y - 18);
    context.lineTo(to.x, to.y - 12);
    context.fill();
    context.stroke();
  }

  /** The picture of building `b` where it would stand; -1 hides it. */
  showGhost(b, x = 0, y = 0, ok = true) {
    this.ghost.hidden = b < 0;
    if (b < 0) return;
    const it = BUILDINGS[b];
    this.set('ghost', `${b}|${this.side}`, () => { this.ghost.src = `${IMG}${it.key}_${SIDE_NAMES[this.side]}.png`; });
    const at = this.place(x, y);
    const w = it.size[0] * it.scale * at.zoom;
    const h = it.size[1] * it.scale * at.zoom;
    this.ghost.className = `rh-ghost${ok ? '' : ' bad'}`;
    this.ghost.style.width = `${w}px`;
    this.ghost.style.transform = `translate(${at.x - w / 2}px, ${at.y - (this.topPx ?? 0) - h * (1 - it.rise / it.size[1])}px)`;
  }

  // ---- the map ----

  listenMap() {
    const at = (event) => {
      const box = this.map.getBoundingClientRect();
      return { x: ((event.clientX - box.left) / box.width) * WORLD_W, y: ((event.clientY - box.top) / box.height) * WORLD_H };
    };
    let held = false;
    this.map.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      const { x, y } = at(event);
      if (event.button === 2) {
        this.act.mapOrder(x, y);
        return;
      }
      held = this.act.mapClick(x, y);
      this.map.setPointerCapture(event.pointerId);
    });
    this.map.addEventListener('pointermove', (event) => {
      if (!held) return;
      const { x, y } = at(event);
      this.act.mapClick(x, y);
    });
    this.map.addEventListener('pointerup', () => { held = false; });
    this.map.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  ping(x, y) {
    this.pings.push({ x, y, at: performance.now() });
    if (this.pings.length > 5) this.pings.shift();
  }

  /** Draws the map: now and then, not every frame. `sees`: whether the enemy shows on it. */
  drawMap(side) {
    const context = this.map.getContext('2d');
    const scale = this.map.width / WORLD_W;
    context.drawImage(this.land, 0, 0);
    const now = performance.now();
    if (Fog.on[0] === 1) this.fog.drawMap(context, this.map.width, this.map.height);
    const hides = Fog.on[0] === 1;
    for (const of of [1 - side, side]) {
      const hidden = (i) => hides && of !== side && !shown(Transform.x[i], Transform.y[i]);
      context.fillStyle = of === 0 ? '#5aa0ff' : '#ff4a38';
      const men = ARMY[of].getAllActive();
      // A dot for each, or for each few of a great army.
      const step = Math.ceil(men.length / 4000);
      for (let k = 0; k < men.length; k += step) if (Unit.alive[men[k]] === 1 && !hidden(men[k])) context.fillRect((Transform.x[men[k]] * scale) | 0, (Transform.y[men[k]] * scale) | 0, 1, 1);
      for (const i of ROLL.vehicles.getAllActive()) if (Unit.side[i] === of && !hidden(i)) context.fillRect(((Transform.x[i] * scale) | 0) - 1, ((Transform.y[i] * scale) | 0) - 1, 2, 2);
      context.fillStyle = of === 0 ? '#2f6af0' : '#e02a1a';
      for (const i of ROLL.buildings.getAllActive()) {
        if (Unit.side[i] !== of || BaseState.known[i] === 0) continue;
        const b = BUILDINGS[Unit.kind[i] - FIRST_BUILDING];
        const w = Math.max(4, b.wide * scale * 1.1);
        context.fillRect(Transform.x[i] * scale - w / 2, Transform.y[i] * scale - w * 0.35, w, w * 0.7);
      }
    }
    for (const { x, y } of this.places) {
      context.fillStyle = now % 700 < 420 ? '#ffd24a' : '#7a5a10';
      context.beginPath();
      context.arc(x * scale, y * scale, 3, 0, 7);
      context.fill();
    }
    context.strokeStyle = '#ffffff';
    context.lineWidth = 1;
    context.strokeRect(Camera.minX * scale + 0.5, Camera.minY * scale + 0.5, (Camera.maxX - Camera.minX) * scale, (Camera.maxY - Camera.minY) * scale);
    for (let k = this.pings.length - 1; k >= 0; k--) {
      const ping = this.pings[k];
      const age = (now - ping.at) / 2600;
      if (age >= 1) {
        this.pings.splice(k, 1);
        continue;
      }
      context.strokeStyle = `rgba(255, 220, 60, ${1 - age})`;
      context.beginPath();
      context.arc(ping.x * scale, ping.y * scale, 3 + ((age * 5) % 1) * 12, 0, 7);
      context.stroke();
    }
  }

  // ---- words ----

  say(text, bad = false, ms = 2200) {
    this.sayBox.textContent = text;
    this.sayBox.classList.toggle('bad', bad);
    this.sayBox.style.opacity = 1;
    clearTimeout(this.sayUntil);
    this.sayUntil = setTimeout(() => { this.sayBox.style.opacity = 0; }, ms);
  }

  openScreen(parts, splash = false) {
    this.screen.classList.toggle('splash', splash);
    this.screen.replaceChildren(...parts);
    this.screen.hidden = false;
  }

  closeScreen() {
    this.screen.hidden = true;
    this.screen.replaceChildren();
  }

  get open_() {
    return !this.screen.hidden;
  }
}
export { PAGES, SOLDIERS };
