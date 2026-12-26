// hud.js: the panel: how many there are of each species and how it went, what comes and goes in a year, the soil by what is in
// it, how one animal, plant or plot is (a click on it), how a species has changed and where it lives (a click on its name), the
// news, and the controls. It looks once a second. The comings and goings are counted
// by the workers (census.js).

import { Animal, AnimalState } from './animal.js';
import { Census } from './census.js';
import { KINDS, changes, livesOff, means, oneOf, webNow } from './changes.js';
import { Clock, SEASONS, seasonNow } from './clock.js';
import { placeOf } from './dragView.js';
import { FAUNA, typicalTint } from './fauna.js';
import { portrait } from './flora.js';
import { VIEWS, scaleOf } from './groundView.js';
import { FLORA } from './herbarium.js';
import { look } from './lookCloser.js';
import { kindsOf } from './kinds.js';
import { MiniMap } from './miniMap.js';
import { OPTIONS, Start } from './options.js';
import { canvasOf, icon, portrayed, sheetOf, tinted } from './pictures.js';
import { Plant, PlantState } from './plant.js';
import { SAVES, leave } from './saves.js';
import { PLOTS, Soil } from './soil.js';

const { Camera } = WEED;

const EVERY_MS = 1000;
/** What is eaten and what is died of is told over this many of the looks below. */
const WEBS = 12;
/** How many looks from one at all the genes to the next. */
const STUDY = 6;
/** The lines of news that are kept, how much a trait has to change for one, of what its card lets it, and how much a colour, of 442. */
const NEWS = 4;
const NEWSWORTHY = 0.2;
const SHADE = 34;
/** How many looks in a row a species has to be two kinds to be so. */
const SPLITS = 3;
/** Rates are over this many looks. */
const WINDOW = 12;
/** The most points a line keeps: past it, every other one goes and they come half as often. */
const MOST_POINTS = 240;
const LINE_W = 66;
const LINE_H = 14;
/** px a side of the picture by each name. */
const ICON = 17;
/** And of its portraits. */
const PORTRAIT = 56;

const CSS = `
.eco-hud{position:fixed;left:12px;top:44px;z-index:940;width:286px;box-sizing:border-box;padding:11px 14px;border-radius:8px;color:#efefef;
  background:rgba(25,25,25,.9);box-shadow:0 0 0 1px rgba(255,255,255,.1);font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;
  user-select:none;white-space:nowrap;max-height:calc(100vh - 56px);overflow-y:auto;scrollbar-width:thin}
.eco-hud header{display:grid;grid-template-columns:1fr auto;align-items:baseline;gap:6px}
.eco-hud header .views{grid-column:1/-1}
.eco-hud.shut header .views{display:none}
.eco-hud button:disabled{opacity:.5;cursor:default}
.eco-hud header b{font-size:15px;font-weight:600}
.eco-hud button{font:inherit;color:#efefef;background:#3d3d3d;border:0;border-radius:5px;padding:3px 8px;cursor:pointer}
.eco-hud button:hover{background:#505050}
.eco-hud button[aria-pressed=true]{background:#8fc63f;color:#16210a}
.eco-hud button:focus-visible{outline:2px solid #8fc63f;outline-offset:1px}
.eco-hud.shut section{display:none}
.eco-hud section{margin-top:9px;padding-top:8px;border-top:1px solid #3a3a3a}
.eco-hud h3{margin:0 0 4px;font-size:13px;font-weight:500;color:#efefef}
.eco-hud p{display:flex;justify-content:space-between;gap:10px;margin:0;color:#b4b4b4}
.eco-hud p b{font-weight:400;color:#efefef;font-variant-numeric:tabular-nums}
.eco-hud button.kind{width:100%;background:none;border-radius:4px;padding:0;text-align:left}
.eco-hud button.kind:hover,.eco-hud button.kind[aria-expanded=true]{background:#343434;color:#efefef}
.eco-hud .kind{display:grid;grid-template-columns:${ICON}px 1fr ${LINE_W}px 42px;align-items:center;gap:7px;color:#b4b4b4;height:${ICON + 1}px;font-size:12px}
.eco-hud summary{cursor:pointer;font-weight:500;list-style-position:outside;margin-left:13px}
.eco-hud summary:focus-visible{outline:2px solid #8fc63f;outline-offset:1px}
.eco-hud details+details{margin-top:6px}
.eco-hud .kind.gone{opacity:.45}
.eco-hud .kind span{overflow:hidden;text-overflow:ellipsis}
.eco-hud .kind b{font-weight:500;color:#efefef;text-align:right;font-variant-numeric:tabular-nums}
.eco-hud .pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;font-size:12px}
.eco-hud .pair p{gap:4px}
.eco-hud .grew{margin:3px 0 8px ${ICON + 7}px;font-size:12px;white-space:normal}
.eco-hud .grew .long{display:block;color:#b4b4b4}
.eco-hud .grew .long b{color:#efefef}
.eco-hud .mini{display:block;width:100%;max-width:254px;margin:2px 0 6px;border-radius:5px;cursor:crosshair}
.eco-hud .then{display:flex;gap:18px;margin:0 0 6px}
.eco-hud .then span{display:grid;justify-items:center;gap:2px;color:#b4b4b4}
.eco-hud .grew button{margin-top:5px}
.eco-hud .news p{display:grid;grid-template-columns:${ICON}px 1fr;gap:7px;align-items:start;justify-content:start;font-size:12px;white-space:normal;color:#efefef}
.eco-hud .news p+p{margin-top:3px;color:#b4b4b4}
.eco-hud .news i{font-style:normal;color:#a0a0a0}
.eco-hud .views{display:flex;gap:4px}
.eco-hud .scale{height:8px;border-radius:4px;margin-top:7px}
.eco-hud small{display:flex;justify-content:space-between;font-size:12px;color:#b4b4b4}
.eco-hud .hint{color:#b4b4b4;white-space:normal}
.eco-hud label{display:grid;grid-template-columns:78px 1fr 46px;align-items:center;gap:8px;color:#b4b4b4}
.eco-hud label b{font-weight:400;color:#efefef;text-align:right;font-variant-numeric:tabular-nums}
.eco-hud input{width:100%;margin:0;accent-color:#8fc63f}
@media (max-width:699px){.eco-hud{left:0;right:0;top:auto;bottom:0;width:auto;max-height:42vh;border-radius:12px 12px 0 0}}
`;

