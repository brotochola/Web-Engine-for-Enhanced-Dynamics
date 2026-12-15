// A GPU particle's numbers, drawn from its call's recipe (gpuParticleLayout.js GPU_RECIPE) in three places that must
// agree: the two vertex shaders, each frame, and gpuParticleRecord.js, for the decals of those that land. The shaders'
// own text runs here as JS (tests/helpers/gpuParticleShaderRun.mjs) over recipes made at random, every combination of
// GPU_RECIPE_HAS among them, against the JS draws and the closed form of their motion
// (tests/reference/gpuParticleEval.mjs). Then the draws themselves: inside their ranges, as even as chance, and no two
// of a particle's tied to each other.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GPU_DRAW, GPU_FLAG, GPU_FLOOR, GPU_FRAME_MS, GPU_MAX_FRAMES, GPU_REC, GPU_RECIPE, GPU_RECIPE_HAS, GPU_RECIPE_HAS_MORE,
  GPU_RECIPE_ROW_SHIFT, GPU_RECIPE_TEXELS, GPU_RECIPE_UNIT, GPU_RECIPE_WORDS, GPU_RECORD_FLOATS, GPU_WORD_INDEX_BITS,
  GPU_WORD_ROW_SHIFT,
} from '../../src/util/gpuParticleLayout.js';
import { gpuParticleRecords } from '../../src/util/gpuParticleRecord.js';
import { PARTICLE_EASE_SHIFT } from '../../src/util/particleTween.js';
import { seededRandom } from '../../src/util/utils.js';
import { halfValue, particleShader } from '../helpers/gpuParticleShaderRun.mjs';
import { bitReads } from '../helpers/packedWord.mjs';
import { evaluateGpuParticle } from '../reference/gpuParticleEval.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const NAMES = ['gpuParticle.vert.glsl', 'gpuParticle.wgsl'];
const SHADERS = NAMES.map((name) => [name, particleShader(name)]);
const { LIFE_MS, SPAN_PX } = GPU_RECIPE_UNIT;
const HAS = GPU_RECIPE_HAS;
const ENDLESS = 0x7c00;
const LINE_PX = 3000;
const EXPO_EASES = [7, 8, 9]; // the CPU reads these from a table, within 1e-3 (gpuParticleEval.mjs)

/** A number's half float bits, to the nearest. */
function half(value) {
  const size = Math.abs(value);
  if (size < 2 ** -14) return 0;
  const exponent = Math.floor(Math.log2(size));
  const bits = ((exponent + 15) << 10) + Math.round((size / 2 ** exponent - 1) * 1024);
  return bits | (value < 0 ? 0x8000 : 0);
}
/** A range's word: its low end and its span. */
const range = (low, high = low) => (half(low) | (half(high - low) << 16)) >>> 0;

test('half floats: the word\'s two values, and the endless one', () => {
  for (const v of [0, 1, -1, 0.5, 1 / 3, 1023.5, -65504, 2 ** -14]) assert.ok(Math.abs(halfValue(half(v)) - v) <= Math.abs(v) / 2048, String(v));
  assert.equal(halfValue(ENDLESS), Infinity);
});

/** Recipes by row, as a ring holds them, with a word a particle slot. */
function memory(rows) {
  const recipeBits = new Uint32Array(rows * GPU_RECIPE_WORDS);
  return { recipeBits, recipes: new Float32Array(recipeBits.buffer) };
}

/**
 * A recipe at random with the given HAS bits: flat or heighted, its eases and what it does at the floor at random too.
 * Its scale's two sides share an ease where it has one scale, as emit writes it.
 */
