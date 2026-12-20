// DX-GPUDECALS (GPU_DECALS_PLAN.md, design 6): the landings of the GPU particles that stay on the floor, made on the
// renderer (src/render/gpuParticleLandings.js). The landing pass's main and the stamps' run here as JS
// (tests/helpers/gpuParticleShaderRun.mjs), over recipes made at random, against the closed form of their flight
// (tests/reference/gpuParticleEval.mjs gpuLanding); the soonest landing a call's recipe bounds, against the landings
// of its particles; the colour draws' hide and the stamps' window together, frame by frame, with the real batch and
// landings over a ring that emit fills.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { GpuParticleLayerBatch } from '../../src/render/gpuParticleBatch.js';
import { GpuParticleEnds } from '../../src/render/gpuParticleEnds.js';
import { applyParticleSnap } from '../../src/render/pixelSnap.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { Container, RenderTexture, Texture } from '../../src/vendor/pixi.min.js';
import { PX_S, PX_S2 } from '../helpers/particleUnits.mjs';
import {
  GPU_CALL, GPU_CALL_WORDS, GPU_FLAG, GPU_FLOOR, GPU_FRAME_MS, GPU_LANDING_TABLE, GPU_RECIPE, GPU_RECIPE_HAS, GPU_RECIPE_ROW_SHIFT, GPU_RECIPE_UNIT,
  GPU_RECIPE_WORDS, GPU_RECORD_FLOATS, GPU_REC, GPU_RING, GPU_WORD_INDEX_BITS, GPU_WORD_ROW_SHIFT,
} from '../../src/util/gpuParticleLayout.js';
import { gpuParticleRecords } from '../../src/util/gpuParticleRecord.js';
import {
  GpuParticleLandings, LANDING_FRAG_ENTRY, LANDING_VERT_ENTRY, LUT_FLOATS, MOST_STAMP_SIDE, STAMP_FRAG_ENTRY, STAMP_VERT_ENTRY, firstLandingBound,
  landingWgsl, stampReach, stampSide, stampWgsl,
} from '../../src/render/gpuParticleLandings.js';
import { TEX_LUT_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { PARTICLE_EASE_SHIFT } from '../../src/util/particleTween.js';
import { seededRandom } from '../../src/util/utils.js';
import { LANDING_MAIN, particleShader, stampMain } from '../helpers/gpuParticleShaderRun.mjs';
import { fakePipelineDevice, pipelinesMadeByDraw, pixiPipelineSystem, surfaceTargets } from '../helpers/pixiPipelinesAhead.mjs';
import { evaluateGpuParticle, gpuLanding } from '../reference/gpuParticleEval.mjs';
import { readEngineShader } from './engineShaderSources.mjs';
import { runWgsl, wgslEntries } from '../helpers/wgslRun.mjs';

const NAMES = ['gpuParticle.vert.glsl', 'gpuParticle.wgsl'];
const { LIFE_MS, SPAN_PX } = GPU_RECIPE_UNIT;
const HAS = GPU_RECIPE_HAS;
const ENDLESS = 0x7c00;
const INF_BITS = 0x7f800000;
const FRESH = 0x80000000;

// The decal stamp fragment's inputs, as PAGES' decalStampFrag and decalStampFragWgsl take them (the stamp's vertex main
// writes them); the fragments themselves are theirs.
export const STAMP_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
flat in float vPage;
in vec4 vColor;
flat in float vMode;
in vec2 vPagePos;
flat in vec4 vSlot;
out vec4 finalColor;
void main() {
  finalColor = vColor;
}
`;
export const STAMP_FRAGMENT_WGSL = `struct DecalStampOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) page: f32,
  @location(2) color: vec4<f32>,
  @location(3) @interpolate(flat) mode: f32,
  @location(4) pagePos: vec2<f32>,
  @location(5) @interpolate(flat) slot: vec4<f32>,
}

