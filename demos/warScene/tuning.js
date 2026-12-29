// tuning.js: the numbers of how people and tanks move, work and die, and how the view does. What each unit is worth is in
// units.js and buildings.js, and the rival's in levels.js. The debug panel turns them all (knobs.js), so whoever uses one reads
// it here every time, or once a frame before a hot loop.

/** A crowd of soldiers. */
export const CROWD = {
  /** How fast one takes to a new way, 1/s. */
  takesTo: 5.5,
  /** And stops: nobody slides to where it aims from. */
  stops: 16,
  /** The hardest it leans on whoever is before it, px/s2. */
  leans: 240,
  /** How it gets by the others (dodge.js), rad: to its right of who comes; round who stands; round a tank. */
  toRight: 0.9,
  roundOne: 1.1,
  roundSteel: 1.35,
  /** One that meets somebody, or does not get on, turns a shoulder: its circle's radius then, px (6 at ease). */
  slim: 3.8,
  /** Behind somebody it goes this much faster, px/s, to close up. */
  closes: 40,
  /** Ms that one steps aside when it is asked to. */
  yieldMs: 260,
  /** With this much of a crowd on both sides there is no way through; and how far to each side it looks for the end of it, px. */
  shut: 1.3,
  flankPx: 70,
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

/** What is left of a tank (wreck.js). */
export const WRECK = {
  /** How hard the floor holds it, 1/s: what shoves it moves it a little, and it stops. And its weight, in soldiers. */
  drag: 6,
  weight: 90,
  /** Ms it is on fire, and then ms it smokes, less and less. It lies there for good. */
  burnsMs: 9000,
  smokesMs: 40000,
  /** Its turret: how hard it is thrown up, px/s; and where it falls, px of its blast and what it does to the people there, of any side. */
  throws: 560,
  fallArea: 17,
  fallDamage: 320,
  /** Ms it burns there, blacker and blacker. */
  charsMs: 1800,
  /** Pieces on fire that fly off it. */
  pieces: 7,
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