function randomRecipe(ring, row, has, rng) {
  const between = (a, b) => a + (b - a) * rng();
  const whole = (a, b) => Math.floor(between(a, b + 1));
  // A range, a third of them a single value; its ends come in either order.
  const some = (a, b) => (rng() < 1 / 3 ? range(between(a, b)) : range(between(a, b), between(a, b)));
  const b = row * GPU_RECIPE_WORDS;
  const { recipeBits: bits, recipes: floats } = ring;
  const set = (field, word) => { bits[b + field] = word; };
  for (let k = 0; k < GPU_RECIPE_WORDS; k++) bits[b + k] = 0;
  floats[b + GPU_RECIPE.BIRTH_F] = between(0, 60000);
  set(GPU_RECIPE.SEED, whole(0, 2 ** 32 - 1));
  set(GPU_RECIPE.LIFE, rng() < 0.05 ? ENDLESS : some(200 / LIFE_MS, 6000 / LIFE_MS));
  if (rng() < 0.4) set(GPU_RECIPE.DELAY, some(-100 / LIFE_MS, 800 / LIFE_MS)); // under 0 is none
  floats[b + GPU_RECIPE.X_F] = between(-4000, 4000);
  floats[b + GPU_RECIPE.Y_F] = between(-4000, 4000);
  // The steps of a line of 4 096 particles, or a range's span.
  const most = has & HAS.LINE ? LINE_PX / (1 << GPU_WORD_INDEX_BITS) : 300;
  set(GPU_RECIPE.SPAN_XY, half(between(-most, most) / SPAN_PX) | (half(between(-most, most) / SPAN_PX) << 16));
  const heading = between(0, 7);
  // Without a speed along it, half of them face where they go (0 0).
  if (has & HAS.AIMED || rng() < 0.5) set(GPU_RECIPE.DIR, half(Math.cos(heading)) | (half(Math.sin(heading)) << 16));
  set(GPU_RECIPE.SPEED, some(-6, 6));
  set(GPU_RECIPE.TURN, some(-3, 3));
  set(GPU_RECIPE.Z, some(-5, 80));
  set(GPU_RECIPE.VZ, some(-6, 9));
  if (rng() < 0.5) set(GPU_RECIPE.DRAG, some(0.001, 0.1));
  const pull = rng();
  floats[b + GPU_RECIPE.GRAVITY_F] = pull < 0.1 ? 0 : pull < 0.2 ? -between(0, 0.3) : between(0.05, 0.8);
  set(GPU_RECIPE.SCALE_X, some(0.1, 3));
  set(GPU_RECIPE.SCALE_X_TO, some(0, 3));
  set(GPU_RECIPE.SCALE_Y, some(0.1, 3));
  set(GPU_RECIPE.SCALE_Y_TO, some(0, 3));
  set(GPU_RECIPE.ALPHA, some(0.2, 1));
  set(GPU_RECIPE.ALPHA_TO, some(0, 1));
  for (const field of [GPU_RECIPE.TINT, GPU_RECIPE.TINT_MAX, GPU_RECIPE.TINT_TO, GPU_RECIPE.TINT_TO_MAX]) set(field, whole(0, 0xffffffff)); // a light's radius over it
  for (const field of [GPU_RECIPE.ROT, GPU_RECIPE.ROT_TO]) set(field, some(-6, 6));
  for (const field of [GPU_RECIPE.SPIN, GPU_RECIPE.SPIN_TO]) set(field, some(-0.01, 0.01));
  // Bounces to bounce 5 + 5 at most, and shares to 100: the least in FLOOR and what the draws add apart.
  const word = (bounces, up, along) =>
    (bounces << GPU_FLOOR.BOUNCES_SHIFT) | (up << GPU_FLOOR.BOUNCINESS_SHIFT) | (along << GPU_FLOOR.FRICTION_SHIFT);
  const floorKey = rng();
  set(GPU_RECIPE.FLOOR, word(whole(0, 5), whole(0, 60), whole(0, 60)) | (floorKey < 0.25 ? GPU_FLOOR.STAY : 0)
    | (floorKey > 0.85 ? GPU_FLOOR.DESPAWN : 0) | (floorKey > 0.25 && floorKey < 0.6 ? whole(1, 80) : 0));
  set(GPU_RECIPE.BOUNCE_SPANS, word(whole(0, 5), whole(0, 40), whole(0, 40)));
  const frames = has & HAS.FRAMES ? whole(2, GPU_MAX_FRAMES) : 1;
  const scaleX = whole(0, 13);
  const eases = { ALPHA: whole(0, 13), SCALEX: scaleX, SCALEY: has & HAS.SCALE_Y ? whole(0, 13) : scaleX, TINT: whole(0, 13), ROT: whole(0, 13), ANGULAR_VELOCITY: whole(0, 13) };
  set(GPU_RECIPE.EASES, Object.entries(eases).reduce((w, [key, ease]) => w | (ease << PARTICLE_EASE_SHIFT[key]),
    (rng() < 0.7 ? GPU_FLAG.HEIGHTED : 0) | (rng() < 0.2 ? GPU_FLAG.FLIP_X : 0) | (rng() < 0.2 ? GPU_FLAG.FLIP_Y : 0)
      | ((frames - 1) << GPU_FLAG.FRAMES_SHIFT)));
  const id = () => whole(1, 0xffff);
  const ids = (f) => (f < frames ? id() : 0);
  set(GPU_RECIPE.FRAME_0_HAS, ((has << 16) | id()) >>> 0);
  set(GPU_RECIPE.FRAME_1, ids(1));
  for (const [field, f] of [[GPU_RECIPE.FRAMES_23, 2], [GPU_RECIPE.FRAMES_45, 4], [GPU_RECIPE.FRAMES_67, 6]]) set(field, (ids(f) | (ids(f + 1) << 16)) >>> 0);
}

