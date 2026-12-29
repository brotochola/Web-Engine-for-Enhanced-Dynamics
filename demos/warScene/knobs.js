// knobs.js: every number of the game that the debug panel (debug.js) can turn while the war goes on.
//
// Each thread has its own copy of the tables these live in (units.js, buildings.js, tuning.js). The page writes what was turned
// into shared memory and counts it; each logic worker looks at the count once a frame and brings its own tables up to date.
// What is worked out from the numbers (a rank's weapon, a bullet's life) is worked out again then: `onKnobs`.

import { BUILDINGS } from './buildings.js';
import { CROWD, GORE, GUNS, STEEL, VIEW, WORK, WRECK } from './tuning.js';
import { ARM, ARMOR, FIRST_BUILDING, FIRST_VEHICLE, GOODS, RANKS, SOLDIERS, VEHICLES, VERSUS, rankWeapon } from './units.js';

const { SharedResource } = WEED;

/** A round number not far over `v`: 1, 2 or 5 times a power of ten. */
export function round(v) {
  const ten = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].find((n) => n * ten >= v * 0.999) * ten;
}

/**
 * { key, group, name, of, prop, first, min, max, step }: `of[prop]` is the number, `first` what it is unless it is turned,
 * `min` to `max` what the panel's slider goes over (one can write more). The same list, in the same order, in every thread.
 */
export const KNOBS = [];
const byKey = new Map();
function knob(group, key, name, of, prop, { min = 0, max, step } = {}) {
  const first = of[prop];
  const most = max ?? round(Math.max(1, first) * 3);
  const one = { key, group, name, of, prop, first, min, max: most, step: step ?? round((most - min) / 250), at: KNOBS.length };
  KNOBS.push(one);
  byKey.set(key, one);
}
export const knobOf = (key) => byKey.get(key);
export const knobsOf = (group) => KNOBS.filter((one) => one.group === group);

const WHOLE = { min: 1, step: 1 };
/** The knobs of everything that has a price, a health and perhaps a weapon. `kind`: Unit.kind. */
function thing(it, kind) {
  const group = `kind${kind}`;
  const has = (prop, name, more, of = it, key = prop) => typeof of?.[prop] === 'number' && knob(group, `${it.key}.${key}`, name, of, prop, more);
  has('health', 'Health', { min: 10, step: 10 });
  has('speed', 'Speed, px/s', { step: 1 });
  has('turn', 'Turns, rad/s', { step: 0.1 });
  has('seats', 'Seats', { step: 1 });
  has('mends', 'Mends itself, a second', { max: 100, step: 1 });
  has('pumps', 'Oil a second', { step: 1 });
  has('power', 'Power it makes, or takes', { min: -200, max: 400, step: 5 });
  const { weapon, mends } = it;
  const shot = (prop, name, more) => has(prop, name, more, weapon, `weapon.${prop}`);
  shot('range', 'Reach, px', { min: 10, step: 1 });
  shot('every', 'Ms between shots', { min: 50, step: 10 });
  shot('damage', 'Damage of a shot', { step: 0.5 });
  if (weapon?.arm === ARM.FLAME) shot('area', 'How wide the flame opens', { max: 1, step: 0.01 });
  else shot('area', 'Blast, px', { step: 1 });
  shot('least', 'Not nearer than, px', { step: 5 });
  shot('burst', 'Rockets at a time', { ...WHOLE, max: 40 });
  shot('jumps', 'Jumps', { step: 1 });
  if (typeof mends === 'object') {
    const heals = (prop, name, more) => has(prop, name, more, mends, `mends.${prop}`);
    heals('amount', 'Mends at a time', { step: 1 });
    heals('every', 'Ms between two', { min: 100, step: 20 });
    heals('most', 'How many at once', { ...WHOLE, max: 8 });
    heals('range', 'Reach, px', { step: 1 });
    heals('sight', 'Goes to who is this near, px', { step: 10 });
  }
  has('squad', 'How many in a squad', { ...WHOLE, max: 60 });
  has('train', 'Seconds to train', { min: 1, max: 60, step: 1 });
  has('build', 'Seconds to build', { min: 1, max: 90, step: 1 });
  it.cost.forEach((n, good) => knob(group, `${it.key}.cost.${GOODS[good]}`, `Price, ${GOODS[good]}`, it.cost, good, { max: 1000, step: 10 }));
}
[...SOLDIERS, ...VEHICLES, ...BUILDINGS].forEach(thing);

const SKINS = { MAN: 'people', LIGHT: 'light steel', HEAVY: 'heavy steel', BASE: 'buildings' };
for (const [name, arm] of Object.entries(ARM)) {
  for (const [skin, armor] of Object.entries(ARMOR)) knob(`arm${arm}`, `versus.${name}.${skin}`.toLowerCase(), `Against ${SKINS[skin]}`, VERSUS[arm], armor, { max: 3, step: 0.02 });
}

