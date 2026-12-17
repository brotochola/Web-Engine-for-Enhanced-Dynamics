// gore.js – the blood of LPC Blast's people, and what is left of one a blast was too strong for.
//
// A person bleeds four ways:
//   - It bursts (burstIntoGibs): its body parts, bits of guts (light pink) and its blood and guts (pink to dark red) fly
//     along the blast's push (from the blast, through the body and out the other side) and stay on the ground as stains.
//   - Thrown, it leaves a trail of red drops behind it while it flies (bleedInFlight), and a splash where it lands
//     (bleedOnLanding).
//   - It hits something hard, another person or a lamp post (bleedOnHit): a red spray at the contact, toward what it hit.
// Only a burst shows pink: it is guts.
//
// Every .lpc character carries its body cut into loose parts (`parts.blown` in the file: head, chest, hips, upper arms,
// forearms, thighs, shins, per direction; sideways the far arm is hidden). Each part is a frame of the atlas of its own
// name, `${character}_part_blown_${direction}_${fragment}`: a particle can draw it, and the decal stamp can stamp it.
//
// Everything here is a particle with height (ParticleEmitter.emit) in the gore layer: it starts in the air (z > 0),
// falls with gravity and may bounce. When it lands for good (`stayOnTheFloor`) the GPU stamps it into the decals on
// the frame it lands, turned as it was drawn when it landed, and the particle is gone a few frames later. So the parts and the blood
// stay on the ground as stains, like Blastforge's debris, each part at the angle its spin left it. A stain stamped later
// covers one stamped before: the parts are thrown higher than the blood, so they land after it and lie on top of it,
// where they can be seen.
//
// Particles are worked out in the renderer from the recipe a call writes (ranges and one seed: the numbers are drawn on
// the GPU), so a burst costs a call, not its particles, and nothing after it: hundreds of people can burst in one tick
// (300 people are about 300 000 particles). The price is that nothing reads a particle back. A call whose particles stay
// on the floor leaves the layer's ring with its last flight, so one long lifespan does for every particle here (see
// "Lifespan").
//
// The engine cannot be asked where a particle is nor have one particle leave others behind (no trails). The parts'
// blood trails work around that: each flying part is thrown together with a few drops on the same heading, slower.
// They fly in a line behind the part and land in a line behind where it lands. A flying person is an entity, so its
// trail is plain: a few drops from where it is, every frame.
//
// Units are the particle system's, the same as the physics': px/s, px/s² for gravity, radians, rad/s for spins,
// milliseconds. Heights and vertical speeds are px of height and px of height/s, positive up (Transform.z's), so a
// person's height and BlastedPeople.vz pass straight in. They were tuned on the screen, where the camera draws a px of
// height HEIGHT_SCALE_Y px tall: each is written as its screen size over that. The people's velocities (Box2D's) are
// px/s too: they pass straight in.


const { ParticleEmitter, Decal, AdobeAnimRegistry, mixTint, LAYER_KIND } = WEED;

/** The particle layer the gore goes into (goreLayers() makes it). */
export const GORE_LAYER = 'gore';

/** LPC Blast's camera draws a px of height this many px tall (its heightScaleY: lpcBlastScene.js's ART_HEIGHT_SCALE_Y). */
const HEIGHT_SCALE_Y = 0.7516549042792687;
/** A range of heights (px) or vertical speeds (px/s) tuned on the screen (screen px), in px of height. */
const fromScreen = (min, max) => ({ min: min / HEIGHT_SCALE_Y, max: max / HEIGHT_SCALE_Y });
/**
 * Gravity on parts and blood, px of height/s² (720 screen px/s²): a part thrown up at 240 screen px/s is back down in
 * under a second.
 */
export const GORE_GRAVITY = 720 / HEIGHT_SCALE_Y;

/**
 * The gore's layer, for a scene's static config.layers: particles that sort with the entities, each by its own
 * place on the floor, so a person standing in front of a part hides it and a part in front of a person hides them.
 * @param {object} options
 * @param {number} options.zIndex where it draws among the other sorted layers
 * @param {number} options.maxParticlesPerThread how many particles of each logic worker's people it draws at once (those in view)
 */
