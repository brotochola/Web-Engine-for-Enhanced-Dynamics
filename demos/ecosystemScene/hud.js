// hud.js: the panel: how many live, how they fare, and how it went since the start. It looks once a second. The comings and
// goings are counted by the workers (census.js); the averages come from a sample of the living, read from their columns.

import { Animal, AnimalState, HOLDS } from './animal.js';
import { Census } from './census.js';
import { ANIMAL_GENES, Genomes, PLANT_GENES, apart } from './genes.js';
import { WORLD } from './land.js';
import { MAX_ANIMALS, MAX_PLANTS } from './params.js';
import { Plant, PlantState } from './plant.js';
import { GENE_RULES } from './rules.js';
import { plantOn, plotAt, richness, spentAt } from './soil.js';

const { Time } = WEED;

const EVERY_MS = 1000;
/** Rates are over this many looks. */
const WINDOW = 10;
/** The most points a chart keeps: past it, every other one goes and they come half as often. */
const MOST_POINTS = 480;
const SAMPLE = 3000;
/** What the census counts, shown as so many a minute. */
const COUNTED = Object.keys(Census.schema).filter((key) => key !== 'bodies');
const WIDE = 252;
const TALL = 54;

const CSS = `
.eco-hud{position:fixed;left:12px;top:44px;z-index:940;width:${WIDE}px;padding:10px 12px;border-radius:8px;color:#efefef;
  background:rgba(25,25,25,.86);box-shadow:0 0 0 1px rgba(255,255,255,.1);font:12px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;
  user-select:none;max-height:calc(100vh - 84px);overflow-y:auto;scrollbar-width:thin}
.eco-hud header{display:flex;justify-content:space-between;align-items:center;color:#9c9c9c}
.eco-hud header button{font:inherit;color:inherit;background:none;border:0;padding:2px 6px;margin:-2px -6px;cursor:pointer;border-radius:4px}
.eco-hud header button:hover,.eco-hud header button:focus-visible{color:#efefef;background:rgba(255,255,255,.1);outline:none}
.eco-hud.shut section{display:none}
.eco-hud section{margin-top:10px;padding-top:8px;border-top:1px solid #303030}
.eco-hud h3{display:flex;align-items:baseline;gap:6px;margin:0;font-size:12px;font-weight:500;color:#9c9c9c}
.eco-hud h3 i{width:8px;height:8px;border-radius:50%;align-self:center}
.eco-hud h3 b{margin-left:auto;font-size:20px;line-height:1.2;font-weight:600;color:#efefef}
.eco-hud canvas{display:block;width:100%;height:${TALL}px;margin:4px 0 2px;touch-action:none}
.eco-hud p{display:flex;justify-content:space-between;margin:0;color:#9c9c9c}
.eco-hud p span:last-child{color:#efefef;font-variant-numeric:tabular-nums}
.eco-hud summary{color:#9c9c9c;cursor:pointer}
.eco-hud .full{color:#fab219}
`;

const number = (n) => Math.round(n).toLocaleString('en-US');
const short = (n) => (n >= 10000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : number(n));
const percent = (share) => (Number.isFinite(share) ? `${Math.round(share * 100)} %` : '–');
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Each kind: its colour, its most, and its rows (what they are called, by the key `look` gives them). */
const KINDS = [
  {
    key: 'animals', name: 'Animals', color: '#338ced', most: MAX_ANIMALS,
    rows: {
      species: 'Species, about', born: 'Born a minute', starved: 'Starved a minute', energy: 'Energy, average', hungry: 'Looking for food',
      age: 'Age, average',
    },
  },
  {
    key: 'hunters', name: 'Of them, eat meat', color: '#e76624', most: Infinity,
    rows: { killed: 'Killed by them a minute', bodies: 'Bodies lying about' },
  },
  {
    key: 'plants', name: 'Plants', color: '#0aac23', most: MAX_PLANTS,
    rows: {
      kinds: 'Species, about', sprouted: 'Sprouted a minute', dropped: 'Seeds in dung a minute', throve: 'Of those, sprouted', eaten: 'Eaten whole a minute', withered: 'Withered a minute', life: 'Grown, average',
      covered: 'Good soil with a plant', spent: 'Good soil spent',
    },
  },
];