@fragment
fn mainStampFrag(in: DecalStampOut) -> @location(0) vec4<f32> {
  return in.color;
}
`;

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

/** Recipes by row, as a ring holds them. */
function memory(rows) {
  const recipeBits = new Uint32Array(rows * GPU_RECIPE_WORDS);
  return { recipeBits, recipes: new Float32Array(recipeBits.buffer) };
}

/**
 * A heighted recipe at random that stays on the floor: thrown up or down from any height, gravity down, none or up,
 * drag or none, bounces, delays, lives that end in the air, endless ones.
 */
function stayRecipe(ring, row, rng, has = 0) {
  const between = (a, b) => a + (b - a) * rng();
  const whole = (a, b) => Math.floor(between(a, b + 1));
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
  set(GPU_RECIPE.SPAN_XY, half(between(-300, 300) / SPAN_PX) | (half(between(-300, 300) / SPAN_PX) << 16));
  const heading = between(0, 7);
  if (has & HAS.AIMED || rng() < 0.5) set(GPU_RECIPE.DIR, half(Math.cos(heading)) | (half(Math.sin(heading)) << 16));
  set(GPU_RECIPE.SPEED, some(-6, 6));
  set(GPU_RECIPE.TURN, some(-3, 3));
  set(GPU_RECIPE.Z, some(-5, 80));
  set(GPU_RECIPE.VZ, some(-6, 9));
  const dragKey = rng();
  if (dragKey < 0.5) set(GPU_RECIPE.DRAG, dragKey < 0.1 ? some(0, 0.05) : some(0.001, 0.1));
  const pull = rng();
  floats[b + GPU_RECIPE.GRAVITY_F] = pull < 0.1 ? 0 : pull < 0.2 ? -between(0, 0.3) : between(0.05, 0.8);
  set(GPU_RECIPE.SCALE_X, some(0.1, 3));
  set(GPU_RECIPE.SCALE_X_TO, some(0, 3));
  set(GPU_RECIPE.SCALE_Y, some(0.1, 3));
  set(GPU_RECIPE.SCALE_Y_TO, some(0, 3));
  set(GPU_RECIPE.ALPHA, some(0.2, 1));
  set(GPU_RECIPE.ALPHA_TO, some(0, 1));
  for (const field of [GPU_RECIPE.TINT, GPU_RECIPE.TINT_MAX, GPU_RECIPE.TINT_TO, GPU_RECIPE.TINT_TO_MAX]) set(field, whole(0, 0xffffff));
  for (const field of [GPU_RECIPE.ROT, GPU_RECIPE.ROT_TO]) set(field, some(-6, 6));
  for (const field of [GPU_RECIPE.SPIN, GPU_RECIPE.SPIN_TO]) set(field, some(-0.01, 0.01));
  const word = (bounces, up, along) =>
    (bounces << GPU_FLOOR.BOUNCES_SHIFT) | (up << GPU_FLOOR.BOUNCINESS_SHIFT) | (along << GPU_FLOOR.FRICTION_SHIFT);
  set(GPU_RECIPE.FLOOR, (word(whole(0, 5), whole(0, 60), whole(0, 60)) | GPU_FLOOR.STAY) >>> 0);
  set(GPU_RECIPE.BOUNCE_SPANS, word(whole(0, 5), whole(0, 40), whole(0, 40)));
  const eases = { ALPHA: whole(0, 13), SCALEX: whole(0, 13), SCALEY: whole(0, 13), TINT: whole(0, 13), ROT: whole(0, 13), ANGULAR_VELOCITY: whole(0, 13) };
  set(GPU_RECIPE.EASES, Object.entries(eases).reduce((w, [key, ease]) => w | (ease << PARTICLE_EASE_SHIFT[key]), GPU_FLAG.HEIGHTED));
  set(GPU_RECIPE.FRAME_0_HAS, ((has << 16) | whole(1, 0xffff)) >>> 0);
}

/** The HAS bits a recipe that stays may have, at random: its bounces drawn apart half the time. */
const someHas = (rng) => (rng() < 0.5 ? HAS.BOUNCE_SPANS : 0) | (rng() < 0.5 ? HAS.SCALE_X_TO | HAS.SCALE_Y | HAS.ALPHA_TO : 0)
  | (rng() < 0.3 ? HAS.AIMED : 0);

const floatOf = (bits) => new Float32Array(Uint32Array.of(bits).buffer)[0];

/** A ring's landing state for the shaders as JS: its slots a call row, its table, its mask. */
function landingMemory(rows, capacity, rng) {
  const slots = new Uint32Array(Math.max(rows, 1 << GPU_LANDING_TABLE.SLOTS_ROW_SHIFT));
  for (let r = 0; r < rows; r++) slots[r] = Math.floor(rng() * capacity);
  return { slots, table: new Uint32Array(capacity * 4), mask: capacity - 1 };
}

// N-699: the table's 32 rows of 2 048 slots, and calls on both rows of 1 024 of the slots' texture (WebGL's): the runs
// read both tables past their first row.
const CAPACITY = 1 << 16;
const ROWS = 16 << GPU_RECIPE_ROW_SHIFT;

for (const name of NAMES) {
  test(`${name}: the landing pass writes each particle's landing, as gpuLanding works it, on its slot's texel`, () => {
    const shader = particleShader(name, LANDING_MAIN);
    const rng = seededRandom(9001, 'landings');
    const ring = memory(ROWS);
    const words = new Uint32Array(4 << GPU_WORD_ROW_SHIFT);
    const landing = landingMemory(ROWS, CAPACITY, rng);
    const rec = new Float32Array(GPU_RECORD_FLOATS);
    const recBits = new Uint32Array(rec.buffer);
    const expected = {};
    const seen = { landed: 0, air: 0, bounced: 0, tableRowsPast: 0, slotsRowsPast: 0 };
    for (let n = 0; n < 600; n++) {
      const row = Math.floor(rng() * ROWS);
      if (row >= 1 << GPU_LANDING_TABLE.SLOTS_ROW_SHIFT) seen.slotsRowsPast++;
      stayRecipe(ring, row, rng, someHas(rng));
      for (let p = 0; p < 4; p++) {
        const index = Math.floor(rng() * (1 << GPU_WORD_INDEX_BITS));
        const slot = Math.floor(rng() * words.length);
        words[slot] = ((row << GPU_WORD_INDEX_BITS) | index) >>> 0;
        gpuParticleRecords(ring, row, index, 1, rec, recBits, 0);
        gpuLanding(rec, 0, expected);
        const out = shader.run(ring, words, slot, 0, undefined, null, landing);
        const where = `row ${row}, index ${index}, life ${rec[GPU_REC.LIFE]}`;
        const at = (landing.slots[row] + index) & landing.mask;
        assert.deepEqual([out.position.x, out.position.y], [(at & 2047) + 0.5, (at >>> 11) + 0.5], `its texel: ${where}`);
        if (at >= 1 << GPU_LANDING_TABLE.ROW_SHIFT) seen.tableRowsPast++;
        if (expected.at === Infinity) {
          assert.equal(out.landing.x, INF_BITS, `no landing: ${where}`);
          seen.air++;
          continue;
        }
        const when = floatOf(out.landing.x);
        assert.ok(Math.abs(when - expected.at) <= 2 ** -22 * expected.at, `when, ${when} for ${expected.at}: ${where}`);
        assert.ok(Math.abs(floatOf(out.landing.y) - expected.x) <= 1e-3 + 2 ** -20 * Math.abs(expected.x), `x: ${where}`);
        assert.ok(Math.abs(floatOf(out.landing.z) - expected.y) <= 1e-3 + 2 ** -20 * Math.abs(expected.y), `y: ${where}`);
        seen.landed++;
        if (expected.at - rec[GPU_REC.BIRTH] > 60 * GPU_FRAME_MS) seen.bounced++;
      }
    }
    for (const [kind, count] of Object.entries(seen)) assert.ok(count > 20, `${kind}: ${count}`);
  });
}

/** The landings of `samples` particles of the call in `row` (gpuLanding), the least first. */
function landingsOf(ring, row, samples, rng) {
  const rec = new Float32Array(GPU_RECORD_FLOATS);
  const recBits = new Uint32Array(rec.buffer);
  const out = {};
  const at = [];
  for (let s = 0; s < samples; s++) {
    const index = s < 4 ? s : Math.floor(rng() * (1 << GPU_WORD_INDEX_BITS));
    gpuParticleRecords(ring, row, index, 1, rec, recBits, 0);
    at.push(gpuLanding(rec, 0, out).at);
  }
  return at.sort((a, b) => a - b);
}

/** firstLandingBound's bound of the call at recipe word `r`, as it writes it. */
function boundOf(ring, r) {
  const out = new Float64Array(1);
  firstLandingBound(ring.recipes, ring.recipeBits, r, out, 0);
  return out[0];
}

test('firstLandingBound: no particle of a call lands before it, over recipes at random; and how near it is', () => {
  const rng = seededRandom(4242, 'bound');
  const ring = memory(64);
  const gaps = [];
  // Those of recipes with one height, one vz and no drag: the bound's own distance, not the ranges'.
  const oneGaps = [];
  const kinds = { bound: 0, none: 0, never: 0, endless: 0 };
  for (let n = 0; n < 3000; n++) {
    const row = n & 63;
    stayRecipe(ring, row, rng, someHas(rng));
    const r = row * GPU_RECIPE_WORDS;
    const bound = boundOf(ring, r);
    const landings = landingsOf(ring, row, 128, rng);
    const where = `recipe ${n}: bound ${bound}, first ${landings[0]}`;
    for (const at of landings) assert.ok(!(at < bound), where);
    if (bound === -Infinity) {
      kinds.none++;
    } else if (bound === Infinity) {
      kinds.never++;
      assert.equal(landings[0], Infinity, where);
    } else {
      kinds.bound++;
      const one = (word) => (ring.recipeBits[r + word] >>> 16) === 0;
      if (landings[0] === Infinity) kinds.endless++;
      else gaps.push((landings[0] - bound) / GPU_FRAME_MS);
      if (landings[0] < Infinity && one(GPU_RECIPE.Z) && one(GPU_RECIPE.VZ) && ring.recipeBits[r + GPU_RECIPE.DRAG] === 0) oneGaps.push((landings[0] - bound) / GPU_FRAME_MS);
    }
  }
  const spread = (list) => {
    list.sort((a, b) => a - b);
    const at = (share) => list[Math.floor(share * (list.length - 1))].toFixed(2);
    return `mean ${(list.reduce((s, g) => s + g, 0) / list.length).toFixed(2)}, median ${at(0.5)}, p10 ${at(0.1)}, p90 ${at(0.9)}, `
      + `least ${list[0].toFixed(3)} (${list.length})`;
  };
  // The report's numbers (DX-GPUDECALS): frames from the bound to the first of 128 particles' landings.
  console.log(`firstLandingBound: ${JSON.stringify(kinds)}; frames to the first landing: ${spread(gaps)}; `
    + `with one height, one vz and no drag: ${spread(oneGaps)}`);
  assert.ok(gaps[0] >= 1 - 1e-3, 'a frame of margin at least: a landing is the frame after its rest');
  assert.ok(kinds.bound > 2000 && kinds.none > 50, JSON.stringify(kinds));
});

test('firstLandingBound: the cases it answers in a word, and those with nothing to stamp', () => {
  const ring = memory(1);
  const set = (field, word) => { ring.recipeBits[field] = word; };
  const base = () => {
    ring.recipeBits.fill(0);
    ring.recipes[GPU_RECIPE.BIRTH_F] = 1000;
    set(GPU_RECIPE.LIFE, range(5000 / LIFE_MS));
    set(GPU_RECIPE.EASES, GPU_FLAG.HEIGHTED);
    set(GPU_RECIPE.FLOOR, GPU_FLOOR.STAY);
  };
  const bound = () => boundOf(ring, 0);
  base();
  ring.recipes[GPU_RECIPE.GRAVITY_F] = 0.2;
  set(GPU_RECIPE.Z, range(20));
  // The stepped fall from 20 px at 0.2 px a frame² is 13.65 frames: it rests after 14 and lands the frame after; the bound
  // is the 14th, less a ms.
  assert.equal(bound(), 1000 + 14 * GPU_FRAME_MS - 1);
  set(GPU_RECIPE.DELAY, range(100 / LIFE_MS, 300 / LIFE_MS));
  assert.ok(Math.abs(bound() - (1000 + 100 + 14 * GPU_FRAME_MS - 1)) < 0.1, 'the least delay');
  set(GPU_RECIPE.DELAY, 0);
  set(GPU_RECIPE.Z, range(-5, 20));
  assert.equal(bound(), 1000 - 1, 'born under the floor: on it, landing the next frame');
  base();
  ring.recipes[GPU_RECIPE.GRAVITY_F] = 0;
  set(GPU_RECIPE.Z, range(20));
  assert.equal(bound(), Infinity, 'no gravity, not thrown down: none comes down');
  ring.recipes[GPU_RECIPE.GRAVITY_F] = -0.1;
  set(GPU_RECIPE.VZ, range(-3));
  assert.ok(bound() > 1000 && bound() < Infinity, 'gravity that lifts, thrown down hard enough');
  set(GPU_RECIPE.DRAG, range(0.01));
  assert.equal(bound(), -Infinity, 'gravity that lifts, and drag: unbounded');
});

test('the shaders\' numbers of the tables are GPU_LANDING_TABLE\'s, and the lookup\'s rows the atlas\'s', () => {
  assert.equal(LUT_FLOATS, TEX_LUT_FLOATS);
  assert.deepEqual([GPU_LANDING_TABLE.ROW_SHIFT, GPU_LANDING_TABLE.SLOTS_ROW_SHIFT], [11, 10]);
  // N-699: the rows of 2 048 and 1 024 are the runs' above (the colour draws', the landing pass's, the stamps', on both
  // backends: CAPACITY and ROWS reach past the first). The WebGPU variants are whole: the entries the programs name, the
  // colour draw's main not among them, and the stamp's fragment the one given.
  const wgsl = readEngineShader('gpuParticle.wgsl');
  assert.deepEqual(wgslEntries(landingWgsl(wgsl)), { vertex: [LANDING_VERT_ENTRY], fragment: [LANDING_FRAG_ENTRY], compute: [] });
  const stamp = stampWgsl(wgsl, STAMP_FRAGMENT_WGSL);
  assert.deepEqual(wgslEntries(stamp), { vertex: [STAMP_VERT_ENTRY], fragment: [STAMP_FRAG_ENTRY], compute: [] });
  assert.deepEqual(runWgsl(stamp, STAMP_FRAG_ENTRY, { color: [0.25, 0.5, 0.75, 1] }).out, [0.25, 0.5, 0.75, 1]);
});

test('a nearest atlas\'s pixel snap: the stamps are made from the particles\' source without it, on both backends (LPC Blast\'s first frame threw)', () => {
  for (const webgpu of [false, true]) {
    for (const corners of [true, false]) {
      const shaders = { ...ENGINE_SHADERS };
      applyParticleSnap(shaders, webgpu, corners);
      assert.notEqual(webgpu ? shaders.gpuParticle : shaders.gpuParticleVert, webgpu ? WGSL_TEXT : ENGINE_SHADERS.gpuParticleVert, 'snapped');
      const landings = new GpuParticleLandings({ _useWebGpu: webgpu, _engineShaders: shaders }, fakePages());
      const program = landings.stampProgram();
      // N-699: the program made without the snap, whose main the stamp runs above run.
      const unsnapped = new GpuParticleLandings({ _useWebGpu: webgpu, _engineShaders: ENGINE_SHADERS }, fakePages());
      const plain = unsnapped.stampProgram();
      assert.equal(webgpu ? program.vertex.source : program.vertex, webgpu ? plain.vertex.source : plain.vertex, `the stamp lands at its true place (webgpu ${webgpu}, corners ${corners})`);
      landings.destroy();
      unsnapped.destroy();
    }
  }
});

/** stampSide of a box and reach given as numbers. */
function sideOf(minX, minY, maxX, maxY, reach, tile) {
  return stampSide(Float64Array.of(minX, minY, maxX, maxY), 0, Float64Array.of(reach), 0, tile);
}

test('stampSide: one tile where the box is in one, else the round a picture needs, 2 at least and 8 at most', () => {
  assert.equal(sideOf(10, 10, 100, 100, 40, 128), 1);
  assert.equal(sideOf(10, 10, 130, 100, 40, 128), 2, 'across a tile edge');
  assert.equal(sideOf(-10, 10, 100, 100, 40, 128), 2, 'across zero');
  assert.equal(sideOf(0, 0, 1000, 1000, 64, 128), 2, 'a picture up to a tile wide');
  assert.equal(sideOf(0, 0, 1000, 1000, 65, 128), 3);
  assert.equal(sideOf(0, 0, 1000, 1000, 200, 128), 5);
  assert.equal(sideOf(0, 0, 1000, 1000, Infinity, 128), MOST_STAMP_SIDE, 'a streak');
});

/** stampReach's reach of the call at recipe word 0, as it writes it. */
function reachOf(bits, lut, animStart) {
  const out = new Float64Array(1);
  stampReach(bits, 0, lut, animStart, out, 0);
  return out[0];
}

test('stampReach: half the largest frame\'s diagonal at the largest scale; a streak, everywhere', () => {
  const ring = memory(1);
  const bits = ring.recipeBits;
  const lut = new Float32Array(8 * LUT_FLOATS);
  const frame = (id, w, h) => { lut[id * LUT_FLOATS] = w; lut[id * LUT_FLOATS + 1] = h; };
  frame(3, 30, 40);
  frame(5, 60, 80);
  const animStart = new Float32Array(16 * 4);
  animStart[2 * 4] = 3; // anim 2 starts at frame 3
  animStart[7 * 4] = 5;
  bits[GPU_RECIPE.FRAME_0_HAS] = 2;
  bits[GPU_RECIPE.SCALE_X] = range(0.5, 2);
  assert.equal(reachOf(bits, lut, animStart), 25 * 2);
  bits[GPU_RECIPE.FRAME_0_HAS] = ((HAS.SCALE_Y | HAS.FRAMES) << 16) | 2;
  bits[GPU_RECIPE.SCALE_Y] = range(-3, 1);
  bits[GPU_RECIPE.EASES] = 1 << GPU_FLAG.FRAMES_SHIFT;
  bits[GPU_RECIPE.FRAME_1] = 7;
  assert.equal(reachOf(bits, lut, animStart), 50 * 3, 'the larger frame, the larger scale, its size whatever its sign');
  bits[GPU_RECIPE.FRAME_1] = 20;
  assert.equal(reachOf(bits, lut, animStart), 32 * 3, 'an animation the lookup does not have: 32 px');
  bits[GPU_RECIPE.FRAME_0_HAS] = (HAS.STREAK << 16) | 2;
  assert.equal(reachOf(bits, lut, animStart), Infinity);
});

/** The landing pass run for the particle of `words[slot]`, written into `landing.table` as the GPU writes it. */
function writeLanding(pass, ring, words, slot, landing) {
  const out = pass.run(ring, words, slot, 0, undefined, null, landing);
  const at = (out.position.x - 0.5 + (out.position.y - 0.5) * (1 << GPU_LANDING_TABLE.ROW_SHIFT)) * 4;
  landing.table.set([out.landing.x, out.landing.y, out.landing.z, out.landing.w], at);
  return { at: floatOf(out.landing.x), x: floatOf(out.landing.y), y: floatOf(out.landing.z), tag: out.landing.w, texel: at };
}

for (const name of NAMES) {
  test(`${name}: a particle that stays is drawn until the frame after the one whose window holds its landing; with its texel another's, or decals off, as gpuParticleEval says`, () => {
    const colour = particleShader(name);
    const pass = particleShader(name, LANDING_MAIN);
    const rng = seededRandom(77, 'hide');
    const ring = memory(ROWS);
    const words = new Uint32Array(4 << GPU_WORD_ROW_SHIFT);
    const landing = landingMemory(ROWS, CAPACITY, rng);
    const rec = new Float32Array(GPU_RECORD_FLOATS);
    const recBits = new Uint32Array(rec.buffer);
    const out = {};
    const seen = { stamped: 0, overStain: 0, waiting: 0, stale: 0, off: 0 };
    for (let n = 0; n < 300; n++) {
      const row = Math.floor(rng() * ROWS);
      stayRecipe(ring, row, rng, someHas(rng));
      const index = Math.floor(rng() * (1 << GPU_WORD_INDEX_BITS));
      const slot = Math.floor(rng() * words.length);
      words[slot] = ((row << GPU_WORD_INDEX_BITS) | index) >>> 0;
      gpuParticleRecords(ring, row, index, 1, rec, recBits, 0);
      const landed = writeLanding(pass, ring, words, slot, landing);
      if (landed.at === Infinity) continue;
      const frame = [1000 / 60, 1000 / 30, 1000 / 20, 1000 / 7.5][n & 3];
      // Frames about its landing, the windows (prevNow, now] tiling the clock.
      let now = landed.at - 3 * frame - rng() * frame;
      for (let f = 0; f < 7; f++, now += frame) {
        const prevNow = now - frame;
        const where = `row ${row}, index ${index}, landing ${landed.at}, now ${now}`;
        const drawn = colour.run(ring, words, slot, now, undefined, null, { ...landing, prevNow }) !== null;
        assert.equal(drawn, evaluateGpuParticle(rec, 0, now, out, 1, undefined, prevNow).alive, where);
        if (now < rec[GPU_REC.BIRTH] || now >= rec[GPU_REC.BIRTH] + rec[GPU_REC.LIFE]) continue;
        assert.equal(drawn, !(landed.at <= prevNow), `drawn until the frame after its window: ${where}`);
        if (landed.at <= prevNow) seen.stamped++;
        else if (landed.at <= now) seen.overStain++;
        else seen.waiting++;
      }
      // Another particle's texel (a call that wrote over its slots): never hidden by it.
      const tag = landing.table[landed.texel + 3];
      landing.table[landed.texel + 3] = (tag + 1) >>> 0;
      now = landed.at + 2 * frame;
      if (now < rec[GPU_REC.BIRTH] + rec[GPU_REC.LIFE]) {
        assert.ok(colour.run(ring, words, slot, now, undefined, null, { ...landing, prevNow: now - frame }) !== null, 'not its texel');
        seen.stale++;
      }
      landing.table[landed.texel + 3] = tag;
      // particle.decals off: gone as one that despawns, whatever the table says.
      const off = colour.run(ring, words, slot, now, undefined, null, { ...landing, prevNow: -Infinity, decals: 0 }) !== null;
      assert.equal(off, evaluateGpuParticle(rec, 0, now, out, 1, undefined, null).alive);
      assert.equal(off, false, 'decals off: gone at its landing');
      seen.off++;
    }
    for (const [kind, count] of Object.entries(seen)) assert.ok(count > 20, `${kind}: ${count}`);
  });

  test(`${name}: a stamp's candidate is drawn where its landing is in the frame's window, its texel its own, and its tile on the page`, () => {
    const stamp = particleShader(name, stampMain(STAMP_FRAGMENT, STAMP_FRAGMENT_WGSL));
    const pass = particleShader(name, LANDING_MAIN);
    const rng = seededRandom(31, 'stamps');
    const ring = memory(ROWS);
    const words = new Uint32Array(4 << GPU_WORD_ROW_SHIFT);
    const landing = landingMemory(ROWS, CAPACITY, rng);
    // World tiles of 128 px from 0 to 8 192 a side; pages of 4 × 4 slots of 256 texels; a third of the tiles on none.
    const T = 128;
    const width = 64;
    const pageTable = { words: new Uint32Array(width * width), width, height: width };
    for (let k = 0; k < pageTable.words.length; k++) pageTable.words[k] = rng() < 1 / 3 ? 0 : ((Math.floor(rng() * 3) << 16) | (1 + Math.floor(rng() * 16))) >>> 0;
    const stampOf = (k) => ({ x: T, y: 2, z: k, w: 0 });
    const seen = { drawn: 0, page: 0, window: 0, fresh: 0, tag: 0, edge: 0 };
    for (let n = 0; n < 400; n++) {
      const row = Math.floor(rng() * ROWS);
      stayRecipe(ring, row, rng, someHas(rng));
      const b = row * GPU_RECIPE_WORDS;
      // Most of them land on the table.
      ring.recipes[b + GPU_RECIPE.X_F] = rng() < 0.15 ? -600 + rng() * 400 : 300 + rng() * 7600;
      ring.recipes[b + GPU_RECIPE.Y_F] = 300 + rng() * 7600;
      const index = Math.floor(rng() * (1 << GPU_WORD_INDEX_BITS));
      const passSlot = Math.floor(rng() * words.length);
      words[passSlot] = ((row << GPU_WORD_INDEX_BITS) | index) >>> 0;
      const landed = writeLanding(pass, ring, words, passSlot, landing);
      if (landed.at === Infinity) continue;
      const k = 1 + (n % 3);
      const fresh = rng() < 0.3;
      const word = Math.floor(rng() * (words.length / (k * k)));
      words[word] = (((row << GPU_WORD_INDEX_BITS) | index) | (fresh ? FRESH : 0)) >>> 0;
      const now = landed.at + (rng() - 0.5) * 4 * GPU_FRAME_MS;
      const prevNow = now - GPU_FRAME_MS;
      const tagged = rng() < 0.9;
      if (!tagged) landing.table[landed.texel + 3] ^= 1;
      const page = Math.floor(rng() * 3);
      const options = { ...landing, prevNow, page: { x: page, y: 4, z: 256, w: 1024 }, stamp: stampOf(k), pageTable };
      const inWindow = tagged && landed.at <= Math.fround(now) && (fresh || landed.at > Math.fround(prevNow));
      for (let q = 0; q < k * k; q++) {
        const got = stamp.run(ring, words, word * k * k + q, now, undefined, null, options);
        const tx = Math.floor((landed.x - 0.5 * (k - 1) * T) / T) + (q % k);
        const ty = Math.floor((landed.y - 0.5 * (k - 1) * T) / T) + Math.floor(q / k);
        const onTable = tx >= 0 && ty >= 0 && tx < width && ty < width;
        const pageWord = onTable ? pageTable.words[tx + ty * width] : 0;
        const onPage = pageWord !== 0 && pageWord >>> 16 === page;
        const where = `n ${n}, k ${k}, q ${q}, landing ${landed.at} at ${landed.x} ${landed.y}, now ${now}, fresh ${fresh}`;
        assert.equal(got !== null, inWindow && onPage, where);
        if (!tagged) seen.tag++;
        else if (!inWindow) seen[fresh ? 'fresh' : 'window']++;
        else if (!onPage) seen[onTable ? 'page' : 'edge']++;
        if (got === null) continue;
        seen.drawn++;
        const slot = (pageWord & 0xffff) - 1;
        assert.deepEqual([got.tile.x, got.tile.y], [tx, ty], where);
        assert.deepEqual([got.origin.x, got.origin.y], [(slot % 4) * 256, Math.floor(slot / 4) * 256], where);
        assert.equal(got.at, landed.at);
        assert.equal(got.particle, (row << GPU_WORD_INDEX_BITS) | index, 'the word less its fresh bit');
      }
      if (!tagged) landing.table[landed.texel + 3] ^= 1;
    }
    for (const [kind, count] of Object.entries(seen)) assert.ok(count > 10, `${kind}: ${count}`);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The real batch and landings, frame by frame, over a ring that emit fills; the GPU's draws run as JS (WebGPU's text).

globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
const WGSL_TEXT = readEngineShader('gpuParticle.wgsl');
const ENGINE_SHADERS = {
  gpuParticle: WGSL_TEXT, gpuParticleVert: readEngineShader('gpuParticle.vert.glsl'), gpuParticleFrag: readEngineShader('gpuParticle.frag.glsl'),
  gpuParticleFragAdd: readEngineShader('gpuParticle.frag.glsl'), decalStampFrag: STAMP_FRAGMENT, decalStampFragWgsl: STAMP_FRAGMENT_WGSL,
};
const TILE = 128;
const TILES = 32;

/** DecalPages as the landings use it: one page whose slots are the tiles', each tile's claims counted. */
function fakePages() {
  const tileWord = new Uint32Array(TILES * TILES);
  const claims = new Int32Array(TILES * TILES);
  const each = (boxes, b, f) => {
    const x0 = Math.max(0, Math.floor(boxes[b] / TILE));
    const y0 = Math.max(0, Math.floor(boxes[b + 1] / TILE));
    const x1 = Math.min(TILES - 1, Math.floor(boxes[b + 2] / TILE));
    const y1 = Math.min(TILES - 1, Math.floor(boxes[b + 3] / TILE));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) f(x + y * TILES);
  };
  return {
    pages: [{ index: 0, slotsPerSide: TILES, sizePx: TILES * TILE, stampRoot: new Container() }],
    created: true, tileSize: TILE, tilePx: TILE, tilesX: TILES, tilesY: TILES, tileWord, claims, marked: new Set(), hooks: [],
    pageTableSource: Texture.WHITE.source,
    onPageCreated(hook) { this.hooks.push(hook); },
    offPageCreated(hook) { this.hooks.splice(this.hooks.indexOf(hook), 1); },
    claimBox(boxes, b) {
      each(boxes, b, (t) => {
        claims[t]++;
        tileWord[t] = t + 1; // page 0, slot t
      });
      return 0;
    },
    releaseBox(boxes, b) { each(boxes, b, (t) => { claims[t]--; }); },
    mark(page) { this.marked.add(page); },
  };
}

