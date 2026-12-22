// E-203: a decoration's sway worked out where it is drawn, from its copy on the GPU (decorationCopy.js), in three forms
// that give the same facing: GLSL (DECO_SWAY_GLSL), WGSL (DECO_SWAY_WGSL) and JS (decoSwayFacing, the oracle of the
// parity test and what a facade reads). Nothing advances a frame: a row holds what its sway is, the clock says where it is.
//
// A row's sway words (DECO_COPY: the copy's words 4 to 7):
//   AMP    the amplitude, radians (float)
//   RATE   radians a ms: SWAY_ANGLE_PER_MS times the frequency, rounded to a float once (decoSwayRate)
//   PHASE  a loop's phase at its clock base (radians, in [0, 2π)); an impulse's start, ms after its clock base
//   FLAGS  the mode (DECO_SWAY_MODE_*) and the clock base it counts from (DECO_SWAY_BASE_BIT)
//
// The clock: sim ms (animationClock.js clockTime's clock), less one of two bases. A float32 of hours of ms times a rate
// would step by hundredths of a radian, so each row counts from a base near now: its PHASE holds where its loop stood at
// the base, worked out in double when the row is written (decoSwayPhase), and the GPU gets the two bases' distances from
// now (decoSwayClocks). When now passes REBASE_MS from the newer base, the other base moves to now and the rows are
// written again from it, a share a frame (decorationCopy.js); a row still on the old base draws right meanwhile.
//
// A loop's angle is RATE · (now − base) + PHASE, its sway sin(angle) · AMP; an impulse's angle RATE · (now − base − PHASE),
// its sway sin(angle) · AMP from 0 to π and 0 outside. The misc worker's sway (decorationSway.wasm) gives the same
// angles from its own clock: a loop sin(t · 0.002 · frequency + slot · 0.1) · amplitude, an impulse the same half sine.
// The facing composes the sway onto the base facing as it did: a turn by it (1, sway) under SMALL_ANGLE, a shear
// (SWAY_SKEW_C, sway) for a loop that shears.
//
// DX-GPUDECO: an attached decoration (FLAGS' DECO_ATTACHED) is placed here too, from its parent's pose in the copy. Its
// row's X and Y are its local place; its attach texel (the copy's attach region, DECO_HEAD.ATTACH_AT + slot) names its
// parent + 1 and holds its offset; the parent's two texels (the parents region, DECO_HEAD.PARENTS_AT + 2 · parent) its
// pose: x, y, rotC, rotS, then lift, foot, scaleX, scaleY (its drawn scale, a flip its sign). Its local place is scaled
// by the parent's scale (a flip mirrors it), turned by the parent (DECO_INHERIT), and the offset added in world px. Its
// picture: the parent's scale multiplies the decoration's own (along the decoration's own axes, a flip as the sign), a
// flip (sx · sy below 0) negates the facing's sine (a shear's two terms), then the parent's turn turns the facing
// (DECO_INHERIT; never a shear's). Every reader of the facing and the scale downstream sees the drawn ones. A flip and a
// uniform scale are what a scene graph draws; a scale that differs in x and y stays along the decoration's own axes and
// never shears it (contract C1: Buenos Aires' branches, turned against a non-uniformly scaled trunk, keep their picture
// when the loader divides the trunk's scale out of their local place and scale). decoAttachedPose is the JS form (the
// parity tests' oracle).

import { SKEW_C_MIN, SWAY_ANGLE_PER_MS, SWAY_IMPULSE, SWAY_LOOP, SWAY_LOOP_SKEW, SWAY_OFF, SWAY_SKEW_C } from '../util/decorationSway.js';
import { FACE_CODE_SCALE, FACE_OCT_MID } from './faceMap.js';