/** The pictures of KINDS. */
const PICTURES = [
  ...FAUNA.map((card) => ({ sheet: 'fauna', frame: `${card.picture}StillSide`, tint: typicalTint(card) })),
  ...FLORA.map((card) => ({ sheet: 'flora', frame: portrait(card), tint: 0xffffff })),
];
const LINE = '#9fc46a';

/** What the census counts, as so many a year. */
const RATES = {
  Animals: { born: 'Born', killed: 'Hunted', starved: 'Starve', aged: 'Die of age', dropped: 'Seeds sown' },
  Plants: { sprouted: 'Sprout', eaten: 'Eaten up', withered: 'Wither', frozen: 'Freeze', old: 'Die of age' },
};

/** What can be changed while it goes on: these of the start's options, each by its column of Clock. */
const CONTROLS = Object.entries({ yearSeconds: 'year', seasons: 'seasons', mutation: 'mutation' }).map(([column, key]) => ({ ...OPTIONS.find((o) => o.key === key), column }));

const make = (tag, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });
const whole = (v) => Math.round(v).toLocaleString('en-US');
/** Three numbers of 0 to 255 as one colour. */
const packed = (tint) => tint.reduce((all, c) => all * 256 + Math.round(c), 0);
const plain = (v) => String(+v.toFixed(v < 10 ? 1 : 0));
/** The two kinds of a species, by where they live. */
const apartIn = ({ sides: [a, b] }) => (a === b ? 'they live together, and' : `those of the ${a} and those of the ${b}`);
const rgb = (c) => `rgb(${c})`;