/** A scene's GPU layer with decals on, its batch, the landings over fake pages, and the GPU's draws as JS. */
function scene({ maxParticles = 8192 } = {}) {
  const layers = { smoke: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: maxParticles } };
  Layer.reset();
  Layer.initializeFromConfig(layers, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  GpuParticles.initializeFromConfig({ layers });
  GpuParticles.writerSlot = 0;
  const shared = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(shared, 0, 1)[0] = 1;
  Time.bind(shared);
  globalThis.rng = seededRandom(5, 'landings-scene');
  const ends = new GpuParticleEnds(null, null);
  const makeBatch = (lastFrameMs = -Infinity) => new GpuParticleLayerBatch({
    info: GpuParticles.layerOf('smoke'), textures: null, shaders: ENGINE_SHADERS, atlasSource: Texture.WHITE.source,
    lutSource: Texture.WHITE.source, animStartSource: Texture.WHITE.source, blendMode: 'normal', ends, decals: true, lastFrameMs,
  });
  const pages = fakePages();
  const submitted = [];
  const worker = {
    _useWebGpu: true,
    particleLayers: { batches: [makeBatch()], _textures: null },
    _engineShaders: ENGINE_SHADERS,
    _submitRender(options) {
      submitted.push(options);
      return true;
    },
    assets: null,
  };
  const landings = new GpuParticleLandings(worker, pages);
  const clock = new Float64Array(1);
  const pass = particleShader('gpuParticle.wgsl', LANDING_MAIN);
  const stamp = particleShader('gpuParticle.wgsl', stampMain(STAMP_FRAGMENT, STAMP_FRAGMENT_WGSL));
  /** Each landing table as the GPU holds it, by its texture: a new one starts empty. */
  const tables = new Map();
  return {
    worker, pages, landings, submitted, tables,
    get batch() { return worker.particleLayers.batches[0]; },
    remake() {
      worker.particleLayers.batches[0].destroy();
      // As particleLayers makes them: from the last frame's clock.
      worker.particleLayers.batches = [makeBatch(clock[0])];
    },
    /**
     * A frame: the batch, the landings, then the GPU: the landing passes submitted, the stamps' lists drawn. Returns
     * the stamps drawn, a candidate each: { ring, particle, at }.
     */
    frame() {
      Time.readSimNowInto(clock, 0);
      this.batch.update(clock, new Float32Array([-1e9, -1e9, 1e9, 1e9]));
      submitted.length = 0;
      landings.update(clock);
      const stamps = [];
      for (const rl of landings._rings) {
        const capacity = rl.ring.capacity;
        if (rl.table === null) continue;
        if (!tables.has(rl.table)) tables.set(rl.table, new Uint32Array(capacity * 4));
        const landing = { slots: rl.draw.landingSlots, table: tables.get(rl.table), mask: capacity - 1 };
        if (submitted.some((options) => options.container === rl.passRoot)) {
          for (let i = 0; i < rl.passGeometry.instanceCount; i++) writeLanding(pass, rl.ring, rl.passWords, i, landing);
        }
        for (const list of rl.lists) {
          if (!list.mesh.visible) continue;
          const u = list.uniforms.uniforms;
          const vec = (a) => ({ x: a[0], y: a[1], z: a[2], w: a[3] });
          const options = {
            ...landing, prevNow: u.uLanding[0], page: vec(u.uPage), stamp: vec(u.uStamp),
            pageTable: { words: pages.tileWord, width: TILES, height: TILES },
          };
          for (let i = 0; i < list.geometry.instanceCount; i++) {
            const got = stamp.run(rl.ring, list.words, i, u.uGpuParticles[0], undefined, null, options);
            if (got !== null) stamps.push({ ring: rl.ring, particle: got.particle, at: got.at, tile: got.tile.x + got.tile.y * TILES });
          }
        }
      }
      return stamps;
    },
    /** The table the ring's colour draws bind, as the GPU holds it. */
    tableOf(draw) {
      const rl = landings._rings.find((r) => r.draw === draw);
      return rl?.table ? tables.get(rl.table) : new Uint32Array(4);
    },
    restore() {
      landings.destroy();
      worker.particleLayers.batches[0].destroy();
      ends.destroy();
      GpuParticles.reset();
      Layer.reset();
      Time.unbind();
    },
  };
}

