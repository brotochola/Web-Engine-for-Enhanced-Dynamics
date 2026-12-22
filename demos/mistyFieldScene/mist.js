// mist.js – the air of the Misty Field: everything in it that is a GPU particle.
//
//   the carpet      thousands of soft flat puffs lying on the floor for as long as the scene lasts. They hide the feet of
//                   whoever walks behind them
//   drifting banks  wider, flatter puffs the wind carries along, that thin out and go
//   breath, steps   a little vapour where a person or a cow breathes, and where a foot stirs the mist
//   fires           flames, the sparks they throw and their smoke
//   fireflies       points of light that wander low over the grass
//
// Every layer sorts with the entities, so a puff hides the grass and the people behind it and is hidden by those in
// front, pixel by pixel. All of this is called from the logic worker.

const { ParticleEmitter, LAYER_KIND, BLEND_MODES, PARTICLE_EASE } = WEED;

const CARPET_LAYER = 'mistCarpet';
const BANK_LAYER = 'mistBanks'; // banks and the fires' smoke: few calls, long lives
const VAPOUR_LAYER = 'vapour'; // breath and steps: many calls, gone in two seconds
const SPARK_LAYER = 'sparks'; // flames, sparks and fireflies: what glows

const PUFF_TEXTURE = 'smokePuff';
const MIST_COLOR = { min: 0xd4e2ff, max: 0xffffff };
/** The carpet stays: ten hours is longer than anybody looks. */
const CARPET_LIFE_MS = 10 * 3600 * 1000;

/** The puffs' picture, for a scene's static assets.textures. */
export const mistTextures = { [PUFF_TEXTURE]: '/demos/img/smokePuff.png' };

/** The layers of the mist, for a scene's static config.layers. `carpetPuffs`: what layMistCarpet will lay. */
export function mistLayers(carpetPuffs) {
  const layer = (zIndex, maxParticles, blendMode) => ({
    kind: LAYER_KIND.PARTICLES,
    zIndex, // which layer's see-through pixels go over the others'
    maxParticlesPerThread: maxParticles,
    sortWithEntities: true,
    blendMode,
  });
  return {
    // A layer forgets its oldest calls as new ones come, so what lasts does not share one with what keeps coming: the
    // carpet, sent once, is alone in its own, and the banks are apart from the hundreds of steps a second.
    [CARPET_LAYER]: layer(3.4, Math.max(carpetPuffs, 64), BLEND_MODES.NORMAL),
    [BANK_LAYER]: layer(3.45, 4096, BLEND_MODES.NORMAL),
    [VAPOUR_LAYER]: layer(3.5, 16384, BLEND_MODES.NORMAL),
    [SPARK_LAYER]: layer(3.6, 8192, BLEND_MODES.ADD),
  };
}

/**
 * Lay the carpet: `count` puffs that stay, thicker in some places than in others. One call a cell of the world, so the
 * cells out of view are not drawn.
 */
export function layMistCarpet(rng, count, worldWidth, worldHeight) {
  const CELL_WIDTH = 240;
  const CELL_HEIGHT = 140;
  const columns = Math.ceil(worldWidth / CELL_WIDTH);
  const rows = Math.ceil(worldHeight / CELL_HEIGHT);
  const thickness = mistMap(rng, columns, rows);
  const total = thickness.reduce((sum, t) => sum + t, 0);
  for (let cell = 0; cell < thickness.length; cell++) {
    const puffs = Math.floor((count * thickness[cell]) / total);
    if (puffs === 0) continue;
    const left = (cell % columns) * CELL_WIDTH;
    const top = Math.floor(cell / columns) * CELL_HEIGHT;
    ParticleEmitter.emit({
      layer: CARPET_LAYER,
      gravity: 0,
      count: puffs,
      x: { min: left, max: left + CELL_WIDTH },
      y: { min: top, max: top + CELL_HEIGHT },
      z: { min: 2, max: 12 },
      lifespan: CARPET_LIFE_MS,
      texture: PUFF_TEXTURE,
      scaleX: { min: 0.8, max: 1.7 },
      scaleY: { min: 0.32, max: 0.58 }, // low: it reaches the knees
      rotation: { min: -0.122, max: 0.122 },
      tint: MIST_COLOR,
      alpha: { min: 0.2, max: 0.49 }, // under 0.5 no pixel is solid, so each puff is drawn once, not twice
    });
  }
}