export function goreLayers({ zIndex, maxParticlesPerThread }) {
  return {
    [GORE_LAYER]: {
      kind: LAYER_KIND.PARTICLES,
      zIndex,
      maxParticlesPerThread,
      sortWithEntities: true,
    },
  };
}

// Parts
/** A part leaves at this share of the kick the blast gave the body (px/s): parts fly less far than a thrown body. */
const PART_SPEED_SHARE = 0.18;
/**
 * The slowest and fastest a part leaves, px/s: even a burst just past a low threshold strews the parts 20 to 90 px apart
 * (each one seen, not a heap), and even the biggest blast leaves them in view (about 300 px away at most).
 */
const MIN_PART_SPEED = 110;
const MAX_PART_SPEED = 280;
/** Each part's speed is the burst's times this: some drop near the body, some fly the furthest. */
const PART_SPEED_RANGE = Object.freeze({ min: 0.35, max: 2 });
/** How high a part is thrown, px of height/s: higher than any blood drop, so it lands last and lies on top of the blood. */
const PART_LIFT = Object.freeze(fromScreen(180, 276));
/** Parts fan out up to this far either side of the kick's heading, radians. */
const PART_FAN = 0.75;
/** How much a part's place on the body turns its heading, per px off the middle: the left arm goes further left. */
const PART_SPREAD_FROM_BODY = 0.03;
/** One bounce, low: parts tumble once and stay. */
const PART_BOUNCES = 1;
const PART_BOUNCINESS = 0.3;
const PART_BOUNCE_FRICTION = 0.45;
/** How fast a part spins, rad/s, either way: one to three turns a second. */
const PART_SPIN_MIN = Math.PI * 2;
const PART_SPIN_MAX = Math.PI * 6;

// Textures: built-ins, tinted.
/** An 8×8 white disc: a drop. Small drops look like pixel art at the camera's zoom. */
const DROP_TEXTURE = '_whiteCircle';
/** A 64×64 white disc: a pool of blood under a body. */
const POOL_TEXTURE = '_whiteCircle_64x64';
/** An 8×8 white square: a bit of guts, its corners showing as it spins. */
const CHUNK_TEXTURE = '_white';

// Colors. A tint range is drawn with one random t for its three channels, so it runs along a straight line of colors:
// pink to red is every pink and red between, never a stray green. Pink is guts: only a person that bursts shows it. A
// person that bleeds (in flight, landing, on a hit) bleeds red.
/** Blood: bright red to red. */
export const BLOOD_RED = Object.freeze({ min: 0xd01818, max: 0x9a0a10 });
/** Most of it: red to almost black. */
export const BLOOD_DARK = Object.freeze({ min: 0x9a0a10, max: 0x3c0006 });
/** Guts torn to a pulp, pink to red: a burst's spray runs from here to BLOOD_DARK. */
export const GUTS_RED = Object.freeze({ min: 0xf27890, max: 0xb3101e });
/** Bits of guts: very light pink to pink. */
export const GUTS_PINK = Object.freeze({ min: 0xffe2e8, max: 0xf2a0b2 });
/** Bits of meat: dark pink to dark red. */
const MEAT_RED = Object.freeze({ min: 0xd8566e, max: 0x7a1020 });
/** Each group of drops is split between tones by these shares (one emit per tone). */
const tones = (...pairs) => Object.freeze(pairs.map(([tint, share]) => Object.freeze({ tint, share })));
/** A person bleeding: reds only. */
const BLEED_TONES = tones([BLOOD_RED, 0.4], [BLOOD_DARK, 0.6]);
/** A person bursting: guts and blood, pink to dark red. */
const BURST_TONES = tones([GUTS_RED, 0.3], [BLOOD_RED, 0.3], [BLOOD_DARK, 0.4]);
const CHUNK_TONES = tones([GUTS_PINK, 0.7], [MEAT_RED, 0.3]);
const POOL_DARK = 0x3e0000;
const POOL_LIGHT = 0x7a0a10;

