// buildings.js: what can be built, as data: what it costs, what it needs, how wide it stands and what it does.
//
// The pictures (img/<key>_<side>.png) were drawn by Gemini; each is shown at `scale`, its foot (`wide` × `deep` px of floor)
// centred `rise` px of picture over its lower edge.

import { ARM, FIRST_BUILDING } from './units.js';

const TOWER_GUN = { arm: ARM.GUN, range: 268, every: 130, damage: 8, sound: 'rifle' };
const BUNKER_GUN = { arm: ARM.SHELL, range: 318, every: 1800, damage: 96, area: 24 };
const COIL = { arm: ARM.BOLT, range: 290, every: 2300, damage: 170, area: 95, jumps: 7 };

/**
 * `cost` [food, wood, gold, oil]; `build` s; `power` made (+) or taken (-); `depot`: workers bring the harvest there. `wall`: its
 * pictures in walls.json: it is put by the cell, in a line, and paid by the piece (walls.js). `gate`: one of those that opens for
 * its own side.
 */
export const BUILDINGS = Object.freeze([
  { key: 'hq', sees: 9, name: 'Headquarters', about: 'Trains workers and takes the harvest in', size: [433, 425], scale: 0.56, wide: 226, deep: 84, rise: 92, health: 4200, cost: [0, 600, 600, 0], build: 60, power: 40, depot: true },
  { key: 'power', name: 'Power plant', about: '100 of power: without enough, everything slows down', size: [424, 366], scale: 0.42, wide: 168, deep: 62, rise: 74, health: 1000, cost: [0, 150, 40, 0], build: 9, power: 100 },
  { key: 'barracks', name: 'Barracks', about: 'Trains soldiers: with two, two squads at once', size: [316, 370], scale: 0.46, wide: 136, deep: 92, rise: 104, health: 1300, cost: [0, 220, 0, 0], build: 12, power: -20, needs: ['power'] },
  { key: 'depot', name: 'Supply depot', about: 'Workers bring the harvest here: put it by the fields', size: [416, 351], scale: 0.38, wide: 146, deep: 56, rise: 74, health: 900, cost: [0, 140, 0, 0], build: 8, power: -5, depot: true },
  { key: 'pump', name: 'Oil pump', about: 'Goes on an oil seep and never stops', size: [384, 347], scale: 0.3, wide: 104, deep: 40, rise: 62, health: 700, cost: [0, 120, 60, 0], build: 9, power: -10, needs: ['power'], onSeep: true, pumps: 3 },
  { key: 'factory', name: 'War factory', about: 'Builds vehicles: with two, two at once', size: [450, 353], scale: 0.52, wide: 210, deep: 78, rise: 78, health: 1900, cost: [0, 260, 260, 0], build: 18, power: -30, needs: ['barracks'] },
  { key: 'radar', name: 'Radar', about: 'Sees a third of the land; flamethrowers, launchers and air strikes', sees: 26, size: [308, 332], scale: 0.4, wide: 112, deep: 56, rise: 74, health: 900, cost: [0, 120, 240, 0], build: 15, power: -40, needs: ['barracks'] },
  { key: 'lab', name: 'Lab', about: 'Titans, and the big bomb', size: [403, 380], scale: 0.44, wide: 160, deep: 64, rise: 80, health: 1200, cost: [0, 200, 500, 160], build: 26, power: -60, needs: ['factory', 'radar'] },
  { key: 'tower', name: 'Guard tower', sees: 8, about: 'Machine guns: keeps soldiers away', size: [235, 385], scale: 0.32, wide: 62, deep: 40, rise: 58, health: 700, cost: [0, 120, 30, 0], build: 7, power: -5, needs: ['barracks'], weapon: TOWER_GUN, muzzle: [0, 82], defence: true },
  { key: 'bunker', name: 'Gun bunker', about: 'A tank\'s gun in concrete', size: [415, 316], scale: 0.32, wide: 118, deep: 66, rise: 92, health: 1500, cost: [0, 80, 220, 0], build: 12, power: -15, needs: ['factory'], weapon: BUNKER_GUN, muzzle: [0, 48], defence: true, turret: 'bunker' },
  { key: 'coil', name: 'Coil tower', about: 'Lightning that jumps from one to the next', size: [204, 406], scale: 0.38, wide: 68, deep: 40, rise: 44, health: 900, cost: [0, 0, 320, 120], build: 16, power: -75, needs: ['radar'], weapon: COIL, muzzle: [0, 118], defence: true },
  { key: 'woodwall', name: 'Wooden wall', about: 'Drag to put it, a piece every 32 px. Whoever stands at it shoots over it', wall: 'wood', size: [64, 118], scale: 0.5, wide: 32, deep: 32, rise: 32, health: 420, cost: [0, 8, 0, 0], power: 0, defence: true },
  { key: 'wall', name: 'Concrete wall', about: 'Seven times as hard as the wooden one; it can be put over it', wall: 'concrete', size: [64, 118], scale: 0.5, wide: 32, deep: 32, rise: 32, health: 3000, cost: [0, 0, 14, 0], power: 0, needs: ['barracks'], defence: true },
  { key: 'woodgate', name: 'Wooden gate', about: 'Goes down for your own, and for nobody else. Click on a wall, or where it should be', wall: 'wood', gate: true, size: [64, 118], scale: 0.5, wide: 32, deep: 32, rise: 32, health: 600, cost: [0, 20, 0, 0], power: 0, defence: true },
  { key: 'gate', name: 'Steel gate', about: 'Goes down for your own, and for nobody else. As hard as a concrete wall', wall: 'concrete', gate: true, size: [64, 118], scale: 0.5, wide: 32, deep: 32, rise: 32, health: 3000, cost: [0, 0, 30, 0], power: 0, needs: ['barracks'], defence: true },
]);
export const building = (key) => BUILDINGS.findIndex((b) => b.key === key);
export const kindOfBuilding = (b) => FIRST_BUILDING + b;

/** What falls from the sky, once a building stands: `load` s to be ready again. */
export const POWERS = Object.freeze([
  { key: 'napalm', name: 'Napalm', about: 'A line of fire', needs: 'radar', load: 130, icon: 'napalm' },
  { key: 'strike', name: 'Air strike', about: 'Eleven bombs in a row', needs: 'radar', load: 190, icon: 'strike' },
  { key: 'big', name: 'Big One', about: 'One bomb is enough', needs: 'lab', load: 360, icon: 'big' },
]);
