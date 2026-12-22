// catalog.js: the weapons and the upgrades, as data, and the rules of a level up: what each level gives, what is on offer
// and what evolves. No engine here: demos/tests/survivorsScene.test.js runs all of it.
//
// A weapon's numbers (`base`), which its levels and the hero's upgrades change:
//   everyMs   between two attacks          damage   of a hit (a cop starts at about 5 of health)
//   count     bullets, beams, blades...    area     how wide: a blast's fireball, a beam's half width, a cloud (px)
//   range     how far it reaches (px)      lastMs   how long it stays (a fire, a beam that turns)
//   pierce    how many cops one shot goes through, or how many times a beam jumps
//   spread    a gun's scatter (radians)
//
// A level is a change to them: { damage: 1.25 } times 1.25, { count: 1 } one more (count and pierce are added, the rest
// multiplied). At the last level a weapon evolves, once the hero has the upgrade named in `evolve.with`.

/** Weapons and upgrades a hero carries, at most. */
export const SLOTS = 6;
export const MAX_LEVEL = 8;
/** A weapon's level once it has evolved. */
export const EVOLVED = MAX_LEVEL + 1;
const ADDED = new Set(['count', 'pierce']);

const weapon = (key, name, about, base, ups, evolve, more = {}) => Object.freeze({
  key, name, about, base: Object.freeze({ everyMs: 1000, damage: 10, count: 1, area: 10, range: 300, lastMs: 0, pierce: 0, spread: 0, ...base }),
  ups: Object.freeze(ups), evolve: Object.freeze(evolve), ...more,
});

/**
 * Every weapon, in the order Run.weapon keeps their levels. `gun`: the .lpc weapon whose poses the hero plays with it in
 * hand (the gun in hand shoots at the pointer, the others at the nearest cop).
 */
