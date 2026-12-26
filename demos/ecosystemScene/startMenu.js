// startMenu.js: what the scene opens on. All that a world can start from (options.js), over the land itself: what changes the land
// or its soil is seen on it at once, and a click on it says where life begins. It leaves its choices in the page's URL.

import { pageOf, placeOf } from './dragView.js';
import { FAUNA, typicalTint } from './fauna.js';
import { portrait } from './flora.js';
import { CLIMATE, VIEWS } from './groundView.js';
import { FLORA } from './herbarium.js';
import { walkable } from './land.js';
import { GROUPS, PRESETS, SIZES, fromUrl, homeFromUrl, keyOf, snap, urlOf, worldOf } from './options.js';
import { LAND_SIDE, MAX_PLANTS } from './params.js';
import { canvasOf, icon, sheetOf, tinted } from './pictures.js';
import { download, forget, open, saved, upload } from './saves.js';

const ICON = 18;
const PARADE_W = 372;
const PARADE_H = 58;
/** How long after a control stops the land goes back to its colours, and is made again, ms. */
const SHOWS = 1600;
const SETTLES = 60;

/** What the land shows while one of these is moved. */
const SHOWN = { ...CLIMATE, nitrogen: VIEWS[0], phosphorus: VIEWS[1], potassium: VIEWS[2], organic: VIEWS[3], ph: VIEWS[4] };

const CSS = `
.eco-menu{position:fixed;left:12px;top:44px;bottom:12px;z-index:945;width:408px;box-sizing:border-box;display:flex;flex-direction:column;border-radius:10px;
  color:#efefef;background:rgba(25,25,25,.94);box-shadow:0 0 0 1px rgba(255,255,255,.1),0 12px 40px rgba(0,0,0,.35);
  font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;user-select:none;overflow:hidden}
.eco-menu header{padding:0 18px 12px;border-bottom:1px solid #3a3a3a}
.eco-menu h2{margin:8px 0 2px;font-size:22px;font-weight:650;letter-spacing:-.01em}
.eco-menu header p{margin:0;color:#b4b4b4}
.eco-menu .all{flex:1;min-height:0;overflow-y:auto;padding:12px 18px 18px;scrollbar-width:thin}
.eco-menu button,.eco-menu .number{font:inherit;color:#efefef;background:#3d3d3d;border:0;border-radius:5px}
.eco-menu button{padding:4px 9px;cursor:pointer}
.eco-menu button:hover{background:#505050}
.eco-menu button[aria-pressed=true]{background:#8fc63f;color:#16210a}
.eco-menu :is(button,summary,input):focus-visible{outline:2px solid #8fc63f;outline-offset:1px}
.eco-menu .saves{margin-bottom:16px;padding-bottom:14px;border-bottom:1px solid #3a3a3a}
.eco-menu h3{margin:0 0 6px;font-size:14px;font-weight:600}
.eco-menu .saved{display:grid;grid-template-columns:1fr auto auto;gap:5px;margin-top:5px}
.eco-menu .saved button:first-child{display:grid;padding:7px 10px;text-align:left}
.eco-menu .saved span{color:#d6d6d6}
.eco-menu .saved small{color:#b4b4b4;font-size:12px}
.eco-menu .saved button:disabled{opacity:.45;cursor:default}
.eco-menu .some{display:flex;flex-wrap:wrap;gap:5px}
.eco-menu .line{display:grid;grid-template-columns:112px 1fr;align-items:center;gap:10px;margin-top:12px;color:#b4b4b4}
.eco-menu details{margin-top:14px;padding-top:10px;border-top:1px solid #3a3a3a}
.eco-menu summary{cursor:pointer;font-size:14px;font-weight:600}
.eco-menu summary span{float:right;font-weight:400;color:#b4b4b4;font-variant-numeric:tabular-nums}
.eco-menu .tools{margin:8px 0 4px}
.eco-menu .option{display:grid;grid-template-columns:${ICON}px 94px 1fr 62px;align-items:center;gap:9px;height:26px;color:#c9c9c9}
.eco-menu .option.plain{grid-template-columns:121px 1fr 62px}
.eco-menu .option.none{color:#7d7d7d}
.eco-menu .option.none canvas{opacity:.35}
.eco-menu input[type=range]{width:100%;margin:0;accent-color:#8fc63f}
.eco-menu .option b{font-weight:400;color:#efefef;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.eco-menu .number{width:100%;box-sizing:border-box;padding:2px 6px;text-align:right;font-variant-numeric:tabular-nums;appearance:textfield;-moz-appearance:textfield;user-select:text}
.eco-menu .number::-webkit-inner-spin-button{appearance:none;margin:0}
.eco-menu .seed{display:flex;gap:5px}
.eco-menu .seed .number{width:96px;text-align:left}
.eco-menu footer{display:flex;align-items:center;gap:14px;padding:12px 18px;border-top:1px solid #3a3a3a;color:#b4b4b4}
.eco-menu footer p{margin:0;flex:1}
.eco-menu footer .tight{color:#f0b35a}
.eco-menu footer button{padding:9px 20px;font-size:15px;font-weight:650;background:#8fc63f;color:#16210a;border-radius:7px}
.eco-menu footer button:hover{background:#a3da52}
.eco-menu footer button:disabled{background:#3d3d3d;color:#8a8a8a;cursor:default}
.eco-home{position:fixed;left:0;top:0;z-index:930;pointer-events:none;color:#fff;font:600 13px/1 system-ui,-apple-system,"Segoe UI",sans-serif;text-shadow:0 1px 3px rgba(0,0,0,.8)}
.eco-home i{position:absolute;left:-9px;top:-9px;width:18px;height:18px;box-sizing:border-box;border:3px solid #fff;border-radius:50%;box-shadow:0 0 0 1px rgba(0,0,0,.5)}
.eco-home i+i{animation:eco-home 2s ease-out infinite}
.eco-home span{position:absolute;left:18px;top:-6px;white-space:nowrap}
@keyframes eco-home{to{transform:scale(3.2);opacity:0}}
@media (prefers-reduced-motion:reduce){.eco-home i+i{animation:none}}
@media (max-width:699px){.eco-menu{left:0;right:0;top:auto;bottom:0;width:auto;height:68vh;border-radius:12px 12px 0 0}.eco-menu .number{font-size:16px}}
`;