/** The traits, averaged over a sample: what the genes made of them at the start, and make now. */
const TRAITS = [
  { name: 'Size', of: Animal, column: () => AnimalState.radius, unit: 'px', digits: 1 },
  { name: 'Speed', of: Animal, column: () => AnimalState.speed, unit: 'px/s' },
  { name: 'Sight', of: Animal, column: () => AnimalState.sight, unit: 'px' },
  { name: 'Digestion', of: Animal, column: () => AnimalState.digests, share: true },
  { name: 'Taste for meat', of: Animal, column: () => AnimalState.meat, share: true },
  { name: 'Boldness', of: Animal, column: () => AnimalState.bold, share: true },
  { name: 'Fear', of: Animal, column: () => AnimalState.fear, share: true },
  { name: 'Resists poison', of: Animal, column: () => AnimalState.resists, share: true },
  { name: 'Plant size', of: Plant, column: () => PlantState.size, share: true },
  { name: 'Plant poison', of: Plant, column: () => PlantState.defence, share: true },
  { name: 'Seeds at a time', of: Plant, column: () => PlantState.seeds, digits: 1 },
  { name: 'Seeds go', of: Plant, column: () => PlantState.reach, unit: 'px' },
];
/** Seconds from one count of the species to the next, and how many genomes it compares. */
const KINDS_EVERY = 5;
const KINDS_SAMPLE = 260;

export class Hud {
  constructor() {
    this.nextMs = 0;
    this.looks = []; // the last WINDOW counts, for the rates
    this.points = []; // { s, animals, hunters, plants } since the start
    this.step = 1; // looks a point stands for
    this.waited = 0;
    this.hover = -1;
    this.first = null; // the traits' averages at the start
    this.kinds = { species: 0, kinds: 0, at: -Infinity };
    this.plots = goodPlots();
    this.cells = {};
    this.charts = [];
    this.build();
  }

  build() {
    const root = document.createElement('div');
    root.className = 'eco-hud';
    const style = document.createElement('style');
    style.textContent = CSS;
    const header = document.createElement('header');
    this.time = document.createElement('span');
    const fold = document.createElement('button');
    fold.type = 'button';
    fold.textContent = 'Hide';
    fold.onclick = () => { fold.textContent = root.classList.toggle('shut') ? 'Show' : 'Hide'; };
    header.append(this.time, fold);
    root.append(style, header);
    for (const kind of KINDS) {
      const section = document.createElement('section');
      const title = document.createElement('h3');
      const dot = document.createElement('i');
      dot.style.background = kind.color;
      const count = document.createElement('b');
      title.append(dot, kind.name, count);
      this.cells[kind.key] = count;
      const canvas = document.createElement('canvas');
      const ratio = Math.min(3, window.devicePixelRatio || 1);
      canvas.width = WIDE * ratio;
      canvas.height = TALL * ratio;
      canvas.getContext('2d').scale(ratio, ratio);
      canvas.onpointermove = (event) => {
        this.hover = event.offsetX / canvas.clientWidth;
        this.draw();
      };
      canvas.onpointerleave = () => {
        this.hover = -1;
        this.draw();
      };
      this.charts.push({ kind, canvas });
      section.append(title, canvas);
      for (const [key, name] of Object.entries(kind.rows)) {
        const row = document.createElement('p');
        const label = document.createElement('span');
        label.textContent = name;
        this.cells[key] = document.createElement('span');
        row.append(label, this.cells[key]);
        section.append(row);
      }
      root.append(section);
    }
    const section = document.createElement('section');
    const details = document.createElement('details');
    // Open where it fits.
    details.open = innerHeight > 940;
    const title = document.createElement('summary');
    title.textContent = 'Traits, average: at the start → now';
    details.append(title);
    section.append(details);
    this.traits = TRAITS.map(({ name }) => {
      const row = document.createElement('p');
      const label = document.createElement('span');
      label.textContent = name;
      const value = document.createElement('span');
      row.append(label, value);
      details.append(row);
      return value;
    });
    root.append(section);
    document.body.append(root);
    this.root = root;
  }