/** Every combination of the HAS bits that a recipe may have: an end needs its start, and a pick its frames. */
function hasSets() {
  const all = Object.values(HAS).reduce((a, bit) => a | bit, 0);
  const sets = [];
  for (let has = 0; has <= all; has++) {
    if ((has & ~all) !== 0) continue;
    if ((has & HAS.SCALE_Y_TO && !(has & HAS.SCALE_Y)) || (has & (HAS.ROT_TO | HAS.SPIN_TO) && !(has & HAS.TURNS))) continue;
    if (has & HAS.FRAME_PICK && !(has & HAS.FRAMES)) continue;
    // A streak and a bullet's end have no record (gpuParticleStreak.test.js holds them).
    if (has & (HAS.STREAK | HAS.ENDS)) continue;
    sets.push(has);
  }
  return sets;
}

const near = (a, b, tolerance, message) => assert.ok(a === b || Math.abs(a - b) <= tolerance, `${message}: ${a}, not ${b}`);
/** A float32 apart from another by two of its last bits at most. */
const ulps = (a, b, message) => near(Math.fround(a), b, 2 * 2 ** -23 * Math.abs(b), message);
const bitsOf = (word) => [(word >>> 16) & 255, (word >>> 8) & 255, word & 255];

/** The record's field of each number a shader draws in a range, as the record has it: by the draw. */
const DRAWN_AS = new Map([
  [GPU_DRAW.DRAG, GPU_REC.DRAG], [GPU_DRAW.VZ, GPU_REC.VZ], [GPU_DRAW.SCALE_X, GPU_REC.SCALE_X_FROM], [GPU_DRAW.SCALE_X_TO, GPU_REC.SCALE_X_TO],
  [GPU_DRAW.SCALE_Y, GPU_REC.SCALE_Y_FROM], [GPU_DRAW.SCALE_Y_TO, GPU_REC.SCALE_Y_TO], [GPU_DRAW.ALPHA, GPU_REC.ALPHA_FROM],
  [GPU_DRAW.ALPHA_TO, GPU_REC.ALPHA_TO], [GPU_DRAW.ROT, GPU_REC.ROT_FROM], [GPU_DRAW.ROT_TO, GPU_REC.ROT_TO],
  [GPU_DRAW.SPIN, GPU_REC.SPIN_FROM], [GPU_DRAW.SPIN_TO, GPU_REC.SPIN_TO],
]);

