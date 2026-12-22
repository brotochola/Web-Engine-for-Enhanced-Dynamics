// hud.js: what the page draws over the game: the siege's numbers, the towers to buy, the powers, the panel of a chosen
// tower, the ring of its reach, and the screens that stop the game. Everything is sized in em and the root's font follows
// the window, so it fits any screen.

import { SPECIALS, UPGRADES, WEAPONS } from '../survivorsScene/catalog.js';
import { el } from '../survivorsScene/hud.js';
import { MAX_COPS } from './params.js';
import { Siege } from './siege.js';
import { GROWN, MAX_LEVEL, POWERS, TOWERS, TOWER_SCALE, sellPrice, towerStats } from './towers.js';
import { BARN_HEALTH } from './waves.js';

const { Camera } = WEED;

const IMG = '/demos/towerDefenseScene/img/';
const ICONS = '/demos/survivorsScene/img/icons.png';
const ICON_COUNT = WEAPONS.length + UPGRADES.length + SPECIALS.length;
const BASE_W = 1280;
const BASE_H = 720;
const number = (n) => Math.round(n).toLocaleString('en-US');

const CSS = `
.hb { position: fixed; inset: var(--bar, 0px) 0 0 0; z-index: 40; pointer-events: none; user-select: none; -webkit-user-select: none; overflow: hidden;
  font-family: 'Arial Narrow', 'Roboto Condensed', 'Helvetica Neue', Arial, sans-serif; font-weight: 700; color: #fff6dc;
  text-shadow: 0 .08em 0 #0b1016, 0 0 .3em #0b1016; line-height: 1.15; }
.hb [hidden] { display: none !important; }
.hb-barn { position: absolute; left: .7em; top: .6em; width: 15em; }
.hb-barn div { height: 1.15em; background: #1a0c0c; border: .12em solid #0b1016; border-radius: .2em; overflow: hidden; }
.hb-barn i { display: block; height: 100%; width: 100%; background: linear-gradient(#ff8a5a, #d8362e 55%, #a3201f); }
.hb-barn span { display: block; margin-top: .15em; font-size: 1.05em; }
.hb-wave { position: absolute; top: .5em; left: 50%; transform: translateX(-50%); text-align: center; font-size: 1.05em; }
.hb-wave b { display: block; font-size: 1.75em; } .hb-wave span { font-variant-numeric: tabular-nums; }
.hb .hb-call { display: block; margin: .3em auto 0; font-size: .95em; padding: .3em .8em; }
.hb-count { position: absolute; top: .5em; right: .7em; text-align: right; font-size: 1.05em; font-variant-numeric: tabular-nums; }
.hb-count span { display: block; } .hb-count .money { color: #a8f08a; font-size: 1.75em; }
.hb-say { position: absolute; left: 0; right: 0; top: 22%; text-align: center; font-size: 1.8em; opacity: 0; transition: opacity .35s; }
.hb-bottom { position: absolute; left: 0; right: 0; bottom: .6em; display: flex; flex-wrap: wrap; justify-content: center; align-items: flex-end; gap: .4em 1.1em; }
.hb-row { display: flex; gap: .35em; }
.hb button { font: inherit; color: inherit; text-shadow: inherit; cursor: pointer; pointer-events: auto; background: #1b2a40; border: .14em solid #46597a; border-radius: .4em; padding: .5em 1em; touch-action: manipulation; }
.hb button:hover, .hb button:focus-visible { background: #2a4062; border-color: #f2c14e; outline: none; }
.hb button:disabled { opacity: .45; cursor: default; background: #1b2a40; border-color: #46597a; }
.hb .hb-buy { position: relative; width: 4.7em; padding: .2em .15em .25em; display: grid; justify-items: center; gap: .05em; background: #101a28d8; border-color: #3b4a60; }
.hb-buy img { width: 3.7em; height: 3.7em; object-fit: contain; pointer-events: none; } .hb-buy b { position: absolute; left: .3em; top: .1em; font-size: .85em; }
.hb-buy span { font-size: 1em; color: #a8f08a; font-variant-numeric: tabular-nums; }
.hb .hb-buy.poor { opacity: .5; } .hb .hb-buy.on { border-color: #f2c14e; background: #3a3318e8; opacity: 1; }
.hb .hb-power { width: 3.5em; } .hb-power .pic { width: 2.6em; height: 2.6em; margin-top: .5em; position: relative; }
.hb-power i { position: absolute; inset: 0; image-rendering: pixelated; background: url(${ICONS}) 0 0 / ${ICON_COUNT * 100}% 100% no-repeat; }
.hb-power u { position: absolute; left: 0; right: 0; bottom: 0; height: 0; background: #0b1016c8; }
.hb-power span { color: #fff6dc; }
.hb .hb-speed { min-width: 3.4em; padding: .75em .5em; }
.hb-hint { position: absolute; left: 0; right: 0; bottom: 7.1em; text-align: center; font-size: 1em; }
.hb-ring { position: absolute; left: 0; top: 0; border: .14em solid #fff6dc; background: #fff6dc14; border-radius: 50%; }
.hb-ring.bad { border-color: #ff5a4a; background: #ff5a4a26; }
.hb-ghost { position: absolute; left: 0; top: 0; opacity: .75; } .hb-ghost.bad { opacity: .4; filter: grayscale(1); }
.hb-panel { position: absolute; left: 0; top: 0; width: 15em; padding: .6em .7em .7em; background: #101a28f0; border: .14em solid #46597a; border-radius: .5em; pointer-events: auto; display: grid; gap: .35em; }
.hb-panel strong { font-size: 1.2em; color: #f2c14e; } .hb-panel small { font-size: .95em; font-weight: 600; }
.hb-pips { letter-spacing: .15em; color: #f2c14e; }
.hb-panel button { padding: .45em .5em; } .hb-panel .up { border-color: #6a9a4a; } .hb-panel .hb-row { gap: .4em; } .hb-panel .hb-row button { flex: 1; }
.hb-screen { position: absolute; inset: 0; pointer-events: auto; display: flex; flex-direction: column; align-items: center; justify-content: safe center;
  gap: 1em; padding: 1.4em; box-sizing: border-box; background: #0b1220c0; overflow: auto; cursor: default; }
.hb-screen.splash { background: #0b1220 url(${IMG}splash.webp) 50% 0 / cover no-repeat; justify-content: flex-end; gap: .8em; }
.hb-screen.splash::before { content: ''; position: absolute; inset: 68% 0 0; background: linear-gradient(#0b122000, #0b1220e8 50%); pointer-events: none; }
.hb-screen.splash > * { position: relative; } .hb-screen.splash h1 { position: absolute; left: -99em; }
.hb-screen h2 { margin: 0; font-size: 2.2em; color: #f2c14e; text-align: center; }
.hb-screen p { margin: 0; font-size: 1.12em; font-weight: 600; text-align: center; max-width: 42em; }
.hb .hb-go { font-size: 1.4em; background: #7a3f10; border-color: #f2c14e; } .hb-go small { display: block; font-size: .62em; } .hb-screen .hb-row { gap: .8em; align-items: stretch; flex-wrap: wrap; justify-content: center; }
.hb-table { display: grid; grid-template-columns: auto auto; gap: .2em 1.6em; font-size: 1.2em; } .hb-table b { text-align: right; font-variant-numeric: tabular-nums; }
@media (max-aspect-ratio: 4/3) { .hb-screen.splash { background-size: 100% auto; } .hb-screen.splash::before { display: none; } }
@media (max-aspect-ratio: 4/5) { .hb-hint { bottom: 19.5em; } .hb-buy { width: 5.4em; } .hb-bottom .towers { flex-wrap: wrap; justify-content: center; max-width: 24em; } .hb-barn { width: 11em; } }
`;