/** The copy's words a decoration (decorationCopy.js): two RGBA32 texels. */
export const DECO_COPY_WORDS = 8;
/** The words of a copy row. */
export const DECO_COPY = Object.freeze({
  X: 0, // where it is drawn: x + offsetX (float)
  Y: 1, // y + offsetY (float)
  C: 2, // its base facing's cosine, or a shear's marker (decorationSway.js skewMarkerC)
  S: 3, // its base facing's sine, or skewX
  AMP: 4,
  RATE: 5,
  PHASE: 6,
  FLAGS: 7,
});
/**
 * The copy's first row is no decoration's: the frame's header, which every program that draws from the copy reads with
 * the rows (decoration slot s is copy row s + DECO_COPY_HEAD). Its words: the two clocks (decoSwayClocks) and the zoom's
 * fade (pre-render's decorationZoomAlpha, 1 where it shows them whole), as floats; DX-GPUDECO: the attach and parents
 * regions' first texels (u32), each on a texture row of its own (decorationCopy.js).
 */
export const DECO_COPY_HEAD = 1;
export const DECO_HEAD = Object.freeze({ CLOCK0: 0, CLOCK1: 1, FADE: 2, ATTACH_AT: 3, PARENTS_AT: 4 });
/** DX-GPUDECO: FLAGS' bit of a decoration attached to an entity (its X, Y its local place; its attach texel the rest). */
export const DECO_ATTACHED = 32;
/** DX-GPUDECO: FLAGS' bit of an attached decoration that turns with its parent (inheritParentRotation). */
export const DECO_INHERIT = 64;
/**
 * DX-GPUDECO: an attach texel's words (one RGBA32 texel a pool slot): its parent + 1 (u32), its offset (floats), and its
 * place in its parent's run (RUN, u32: the index | the run's length << DECO_RUN_COUNT_SHIFT, decorationGpuDraw.js
 * _rankRuns), which pixel depth's painter step counts from (spriteIndexed.js DECO_PAINTER_GLSL).
 */
export const DECO_ATTACH = Object.freeze({ PARENT: 0, OFFSET_X: 1, OFFSET_Y: 2, RUN: 3 });
/** The attach texel's RUN word: the run's length above this shift, the slot's index in it below. */
export const DECO_RUN_COUNT_SHIFT = 16;
/**
 * DX-GPUDECO: a parent's words in the parents region (two RGBA32 texels an entity, floats): its pose (x, y, rotC, rotS),
 * its lift (z times the batch's pose lift, the queue rows' lift), the foot its decorations' depth stands on (its sort line,
 * N-450), and its drawn scale (a flip its sign; 1, 1 without a sprite).
 */
export const DECO_PARENT_WORDS = 8;
export const DECO_PARENT = Object.freeze({ X: 0, Y: 1, C: 2, S: 3, LIFT: 4, FOOT: 5, SCALE_X: 6, SCALE_Y: 7 });
/**
 * A by-row instance's word (spriteIndexed.js aInstRow) whose top byte is this draws decoration slot `word & 0xffffff`
 * from the copy (where it stands and its sway) instead of a queue row's pose: no queue row has it (a piece root's
 * instances carry their layer in that byte, 255 only for a character of 256 layers, which a u8 cannot count anyway).
 */
export const DECO_ROW_MARK = 0xff000000;
/** FLAGS' mode bits: the sway modes, as DecorationComponent.sway holds them. */
export const DECO_SWAY_MODE_MASK = 3;
/** FLAGS' bit of the clock base the row counts from (0 or 1). */
export const DECO_SWAY_BASE_BIT = 4;
/** A base older than this (ms) is replaced: 2^20 ms, 17.5 minutes; float32 holds (now − base) to 1/8 ms there. */
export const DECO_SWAY_REBASE_MS = 1048576;
/** Below this |sway| the facing turns by (1, sway): what the misc worker's sway did, to spare the cosine. */
const SMALL_ANGLE = 0.08;
/** The phase step a pool slot adds to its loop: what the misc worker's sway used (slot · 0.1). */
const SLOT_PHASE = 0.1;
const TWO_PI = 2 * Math.PI;
const PI = Math.PI;

