// panel.js: how the plant is, what its genes made of it, where its sugar goes, and the controls. A click on a fruit eats it.

import { fruitColour, fruitShape } from '../ecosystemScene/flora.js';
import { BLOOM, Now, PHASES, SLOTS, Spot } from './shared.js';
import { eggplant } from '../ecosystemScene/herbarium.js';
import { GENES, bodyOf, typical } from '../ecosystemScene/species.js';

const { Camera } = WEED;

const CONTROLS = [
  { key: 'yearSeconds', name: 'A year lasts', least: 10, most: 300, at: 60, step: 5, say: (v) => (v < 60 ? `${v} s` : `${+(v / 60).toFixed(1)} min`) },
  { key: 'warm', name: 'Warmth', at: 0.78 },
  { key: 'wet', name: 'Water', at: 0.6 },
  { key: 'soil', name: 'Soil', at: 1 },
  { key: 'mutation', name: 'Mutation', at: 0.35 },
];

const PARTS = [
  { key: 'living', name: 'Living', color: '#8f9399' },
  { key: 'leaves', name: 'Leaves', color: '#5fae3a' },
  { key: 'flesh', name: 'Fruit', color: '#e39a2d' },
  { key: 'sweetness', name: 'Sweetness', color: '#e8679b' },
  { key: 'poison', name: 'Poison', color: '#8e74e8' },
];

const percent = (v) => `${Math.round(v * 100)} %`;
const ROWS = [
  { key: 'sweet', name: 'Sweet', say: percent },
  { key: 'poison', name: 'Bitter, poison', say: percent },
  { key: 'fruits', name: 'Fruits at a time', say: (v) => Math.round(v) },
  { key: 'fruitSize', name: 'Fruit size', say: percent },
  { key: 'size', name: 'Plant size', say: percent },
  { key: 'adult', name: 'Adult at', say: (v) => `${Math.round(v * 12)} months` },
  { key: 'old', name: 'Lives', say: (v) => `${v.toFixed(1)} years` },
  { key: 'warm', name: 'Likes warmth', say: percent },
  { key: 'wet', name: 'Likes water', say: percent },
];

const CSS = `
.one-plant{position:fixed;left:12px;top:44px;z-index:940;width:288px;box-sizing:border-box;padding:12px 14px;border-radius:8px;color:#efefef;
  background:rgba(25,25,25,.9);box-shadow:0 0 0 1px rgba(255,255,255,.1);font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;
  white-space:nowrap;max-height:calc(100vh - 56px);overflow-y:auto;scrollbar-width:thin;user-select:none}
.one-plant h2{margin:0;font-size:16px;font-weight:600}
.one-plant .state{margin:0;color:#b4b4b4}
.one-plant section{margin-top:8px;padding-top:8px;border-top:1px solid #3a3a3a}
.one-plant h3{margin:0 0 4px;font-size:13px;font-weight:500;color:#b4b4b4}
.one-plant .bar{display:flex;gap:2px;height:12px;border-radius:4px;overflow:hidden;background:#3a3a3a}
.one-plant .bar i{display:block;height:100%}
.one-plant .parts{display:grid;grid-template-columns:1fr 1fr;gap:1px 12px;margin-top:6px}
.one-plant .parts span{display:flex;align-items:center;gap:6px}
.one-plant .parts i{width:9px;height:9px;border-radius:2px;flex:none}
.one-plant .parts b{margin-left:auto;font-weight:400;font-variant-numeric:tabular-nums}
.one-plant .row{display:grid;grid-template-columns:1fr 70px 64px;align-items:center;gap:8px}
.one-plant .row b{font-weight:400;text-align:right;font-variant-numeric:tabular-nums}
.one-plant .row div{position:relative;height:4px;border-radius:2px;background:#454545}
.one-plant .row div i{position:absolute;top:-3px;width:10px;height:10px;margin-left:-5px;border-radius:50%;background:#efefef}
.one-plant .row div u{position:absolute;top:-3px;width:2px;height:10px;margin-left:-1px;background:#8f9399}
.one-plant label{display:grid;grid-template-columns:86px 1fr 50px;align-items:center;gap:8px}
.one-plant label b{font-weight:400;text-align:right;font-variant-numeric:tabular-nums}
.one-plant input{width:100%;margin:0;accent-color:#8fc63f}
.one-plant .buttons{display:flex;gap:6px;margin-top:8px}
.one-plant button{font:inherit;color:#efefef;background:#3d3d3d;border:0;border-radius:6px;padding:5px 8px;cursor:pointer}
.one-plant button:hover{background:#505050}
.one-plant button:focus-visible{outline:2px solid #8fc63f;outline-offset:1px}
.one-plant .line{display:flex;flex-wrap:wrap;gap:4px;min-height:22px}
.one-plant .line i{width:14px;border:1px solid rgba(0,0,0,.45);box-sizing:border-box}
.one-plant .said{min-height:18px;margin:6px 0 0;white-space:normal;color:#f3d27a}
@media (max-width:699px){.one-plant{left:0;right:0;top:auto;bottom:0;width:auto;max-height:50vh;border-radius:12px 12px 0 0}}
`;

