// marks.js: the ring under each selected unit: the engine's, a child of the unit, so it never trails it. Its colour says how the
// unit is: green, yellow, red.

import { ROLL } from './aim.js';
import { Unit } from './unit.js';
import { FIRST_BUILDING, FIRST_VEHICLE } from './units.js';

const { Component, GameObject, SpriteRenderer } = WEED;

export const RINGS = 5000;

export class RingState extends Component {
  static ARRAY_SCHEMA = { of: Int32Array, shows: Uint8Array };
}

const HUES = [0xff4a3a, 0xffd23a, 0x7dff6a];

export class Ring extends GameObject {
  static components = [SpriteRenderer, RingState];

  static onSpawned(i, { of = -1 } = {}) {
    RingState.of[i] = of;
    RingState.shows[i] = 255;
    const steel = Unit.kind[of] >= FIRST_VEHICLE;
    SpriteRenderer.setSprite(i, steel ? 'ring_steel' : 'ring_man');
    SpriteRenderer.setAnchor(i, 0.5, 0.5);
    const size = steel ? (Unit.radius[of] * 3.1) / 148 : 0.56;
    SpriteRenderer.setScale(i, size, size);
    // On the ground, under everybody; and seen by night.
    SpriteRenderer.setZIndex(i, -1);
    SpriteRenderer.setUnshaded(i, true);
  }

  static tickAll(list, count) {
    const { of, shows } = RingState;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const unit = of[i];
      if (Unit.chosen[unit] !== 1 || Unit.alive[unit] !== 1) {
        GameObject.despawn(i);
        continue;
      }
      const worn = Unit.health[unit] / Unit.full[unit];
      const hue = worn > 0.6 ? 2 : worn > 0.3 ? 1 : 0;
      if (hue === shows[i]) continue;
      shows[i] = hue;
      SpriteRenderer.setTint(i, HUES[hue]);
    }
  }
}

/** Selects `unit` (on the page): its ring comes up. */
export function choose(unit) {
  if (Unit.chosen[unit] === 1) return;
  Unit.chosen[unit] = 1;
  // A building has its corners drawn by the page.
  if (Unit.kind[unit] >= FIRST_BUILDING || Ring.activeCount >= RINGS - 8) return;
  Ring.spawn({ parent: unit, of: unit, localX: 0, localY: 0 });
}
export { ROLL };