for (const [name, shader] of SHADERS) {
  test(`${name}: every particle of a recipe is the one gpuParticleRecord draws, through its life`, () => {
    const rng = seededRandom(2712, 'recipes');
    const sets = hasSets();
    // Rows past a texture row of recipes, slots past one of words: the last call and the last slots of the ring.
    const rows = 4 << GPU_RECIPE_ROW_SHIFT;
    const ring = memory(rows);
    const words = new Uint32Array(4 << GPU_WORD_ROW_SHIFT);
    const rec = new Float32Array(GPU_RECORD_FLOATS);
    const recBits = new Uint32Array(rec.buffer);
    const out = {};
    const towards = { x: 0.01, y: 0.02, growth: 0.01, fade: 0.02 };
    const seen = { unborn: 0, dead: 0, gone: 0, air: 0, bounce: 0, rest: 0, flat: 0, endless: 0 };
    const drawn = new Set();
    for (const has of sets) {
      const row = Math.floor(rng() * rows);
      randomRecipe(ring, row, has, rng);
      for (let particle = 0; particle < 4; particle++) {
        const index = Math.floor(rng() * (1 << GPU_WORD_INDEX_BITS));
        const slot = Math.floor(rng() * words.length);
        words[slot] = ((row << GPU_WORD_INDEX_BITS) | index) >>> 0;
        gpuParticleRecords(ring, row, index, 1, rec, recBits, 0);
        const birth = rec[GPU_REC.BIRTH];
        const life = rec[GPU_REC.LIFE];
        for (const share of [-0.1, 0, rng(), rng(), 1.1]) {
          const now = birth + share * (life === Infinity ? 20000 : life);
          const at = shader.run(ring, words, slot, now, towards);
          // DX-GPUDECALS: the run binds no landing table, so a particle that stays is never stamped.
          evaluateGpuParticle(rec, 0, now, out, 1, towards, -Infinity);
          const where = `HAS ${has.toString(2)}, age ${now - birth} of ${life}, row ${row}, index ${index}`;
          for (const draw of shader.draws.keys()) drawn.add(draw);
          assert.equal(at !== null, out.alive, `drawn or not: ${where}`);
          if (at === null) {
            const born = now >= birth;
            const dead = born && now - birth >= life;
            seen[born ? (dead ? 'dead' : 'gone') : 'unborn']++;
            // The cheap exit: one vec4 of the recipe, and two draws.
            if (!born || dead) {
              assert.deepEqual([...shader.reads], [0], where);
              assert.deepEqual([...shader.draws.keys()].sort((a, b) => a - b), [GPU_DRAW.LIFE, GPU_DRAW.DELAY], where);
            }
            continue;
          }
          const heighted = (recBits[GPU_REC.EASES_T] & GPU_FLAG.HEIGHTED) !== 0;
          seen[!heighted ? 'flat' : out.rest >= 0 ? 'rest' : out.bounced > 0 ? 'bounce' : 'air']++;
          if (life === Infinity) seen.endless++;

          // With FACE the record's rotations have where it faces in them: the sines below hold it.
          const turned = (draw) => (has & HAS.FACE) !== 0 && (draw === GPU_DRAW.ROT || draw === GPU_DRAW.ROT_TO);
          for (const [draw, value] of shader.draws) if (DRAWN_AS.has(draw) && !turned(draw)) ulps(value, rec[DRAWN_AS.get(draw)], `draw ${draw}, ${where}`);
          ulps(shader.draws.get(GPU_DRAW.LIFE) * LIFE_MS, life, `life, ${where}`);
          if (heighted) ulps(Math.max(shader.draws.get(GPU_DRAW.Z), 0), rec[GPU_REC.Z0], `z0, ${where}`);

          const t = (now - birth) / GPU_FRAME_MS;
          // The record's start is a float32 sum: its last bit is of the size of what it adds, a low end and a span.
          const low = (field) => Math.abs(ring.recipes[row * GPU_RECIPE_WORDS + field]);
          const reach = (field, v) => 2 ** -22 * (low(field) + (has & HAS.LINE ? LINE_PX : 300) + (Math.abs(v) + 1) * t);
          const gravity = heighted ? 0 : Math.abs(rec[GPU_REC.GRAVITY]) * t * t * 1e-6;
          near(at.x, out.x, reach(GPU_RECIPE.X_F, rec[GPU_REC.VX]), `x, ${where}`);
          near(at.y, out.groundY, reach(GPU_RECIPE.Y_F, rec[GPU_REC.VY]) + gravity, `y, ${where}`);
          near(at.z, out.z, 1e-6 * (1 + out.z), `z, ${where}`);

          const eases = recBits[GPU_REC.EASES_T];
          const easing = (shift) => (EXPO_EASES.includes((eases >>> shift) & 15) ? 1e-3 : 1e-6);
          const flip = (flag) => (eases & flag ? -1 : 1);
          const larger = 1 + out.z * towards.growth;
          near(at.sx * flip(GPU_FLAG.FLIP_X), out.scaleX, 4 * larger * easing(PARTICLE_EASE_SHIFT.SCALEX), `scale x, ${where}`);
          near(at.sy * flip(GPU_FLAG.FLIP_Y), out.scaleY, 4 * larger * easing(PARTICLE_EASE_SHIFT.SCALEY), `scale y, ${where}`);
          near(at.alpha, out.alpha, 2 * easing(PARTICLE_EASE_SHIFT.ALPHA), `alpha, ${where}`);
          const spun = 0.04 * (now - birth) * easing(PARTICLE_EASE_SHIFT.ANGULAR_VELOCITY);
          const turn = 25 * easing(PARTICLE_EASE_SHIFT.ROT) + spun;
          near(at.c, Math.cos(out.rotation), turn, `cosine, ${where}`);
          near(at.s, Math.sin(out.rotation), turn, `sine, ${where}`);
          assert.equal(at.anim, out.textureId, `frame ${out.frame}, ${where}`);
        }
      }
    }
    for (const [kind, n] of Object.entries(seen)) assert.ok(n > 100, `${kind}: only ${n} of the sample`);
    const draws = Object.values(GPU_DRAW).filter((draw) => draw !== GPU_DRAW.LIGHT); // the light pass's own
    assert.deepEqual([...drawn].sort((a, b) => a - b), draws.sort((a, b) => a - b), 'every draw was taken');
  });

  test(`${name}: the tint is the record's to a step of 255, and what a recipe has not is not read`, () => {
    const rng = seededRandom(99, 'tints');
    const ring = memory(1);
    const words = new Uint32Array(1 << GPU_WORD_ROW_SHIFT);
    const rec = new Float32Array(GPU_RECORD_FLOATS);
    const recBits = new Uint32Array(rec.buffer);
    const bits = ring.recipeBits;
    const vec4Of = (field) => field >> 2;
    for (const has of hasSets()) {
      randomRecipe(ring, 0, has, rng);
      bits[GPU_RECIPE.EASES] &= ~(GPU_FLAG.HEIGHTED | (15 << PARTICLE_EASE_SHIFT.TINT)); // flat, its tint's ease a line
      bits[GPU_RECIPE.DELAY] = 0;
      const index = Math.floor(rng() * 4096);
      words[0] = index;
      gpuParticleRecords(ring, 0, index, 1, rec, recBits, 0);
      const through = 0.75;
      const at = shader.run(ring, words, 0, rec[GPU_REC.BIRTH] + through * Math.min(rec[GPU_REC.LIFE], 1e5));
      const lp = rec[GPU_REC.LIFE] === Infinity ? 0 : through;
      const from = bitsOf(recBits[GPU_REC.TINT_FROM_T]);
      const to = bitsOf(recBits[GPU_REC.TINT_TO_T]);
      [at.rgb.x, at.rgb.y, at.rgb.z].forEach((c, k) => near(c * 255, from[k] + (to[k] - from[k]) * lp, 0.51, `channel ${k}, HAS ${has}`));

      const reads = [0, 1, 2, 3, 4];
      if (has & GPU_RECIPE_HAS_MORE) reads.push(vec4Of(GPU_RECIPE.SCALE_X_TO));
      if (has & HAS.TINT_TO) reads.push(vec4Of(GPU_RECIPE.TINT_TO));
      if (has & HAS.TURNS) reads.push(vec4Of(GPU_RECIPE.ROT));
      const read = [...shader.reads].sort((a, b) => a - b);
      // The frames' vec4 only past the first frame.
      const frames = vec4Of(GPU_RECIPE.FRAME_1);
      if (!(has & HAS.FRAMES)) assert.ok(!read.includes(frames), `HAS ${has}`);
      assert.deepEqual(read.filter((k) => k !== frames), reads, `HAS ${has}`);
    }
  });
}