/** How thick the mist is in each cell, 0 to about 1: a few random points and a smooth slope between them. */
function mistMap(rng, columns, rows) {
  const STEP = 4; // cells between two points
  const across = Math.ceil(columns / STEP) + 2;
  const points = Float32Array.from({ length: across * (Math.ceil(rows / STEP) + 2) }, () => rng());
  const smooth = (t) => t * t * (3 - 2 * t);
  const out = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const px = Math.floor(column / STEP);
      const py = Math.floor(row / STEP);
      const tx = smooth((column % STEP) / STEP);
      const ty = smooth((row % STEP) / STEP);
      const above = points[py * across + px] * (1 - tx) + points[py * across + px + 1] * tx;
      const below = points[(py + 1) * across + px] * (1 - tx) + points[(py + 1) * across + px + 1] * tx;
      const value = above * (1 - ty) + below * ty;
      out.push(0.15 + value * value * 1.6); // never quite clear
    }
  }
  return out;
}

// What keeps coming (banks, breath, steps, fires, fireflies) makes no garbage. What varies only by where it is, is a
// preset, compiled once: an emit passes the place, and the preset's x, y and z are counted from it. What varies in more
// (the world's size, a breath's heading) is one config, made once, that each call writes its numbers into.

/** Banks of mist: driftMist writes the world's size and the count into it. The wind takes them to the right. */
const BANKS = {
  layer: BANK_LAYER,
  gravity: 0,
  count: 0,
  x: { min: -200, max: 0 },
  y: { min: 0, max: 0 },
  z: { min: 6, max: 26 },
  vx: { min: 9, max: 27 },
  lifespan: { min: 12000, max: 24000 },
  texture: PUFF_TEXTURE,
  scaleX: { from: 0.8, to: { min: 2.6, max: 4 }, ease: PARTICLE_EASE.QUAD_OUT },
  scaleY: { from: 0.3, to: { min: 0.7, max: 1.1 }, ease: PARTICLE_EASE.QUAD_OUT },
  tint: MIST_COLOR,
  alpha: { from: { min: 0.1, max: 0.24 }, to: 0, ease: PARTICLE_EASE.QUAD_IN },
};

/** Banks of mist born anywhere in the world: `count` of them. */
export function driftMist(count, worldWidth, worldHeight) {
  BANKS.count = count;
  BANKS.x.max = worldWidth;
  BANKS.y.max = worldHeight;
  ParticleEmitter.emit(BANKS);
}

/** A breath: breathe writes the mouth's place and the velocity of its heading into it. */
const BREATH = {
  layer: VAPOUR_LAYER,
  count: 3,
  x: 0,
  y: 0,
  z: 0,
  vx: { min: 0, max: 0 }, // px/s
  vy: { min: 0, max: 0 },
  drag: 1.5,
  gravity: -5.4,
  delay: { min: 0, max: 250 },
  lifespan: { min: 700, max: 1500 },
  texture: PUFF_TEXTURE,
  scale: { from: 0.05, to: { min: 0.16, max: 0.28 }, ease: PARTICLE_EASE.QUAD_OUT },
  rotation: { min: 0, max: Math.PI * 2 },
  tint: 0xf4f8ff,
  alpha: { from: 0.5, to: 0 },
};

/** A breath in the cold, from a mouth at (x, y), `height` px over the floor, towards `heading` (radians). */
export function breathe(x, y, height, heading) {
  BREATH.x = x;
  BREATH.y = y;
  BREATH.z = height;
  // Faster along x than along y: the floor is seen from above at a slant.
  setSpread(BREATH.vx, Math.cos(heading) * 21, 6);
  setSpread(BREATH.vy, Math.sin(heading) * 12, 3);
  ParticleEmitter.emit(BREATH);
}

/** Where a foot stirs the mist: a few low puffs about it. */
const STEP_MIST = ParticleEmitter.define({
  layer: VAPOUR_LAYER,
  count: 2,
  x: { min: -6, max: 6 },
  y: { min: -1, max: 3 },
  z: { min: 0, max: 3 },
  vx: { min: -15, max: 15 },
  vy: { min: -6, max: 6 },
  vz: { min: 3, max: 12 },
  drag: 1.2,
  gravity: 0,
  lifespan: { min: 800, max: 1800 },
  texture: PUFF_TEXTURE,
  scale: { from: 0.12, to: { min: 0.3, max: 0.5 }, ease: PARTICLE_EASE.QUAD_OUT },
  rotation: { min: 0, max: Math.PI * 2 },
  tint: MIST_COLOR,
  alpha: { from: 0.4, to: 0 },
});

