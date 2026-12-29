// bigBlast.js – one explosion made of as many particles as asked for: bigBlast(x, y, { particles, radius }).
//
// Every particle but the glow has a height, in a layer that sorts with the entities: its x and y are its place on the
// floor, so each of its pixels is hidden by what stands nearer the camera and hides what stands behind it.
//
//   fire    glowing puffs that burst from the middle and die in a second, and embers that rain for longer
//   column  the smoke that climbs from the middle and opens on top
//   ring    the dust that rolls along the floor, around whatever stands there
//   dirt    solid clods that fly, bounce once and fade on the floor
//
// More particles are not a bigger blast but a finer one: each puff is drawn smaller, so that the smoke covers the same
// screen the same number of times. The GPU then fills about as many pixels with 10 000 particles as with a million, and
// what grows is the particles themselves.
//
// An emit draws each particle from its ranges, so a part is thrown as a few dozen calls, one per lobe, each with
// a push and a shade of its own: that is what gives a cloud its lumps.

const { ParticleEmitter, Decal, LAYER_KIND, BLEND_MODES, PARTICLE_EASE } = WEED;

/** The layers' names. */
const into = { fire: 'blastFire', smoke: 'blastSmoke', dirt: 'blastDirt' };
/**
 * For a scene short of layers (the engine holds sixteen): the blasts go into some of its own that are of the same kind, given
 * by name, { fire, smoke, dirt }. Before bigBlastLayers, in the scene's module, which every thread reads.
 */
export const blastInto = (names) => Object.assign(into, names);

/** What a blast is made of, as shares of its particles. */
const FIRE_SHARE = 0.23;
const EMBER_SHARE = 0.02;
const COLUMN_SHARE = 0.3;
const RING_SHARE = 0.35;
const DIRT_SHARE = 0.1;

const TAU = Math.PI * 2;
/** The floor is seen at an angle: a circle on it is drawn this much flatter. */
const SQUASH = 0.6;

const PUFF_TEXTURE = 'smokePuff';
const PUFF_PX = 96; // its width
const CLOD_TEXTURE = '_whiteCircle'; // built-in, 8 × 8
const CLOD_BOUNCINESS = 0.3;
const CLOD_FADE_MS = 1500; // on the floor, once it is still

/** The puffs' picture, for a scene's static assets.textures. */
export const bigBlastTextures = { [PUFF_TEXTURE]: '/demos/img/smokePuff.png' };

/**
 * The layers of the blasts, for a scene's static config.layers: they hold `maxParticles` at once between the three.
 * Past that the oldest are left out.
 */
export function bigBlastLayers(maxParticles) {
  const layer = (zIndex, share, blendMode) => ({
    kind: LAYER_KIND.PARTICLES,
    zIndex, // among the entities: which layer's see-through pixels go over the others'
    maxParticlesPerThread: Math.round(maxParticles * share),
    sortWithEntities: true,
    blendMode,
  });
  return {
    [into.dirt]: layer(3.4, DIRT_SHARE, BLEND_MODES.NORMAL),
    [into.smoke]: layer(3.5, COLUMN_SHARE + RING_SHARE, BLEND_MODES.NORMAL),
    [into.fire]: layer(3.6, FIRE_SHARE + EMBER_SHARE, BLEND_MODES.ADD),
  };
}

/**
 * Set off a blast. From a logic worker.
 * @param {number} x
 * @param {number} y
 * @param {object} blast
 * @param {number} blast.particles how many particles it throws
 * @param {number} blast.radius px: the fireball's; the dust reaches about two and a half times as far
 * @param {(x: number, y: number, radius: number) => void} [blast.fire] for a scene whose fire has a look of its own: throws the
 *   fireball and its embers, in the place of this file's
 */
export function bigBlast(x, y, { particles, radius, fire }) {
  emitGlow(x, y, radius);
  if (fire) {
    fire(x, y, radius);
  } else {
    emitFire(x, y, Math.round(particles * FIRE_SHARE), radius);
    emitEmbers(x, y, Math.round(particles * EMBER_SHARE) - 1, radius); // the glow is one of them
  }
  emitColumn(x, y, Math.round(particles * COLUMN_SHARE), radius);
  emitRing(x, y, Math.round(particles * RING_SHARE), radius);
  emitDirt(x, y, Math.round(particles * DIRT_SHARE), radius);
  stampScorch(x, y, radius);
}

/** The light of the blast on the floor: one wide flat glow. */
function emitGlow(x, y, radius) {
  const scale = (radius * 7) / PUFF_PX;
  ParticleEmitter.emit({
    layer: into.fire,
    flat: true,
    count: 1,
    x,
    y,
    texture: PUFF_TEXTURE,
    scaleX: scale,
    scaleY: scale * SQUASH,
    tint: 0xff9a40,
    alpha: { from: 0.9, to: 0, ease: PARTICLE_EASE.QUAD_OUT },
    lifespan: 900,
  });
}