const ringOf = () => GpuParticles.layerOf('smoke').rings[0];

/** A falling burst that stays on the floor, at random: heights, throws, bounces and a little sideways speed. */
function stayBurst(rng, small, extra = {}) {
  const z = 10 + rng() * 60;
  // A small one is in one tile (k = 1): at a tile's middle, low, not moving sideways (the call's box holds its pictures
  // where they are drawn, z px higher).
  const middle = (5 + Math.floor(rng() * 20) + 0.5) * TILE;
  ParticleEmitter.emit({
    layer: 'smoke', flat: false, count: 6, x: small ? middle : { min: 600, max: 3400 * rng() + 600 }, y: small ? middle : 600 + rng() * 2800,
    z: small ? { min: 5, max: 15 } : { min: z, max: z + rng() * 30 }, vz: small ? 0 : { min: -2 * PX_S * rng(), max: 3 * PX_S * rng() }, gravity: (0.1 + 0.3 * rng()) * PX_S2,
    vx: small ? 0 : { min: -PX_S, max: PX_S }, lifespan: 2500, stayOnTheFloor: true,
    ...(rng() < 0.5 ? { bounces: { min: 0, max: 2 }, bounciness: { min: 0.2, max: 0.5 } } : {}), ...extra,
  });
}

/** Every call the ring holds that stays: its row, first count, particles. */
function stayCalls(ring) {
  const calls = [];
  const published = Atomics.load(ring.header, GPU_RING.CALLS) >>> 0;
  for (let call = 0; call < published; call++) {
    const row = call & (ring.callRows - 1);
    if ((ring.recipeBits[row * GPU_RECIPE_WORDS + GPU_RECIPE.FLOOR] & GPU_FLOOR.STAY) === 0) continue;
    calls.push({ row, count: ring.callBits[row * GPU_CALL_WORDS + GPU_CALL.COUNT] });
  }
  return calls;
}