// How much of each, at a kick just past the burst threshold and bloodAmount 1; a stronger kick scales them up to
// GORE_SCALE_MAX times.
const MIST_DROPS = 50; // a wide fan of fine drops along the push
const SPRAY_DROPS = 110; // the spray along the push, as far as the parts go
const BIG_SPLATS = 10; // fat drops that fall close and leave the big stains
const TRAIL_DROPS_PER_PART = 10;
const GUTS_CHUNKS = 36; // bits of guts, thrown like the parts (not blood: the panel's Blood knob leaves them be)
const POOL_STAMPS = 4;
const GORE_SCALE_MAX = 2;

// Bleeding while thrown, on landing and on a hit.
/** Drops a flying person sheds per second (at bloodAmount 1). */
const FLIGHT_DROPS_PER_SECOND = 70;
/** A shed drop keeps this share of the body's velocity: slower than the body, it falls behind. */
const FLIGHT_DROP_SPEED_SHARE = Object.freeze({ min: 0.2, max: 0.7 });
/** Drops on a landing at LANDING_SPEED_REF px of height/s (straight down); faster landings splash more, up to twice. */
const LANDING_DROPS = 40;
const LANDING_SPEED_REF = 300 / HEIGHT_SCALE_Y;
const LANDING_POOLS = 2;
/** Drops on a hit just past the panel's threshold; a hit at 2.5 times the threshold sprays 2.5 times as many. */
const HIT_DROPS = 30;
const HIT_SCALE_MAX = 2.5;
/** Where on the body the bleeding starts: the chest, px of height above the feet. */
const CHEST_Z = 22 / HEIGHT_SCALE_Y;
/** How far either way of it the drops start, px of height. */
const CHEST_SPREAD_Z = 6 / HEIGHT_SCALE_Y;

// Where on the body each kind of burst drop starts, px of height above the feet.
const MIST_Z = Object.freeze(fromScreen(8, 34));
const SPRAY_Z = Object.freeze(fromScreen(10, 30));
const SPLAT_Z = Object.freeze(fromScreen(12, 26));
const CHUNK_Z = Object.freeze(fromScreen(12, 30));

// ---------------------------------------------------------------------------------------------------------------------
// Lifespan
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Every gore particle's lifespan, 10 s: longer than any flight here, so a particle is never still in the air when its
 * life ends (it would vanish without a stain). It costs nothing to give: the engine ends a call whose particles stay on
 * the floor with the last flight it works out from the call's own heights and speeds (drag not counted), a few frames
 * after the last lands, so the lifespan does not keep the ring and no height of person or strength of blast needs
 * another number.
 */
export const GORE_LIFESPAN_MS = 10000;

// ---------------------------------------------------------------------------------------------------------------------
// The parts of a character
// ---------------------------------------------------------------------------------------------------------------------

const partsCache = new Map(); // `${character}/${direction}` -> pieces
const warnedWithoutParts = new Set();

/**
 * The loose parts of `character` facing `direction`: each piece's atlas frame and where it rests, its centre from the
 * feet (px, y down: negative is up the body). The engine reads them from the .lpc file into the character's asset
 * (AdobeAnimRegistry.getAsset(name).lpcParts, on every thread), though the guide and the types do not list that field
 * yet. The pieces differ by character (one or two for the head, say), so they are not guessed: a character without
 * them bursts into blood alone, with one warning.
 * @param {string} character the LpcCharacters asset name
 * @param {'up'|'left'|'down'|'right'} direction
 * @returns {{ texture: string, x: number, y: number, thrown: number }[]} `thrown`: the preset that throws it
 */
