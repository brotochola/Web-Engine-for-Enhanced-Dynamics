// plant.js: plants stand where the land is good and grow by how good it is, to their full size.
//
// A plant is an entity with no sprite: a decoration is its picture. The spatial grid holds only what has a sprite or a
// collider, so it is left to the animals, and 200 000 things that never move are not binned again every frame. Whoever
// looks for plants asks Decoration.queryCircle.

import { fertility } from './land.js';

const { GameObject, Component, Decoration, Transform, rng } = WEED;

const TICK_EVERY = 20;
/** Seconds the best soil takes to grow one. */
const GROWS_IN = 40;
const LEAST_SHARE = 0.25;
const PICTURE = '_whiteCircle_64x64';
const PICTURE_PX = 64;

export class PlantState extends Component {
  static ARRAY_SCHEMA = {
    energy: Float32Array, // 0 to 1, of what it holds full grown
    growth: Float32Array, // energy a second, by its soil
    full: Float32Array, // its picture's scale full grown
    picture: Int32Array, // its decoration, -1 for none
  };
}

export class Plant extends GameObject {
  static components = [PlantState];
  static tickInterval = TICK_EVERY;

  static onSpawned(i) {
    const x = Transform.x[i];
    const y = Transform.y[i];
    const soil = fertility(x, y);
    PlantState.energy[i] = 0.1 + rng() * 0.9;
    PlantState.growth[i] = (0.1 + 0.9 * soil) / GROWS_IN;
    PlantState.full[i] = (7 + soil * 6 + rng() * 3) / PICTURE_PX;
    const scale = scaleOf(i);
    // From straw to a deep green.
    const green = Math.round(150 - soil * 45 + rng() * 25);
    PlantState.picture[i] = Decoration.spawn({
      x, y, layer: 'plants', texture: PICTURE, scaleX: scale, scaleY: scale, anchorX: 0.5, anchorY: 0.5,
      tint: (Math.round(130 - soil * 100) << 16) | (green << 8) | 40,
    });
  }

  static onDespawned(i) {
    if (PlantState.picture[i] >= 0) Decoration.despawn(PlantState.picture[i]);
    PlantState.picture[i] = -1;
  }

  static tickAll(list, count, dtRatio) {
    const { energy, growth, picture } = PlantState;
    const s = (dtRatio * TICK_EVERY) / 60;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (energy[i] >= 1) continue;
      energy[i] = Math.min(1, energy[i] + growth[i] * s);
      if (picture[i] >= 0) Decoration.setScale(picture[i], scaleOf(i));
    }
  }
}

/** Its picture's scale, by its energy: the circle's area grows with it. */
function scaleOf(i) {
  return PlantState.full[i] * (LEAST_SHARE + (1 - LEAST_SHARE) * Math.sqrt(PlantState.energy[i]));
}