export class Hud {
  /** `save()` puts the world away; `kept` is what `keeps` said when it was, of a world that comes back. */
  constructor(ground, save, kept = null) {
    this.ground = ground;
    this.save = save;
    this.nextMs = 0;
    this.looks = []; // the last WINDOW counts, for the rates
    this.studied = 0;
    this.webs = []; // who ate whom (census.js), as it was in the last looks at it
    this.chosen = null; // what the click was on
    this.open = null; // the species whose changes are shown, by its place in KINDS
    this.now = null; // how each is (changes.js)
    Object.assign(this, {
      points: [], // the counts since the start,
      step: 1, // the looks that each stands for,
      waited: 0, // and how many went by since the last one
      came: 0, // how many had come from elsewhere at the last look
      began: null, // how each was when the land was settled
      told: KINDS.map(() => ({ gone: false, colour: null, traits: {}, kinds: 0, split: false })), // what the news said of each
      said: [], // the last news, the latest first: { k, text, year }
    }, kept);
    this.root = make('div', 'eco-hud');
    this.root.append(make('style', '', CSS), this.header(), this.news(), this.kinds(), this.rates(), this.soil(), this.controls(), this.closer());
    document.body.append(this.root);
    for (const one of [...this.said].reverse()) this.print(one);
    // A click, not a drag.
    this.down = ({ clientX, clientY }) => {
      this.from = [clientX, clientY];
    };
    this.click = (event) => {
      const [x, y] = this.from ?? [NaN, NaN];
      const moved = Math.abs(event.clientX - x) + Math.abs(event.clientY - y);
      if (moved < 6 && !event.target.closest?.('.eco-hud, button, .debug-ui-header')) this.choose(event);
    };
    addEventListener('pointerdown', this.down);
    addEventListener('click', this.click);
  }

  /** What a save has to have for the panel to go on from there. */
  keeps() {
    const { points, step, waited, came, began, told, said } = this;
    return { points, step, waited, came, began, told, said };
  }

  header() {
    const header = make('header');
    this.date = make('b', '', 'Year 1');
    const fold = make('button', '', 'Hide');
    fold.type = 'button';
    fold.addEventListener('click', () => {
      fold.textContent = this.root.classList.toggle('shut') ? 'Show' : 'Hide';
    });
    // Another world: it takes two, for this one is lost.
    const again = make('button', '', 'New world');
    again.type = 'button';
    again.addEventListener('click', () => {
      if (again.textContent !== 'New world') {
        leave();
        return;
      }
      again.textContent = 'Leave this one?';
      setTimeout(() => { again.textContent = 'New world'; }, 3000);
    });
    this.keep = make('button', '', 'Save');
    this.keep.type = 'button';
    this.keep.title = 'Keep this world in this browser, to go on with it another day';
    this.keep.addEventListener('click', () => this.putAway());
    const worlds = make('div', 'views');
    worlds.append(this.keep, again);
    header.append(this.date, fold, worlds);
    return header;
  }

  async putAway() {
    const { keep } = this;
    if (keep.textContent !== 'Save') return;
    keep.textContent = 'Saving…';
    // For it to be seen: the page has work to do.
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    try {
      if (SAVES) await this.save();
      keep.textContent = SAVES ? 'Saved' : 'Too big a land to save';
    } catch (error) {
      console.error('The world was not saved:', error);
      keep.textContent = 'It did not fit';
    }
    setTimeout(() => { keep.textContent = 'Save'; }, 2500);
  }

  kinds() {
    const section = make('section');
    const groups = [['Animals', FAUNA.length], ['Plants', FLORA.length]].map(([title, many]) => {
      const group = make('details');
      const sum = make('summary', '', title);
      group.open = true;
      group.append(sum);
      section.append(group);
      return { group, sum, title, many };
    });
    this.groups = groups;
    this.lines = KINDS.map(({ card: { many: name } }, k) => {
      const row = make('button', 'kind');
      row.type = 'button';
      row.setAttribute('aria-expanded', 'false');
      row.addEventListener('click', () => this.unfold(this.open === k ? null : k));
      const picture = canvasOf('', ICON, ICON);
      const canvas = canvasOf('', LINE_W, LINE_H);
      const count = make('b');
      row.append(picture, make('span', '', name), canvas, count);
      groups[k < FAUNA.length ? 0 : 1].group.append(row);
      return { canvas, count, row, picture };
    });
    this.draw();
    return section;
  }

  /** The pictures by the names. */
  draw() {
    PICTURES.forEach((_, k) => this.paint(this.lines[k].picture, k));
  }

  /** Kind k's picture on a canvas, the animals in the colour that they have come to. */
  async paint(canvas, k) {
    const { sheet, frame, tint } = PICTURES[k];
    const mean = KINDS[k].animal && this.now?.[k].n > 0 ? packed(this.now[k].tint) : tint;
    const picture = tinted(await sheetOf(sheet), frame, mean);
    canvas.getContext('2d').clearRect(0, 0, ICON, ICON);
    icon(canvas, picture, ICON);
  }

