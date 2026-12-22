// run.js: the run's numbers, in shared memory: every thread reads them, and so does the page (hud.js).
//
// Who writes what: the hero (hero.js, logic worker 0) the run and its levels; the page the cards the player took, while
// the scene is paused; and any logic worker the mailboxes (hits, kills, what was picked up), which add up.

import { SPECIALS, UPGRADES, WEAPONS } from './catalog.js';

const { SharedResource } = WEED;

export const PHASE = Object.freeze({ TITLE: 0, PLAYING: 1, DEAD: 2 });

export class Run extends SharedResource {
  static schema = {
    phase: Uint8Array,
    hero: Int32Array, // the hero's entity, -1 before it spawns
    timeMs: Float64Array, // of the run
    level: Uint32Array,
    xp: Float32Array, // toward the next level
    xpNeeded: Float32Array,
    /** Levels gained whose card has not been picked: the page stops the game and shows the cards. */
    levelUps: { type: Int32Array, atomic: true },
    health: Float32Array,
    maxHealth: Float32Array,
    money: { type: Int32Array, atomic: true },
    kills: { type: Int32Array, atomic: true },
    /** How many cops are up. */
    cops: { type: Int32Array, atomic: true },
    /** Damage dealt to the hero since it last looked, in hundredths. */
    hits: { type: Int32Array, atomic: true },
    /** Experience picked up since the hero last looked, and what found no gem to be in (the pool was full). */
    gained: { type: Int32Array, atomic: true },
    loose: { type: Int32Array, atomic: true },
    healed: { type: Int32Array, atomic: true },
    weapons: { type: Uint8Array, length: WEAPONS.length }, // levels, 0 not owned
    upgrades: { type: Uint8Array, length: UPGRADES.length },
    /** Counts the page's changes to the levels: the hero works out its numbers again when it moves. */
    revision: Uint32Array,
    /** The weapon in hand (an index in WEAPONS), -1 none. */
    inHand: Int32Array,
    /** The specials (specials.js): the one chosen, how much is loaded of each, and how many loads were bought. */
    special: Int32Array,
    ammo: { type: Int32Array, length: SPECIALS.length },
    bought: { type: Int32Array, length: SPECIALS.length },
    /** Clicks on the field; clicks with no money for it; a tap on the bar, to fire at once; a screen that closed. */
    clicks: { type: Int32Array, atomic: true },
    broke: { type: Int32Array, atomic: true },
    tapped: { type: Int32Array, atomic: true },
    closed: { type: Int32Array, atomic: true },
    /** The wheel's zoom, times the camera's own. */
    zoom: Float32Array,
    /** The touch stick, -1 to 1, and whether the page is played by touch (the gun in hand aims by itself then). */
    stickX: Float32Array,
    stickY: Float32Array,
    touch: Uint8Array,
    /** How far the hero picks things up, times the usual; and until when (Time.simNowMs) a magnet pulls every gem. */
    pickup: Float32Array,
    pullUntilMs: Float64Array,
    /** Where the hero aims: a unit vector on the screen. */
    aimX: Float32Array,
    aimY: Float32Array,
  };
}

export const heroIndex = () => Run.hero[0];
export const playing = () => Run.phase[0] === PHASE.PLAYING;
export const minutes = () => Run.timeMs[0] / 60000;

/** Damage to the hero, from any logic worker. */
export function hitHero(damage) {
  if (damage > 0) Run.hits.add(Math.round(damage * 100));
}
