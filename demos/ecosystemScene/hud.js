// hud.js: the panel: how many there are of each species and how it went, what comes and goes in a year, the soil by what is in
// it, how one animal, plant or plot is (a click on it), and the controls. It looks once a second. The comings and goings are counted
// by the workers (census.js).

import { Animal, AnimalState } from './animal.js';
import { Census } from './census.js';
import { Clock, SEASONS, seasonNow } from './clock.js';
import { FAUNA } from './fauna.js';
import { STAGES } from './flora.js';
import { colour } from './genes.js';
import { VIEWS, scaleOf } from './groundView.js';
import { look } from './lookCloser.js';
import { Plant, PlantState } from './plant.js';
import { FLORA } from './herbarium.js';

const { Camera } = WEED;

const EVERY_MS = 1000;
/** Rates are over this many looks. */
const WINDOW = 12;
/** The most points a line keeps: past it, every other one goes and they come half as often. */
const MOST_POINTS = 240;
const LINE_W = 66;
const LINE_H = 14;
/** px a side of the picture by each name. */
const ICON = 17;

const CSS = `
.eco-hud{position:fixed;left:12px;top:44px;z-index:940;width:286px;box-sizing:border-box;padding:11px 14px;border-radius:8px;color:#efefef;
  background:rgba(25,25,25,.9);box-shadow:0 0 0 1px rgba(255,255,255,.1);font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;
  user-select:none;white-space:nowrap;max-height:calc(100vh - 56px);overflow-y:auto;scrollbar-width:thin}
.eco-hud header{display:flex;justify-content:space-between;align-items:baseline}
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
.eco-hud .kind{display:grid;grid-template-columns:${ICON}px 1fr ${LINE_W}px 42px;align-items:center;gap:7px;color:#b4b4b4;height:${ICON + 1}px;font-size:12px}
.eco-hud summary{cursor:pointer;font-weight:500;list-style-position:outside;margin-left:13px}
.eco-hud summary:focus-visible{outline:2px solid #8fc63f;outline-offset:1px}
.eco-hud details+details{margin-top:6px}
.eco-hud .kind.gone{opacity:.45}
.eco-hud .kind span{overflow:hidden;text-overflow:ellipsis}
.eco-hud .kind canvas{width:${LINE_W}px;height:${LINE_H}px}
.eco-hud .kind canvas.icon{width:${ICON}px;height:${ICON}px;image-rendering:pixelated}
.eco-hud .kind b{font-weight:500;color:#efefef;text-align:right;font-variant-numeric:tabular-nums}
.eco-hud .pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;font-size:12px}
.eco-hud .pair p{gap:4px}
.eco-hud .views{display:flex;gap:4px}
.eco-hud .scale{height:8px;border-radius:4px;margin-top:7px}
.eco-hud small{display:flex;justify-content:space-between;font-size:12px;color:#b4b4b4}
.eco-hud .hint{color:#b4b4b4;white-space:normal}
.eco-hud label{display:grid;grid-template-columns:78px 1fr 46px;align-items:center;gap:8px;color:#b4b4b4}
.eco-hud label b{font-weight:400;color:#efefef;text-align:right;font-variant-numeric:tabular-nums}
.eco-hud input{width:100%;margin:0;accent-color:#8fc63f}
@media (max-width:699px){.eco-hud{left:0;right:0;top:auto;bottom:0;width:auto;max-height:42vh;border-radius:12px 12px 0 0}}
`;

/** Whoever is counted, and its picture: the sheet, the frame, and what is typical of its colour. */
const KINDS = [
  ...FAUNA.map(({ many, picture, traits }) => ({ name: many, sheet: 'fauna', frame: `${picture}StillSide`, tint: typicalColour(traits) })),
  ...FLORA.map(({ many, picture }) => ({ name: many, sheet: 'flora', frame: `${picture}${picture === 'mushroom' ? 'With3' : STAGES - 1}`, tint: 0xffffff })),
];
function typicalColour({ coatHue, coatStrong, coatLight }) {
  return colour(coatHue[0], coatStrong[0], coatLight[0]);
}
const LINE = '#9fc46a';

/** What the census counts, as so many a year. */
const RATES = {
  Animals: { born: 'Born', killed: 'Hunted', starved: 'Starve', aged: 'Die of age', dropped: 'Seeds sown' },
  Plants: { sprouted: 'Sprout', eaten: 'Eaten up', withered: 'Wither', frozen: 'Freeze', old: 'Die of age' },
};

const CONTROLS = [
  { key: 'yearSeconds', name: 'A year lasts', least: 10, most: 300, step: 5, at: 60, say: (v) => (v < 60 ? `${v} s` : `${+(v / 60).toFixed(1)} min`) },
  { key: 'seasons', name: 'Seasons', at: 0.6 },
  { key: 'mutation', name: 'Mutation', at: 0.2 },
];

