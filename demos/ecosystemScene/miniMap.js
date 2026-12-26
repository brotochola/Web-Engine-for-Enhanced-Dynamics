// miniMap.js: the whole land, small, for the panel: where one kind of animal or plant lives, and what of it is on the screen. A
// click on it goes there.

import { Animal, AnimalState } from './animal.js';
import { KINDS } from './changes.js';
import { FERTILE, FRESH, HEIGHT, Land, ROCK, SEA, WET, WORLD } from './land.js';
import { LAND_SIDE } from './params.js';
import { Plant, PlantState } from './plant.js';

const { Camera, Transform } = WEED;

/** Points a side of its picture. */
const POINTS = 256;
const ANIMAL = [255, 196, 84];
const PLANT = [176, 240, 120];

/** The land with nobody on it. */
function ground() {
  const picture = new ImageData(POINTS, POINTS);
  for (let p = 0; p < POINTS * POINTS; p++) {
    const c = Math.floor(((p % POINTS) + 0.5) * (LAND_SIDE / POINTS));
    const r = Math.floor((Math.floor(p / POINTS) + 0.5) * (LAND_SIDE / POINTS));
    const cell = (r * LAND_SIDE + c) * 4;
    const { cells } = Land;
    const height = cells[cell + HEIGHT];
    const good = cells[cell + FERTILE] / 255;
    const colour = cells[cell + WET] === FRESH ? [58, 104, 128] : height < SEA ? [22, 34, 50] : height >= ROCK ? [96, 94, 96] : [66 - good * 18, 62 + good * 22, 48];
    picture.data.set([...colour, 255], p * 4);
  }
  return picture;
}

export class MiniMap {
  constructor() {
    this.canvas = Object.assign(document.createElement('canvas'), { className: 'mini', width: POINTS, height: POINTS, title: 'Click to go there' });
    this.canvas.addEventListener('click', (event) => {
      const { left, top, width, height } = this.canvas.getBoundingClientRect();
      Camera.centerOn(((event.clientX - left) / width) * WORLD, ((event.clientY - top) / height) * WORLD);
      this.draw(this.kind);
    });
    this.ground = null;
    this.kind = 0;
  }

  /** Where kind k (changes.js) is now. */
  draw(k) {
    this.kind = k;
    this.ground ??= ground();
    const { species, animal } = KINDS[k];
    const picture = new ImageData(new Uint8ClampedArray(this.ground.data), POINTS);
    const state = animal ? AnimalState : PlantState;
    const colour = animal ? ANIMAL : PLANT;
    const scale = POINTS / WORLD;
    for (const i of (animal ? Animal : Plant).getAllActive()) {
      if (state.species[i] !== species || (animal && state.dead[i] === 1)) continue;
      const x = Math.floor(Transform.x[i] * scale);
      const y = Math.floor(Transform.y[i] * scale);
      // An animal is a cross, to be seen at all.
      const spots = animal ? [[0, 0, 1], [1, 0, 0.6], [-1, 0, 0.6], [0, 1, 0.6], [0, -1, 0.6]] : [[0, 0, 0.7]];
      for (const [dx, dy, much] of spots) {
        if (x + dx < 0 || x + dx >= POINTS || y + dy < 0 || y + dy >= POINTS) continue;
        const at = ((y + dy) * POINTS + x + dx) * 4;
        for (let c = 0; c < 3; c++) picture.data[at + c] += (colour[c] - picture.data[at + c]) * much;
      }
    }
    const g = this.canvas.getContext('2d');
    g.putImageData(picture, 0, 0);
    // What is on the screen.
    const wide = (innerWidth / Camera.zoom) * scale;
    const high = (innerHeight / Camera.zoom) * scale;
    g.strokeStyle = '#fff';
    g.strokeRect(Camera.centerX * scale - wide / 2, Camera.centerY * scale - high / 2, wide, high);
  }
}