const all = (group, name, of, names) => Object.entries(names).forEach(([prop, [what, more]]) => knob(group, `${name}.${prop}`, what, of, prop, more));
all('crowd', 'crowd', CROWD, {
  takesTo: ['Takes to a new way'], stops: ['Stops'], leans: ['Hardest it pushes, px/s2'], closes: ['Closes up, px/s'], yieldMs: ['Ms it steps aside'],
  toRight: ['Turns from who comes, rad', { max: 1.5, step: 0.05 }], roundOne: ['Round who stands, rad', { max: 1.5, step: 0.05 }], roundSteel: ['Round a tank, rad', { max: 1.5, step: 0.05 }],
  slim: ['Half its width when it squeezes by, px', { min: 2, max: 6, step: 0.1 }], shut: ['A crowd that shuts the way', { max: 4, step: 0.1 }], flankPx: ['Looks for its end so far, px'], wades: ['In water, share of its pace', { max: 1, step: 0.01 }], leash: ['A guard chases, px'], thinkMs: ['Ms between thoughts', { min: 30, step: 5 }],
});
all('steel', 'steel', STEEL, {
  turretTurn: ['Turret turns, rad/s', { step: 0.1 }], leash: ['A guard chases, px'], wades: ['In water, share of its pace', { max: 1, step: 0.01 }], thinkMs: ['Ms between thoughts', { min: 30, step: 5 }],
});
all('steel', 'wreck', WRECK, {
  drag: ['A wreck: the floor holds it, 1/s', { max: 20, step: 0.1 }], weight: ['A wreck weighs, soldiers', { min: 1, step: 1 }], burnsMs: ['A wreck burns, ms', { max: 60000, step: 500 }], smokesMs: ['And smokes, ms', { max: 200000, step: 1000 }],
  throws: ['Its turret is thrown up, px/s', { max: 1500, step: 10 }], fallArea: ['Where the turret falls, blast, px', { min: 1, max: 80, step: 1 }],
  fallDamage: ['And its damage to people', { step: 5 }], charsMs: ['And burns there, ms', { min: 100, max: 20000, step: 100 }], pieces: ['Pieces on fire', { max: 30, step: 1 }],
});
all('work', 'work', WORK, { takes: ['Takes at a time', WHOLE], load: ['Carries home', { ...WHOLE, max: 200 }], growsMs: ['Ms till a field is back', { max: 200000, step: 1000 }] });
[0, 1, 2].forEach((good) => knob('work', `work.every.${GOODS[good]}`, `Ms between two, ${GOODS[good]}`, WORK.every, good, { min: 50, step: 10 }));
all('guns', 'guns', GUNS, {
  bullet: ['Bullets, px/s', { min: 200 }], shell: ['Shells, px/s', { min: 100 }], rocket: ['Rockets, px/s', { min: 50 }], spread: ['A soldier\'s aim goes off, rad', { max: 0.5, step: 0.005 }],
});
['shot', 'blast', 'fire', 'lightning', 'wheels'].forEach((cause, k) => {
  if (cause !== 'blast') knob('gore', `gore.torn.${cause}`, `Come apart by ${cause}, share`, GORE.torn, k, { max: 1, step: 0.01 });
});
all('gore', 'gore', GORE, { gibKick: ['Kick of a blast that tears'], gibsPerFrame: ['At most, a frame', { max: 40, step: 1 }] });
RANKS.forEach((rank, k) => {
  if (k === 0) return;
  knob('ranks', `rank${k}.after`, `Seconds of fighting to rank ${k}`, rank, 'after', { step: 1 });
  knob('ranks', `rank${k}.hits`, `Damage at rank ${k}, times`, rank, 'hits', { max: 5, step: 0.05 });
});
all('view', 'view', VIEW, {
  pan: ['Moves, px/s'], ease: ['Glides'], zoomEase: ['Zooms'], nearest: ['Nearest zoom', { min: 1, max: 4, step: 0.1 }], farthest: ['Farthest zoom', { min: 0.05, max: 1, step: 0.01 }],
});

/** The kind of unit or building (Unit.kind) a knob is of, -1 for none. */
export const kindOfKnob = ({ group }) => (group.startsWith('kind') ? Number(group.slice(4)) : -1);
/** The group of the arm that kind `kind` fires, '' for none. */
export function armOf(kind) {
  const { weapon } = kind < FIRST_VEHICLE ? SOLDIERS[kind] : kind < FIRST_BUILDING ? VEHICLES[kind - FIRST_VEHICLE] : BUILDINGS[kind - FIRST_BUILDING];
  return weapon ? `arm${weapon.arm}` : '';
}

export class Knobs extends SharedResource {
  /** The page's parameters bring them, and those are the host's (params.js). */
  static networkSync = false;

  static schema = {
    /** How many times something was turned; 0 while all is as it comes. */
    turns: { type: Uint32Array },
    values: { type: Float64Array, length: KNOBS.length },
  };
}

const heeds = [];
/** `then` runs in this thread whenever numbers changed: for what is worked out from them. */
export const onKnobs = (then) => heeds.push(then);
onKnobs(() => { for (const { weapon } of [...SOLDIERS, ...VEHICLES]) if (weapon) rankWeapon(weapon); });

let seen = 0;
/** A logic worker's: what was turned since the last time. */
export function heedKnobs() {
  if (Knobs.turns[0] === seen) return;
  seen = Knobs.turns[0];
  for (const { of, prop, at } of KNOBS) of[prop] = Knobs.values[at];
  for (const then of heeds) then();
}

// ---- the page's ----

/** Turns a knob on the page; `publish` tells the workers. */
export function turn({ of, prop }, value) {
  of[prop] = value;
}
export const turned = () => KNOBS.filter(({ of, prop, first }) => of[prop] !== first);

/** The workers are told, and what the page works out is worked out again. */
export function publish() {
  for (const { of, prop, at } of KNOBS) Knobs.values[at] = of[prop];
  Knobs.turns[0]++;
  for (const then of heeds) then();
}

/** What was turned, for ?knobs=: rifle.speed:80,crowd.push:500. */
export const asText = () => turned().map(({ key, of, prop }) => `${key}:${of[prop]}`).join(',');
/** Turns what such a text says. Returns how many. */
export function fromText(text) {
  let n = 0;
  for (const part of (text ?? '').split(',')) {
    const [key, value] = part.split(':');
    const one = byKey.get(key);
    if (!one || value === undefined || value === '' || !Number.isFinite(Number(value))) continue;
    turn(one, Number(value));
    n++;
  }
  return n;
}
