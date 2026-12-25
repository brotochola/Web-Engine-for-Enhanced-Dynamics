// panel.js: how many there are and what they have become on average, and the length of the year.

import { Field } from './field.js';
import { Plant, PlantState } from './plant.js';

const CSS = `
.plant-field{position:fixed;left:12px;top:44px;z-index:940;width:236px;box-sizing:border-box;padding:12px 14px;border-radius:8px;color:#efefef;
  background:rgba(25,25,25,.88);box-shadow:0 0 0 1px rgba(255,255,255,.1);font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;
  white-space:nowrap;user-select:none}
.plant-field p{display:flex;justify-content:space-between;margin:0;color:#b4b4b4}
.plant-field b{font-weight:400;color:#efefef;font-variant-numeric:tabular-nums}
.plant-field label{display:grid;grid-template-columns:76px 1fr 46px;align-items:center;gap:8px;color:#b4b4b4}
.plant-field label b{text-align:right}
.plant-field input{width:100%;margin:0;accent-color:#8fc63f}
.plant-field hr{border:0;border-top:1px solid #3a3a3a;margin:8px 0}
`;

const ROWS = ['Plants', 'Fruits on them', 'Born a second', 'Fruits fallen a second', 'Generation, average', 'Sweet, average', 'Poison, average'];
const SLIDERS = [
  { key: 'yearSeconds', name: 'A year lasts', least: 10, most: 300, step: 5, at: 60, say: (v) => (v < 60 ? `${v} s` : `${+(v / 60).toFixed(1)} min`) },
  { key: 'mutation', name: 'Mutation', least: 0, most: 1, step: 0.01, at: 0.2, say: (v) => `${Math.round(v * 100)} %` },
];
const SAMPLE = 3000;

const make = (tag, text = '') => Object.assign(document.createElement(tag), { textContent: text });

export class Panel {
  constructor() {
    this.root = Object.assign(make('div'), { className: 'plant-field' });
    this.root.append(make('style', CSS));
    this.values = ROWS.map((name) => {
      const row = make('p');
      const value = make('b');
      row.append(name, value);
      this.root.append(row);
      return value;
    });
    this.root.append(make('hr'));
    for (const { key, name, least, most, step, at, say } of SLIDERS) {
      const label = make('label');
      const input = Object.assign(make('input'), { type: 'range', min: least, max: most, step, value: at });
      const value = make('b', say(at));
      Field[key][0] = at;
      input.addEventListener('input', () => {
        Field[key][0] = +input.value;
        value.textContent = say(+input.value);
      });
      label.append(make('span', name), input, value);
      this.root.append(label);
    }
    this.last = { at: performance.now(), born: 0, fell: 0 };
    document.body.append(this.root);
  }

  /** Once a second. */
  update() {
    const at = performance.now();
    const s = (at - this.last.at) / 1000;
    if (s < 1) return;
    const born = Field.born.load();
    const fell = Field.fell.load();
    const active = Plant.getAllActive();
    const n = active.length;
    const every = Math.max(1, Math.floor(n / SAMPLE));
    let [looked, fruits, generation, sweet, poison] = [0, 0, 0, 0, 0];
    for (let k = 0; k < n; k += every) {
      const i = active[k];
      looked++;
      fruits += PlantState.hangs[i];
      generation += PlantState.generation[i];
      sweet += PlantState.sweet[i];
      poison += PlantState.poison[i];
    }
    const mean = (sum) => sum / Math.max(1, looked);
    const whole = (v) => Math.round(v).toLocaleString('en');
    const shown = [
      whole(n), `about ${whole(mean(fruits) * n)}`, whole((born - this.last.born) / s), whole((fell - this.last.fell) / s),
      mean(generation).toFixed(1), `${Math.round(mean(sweet) * 100)} %`, `${Math.round((mean(poison) / 0.3) * 100)} %`,
    ];
    shown.forEach((text, k) => {
      this.values[k].textContent = text;
    });
    this.last = { at, born, fell };
  }

  remove() {
    this.root.remove();
  }
}