const make = (tag, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

export class Panel {
  constructor() {
    this.root = make('div', 'one-plant');
    this.title = make('h2');
    this.state = make('p', 'state');
    this.said = make('p', 'said');
    this.quiet = 0; // when what it said goes
    this.seen = 0; // the generation on the panel
    this.body = {};
    this.middle = bodyOf(eggplant, typical(new Uint8Array(GENES)), 0, {});
    this.root.append(make('style', '', CSS), this.title, this.state, this.buttons(), this.said, this.sugar(), this.traits(), this.family(), this.controls());
    document.body.append(this.root);
    this.click = (event) => this.eatAt(event);
    addEventListener('click', this.click);
  }

  section(title) {
    const section = make('section');
    section.append(make('h3', '', title));
    return section;
  }

  sugar() {
    const section = this.section('Where its sugar goes');
    const bar = make('div', 'bar');
    const list = make('div', 'parts');
    this.parts = PARTS.map(({ name, color }) => {
      const piece = make('i');
      const line = make('span');
      const dot = make('i');
      const value = make('b');
      piece.style.background = dot.style.background = color;
      line.append(dot, name, value);
      bar.append(piece);
      list.append(line);
      return { piece, value };
    });
    section.append(bar, list);
    return section;
  }

  traits() {
    const section = this.section('What its genes made of it');
    this.rows = ROWS.map(({ key, name }) => {
      const row = make('div', 'row');
      const track = make('div');
      const mark = make('u');
      const dot = make('i');
      const value = make('b');
      mark.style.left = this.along(key, this.middle);
      track.append(mark, dot);
      row.append(make('span', '', name), track, value);
      section.append(row);
      return { dot, value };
    });
    return section;
  }

  along(key, body) {
    const [, least, most] = eggplant.traits[key];
    return `${((body[key] - least) / (most - least)) * 100}%`;
  }

  family() {
    const section = this.section('The fruit of each generation');
    this.line = make('div', 'line');
    section.append(this.line);
    return section;
  }

  controls() {
    const section = this.section('The place');
    for (const { key, name, least = 0, most = 1, at, step = 0.01, say = percent } of CONTROLS) {
      const label = make('label', '', '');
      const input = Object.assign(document.createElement('input'), { type: 'range', min: least, max: most, step, value: at });
      const value = make('b', '', say(at));
      Spot[key][0] = at;
      input.addEventListener('input', () => {
        Spot[key][0] = +input.value;
        value.textContent = say(+input.value);
      });
      label.append(make('span', '', name), input, value);
      section.append(label);
    }
    return section;
  }

  buttons() {
    const buttons = make('div', 'buttons');
    const button = (text, act) => {
      const one = make('button', '', text);
      one.type = 'button';
      one.addEventListener('click', act);
      buttons.append(one);
    };
    button('Next generation', () => Spot.wanted.store(1));
    button('Eat a fruit', () => this.eat(this.best()));
    button('Typical', () => Spot.wanted.store(2));
    return buttons;
  }

  /** The ripest one on the plant, or else on the ground. */
  best() {
    let best = -1;
    let most = -Infinity;
    for (let k = 0; k < SLOTS; k++) {
      if (Now.grown[k] < BLOOM) continue;
      const worth = Now.grown[k] + Now.ripe[k] - Now.rot[k] * 9;
      if (worth > most) [best, most] = [k, worth];
    }
    return best;
  }

  eatAt(event) {
    if (event.target.closest?.('.one-plant, button, .debug-ui-header')) return;
    const scale = (Camera.canvasWidth || innerWidth) / innerWidth;
    const x = Camera.centerX + ((event.clientX - innerWidth / 2) * scale) / Camera.zoom;
    const y = Camera.centerY + ((event.clientY - innerHeight / 2) * scale) / Camera.zoom;
    let best = -1;
    let least = 14 * 14;
    for (let k = 0; k < SLOTS; k++) {
      if (Now.grown[k] < BLOOM) continue;
      const dy = y - Now.y[k] - (Now.rot[k] > 0 ? 0 : 8);
      const d = (x - Now.x[k]) ** 2 + dy * dy;
      if (d < least) [best, least] = [k, d];
    }
    if (best >= 0) this.eat(best);
  }

  /** What an animal would get from it. */
  eat(k) {
    if (k < 0) {
      this.say('No fruit to eat yet.');
      return;
    }
    const { sweet, fruitSize } = this.body;
    const ripe = Math.min(1, Now.ripe[k]);
    const energy = Math.round(40 * Now.grown[k] * fruitSize * (0.35 + 1.4 * sweet * (0.3 + 0.7 * ripe)) * (1 - Math.min(1, Now.rot[k])));
    const taste = ripe < 0.5 ? 'sour, unripe' : Now.rot[k] > 0.4 ? 'rotting' : sweet > 0.6 ? 'very sweet' : sweet > 0.25 ? 'mild' : 'bland';
    this.say(`Eaten: ${energy} energy, ${taste}${ripe >= 1 ? ', with seeds' : ''}.`);
    Spot.bite.store(k + 1);
  }

  say(text) {
    this.said.textContent = text;
    this.quiet = performance.now() + 5000;
  }

  update() {
    if (this.quiet > 0 && performance.now() > this.quiet) {
      this.said.textContent = '';
      this.quiet = 0;
    }
    const generation = Now.generation[0];
    if (generation === 0) return;
    if (this.key !== `${generation} ${Now.genes}`) this.meet(generation);
    const phase = Now.phase[0];
    const starves = (phase === 1 || phase === 2) && Now.makes[0] < Now.living[0];
    this.state.textContent = phase === 0 ? PHASES[0] : `${starves ? 'Starving here' : PHASES[phase]}, ${Now.age[0].toFixed(1)} years old`;
    const all = PARTS.reduce((sum, { key }) => sum + (phase === 0 || phase === 3 ? 0 : Now[key][0]), 0);
    this.parts.forEach(({ piece, value }, k) => {
      const part = all > 0 ? Now[PARTS[k].key][0] / all : 0;
      piece.style.width = `${part * 100}%`;
      value.textContent = percent(part);
    });
  }

  /** Another plant. */
  meet(generation) {
    this.key = `${generation} ${Now.genes}`;
    bodyOf(eggplant, Now.genes, 0, this.body);
    this.title.textContent = `${eggplant.name}, generation ${generation}`;
    this.rows.forEach(({ dot, value }, k) => {
      const { key, say } = ROWS[k];
      dot.style.left = this.along(key, this.body);
      value.textContent = say(this.body[key]);
    });
    if (generation <= this.seen) this.line.replaceChildren();
    this.seen = generation;
    const fruit = make('i');
    fruit.title = `Generation ${generation}`;
    fruit.style.background = `#${fruitColour(this.body).toString(16).padStart(6, '0')}`;
    fruit.style.height = `${[14, 18, 22][fruitShape(this.body)]}px`;
    fruit.style.borderRadius = ['50%', '45% 45% 50% 50% / 35% 35% 60% 60%', '50% / 30%'][fruitShape(this.body)];
    this.line.append(fruit);
    if (this.line.childElementCount > 40) this.line.firstElementChild.remove();
  }

  remove() {
    removeEventListener('click', this.click);
    this.root.remove();
  }
}