// The constants as the shaders write them: the shortest literal that rounds to the same float (GLSL and WGSL both read it).
const glFloat = (v) => {
  const f = Math.fround(v);
  let s = String(f);
  for (let p = 1; p <= 9; p++) {
    const t = f.toPrecision(p);
    if (Math.fround(Number(t)) === f) {
      s = String(Number(t));
      break;
    }
  }
  return s.includes('.') || s.includes('e') ? s : `${s}.0`;
};

/**
 * A decoration's sway rate (radians a ms) from its frequency, as its row holds it: a float.
 * @param {number} frequency
 * @returns {number}
 */
export function decoSwayRate(frequency) {
  return Math.fround(SWAY_ANGLE_PER_MS * frequency);
}

/**
 * A loop's PHASE at clock base `base` (sim ms) for pool slot `slot` and rate `rate` (decoSwayRate): where its angle stands
 * at the base, in [0, 2π), worked out in double so that the float row holds it to a float's step.
 * @param {number} slot
 * @param {number} rate
 * @param {number} base
 * @returns {number}
 */
export function decoSwayPhase(slot, rate, base) {
  const a = (rate * base + slot * SLOT_PHASE) % TWO_PI;
  return Math.fround(a < 0 ? a + TWO_PI : a);
}

/**
 * The two clocks the shaders read this frame: now (sim ms, a double) less each base, as floats, into out[0] and out[1].
 * @param {number} now
 * @param {number} base0
 * @param {number} base1
 * @param {Float32Array|number[]} out
 * @returns {Float32Array|number[]} out
 */
export function decoSwayClocks(now, base0, base1, out) {
  out[0] = Math.fround(now - base0);
  out[1] = Math.fround(now - base1);
  return out;
}

/**
 * The sway angle (radians) of a row's sway words at clock `t` (now less the row's base, a float), float for float as the
 * shaders take it but for the sine (Math.sin: a GPU's is within a few float steps of it).
 * @param {number} amp
 * @param {number} rate
 * @param {number} phase
 * @param {number} mode a DECO_SWAY_MODE value (SWAY_*)
 * @param {number} t
 * @returns {number}
 */
export function decoSwayAngle(amp, rate, phase, mode, t) {
  if (mode === SWAY_LOOP || mode === SWAY_LOOP_SKEW) {
    return Math.fround(Math.fround(Math.sin(Math.fround(Math.fround(t * rate) + phase))) * amp);
  }
  if (mode === SWAY_IMPULSE) {
    const p = Math.fround(Math.fround(t - phase) * rate);
    return p >= 0 && p < PI ? Math.fround(Math.fround(Math.sin(p)) * amp) : 0;
  }
  return 0;
}

/**
 * N-673: whether an impulse that started at `start` (sim ms in clock time, as swayStart holds it) at `frequency` has
 * ended at `now` (the same clock): decoSwayAngle's half sine has reached π. The clocks and the bases are whole ms, so the
 * row's (now − base) − (start − base) is now − start, float for float. Not ended before it starts.
 * @param {number} now
 * @param {number} start
 * @param {number} frequency
 * @returns {boolean}
 */
export function decoImpulseEnded(now, start, frequency) {
  return Math.fround(Math.fround(now - start) * decoSwayRate(frequency)) >= PI;
}

/**
 * The facing a copy row draws with at the frame's clocks (decoSwayClocks), into out[0] (cosine, or a shear's marker) and
 * out[1] (sine, or the shear): what DECO_SWAY_GLSL and DECO_SWAY_WGSL give.
 * @param {Float32Array} f the copy's float view
 * @param {Uint32Array} u the copy's u32 view
 * @param {number} at the row's first word
 * @param {number} t0 clock 0
 * @param {number} t1 clock 1
 * @param {Float32Array|number[]} out
 * @returns {Float32Array|number[]} out
 */