const make = (tag, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });
const whole = (v) => Math.round(v).toLocaleString('en-US');
/** A number of the menu, off what is typed. */
const typed = (text) => Math.round(Number(text.replace(/\D/g, '')) || 0);

export class StartMenu {
  /**
   * `remake(world, redo)` sketches the land of a world ('land'), or only its soil ('soil'), and returns how many plots things can
   * grow on; `finish(world, tell)` makes it for good, and tells how far it is; `best(seed, fits)` is the best place to begin on it, of those that fit; `paint(view)` shows a view on it, or null, its colours;
   * `start(world, home)` begins.
   */
  constructor({ remake, finish, best, paint, start }) {
    Object.assign(this, { remake, finish, best, paint, begin: start });
    this.world = fromUrl();
    this.rows = new Map(); // of each option, what shows its value
    this.walkers = [];
    this.home = null;
    this.chosen = false; // whether the home is where somebody clicked
    this.pending = null;
    this.timers = {};
    this.wanted = homeFromUrl();

    this.root = make('div', 'eco-menu');
    this.all = make('div', 'all');
    this.saves = make('section', 'saves');
    this.saves.hidden = true;
    this.all.append(this.saves, this.presets(), this.size(), this.seed(), ...GROUPS.map((group) => this.group(group)), this.opener());
    this.root.append(make('style', '', CSS), this.header(), this.all, this.footer());
    this.pin = make('div', 'eco-home');
    this.pin.append(make('i'), make('i'), make('span', '', 'Life begins here'));
    document.body.append(this.pin, this.root);
    this.listeners = [
      ['pointerdown', (event) => { this.from = [event.clientX, event.clientY]; }],
      ['click', (event) => this.click(event)],
    ];
    for (const [type, listener] of this.listeners) addEventListener(type, listener);
    this.show();
    this.settle('land');
    this.gather();
    this.list();
  }