test('both shaders hold the layout\'s numbers', () => {
  for (const name of NAMES) {
    const source = readEngineShader(name);
    const constants = Object.fromEntries([...source.matchAll(/\b((?:HAS|DRAW)_\w+) = (\d+)u/g)].map((m) => [m[1], Number(m[2])]));
    // LIGHT is the light pass's (gpuParticleLights.js).
    for (const [key, k] of Object.entries(GPU_DRAW)) assert.equal(constants[`DRAW_${key}`], key === 'LIGHT' ? undefined : k, `${name}: DRAW_${key}`);
    assert.equal(constants.HAS_MORE, GPU_RECIPE_HAS_MORE, name);
    // FRAMES alone is not asked for: the count of frames says as much.
    for (const [key, bit] of Object.entries(HAS)) assert.equal(constants[`HAS_${key}`], key === 'FRAMES' ? undefined : bit, `${name}: HAS_${key}`);
    assert.equal(Object.keys(constants).length, Object.keys(GPU_DRAW).length - 1 + Object.keys(HAS).length, `${name}: no other`);
    for (const key of Object.keys(constants)) assert.ok(source.split(new RegExp(`\\b${key}\\b`)).length > 2, `${name}: ${key} is read`);

    const has = (text) => assert.ok(source.includes(text), `${name}: ${text}`);
    has(`particle >> ${GPU_WORD_INDEX_BITS}u`);
    has(`particle & ${(1 << GPU_WORD_INDEX_BITS) - 1}u`);
    has(`spans.x * ${SPAN_PX}.0 * steps.x`);
    has(`spans.y * ${SPAN_PX}.0 * steps.y`);
    has(`drawIn(base, when.z, DRAW_LIFE) * ${LIFE_MS}.0;`);
    has(`max(drawIn(base, when.w, DRAW_DELAY), 0.0) * ${LIFE_MS}.0;`);
    const field = (mask, shift) => mask * 2 ** shift;
    assert.deepEqual(bitReads(source, 'spans'), [
      field(GPU_FLOOR.MAX_BOUNCES, GPU_FLOOR.BOUNCES_SHIFT), field(GPU_FLOOR.SHARE_MASK, GPU_FLOOR.FRICTION_SHIFT),
      field(GPU_FLOOR.SHARE_MASK, GPU_FLOOR.BOUNCINESS_SHIFT),
    ], `${name}: the bounces' spans`);
  }
  const glsl = readEngineShader('gpuParticle.vert.glsl');
  assert.ok(glsl.includes(`ivec2(gl_InstanceID & ${(1 << GPU_WORD_ROW_SHIFT) - 1}, gl_InstanceID >> ${GPU_WORD_ROW_SHIFT})`), 'the words\' texture rows');
  assert.ok(glsl.includes(`ivec2((call & ${(1 << GPU_RECIPE_ROW_SHIFT) - 1}) * ${GPU_RECIPE_TEXELS}, call >> ${GPU_RECIPE_ROW_SHIFT})`), 'the recipes\'');
  assert.match(glsl, /^in vec2 aQuad;/m);
  assert.equal(glsl.match(/^in /gm).length, 1, 'the corner is the only attribute');
  const wgsl = readEngineShader('gpuParticle.wgsl');
  assert.ok(wgsl.includes('@group(2) @binding(5) var<storage, read> uWords: array<u32>;'));
  assert.ok(wgsl.includes('@group(2) @binding(6) var<storage, read> uRecipes: array<GpuRecipe>;'));
});

