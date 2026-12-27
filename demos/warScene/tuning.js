// tuning.js: the numbers of how people and tanks move, work and die, and how the view does. What each unit is worth is in
// units.js and buildings.js, and the rival's in levels.js. The debug panel turns them all (knobs.js), so whoever uses one reads
// it here every time, or once a frame before a hot loop.

/** A crowd of soldiers. */
export const CROWD = {
  /** How hard the separation pushes, px/s for a sum of 1/px; how fast one gives in to it, and takes to a new way, 1/s. */
  push: 760,
  givesIn: 4.5,
  takesTo: 5.5,
  /** And stops: nobody slides to where it aims from. */
  stops: 16,
  /**
   * Nobody is carried along by the crowd. A walker steps aside at most at this share of its pace, slows down behind somebody
   * (to `least` of it; by half at `slows` px/s of push) and never walks backwards.
   */
  aside: 0.42,
  least: 0.3,
  slows: 90,
  /** One that stands makes room only for who is on top of it: from `stirs` px/s of push until `settles`, at a slow step. In a fight, less. */
  stirs: 34,
  stirsFiring: 80,
  settles: 14,
  shuffles: 13,
  /** With more than `room` touching it a walker slows down, as people do in a crowd; to its slowest with `full`. */
  room: 9,
  full: 18,
  /** Ms from one thought to the next, by the war's clock: a fast screen or a slow one changes nothing. */
  thinkMs: 165,
  /** A guard chases this far from its place, px. */
  leash: 230,
  /** Of its pace, in water. */
  wades: 0.62,
};

/** The vehicles. */
export const STEEL = {
  thinkMs: 130,
  /** rad/s. */
  turretTurn: 4.2,
  leash: 260,
  wades: 0.68,
};

/** The workers. */
export const WORK = {
  /** What one takes at a time, how much it carries home, and how often it takes, ms, by good (units.js). */
  takes: 6,
  load: 30,
  every: [620, 760, 820, 1000],
  /** Ms till a mown patch stands again, and up to so many more. */
  growsMs: 65000,
  growsMore: 25000,
};

/** What flies. */
export const GUNS = {
  /** A bullet's, a shell's and a rocket's pace, px/s. */
  bullet: 1700,
  shell: 980,
  rocket: 430,
  /** Rad a soldier's bullet goes off at most: at the end of its reach half of a rifle's hit the one they were for. */
  spread: 0.085,
};

/** The dead. */
export const GORE = {
  /** The share of them that come apart, by CAUSE (unit.js); of a blast, all that it kicks harder than `gibKick` px/s. */
  torn: [0.08, 0, 0, 0.3, 1],
  gibKick: 330,
  /** How many a frame on each worker. */
  gibsPerFrame: 7,
};

/** The view. */
export const VIEW = {
  /** Its pace, px of page a second, and how fast it gets there. */
  pan: 1150,
  ease: 13,
  zoomEase: 14,
  nearest: 2.6,
  farthest: 0.34,
};
