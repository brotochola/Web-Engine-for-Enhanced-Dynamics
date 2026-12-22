// siege.js: the siege's numbers, in shared memory: every thread reads them, and so does the page.
//
// Who writes what: the director (director.js, logic worker 0) the wave and its clock; the page the towers it builds and
// what the player orders; any logic worker the mailboxes (money, kills, what got into the barn), which add up.

import { POWERS } from './towers.js';

const { SharedResource } = WEED;

export const PHASE = Object.freeze({ TITLE: 0, PLAYING: 1, LOST: 2 });
/** Orders given and not yet carried out, at most. */
export const ORDERS = 8;

export class Siege extends SharedResource {
  static schema = {
    phase: Uint8Array,
    /** Counts the sieges: the director starts again when it moves. */
    round: Uint32Array,
    first: Uint32Array, // the wave this one begins at
    wave: Uint32Array, // the last that came
    /** ms till the next wave; and those still to come in of the ones that are here. */
    nextMs: Float64Array,
    toCome: Uint32Array,
    timeMs: Float64Array,
    barn: { type: Int32Array, atomic: true },
    money: { type: Int32Array, atomic: true },
    kills: { type: Int32Array, atomic: true },
    cops: { type: Int32Array, atomic: true },
    /** The player called the next wave now. */
    call: { type: Int32Array, atomic: true },
    /** What the player threw: which power and where; `ordered` counts them all, the director how many it has done. */
    ordered: { type: Int32Array, atomic: true },
    orderKind: { type: Uint8Array, length: ORDERS },
    orderX: { type: Float32Array, length: ORDERS },
    orderY: { type: Float32Array, length: ORDERS },
    /** ms till each power is loaded. */
    loadMs: { type: Float64Array, length: POWERS.length },
  };
}

export const playing = () => Siege.phase[0] === PHASE.PLAYING;