export function decoSwayFacing(f, u, at, t0, t1, out) {
  const flags = u[at + DECO_COPY.FLAGS];
  const mode = flags & DECO_SWAY_MODE_MASK;
  const c = f[at + DECO_COPY.C];
  const s = f[at + DECO_COPY.S];
  if (mode === SWAY_OFF) {
    out[0] = c;
    out[1] = s;
    return out;
  }
  const t = (flags & DECO_SWAY_BASE_BIT) !== 0 ? t1 : t0;
  const d = decoSwayAngle(f[at + DECO_COPY.AMP], f[at + DECO_COPY.RATE], f[at + DECO_COPY.PHASE], mode, t);
  if (mode === SWAY_LOOP_SKEW) {
    out[0] = SWAY_SKEW_C;
    out[1] = d;
    return out;
  }
  const ad = d < 0 ? -d : d;
  const dc = ad < SMALL_ANGLE ? 1 : Math.fround(Math.cos(d));
  const ds = ad < SMALL_ANGLE ? d : Math.fround(Math.sin(d));
  out[0] = Math.fround(Math.fround(c * dc) - Math.fround(s * ds));
  out[1] = Math.fround(Math.fround(s * dc) + Math.fround(c * ds));
  return out;
}

/** decoAttachedPose's facing before the parent's (decoSwayFacing's out), kept here: no array a call. */
const POSE_FACING = new Float32Array(2);
const fr = Math.fround;
/** SKEW_C_MIN as the shaders compare it (a float). */
const SKEW_C_MIN_F = Math.fround(SKEW_C_MIN);

/**
 * DX-GPUDECO: where decoration `slot` is drawn at the frame's clocks (decoSwayClocks: clocks[0], clocks[1]), from the copy
 * (its u32 and f32 views), float for float as DECO_POSE_GLSL and DECO_POSE_WGSL work it out but for the sine: into out
 * x, y (its drawn place, offset included), rotC, rotS (its drawn facing: base and sway, mirrored by its parent's flip and
 * turned with it), lift, foot (the y its depth foot code counts from: its parent's foot, or its drawn y), scaleX, scaleY
 * (its parent's scale, which multiplies its own; 1, 1 in the world). A world decoration's: its row's place and sway
 * facing, lift 0, its foot its y. The parity tests' oracle.
 * @param {Uint32Array} u
 * @param {Float32Array} f
 * @param {number} slot
 * @param {ArrayLike<number>} clocks
 * @param {Float32Array|Float64Array|number[]} out 8 numbers
 * @returns {Float32Array|Float64Array|number[]} out
 */
export function decoAttachedPose(u, f, slot, clocks, out) {
  const at = (slot + DECO_COPY_HEAD) * DECO_COPY_WORDS;
  const facing = decoSwayFacing(f, u, at, clocks[0], clocks[1], POSE_FACING);
  const flags = u[at + DECO_COPY.FLAGS];
  const x = f[at + DECO_COPY.X];
  const y = f[at + DECO_COPY.Y];
  let c = facing[0];
  let s = facing[1];
  if ((flags & DECO_ATTACHED) === 0) {
    out[0] = x;
    out[1] = y;
    out[2] = c;
    out[3] = s;
    out[4] = 0;
    out[5] = y;
    out[6] = 1;
    out[7] = 1;
    return out;
  }
  const a = (u[DECO_HEAD.ATTACH_AT] + slot) * 4;
  const q = (u[DECO_HEAD.PARENTS_AT] + ((u[a + DECO_ATTACH.PARENT] - 1) >>> 0) * 2) * 4;
  const sx = f[q + DECO_PARENT.SCALE_X];
  const sy = f[q + DECO_PARENT.SCALE_Y];
  const turn = (flags & DECO_INHERIT) !== 0;
  const pc = turn ? f[q + DECO_PARENT.C] : 1;
  const ps = turn ? f[q + DECO_PARENT.S] : 0;
  // The local place, scaled and mirrored with the parent, turned with it, then the offset in world px.
  const lx = fr(x * sx);
  const ly = fr(y * sy);
  out[0] = fr(fr(f[q + DECO_PARENT.X] + fr(fr(pc * lx) - fr(ps * ly))) + f[a + DECO_ATTACH.OFFSET_X]);
  out[1] = fr(fr(f[q + DECO_PARENT.Y] + fr(fr(ps * lx) + fr(pc * ly))) + f[a + DECO_ATTACH.OFFSET_Y]);
  // The facing mirrored by the parent's flip (sign sx · sy): a turn's sine, or a shear's two terms (skewX and the
  // marker's skewY, 3 − c); then a turn turned with the parent.
  const mirror = (sx < 0) !== (sy < 0);
  if (c > SKEW_C_MIN_F) {
    if (mirror) {
      c = fr(3 - c);
      s = -s;
    }
  } else {
    if (mirror) s = -s;
    const tc = c;
    c = fr(fr(pc * tc) - fr(ps * s));
    s = fr(fr(ps * tc) + fr(pc * s));
  }
  out[2] = c;
  out[3] = s;
  out[4] = f[q + DECO_PARENT.LIFT];
  out[5] = f[q + DECO_PARENT.FOOT];
  out[6] = sx;
  out[7] = sy;
  return out;
}

