// units.js: the soldiers and the vehicles, their weapons and what they cost, as data. After the first Red Alert: riflemen,
// machine gunners, grenadiers, rocket soldiers and flamethrowers, and who mends people, tanks and buildings; a carrier, a light
// and a heavy tank, a titan with two guns, and a rocket launcher. The vehicles are one hull (demos/apcScene's) under five turrets.

/** What everything is paid with. */
export const GOODS = Object.freeze(['food', 'wood', 'gold', 'oil']);
export const FOOD = 0;
export const WOOD = 1;
export const GOLD = 2;
export const OIL = 3;

/** How thick a skin is. */
export const ARMOR = Object.freeze({ MAN: 0, LIGHT: 1, HEAVY: 2, BASE: 3 });
export const ARMORS = 4;

/** What a weapon throws; how it is fired is arms.js's. */
export const ARM = Object.freeze({ GUN: 0, GRENADE: 1, ROCKET: 2, FLAME: 3, SHELL: 4, MISSILE: 5, BOLT: 6, CRUSH: 7, BLOW: 8 });
/** The share of its damage each arm does to each ARMOR, [man, light, heavy, base]. */
export const VERSUS = [
  [1, 0.5, 0.16, 0.14], // GUN
  [1, 0.8, 0.45, 1], // GRENADE
  [0.4, 1.3, 1.25, 1], // ROCKET
  [1.2, 0.5, 0.2, 1.1], // FLAME
  [0.6, 1, 1, 0.75], // SHELL
  [0.7, 0.9, 0.6, 1.5], // MISSILE
  [1.2, 1.2, 1, 0.5], // BOLT
  [1, 0, 0, 0], // CRUSH
  [1, 0.3, 0.1, 0.3], // BLOW
];

/**
 * `range` px; `every` ms from one attack to the next; `burst` shots in one; `damage` a shot; `area` px of its blast;
 * `least` px: nearer than this it cannot fire.
 */
/** By rank (Unit.rank): seconds of fighting it takes, and what its shots do more. */
export const RANKS = Object.freeze([{ after: 0, hits: 1 }, { after: 34, hits: 1.25 }, { after: 100, hits: 1.6 }]);
/** `weapon.ranks`: the weapon as each rank fires it. Again whenever its numbers change (knobs.js). */
export function rankWeapon(weapon) {
  const { ranks: _, ...plain } = weapon;
  weapon.ranks.forEach((it, k) => Object.assign(it, plain, { damage: weapon.damage * RANKS[k].hits }));
}
function ranked(weapon) {
  const one = { ...weapon, ranks: RANKS.map(() => ({})) };
  rankWeapon(one);
  return one;
}
/** A worker's tool. Near a wall it is nearer than its reach says (soldier.js). */
const TOOL = ranked({ arm: ARM.BLOW, range: 13, every: 710, damage: 9 });
const RIFLE = ranked({ arm: ARM.GUN, range: 178, every: 1150, damage: 6.5, sound: 'rifle' });
const MACHINE_GUN = ranked({ arm: ARM.GUN, range: 214, every: 700, damage: 6.5, sound: 'rifle' });
const GRENADE = ranked({ arm: ARM.GRENADE, range: 160, every: 2100, damage: 40, area: 22 });
const BAZOOKA = ranked({ arm: ARM.ROCKET, range: 236, every: 3000, damage: 78, area: 15 });
const FLAMES = ranked({ arm: ARM.FLAME, range: 98, every: 120, damage: 7.5, area: 0.16 });
const TWIN_MG = ranked({ arm: ARM.GUN, range: 220, every: 150, damage: 7, sound: 'rifle' });
const LIGHT_CANNON = ranked({ arm: ARM.SHELL, range: 240, every: 1500, damage: 46, area: 17 });
const HEAVY_CANNON = ranked({ arm: ARM.SHELL, range: 262, every: 2000, damage: 92, area: 22 });
const TWO_CANNONS = ranked({ arm: ARM.SHELL, range: 280, every: 1250, damage: 104, area: 26 });
const LAUNCHER = ranked({ arm: ARM.MISSILE, range: 620, least: 170, every: 7500, burst: 8, damage: 52, area: 34 });

/**
 * The soldiers. `look`: their characters, less the side's name (lpc/<side>-<look>.lpc); `gun`: whose actions they use;
 * `cost` [food, wood, gold, oil] for a squad of `squad`, trained in `train` s; `needs`: the building it takes. `mends`: who
 * has no weapon and mends its own: `what` ('men', 'steel' or 'base'), `amount` of health to each of `most` at a time, `every`
 * ms, `range` px away; and it goes to whoever is hurt within `sight`.
 */