// --------------------------------------------------------------------------------------------------------------------
// The draws
// --------------------------------------------------------------------------------------------------------------------

/** The record's float of each draw that reads 0 to 1 out of a recipe whose every range is 0 to 1, and its unit. */
const READS_AS = [
  ['X', GPU_REC.X0, SPAN_PX], ['Y', GPU_REC.Y0, SPAN_PX], ['SPEED', GPU_REC.VX, 1], ['TURN', GPU_REC.VY, 1], ['Z', GPU_REC.Z0, 1],
  ['VZ', GPU_REC.VZ, 1], ['DRAG', GPU_REC.DRAG, 1], ['LIFE', GPU_REC.LIFE, LIFE_MS], ['DELAY', GPU_REC.BIRTH, LIFE_MS],
  ['SCALE_X', GPU_REC.SCALE_X_FROM, 1], ['SCALE_X_TO', GPU_REC.SCALE_X_TO, 1], ['SCALE_Y', GPU_REC.SCALE_Y_FROM, 1],
  ['SCALE_Y_TO', GPU_REC.SCALE_Y_TO, 1], ['ALPHA', GPU_REC.ALPHA_FROM, 1], ['ALPHA_TO', GPU_REC.ALPHA_TO, 1],
  ['ROT', GPU_REC.ROT_FROM, 1], ['ROT_TO', GPU_REC.ROT_TO, 1], ['SPIN', GPU_REC.SPIN_FROM, 1], ['SPIN_TO', GPU_REC.SPIN_TO, 1],
];

/** A recipe whose every range is 0 to 1 and has everything but a heading and a frame it keeps. */
function unitRecipe() {
  const ring = memory(1);
  const bits = ring.recipeBits;
  const unit = range(0, 1);
  for (const key of ['LIFE', 'DELAY', 'SPEED', 'TURN', 'Z', 'VZ', 'DRAG', 'SCALE_X', 'ALPHA', 'SCALE_X_TO', 'SCALE_Y', 'SCALE_Y_TO', 'ALPHA_TO', 'ROT', 'ROT_TO', 'SPIN', 'SPIN_TO']) {
    bits[GPU_RECIPE[key]] = unit;
  }
  bits[GPU_RECIPE.SPAN_XY] = half(1) | (half(1) << 16);
  const has = HAS.SCALE_X_TO | HAS.SCALE_Y | HAS.SCALE_Y_TO | HAS.ALPHA_TO | HAS.TINT_TO | HAS.TURNS | HAS.ROT_TO | HAS.SPIN_TO;
  bits[GPU_RECIPE.FRAME_0_HAS] = (has << 16) >>> 0;
  return ring;
}