  /** The mean one of kind k at the start and now, side by side, each in its colour and as big as it was next to the other. */
  portraits(k) {
    const { animal } = KINDS[k];
    const { sheet, frame } = PICTURES[k];
    const both = [this.began[k], this.now[k]];
    const sizes = both.map(({ traits }) => (animal ? Math.cbrt(traits.weight) : traits.size));
    const row = make('div', 'then');
    both.forEach((mean, n) => {
      const side = Math.round((PORTRAIT * sizes[n]) / Math.max(...sizes));
      const canvas = canvasOf('', PORTRAIT, PORTRAIT);
      const box = make('span', '', ['At first', 'Now'][n]);
      box.prepend(canvas);
      row.append(box);
      sheetOf(sheet).then((all) => {
        const g = canvas.getContext('2d');
        // On the same ground.
        g.translate((PORTRAIT - side) / 2, PORTRAIT - side);
        portrayed(canvas, tinted(all, frame, packed(mean.tint)), side);
      });
    });
    return row;
  }

  news() {
    this.paper = make('section', 'news');
    this.paper.hidden = true;
    this.paper.append(make('h3', '', 'News'));
    return this.paper;
  }

  say(k, text) {
    const one = { k, text, year: Math.floor(Clock.year[0] + 0.125) + 1 };
    this.said = [one, ...this.said].slice(0, NEWS);
    this.print(one);
  }

  /** The latest first, and the last few of them. */
  print({ k, text, year }) {
    const line = make('p');
    const picture = canvasOf('', ICON, ICON);
    const words = make('span', '', `${text} `);
    words.append(make('i', '', `Year ${year}`));
    line.append(picture, words);
    this.paint(picture, k);
    this.paper.hidden = false;
    this.paper.children[0].after(line);
    while (this.paper.children.length > 1 + NEWS) this.paper.lastChild.remove();
  }

  /** Shows where kind k lives and how it has changed, under its name; null, nobody. */
  unfold(k) {
    this.grew?.remove();
    if (this.open !== null) this.lines[this.open].row.setAttribute('aria-expanded', 'false');
    this.open = k;
    if (k === null) return;
    const { row } = this.lines[k];
    row.setAttribute('aria-expanded', 'true');
    this.grew = make('div', 'grew');
    row.after(this.grew);
    this.now = means();
    this.tellKind();
  }

  tellKind() {
    const k = this.open;
    const now = this.now[k];
    this.grew.replaceChildren();
    if (now.n > 0) {
      this.map ??= new MiniMap();
      this.map.draw(k);
      this.grew.append(this.map.canvas);
    }
    if (now.n === 0) this.grew.append(this.began === null ? 'They are not here yet.' : 'There are none left.');
    else if (this.began?.[k].n > 0) {
      this.grew.append(this.portraits(k));
      this.row(this.grew, 'Generation').textContent = plain(now.line);
      const { kinds } = this.told[k];
      if (kinds >= SPLITS) this.row(this.grew, 'Kinds that do not breed').textContent = '2';
      for (const { name, was, is } of changes(k, this.began[k], now).slice(0, 5)) this.row(this.grew, name).textContent = was === is ? is : `${was} → ${is}`;
      if (KINDS[k].animal) {
        for (const [name, words] of livesOff(k, this.webs[0] ?? webNow(), webNow())) {
          const line = make('p', 'long', `${name} `);
          line.append(make('b', '', words));
          this.grew.append(line);
        }
      }
      const go = make('button', '', 'Take me to one');
      go.type = 'button';
      go.addEventListener('click', () => {
        const place = oneOf(k);
        if (place === null) return;
        Camera.setZoom(Math.max(1, Camera.zoom));
        Camera.centerOn(...place);
        this.map.draw(k);
      });
      this.grew.append(go);
    } else this.grew.append('They have only just come.');
  }