export const WEAPONS = Object.freeze([
  weapon('pistol', 'Pistol', 'One shot at a time.',
    { everyMs: 430, damage: 12, range: 700, spread: 0.03 },
    [{ damage: 1.3 }, { count: 1 }, { everyMs: 0.82 }, { damage: 1.3 }, { count: 1 }, { everyMs: 0.82 }, { damage: 1.4 }],
    { with: 'trigger', name: 'Lead Storm', about: 'It never stops.', change: { everyMs: 0.34, damage: 1.25 } }, { gun: 'pistol' }),
  weapon('shotgun', 'Shotgun', 'A fan of pellets, up close.',
    { everyMs: 1150, damage: 10, count: 6, range: 300, spread: 0.3 },
    [{ count: 2 }, { damage: 1.25 }, { everyMs: 0.85 }, { count: 3 }, { damage: 1.3 }, { everyMs: 0.85 }, { count: 4 }],
    { with: 'power', name: 'Street Sweeper', about: 'Clears the whole front.', change: { count: 12, everyMs: 0.7, spread: 1.7 } }, { gun: 'shotgun' }),
  weapon('ak47', 'AK-47', 'Fast, and it scatters.',
    { everyMs: 170, damage: 9, range: 700, spread: 0.09 },
    [{ damage: 1.2 }, { everyMs: 0.88 }, { damage: 1.25 }, { count: 1 }, { everyMs: 0.88 }, { damage: 1.3 }, { count: 1 }],
    { with: 'trigger', name: 'Belt-Fed', about: 'A wall of lead.', change: { count: 2, everyMs: 0.75 } }, { gun: 'ak47' }),
  weapon('m16', 'M16', 'Its rounds go through them.',
    { everyMs: 560, damage: 15, range: 460, pierce: 4, area: 3 },
    [{ pierce: 2 }, { damage: 1.25 }, { everyMs: 0.85 }, { pierce: 3 }, { damage: 1.3 }, { everyMs: 0.85 }, { count: 1 }],
    { with: 'extra', name: 'Railgun', about: 'Through all of them.', change: { pierce: 60, damage: 2.2, range: 1.4 } }, { gun: 'm16' }),
  weapon('bazooka', 'Bazooka', 'A rocket into the crowd.',
    { everyMs: 2700, damage: 70, area: 26, range: 620 },
    [{ damage: 1.25 }, { area: 1.15 }, { everyMs: 0.85 }, { damage: 1.3 }, { count: 1 }, { area: 1.15 }, { everyMs: 0.8 }],
    { with: 'reach', name: 'Warhead', about: 'You will want to stand back.', change: { area: 1.8, damage: 1.8 } }, { gun: 'bazooka' }),
  weapon('grenade', 'Grenades', 'They bounce, roll and go off.',
    { everyMs: 2300, damage: 45, area: 21, range: 250 },
    [{ count: 1 }, { damage: 1.25 }, { area: 1.12 }, { everyMs: 0.85 }, { count: 1 }, { damage: 1.3 }, { count: 1 }],
    { with: 'reach', name: 'Cluster Bombs', about: 'A carpet of them.', change: { count: 5, everyMs: 0.8 } }),
  weapon('molotov', 'Molotovs', 'They set the field on fire.',
    { everyMs: 3900, damage: 9, area: 40, range: 230, lastMs: 4200 },
    [{ area: 1.15 }, { damage: 1.25 }, { count: 1 }, { lastMs: 1.25 }, { damage: 1.25 }, { count: 1 }, { area: 1.2 }],
    { with: 'mate', name: 'Wildfire', about: 'It spreads round you.', change: { count: 3, lastMs: 1.5, damage: 1.4 } }),
  weapon('flamethrower', 'Flamethrower', 'A stream of fire where you point.',
    { everyMs: 3600, damage: 4, area: 1, range: 120, lastMs: 2000 },
    [{ damage: 1.25 }, { range: 1.15 }, { lastMs: 1.2 }, { damage: 1.3 }, { range: 1.15 }, { lastMs: 1.25 }, { damage: 1.35 }],
    { with: 'power', name: 'Dragon', about: 'It does not run out.', change: { lastMs: 3, damage: 1.4, range: 1.25 } }),
  weapon('laser', 'Laser', 'A beam that cuts through everyone in line.',
    { everyMs: 1150, damage: 22, area: 5, range: 440 },
    [{ damage: 1.25 }, { count: 1 }, { everyMs: 0.86 }, { area: 1.3 }, { damage: 1.3 }, { count: 1 }, { everyMs: 0.8 }],
    { with: 'power', name: 'Prism', about: 'Beams every way at once.', change: { count: 8, damage: 1.2 } }),
  weapon('wheel', 'Laser Wheel', 'Beams that turn round you.',
    { everyMs: 5200, damage: 9, area: 5, range: 125, lastMs: 3300 },
    [{ damage: 1.25 }, { count: 1 }, { range: 1.18 }, { lastMs: 1.2 }, { damage: 1.3 }, { count: 1 }, { range: 1.18 }],
    { with: 'reach', name: 'Lighthouse', about: 'It never goes out.', change: { count: 1, lastMs: 9, range: 1.25 } }),
  weapon('ricochet', 'Ricochet Laser', 'A beam that jumps from cop to cop.',
    { everyMs: 1500, damage: 20, pierce: 4, area: 3, range: 210 },
    [{ pierce: 2 }, { damage: 1.25 }, { everyMs: 0.86 }, { pierce: 3 }, { damage: 1.3 }, { count: 1 }, { pierce: 4 }],
    { with: 'extra', name: 'Chain Reaction', about: 'It keeps on jumping.', change: { pierce: 24, everyMs: 0.75 } }),
  weapon('orbital', 'Orbital Laser', 'A beam from the sky.',
    { everyMs: 2400, damage: 60, area: 24, range: 380 },
    [{ count: 1 }, { damage: 1.25 }, { area: 1.15 }, { everyMs: 0.85 }, { count: 1 }, { damage: 1.3 }, { count: 2 }],
    { with: 'luck', name: 'Judgement', about: 'The sky falls on them.', change: { count: 6, area: 1.2 } }),
  weapon('blades', 'Flying Knives', 'They circle you.',
    { everyMs: 420, damage: 13, count: 2, area: 9, range: 58 },
    [{ count: 1 }, { damage: 1.25 }, { range: 1.15 }, { count: 1 }, { damage: 1.3 }, { count: 1 }, { range: 1.15 }],
    { with: 'boots', name: 'Meat Grinder', about: 'Nobody gets near.', change: { count: 6, damage: 1.5 } }),
  weapon('bolas', 'Bolas', 'They go out, and they come back.',
    { everyMs: 1700, damage: 15, area: 11, range: 230 },
    [{ damage: 1.25 }, { count: 1 }, { range: 1.15 }, { everyMs: 0.86 }, { count: 1 }, { damage: 1.3 }, { count: 1 }],
    { with: 'boots', name: 'Pampero', about: 'A storm of them.', change: { count: 5, area: 1.4 } }),
  weapon('mines', 'Land Mines', 'You leave them behind you.',
    { everyMs: 1900, damage: 55, area: 22, lastMs: 30000 },
    [{ damage: 1.25 }, { everyMs: 0.85 }, { area: 1.15 }, { count: 1 }, { damage: 1.3 }, { everyMs: 0.8 }, { count: 1 }],
    { with: 'luck', name: 'Minefield', about: 'Do not look back.', change: { count: 3, damage: 1.4 } }),
  weapon('gas', 'Tear Gas', 'Their own medicine: it burns and slows.',
    { everyMs: 420, damage: 4, area: 62 },
    [{ area: 1.15 }, { damage: 1.3 }, { area: 1.15 }, { everyMs: 0.85 }, { damage: 1.4 }, { area: 1.15 }, { damage: 1.4 }],
    { with: 'vest', name: 'Dead Zone', about: 'The air itself is against them.', change: { area: 1.4, damage: 2 } }),
  weapon('crew', 'The Crew', 'A friend who shoots with you.',
    { everyMs: 430, damage: 10, range: 330, spread: 0.06 },
    [{ damage: 1.25 }, { count: 1 }, { everyMs: 0.86 }, { damage: 1.3 }, { count: 1 }, { everyMs: 0.86 }, { count: 1 }],
    { with: 'vest', name: 'The Whole Block', about: 'Everybody came.', change: { count: 4, damage: 1.3 } }),
]);