for (const [hz, emitHz] of [[60, 60], [30, 30], [20, 20], [60, 7.5], [20, 7.5]]) {
  test(`DX-GPUDECALS at ${hz} Hz, bursts at ${emitHz} Hz: each landing is stamped in one frame, the one whose window holds it, its particle drawn over its stain that frame only, and drawn until then`, { concurrency: false }, () => {
    const s = scene();
    try {
      const rng = seededRandom(hz * 100 + emitHz, 'no-blink');
      const colour = particleShader('gpuParticle.wgsl');
      const frameMs = 1000 / hz;
      const frames = Math.ceil(3200 / frameMs);
      const nows = [];
      const stampsOf = new Map(); // particle key -> frames it was stamped in
      const drawnOf = new Map(); // particle key -> frames it was drawn in
      const scratch = new Uint32Array(1 << GPU_WORD_ROW_SHIFT);
      let emitted = 0;
      for (let f = 0; f < frames; f++) {
        Time._advanceSimNow(frameMs);
        // Bursts for the first second and a half, at their own rate.
        const t = f * frameMs;
        if (t < 1500 && Math.floor(t * emitHz / 1000) !== Math.floor((t - frameMs) * emitHz / 1000)) {
          stayBurst(rng, emitted % 3 === 0);
          emitted++;
        }
        const stamps = s.frame();
        const draw = s.batch.rings[0];
        nows.push(draw.clocks[1]);
        for (const st of stamps) {
          const key = `${st.particle}`;
          const list = stampsOf.get(key) ?? new Set();
          list.add(f);
          stampsOf.set(key, list);
        }
        // The colour draw: the batch's list this frame, each word run with the ring's window and table.
        const ring = ringOf();
        const landing = { slots: draw.landingSlots, table: s.tableOf(draw), mask: ring.capacity - 1, prevNow: draw.clocks[0] };
        for (let w = 0; w < draw.calls.count; w++) {
          scratch[0] = draw.calls.words[w];
          if (colour.run(ring, scratch, 0, draw.clocks[1], undefined, null, landing) === null) continue;
          const key = `${scratch[0]}`;
          const list = drawnOf.get(key) ?? new Set();
          list.add(f);
          drawnOf.set(key, list);
        }
      }
      // Each particle's landing, as the landing pass wrote it.
      const ring = ringOf();
      const draw = s.batch.rings[0];
      const table = s.tableOf(draw);
      let checked = 0;
      for (const { row, count } of stayCalls(ring)) {
        for (let i = 0; i < count; i++) {
          const particle = ((row << GPU_WORD_INDEX_BITS) | i) >>> 0;
          const slot = (draw.landingSlots[row] + i) & (ring.capacity - 1);
          const at = floatOf(table[slot * 4]);
          const key = `${particle}`;
          const stamped = [...(stampsOf.get(key) ?? [])];
          const where = `row ${row}, particle ${i}, landing ${at}`;
          if (at === Infinity || at > nows[nows.length - 1]) {
            assert.equal(stamped.length, 0, `not landed, not stamped: ${where}`);
            continue;
          }
          // The first frame whose now is at or past it.
          const first = nows.findIndex((now) => at <= now);
          assert.deepEqual(stamped, [first], `stamped once, by the frame whose window holds it: ${where}`);
          const drawn = drawnOf.get(key) ?? new Set();
          assert.ok(drawn.has(first), `drawn over its stain in that frame: ${where}`);
          if (first + 1 < nows.length) assert.ok(!drawn.has(first + 1), `gone the frame after: ${where}`);
          // From the frame it was first drawn to its stamp, every frame.
          const from = Math.min(...drawn);
          for (let f = from; f <= first; f++) assert.ok(drawn.has(f), `drawn every frame until its stamp (${f}): ${where}`);
          checked++;
        }
      }
      assert.ok(emitted > 5 && checked >= emitted * 4, `${checked} landings of ${emitted} bursts`);
      assert.ok(s.pages.marked.has(0), 'the page was drawn into');
      assert.deepEqual(s.landings._rings[0].lists.map((list) => list.side).sort(), [1, 2], 'the lists of k = 1 and of k = 2');
    } finally {
      s.restore();
    }
  });
}

