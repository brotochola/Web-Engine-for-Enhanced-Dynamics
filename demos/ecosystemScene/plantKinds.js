// plantKinds.js: how a plant looks, by the climate where it sprouts. Until plants have genes it is looks alone: they all live by
// the same rules (rules.js).

import { Land, WARM, WET, cellAt } from './land.js';

const IMG = '/demos/ecosystemScene/img/';
const CORN = '/demos/survivorsScene/img/';

/** The pictures, by texture name. The corn is Cops & Crops'. */
export const plantTextures = {
  ...Object.fromEntries(['wheat', 'tuft', 'sunflower1', 'sunflower2', 'sunflower3'].map((name) => [name, `${IMG}${name}.png`])),
  ...Object.fromEntries(['corn1', 'corn2', 'corn3', 'corn_dry'].map((name) => [name, `${CORN}${name}.png`])),
};

/** `scale` full grown; `foot` is how far down its picture it stands. */
const KINDS = {
  corn: { pictures: ['corn1', 'corn2', 'corn3'], scale: 0.66, foot: 0.98, tint: 0xffffff },
  dryCorn: { pictures: ['corn_dry'], scale: 0.62, foot: 0.98, tint: 0xffffff },
  sunflower: { pictures: ['sunflower1', 'sunflower2', 'sunflower3'], scale: 0.6, foot: 0.97, tint: 0xffffff },
  wheat: { pictures: ['wheat'], scale: 0.8, foot: 0.95, tint: 0xffffff },
  greenWheat: { pictures: ['wheat'], scale: 0.8, foot: 0.95, tint: 0xbcff84 },
  tuft: { pictures: ['tuft'], scale: 0.9, foot: 0.95, tint: 0xd8ecff },
};

/** The kind that grows at (x, y); `chance`, 0 to 1, blurs where one gives way to another. */
export function kindAt(x, y, chance) {
  const cell = cellAt(x, y) * 4;
  const blur = (chance - 0.5) * 0.12;
  const wet = Land.cells[cell + WET] / 255 + blur;
  const warm = Land.cells[cell + WARM] / 255 - blur;
  if (warm < 0.5) return KINDS.tuft;
  if (wet > 0.66) return warm > 0.66 ? KINDS.corn : KINDS.greenWheat;
  if (wet > 0.5) return warm > 0.72 ? KINDS.sunflower : KINDS.greenWheat;
  return wet > 0.4 ? KINDS.wheat : KINDS.dryCorn;
}