/** The hero's upgrades, in the order Run.upgrade keeps their levels. `per` is what each level adds. */
export const UPGRADES = Object.freeze([
  { key: 'power', name: 'Adrenaline', about: '+10% damage', per: 0.1, most: 5 },
  { key: 'trigger', name: 'Fast Hands', about: 'Attacks 8% more often', per: 0.08, most: 5 },
  { key: 'reach', name: 'Long Arms', about: '+10% area and reach', per: 0.1, most: 5 },
  { key: 'boots', name: 'Running Shoes', about: '+8% speed', per: 0.08, most: 5 },
  { key: 'vest', name: 'Vest', about: '+20 health, 6% less damage taken', per: 20, most: 5 },
  { key: 'mate', name: 'Mate', about: 'Heals 0.5 a second', per: 0.5, most: 5 },
  { key: 'magnet', name: 'Magnet', about: '+35% pickup distance', per: 0.35, most: 5 },
  { key: 'extra', name: 'Extra Round', about: '+1 of everything you throw or shoot', per: 1, most: 2 },
  { key: 'luck', name: 'Lucky Charm', about: 'More criticals, more choices', per: 1, most: 5 },
].map((upgrade) => Object.freeze(upgrade)));

/**
 * The special weapons, on the number keys, for money (specials.js fires them). `price`: of the first load, `load`: how many
 * shots it is, `held`: it fires while the button is down.
 */
export const SPECIALS = Object.freeze([
  { key: 'minigun', name: 'Minigun', about: 'Hold it down', price: 50, load: 130, everyMs: 48, held: true },
  { key: 'napalm', name: 'Napalm', about: 'A wall of fire', price: 80, load: 2, everyMs: 350 },
  { key: 'sentry', name: 'Sentry Gun', about: 'It shoots by itself', price: 100, load: 1, everyMs: 300 },
  { key: 'strike', name: 'Air Strike', about: 'Eleven bombs in a line', price: 130, load: 1, everyMs: 400 },
  { key: 'ray', name: 'Death Ray', about: 'Sweep it with the mouse', price: 170, load: 1, everyMs: 4300 },
  { key: 'big', name: 'The Big One', about: 'Stand back', price: 350, load: 1, everyMs: 900 },
].map((special) => Object.freeze(special)));

/** What a load of special `k` costs after `bought` of them. */
export function priceOf(k, bought) {
  return Math.round((SPECIALS[k].price * 1.12 ** bought) / 5) * 5;
}

export const weaponIndex = (key) => WEAPONS.findIndex((w) => w.key === key);
export const upgradeIndex = (key) => UPGRADES.findIndex((u) => u.key === key);
const UP = Object.freeze(Object.fromEntries(UPGRADES.map((u, k) => [u.key, k])));

/** What the hero is with these upgrade levels (`levels`: Run.upgrade, or any array in UPGRADES' order). */
export function heroStats(levels) {
  const at = (key) => levels[UP[key]] * UPGRADES[UP[key]].per;
  return {
    damage: 1 + at('power'),
    everyMs: 1 / (1 + at('trigger')),
    reach: 1 + at('reach'),
    speed: 1 + at('boots'),
    maxHealth: 100 + at('vest'),
    damageTaken: 0.94 ** levels[UP.vest],
    healPerS: at('mate'),
    pickup: 1 + at('magnet'),
    extra: at('extra'),
    critical: 0.04 + 0.05 * levels[UP.luck],
    fourthChoice: Math.min(0.75, 0.15 * levels[UP.luck]),
  };
}

function change(stats, by) {
  for (const [key, value] of Object.entries(by)) stats[key] = ADDED.has(key) ? stats[key] + value : stats[key] * value;
}

