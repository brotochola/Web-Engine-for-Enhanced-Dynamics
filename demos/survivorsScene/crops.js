// crops.js: the fields: corn, wheat and sunflowers, planted in rows. Every plant is a decoration, and a field takes what
// happens in it: the hero's feet leave a path, a beam mows it, a blast flattens it, and fire spreads through it.
//
// A plant that stands in front of the hero goes see-through, so the hero is never lost in the corn (the cops are).

import { FLOOR_Y, GRASS } from './params.js';

const { Decoration, SharedResource, Transform, rng } = WEED;

export const CROP = Object.freeze({ NONE: 0, STANDING: 1, DOWN: 2 });
/** Plants a field may have, all fields together. */
const MAX_PLANTS = 60000;
/** Every decoration of the scene: the grass, the plants and the loose things. */
export const MAX_DECORATIONS = GRASS + MAX_PLANTS + 6000;

/** What each decoration is, by its pool index: CROP.NONE for the grass and the rest. */
export class Crops extends SharedResource {
  /** In a scene for two (warScene) each page's own steps and blasts flatten its plants. */
  static networkSync = false;

  static schema = { state: { type: Uint8Array, length: MAX_DECORATIONS } };
}

/**
 * The plants: their pictures, the space between rows (y) and in a row (x), px, their scale and how far down the picture
 * they stand.
 */
export const PLANTS = Object.freeze({
  corn: { textures: ['corn1', 'corn2', 'corn3'], row: 17, gap: 13, scale: 0.72, anchorY: 0.98 },
  dryCorn: { textures: ['corn_dry', 'corn_dry', 'corn_dry', 'corn2'], row: 17, gap: 13, scale: 0.7, anchorY: 0.98 },
  wheat: { textures: ['gandalfhardcore_platformer_wheat_133_0'], row: 9, gap: 9, scale: 0.68, anchorY: 0.94 },
  greenWheat: { textures: ['gandalfhardcore_platformer_wheat_102_7'], row: 9, gap: 9, scale: 0.72, anchorY: 0.92 },
  sunflowers: {
    textures: ['cainos_village_props_tx_village_props_869_262', 'cainos_village_props_tx_village_props_899_257', 'cainos_village_props_tx_village_props_930_261'],
    row: 19, gap: 17, scale: 0.62, anchorY: 0.966,
  },
});

/** The farm's fields: what grows there and its rectangle on the floor (its middle, its width and depth, px). */
export const FIELDS = Object.freeze([
  { plant: 'wheat', x: 1180, y: 1010, w: 1050, h: 640 },
  { plant: 'corn', x: 3950, y: 960, w: 1150, h: 680 },
  { plant: 'sunflowers', x: 2580, y: 720, w: 820, h: 380 },
  { plant: 'corn', x: 1010, y: 2760, w: 900, h: 760 },
  { plant: 'greenWheat', x: 2700, y: 3240, w: 1000, h: 520 },
  { plant: 'wheat', x: 4170, y: 2750, w: 1000, h: 740 },
  { plant: 'dryCorn', x: 640, y: 1840, w: 560, h: 420 },
]);

/** Whether (x, y) is in a field, or nearer than `margin` px to one. */
export function inField(x, y, margin = 0) {
  return FIELDS.some((f) => Math.abs(x - f.x) < f.w / 2 + margin && Math.abs(y - f.y) < f.h / 2 + margin);
}

/** Plants every field of `fields` (on the page, as the scene starts). Returns how many plants. */
export function plantFields(random = rng, fields = FIELDS) {
  let planted = 0;
  for (const field of fields) {
    const plant = PLANTS[field.plant];
    const rows = Math.floor(field.h / plant.row);
    const columns = Math.floor(field.w / plant.gap);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        // A plant here and there did not come up; the edges are ragged.
        const edge = Math.min(r, rows - 1 - r, c, columns - 1 - c);
        if (random() < (edge < 2 ? 0.3 : 0.03) || planted >= MAX_PLANTS) continue;
        const scale = plant.scale * (0.86 + random() * 0.28);
        const id = Decoration.spawn({
          x: field.x - field.w / 2 + (c + 0.5 + (random() - 0.5) * 0.4) * plant.gap,
          y: field.y - field.h / 2 + (r + 0.5 + (random() - 0.5) * 0.25) * plant.row,
          texture: plant.textures[Math.floor(random() * plant.textures.length)],
          scaleX: random() < 0.5 ? scale : -scale,
          scaleY: scale,
          anchorX: 0.5,
          anchorY: plant.anchorY,
          sway: true,
          swaySkew: true,
          swayAmplitude: 0.03 + random() * 0.03,
          swayFrequency: 0.9 + random() * 0.8,
        });
        if (id < 0) return planted;
        Crops.state[id] = CROP.STANDING;
        planted++;
      }
    }
  }
  return planted;
}

const _found = new Uint32Array(2048);

/** Whether anything stands at (x, y): what a fire looks for to spread. */
export function cropsAt(x, y, radius) {
  const count = Decoration.queryCircle(x, y, radius, _found);
  for (let k = 0; k < count; k++) if (Crops.state[_found[k]] === CROP.STANDING) return true;
  return false;
}

/**
 * The plants round (x, y) go down: bent over the floor, away from the middle. `burnt` blackens them, those already down
 * too. Returns how many it felled.
 */
export function flatten(x, y, radius, burnt = false) {
  const count = Decoration.queryCircle(x, y, radius, _found);
  let felled = 0;
  for (let k = 0; k < count; k++) {
    const id = _found[k];
    const state = Crops.state[id];
    if (state === CROP.NONE) continue;
    if (burnt) Decoration.setTint(id, 0x3d342b);
    if (state === CROP.DOWN) continue;
    Crops.state[id] = CROP.DOWN;
    felled++;
    Decoration.setSway(id, false);
    Decoration.setAlpha(id, 1);
    Decoration.setScaleY(id, 0.16 + rng() * 0.12);
    Decoration.setSkew(id, (rng() - 0.5) * 2, 0);
    if (!burnt) Decoration.setTint(id, 0xc9bb9a);
  }
  return felled;
}

/** Beams and shots mow along a line: `width` px either side, from (x, y) along the unit vector (ux, uy). */
export function mow(x, y, ux, uy, length, width) {
  const step = width * 1.6;
  for (let along = step * 0.5; along < length; along += step) flatten(x + ux * along, y + uy * along, width);
}

// ---- the plants in front of the hero ----

const CLEAR_ALPHA = 0.28;
const _faded = new Set();
const _now = new Set();

/** Called every frame on the hero's thread: what stands in front of the hero is see-through, and comes back after. */
export function clearView(hero) {
  const count = Decoration.queryCircle(Transform.x[hero], Transform.y[hero] + 17 * FLOOR_Y, 21, _found);
  _now.clear();
  for (let k = 0; k < count; k++) {
    const id = _found[k];
    if (Crops.state[id] !== CROP.STANDING) continue;
    _now.add(id);
    if (!_faded.has(id)) Decoration.setAlpha(id, CLEAR_ALPHA);
  }
  for (const id of _faded) if (!_now.has(id) && Crops.state[id] === CROP.STANDING) Decoration.setAlpha(id, 1);
  _faded.clear();
  for (const id of _now) _faded.add(id);
}