  header() {
    const header = make('header');
    this.parade = canvasOf('', PARADE_W, PARADE_H);
    this.parade.setAttribute('aria-hidden', 'true');
    header.append(this.parade, make('h2', '', 'Ecosystem'), make('p', '', 'Set up a world and see what becomes of it. That is its land behind: click it to choose where life begins.'));
    return header;
  }

  button(name, does, title = '') {
    const button = make('button', '', name);
    button.type = 'button';
    button.title = title;
    button.addEventListener('click', does);
    return button;
  }

  /** The worlds that were put away, to go on with them. */
  async list() {
    const all = await saved();
    this.saves.hidden = all.length === 0;
    this.saves.replaceChildren(make('h3', '', 'Go on with'), ...all.map((world) => {
      const { id, when, animals, plants, size, savedAt, bytes, fits } = world;
      const row = make('div', 'saved');
      const go = this.button('', () => open(id), fits ? '' : 'It was made with other species than there are now');
      const day = new Date(savedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      go.append(make('b', '', when), make('span', '', `${whole(animals)} animals, ${whole(plants)} plants`), make('small', '', `${size === '' ? '' : `${size} land. `}Saved ${day}, ${whole(bytes / 1e6)} MB`));
      go.disabled = !fits;
      const drop = this.button('Delete', async () => {
        if (drop.textContent === 'Delete') {
          drop.textContent = 'Sure?';
          setTimeout(() => { drop.textContent = 'Delete'; }, 3000);
          return;
        }
        await forget(id);
        this.list();
      });
      row.append(go, this.button('Download', () => download(world), 'As a file, to open it in another browser'), drop);
      return row;
    }));
  }

  /** Takes in a world from a file. */
  opener() {
    const input = Object.assign(make('input'), { type: 'file', accept: '.weedsave', hidden: true });
    const button = this.button('Open a file', () => input.click(), 'A world that was downloaded');
    input.addEventListener('change', async () => {
      const [file] = input.files;
      if (!file) return;
      button.textContent = 'Opening…';
      const id = await upload(file).catch(() => null);
      if (id !== null) open(id);
      else button.textContent = 'That file is not a world of these';
    });
    const line = this.line('Saved world', button);
    line.append(input);
    return line;
  }

  presets() {
    const some = make('div', 'some');
    this.kinds = PRESETS.map((preset) => {
      const button = this.button(preset.name, () => {
        this.set(worldOf(preset, this.world.seed, Math.random));
        this.press(button);
      });
      return button;
    });
    some.append(...this.kinds);
    return some;
  }

  /** Marks the kind of world it is by now, or none once something of it changed. */
  press(button) {
    for (const one of this.kinds) one.setAttribute('aria-pressed', String(one === button));
  }

  line(name, content) {
    const line = make('div', 'line');
    line.append(make('span', '', name), content);
    return line;
  }

  size() {
    const some = make('div', 'some');
    some.append(...SIZES.map(([name, side]) => {
      // The engine's memory hangs on it: it starts again, on this same menu.
      const button = this.button(name, () => { if (side !== LAND_SIDE) location.assign(urlOf(this.world, null, side)); }, `${whole(side / 2)} plots a side`);
      button.setAttribute('aria-pressed', String(side === LAND_SIDE));
      return button;
    }));
    return this.line('World size', some);
  }

  seed() {
    const row = make('div', 'seed');
    const input = Object.assign(make('input', 'number'), { type: 'text', inputMode: 'numeric' });
    input.setAttribute('aria-label', 'Seed of the land');
    const to = (seed) => this.set({ ...this.world, seed });
    input.addEventListener('change', () => to(typed(input.value) % 1e9));
    row.append(input, this.button('Another land', () => to(Math.floor(Math.random() * 100_000))));
    this.rows.set('seed', () => { input.value = this.world.seed; });
    return this.line('Seed', row);
  }

  group({ name, open = false, options }) {
    const group = make('details');
    const summary = make('summary', '', name);
    group.open = open;
    group.append(summary);
    if (options[0].many !== undefined) {
      const sum = make('span');
      summary.append(sum);
      this.rows.set(name, () => { sum.textContent = whole(options.reduce((all, { key }) => all + this.world[key], 0)); });
    }
    const each = (of) => this.set({ ...this.world, ...Object.fromEntries(options.map((option) => [option.key, of(option)])) });
    const tools = make('div', 'tools some');
    if (options[0].many !== undefined) {
      tools.append(
        this.button('None', () => each(() => 0)),
        this.button('Half', () => each(({ key }) => Math.floor(this.world[key] / 2))),
        this.button('Double', () => each(({ key, most }) => Math.min(most, this.world[key] * 2))),
      );
    }
    tools.append(this.button('As usual', () => each(({ at }) => at)));
    group.append(tools, ...options.map((option) => this.option(option)));
    return group;
  }

  /** A row: how many of a species, with a box to type it in too; or any other option, with its value in words. */
  option(option) {
    const { key, name, least, most, many, power = 1, say } = option;
    const row = make('label', many === undefined ? 'option plain' : 'option');
    // Fine steps for a slider whose own are not even.
    const slider = Object.assign(make('input'), { type: 'range', min: 0, max: 1, step: power === 1 ? option.step / (most - least) : 0.002 });
    const change = (value) => {
      this.world[key] = value;
      this.changed(option);
    };
    slider.addEventListener('input', () => change(snap(option, least + (most - least) * (+slider.value) ** power)));
    let value;
    if (many === undefined) value = make('b');
    else {
      const card = (many === 'animals' ? FAUNA : FLORA).find((one) => keyOf(one) === key);
      const picture = canvasOf('', ICON, ICON);
      row.append(picture);
      this.picture(picture, many, card);
      value = Object.assign(make('input', 'number'), { type: 'text', inputMode: 'numeric' });
      value.setAttribute('aria-label', `How many: ${name}`);
      value.addEventListener('change', () => change(Math.min(most, typed(value.value))));
      value.addEventListener('focus', () => value.select());
    }
    row.append(make('span', '', name), slider, value);
    this.rows.set(key, () => {
      const v = this.world[key];
      slider.value = ((v - least) / (most - least)) ** (1 / power);
      if (many === undefined) value.textContent = say(v);
      else value.value = whole(v);
      row.classList.toggle('none', many !== undefined && v === 0);
    });
    return row;
  }

  async picture(canvas, many, card) {
    const [sheet, frame, tint] = many === 'animals' ? ['fauna', `${card.picture}StillSide`, typicalTint(card)] : ['flora', portrait(card), 0xffffff];
    icon(canvas, tinted(await sheetOf(sheet), frame, tint), ICON);
  }

  footer() {
    const footer = make('footer');
    this.room = make('p');
    this.go = this.button('Start', () => this.start());
    footer.append(this.room, this.go);
    return footer;
  }

  /** Writes every value where it shows. */
  show() {
    for (const row of this.rows.values()) row();
    this.tellRoom();
  }

  /** Another world altogether. */
  set(world) {
    this.press(null);
    const other = (redo) => GROUPS.some(({ options }) => options.some((o) => o.redo === redo && world[o.key] !== this.world[o.key]));
    const redo = world.seed !== this.world.seed || other('land') ? 'land' : other('soil') ? 'soil' : null;
    if (world.seed !== this.world.seed) this.chosen = false;
    this.world = world;
    this.show();
    if (redo !== null) this.settle(redo);
  }

  /** One option changed. */
  changed({ key, many, redo }) {
    this.press(null);
    this.rows.get(key)();
    if (many !== undefined) this.rows.get(many === 'animals' ? 'Animals' : 'Plants')();
    this.tellRoom();
    if (redo === undefined) return;
    this.shown = SHOWN[key] ?? null;
    this.settle(redo);
    clearTimeout(this.timers.shown);
    this.timers.shown = setTimeout(() => {
      this.shown = null;
      this.paint(null);
    }, SHOWS);
  }

  /** The land is made again, once in a while as long as a control moves. */
  settle(redo) {
    if (this.pending === null) {
      this.timers.settle = setTimeout(() => {
        const what = this.pending;
        this.pending = null;
        this.plots = this.remake(this.world, what);
        this.paint(this.shown ?? null);
        if (this.wanted !== null) [this.home, this.chosen, this.wanted] = [this.wanted, true, null];
        if (!this.chosen || !walkable(...this.home)) [this.home, this.chosen] = [this.nice(), false];
        this.tellRoom();
      }, SETTLES);
    }
    this.pending = this.pending === 'land' ? 'land' : redo;
  }

  /** The best place to begin that this menu does not cover. */
  nice() {
    const { left, right, top } = this.root.getBoundingClientRect();
    const wide = right - left < innerWidth * 0.8;
    const best = this.best(this.world.seed, (x, y) => {
      const [px, py] = pageOf(x, y);
      return px > (wide ? right : 0) + 30 && px < innerWidth - 130 && py > 60 && py < (wide ? innerHeight : top) - 30;
    });
    return walkable(...best) ? best : this.best(this.world.seed);
  }

  tellRoom() {
    if (this.plots === undefined) return;
    const plants = FLORA.reduce((sum, card) => sum + this.world[keyOf(card)], 0);
    const room = Math.min(this.plots, MAX_PLANTS);
    const tight = plants > room * 0.95;
    this.room.className = tight ? 'tight' : '';
    this.room.textContent = this.plots === 0 ? 'Nothing can grow on this land.'
      : tight ? `Not all of them will fit: there is room for ${whole(room)} plants.`
        : `Room for ${whole(room)} plants, and ${whole(plants)} to start with.`;
    this.go.disabled = this.plots === 0;
  }

  click(event) {
    const [x, y] = this.from ?? [NaN, NaN];
    if (Math.abs(event.clientX - x) + Math.abs(event.clientY - y) > 6 || event.target.closest?.('.eco-menu, button, .debug-ui-header')) return;
    const place = placeOf(event);
    if (walkable(...place)) [this.home, this.chosen] = [place, true];
  }

  /** Makes the land for good, and begins. */
  async start() {
    Object.values(this.timers).forEach(clearTimeout);
    // What it is made of is settled: nothing here answers from now on.
    this.root.inert = true;
    this.go.disabled = true;
    await this.finish(this.world, (done) => { this.go.textContent = `${Math.round(done * 100)} %`; });
    if (this.home === null || !walkable(...this.home)) this.home = this.nice();
    this.paint(null);
    history.replaceState(null, '', urlOf(this.world, this.home));
    this.remove();
    this.begin(this.world, this.home);
  }

  /** Who walks along the top: one of each. */
  async gather() {
    const sheet = await sheetOf('fauna');
    // But for the fish.
    this.walkers = FAUNA.filter(({ wet }) => wet !== true).map((card, k) => ({
      key: keyOf(card),
      frames: [0, 1, 2, 3].map((n) => tinted(sheet, `${card.picture}GoSide-${n}`, typicalTint(card))),
      x: ((k * 5) % FAUNA.length) * (PARADE_W / FAUNA.length) + 30,
      pace: 0.012 + 0.0006 * card.traits.speed[0],
    }));
  }

  /** Each frame. */
  update() {
    if (this.home !== null) {
      const [x, y] = pageOf(...this.home);
      this.pin.style.transform = `translate(${x}px,${y}px)`;
    }
    const now = performance.now();
    const passed = Math.min(60, now - (this.last ?? now));
    this.last = now;
    const g = this.parade.getContext('2d');
    g.clearRect(0, 0, PARADE_W, PARADE_H);
    g.imageSmoothingEnabled = false;
    for (const walker of this.walkers) {
      // Whoever there is none of does not come.
      if (this.world[walker.key] === 0) continue;
      walker.x += walker.pace * passed;
      if (walker.x > PARADE_W + 40) walker.x = -40;
      const { canvas, x, y, w, h } = walker.frames[Math.floor(walker.x / 5 + 40) % 4];
      g.drawImage(canvas, Math.round(walker.x + x), Math.round(PARADE_H - 5 + y), w, h);
    }
  }

  remove() {
    for (const [type, listener] of this.listeners) removeEventListener(type, listener);
    Object.values(this.timers).forEach(clearTimeout);
    this.root.remove();
    this.pin.remove();
  }
}