/** Weapon `k`'s numbers at `level` (1 to MAX_LEVEL, EVOLVED) in the hands of a hero with `hero` (heroStats). */
export function weaponStats(k, level, hero) {
  const { base, ups, evolve } = WEAPONS[k];
  const stats = { ...base };
  for (let l = 0; l < Math.min(level, MAX_LEVEL) - 1; l++) change(stats, ups[l]);
  if (level >= EVOLVED) change(stats, evolve.change);
  stats.damage *= hero.damage;
  stats.everyMs *= hero.everyMs;
  stats.area *= hero.reach;
  stats.range *= hero.reach;
  stats.count += hero.extra;
  return stats;
}

const NAMES = { damage: 'damage', area: 'area', range: 'reach', lastMs: 'duration', spread: 'scatter' };

/** A level's change in words: "+25% damage". */
export function changeText(by) {
  return Object.entries(by).map(([key, value]) => {
    if (key === 'count') return `+${value} at a time`;
    if (key === 'pierce') return `+${value} hit by each`;
    if (key === 'everyMs') return `${Math.round((1 / value - 1) * 100)}% faster`;
    return `+${Math.round((value - 1) * 100)}% ${NAMES[key]}`;
  }).join(', ');
}

/** Experience from `level` to the next. */
export function xpFor(level) {
  return Math.floor(7 + 7 * (level - 1) ** 1.7);
}

const owned = (levels) => levels.reduce((n, level) => n + (level > 0 ? 1 : 0), 0);

/**
 * What a level up may offer: each { kind: 'weapon' | 'upgrade' | 'evolve', k, level } (the level it takes it to).
 * New ones only while there is a slot for them.
 */
export function candidates(weapons, upgrades) {
  const out = [];
  const roomForWeapon = owned(weapons) < SLOTS;
  const roomForUpgrade = owned(upgrades) < SLOTS;
  for (let k = 0; k < WEAPONS.length; k++) {
    const level = weapons[k];
    if (level === MAX_LEVEL && upgrades[UP[WEAPONS[k].evolve.with]] > 0) out.push({ kind: 'evolve', k, level: EVOLVED });
    else if (level < MAX_LEVEL && (level > 0 || roomForWeapon)) out.push({ kind: 'weapon', k, level: level + 1 });
  }
  for (let k = 0; k < UPGRADES.length; k++) {
    const level = upgrades[k];
    if (level < UPGRADES[k].most && (level > 0 || roomForUpgrade)) out.push({ kind: 'upgrade', k, level: level + 1 });
  }
  return out;
}

/**
 * The cards of a level up: `count` different ones drawn from the candidates, an evolution always first. What the hero
 * has already comes up more often than something new. With nothing left to learn, a rest and some money.
 * @param {() => number} rng 0 to 1
 */
export function offers(weapons, upgrades, rng, count = 3) {
  const pool = candidates(weapons, upgrades);
  const cards = pool.filter((c) => c.kind === 'evolve').slice(0, count);
  const rest = pool.filter((c) => c.kind !== 'evolve');
  while (cards.length < count && rest.length > 0) {
    const weight = (c) => (c.level > 1 ? 1.6 : 1);
    let pick = rng() * rest.reduce((sum, c) => sum + weight(c), 0);
    let at = 0;
    while (at < rest.length - 1 && (pick -= weight(rest[at])) > 0) at++;
    cards.push(rest.splice(at, 1)[0]);
  }
  if (cards.length < count) cards.push({ kind: 'heal', k: 0, level: 0 });
  if (cards.length < count) cards.push({ kind: 'money', k: 0, level: 0 });
  return cards;
}

/** A card's title and what it does, for the screen. */
export function cardText({ kind, k, level }) {
  if (kind === 'heal') return { title: 'Sandwich', tag: '', about: 'Heals 40' };
  if (kind === 'money') return { title: 'Cash', tag: '', about: '+$200' };
  if (kind === 'upgrade') return { title: UPGRADES[k].name, tag: level === 1 ? 'New' : `Level ${level}`, about: UPGRADES[k].about };
  const { name, about, ups, evolve } = WEAPONS[k];
  if (kind === 'evolve') return { title: evolve.name, tag: `${name} evolves`, about: evolve.about };
  return { title: name, tag: level === 1 ? 'New' : `Level ${level}`, about: level === 1 ? about : changeText(ups[level - 2]) };
}

/** Takes a card: writes the new level. False for a heal or money, which are not levels. */
export function take(card, weapons, upgrades) {
  if (card.kind === 'weapon' || card.kind === 'evolve') weapons[card.k] = card.level;
  else if (card.kind === 'upgrade') upgrades[card.k] = card.level;
  else return false;
  return true;
}