const picture = (k, level) => `${IMG}${TOWERS[k].key}${level >= GROWN ? 2 : 1}.png`;
const powerIcon = (power) => `<i style="background-position:${((WEAPONS.length + UPGRADES.length + power.icon) / (ICON_COUNT - 1)) * 100}% 0"></i>`;

export class Hud {
  /** `act`: what the buttons do: { tower(k), power(k), upgrade(), sell(), call(), speed(), pause() }. */
  constructor(act) {
    this.root = el('div', 'hb');
    this.root.append(el('style', '', CSS));
    this.ring = el('div', 'hb-ring');
    this.ghost = el('img', 'hb-ghost');
    this.barn = el('div', 'hb-barn', '<div><i></i></div><span></span>');
    this.wave = el('div', 'hb-wave', '<b></b><span></span>');
    this.call = el('button', 'hb-call', 'Bring them now (N)');
    this.call.addEventListener('click', act.call);
    this.wave.append(this.call);
    this.count = el('div', 'hb-count', '<span class="money"></span><span class="cops"></span><span class="kills"></span>');
    this.say = el('div', 'hb-say');
    this.hint = el('div', 'hb-hint');
    this.bottom = el('div', 'hb-bottom');
    const towers = el('div', 'hb-row towers');
    this.buys = TOWERS.map((tower, k) => {
      const button = el('button', 'hb-buy', `<b>${k + 1}</b><img src="${picture(k, 1)}" alt=""><span></span>`);
      button.title = `${tower.name}: ${tower.about}`;
      button.addEventListener('click', () => act.tower(k));
      towers.append(button);
      return button;
    });
    const powers = el('div', 'hb-row');
    this.powers = POWERS.map((power, k) => {
      const button = el('button', 'hb-buy hb-power', `<b>${power.hotkey.toUpperCase()}</b><div class="pic">${powerIcon(power)}<u></u></div><span></span>`);
      button.title = `${power.name}: ${power.about}`;
      button.addEventListener('click', () => act.power(k));
      powers.append(button);
      return button;
    });
    this.speed = el('button', 'hb-speed', '1x');
    this.speed.title = 'How fast it goes (F)';
    this.speed.addEventListener('click', act.speed);
    this.stop = el('button', 'hb-speed', 'II');
    this.stop.setAttribute('aria-label', 'Pause');
    this.stop.addEventListener('click', act.pause);
    const clock = el('div', 'hb-row');
    clock.append(this.speed, this.stop);
    this.bottom.append(powers, towers, clock);
    this.panel = el('div', 'hb-panel', '<strong></strong><span class="hb-pips"></span><small></small><button class="up"></button><div class="hb-row"><button class="sell"></button><button class="shut">Close</button></div>');
    this.panel.querySelector('.up').addEventListener('click', act.upgrade);
    this.panel.querySelector('.sell').addEventListener('click', act.sell);
    this.panel.querySelector('.shut').addEventListener('click', act.deselect);
    this.screen = el('div', 'hb-screen');
    this.root.append(this.ring, this.ghost, this.barn, this.wave, this.count, this.say, this.hint, this.bottom, this.panel, this.screen);
    this.screen.hidden = this.ring.hidden = this.ghost.hidden = this.panel.hidden = true;
    document.body.append(this.root);
    this.shown = new Map();
    this.keys = null;
    this.onKey = (event) => {
      const does = this.keys?.[event.key.toLowerCase()];
      if (!does || event.repeat || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      does();
    };
    this.fit = () => {
      const scale = Math.max(0.6, Math.min(3, Math.min(innerWidth / BASE_W, innerHeight / BASE_H)));
      // Upright, a phone's width is what is short: a little bigger than its share, or nothing could be read.
      this.root.style.fontSize = `${16 * (innerWidth < innerHeight ? Math.max(scale, innerWidth / 560) : scale)}px`;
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

  /** Shows or hides the siege's numbers. */
  run(on) {
    for (const part of [this.barn, this.wave, this.count, this.bottom, this.hint]) part.hidden = !on;
    if (!on) this.ring.hidden = this.ghost.hidden = this.panel.hidden = true;
  }

  /** Writes `value` only when it changed (a page that lays out nothing new costs nothing). */
  set(key, value, write) {
    if (this.shown.get(key) === value) return;
    this.shown.set(key, value);
    write(value);
  }

  /** The numbers, each frame. */
  update(builder, copsUp, speed) {
    const money = Siege.money.load();
    const health = Math.max(0, Siege.barn.load());
    const wave = Siege.wave[0];
    const next = Math.max(0, Math.ceil(Siege.nextMs[0] / 1000));
    this.set('barn', health, (v) => {
      this.barn.querySelector('i').style.width = `${(v / BARN_HEALTH) * 100}%`;
      this.barn.lastChild.textContent = `Barn ${number(v)}`;
    });
    this.set('wave', wave, (v) => { this.wave.firstChild.textContent = v > 0 ? `Wave ${v}` : 'Get ready'; });
    this.set('next', Siege.toCome[0] > 0 ? `${number(Siege.toCome[0])} still to come` : `Next in ${next} s`, (v) => { this.wave.children[1].textContent = v; });
    this.set('call', Siege.toCome[0] > 0 || next < 2, (v) => { this.call.hidden = v; });
    this.set('money', money, (v) => { this.count.children[0].textContent = `$${number(v)}`; });
    this.set('cops', copsUp, (v) => { this.count.children[1].textContent = `${number(v)}${v >= MAX_COPS ? ' (all that fit)' : ''} cops`; });
    this.set('kills', Siege.kills.load(), (v) => { this.count.children[2].textContent = `${number(v)} down`; });
    this.set('speed', speed, (v) => { this.speed.textContent = `${v}x`; });
    TOWERS.forEach((tower, k) => {
      const price = builder.price(k);
      const on = builder.holding?.tower === k;
      this.set(`price${k}`, price, (v) => { this.buys[k].lastChild.textContent = `$${v}`; });
      this.set(`buy${k}`, `hb-buy${on ? ' on' : ''}${money < price ? ' poor' : ''}`, (v) => { this.buys[k].className = v; });
    });
    POWERS.forEach((power, k) => {
      const left = Math.max(0, Siege.loadMs[k]);
      const on = builder.holding?.power === k;
      this.set(`load${k}`, Math.ceil(left / 1000), (v) => {
        this.powers[k].lastChild.textContent = v > 0 ? `${v} s` : 'Ready';
        this.powers[k].querySelector('u').style.height = `${(left / (power.loadS * 10))}%`;
      });
      this.set(`power${k}`, `hb-buy hb-power${on ? ' on' : ''}${left > 0 ? ' poor' : ''}`, (v) => { this.powers[k].className = v; });
    });
    const { holding } = builder;
    const what = holding?.tower >= 0 ? TOWERS[holding.tower] : holding?.power >= 0 ? POWERS[holding.power] : null;
    this.set('hint', !builder.free ? 'Not there: it needs room, off the road.' : what ? `${what.name}. ${what.about}.` : builder.towers.length === 0 ? 'Choose a tower and put it by the road.' : '', (v) => { this.hint.textContent = v; });
    // Under the debug bar, where the page has one.
    const bar = document.querySelector('.debug-ui-header')?.offsetHeight ?? 0;
    this.set('bar', bar, (v) => this.root.style.setProperty('--bar', `${v}px`));
    this.top = bar;
  }

  /** Px of page a px of world, and where world (x, y) is on the page. */
  place(x, y) {
    const ratio = innerWidth / (Camera.canvasWidth || innerWidth);
    const at = Camera.worldToScreen(x, y);
    return { x: at.x * ratio, y: at.y * ratio - (this.top ?? 0), zoom: Camera.zoom * ratio };
  }

  /** The ring of a reach round world (x, y); null hides it. */
  showRing(x, y, range, bad = false) {
    this.ring.hidden = range === null;
    if (range === null) return;
    const at = this.place(x, y);
    const r = range * at.zoom;
    this.ring.className = `hb-ring${bad ? ' bad' : ''}`;
    this.ring.style.width = this.ring.style.height = `${2 * r}px`;
    this.ring.style.transform = `translate(${at.x - r}px, ${at.y - r}px)`;
  }

  /** The picture of tower `k` where it would stand; -1 hides it. */
  showGhost(k, x = 0, y = 0, bad = false) {
    this.ghost.hidden = k < 0;
    if (k < 0) return;
    this.set('ghost', k, () => { this.ghost.src = picture(k, 1); });
    const at = this.place(x, y);
    const { anchor } = TOWERS[k];
    const w = (this.ghost.naturalWidth || 140) * TOWER_SCALE * at.zoom;
    const h = (this.ghost.naturalHeight || 160) * TOWER_SCALE * at.zoom;
    this.ghost.className = `hb-ghost${bad ? ' bad' : ''}`;
    this.ghost.style.width = `${w}px`;
    this.ghost.style.transform = `translate(${at.x - w * anchor[0]}px, ${at.y - h * anchor[1]}px)`;
  }

  /** The panel of a tower that stands; null hides it. */
  showPanel(builder, tower) {
    this.panel.hidden = !tower;
    if (!tower) return;
    const price = builder.nextPrice(tower);
    const poor = !builder.canPay(price);
    this.set('panel', `${tower.index}|${tower.level}|${tower.spent}|${poor}`, () => {
      const [name, pips, about, up, row] = this.panel.children;
      const now = towerStats(tower.k, tower.level);
      name.textContent = TOWERS[tower.k].name;
      pips.textContent = '★'.repeat(tower.level) + '☆'.repeat(MAX_LEVEL - tower.level);
      const then = price > 0 ? towerStats(tower.k, tower.level + 1) : null;
      const line = (what, a, b) => `${what} ${a}${then && b !== a ? ` → ${b}` : ''}`;
      const shown = (n) => (n < 10 ? n.toFixed(1) : String(Math.round(n)));
      about.innerHTML = [
        line('Damage', shown(now.damage), then && shown(then.damage)), line('Reach', Math.round(now.range), then && Math.round(then.range)),
        line(tower.k === 5 ? 'Jumps' : 'At once', now.count, then?.count),
      ].join('<br>');
      up.hidden = price === 0;
      up.disabled = poor;
      up.textContent = `Upgrade $${number(price)} (U)`;
      row.children[0].textContent = `Sell $${number(sellPrice(tower.spent))}`;
    });
    const at = this.place(tower.x, tower.y);
    const w = this.panel.offsetWidth;
    const h = this.panel.offsetHeight;
    const right = at.x + 46 * at.zoom;
    const x = right + w < innerWidth - 8 ? right : at.x - 46 * at.zoom - w;
    const y = Math.min(Math.max(8, at.y - h * 0.7), innerHeight - (this.top ?? 0) - h - 120);
    this.panel.style.transform = `translate(${Math.round(Math.max(8, x))}px, ${Math.round(Math.max(8, y))}px)`;
  }

  /** A line in the middle of the screen for a moment. */
  tell(text) {
    this.say.textContent = text;
    this.say.style.opacity = 1;
    clearTimeout(this.sayUntil);
    this.sayUntil = setTimeout(() => { this.say.style.opacity = 0; }, 2800);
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
}