/**
 * DX-GPUDECO: a face code (DecorationComponent.faceOct, decorationStatics.js word 9 times FACE_CODE_SCALE) mirrored in x:
 * its normal's east and west swap (its octahedral u about FACE_OCT_MID), what a parent's flip in x does to its
 * decorations' faces where the shaders read them (weedDecoFaceMirror). 0 (no face) stays 0.
 * @param {number} code
 * @returns {number}
 */
export function decoFaceMirrorX(code) {
  if (code < 4096) return code;
  return (((2 * FACE_OCT_MID - (code >>> 12)) << 12) | (code & 4095)) >>> 0;
}

/**
 * GLSL: the facing of a copy row (its two texels' words as floats `p` = x, y, c, s and `w` = amp, rate, phase, flags bits)
 * at the clocks `clocks` (decoSwayClocks). decoSwayFacing in GLSL ES 3.
 */
export const DECO_SWAY_GLSL =
  '// E-203 (decorationGpuSway.js): a decoration\'s facing, its sway worked out from its copy row and the clocks.\n' +
  'vec2 weedDecoSway(vec4 p, uvec4 w, vec2 clocks) {\n' +
  `  uint mode = w.w & ${DECO_SWAY_MODE_MASK}u;\n` +
  `  if (mode == ${SWAY_OFF}u) return p.zw;\n` +
  `  float t = (w.w & ${DECO_SWAY_BASE_BIT}u) != 0u ? clocks.y : clocks.x;\n` +
  '  float amp = uintBitsToFloat(w.x);\n' +
  '  float rate = uintBitsToFloat(w.y);\n' +
  '  float ph = uintBitsToFloat(w.z);\n' +
  '  float d = 0.0;\n' +
  `  if (mode == ${SWAY_IMPULSE}u) {\n` +
  '    float a = (t - ph) * rate;\n' +
  `    d = a >= 0.0 && a < ${glFloat(PI)} ? sin(a) * amp : 0.0;\n` +
  '  } else {\n' +
  '    d = sin(t * rate + ph) * amp;\n' +
  '  }\n' +
  `  if (mode == ${SWAY_LOOP_SKEW}u) return vec2(${glFloat(SWAY_SKEW_C)}, d);\n` +
  `  vec2 r = abs(d) < ${glFloat(SMALL_ANGLE)} ? vec2(1.0, d) : vec2(cos(d), sin(d));\n` +
  '  return vec2(p.z * r.x - p.w * r.y, p.w * r.x + p.z * r.y);\n' +
  '}\n';