export function blownParts(character, direction) {
  const key = `${character}/${direction}`;
  let pieces = partsCache.get(key);
  if (pieces !== undefined) return pieces;
  pieces = [];
  const fromFile = AdobeAnimRegistry.getAsset(character)?.lpcParts?.blown?.[direction];
  if (fromFile) {
    for (const fragmentPieces of Object.values(fromFile)) {
      for (const { texture, x, y } of fragmentPieces) pieces.push({ texture, x, y, thrown: thrownPart(texture, x) });
    }
  } else if (!warnedWithoutParts.has(character)) {
    warnedWithoutParts.add(character);
    console.warn(`lpcBlastScene: ${character} has no parts.blown facing ${direction}: it bursts into blood alone`);
  }
  partsCache.set(key, pieces);
  return pieces;
}

/** Reads and prepares `character`'s parts, facing every way, so its first burst has only to throw them. */
export function readyToBurst(character) {
  for (const direction of ['up', 'left', 'down', 'right']) blownParts(character, direction);
}

// ---------------------------------------------------------------------------------------------------------------------
// The particles' configs
// ---------------------------------------------------------------------------------------------------------------------

// A burst throws its parts and drops in some 50 emits, and hundreds of people may burst in one tick, so everything a burst
// throws is a preset: ParticleEmitter.define works a config out once, and each emit gives only what varies (the place,
// the heading, how many, how fast). A preset's x, y and z are from where the emit is.
//
// What a person bleeds in flight, landing or on a hit is a few emits a frame, each with ranges of its own: one config
// object a kind, filled in and given to emit(), which reads it as it is called and keeps nothing of it. The drops'
// `count` and `tint` are set per emit by emitInTones().

/**
 * A body part on its way: its texture, and the way it spins (out from the body's middle). Its speed is 1: the emit's
 * factor is its speed, px/s.
 */
function thrownPart(texture, xOnBody) {
  const way = xOnBody < 0 ? -1 : 1;
  return ParticleEmitter.define({
    layer: GORE_LAYER,
    texture,
    y: { min: -1.5, max: 1.5 },
    speed: 1,
    gravity: GORE_GRAVITY,
    lifespan: GORE_LIFESPAN_MS,
    rotation: { min: 0, max: Math.PI * 2 },
    angularVelocity: { min: way * PART_SPIN_MIN, max: way * PART_SPIN_MAX },
    bounces: PART_BOUNCES,
    bounciness: PART_BOUNCINESS,
    bounceFriction: PART_BOUNCE_FRICTION,
    stayOnTheFloor: true,
  });
}

/** A drop config: a heading (dirX, dirY) with a spread, or plain velocities, filled in by each caller. */
function dropConfig(fields) {
  return {
    layer: GORE_LAYER,
    count: 0,
    texture: DROP_TEXTURE,
    gravity: GORE_GRAVITY,
    lifespan: GORE_LIFESPAN_MS,
    scale: { min: 0.2, max: 0.6 },
    tint: BLOOD_DARK,
    alpha: { min: 0.85, max: 1 },
    stayOnTheFloor: true,
    ...fields,
  };
}

/** A preset a tone of the drops `fields` describe, each with its share of them. */
function dropsInTones(tones, fields) {
  return tones.map(({ tint, share }) => ({ share, preset: ParticleEmitter.define({ ...dropConfig(fields), tint }) }));
}