/** A foot that stirs the mist at (x, y). */
export function stirMist(x, y) {
  ParticleEmitter.emitPreset(STEP_MIST, x, y, 0);
}

/** A lick of a fire's flame. */
const FLAME = ParticleEmitter.define({
  layer: SPARK_LAYER,
  count: 4,
  x: { min: -7, max: 7 },
  y: { min: -3, max: 3 },
  z: { min: 0, max: 4 },
  vz: { min: 24, max: 66 },
  gravity: 0,
  delay: { min: 0, max: 100 },
  lifespan: { min: 350, max: 800 },
  texture: PUFF_TEXTURE,
  scale: { from: { min: 0.16, max: 0.3 }, to: 0.04 },
  rotation: { min: 0, max: Math.PI * 2 },
  tint: { from: 0xffd080, to: 0xff4810 },
  alpha: { from: 0.9, to: 0, ease: PARTICLE_EASE.QUAD_IN },
});
/** A puff of a fire's smoke, in the banks' layer: it lives long. */
const FIRE_SMOKE = ParticleEmitter.define({
  layer: BANK_LAYER,
  count: 1,
  x: { min: -5, max: 5 },
  y: { min: -2, max: 2 },
  z: { min: 20, max: 30 },
  vx: { min: 1.2, max: 12 },
  vz: { min: 24, max: 42 },
  gravity: 0,
  lifespan: { min: 4000, max: 7500 },
  texture: PUFF_TEXTURE,
  scale: { from: 0.14, to: { min: 0.7, max: 1.2 } },
  rotation: { min: 0, max: Math.PI * 2 },
  angularVelocity: { min: -0.349, max: 0.349 },
  tint: { min: 0x7c7a80, max: 0xa8a6aa },
  alpha: { from: 0.42, to: 0, ease: PARTICLE_EASE.QUAD_OUT },
});
/** A few sparks a fire throws up now and then. */
const FIRE_SPARKS = ParticleEmitter.define({
  layer: SPARK_LAYER,
  count: 3,
  x: { min: -5, max: 5 },
  y: { min: -2, max: 2 },
  z: { min: 5, max: 14 },
  vx: { min: -18, max: 27 },
  vy: { min: -6, max: 6 },
  vz: { min: 48, max: 108 },
  drag: 0.5,
  gravity: -7.2,
  lifespan: { min: 900, max: 2600 },
  texture: PUFF_TEXTURE,
  scale: 0.05,
  tint: { from: 0xffc060, to: 0xff3800 },
  alpha: { from: 1, to: 0, ease: PARTICLE_EASE.CUBIC_IN },
});

/** A moment of a camp fire at (x, y): a lick of flame, its smoke (`smoke`: the share of moments with a puff), and now and then a few sparks. */
export function feedFire(x, y, smoke = 1) {
  ParticleEmitter.emitPreset(FLAME, x, y, 0);
  if (smoke === 1 || Math.random() < smoke) ParticleEmitter.emitPreset(FIRE_SMOKE, x, y, 0);
  if (Math.random() > 0.35) return;
  ParticleEmitter.emitPreset(FIRE_SPARKS, x, y, 0);
}

/** Fireflies: lightFireflies writes the world's size and the count into it. */
const FIREFLIES = {
  layer: SPARK_LAYER,
  gravity: 0,
  count: 0,
  x: { min: 0, max: 0 },
  y: { min: 0, max: 0 },
  z: { min: 8, max: 46 },
  vx: { min: -18, max: 18 },
  vy: { min: -7.2, max: 7.2 },
  vz: { min: -2.4, max: 4.8 },
  delay: { min: 0, max: 400 },
  lifespan: { min: 1200, max: 3600 },
  texture: PUFF_TEXTURE,
  scale: { from: 0.04, to: 0.1, ease: PARTICLE_EASE.EXPO_OUT },
  tint: 0xe4ff70,
  alpha: { from: 1, to: 0, ease: PARTICLE_EASE.QUAD_IN },
};

/** `count` fireflies anywhere in the world: each lights up, wanders a little and goes dark. */
export function lightFireflies(count, worldWidth, worldHeight) {
  FIREFLIES.count = count;
  FIREFLIES.x.max = worldWidth;
  FIREFLIES.y.max = worldHeight;
  ParticleEmitter.emit(FIREFLIES);
}

/** A range from a little under `center` to a little over it, written into `range`. */
function setSpread(range, center, half) {
  range.min = center - half;
  range.max = center + half;
}