/** DECO_SWAY_GLSL in WGSL. */
export const DECO_SWAY_WGSL =
  '// E-203 (decorationGpuSway.js): a decoration\'s facing, its sway worked out from its copy row and the clocks.\n' +
  'fn weedDecoSway(p: vec4<f32>, w: vec4<u32>, clocks: vec2<f32>) -> vec2<f32> {\n' +
  `  let mode = w.w & ${DECO_SWAY_MODE_MASK}u;\n` +
  `  if (mode == ${SWAY_OFF}u) { return p.zw; }\n` +
  `  let t = select(clocks.x, clocks.y, (w.w & ${DECO_SWAY_BASE_BIT}u) != 0u);\n` +
  '  let amp = bitcast<f32>(w.x);\n' +
  '  let rate = bitcast<f32>(w.y);\n' +
  '  let ph = bitcast<f32>(w.z);\n' +
  '  var d = 0.0;\n' +
  `  if (mode == ${SWAY_IMPULSE}u) {\n` +
  '    let a = (t - ph) * rate;\n' +
  `    d = select(0.0, sin(a) * amp, a >= 0.0 && a < ${glFloat(PI)});\n` +
  '  } else {\n' +
  '    d = sin(t * rate + ph) * amp;\n' +
  '  }\n' +
  `  if (mode == ${SWAY_LOOP_SKEW}u) { return vec2<f32>(${glFloat(SWAY_SKEW_C)}, d); }\n` +
  `  let r = select(vec2<f32>(cos(d), sin(d)), vec2<f32>(1.0, d), abs(d) < ${glFloat(SMALL_ANGLE)});\n` +
  '  return vec2<f32>(p.z * r.x - p.w * r.y, p.w * r.x + p.z * r.y);\n' +
  '}\n';

/** The copy's width in RGBA32 texels on WebGL (decorationCopy.js DECO_COPY_TEX_WIDTH): 1 024 rows of two texels. */
const COPY_ROW_SLOTS = 1024;
const COPY_ROW_SHIFT = 10;
/** The same width in texels, and its log2 (an attach or parent texel's place in the texture). */
const COPY_ROW_TEXELS = COPY_ROW_SLOTS * (DECO_COPY_WORDS / 4);
const COPY_TEXEL_SHIFT = COPY_ROW_SHIFT + 1;
// The header's words as the shaders read them: the clocks, the fade and ATTACH_AT in its first texel, PARENTS_AT first
// in its second.
if (DECO_HEAD.CLOCK0 !== 0 || DECO_HEAD.CLOCK1 !== 1 || DECO_HEAD.FADE !== 2 || DECO_HEAD.ATTACH_AT !== 3 || DECO_HEAD.PARENTS_AT !== 4) {
  throw new Error('WeedJS: the decorations\' copy header moved: DECO_POSE_GLSL and DECO_POSE_WGSL read its words by lane');
}

/**
 * GLSL, for the programs that draw keyed frames by queue row (spriteIndexed.js spriteIndexedVertex): a decoration row's
 * place and facing from the copy (uDecoCopy, an RGBA32UI texture of DECO_COPY_TEX_WIDTH texels) at the header's clocks,
 * and the header's fade (weedDecoFade). `slot` is the decoration's pool slot (the row word's low 24 bits).
 * DX-GPUDECO: an attached row (DECO_ATTACHED) placed and turned from its parent's texels (the file's head says how), with
 * its parent's lift, the foot its depth foot code counts from (its parent's: onParent; a world row's own y), the
 * parent's scale, which the caller multiplies into the row's scale (1, 1 for a world row), and its place in its parent's
 * run (`run`: the attach texel's RUN word; 0 for a world row). weedDecoFaceMirror: a face code (a tile offset's U, code /
 * FACE_CODE_SCALE) mirrored in x, for a row whose parent is flipped in x.
 */