test('a particle\'s draws are even over their range, reach its ends, and no two are tied', () => {
  const ring = unitRecipe();
  const rec = new Float32Array(GPU_RECORD_FLOATS);
  const recBits = new Uint32Array(rec.buffer);
  const seeds = 16;
  const particles = 1 << GPU_WORD_INDEX_BITS;
  const n = seeds * particles;
  const CELLS = 16;
  const cells = READS_AS.map(() => new Uint8Array(n));
  const least = READS_AS.map(() => 1);
  const most = READS_AS.map(() => 0);
  const rng = seededRandom(5, 'seeds');
  for (let s = 0; s < seeds; s++) {
    // Half of them seeds at random, as emit draws them, half one after another: a seed need not be a good one.
    ring.recipeBits[GPU_RECIPE.SEED] = s & 1 ? s : rng() * 2 ** 32;
    for (let index = 0; index < particles; index++) {
      gpuParticleRecords(ring, 0, index, 1, rec, recBits, 0);
      for (let d = 0; d < READS_AS.length; d++) {
        const v = rec[READS_AS[d][1]] / READS_AS[d][2];
        if (v < least[d]) least[d] = v;
        if (v > most[d]) most[d] = v;
        cells[d][s * particles + index] = v * CELLS;
      }
    }
  }
  for (let d = 0; d < READS_AS.length; d++) {
    const name = READS_AS[d][0];
    assert.ok(least[d] >= 0 && least[d] < 1e-3, `${name} starts at ${least[d]}`);
    assert.ok(most[d] < 1 && most[d] > 1 - 1e-3, `${name} ends at ${most[d]}`);
  }
  // Chi squared over a table of two draws' cells: 255 expected of numbers with no tie, 22.6 its deviation. Over the
  // 171 pairs the worst of good numbers is about 330; a tie of two draws gives thousands.
  const table = new Uint32Array(CELLS * CELLS);
  let worst = 0;
  let pair = '';
  for (let a = 0; a < cells.length; a++) {
    for (let b = a + 1; b < cells.length; b++) {
      table.fill(0);
      for (let k = 0; k < n; k++) table[cells[a][k] * CELLS + cells[b][k]]++;
      const expected = n / table.length;
      let chi = 0;
      for (const count of table) chi += (count - expected) ** 2 / expected;
      if (chi > worst) {
        worst = chi;
        pair = `${READS_AS[a][0]} and ${READS_AS[b][0]}`;
      }
    }
  }
  assert.ok(worst < 400, `${pair}: ${worst}`);
});

test('neighbours in a call, and the same particle of two calls, share nothing', () => {
  const ring = unitRecipe();
  const rec = new Float32Array(GPU_RECORD_FLOATS);
  const recBits = new Uint32Array(rec.buffer);
  const n = 1 << GPU_WORD_INDEX_BITS;
  const drawsOf = (seed) => {
    ring.recipeBits[GPU_RECIPE.SEED] = seed;
    const rows = READS_AS.map(() => new Float64Array(n));
    for (let index = 0; index < n; index++) {
      gpuParticleRecords(ring, 0, index, 1, rec, recBits, 0);
      READS_AS.forEach(([, field, unit], d) => { rows[d][index] = rec[field] / unit - 0.5; });
    }
    return rows;
  };
  /** The correlation of a's number at k with b's at k + lag. */
  const tie = (a, b, lag) => {
    let sum = 0;
    for (let k = 0; k + lag < n; k++) sum += a[k] * b[k + lag];
    return (sum / (n - lag)) * 12;
  };
  const one = drawsOf(1);
  const two = drawsOf(2);
  const limit = 5 / Math.sqrt(n); // five deviations
  READS_AS.forEach(([name], d) => {
    for (const lag of [1, 2, 3]) assert.ok(Math.abs(tie(one[d], one[d], lag)) < limit, `${name}, ${lag} apart: ${tie(one[d], one[d], lag)}`);
    assert.ok(Math.abs(tie(one[d], two[d], 0)) < limit, `${name} of two seeds: ${tie(one[d], two[d], 0)}`);
  });
});