test('the landings let go of what they made with the scene: the table, the pass, the lists, the hosts, the claims; with none made too', { concurrency: false }, () => {
  const empty = scene();
  try {
    empty.landings.destroy(); // never updated
    ParticleEmitter.emit({ layer: 'smoke', flat: false, count: 4, x: 500, y: 500, z: 10, gravity: 0.2 * PX_S2, lifespan: 500, despawnOnGroundContact: true });
    empty.pages.created = false;
    Time._advanceSimNow(16);
    empty.frame();
    assert.deepEqual([empty.landings._rings.length, empty.pages.hooks.length], [0, 0], 'nothing before the pages are made');
    empty.pages.created = true;
    Time._advanceSimNow(16);
    empty.frame();
    assert.equal(empty.landings._rings[0].table, null, 'no call that stays: no table');
    assert.equal(empty.batch.rings[0].meshes[0].shader.resources.uLandings, empty.batch.rings[0].noLandings);
  } finally {
    empty.restore();
  }
  const s = scene();
  try {
    const rng = seededRandom(3, 'lifetime');
    for (let f = 0; f < 40; f++) {
      if (f % 4 === 0) stayBurst(rng, f % 8 === 0);
      Time._advanceSimNow(1000 / 60);
      s.frame();
    }
    const rl = s.landings._rings[0];
    const draw = rl.draw;
    const { table, passMesh, passArray } = rl;
    const lists = rl.lists.map((list) => list.mesh);
    const hosts = s.landings._hosts.slice();
    assert.ok(table !== null && lists.length > 0 && hosts.length === 1, 'made');
    assert.equal(draw.meshes[0].shader.resources.uLandings, table.source, 'the colour draws bind it');
    assert.ok(s.pages.claims.some((c) => c > 0), 'tiles claimed');
    assert.equal(s.pages.hooks.length, 1, 'onPageCreated hooked once');
    assert.equal(hosts[0].parent, s.pages.pages[0].stampRoot);
    s.landings.destroy();
    assert.ok(table.destroyed && passMesh.destroyed && passArray.source.destroyed, 'the table and its pass');
    for (const mesh of lists) assert.ok(mesh.destroyed, 'each list\'s draw');
    assert.ok(hosts[0].destroyed && hosts[0].parent === null, 'the page\'s host');
    assert.deepEqual([...new Set(s.pages.claims)], [0], 'every claim let go');
    assert.deepEqual(draw.followers, [], 'nothing follows the ring\'s textures');
    assert.deepEqual(s.pages.hooks, [], 'its onPageCreated hook taken off');
    assert.equal(draw.meshes[0].shader.resources.uLandings, draw.noLandings, 'the colour draws bind none');
    assert.deepEqual([s.landings.candidates, s.landings.listed], [0, 0]);
  } finally {
    s.restore();
  }
});