/** The fireball: lobes thrown every way, up most of all, that stop short in the air and burn out. */
function emitFire(x, y, count, radius) {
  const drag = 4;
  const puff = puffScale(count, 2.5 * radius * radius, 60);
  for (const { n, angle } of lobes(count, 40)) {
    const reach = radius * random(0.15, 0.85);
    const climb = radius * random(0.1, 1.1);
    emitPuffs({
      layer: into.fire,
      count: n,
      x: around(x, radius * 0.12),
      y: around(y, radius * 0.12 * SQUASH),
      z: { min: 0, max: radius * 0.25 },
      ...push(angle, reach, climb, drag, radius * 0.35),
      drag,
      gravity: climbForever(30, drag),
      delay: { min: 0, max: 160 },
      lifespan: { min: 450, max: 1700 },
      scale: { from: { min: puff * 0.5, max: puff }, to: puff * 1.7, ease: PARTICLE_EASE.QUAD_OUT },
      tint: { from: shaded(0xffb860, random(0.6, 1)), to: 0x7a1600, ease: PARTICLE_EASE.QUAD_OUT },
      alpha: { from: 0.075, to: 0, ease: PARTICLE_EASE.QUAD_IN },
    });
  }
}

/** Embers: points of light thrown high, that fall slowly and go out. */
function emitEmbers(x, y, count, radius) {
  const drag = 1.2;
  for (const { n, angle } of lobes(count, 16)) {
    emitPuffs({
      layer: into.fire,
      count: n,
      x: around(x, radius * 0.2),
      y: around(y, radius * 0.2 * SQUASH),
      z: { min: 0, max: radius * 0.3 },
      ...push(angle, radius * random(0.4, 1.8), radius * random(1, 2.4), drag, radius * 0.6),
      drag,
      gravity: 108,
      lifespan: { min: 900, max: 4200 },
      scale: { min: 0.02, max: 0.05 },
      tint: { from: 0xffd070, to: 0xff3000 },
      alpha: { from: 1, to: 0, ease: PARTICLE_EASE.CUBIC_IN },
    });
  }
}

/** The smoke: it comes out for a second after the flash, climbs, and opens the higher it gets. */
function emitColumn(x, y, count, radius) {
  const drag = 1.1;
  const puff = puffScale(count, 3 * radius * radius, 30);
  for (const { n, angle } of lobes(count, 56)) {
    const height = Math.random(); // 0 the foot of the column, 1 its top
    const shade = random(0.4, 1.3);
    emitPuffs({
      layer: into.smoke,
      count: n,
      x: around(x, radius * 0.22),
      y: around(y, radius * 0.22 * SQUASH),
      z: { min: 0, max: radius * 0.35 },
      ...push(angle, radius * (0.1 + 0.9 * height * Math.random()), radius * (0.3 + 1.9 * height), drag, radius * 0.22),
      drag,
      gravity: climbForever(22, drag),
      delay: { min: 60, max: 1000 },
      lifespan: { min: 2500, max: 7000 },
      scale: { from: { min: puff * 0.5, max: puff }, to: puff * 2.2, ease: PARTICLE_EASE.QUAD_OUT },
      tint: { from: shaded(0x6a5444, shade), to: shaded(0x6c686a, shade) },
      alpha: { from: 0.5, to: 0, ease: PARTICLE_EASE.QUAD_IN },
    });
  }
}

/** The dust: a ring that runs along the floor and slows down. */
function emitRing(x, y, count, radius) {
  const drag = 1.7;
  const puff = puffScale(count, 9 * radius * radius, 12);
  for (const { n, angle } of lobes(count, 64)) {
    const shade = random(0.65, 1.15);
    emitPuffs({
      layer: into.smoke,
      count: n,
      x: around(x + Math.cos(angle) * radius * 0.3, radius * 0.12),
      y: around(y + Math.sin(angle) * radius * 0.3 * SQUASH, radius * 0.12 * SQUASH),
      z: { min: 1, max: radius * 0.08 },
      ...push(angle, radius * random(0.2, 2.4), radius * 0.06, drag, radius * 0.3),
      drag,
      gravity: climbForever(5, drag),
      delay: { min: 0, max: 120 },
      lifespan: { min: 2200, max: 6500 },
      scale: { from: { min: puff * 0.4, max: puff * 0.8 }, to: puff * 2, ease: PARTICLE_EASE.QUAD_OUT },
      tint: { from: shaded(0xb09068, shade), to: shaded(0x988a78, shade) },
      alpha: { from: 0.42, to: 0, ease: PARTICLE_EASE.QUAD_IN },
    });
  }
}

