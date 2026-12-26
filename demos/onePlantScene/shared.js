// shared.js: what the page and the plant's worker tell each other.

const { SharedResource } = WEED;

/** The most fruits it can have at a time. */
export const SLOTS = 8;

/** The controls, and what the panel asks for. */
export class Spot extends SharedResource {
  static schema = {
    yearSeconds: { type: Float32Array, length: 1 },
    warm: { type: Float32Array, length: 1 },
    wet: { type: Float32Array, length: 1 },
    soil: { type: Float32Array, length: 1 },
    mutation: { type: Float32Array, length: 1 },
    bite: { type: Int32Array, mailbox: true }, // the fruit to eat, plus one
    wanted: { type: Int32Array, mailbox: true }, // 1: another generation now; 2: the typical one again
  };
}

/** How the plant is, for the panel. */
export class Now extends SharedResource {
  static schema = {
    genes: { type: Uint8Array, length: 32 },
    generation: { type: Int32Array, length: 1 },
    phase: { type: Int32Array, length: 1 }, // PHASES
    age: { type: Float32Array, length: 1 },
    life: { type: Float32Array, length: 1 }, // 0 to 1: how much of its full size it has
    // Where its sugar goes: of all it makes, what living takes, and so on.
    living: { type: Float32Array, length: 1 },
    poison: { type: Float32Array, length: 1 },
    leaves: { type: Float32Array, length: 1 },
    flesh: { type: Float32Array, length: 1 },
    sweetness: { type: Float32Array, length: 1 },
    makes: { type: Float32Array, length: 1 }, // sugar a year; a typical one full grown where it likes it makes 1
    // Its fruits:
    grown: { type: Float32Array, length: SLOTS }, // 0 to 1; under BLOOM it is a flower
    ripe: { type: Float32Array, length: SLOTS }, // 0 to 1, and on for a time until it falls
    rot: { type: Float32Array, length: SLOTS }, // 0 on the plant; to 1 on the ground
    x: { type: Float32Array, length: SLOTS },
    y: { type: Float32Array, length: SLOTS },
  };
}

export const PHASES = ['Waiting to sprout', 'Growing', 'Adult', 'Dying'];
export const BLOOM = 0.16;