test('the layers made again: the old ring\'s landings go, the new one\'s table is made again, and no landing is stamped twice nor its particle drawn again', { concurrency: false }, () => {
  const s = scene();
  try {
    const rng = seededRandom(11, 'remake');
    const colour = particleShader('gpuParticle.wgsl');
    const scratch = new Uint32Array(1 << GPU_WORD_ROW_SHIFT);
    const stamped = new Map();
    const stampFrame = new Map();
    let frame = 0;
    const run = (frames, burstFrames) => {
      for (let f = 0; f < frames; f++, frame++) {
        if (f < burstFrames && f % 3 === 0) stayBurst(rng, f % 9 === 0);
        Time._advanceSimNow(1000 / 60);
        const seen = new Set();
        for (const st of s.frame()) seen.add(st.particle);
        for (const particle of seen) {
          stamped.set(particle, (stamped.get(particle) ?? 0) + 1);
          stampFrame.set(particle, frame);
        }
        // The colour draws: none of a particle stamped in an earlier frame.
        const draw = s.batch.rings[0];
        const ring = ringOf();
        const landing = { slots: draw.landingSlots, table: s.tableOf(draw), mask: ring.capacity - 1, prevNow: draw.clocks[0] };
        for (let w = 0; w < draw.calls.count; w++) {
          scratch[0] = draw.calls.words[w];
          if (!(stampFrame.get(scratch[0]) < frame)) continue;
          const drawn = colour.run(ring, scratch, 0, draw.clocks[1], undefined, null, landing);
          assert.equal(drawn, null, `frame ${frame}: ${scratch[0]}, stamped in ${stampFrame.get(scratch[0])}, is drawn`);
        }
      }
    };
    run(30, 30);
    const old = s.landings._rings.find((r) => r.draw === s.batch.rings[0]);
    const oldTable = old.table;
    assert.ok(oldTable !== null && stamped.size > 0, 'some stamped before');
    s.remake();
    run(150, 30);
    assert.ok(oldTable.destroyed, 'the old table went with its ring');
    assert.deepEqual(s.landings._rings.map((r) => r.draw), s.batch.rings, 'a reader each of the new rings, none of the old');
    const now = s.landings._rings[0];
    assert.notEqual(now, old);
    assert.ok(now.table !== null && now.table !== oldTable, 'a table of its own');
    // Every particle that landed was stamped once, before the layers were made again or after.
    const ring = ringOf();
    let landed = 0;
    for (const { row, count } of stayCalls(ring)) {
      for (let i = 0; i < count; i++) {
        const particle = ((row << GPU_WORD_INDEX_BITS) | i) >>> 0;
        assert.ok((stamped.get(particle) ?? 0) <= 1, `row ${row}, particle ${i}: stamped ${stamped.get(particle)} times`);
        if (stamped.has(particle)) landed++;
      }
    }
    assert.ok(landed > 100, `${landed} stamped`);
    s.landings.destroy();
    assert.deepEqual([...new Set(s.pages.claims)], [0], 'every claim let go');
  } finally {
    s.restore();
  }
});

