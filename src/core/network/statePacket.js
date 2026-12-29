// statePacket.js: the header of what goes on the state channel. Every packet stands alone: its number, when its send was on
// the host, and the units netState.c packs after it.

/** A state packet's first byte. */
export const STATE_PACKET = Object.freeze({
  /** Client to host: its misc worker hears the channel. No header but this byte. */
  READY: 1,
  /** Client to host: it has every packet up to a number (ACK_BYTES). */
  ACK: 2,
  /** Client to host: what its player has pressed and where its mouse is, where it changed (netControls.js). */
  CONTROLS: 3,
  /** Host to client: which of its controls the game reads, and up to which change of them it has (HEARD_BYTES). */
  HEARD: 4,
  /** Host to client: units that are no more, each its place and the two last bytes of its life. */
  GONE: 5,
  /** Host to client: units that are new, where each is and then what its spawn was given (netSpawns.js), from the byte EXTRA says. */
  NEW: 6,
  /** Host to client: blocks of BLOCK_UNITS places where what the client's create() made is not what is here: cleared. */
  CLEAR: 7,
  /** Host to client: a strip's cells (netFields.js), `first` the strip and the units its runs, in the order of EXTRA. */
  FIELD: 8,
  /**
   * Host to client: where its own units were (netPredict.js) after which change of its controls. `first` units; EXTRA the number of
   * the change and then for how long the host had read it (i32, eighths of a ms); each unit its place (u32), x, y and angle (f32).
   */
  OWN: 9,
  /** Host to client: with the packets up to the number in EXTRA it has all that there was when it came. */
  MET: 10,
  /** Client to host: what its camera looks at (VIEW_BYTES): of the rest it may be told less finely. */
  VIEW: 11,
  /** Units, and + a kind (RECORD_TURNS, RECORD_NEAR, RECORD_FINE, RECORD_YOUNG), which record each has. With none, the host's clock: a send always has a packet. */
  UNITS: 64,
});

/** A unit's record has its direction. */
export const RECORD_TURNS = 1;
/** Its position is 8 bits an axis, near where the client has it, for a unit whose last news the client said it has. */
export const RECORD_NEAR = 2;
/** With RECORD_NEAR alone: its velocity is 12 bits an axis and not 8, for a unit that walks on as it was told. */
export const RECORD_FINE = 4;

/**
 * Units that the client was told of (NEW) and has not said it has: with a direction, in a packet that waits on the client for
 * every one up to the number in EXTRA.
 */
export const RECORD_YOUNG = 8;
/** What a NEW packet, one of young units, one of fields and MET have after the header, before the rest: a u32. */
export const EXTRA_BYTES = 4;
/** How many places a block of the client's answer to READY has (netSpawns.js blockHashes). */
export const BLOCK_UNITS = 64;

/** type u8, scene u8, 0 u16, the number u32. */
export const ACK_BYTES = 8;
/** type u8, scene u8, 0 u16, which of its views this is u32; its left, top, right and bottom in the world and its zoom, f32. */
export const VIEW_BYTES = 28;
/** type u8, scene u8, CONTROLS' bits u8, 0 u8, the number u32. */
export const HEARD_BYTES = 8;

/**
 * type u8, scene u8, units u16, the packet's number u32 (from 1, each packet of a scene one more: of two that speak of a
 * unit the higher is the newer), host's clock i32 (TIMES_A_MS), first unit u32.
 */
export const STATE_HEADER_BYTES = 16;

export function writeStateHeader(view, type, scene, count, number, time, first) {
  view.setUint8(0, type);
  view.setUint8(1, scene);
  view.setUint16(2, count, true);
  view.setUint32(4, number, true);
  view.setInt32(8, time, true);
  view.setUint32(12, first, true);
}

/** @returns {{ type: number, scene: number, count: number, number: number, time: number, first: number }} */
export function readStateHeader(view) {
  return {
    type: view.getUint8(0),
    scene: view.getUint8(1),
    count: view.getUint16(2, true),
    number: view.getUint32(4, true),
    time: view.getInt32(8, true),
    first: view.getUint32(12, true),
  };
}

/**
 * A packet's time is the host's clock in eighths of a ms (an i32: 74 hours) from when the client's channel opened: the
 * vsync that the frame which moved its units began on.
 */
export const TIMES_A_MS = 8;

/** What has come of the packets numbered from 1, in any order: up to where there is none missing. */
export class PacketsHeard {
  constructor() {
    /** Every packet up to this one came. */
    this.all = 0;
    /** The ones past it that did. */
    this._later = new Set();
  }

  /** @returns {boolean} whether `all` moved on */
  hear(number) {
    if (number !== this.all + 1) {
      if (number > this.all) this._later.add(number);
      return false;
    }
    this.all = number;
    while (this._later.size > 0 && this._later.delete(this.all + 1)) this.all++;
    return true;
  }
}