  /** Every few looks: what the genes have come to, and what of it is news. */
  study(counts) {
    this.now = means();
    this.webs.push(webNow());
    if (this.webs.length > WEBS) this.webs.shift();
    if (this.began === null) {
      this.began = this.now;
      this.told.forEach((told, k) => { told.colour = this.now[k].tint; });
      if (this.open !== null) this.tellKind();
      return;
    }
    KINDS.forEach(({ card, animal }, k) => {
      const now = this.now[k];
      const began = this.began[k];
      const told = this.told[k];
      // The first of a species that came later are what it began with.
      if (now.n > 0 && began.n === 0) [this.began[k], told.colour] = [now, now.tint];
      if (counts[k] < 30 || began.n === 0) return;
      const [most] = changes(k, began, now);
      if (most.was !== most.is && most.much > NEWSWORTHY * (animal ? 1 : 3) * ((told.traits[most.name] ?? 0) + 1)) {
        told.traits[most.name] = Math.floor(most.much / (NEWSWORTHY * (animal ? 1 : 3)));
        this.say(k, `${card.many}: ${most.words}, ${most.is} (${most.was} at first).`);
      }
      const off = Math.sqrt(now.tint.reduce((sum, c, n) => sum + (c - told.colour[n]) ** 2, 0));
      if (animal && off > SHADE) {
        const light = ([r, g, b]) => r + g + b;
        this.say(k, `${card.many}: ${light(now.tint) < light(told.colour) - 20 ? 'darker' : light(now.tint) > light(told.colour) + 20 ? 'lighter' : 'of another colour'} than they were.`);
        told.colour = now.tint;
      }
      if (animal) this.paint(this.lines[k].picture, k);
    });
    if (this.open !== null) this.tellKind();
  }

  /** Whether species k is still one. A look may be wrong of one that is about to split, or that has: it goes by several. */
  compare(k) {
    const told = this.told[k];
    const kinds = kindsOf(k);
    told.kinds = Math.max(0, Math.min(SPLITS * 2, told.kinds + (kinds === null ? -1 : 1)));
    if (told.kinds === 0) told.split = false;
    if (kinds === null || told.kinds < SPLITS || told.split) return;
    told.split = true;
    this.say(k, `${KINDS[k].card.many}: two kinds now, for ${apartIn(kinds)} no longer breed with each other.`);
  }

  /** Who is gone, and who is back. */
  roll(counts) {
    const came = Census.came.load() > this.came;
    this.came = Census.came.load();
    counts.forEach((many, k) => {
      const told = this.told[k];
      const { card, animal } = KINDS[k];
      if (many === 0 && !told.gone && this.points.some((p) => p[k] > 0) && (animal || (this.studied % STUDY === 0 && !sleeps(KINDS[k].species)))) {
        told.gone = true;
        this.say(k, `The last ${card.name.toLowerCase()} is gone.`);
      } else if (many > 0 && told.gone) {
        told.gone = false;
        if (animal) this.say(k, `A few ${card.many.toLowerCase()} came from over the sea.`);
        else this.say(k, `There is ${card.name.toLowerCase()} again: ${came ? 'some seeds came from elsewhere' : 'an animal had kept a seed of it'}.`);
      }
    });
  }

  row(into, name) {
    const row = make('p', '', name);
    const value = make('b');
    row.append(value);
    into.append(row);
    return value;
  }

  rates() {
    const section = make('section');
    const pair = make('div', 'pair');
    this.rateCells = [];
    for (const [who, rates] of Object.entries(RATES)) {
      const half = make('div');
      half.append(make('h3', '', `${who}, a year`));
      for (const [key, name] of Object.entries(rates)) this.rateCells.push([key, this.row(half, name)]);
      pair.append(half);
    }
    section.append(pair);
    return section;
  }