test("E-660: WebGPU: the landing pass's and the stamp lists' pipelines, built ahead into stand-ins, are those their first draws find; the stand-in table and the geometries let go", { concurrency: false }, async () => {
  const s = scene();
  try {
    const device = fakePipelineDevice();
    const system = pixiPipelineSystem(device);
    const targets = surfaceTargets(null, null);
    const builds = [];
    const asked = [];
    const build = (geometry, program, state, surface) => {
      asked.push({ geometry, buffers: geometry.buffers.slice(), surface, source: surface.source });
      const built = system.weedPipelineAhead(geometry, program, state, undefined, targets.getRenderTarget(surface));
      if (built !== null) builds.push(built);
    };
    // A decal page's stand-in, as DecalPages.buildPipelinesAhead hands it.
    const page = RenderTexture.create({ width: 1, height: 1, format: 'rgba8unorm', label: 'page-stand-in' });
    s.landings.buildPipelinesAhead(build, page);
    await Promise.all(builds);
    assert.deepEqual(device.made.map((p) => [p.how, p.label, p.format, p.blend]), [
      ['async', 'PIXI Pipeline (gpu-particle-landings)', 'rgba32uint', null],
      ['async', 'PIXI Pipeline (gpu-particle-stamps)', 'rgba8unorm', 'normal'],
    ]);
    const [table, stamps] = asked;
    assert.deepEqual([table.surface.width, table.surface.height, table.source.format], [1, 1, 'rgba32uint']);
    assert.ok(table.surface.destroyed && table.source.destroyed && !targets.kept.has(table.source), 'the one-texel table let go');
    assert.equal(stamps.surface, page, 'the stamps into the page given');
    for (const { geometry, buffers } of asked) {
      assert.equal(geometry.attributes, null, 'its geometry destroyed');
      for (const buffer of buffers) assert.ok(buffer.destroyed, 'with its buffers');
    }
    page.destroy(true);

    // The first calls that stay, their first landings: the pass into the ring's table, the lists into a page.
    const pageTarget = targets.getRenderTarget(RenderTexture.create({ width: 64, height: 64, format: 'rgba8unorm' }));
    const rng = seededRandom(11, 'ahead');
    let passes = 0;
    let lists = 0;
    for (let f = 0; f < 90; f++) {
      if (f % 6 === 0 && f < 45) stayBurst(rng, f % 12 === 0);
      Time._advanceSimNow(1000 / 60);
      s.frame();
      for (const rl of s.landings._rings) {
        if (s.submitted.some((options) => options.container === rl.passRoot)) {
          passes++;
          const pass = { geometry: rl.passGeometry, program: rl.passMesh.shader.gpuProgram, state: rl.passMesh.state, target: targets.getRenderTarget(rl.table), blendMode: 'normal' };
          assert.deepEqual(pipelinesMadeByDraw(system, device, pass), [], 'the landing pass makes none');
        }
        for (const list of rl.lists) {
          if (!list.mesh.visible) continue;
          lists++;
          const draw = { geometry: list.geometry, program: list.mesh.shader.gpuProgram, state: list.mesh.state, target: pageTarget, blendMode: 'normal' };
          assert.deepEqual(pipelinesMadeByDraw(system, device, draw), [], `the stamps of k = ${list.side} make none`);
        }
      }
    }
    assert.ok(passes > 0 && lists > 0, `${passes} landing passes, ${lists} lists drawn`);
    assert.equal(device.made.length, 2, 'no pipeline made in a frame');
  } finally {
    s.restore();
  }
});
