// panel.js: how many there are and what they have become, the soil by what is in it, and what goes on in one plot (a click on it).

import { Field, plotAt } from './field.js';
import { Plant, PlantState, SPECIES } from './plant.js';
import { K, N, OLD_K, OLD_N, OLD_P, P, PH, SOIL_NUMBERS } from './soil.js';
import { VIEWS, paint } from './soilView.js';

const { Camera, Layer } = WEED;

const CSS = `
.plant-field{position:fixed;left:12px;top:44px;z-index:940;width:262px;box-sizing:border-box;padding:12px 14px;border-radius:8px;color:#efefef;
  background:rgba(25,25,25,.9);box-shadow:0 0 0 1px rgba(255,255,255,.1);font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;
  white-space:nowrap;user-select:none;max-height:calc(100vh - 56px);overflow-y:auto;scrollbar-width:thin}
.plant-field p{display:flex;justify-content:space-between;margin:0;color:#b4b4b4}
.plant-field b{font-weight:400;color:#efefef;font-variant-numeric:tabular-nums}
.plant-field label{display:grid;grid-template-columns:76px 1fr 46px;align-items:center;gap:8px;color:#b4b4b4}
.plant-field label b{text-align:right}
.plant-field input{width:100%;margin:0;accent-color:#8fc63f}
.plant-field section{border-top:1px solid #3a3a3a;margin-top:8px;padding-top:8px}
.plant-field h3{margin:0 0 4px;font-size:13px;font-weight:500;color:#efefef}
.plant-field .views{display:flex;gap:4px;margin-bottom:6px}
.plant-field button{font:inherit;color:#efefef;background:#3d3d3d;border:0;border-radius:5px;padding:3px 8px;cursor:pointer}
.plant-field button:hover{background:#505050}
.plant-field button[aria-pressed=true]{background:#8fc63f;color:#16210a}
.plant-field button:focus-visible{outline:2px solid #8fc63f;outline-offset:1px}
.plant-field .scale{height:8px;border-radius:4px}
.plant-field small{display:flex;justify-content:space-between;font-size:12px;color:#b4b4b4}
.plant-field .hint{color:#b4b4b4;white-space:normal}
@media (max-width:699px){.plant-field{left:0;right:0;top:auto;bottom:0;width:auto;max-height:42vh;border-radius:12px 12px 0 0}}
`;

const FIGURES = [
  ...SPECIES.map(({ name }) => `${name}s`), 'Fruits on them', 'Born a second', 'Generation, average', 'Sweet eggplants, average',
];
const SLIDERS = [
  { key: 'yearSeconds', name: 'A year lasts', least: 10, most: 300, step: 5, at: 60, say: (v) => (v < 60 ? `${v} s` : `${+(v / 60).toFixed(1)} min`) },
  { key: 'mutation', name: 'Mutation', least: 0, most: 1, step: 0.01, at: 0.2, say: (v) => `${Math.round(v * 100)} %` },
];
/** What may hold a plant back, by the column that says how much of it it has. */
const LACKS = { hasN: 'nitrogen', hasP: 'phosphorus', hasK: 'potassium', hasPh: 'the pH' };
const SAMPLE = 6000;

const make = (tag, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });
const percent = (v) => `${Math.round(v * 100)} %`;
const whole = (v) => Math.round(v).toLocaleString('en');
const rgb = (c) => `rgb(${c})`;

export class Panel {
  constructor() {
    this.root = make('div', 'plant-field');
    const figures = make('div');
    this.values = FIGURES.map((name) => this.row(figures, name));
    this.root.append(make('style', '', CSS), figures, this.soil(), this.plot(), this.sliders());
    this.view = null;
    this.chosen = -1;
    this.last = { at: performance.now(), born: 0 };
    document.body.append(this.root);
    // A click, not a drag.
    this.down = ({ clientX, clientY }) => {
      this.from = [clientX, clientY];
    };
    this.click = (event) => {
      const [x, y] = this.from ?? [NaN, NaN];
      if (Math.abs(event.clientX - x) + Math.abs(event.clientY - y) < 6 && !event.target.closest?.('.plant-field, button, .debug-ui-header')) this.choose(event);
    };
    addEventListener('pointerdown', this.down);
    addEventListener('click', this.click);
  }

  row(into, name) {
    const row = make('p', '', name);
    const value = make('b');
    row.append(value);
    into.append(row);
    return value;
  }