export const DECO_POSE_GLSL =
  "uniform highp usampler2D uDecoCopy; // E-203: the decorations' copy (decorationCopy.js), its header first\n" +
  DECO_SWAY_GLSL +
  'uvec4 weedDecoTexel(uint at) {\n' +
  `  return texelFetch(uDecoCopy, ivec2(int(at & ${COPY_ROW_TEXELS - 1}u), int(at >> ${COPY_TEXEL_SHIFT}u)), 0);\n` +
  '}\n' +
  'void weedDecoPose(uint slot, out vec2 xy, out vec2 rot, out float fade, out float lift, out float foot, out vec2 scale,\n' +
  '    out bool onParent, out uint run) {\n' +
  `  int s = int(slot) + ${DECO_COPY_HEAD};\n` +
  `  ivec2 t = ivec2((s & ${COPY_ROW_SLOTS - 1}) * 2, s >> ${COPY_ROW_SHIFT});\n` +
  '  vec4 p = uintBitsToFloat(texelFetch(uDecoCopy, t, 0));\n' +
  '  uvec4 w = texelFetch(uDecoCopy, t + ivec2(1, 0), 0);\n' +
  '  uvec4 h = texelFetch(uDecoCopy, ivec2(0, 0), 0);\n' +
  '  xy = p.xy;\n' +
  '  rot = weedDecoSway(p, w, uintBitsToFloat(h.xy));\n' +
  '  fade = uintBitsToFloat(h.z);\n' +
  '  lift = 0.0;\n' +
  '  foot = p.y;\n' +
  '  scale = vec2(1.0);\n' +
  '  onParent = false;\n' +
  '  run = 0u;\n' +
  `  if ((w.w & ${DECO_ATTACHED}u) != 0u) {\n` +
  '    // DX-GPUDECO: its attach texel (parent + 1, offset, run) and its parent\'s two (x, y, c, s | lift, foot, scale).\n' +
  '    uvec4 a = weedDecoTexel(h.w + slot);\n' +
  '    uint q = texelFetch(uDecoCopy, ivec2(1, 0), 0).x + (a.x - 1u) * 2u;\n' +
  '    vec4 q0 = uintBitsToFloat(weedDecoTexel(q));\n' +
  '    vec4 q1 = uintBitsToFloat(weedDecoTexel(q + 1u));\n' +
  `    vec2 pr = (w.w & ${DECO_INHERIT}u) != 0u ? q0.zw : vec2(1.0, 0.0);\n` +
  '    vec2 l = p.xy * q1.zw;\n' +
  '    xy = q0.xy + vec2(pr.x * l.x - pr.y * l.y, pr.y * l.x + pr.x * l.y) + uintBitsToFloat(a.yz);\n' +
  '    bool mirror = (q1.z < 0.0) != (q1.w < 0.0);\n' +
  `    if (rot.x > ${glFloat(SKEW_C_MIN)}) {\n` +
  '      if (mirror) rot = vec2(3.0 - rot.x, -rot.y);\n' +
  '    } else {\n' +
  '      if (mirror) rot.y = -rot.y;\n' +
  '      rot = vec2(pr.x * rot.x - pr.y * rot.y, pr.y * rot.x + pr.x * rot.y);\n' +
  '    }\n' +
  '    lift = q1.x;\n' +
  '    foot = q1.y;\n' +
  '    scale = q1.zw;\n' +
  '    onParent = true;\n' +
  '    run = a.w;\n' +
  '  }\n' +
  '}\n' +
  'float weedDecoFaceMirror(float off) {\n' +
  `  uint code = uint(off * ${FACE_CODE_SCALE}.0);\n` +
  '  if (code < 4096u) return off;\n' +
  `  return float(((${2 * FACE_OCT_MID}u - (code >> 12u)) << 12u) | (code & 4095u)) / ${FACE_CODE_SCALE}.0;\n` +
  '}\n' +
  // The packed tint (alpha << 24 | rgb) with its alpha faded by the zoom, as pre-render's emit faded it (alpha · fade).
  'uint weedDecoTint(uint bits, float fade) {\n' +
  '  if (fade >= 1.0) return bits;\n' +
  '  uint a = uint(clamp(float(bits >> 24u) * fade, 0.0, 255.0) + 0.5);\n' +
  '  return (a << 24u) | (bits & 0xffffffu);\n' +
  '}\n';

/** The group-2 binding of the copy in WGSL programs (past caster ways' CASTER_WAYS_BINDING). */
export const DECO_COPY_BINDING = 11;

/**
 * DECO_POSE_GLSL in WGSL: the copy a storage buffer of vec4<u32> at DECO_COPY_BINDING (a texel an element, the texture's
 * texel order). weedDecoPose returns a WeedDecoPose: xy, rot, fade, and DX-GPUDECO's lift, foot, scale, onParent and run.
 */
