// walk.js: moves every animal by its velocity, every frame. One Walk is pinned to each logic worker and takes an even
// share of the animals; the deciding, which costs more, is the animals' own tick, once in ten frames.

import { Animal, AnimalState } from './animal.js';

const { GameObject, Transform } = WEED;

export class Walk extends GameObject {
  static components = [];

  onSpawned({ part = 0, parts = 1 } = {}) {
    // Plain fields: a pinned entity lives on one worker.
    this.part = part;
    this.parts = parts;
  }

  tick(dtRatio) {
    const animals = Animal.getAllActive();
    const n = animals.length;
    step(animals, Math.floor((n * this.part) / this.parts), Math.floor((n * (this.part + 1)) / this.parts), dtRatio / 60);
  }
}

function step(animals, from, to, s) {
  const { vx, vy } = AnimalState;
  for (let k = from; k < to; k++) {
    const i = animals[k];
    if (vx[i] !== 0 || vy[i] !== 0) Transform.moveBy(i, vx[i] * s, vy[i] * s);
  }
}