// What a burst throws, at the speed factor its emit gives: the trail, the spray and the bits of guts at a part's speed
// (px/s), so their `speed` is a range of shares of it; the mist at a factor of the gore and the splats at 1, so theirs is
// px/s. The vertical speeds (px of height/s) are lower than the parts' (PART_LIFT): the blood lands first, and the parts
// on top of it.
/** The drops behind a part, on its heading: they land in a line behind it. */
const TRAIL = dropsInTones(BURST_TONES, {
  spread: 0.08,
  speed: { min: 0.2, max: 0.95 },
  vz: { min: PART_LIFT.min * 0.5, max: PART_LIFT.min },
  scale: { min: 0.2, max: 0.55 },
});
const MIST = dropsInTones(BURST_TONES, {
  x: { min: -5, max: 5 },
  y: { min: -3, max: 3 },
  z: MIST_Z,
  spread: 1.3, // a wide fan, ±75°: the body bursts most ways, but more forward than back
  speed: { min: 18, max: 108 },
  vz: fromScreen(30, 144),
});
const SPRAY = dropsInTones(BURST_TONES, {
  x: { min: -4, max: 4 },
  y: { min: -3, max: 3 },
  z: SPRAY_Z,
  spread: 0.45,
  speed: { min: 0.2, max: 1 },
  vz: fromScreen(48, 180),
  scale: { min: 0.25, max: 0.75 },
});
const SPLATS = dropsInTones(BURST_TONES, {
  x: { min: -4, max: 4 },
  y: { min: -3, max: 3 },
  z: SPLAT_Z,
  spread: 0.9,
  speed: { min: 6, max: 72 },
  vz: fromScreen(48, 132),
  scale: { min: 0.9, max: 1.6 },
  alpha: { min: 0.9, max: 1 },
});
const CHUNKS = dropsInTones(CHUNK_TONES, {
  texture: CHUNK_TEXTURE,
  x: { min: -5, max: 5 },
  y: { min: -3, max: 3 },
  z: CHUNK_Z,
  spread: 0.8,
  speed: { min: 0.2, max: 1.05 },
  vz: fromScreen(84, 204),
  scale: { min: 0.25, max: 0.6 }, // 2 to 5 px squares
  alpha: 1,
  rotation: { min: 0, max: Math.PI * 2 },
  angularVelocity: { min: -Math.PI * 5, max: Math.PI * 5 },
  bounces: 1,
  bounciness: 0.3,
  bounceFriction: 0.5,
});

const flightConfig = dropConfig({
  x: { min: 0, max: 0 },
  y: { min: 0, max: 0 },
  z: { min: 0, max: 0 },
  vx: { min: 0, max: 0 },
  vy: { min: 0, max: 0 },
  vz: { min: 0, max: 0 },
  scale: { min: 0.2, max: 0.55 },
});

const landingConfig = dropConfig({
  x: { min: 0, max: 0 },
  y: { min: 0, max: 0 },
  z: { min: 0, max: 0 },
  dirX: 1,
  dirY: 0,
  spread: 1.1,
  speed: { min: 0, max: 0 },
  vz: { min: 0, max: 0 },
  scale: { min: 0.25, max: 0.8 },
});

const hitConfig = dropConfig({
  x: { min: 0, max: 0 },
  y: { min: 0, max: 0 },
  z: { min: 0, max: 0 },
  dirX: 1,
  dirY: 0,
  spread: 1.3,
  speed: { min: 0, max: 0 },
  vz: { min: 0, max: 0 },
  scale: { min: 0.2, max: 0.65 },
});

const poolStamp = { texture: POOL_TEXTURE, x: 0, y: 0, scaleX: 1, scaleY: 1, tint: POOL_DARK, alpha: 0.92 };
/** The ground is seen at a slant: a pool is drawn this much flatter than wide. */
const POOL_FLATTEN = 0.62;