  remove() {
    this.root.remove();
  }

  /** Each frame; it works once a second. */
  update() {
    const now = performance.now();
    if (now < this.nextMs) return;
    this.nextMs = now + EVERY_MS;
    const look = this.look();
    if (look.s - this.kinds.at >= KINDS_EVERY) this.countKinds(look.s);
    this.showTraits();
    this.keep(look);
    this.show(look);
    this.draw();
  }

  countKinds(at) {
    this.kinds = {
      at,
      species: species(Animal, Genomes.animals, ANIMAL_GENES),
      kinds: species(Plant, Genomes.plants, PLANT_GENES),
    };
  }

  showTraits() {
    const now = TRAITS.map(({ of, column }) => {
      const values = column();
      let sum = 0;
      return each(of, (i) => { sum += values[i]; }, (n) => sum / n);
    });
    this.first ??= now;
    now.forEach((value, k) => {
      const { share, unit = '', digits = 0 } = TRAITS[k];
      const say = (v) => (!Number.isFinite(v) ? '–' : share ? `${Math.round(v * 100)}` : v.toFixed(digits));
      this.traits[k].textContent = `${say(this.first[k])} → ${say(value)} ${share ? '%' : unit}`;
    });
  }

  look() {
    const s = Time.simNowMs / 1000;
    const look = { s, ...count(), plants: Plant.activeCount, ...sampleAnimals(), life: sampleLife(), ...this.soil(s | 0) };
    for (const key of COUNTED) look[key] = Census[key].load();
    return look;
  }

  /** Of the good soil: the share with a plant, and how much of it is spent. */
  soil(second) {
    let covered = 0;
    let spent = 0;
    for (const plot of this.plots) {
      covered += plantOn(plot) >= 0 ? 1 : 0;
      spent += spentAt(plot, second);
    }
    return { covered: covered / this.plots.length, spent: spent / this.plots.length };
  }

  keep(look) {
    this.looks.push(look);
    if (this.looks.length > WINDOW + 1) this.looks.shift();
    if (++this.waited < this.step && this.points.length > 0) return;
    this.waited = 0;
    this.points.push({ s: look.s, animals: look.animals, hunters: look.hunters, plants: look.plants });
    if (this.points.length < MOST_POINTS) return;
    this.points = this.points.filter((_, k) => k % 2 === 0);
    this.step *= 2;
  }

  show(look) {
    const before = this.looks[0];
    const minutes = (look.s - before.s) / 60;
    const rate = (key) => (minutes > 0 ? number((look[key] - before[key]) / minutes) : '–');
    this.time.textContent = `Time ${clock(look.s)}`;
    const text = {
      energy: percent(look.energy), hungry: percent(look.hungry), age: Number.isFinite(look.age) ? clock(look.age) : '–',
      species: number(this.kinds.species), kinds: number(this.kinds.kinds), life: percent(look.life), covered: percent(look.covered), spent: percent(look.spent), bodies: number(look.bodies),
    };
    for (const key of COUNTED) text[key] = rate(key);
    for (const { key, most } of KINDS) {
      const full = look[key] >= most * 0.99;
      // At its pool's limit it is the limit that holds them, not the land: say so.
      text[key] = full ? `${number(look[key])} (limit)` : number(look[key]);
      this.cells[key].className = full ? 'full' : '';
    }
    for (const [key, value] of Object.entries(text)) this.cells[key].textContent = value;
  }

  draw() {
    for (const { kind, canvas } of this.charts) chart(canvas.getContext('2d'), this.points, kind, this.hover);
  }
}