export const DECO_POSE_WGSL =
  '// E-203: the decorations\' copy (decorationCopy.js), its header first, two vec4<u32> a decoration.\n' +
  `@group(2) @binding(${DECO_COPY_BINDING}) var<storage, read> uDecoCopy: array<vec4<u32>>;\n` +
  DECO_SWAY_WGSL +
  'struct WeedDecoPose { xy: vec2<f32>, rot: vec2<f32>, fade: f32, lift: f32, foot: f32, scale: vec2<f32>, onParent: bool, run: u32 }\n' +
  'fn weedDecoPose(slot: u32) -> WeedDecoPose {\n' +
  `  let at = (slot + ${DECO_COPY_HEAD}u) * 2u;\n` +
  '  let p = bitcast<vec4<f32>>(uDecoCopy[at]);\n' +
  '  let w = uDecoCopy[at + 1u];\n' +
  '  let h = uDecoCopy[0];\n' +
  '  var d = WeedDecoPose(p.xy, weedDecoSway(p, w, bitcast<vec2<f32>>(h.xy)), bitcast<f32>(h.z), 0.0, p.y, vec2<f32>(1.0), false, 0u);\n' +
  `  if ((w.w & ${DECO_ATTACHED}u) != 0u) {\n` +
  '    // DX-GPUDECO: its attach texel (parent + 1, offset, run) and its parent\'s two (x, y, c, s | lift, foot, scale).\n' +
  '    let a = uDecoCopy[h.w + slot];\n' +
  '    let q = uDecoCopy[1].x + (a.x - 1u) * 2u;\n' +
  '    let q0 = bitcast<vec4<f32>>(uDecoCopy[q]);\n' +
  '    let q1 = bitcast<vec4<f32>>(uDecoCopy[q + 1u]);\n' +
  `    let pr = select(vec2<f32>(1.0, 0.0), q0.zw, (w.w & ${DECO_INHERIT}u) != 0u);\n` +
  '    let l = p.xy * q1.zw;\n' +
  '    d.xy = q0.xy + vec2<f32>(pr.x * l.x - pr.y * l.y, pr.y * l.x + pr.x * l.y) + bitcast<vec2<f32>>(a.yz);\n' +
  '    let mirror = (q1.z < 0.0) != (q1.w < 0.0);\n' +
  '    var r = d.rot;\n' +
  `    if (r.x > ${glFloat(SKEW_C_MIN)}) {\n` +
  '      if (mirror) { r = vec2<f32>(3.0 - r.x, -r.y); }\n' +
  '    } else {\n' +
  '      if (mirror) { r.y = -r.y; }\n' +
  '      r = vec2<f32>(pr.x * r.x - pr.y * r.y, pr.y * r.x + pr.x * r.y);\n' +
  '    }\n' +
  '    d.rot = r;\n' +
  '    d.lift = q1.x;\n' +
  '    d.foot = q1.y;\n' +
  '    d.scale = q1.zw;\n' +
  '    d.onParent = true;\n' +
  '    d.run = a.w;\n' +
  '  }\n' +
  '  return d;\n' +
  '}\n' +
  'fn weedDecoFaceMirror(off: f32) -> f32 {\n' +
  `  let code = u32(off * ${FACE_CODE_SCALE}.0);\n` +
  '  if (code < 4096u) { return off; }\n' +
  `  return f32(((${2 * FACE_OCT_MID}u - (code >> 12u)) << 12u) | (code & 4095u)) / ${FACE_CODE_SCALE}.0;\n` +
  '}\n' +
  'fn weedDecoTint(bits: u32, fade: f32) -> u32 {\n' +
  '  if (fade >= 1.0) { return bits; }\n' +
  '  let a = u32(clamp(f32(bits >> 24u) * fade, 0.0, 255.0) + 0.5);\n' +
  '  return (a << 24u) | (bits & 0xffffffu);\n' +
  '}\n';