/** The dirt: solid clods in jets that go up, come down, bounce once and fade where they stop. */
function emitDirt(x, y, count, radius) {
  const gravity = 576; // px/s²
  for (const { n, angle } of lobes(count, 60)) {
    const up = Math.sqrt(2 * gravity * radius * random(0.3, 1.8)); // the speed that reaches that height, px/s
    const flightSeconds = (2 * up) / gravity;
    const out = (radius * random(0.5, 2.4)) / flightSeconds; // px/s
    // The clod that is up the longest: thrown a quarter harder, from the highest start, it falls, bounces once and fades.
    // Its place in the layer is free for the next blast from then on.
    const fastest = 1.25 * up;
    const landing = Math.sqrt(fastest * fastest + 2 * gravity * 0.1 * radius);
    const inTheAirMs = (1000 * (fastest + landing + 2 * CLOD_BOUNCINESS * landing)) / gravity;
    ParticleEmitter.emit({
      layer: into.dirt,
      count: n,
      x: around(x, radius * 0.2),
      y: around(y, radius * 0.2 * SQUASH),
      z: { min: 0, max: radius * 0.1 },
      vx: around(Math.cos(angle) * out, out * 0.4),
      vy: around(Math.sin(angle) * out * SQUASH, out * 0.4 * SQUASH),
      vz: around(up, up * 0.25),
      gravity,
      bounces: 1,
      bounciness: CLOD_BOUNCINESS,
      bounceFriction: 0.5,
      fadeOnTheFloor: CLOD_FADE_MS,
      lifespan: inTheAirMs + CLOD_FADE_MS + 100,
      texture: CLOD_TEXTURE,
      scale: { min: 0.12, max: 0.4 },
      tint: { min: 0x2e2012, max: 0x7a5c3a },
    });
  }
}

/** The burnt floor: a few dark stains, one over another. */
function stampScorch(x, y, radius) {
  for (let k = 0; k < 14; k++) {
    const away = radius * 0.6 * Math.random();
    const angle = Math.random() * TAU;
    const scale = (radius * random(0.5, 1.1)) / PUFF_PX;
    Decal.stamp({
      x: x + Math.cos(angle) * away,
      y: y + Math.sin(angle) * away * SQUASH,
      texture: PUFF_TEXTURE,
      scaleX: scale,
      scaleY: scale * SQUASH,
      tint: 0x14100a,
      alpha: 0.3,
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------------

/** One call of soft puffs, each turned any way. */
function emitPuffs(cfg) {
  cfg.texture = PUFF_TEXTURE;
  cfg.rotation = { min: 0, max: TAU };
  ParticleEmitter.emit(cfg);
}

/** `count` particles split between at most `most` lobes, each towards its own part of the circle. */
function lobes(count, most) {
  const n = Math.min(most, count);
  const out = [];
  for (let k = 0; k < n; k++) {
    out.push({
      n: Math.floor(((k + 1) * count) / n) - Math.floor((k * count) / n),
      angle: ((k + Math.random()) / n) * TAU,
    });
  }
  return out;
}

/**
 * The speeds that carry a lobe `reach` px along the floor towards `angle` and `climb` px up before its drag (1/s) stops
 * it, each particle up to `spread` px off. px/s.
 */
function push(angle, reach, climb, drag, spread) {
  const speedFor = (px) => px * drag; // with drag d a particle launched at v coasts v / d px
  return {
    vx: around(speedFor(Math.cos(angle) * reach), speedFor(spread)),
    vy: around(speedFor(Math.sin(angle) * reach * SQUASH), speedFor(spread * SQUASH)),
    vz: { min: speedFor(Math.max(climb - spread, 0)), max: speedFor(climb + spread) },
  };
}

/** The gravity (px/s²) that, with that drag (1/s), ends up lifting a particle at `pxPerSecond`. */
const climbForever = (pxPerSecond, drag) => -pxPerSecond * drag;

/** How big each of `count` puffs is drawn so that together they cover `area` px² `times` over. */
function puffScale(count, area, times) {
  const px = Math.sqrt((area * times) / Math.max(count, 1));
  return Math.min(Math.max(px, 2.5), 200) / PUFF_PX;
}

/** A colour with each channel times `k`. */
function shaded(color, k) {
  const channel = (shift) => Math.min(255, Math.round(((color >> shift) & 255) * k)) << shift;
  return channel(16) | channel(8) | channel(0);
}

const random = (min, max) => min + (max - min) * Math.random();
const around = (center, half) => ({ min: center - half, max: center + half });
