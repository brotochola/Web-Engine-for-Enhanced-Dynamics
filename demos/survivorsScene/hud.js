// hud.js: what the page draws over the game: the run's numbers, and the screens that stop it (the start, a level up, the
// pause, the end). The numbers are read from Run each frame; the screens work while the engine is stopped, so they live
// on the page alone. Everything is sized in em and the root's font follows the window, so it fits any screen.

import { SLOTS, SPECIALS, UPGRADES, WEAPONS, priceOf } from './catalog.js';
import { clockText } from './waves.js';

const { Camera } = WEED;

const ICONS = '/demos/survivorsScene/img/icons.png';
const SPLASH = '/demos/survivorsScene/img/splash.webp';
const ICON_COUNT = WEAPONS.length + UPGRADES.length + SPECIALS.length;
const BASE_W = 1280;
const BASE_H = 720;

const CSS = `
.cc { position: fixed; inset: var(--bar, 0px) 0 0 0; z-index: 40; pointer-events: none; user-select: none; -webkit-user-select: none;
  font-family: 'Arial Narrow', 'Roboto Condensed', 'Helvetica Neue', Arial, sans-serif; font-weight: 700; color: #fff6dc;
  text-shadow: 0 .08em 0 #0b1016, 0 0 .3em #0b1016; line-height: 1.15; }
.cc [hidden] { display: none !important; }
.cc-xp { position: absolute; left: 0; right: 0; top: 0; height: 1.15em; background: #0d1420cc; border-bottom: .12em solid #0b1016; }
.cc-xp i { display: block; height: 100%; width: 0; background: linear-gradient(#8fd0ff, #3a8fe8 55%, #2467b8); }
.cc-xp b { position: absolute; right: .5em; top: 0; font-size: .85em; line-height: 1.3; letter-spacing: .04em; }
.cc-clock { position: absolute; top: .72em; left: 50%; transform: translateX(-50%); font-size: 2em; font-variant-numeric: tabular-nums; text-align: center; }
.cc-clock small { display: block; font-size: .42em; opacity: .85; font-weight: 600; }
.cc-slots { position: absolute; top: 1.6em; left: .6em; display: grid; gap: .3em; }
.cc-row { display: flex; gap: .3em; }
.cc-slot { width: 2.3em; height: 2.3em; background: #101a28b8; border: .1em solid #3b4a60; border-radius: .25em; position: relative; }
.cc-slot.hand { border-color: #f2c14e; }
.cc-slot.evolved { background: #5a2f7ac8; border-color: #e0a0ff; }
.cc-slot em { position: absolute; right: .1em; bottom: -.1em; font-size: .72em; font-style: normal; }
.cc-icon { display: block; width: 100%; height: 100%; image-rendering: pixelated; background: url(${ICONS}) 0 0 / ${ICON_COUNT * 100}% 100% no-repeat; }
.cc-count { position: absolute; top: 1.6em; right: .7em; text-align: right; font-size: 1.1em; font-variant-numeric: tabular-nums; }
.cc-count span { display: block; } .cc-count .money { color: #a8f08a; }
.cc-life { position: absolute; width: 3.4em; height: .42em; margin-left: -1.7em; background: #1a0c0c; border: .1em solid #0b1016; border-radius: .1em; }
.cc-life i { display: block; height: 100%; background: #e2383a; }
.cc-say { position: absolute; left: 0; right: 0; top: 24%; text-align: center; font-size: 1.7em; opacity: 0; transition: opacity .35s; }
.cc-shop { position: absolute; left: 50%; bottom: .7em; transform: translateX(-50%); display: flex; gap: .4em; }
.cc .cc-buy { position: relative; width: 4.3em; padding: .25em .2em .3em; display: grid; justify-items: center; gap: .1em; background: #101a28d0; border-color: #3b4a60; }
.cc .cc-buy.on { border-color: #f2c14e; background: #2d2a18e0; } .cc .cc-buy.poor { opacity: .55; } .cc .cc-buy.loaded { border-color: #a8f08a; }
.cc-buy .pic { width: 2.3em; height: 2.3em; } .cc-buy b { position: absolute; left: .3em; top: .1em; font-size: .85em; }
.cc-buy span { font-size: .95em; font-variant-numeric: tabular-nums; color: #a8f08a; } .cc-buy.loaded span { color: #fff6dc; }
.cc-name { position: absolute; left: 0; right: 0; bottom: 5.3em; text-align: center; font-size: .95em; opacity: .9; }
.cc-stop { position: absolute; right: .7em; bottom: 3.4em; pointer-events: auto; }
.cc-screen { position: absolute; inset: 0; pointer-events: auto; display: flex; flex-direction: column; align-items: center; justify-content: safe center;
  gap: 1em; padding: 1.4em; box-sizing: border-box; background: #0b1220b8; overflow: auto; cursor: default; }
.cc-screen.splash { background: #0b1220 url(${SPLASH}) 50% 0 / cover no-repeat; justify-content: flex-end; gap: .7em; }
.cc-screen.splash::before { content: ''; position: absolute; inset: 45% 0 0; background: linear-gradient(#0b122000, #0b1220e8 55%); pointer-events: none; }
.cc-screen.splash > * { position: relative; }
.cc-screen.splash h1 { position: absolute; left: -99em; }
.cc-screen h1 { margin: 0; font: 900 4.6em/0.95 Impact, 'Arial Narrow', sans-serif; letter-spacing: .02em; color: #f2c14e; text-shadow: 0 .06em 0 #7a3f10, 0 .1em 0 #0b1016; text-align: center; }
.cc-screen h2 { margin: 0; font-size: 2em; color: #f2c14e; text-align: center; }
.cc-screen p { margin: 0; font-size: 1.12em; font-weight: 600; text-align: center; max-width: 40em; }
.cc-cards { display: flex; flex-wrap: wrap; justify-content: center; gap: .8em; }
.cc button { font: inherit; color: inherit; text-shadow: inherit; cursor: pointer; pointer-events: auto; background: #1b2a40; border: .14em solid #46597a; border-radius: .4em; padding: .5em 1em; }
.cc button:hover, .cc button:focus-visible { background: #2a4062; border-color: #f2c14e; outline: none; }
.cc button:disabled { opacity: .45; cursor: default; background: #1b2a40; border-color: #46597a; }
.cc .cc-card { width: 13.5em; padding: .8em .8em .9em; display: grid; justify-items: center; align-content: start; gap: .35em; }
.cc-card .pic { width: 4.2em; height: 4.2em; background: #3a4c68; border-radius: .3em; }
.cc-card.evolve { background: #45245f; border-color: #e0a0ff; }
.cc-card strong { font-size: 1.25em; } .cc-card small { color: #f2c14e; font-size: .92em; } .cc-card span.about { font-weight: 600; font-size: 1em; }
.cc-first .cc-card { width: 9.6em; } .cc-first .pic { width: 3.2em; height: 3.2em; }
.cc-table { display: grid; grid-template-columns: auto auto; gap: .2em 1.6em; font-size: 1.2em; } .cc-table b { text-align: right; font-variant-numeric: tabular-nums; }
/* Upright, the picture whole, across the top. */
@media (max-aspect-ratio: 4/3) { .cc-screen.splash { background-size: 100% auto; } .cc-screen.splash::before { display: none; } }
@media (max-aspect-ratio: 4/5) { .cc-first .cc-card { width: 8.4em; } }
`;