test('a range\'s draws stay inside it and reach its ends: a point, a speed along its heading, bounces, a kept frame', () => {
  const ring = memory(1);
  const { recipeBits: bits, recipes: floats } = ring;
  const rec = new Float32Array(GPU_RECORD_FLOATS);
  const recBits = new Uint32Array(rec.buffer);
  floats[GPU_RECIPE.X_F] = 100;
  floats[GPU_RECIPE.Y_F] = -50;
  floats[GPU_RECIPE.BIRTH_F] = 5000;
  bits[GPU_RECIPE.SEED] = 77;
  bits[GPU_RECIPE.SPAN_XY] = half(64 / SPAN_PX) | (half(0) << 16);
  bits[GPU_RECIPE.LIFE] = range(1600 / LIFE_MS, 3200 / LIFE_MS);
  bits[GPU_RECIPE.DELAY] = range(-160 / LIFE_MS, 320 / LIFE_MS);
  bits[GPU_RECIPE.DIR] = half(0) | (half(1) << 16); // down
  bits[GPU_RECIPE.SPEED] = range(2, 4);
  bits[GPU_RECIPE.TURN] = range(-0.5, 0.5);
  bits[GPU_RECIPE.TINT] = 0x204060;
  bits[GPU_RECIPE.TINT_MAX] = 0x20c000;
  const floor = (bounces, up, along) =>
    (bounces << GPU_FLOOR.BOUNCES_SHIFT) | (up << GPU_FLOOR.BOUNCINESS_SHIFT) | (along << GPU_FLOOR.FRICTION_SHIFT);
  bits[GPU_RECIPE.FLOOR] = floor(1, 20, 50) | GPU_FLOOR.STAY;
  bits[GPU_RECIPE.BOUNCE_SPANS] = floor(2, 20, 10);
  const frames = 5;
  bits[GPU_RECIPE.EASES] = (frames - 1) << GPU_FLAG.FRAMES_SHIFT;
  bits[GPU_RECIPE.FRAME_0_HAS] = (((HAS.AIMED | HAS.BOUNCE_SPANS | HAS.FRAMES | HAS.FRAME_PICK) << 16) | 100) >>> 0;
  bits[GPU_RECIPE.FRAME_1] = 101;
  bits[GPU_RECIPE.FRAMES_23] = 102 | (103 << 16);
  bits[GPU_RECIPE.FRAMES_45] = 104;

  const ends = {};
  const take = (name, value, low, high, slack) => {
    assert.ok(value >= low - 1e-4 && value <= high + 1e-4, `${name}: ${value} out of ${low} to ${high}`);
    const e = (ends[name] ??= { low, high, slack, least: Infinity, most: -Infinity });
    e.least = Math.min(e.least, value);
    e.most = Math.max(e.most, value);
  };
  const bounces = new Map();
  const picked = new Map();
  let delayed = 0;
  for (let index = 0; index < 4096; index++) {
    gpuParticleRecords(ring, 0, index, 1, rec, recBits, 0);
    take('x', rec[GPU_REC.X0], 100, 164, 0.1);
    assert.equal(rec[GPU_REC.Y0], -50, 'a y of no span is that y');
    take('life', rec[GPU_REC.LIFE], 1600, 3200, 3);
    take('birth', rec[GPU_REC.BIRTH], 5000, 5320, 1);
    if (rec[GPU_REC.BIRTH] > 5000) delayed++;
    take('speed', Math.sqrt(rec[GPU_REC.VX] ** 2 + rec[GPU_REC.VY] ** 2), 2, 4, 0.01);
    take('turn', Math.atan2(-rec[GPU_REC.VX], rec[GPU_REC.VY]), -0.5, 0.5, 0.01);
    const [red, green, blue] = bitsOf(recBits[GPU_REC.TINT_FROM_T]);
    assert.equal(red, 0x20);
    take('green', green, 0x40, 0xc0, 0);
    assert.ok(Math.abs((green - 0x40) / 0x80 - (0x60 - blue) / 0x60) < 0.01, 'a tint is on the line between its two');
    const word = recBits[GPU_REC.FLOOR_T];
    assert.equal(word & ~floor(GPU_FLOOR.MAX_BOUNCES, GPU_FLOOR.SHARE_MASK, GPU_FLOOR.SHARE_MASK), GPU_FLOOR.STAY, 'the other keys as they were');
    const n = (word >>> GPU_FLOOR.BOUNCES_SHIFT) & GPU_FLOOR.MAX_BOUNCES;
    bounces.set(n, (bounces.get(n) ?? 0) + 1);
    take('bounciness', (word >>> GPU_FLOOR.BOUNCINESS_SHIFT) & GPU_FLOOR.SHARE_MASK, 20, 40, 0);
    take('friction', (word >>> GPU_FLOOR.FRICTION_SHIFT) & GPU_FLOOR.SHARE_MASK, 50, 60, 0);
    assert.equal(recBits[GPU_REC.EASES_T] & GPU_FLAG.FRAMES_MASK, 0, 'it keeps one frame');
    const id = recBits[GPU_REC.TEX01_T];
    picked.set(id, (picked.get(id) ?? 0) + 1);
  }
  for (const [name, { low, high, slack, least, most }] of Object.entries(ends)) {
    assert.ok(least <= low + slack && most >= high - slack, `${name} reaches ${least} to ${most} of ${low} to ${high}`);
  }
  assert.ok(Math.abs(delayed / 4096 - 2 / 3) < 0.04, 'a delay under 0 is none');
  assert.deepEqual([...bounces.keys()].sort(), [1, 2, 3]);
  assert.deepEqual([...picked.keys()].sort(), [100, 101, 102, 103, 104]);
  for (const [id, n] of picked) assert.ok(Math.abs(n / 4096 - 1 / frames) < 0.04, `frame ${id}: ${n}`);

  bits[GPU_RECIPE.LIFE] = ENDLESS;
  gpuParticleRecords(ring, 0, 3, 1, rec, recBits, 0);
  assert.equal(rec[GPU_REC.LIFE], Infinity, 'an endless life');
});