// ---------------------------------------------------------------------------------------------------------------------
// The burst
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A character bursts: its parts, bits of guts and its blood fly along the kick the blast gave its body (away from the
 * blast), and land as stains.
 * @param {object} burst
 * @param {number} burst.x the character's feet, world px
 * @param {number} burst.y
 * @param {number} [burst.z] the feet's height above the ground when it bursts, px of height (its Transform.z)
 * @param {string} burst.character its LpcCharacters asset name
 * @param {'up'|'left'|'down'|'right'} burst.direction the way it faced (the parts are cut per direction)
 * @param {number} burst.kickX the velocity the blast gave its body, px/s (measured: see lpcBlastScene.js)
 * @param {number} burst.kickY
 * @param {number} burst.gibKick the kick past which characters burst, px/s: how far past it scales the gore
 * @param {number} [burst.bloodAmount] times the blood (the panel's Blood knob): 0 none, 1 the default
 * @param {number} [burst.size] the character's scale (its setScale): its parts are drawn and placed this size; 1 here
 * @returns {number} the particles emitted
 */
export function burstIntoGibs({ x, y, z = 0, character, direction, kickX, kickY, gibKick, bloodAmount = 1, size = 1 }) {
  const kick = Math.sqrt(kickX * kickX + kickY * kickY);
  // The heading of the kick: away from the blast, as Box2D pushed the body.
  const headingX = kick > 0 ? kickX / kick : 1;
  const headingY = kick > 0 ? kickY / kick : 0;
  // 1 at the threshold, more for a body blown far past it: more blood, faster.
  const gore = clamp(kick / Math.max(1, gibKick), 1, GORE_SCALE_MAX);
  const partSpeed = clamp(kick * PART_SPEED_SHARE, MIN_PART_SPEED, MAX_PART_SPEED); // px/s
  const blood = Math.max(0, bloodAmount) * gore;
  let emitted = 0;

  for (const piece of blownParts(character, direction)) {
    emitted += throwPart(piece, x, y, z, headingX, headingY, partSpeed, gore, bloodAmount, size);
  }

  // Bits of guts, light pink and dark red, thrown like the parts.
  emitted += throwInTones(CHUNKS, GUTS_CHUNKS * Math.sqrt(gore), partSpeed, x, y, z, headingX, headingY);
  // A wide fan of fine drops from the whole body, most of them forward.
  emitted += throwInTones(MIST, MIST_DROPS * blood, Math.sqrt(gore), x, y, z, headingX, headingY);
  // Most of it sprayed along the kick, as far as the parts go.
  emitted += throwInTones(SPRAY, SPRAY_DROPS * blood, partSpeed, x, y, z, headingX, headingY);
  // Fat drops that fall close, a little forward: the big stains by the body.
  emitted += throwInTones(SPLATS, BIG_SPLATS * blood, 1, x, y, z, headingX, headingY);

  // The pool where the body stood: a few dark, wide, flattened stains, smeared toward the kick.
  if (bloodAmount > 0) {
    const size = Math.sqrt(gore * Math.min(bloodAmount, GORE_SCALE_MAX));
    stampPools(POOL_STAMPS, x, y, headingX, headingY, 14 * size, 0.22 * size, 0.4 * size);
  }
  return emitted;
}

/** One part, thrown along the kick and fanned out, spinning; and its trail of drops. */
function throwPart(piece, x, y, feetZ, headingX, headingY, partSpeed, gore, bloodAmount, size) {
  // Its heading: the kick's, turned by up to PART_FAN either way and pushed out from the body's middle.
  const turn = (Math.random() + Math.random() - 1) * PART_FAN;
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  let dx = headingX * c - headingY * s + piece.x * PART_SPREAD_FROM_BODY;
  let dy = headingX * s + headingY * c;
  const length = Math.sqrt(dx * dx + dy * dy) || 1;
  dx /= length;
  dy /= length;
  const speed = partSpeed * random(PART_SPEED_RANGE.min, PART_SPEED_RANGE.max);
  const vz = random(PART_LIFT.min, PART_LIFT.max) * Math.sqrt(Math.sqrt(gore));
  // It starts where it was on the body: on the ground under it (the feet's row), at its height above the feet (its
  // place on the frame, screen px down, as px of height up) and the feet's own; over the floor, though a piece of the
  // feet reaches a little under them.
  const z = Math.max(1, (-piece.y * size) / HEIGHT_SCALE_Y + feetZ);

  const fromX = x + piece.x * size;
  const chain = ParticleEmitter.withVz(vz).withSpeedFactor(speed);
  let emitted = (size === 1 ? chain : chain.withScaleFactor(size)).emitPreset(piece.thrown, fromX, y, z, 1, dx, dy);
  // The trail: drops on the same heading, slower and lower, landing in a line behind the part.
  emitted += throwInTones(TRAIL, TRAIL_DROPS_PER_PART * Math.sqrt(gore) * Math.max(0, bloodAmount), speed, fromX, y, z, dx, dy);
  return emitted;
}

// ---------------------------------------------------------------------------------------------------------------------
// Bleeding: in the air, on landing, on a hit
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A thrown person sheds drops from its chest as it flies: slower than its body, they fall behind it and land in a
 * streak along its flight. Called every frame it flies; about FLIGHT_DROPS_PER_SECOND drops a second (a frame's share
 * rounded up or down at random, so the rate holds at any frame rate).
 * @param {object} flight
 * @param {number} flight.x its feet, world px
 * @param {number} flight.y
 * @param {number} flight.z the feet's height, px of height (its Transform.z)
 * @param {number} flight.vx its body's velocity, px/s
 * @param {number} flight.vy
 * @param {number} flight.vz its vertical speed, px of height/s (positive up: BlastedPeople.vz)
 * @param {number} flight.dtMs the frame's time, ms
 * @param {number} [flight.amount] times the blood (the panel's Blood knob)
 * @returns {number} the particles emitted
 */
export function bleedInFlight({ x, y, z, vx, vy, vz, dtMs, amount = 1 }) {
  const count = Math.floor(FLIGHT_DROPS_PER_SECOND * Math.max(0, amount) * dtMs * 0.001 + Math.random());
  if (count <= 0) return 0;
  const drops = flightConfig;
  drops.count = count;
  drops.tint = Math.random() < BLEED_TONES[0].share ? BLOOD_RED : BLOOD_DARK;
  setRange(drops.x, x, 3);
  setRange(drops.y, y, 2);
  setRange(drops.z, Math.max(z, 0) + CHEST_Z, CHEST_SPREAD_Z);
  // A share of the body's velocity, and a little spray every way (px/s).
  shareRange(drops.vx, vx, FLIGHT_DROP_SPEED_SHARE, 18);
  shareRange(drops.vy, vy, FLIGHT_DROP_SPEED_SHARE, 18);
  // Half its rise (px of height/s), a little less to more.
  const rise = Math.max(0, vz) * 0.5;
  drops.vz.min = rise - 18 / HEIGHT_SCALE_Y;
  drops.vz.max = rise + 48 / HEIGHT_SCALE_Y;
  return ParticleEmitter.emit(drops);
}

/**
 * A thrown person hits the ground: a splash of blood along the way it slides on, low, and a small pool. The harder
 * it lands, the more.
 * @param {object} landing
 * @param {number} landing.x its feet, world px
 * @param {number} landing.y
 * @param {number} landing.vx its body's velocity, px/s (it slides on)
 * @param {number} landing.vy
 * @param {number} landing.impactSpeed how fast it came down, px of height/s (positive: -BlastedPeople.vz as it lands)
 * @param {number} [landing.amount] times the blood (the panel's Blood knob)
 * @returns {number} the particles emitted
 */
export function bleedOnLanding({ x, y, vx, vy, impactSpeed, amount = 1 }) {
  if (!(amount > 0)) return 0;
  const hard = clamp(impactSpeed / LANDING_SPEED_REF, 0.5, 2);
  const slide = Math.sqrt(vx * vx + vy * vy);
  const splash = landingConfig;
  setRange(splash.x, x, 4);
  setRange(splash.y, y, 2);
  splash.z.min = 3 / HEIGHT_SCALE_Y;
  splash.z.max = 10 / HEIGHT_SCALE_Y;
  if (slide > 10) {
    setHeading(splash, vx / slide, vy / slide);
    splash.spread = 1.1;
  } else {
    setHeading(splash, 1, 0);
    splash.spread = Math.PI; // landing straight down: every way
  }
  // px/s: a splash along the slide, faster the faster it slides; px of height/s up, higher the harder it lands.
  splash.speed.min = 18;
  splash.speed.max = 72 + slide * 0.8;
  splash.vz.min = 36 / HEIGHT_SCALE_Y;
  splash.vz.max = (132 * Math.sqrt(hard)) / HEIGHT_SCALE_Y;
  const emitted = emitInTones(splash, LANDING_DROPS * hard * amount, BLEED_TONES);
  const headingX = slide > 10 ? vx / slide : 0;
  const headingY = slide > 10 ? vy / slide : 0;
  const size = Math.sqrt(hard * Math.min(amount, 2));
  stampPools(LANDING_POOLS, x, y, headingX, headingY, 8 * size, 0.14 * size, 0.24 * size);
  return emitted;
}

/**
 * A person hits something hard (a Box2D contact-hit past the panel's threshold): a spray at the contact point, at its
 * chest's height, toward what it hit and either side of it. The harder the hit, the more.
 * @param {object} hit
 * @param {number} hit.x the contact point, world px
 * @param {number} hit.y
 * @param {number} hit.z the person's feet's height, px of height (its Transform.z)
 * @param {number} hit.nx the contact normal, from the person to what it hit (unit)
 * @param {number} hit.ny
 * @param {number} hit.speed the approach speed, px/s
 * @param {number} hit.threshold the speed past which people bleed on a hit, px/s
 * @param {number} [hit.amount] times the blood (the panel's Blood knob)
 * @returns {number} the particles emitted
 */
export function bleedOnHit({ x, y, z, nx, ny, speed, threshold, amount = 1 }) {
  if (!(amount > 0)) return 0;
  const hard = clamp(speed / Math.max(1, threshold), 1, HIT_SCALE_MAX);
  const spray = hitConfig;
  setRange(spray.x, x, 2);
  setRange(spray.y, y, 2);
  setRange(spray.z, Math.max(z, 0) + CHEST_Z, CHEST_SPREAD_Z);
  setHeading(spray, nx, ny);
  // px/s, faster the harder the hit; px of height/s up.
  spray.speed.min = 18;
  spray.speed.max = 48 + speed * 0.25;
  spray.vz.min = 24 / HEIGHT_SCALE_Y;
  spray.vz.max = 144 / HEIGHT_SCALE_Y;
  return emitInTones(spray, HIT_DROPS * hard * amount, BLEED_TONES);
}

// ---------------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------------

/** Throws `count` drops along (dirX, dirY), split between the tones' presets by their shares, at their speeds times `speed`. */
function throwInTones(tones, count, speed, x, y, z, dirX, dirY) {
  let emitted = 0;
  for (const { preset, share } of tones) {
    const n = Math.round(count * share);
    if (n > 0) emitted += ParticleEmitter.withSpeedFactor(speed).emitPreset(preset, x, y, z, n, dirX, dirY);
  }
  return emitted;
}

/** Emits `count` (rounded) of `config`, split between the tones by their shares: one emit per tone. */
function emitInTones(config, count, tones) {
  let emitted = 0;
  for (const { tint, share } of tones) {
    const n = Math.round(count * share);
    if (n <= 0) continue;
    config.count = n;
    config.tint = tint;
    emitted += ParticleEmitter.emit(config);
  }
  return emitted;
}

/** Dark, flattened pools of blood, smeared up to `smear` px along the heading. Scales are of the 64-px disc. */
function stampPools(count, x, y, headingX, headingY, smear, minScale, maxScale) {
  for (let k = 0; k < count; k++) {
    const along = random(0, smear);
    poolStamp.x = x + headingX * along + random(-5, 5);
    poolStamp.y = y + headingY * along * POOL_FLATTEN + random(-3, 3);
    poolStamp.scaleX = random(minScale, maxScale);
    poolStamp.scaleY = poolStamp.scaleX * POOL_FLATTEN;
    poolStamp.tint = mixTint(POOL_DARK, POOL_LIGHT, Math.random());
    Decal.stamp(poolStamp);
  }
}

function setHeading(config, dirX, dirY) {
  config.dirX = dirX;
  config.dirY = dirY;
}

function setRange(range, center, half) {
  range.min = center - half;
  range.max = center + half;
}

/** A velocity range: `share` of `v` (either sign), widened by `jitter` either way. */
function shareRange(range, v, share, jitter) {
  const a = v * share.min;
  const b = v * share.max;
  range.min = Math.min(a, b) - jitter;
  range.max = Math.max(a, b) + jitter;
}

const random = (min, max) => min + (max - min) * Math.random();
const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