  soil() {
    const section = make('section');
    const views = make('div', 'views');
    this.scale = make('div', 'scale');
    this.ends = make('small');
    this.scale.hidden = true;
    this.view = null;
    this.buttons = VIEWS.map((view) => {
      const button = make('button', '', view.name);
      button.type = 'button';
      button.title = view.full;
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => this.show(this.view === view ? null : view));
      views.append(button);
      return button;
    });
    section.append(make('h3', '', 'See the soil'), views, this.scale, this.ends);
    return section;
  }

  /** The soil by one of VIEWS; null, as it is. */
  show(view) {
    this.view = view;
    this.buttons.forEach((button, k) => button.setAttribute('aria-pressed', String(VIEWS[k] === view)));
    this.scale.hidden = view === null;
    this.ends.replaceChildren();
    if (view !== null) {
      this.scale.style.background = `linear-gradient(90deg,${scaleOf(view).map(rgb)})`;
      this.ends.append(...(view.sour ? ['Sour, 4.7', 'Limy, 8.3'] : [`${view.full}: none`, 'plenty']).map((text) => make('span', '', text)));
    }
    this.ground.show(view);
  }

  closer() {
    const section = make('section');
    this.title = make('h3', '', 'Look closer');
    this.about = make('div', 'hint', 'Click an animal, a plant, or bare ground.');
    section.append(this.title, this.about);
    return section;
  }

  controls() {
    const section = make('section');
    for (const { column, name, least, most, step, say } of CONTROLS) {
      const at = +Clock[column][0].toFixed(3);
      const label = make('label');
      const input = Object.assign(make('input'), { type: 'range', min: least, max: most, step, value: at });
      const value = make('b', '', say(at));
      input.addEventListener('input', () => {
        Clock[column][0] = +input.value;
        value.textContent = say(+input.value);
      });
      label.append(make('span', '', name), input, value);
      section.append(label);
    }
    return section;
  }

  choose(event) {
    this.chosen = look.at(...placeOf(event));
    this.tell();
    this.about.parentElement.scrollIntoView({ block: 'nearest' });
  }

  /** How what was clicked is now. */
  tell() {
    if (this.chosen === null) return;
    const { title, rows } = look.tell(this.chosen);
    this.title.textContent = title;
    this.about.className = '';
    this.about.replaceChildren();
    for (const [name, value] of rows) this.row(this.about, name).textContent = value;
  }

  /** Each frame; it works once a second. */
  update() {
    const now = performance.now();
    if (now < this.nextMs) return;
    this.nextMs = now + EVERY_MS;
    const seen = { year: Clock.year[0], counts: count() };
    for (const key of Object.keys(Census.schema)) seen[key] = Census[key].load();
    this.note(seen);
    const { settled: [settled] } = Start;
    // Half planted, nobody could go on with it.
    this.keep.disabled = settled < 1;
    this.date.textContent = settled < 1 ? `Planting… ${Math.round(settled * 100)} %` : `Year ${Math.floor(seen.year + 0.125) + 1}, ${SEASONS[seasonNow()].toLowerCase()}`;
    const [before] = this.looks;
    const years = seen.year - before.year;
    for (const [key, cell] of this.rateCells) cell.textContent = years > 0 ? whole((seen[key] - before[key]) / years) : '–';
    this.lines.forEach(({ canvas, count: cell, row }, k) => {
      cell.textContent = whole(seen.counts[k]);
      row.classList.toggle('gone', seen.counts[k] === 0);
      line(canvas.getContext('2d'), this.points, k);
    });
    let from = 0;
    for (const { sum, title, many } of this.groups) {
      sum.textContent = `${title}: ${whole(seen.counts.slice(from, (from += many)).reduce((a, b) => a + b, 0))}`;
    }
    this.tell();
    if (this.open !== null) this.map?.draw(this.open);
    if (settled < 1) return;
    this.roll(seen.counts);
    // A species a look, for it takes some ms.
    this.compare(this.studied % FAUNA.length);
    if (this.studied++ % STUDY === 0) this.study(seen.counts);
  }

  note(seen) {
    this.looks.push(seen);
    if (this.looks.length > WINDOW + 1) this.looks.shift();
    if (++this.waited < this.step && this.points.length > 0) return;
    this.waited = 0;
    this.points.push(seen.counts);
    if (this.points.length < MOST_POINTS) return;
    this.points = this.points.filter((_, k) => k % 2 === 0);
    this.step *= 2;
  }

  remove() {
    removeEventListener('pointerdown', this.down);
    removeEventListener('click', this.click);
    this.root.remove();
  }
}

/** Whether there is a seed left in the soil of a species of plants. */
function sleeps(species) {
  for (let plot = 0; plot < PLOTS; plot++) if (Soil.seed[plot] === species + 1) return true;
  return false;
}

/** How many there are of each of KINDS. */
function count() {
  const animals = FAUNA.map(() => 0);
  const plants = FLORA.map(() => 0);
  const { species, dead } = AnimalState;
  for (const i of Animal.getAllActive()) if (dead[i] === 0) animals[species[i]]++;
  for (const i of Plant.getAllActive()) plants[PlantState.species[i]]++;
  return [...animals, ...plants];
}

/** One count since the start, from 0 to the most there were. */
function line(g, points, k) {
  g.clearRect(0, 0, LINE_W, LINE_H);
  if (points.length < 2) return;
  const most = Math.max(1, ...points.map((p) => p[k]));
  g.strokeStyle = LINE;
  g.lineWidth = 1.25;
  g.lineJoin = 'round';
  g.beginPath();
  points.forEach((p, n) => g.lineTo((n / (points.length - 1)) * (LINE_W - 2) + 1, LINE_H - 2 - (p[k] / most) * (LINE_H - 4)));
  g.stroke();
}