  soil() {
    const section = make('section');
    const views = make('div', 'views');
    this.scale = make('div', 'scale');
    this.ends = make('small');
    this.buttons = VIEWS.map((view) => {
      const button = make('button', '', view.name);
      button.type = 'button';
      button.title = view.full;
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => this.show(this.view === view ? null : view));
      views.append(button);
      return button;
    });
    this.scale.hidden = true;
    section.append(make('h3', '', 'See the soil'), views, this.scale, this.ends);
    return section;
  }

  plot() {
    const section = make('section');
    this.title = make('h3', '', 'One plot');
    this.about = make('div', 'hint', 'Click a plant to see how it is and what its soil has.');
    section.append(this.title, this.about);
    return section;
  }

  sliders() {
    const section = make('section');
    for (const { key, name, least, most, step, at, say } of SLIDERS) {
      const label = make('label');
      const input = Object.assign(make('input'), { type: 'range', min: least, max: most, step, value: at });
      const value = make('b', '', say(at));
      Field[key][0] = at;
      input.addEventListener('input', () => {
        Field[key][0] = +input.value;
        value.textContent = say(+input.value);
      });
      label.append(make('span', '', name), input, value);
      section.append(label);
    }
    return section;
  }

  /** The soil by one of VIEWS; null, as it is. */
  show(view) {
    this.view = view;
    this.buttons.forEach((button, k) => button.setAttribute('aria-pressed', String(VIEWS[k] === view)));
    this.scale.hidden = view === null;
    this.ends.replaceChildren();
    if (view !== null) {
      const { sour, color, full } = view;
      this.scale.style.background = sour ? `linear-gradient(90deg,${rgb(sour)},${rgb([200, 198, 190])},${rgb(color)})` : `linear-gradient(90deg,rgb(38,34,36),${rgb(color)})`;
      this.ends.append(...(sour ? ['Sour, 4.7', 'Limy, 8.3'] : [`${full}: none`, 'plenty']).map((text) => make('span', '', text)));
    }
    this.draw();
    Layer.get('soil').setUniform('uShown', view === null ? 0 : 1);
    // The plants, by a third, so that they do not hide it.
    Layer.get('entities').alpha = view === null ? 1 : 0.35;
  }

  draw() {
    if (this.view === null) return;
    paint(this.view, Field.view);
    Layer.get('soil').updateTexture('plots', Field.view);
  }

  choose({ clientX, clientY }) {
    const scale = (Camera.canvasWidth || innerWidth) / innerWidth;
    const x = Camera.centerX + ((clientX - innerWidth / 2) * scale) / Camera.zoom;
    const y = Camera.centerY + ((clientY - innerHeight / 2) * scale) / Camera.zoom;
    // A plant stands on the lower part of its plot, and its leaves are over the plot behind.
    const below = plotAt(x, y + 20);
    this.chosen = below >= 0 && Field.who.load(below) > 1 ? below : plotAt(x, y);
    this.tell();
  }

  /** How the chosen plot is. */
  tell() {
    if (this.chosen < 0) return;
    const { soil } = Field;
    const at = this.chosen * SOIL_NUMBERS;
    const i = Field.who.load(this.chosen) - 2;
    this.about.className = '';
    this.about.replaceChildren();
    const say = (name, value) => {
      this.row(this.about, name).textContent = value;
    };
    if (i >= 0) {
      const S = PlantState;
      const least = Object.keys(LACKS).reduce((a, b) => (S[b][i] < S[a][i] ? b : a));
      this.title.textContent = `${SPECIES[S.species[i]].name}, generation ${S.generation[i]}`;
      say('Age', S.age[i] > S.old[i] ? 'dying' : `${S.age[i].toFixed(1)} of ${S.old[i].toFixed(1)} years`);
      say('Held back by', S[least][i] > 0.9 ? 'nothing here' : `${LACKS[least]} (has ${percent(S[least][i])})`);
      say('Likes a pH of', `${S.ph[i].toFixed(1)}, give or take ${S.phStands[i].toFixed(1)}`);
      if (S.fixes[i] > 0) say('Nitrogen from the air', percent(S.fixes[i]));
    } else this.title.textContent = 'A bare plot';
    say('Nitrogen', percent(soil[at + N]));
    say('Phosphorus', percent(soil[at + P]));
    say('Potassium', percent(soil[at + K]));
    say('In organic matter', percent(soil[at + OLD_N] + soil[at + OLD_P] + soil[at + OLD_K]));
    say('pH', soil[at + PH].toFixed(1));
  }

  /** Once a second. */
  update() {
    const at = performance.now();
    const s = (at - this.last.at) / 1000;
    if (s < 1) return;
    const born = Field.born.load();
    const active = Plant.getAllActive();
    const n = active.length;
    const every = Math.max(1, Math.floor(n / SAMPLE));
    const kinds = SPECIES.map(() => 0);
    let [looked, fruits, generation, sweet] = [0, 0, 0, 0];
    for (let k = 0; k < n; k += every) {
      const i = active[k];
      looked++;
      kinds[PlantState.species[i]]++;
      fruits += PlantState.hangs[i];
      generation += PlantState.generation[i];
      if (PlantState.species[i] === 0) sweet += PlantState.sweet[i];
    }
    const all = n / Math.max(1, looked);
    [
      ...kinds.map((count) => whole(count * all)), whole(fruits * all), whole((born - this.last.born) / s),
      (generation / Math.max(1, looked)).toFixed(1), percent(sweet / Math.max(1, kinds[0])),
    ].forEach((text, k) => {
      this.values[k].textContent = text;
    });
    this.draw();
    this.tell();
    this.last = { at, born };
  }

  remove() {
    removeEventListener('pointerdown', this.down);
    removeEventListener('click', this.click);
    this.root.remove();
  }
}