export const el = (tag, className = '', html = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html) node.innerHTML = html;
  return node;
};

/** An icon's markup: the weapons' in the sheet first, then the upgrades', then the specials'. */
function icon(kind, k) {
  const at = kind === 'special' ? WEAPONS.length + UPGRADES.length + k : kind === 'upgrade' ? WEAPONS.length + k : k;
  return `<i class="cc-icon" style="background-position:${(at / (ICON_COUNT - 1)) * 100}% 0"></i>`;
}

const PIC = { heal: '🥪', money: '💵' };
const picture = (card) => (PIC[card.kind] ? `<span style="font-size:2.9em;line-height:1.4">${PIC[card.kind]}</span>` : icon(card.kind, card.k));

export class Hud {
  constructor() {
    this.root = el('div', 'cc');
    this.root.append(el('style', '', CSS));
    this.xp = el('div', 'cc-xp', '<i></i><b></b>');
    this.clock = el('div', 'cc-clock', '<span></span><small></small>');
    this.slots = el('div', 'cc-slots');
    this.count = el('div', 'cc-count', '<span class="kills"></span><span class="money"></span>');
    this.life = el('div', 'cc-life', '<i></i>');
    this.say = el('div', 'cc-say');
    this.stop = el('button', 'cc-stop', 'II');
    this.stop.setAttribute('aria-label', 'Pause');
    this.screen = el('div', 'cc-screen');
    this.screen.hidden = true;
    this.shop = el('div', 'cc-shop');
    this.named = el('div', 'cc-name');
    this.onSpecial = null;
    this.buys = SPECIALS.map((special, k) => {
      const button = el('button', 'cc-buy', `<b>${k + 1}</b><div class="pic">${icon('special', k)}</div><span></span>`);
      button.title = `${special.name}: ${special.about}`;
      // A mouse chooses here and fires on the field; a finger does both.
      button.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        this.onSpecial?.(k, event.pointerType === 'touch');
      });
      this.shop.append(button);
      return button;
    });
    this.root.append(this.xp, this.clock, this.slots, this.count, this.life, this.say, this.shop, this.named, this.stop, this.screen);
    document.body.append(this.root);
    this.shown = new Map();
    this.keys = null;
    this.onKey = (event) => this.key(event);
    this.fit = () => {
      const scale = Math.max(0.62, Math.min(3, Math.min(innerWidth / BASE_W, innerHeight / BASE_H)));
      // Upright, a phone's width is what is short: a little bigger than its share, or nothing could be read.
      this.root.style.fontSize = `${16 * (innerWidth < innerHeight ? Math.max(scale, innerWidth / 620) : scale)}px`;
    };
    addEventListener('resize', this.fit);
    addEventListener('keydown', this.onKey, true);
    this.fit();
    this.run(false);
  }

  destroy() {
    removeEventListener('resize', this.fit);
    removeEventListener('keydown', this.onKey, true);
    clearTimeout(this.sayUntil);
    this.root.remove();
  }

  /** Shows or hides the run's numbers. */
  run(on) {
    for (const part of [this.xp, this.clock, this.slots, this.count, this.life, this.shop, this.named, this.stop]) part.hidden = !on;
  }

  /** Writes `value` only when it changed (a page that lays out nothing new costs nothing). */
  set(key, value, write) {
    if (this.shown.get(key) === value) return;
    this.shown.set(key, value);
    write(value);
  }

  /** The numbers, each frame. `x`, `y`: the hero's feet in the world. */
  update(run, x, y, copsUp) {
    this.set('xp', Math.round((run.xp[0] / Math.max(1, run.xpNeeded[0])) * 400) / 4, (v) => { this.xp.firstChild.style.width = `${v}%`; });
    this.set('level', run.level[0], (v) => { this.xp.lastChild.textContent = `LV ${v}`; });
    this.set('clock', clockText(run.timeMs[0] / 1000), (v) => { this.clock.firstChild.textContent = v; });
    this.set('cops', copsUp, (v) => { this.clock.lastChild.textContent = `${v.toLocaleString('en-US')} cops`; });
    this.set('kills', run.kills.load(), (v) => { this.count.children[0].textContent = `${v.toLocaleString('en-US')} down`; });
    this.set('money', run.money.load(), (v) => { this.count.children[1].textContent = `$${v.toLocaleString('en-US')}`; });
    this.set('life', Math.round((run.health[0] / Math.max(1, run.maxHealth[0])) * 100), (v) => { this.life.firstChild.style.width = `${v}%`; });
    this.set('slots', `${run.weapons.join()}|${run.upgrades.join()}|${run.inHand[0]}`, () => this.showSlots(run));
    this.showShop(run);
    // Under the debug bar, where the page has one.
    const bar = document.querySelector('.debug-ui-header')?.offsetHeight ?? 0;
    this.set('bar', bar, (v) => this.root.style.setProperty('--bar', `${v}px`));
    const ratio = innerWidth / (Camera.canvasWidth || innerWidth);
    const at = Camera.worldToScreen(x, y);
    this.life.style.transform = `translate(${Math.round(at.x * ratio)}px, ${Math.round(at.y * ratio + 5 - bar)}px)`;
  }

  /** The specials: what a load costs, or how much is left of it. */
  showShop(run) {
    const money = run.money.load();
    SPECIALS.forEach((special, k) => {
      const price = priceOf(k, run.bought[k]);
      const loaded = run.ammo[k] > 0;
      const look = `cc-buy${k === run.special[0] ? ' on' : ''}${loaded ? ' loaded' : money < price ? ' poor' : ''}`;
      this.set(`buy${k}`, look, (v) => { this.buys[k].className = v; });
      this.set(`cost${k}`, loaded ? `x${run.ammo[k]}` : `$${price}`, (v) => { this.buys[k].lastChild.textContent = v; });
    });
    const { name, about } = SPECIALS[run.special[0]];
    this.set('named', `${name}: ${about.toLowerCase()}`, (v) => { this.named.textContent = v; });
    this.set('broke', run.broke.load(), (v) => { if (v > 0) this.tell('Not enough money for that one.'); });
  }

  showSlots(run) {
    const row = (list, kind, most, name) => {
      const has = [];
      for (let k = 0; k < list.length; k++) if (list[k] > 0) has.push(k);
      const cells = has.map((k) => {
        const evolved = kind === 'weapon' && list[k] > most;
        const cell = `cc-slot${kind === 'weapon' && k === run.inHand[0] ? ' hand' : ''}${evolved ? ' evolved' : ''}`;
        return `<div class="${cell}" title="${name(k)}">${icon(kind, k)}<em>${evolved ? '★' : list[k]}</em></div>`;
      });
      while (cells.length < SLOTS) cells.push('<div class="cc-slot" style="opacity:.45"></div>');
      return `<div class="cc-row">${cells.join('')}</div>`;
    };
    this.slots.innerHTML = row(run.weapons, 'weapon', 8, (k) => WEAPONS[k].name) + row(run.upgrades, 'upgrade', 9, (k) => UPGRADES[k].name);
  }

  /** A line in the middle of the screen for a moment. */
  tell(text) {
    this.say.textContent = text;
    this.say.style.opacity = 1;
    clearTimeout(this.sayUntil);
    this.sayUntil = setTimeout(() => { this.say.style.opacity = 0; }, 2600);
  }

  key(event) {
    const act = this.keys?.[event.key.toLowerCase()];
    if (!act || event.repeat) return;
    event.preventDefault();
    act();
  }

  /** Puts a screen up: `parts` (nodes), and `keys`, what each key does while it is up. `splash`: over the game's picture. */
  open(parts, keys = {}, splash = false) {
    this.screen.classList.toggle('splash', splash);
    this.screen.replaceChildren(...parts);
    this.screen.hidden = false;
    this.keys = keys;
  }

  close(keys = null) {
    this.screen.hidden = true;
    this.screen.replaceChildren();
    this.keys = keys;
  }

  /** A row of cards; `pick(index)` on a click, and the keys 1, 2, 3… Returns { node, keys }. */
  cards(cards, texts, pick, className = '') {
    const node = el('div', `cc-cards ${className}`);
    const keys = {};
    cards.forEach((card, n) => {
      const { title, tag, about } = texts[n];
      const button = el('button', `cc-card${card.kind === 'evolve' ? ' evolve' : ''}`,
        `<div class="pic">${picture(card)}</div><strong>${title}</strong>${tag ? `<small>${tag}</small>` : ''}<span class="about">${about}</span>`);
      button.addEventListener('click', () => pick(n));
      node.append(button);
      keys[String(n + 1)] = () => pick(n);
    });
    return { node, keys };
  }
}