export const SOLDIERS = Object.freeze([
  { key: 'worker', name: 'Workers', about: 'Harvest crops, fell trees and dig gold; and hit with their tools', look: ['workman', 'workwoman'], gun: null, health: 70, speed: 64, weapon: TOOL, squad: 5, cost: [150, 0, 0, 0], train: 9, needs: 'hq' },
  { key: 'rifle', name: 'Riflemen', about: 'Cheap, and good against people', look: ['rifle'], gun: 'm16', health: 130, speed: 60, weapon: RIFLE, squad: 16, cost: [160, 0, 0, 0], train: 8, needs: 'barracks' },
  { key: 'gunner', name: 'Machine guns', about: 'Long bursts that mow a crowd down', look: ['gunner'], gun: 'ak47', health: 150, speed: 52, weapon: MACHINE_GUN, squad: 12, cost: [180, 0, 50, 0], train: 10, needs: 'barracks' },
  { key: 'grenadier', name: 'Grenadiers', about: 'Grenades for crowds and walls', look: ['grenadier'], gun: null, health: 140, speed: 66, weapon: GRENADE, squad: 12, cost: [170, 60, 0, 0], train: 10, needs: 'barracks' },
  { key: 'rocket', name: 'Bazookas', about: 'Bazookas: they eat tanks', look: ['rocket'], gun: 'bazooka', health: 125, speed: 50, weapon: BAZOOKA, squad: 8, cost: [150, 0, 100, 0], train: 11, needs: 'barracks' },
  { key: 'flamer', name: 'Flamers', about: 'Burn people and buildings from close by', look: ['flamer'], gun: 'shotgun', health: 240, speed: 56, weapon: FLAMES, squad: 8, cost: [150, 0, 60, 60], train: 12, needs: 'radar' },
  { key: 'medic', name: 'Medics', about: 'Heal the wounded round them', look: ['medic'], gun: null, health: 120, speed: 66, mends: { what: 'men', amount: 22, most: 4, every: 2400, range: 95, sight: 260 }, squad: 4, cost: [170, 0, 60, 0], train: 10, needs: 'barracks' },
  { key: 'mechanic', name: 'Mechanics', about: 'Mend the tanks near them', look: ['mechanic'], gun: null, health: 120, speed: 62, mends: { what: 'steel', amount: 46, most: 1, every: 1420, range: 26, sight: 380 }, squad: 3, cost: [150, 0, 80, 0], train: 10, needs: 'factory' },
  { key: 'engineer', name: 'Engineers', about: 'Mend the buildings and the walls near them', look: ['engineer'], gun: null, health: 120, speed: 62, mends: { what: 'base', amount: 50, most: 1, every: 1420, range: 40, sight: 520 }, squad: 3, cost: [150, 80, 0, 0], train: 10, needs: 'barracks' },
]);
export const WORKER = 0;

/** The vehicles. `turret`: img/turret_<turret>_<side>.png; `size`: of the hull's picture; `muzzle` px from its middle, `height` px up. */
export const VEHICLES = Object.freeze([
  { key: 'apc', name: 'APC', about: 'The fastest, with two machine guns; carries twelve soldiers (U lets them out)', seats: 12, turret: 'apc', size: 0.94, health: 700, armor: ARMOR.LIGHT, speed: 128, turn: 3.4, weapon: TWIN_MG, muzzle: 26, height: 30, cost: [0, 60, 150, 40], train: 10, needs: 'factory' },
  { key: 'light', name: 'Light tank', about: 'Quick, with a small cannon', turret: 'light', size: 0.98, health: 900, armor: ARMOR.HEAVY, speed: 104, turn: 2.8, weapon: LIGHT_CANNON, muzzle: 50, height: 32, cost: [0, 0, 240, 80], train: 13, needs: 'factory' },
  { key: 'heavy', name: 'Heavy tank', about: 'Thick armour and a long gun', turret: 'heavy', size: 1.1, health: 1600, armor: ARMOR.HEAVY, speed: 74, turn: 2, weapon: HEAVY_CANNON, muzzle: 66, height: 33, cost: [0, 0, 360, 160], train: 18, needs: 'factory' },
  { key: 'titan', name: 'Titan', about: 'Two guns, and it mends itself', turret: 'titan', size: 1.32, health: 3800, armor: ARMOR.HEAVY, speed: 54, turn: 1.4, weapon: TWO_CANNONS, muzzle: 62, height: 35, twin: 6.5, mends: 14, cost: [0, 0, 700, 380], train: 32, needs: 'lab' },
  { key: 'rockets', name: 'Rocket launcher', about: 'Eight rockets from very far away', turret: 'rockets', size: 1, health: 420, armor: ARMOR.LIGHT, speed: 78, turn: 2.2, weapon: LAUNCHER, muzzle: 24, height: 48, cost: [0, 80, 320, 160], train: 20, needs: 'radar' },
]);

/** Every kind in one list, as Unit.kind counts them: the soldiers, then the vehicles, then the buildings (buildings.js). */
export const FIRST_VEHICLE = SOLDIERS.length;
export const FIRST_BUILDING = FIRST_VEHICLE + VEHICLES.length;

/** Px between two soldiers of a formation, and between two vehicles. */
export const MAN_ROOM = 15;
export const VEHICLE_ROOM = 72;
/** How wide a vehicle is on the floor (its circle's radius), px, for a size of 1. */
export const HULL_RADIUS = 25;
/** Its place on the floor for a size of 1, px along it and across, corner by corner; and how much shorter the floor is seen up the screen. */
export const HULL = [[44, 10], [38, 17], [-38, 17], [-44, 10], [-44, -10], [-38, -17], [38, -17], [44, -10]];
export const HULL_FLOOR = 0.62;
/** The corners, one after another, of a hull that points along (c, s): a body's that does not turn. */
export const hullOnFloor = (c, s, size) => HULL.flatMap(([along, across]) => [(along * c - across * s) * size, (along * s + across * c) * HULL_FLOOR * size]);
/** The farthest a soldier's weapon reaches: past it somebody else has to see for who shoots (aim.js). */
export const MOST_REACH = Math.max(...SOLDIERS.map((s) => s.weapon?.range ?? 0));
