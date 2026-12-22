// towers.js: the eight towers as data: what each costs, what it does and what a level adds. No engine here.
//
// The pictures (img/<key>1.png, and <key>2.png from level 3) were drawn by Gemini. `anchor`: where the picture stands, a
// share of it; `muzzle`: where its fire comes out, px of world from there (to the left; a tower that aims right is
// mirrored).

export const MAX_LEVEL = 4;
/** From this level a tower wears its second picture. */
export const GROWN = 3;
/** World px a pixel of the pictures. */
export const TOWER_SCALE = 0.72;
/** Px between two towers' middles, and from a tower's middle to the road's edge, at least. */
export const APART = 72;
export const FROM_ROAD = 34;

/**
 * range: px; everyMs: between two attacks; damage: of each hit; count: shots at once, by level; area: px round the hit (or
 * half a beam's width); lastMs: how long an attack goes on.
 */
export const TOWERS = Object.freeze([
  {
    key: 'scarecrow', name: 'Scarecrow', about: 'Two guns, one cop at a time', price: 60, sound: 'rifle',
    range: 250, everyMs: 150, damage: 4, count: [1, 1, 2, 2], area: 0, lastMs: 0, anchor: [0.506, 0.769], muzzle: [-49, -41],
  },
  {
    key: 'tank', name: 'Water Tank', about: 'Soaks them: they go at half speed', price: 90, sound: 'water',
    range: 270, everyMs: 900, damage: 1, count: [1, 1, 2, 2], area: 46, lastMs: 2200, anchor: [0.5, 0.815], muzzle: [-28, -92],
  },
  {
    key: 'grill', name: 'The Asado', about: 'A flamethrower. Keep it by the road', price: 140, sound: '',
    range: 215, everyMs: 95, damage: 1.7, count: [1, 1, 1, 1], area: 0.3, lastMs: 0, anchor: [0.5, 0.789], muzzle: [-32, -83],
  },
  {
    key: 'silo', name: 'Silo Mortar', about: 'Shells that tear them apart, far off', price: 220, sound: 'mortar',
    range: 520, everyMs: 2700, damage: 26, count: [1, 1, 3, 4], area: 27, lastMs: 0, anchor: [0.494, 0.824], muzzle: [-24, -68],
  },
  {
    key: 'thresher', name: 'Thresher', about: 'Throws saw blades that come back', price: 260, sound: 'saw',
    range: 300, everyMs: 2100, damage: 11, count: [1, 2, 3, 4], area: 15, lastMs: 0, anchor: [0.5, 0.789], muzzle: [0, -59],
  },
  {
    key: 'pole', name: 'High Voltage', about: 'Lightning that jumps from one to the next', price: 340, sound: 'zap',
    range: 270, everyMs: 850, damage: 15, count: [7, 10, 15, 22], area: 0, lastMs: 0, anchor: [0.502, 0.872], muzzle: [0, -101],
  },
  {
    key: 'windmill', name: 'Laser Windmill', about: 'Red beams that sweep the road', price: 650, sound: 'laser',
    range: 340, everyMs: 5200, damage: 2.6, count: [1, 1, 2, 3], area: 5, lastMs: 3000, anchor: [0.504, 0.856], muzzle: [-11, -79],
  },
  {
    key: 'dish', name: 'The Dish', about: 'Calls fire down from orbit, anywhere', price: 1100, sound: 'orbital',
    range: 900, everyMs: 3600, damage: 60, count: [1, 1, 2, 4], area: 44, lastMs: 0, anchor: [0.501, 0.837], muzzle: [-11, -99],
  },
]);

export const towerIndex = (key) => TOWERS.findIndex((tower) => tower.key === key);

/** The numbers of tower `k` at `level` (from 1). */
export function towerStats(k, level) {
  const tower = TOWERS[k];
  const ups = level - 1;
  return {
    range: tower.range * (1 + 0.08 * ups),
    everyMs: tower.everyMs * 0.9 ** ups,
    damage: tower.damage * 1.62 ** ups,
    count: tower.count[ups],
    // A cone's width is an angle: it does not grow.
    area: tower.key === 'grill' ? tower.area : tower.area * (1 + 0.1 * ups),
    lastMs: tower.lastMs * (1 + 0.1 * ups),
  };
}

const round5 = (n) => Math.round(n / 5) * 5;
/** The next tower `k` costs a little more for each one that stands. */
export const priceOf = (k, standing) => round5(TOWERS[k].price * 1.08 ** standing);
/** From `level` to the next. */
export const upgradePrice = (k, level) => round5(TOWERS[k].price * [0.9, 1.9, 3.8][level - 1]);
/** What comes back for a tower that cost `spent`. */
export const sellPrice = (spent) => round5(spent * 0.65);

/** What the player does by hand: free, but each has to load again. */
export const POWERS = Object.freeze([
  { key: 'napalm', name: 'Napalm', about: 'A wall of fire across the road', hotkey: 'z', loadS: 35, icon: 1 },
  { key: 'strike', name: 'Air Strike', about: 'Eleven bombs along the road', hotkey: 'x', loadS: 55, icon: 3 },
  { key: 'big', name: 'The Big One', about: 'Stand back', hotkey: 'c', loadS: 150, icon: 5 },
]);