/** One kind's count since the start, from 0 to the most there were; the pointer reads a moment off it. */
function chart(g, points, { key, color }, hover) {
  g.clearRect(0, 0, WIDE, TALL);
  g.font = '10px system-ui, sans-serif';
  const top = 13;
  const floor = TALL - 1.5;
  g.strokeStyle = '#474747';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(0, TALL - 0.5);
  g.lineTo(WIDE, TALL - 0.5);
  g.stroke();
  if (points.length < 2) return;
  const first = points[0].s;
  const span = points.at(-1).s - first || 1;
  const most = Math.max(1, ...points.map((p) => p[key]));
  const x = (p) => ((p.s - first) / span) * (WIDE - 5) + 1;
  const y = (p) => floor - (p[key] / most) * (floor - top - 3);
  g.strokeStyle = color;
  g.lineWidth = 2;
  g.lineJoin = g.lineCap = 'round';
  g.beginPath();
  for (const p of points) g.lineTo(x(p), y(p));
  g.stroke();
  g.fillStyle = '#9c9c9c';
  g.textBaseline = 'top';
  if (hover < 0) {
    g.textAlign = 'left';
    g.fillText(`peak ${short(most)}`, 0, 0);
    const last = points.at(-1);
    g.fillStyle = color;
    g.beginPath();
    g.arc(x(last), y(last), 3, 0, Math.PI * 2);
    g.fill();
    return;
  }
  const at = first + Math.min(1, Math.max(0, hover)) * span;
  const near = points.reduce((a, b) => (Math.abs(b.s - at) < Math.abs(a.s - at) ? b : a));
  g.fillStyle = '#efefef';
  g.textAlign = 'left';
  g.fillText(`${number(near[key])} at ${clock(near.s)}`, 0, 0);
  g.strokeStyle = '#9c9c9c';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(Math.round(x(near)) + 0.5, top);
  g.lineTo(Math.round(x(near)) + 0.5, floor);
  g.stroke();
  g.fillStyle = color;
  g.beginPath();
  g.arc(x(near), y(near), 4, 0, Math.PI * 2);
  g.fill();
}

/** Some of the land's good plots, the same all along. */
function goodPlots() {
  const plots = [];
  for (let tries = SAMPLE * 40; plots.length < SAMPLE && tries > 0; tries--) {
    const plot = plotAt(Math.random() * WORLD, Math.random() * WORLD);
    if (plot >= 0 && richness(plot) > 0.3) plots.push(plot);
  }
  return plots.length > 0 ? plots : [0];
}

/**
 * About how many species there are among a sample: each genome joins the first one of a group it could breed with, or starts a
 * group; groups of one or two are taken for chance.
 */
function species(Class, genomes, genes) {
  const ids = Class.getAllActive();
  const groups = [];
  const step = Math.max(1, ids.length / KINDS_SAMPLE);
  for (let k = 0; k < ids.length; k += step) {
    const row = (ids[k | 0] - Class.startIndex) * genes;
    const group = groups.find((g) => apart(genomes, g.row, genomes, row, genes) < GENE_RULES.species);
    if (group) group.count++;
    else groups.push({ row, count: 1 });
  }
  return groups.filter((g) => g.count > 2 || ids.length < 20).length;
}

/** Every nth of a class's living, SAMPLE of them at most; returns what `ends` makes of how many. */
function each(Class, read, ends = (n) => n) {
  const ids = Class.getAllActive();
  const step = Math.max(1, Math.ceil(ids.length / SAMPLE));
  let n = 0;
  for (let k = 0; k < ids.length; k += step, n++) read(ids[k]);
  return ends(n);
}

/** The living, one by one: how many, and how many of them hunt. */
function count() {
  const { dead, hunts } = AnimalState;
  let animals = 0;
  let hunters = 0;
  for (const i of Animal.getAllActive()) {
    if (dead[i] === 1) continue;
    animals++;
    hunters += hunts[i];
  }
  return { animals, hunters, bodies: Census.bodies.load() };
}

function sampleAnimals() {
  const { energy, mass, eats, age, dead } = AnimalState;
  let share = 0;
  let hungry = 0;
  let years = 0;
  let n = 0;
  each(Animal, (i) => {
    if (dead[i] === 1) return;
    n++;
    share += energy[i] / (HOLDS * mass[i]);
    hungry += eats[i];
    years += age[i];
  });
  return { energy: share / n, hungry: hungry / n, age: years / n };
}

function sampleLife() {
  let life = 0;
  const n = each(Plant, (i) => { life += PlantState.life[i]; });
  return life / n;
}