const make = (tag, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });
const percent = (v) => `${Math.round(v * 100)} %`;
const whole = (v) => Math.round(v).toLocaleString('en-US');
const rgb = (c) => `rgb(${c})`;

export class Hud {
  constructor(ground) {
    this.ground = ground;
    this.nextMs = 0;
    this.looks = []; // the last WINDOW counts, for the rates
    this.points = []; // the counts since the start
    this.step = 1; // looks a point stands for
    this.waited = 0;
    this.chosen = null; // what the click was on
    this.root = make('div', 'eco-hud');
    this.root.append(make('style', '', CSS), this.header(), this.kinds(), this.rates(), this.soil(), this.controls(), this.closer());
    document.body.append(this.root);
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

  header() {
    const header = make('header');
    this.date = make('b', '', 'Year 1');
    const fold = make('button', '', 'Hide');
    fold.type = 'button';
    fold.addEventListener('click', () => {
      fold.textContent = this.root.classList.toggle('shut') ? 'Show' : 'Hide';
    });
    header.append(this.date, fold);
    return header;
  }

  kinds() {
    const section = make('section');
    const ratio = Math.min(3, devicePixelRatio || 1);
    const canvasOf = (className, w, h) => {
      const canvas = make('canvas', className);
      canvas.width = w * ratio;
      canvas.height = h * ratio;
      canvas.getContext('2d').scale(ratio, ratio);
      return canvas;
    };
    const groups = [['Animals', FAUNA.length], ['Plants', FLORA.length]].map(([title, many]) => {
      const group = make('details');
      const sum = make('summary', '', title);
      group.open = true;
      group.append(sum);
      section.append(group);
      return { group, sum, title, many };
    });
    this.groups = groups;
    this.lines = KINDS.map(({ name }, k) => {
      const row = make('div', 'kind');
      const icon = canvasOf('icon', ICON, ICON);
      const canvas = canvasOf('', LINE_W, LINE_H);
      const count = make('b');
      row.append(icon, make('span', '', name), canvas, count);
      groups[k < FAUNA.length ? 0 : 1].group.append(row);
      return { canvas, count, row, icon };
    });
    this.draw();
    return section;
  }

  /** The pictures by the names, off the scene's own sheets. */
  async draw() {
    for (const sheet of ['fauna', 'flora']) {
      const at = new URL(`./img/${sheet}`, import.meta.url).href;
      const image = new Image();
      image.src = `${at}.png`;
      const [{ frames }] = await Promise.all([fetch(`${at}.json`).then((r) => r.json()), image.decode()]);
      KINDS.forEach((kind, k) => {
        if (kind.sheet === sheet) icon(this.lines[k].icon.getContext('2d'), image, frames[kind.frame] ?? frames[`${kind.frame}-0`], kind.tint);
      });
    }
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
    for (const { key, name, least = 0, most = 1, step = 0.01, at, say = percent } of CONTROLS) {
      const label = make('label');
      const input = Object.assign(make('input'), { type: 'range', min: least, max: most, step, value: at });
      const value = make('b', '', say(at));
      Clock[key][0] = at;
      input.addEventListener('input', () => {
        Clock[key][0] = +input.value;
        value.textContent = say(+input.value);
      });
      label.append(make('span', '', name), input, value);
      section.append(label);
    }
    return section;
  }

  choose({ clientX, clientY }) {
    const scale = (Camera.canvasWidth || innerWidth) / innerWidth;
    this.chosen = look.at(
      Camera.centerX + ((clientX - innerWidth / 2) * scale) / Camera.zoom,
      Camera.centerY + ((clientY - innerHeight / 2) * scale) / Camera.zoom,
    );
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
    this.keep(seen);
    this.date.textContent = `Year ${Math.floor(seen.year) + 1}, ${SEASONS[seasonNow()].toLowerCase()}`;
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
  }

  keep(seen) {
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

/** A frame of a sheet, as big as it goes in the icon, tinted. */
function icon(g, image, { frame: { x, y, w, h } }, tint) {
  const fits = Math.min(1, ICON / Math.max(w, h));
  const [dw, dh] = [w * fits, h * fits];
  const at = [(ICON - dw) / 2, ICON - dh, dw, dh];
  g.imageSmoothingEnabled = fits < 1;
  g.drawImage(image, x, y, w, h, ...at);
  g.globalCompositeOperation = 'multiply';
  g.fillStyle = `#${tint.toString(16).padStart(6, '0')}`;
  g.fillRect(...at);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(image, x, y, w, h, ...at);
  g.globalCompositeOperation = 'source-over';
}
