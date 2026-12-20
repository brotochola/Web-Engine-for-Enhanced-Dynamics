// E-203: the sway worked out on the GPU (src/render/decorationGpuSway.js). Its JS form, which mirrors the shaders float
// for float but for the sine, gives the facing the misc worker's sway gave (a loop sin(t · 0.002 · f + slot · 0.1) ·
// amp, an impulse the half sine from its start), composed the same way, within float steps; and it keeps doing so after
// hours of play, through its clock bases, where one float clock would step by hundredths of a radian. The GLSL and WGSL
// forms give its facing on the CPU (tests/bench/decoSwayParity.mjs runs them on a GPU against this form).
// DX-GPUDECO: weedDecoPose's attached branch reads the header's regions, the attach texel and the parent's two texels,
// and every program that draws decoration rows (colour, pixel depth, G-buffer, opaque; WebGL and WebGPU) takes its
// parent's scale into the row's, mirrors its face under a flip, and stands its depth and sort foot on its parent's foot
// (decorationAttachedPose.test.js holds the JS form, decoAttachedPose, to the CPU's numbers).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DECO_ATTACH, DECO_ATTACHED, DECO_COPY, DECO_COPY_HEAD, DECO_COPY_WORDS, DECO_HEAD, DECO_INHERIT, DECO_POSE_GLSL, DECO_POSE_WGSL,
  DECO_ROW_MARK, DECO_SWAY_BASE_BIT, DECO_SWAY_GLSL, DECO_SWAY_REBASE_MS, DECO_SWAY_WGSL, decoAttachedPose, decoFaceMirrorX,
  decoSwayAngle, decoSwayClocks, decoSwayFacing, decoSwayPhase, decoSwayRate,
} from '../../src/render/decorationGpuSway.js';
import { DECO_COPY_TEX_WIDTH } from '../../src/render/decorationCopy.js';
import { FACE_CODE_SCALE, FACE_OCT_MID, faceMapVertex, faceMapWgsl } from '../../src/render/faceMap.js';
import { MAPS_HEIGHTS } from '../../src/render/mapsTable.js';
import { opaqueKeyedDepthWgsl, opaqueRowVertex, opaqueSlotsVertexWgsl } from '../../src/render/opaquePass.js';
import { gbufDepthVertex, gbufDepthWgsl, pixelDepthVertex, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { spriteIndexedVertex, spriteIndexedWgsl, spriteRowsWgsl } from '../../src/render/spriteIndexed.js';
import { SWAY_IMPULSE, SWAY_LOOP, SWAY_LOOP_SKEW, SWAY_OFF, SWAY_SKEW_C } from '../../src/util/decorationSway.js';
import { glslAsWgsl } from '../helpers/glslAsWgsl.mjs';
import { MATRICES, frameTable, mapsTable, staticsRow, wgslCall } from '../helpers/spriteRun.mjs';
import { runWgsl, wgslEntry, wgslResources, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

/**
 * The misc worker's facing for a decoration at sim time `now` (ms, double), its impulse from `start`, in double, at
 * `rate` radians a ms (its 0.002 · frequency, as the row holds it: a float, 1e-7 off, which over hours moves the phase).
 */
function cpuFacing(slot, mode, amp, rate, c, s, now, start) {
  let d = 0;
  if (mode === SWAY_LOOP || mode === SWAY_LOOP_SKEW) d = Math.sin(now * rate + slot * 0.1) * amp;
  else if (mode === SWAY_IMPULSE) {
    const p = (now - start) * rate;
    d = p >= 0 && p < Math.PI ? Math.sin(p) * amp : 0;
  }
  if (mode === SWAY_LOOP_SKEW) return [SWAY_SKEW_C, d];
  if (d === 0) return [c, s];
  const ad = Math.abs(d);
  const dc = ad < 0.08 ? 1 : Math.cos(d);
  const ds = ad < 0.08 ? d : Math.sin(d);
  return [c * dc - s * ds, s * dc + c * ds];
}

/** A copy row for these numbers on clock base `base` (number `which`, 0 or 1). */
function row(slot, mode, amp, freq, c, s, start, base, which) {
  const u = new Uint32Array(DECO_COPY_WORDS);
  const f = new Float32Array(u.buffer);
  const rate = decoSwayRate(freq);
  f[DECO_COPY.C] = c;
  f[DECO_COPY.S] = s;
  f[DECO_COPY.AMP] = amp;
  f[DECO_COPY.RATE] = rate;
  f[DECO_COPY.PHASE] = mode === SWAY_IMPULSE ? start - base : decoSwayPhase(slot, rate, base);
  u[DECO_COPY.FLAGS] = mode | (which ? DECO_SWAY_BASE_BIT : 0);
  return { u, f };
}

function rng(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('the GPU sway gives the misc worker\'s facing, every mode, within float steps', () => {
  const r = rng(0x203);
  const out = [0, 0];
  const clocks = new Float32Array(2);
  let worst = 0;
  for (let k = 0; k < 20000; k++) {
    const slot = (r() * 1e6) | 0;
    const mode = [SWAY_OFF, SWAY_LOOP, SWAY_IMPULSE, SWAY_LOOP_SKEW][k & 3];
    const amp = Math.fround(0.01 + r() * 0.3);
    const freq = Math.fround(0.5 + r() * 3);
    const a = r() * 2 * Math.PI;
    const c = Math.fround(Math.cos(a));
    const s = Math.fround(Math.sin(a));
    // Within a rebase period of its base (the copy writes rows again past it), the base a whole ms of the clock.
    const base = Math.floor(r() * 4e7);
    const now = base + r() * DECO_SWAY_REBASE_MS;
    const start = Math.floor(now - r() * 3000);
    const which = k & 4 ? 1 : 0;
    const { u, f } = row(slot, mode, amp, freq, c, s, start, base, which);
    decoSwayClocks(now, which ? -1e9 : base, which ? base : -1e9, clocks);
    decoSwayFacing(f, u, 0, clocks[0], clocks[1], out);
    const want = cpuFacing(slot, mode, amp, decoSwayRate(freq), c, s, now, start);
    const err = Math.max(Math.abs(out[0] - want[0]), Math.abs(out[1] - want[1]));
    if (err > worst) worst = err;
    assert.ok(err < 2e-4, `mode ${mode} slot ${slot} at ${now}: ${out} against ${want}`);
  }
  assert.ok(worst > 0, 'the float forms are not the double ones');
});

test('hours in, the bases keep the sway as smooth as at the start; one float clock would not', () => {
  const slot = 123457;
  const amp = 0.05;
  const freq = Math.fround(2.7);
  const rate = decoSwayRate(freq);
  const clocks = new Float32Array(2);
  for (const hours of [0.01, 1, 10, 100]) {
    const now0 = hours * 3600e3;
    const base = Math.floor(now0 / DECO_SWAY_REBASE_MS) * DECO_SWAY_REBASE_MS;
    const phase = decoSwayPhase(slot, rate, base);
    let worst = 0;
    let worstOne = 0;
    for (let k = 0; k < 600; k++) {
      const now = now0 + k * 16.667;
      decoSwayClocks(now, base, base, clocks);
      const got = decoSwayAngle(amp, rate, phase, SWAY_LOOP, clocks[0]);
      const want = Math.sin(now * rate + slot * 0.1) * amp;
      worst = Math.max(worst, Math.abs(got - want));
      // One float clock from the start: the angle's float steps grow with the hours.
      const one = Math.fround(Math.sin(Math.fround(Math.fround(Math.fround(now) * rate) + Math.fround(slot * 0.1))) * amp);
      worstOne = Math.max(worstOne, Math.abs(one - want));
    }
    assert.ok(worst < 2e-5, `${hours} h: ${worst}`);
    if (hours >= 10) assert.ok(worstOne > 20 * worst, `${hours} h: one clock ${worstOne}, bases ${worst}`);
  }
});

test('an impulse is the half sine from its start, then nothing; before its start nothing', () => {
  const freq = Math.fround(1.5);
  const { u, f } = row(7, SWAY_IMPULSE, Math.fround(0.2), freq, 1, 0, 5000, 4096, 0);
  const out = [0, 0];
  const end = 5000 + Math.PI / decoSwayRate(freq);
  for (const [now, moved] of [[4990, false], [5000, false], [5100, true], [end - 5, true], [end + 5, false], [9e5, false]]) {
    decoSwayFacing(f, u, 0, Math.fround(now - 4096), 0, out);
    assert.equal(out[1] !== 0, moved, `at ${now}: ${out}`);
  }
});

// N-699: the forms run on the CPU (tests/helpers/wgslRun.mjs; the GLSL through glslAsWgsl.mjs) for rows of every mode,
// on either clock base, with a sway past the small angle and an impulse before, inside and after its half sine.
const SWAY_ROWS = [
  // [mode, amp, freq, c, s, start (an impulse's, sim ms), which base]
  [SWAY_OFF, 0.2, 1, 0.6, 0.8, 0, 0],
  [SWAY_LOOP, 0.03, 1.7, 1, 0, 0, 0],
  [SWAY_LOOP, 0.3, 2.3, 0.8, -0.6, 0, 0],
  [SWAY_LOOP, 0.3, 0.9, 0.28, 0.96, 0, 1],
  [SWAY_LOOP_SKEW, 0.2, 1.3, 1, 0, 0, 1],
  [SWAY_IMPULSE, 0.25, 1, 1, 0, 59000, 0], // 2 radians in: past π / 2, before π
  [SWAY_IMPULSE, 0.25, 1, 0.6, 0.8, 58300, 1], // past π: nothing
  [SWAY_IMPULSE, 0.25, 1, 1, 0, 60100, 1], // not started
];
const SWAY_NOW = 60000;
const SWAY_BASES = [1000, 50000];

/** Each row of SWAY_ROWS as the shaders take it (p, w) and the clocks, with decoSwayFacing's facing. */
function swayCases() {
  const clocks = decoSwayClocks(SWAY_NOW, SWAY_BASES[0], SWAY_BASES[1], new Float32Array(2));
  return SWAY_ROWS.map(([mode, amp, freq, c, s, start, which], i) => {
    const { u, f } = row(7 + i, mode, Math.fround(amp), Math.fround(freq), Math.fround(c), Math.fround(s), start, SWAY_BASES[which], which);
    return {
      what: `row ${i} (mode ${mode}, base ${which})`,
      args: { p: Array.from(f.subarray(0, 4)), w: { u32: Array.from(u.subarray(4, 8)) }, clocks: Array.from(clocks) },
      want: Array.from(decoSwayFacing(f, u, 0, clocks[0], clocks[1], [0, 0])),
    };
  });
}

const near = (got, want, what, eps = 2e-6) => {
  for (let i = 0; i < want.length; i++) assert.ok(Math.abs(got[i] - want[i]) <= eps, `${what}: ${got} against ${want}`);
};

test('the GLSL and WGSL forms give decoSwayFacing\'s facing, every mode, on either base', () => {
  const glsl = glslAsWgsl(DECO_SWAY_GLSL, { functions: ['weedDecoSway'] });
  for (const { what, args, want } of swayCases()) {
    near(wgslCall(DECO_SWAY_WGSL, 'weedDecoSway(p, w, clocks)', args, { returns: 'vec2<f32>' }), want, `WGSL, ${what}`);
    near(wgslCall(glsl, 'weedDecoSway(p, w, clocks)', args, { returns: 'vec2<f32>' }), want, `GLSL, ${what}`);
  }
});

/** The copy's attach and parents regions here (texels): past 1 024, on the GLSL texture's first row of 2 048. */
const ATTACH_AT = 1500;
const PARENTS_AT = 1800;

/**
 * A copy (decorationCopy.js: the header, two texels a decoration, the attach and parents regions) of `decos` (slot by slot:
 * x, y, c, s, amp, freq, mode, which, flags, parent (an index of `parents`, or none), off) and `parents` (x, y, c, s, lift,
 * foot, sx, sy), at the clocks of SWAY_NOW and `fade`.
 */
function copyOf(decos, parents, fade = 1) {
  const u = new Uint32Array(DECO_COPY_TEX_WIDTH * 4);
  const f = new Float32Array(u.buffer);
  const clocks = decoSwayClocks(SWAY_NOW, SWAY_BASES[0], SWAY_BASES[1], new Float32Array(2));
  f[DECO_HEAD.CLOCK0] = clocks[0];
  f[DECO_HEAD.CLOCK1] = clocks[1];
  f[DECO_HEAD.FADE] = fade;
  u[DECO_HEAD.ATTACH_AT] = ATTACH_AT;
  u[DECO_HEAD.PARENTS_AT] = PARENTS_AT;
  decos.forEach((d, slot) => {
    const { u: ru, f: rf } = row(slot, d.mode ?? SWAY_OFF, Math.fround(d.amp ?? 0), Math.fround(d.freq ?? 1), d.c ?? 1, d.s ?? 0, 0, SWAY_BASES[d.which ?? 0], d.which ?? 0);
    rf[DECO_COPY.X] = d.x;
    rf[DECO_COPY.Y] = d.y;
    ru[DECO_COPY.FLAGS] |= d.flags ?? 0;
    u.set(ru, (slot + DECO_COPY_HEAD) * DECO_COPY_WORDS);
    if (d.parent === undefined) return;
    const a = (ATTACH_AT + slot) * 4;
    u[a + DECO_ATTACH.PARENT] = d.parent + 1;
    f[a + DECO_ATTACH.OFFSET_X] = d.off[0];
    f[a + DECO_ATTACH.OFFSET_Y] = d.off[1];
  });
  parents.forEach((p, i) => f.set(p, (PARENTS_AT + i * 2) * 4));
  return { u, f, clocks };
}

const turn = (a) => [Math.cos(a), Math.sin(a)];
/** Parents: turned and scaled; flipped in x; flipped in y. Each x, y, c, s, lift, foot, scaleX, scaleY. */
const PARENTS = [
  [300, 200, ...turn(0.4), 7, 215, 1.5, 0.8],
  [-50, 90, ...turn(-1.1), 4, 100, -1.2, 1],
  [10, 20, 0.6, 0.8, 3, 31, 1, -2],
];
/** A world row; attached ones turned with their parent or not, swayed or not, turns and shear markers, each parent. */
const DECOS = [
  { x: 40, y: 60, mode: SWAY_LOOP, amp: 0.3, freq: 1.3 },
  { x: 12, y: -30, c: Math.cos(0.2), s: Math.sin(0.2), flags: DECO_ATTACHED | DECO_INHERIT, parent: 0, off: [2, 3] },
  { x: 5, y: 8, mode: SWAY_LOOP, amp: 0.3, freq: 2.1, which: 1, flags: DECO_ATTACHED, parent: 1, off: [-4, 1] },
  { x: 0, y: -10, c: 1.7, s: 0.25, flags: DECO_ATTACHED | DECO_INHERIT, parent: 1, off: [0, 0] },
  { x: 7, y: 7, c: Math.cos(0.5), s: Math.sin(0.5), flags: DECO_ATTACHED | DECO_INHERIT, parent: 2, off: [1, -1] },
  { x: -6, y: 4, c: 1.7, s: -0.3, flags: DECO_ATTACHED | DECO_INHERIT, parent: 0, off: [0, 2] },
];

test('DX-GPUDECO: weedDecoPose places a row as decoAttachedPose does, in GLSL and WGSL', () => {
  // The header's region words are texel 0's w and texel 1's x.
  assert.deepEqual([DECO_HEAD.ATTACH_AT, DECO_HEAD.PARENTS_AT], [3, 4]);
  const { u, f, clocks } = copyOf(DECOS, PARENTS, 0.6);
  const glsl = glslAsWgsl(DECO_POSE_GLSL, {
    functions: ['weedDecoSway', 'weedDecoTexel', 'weedDecoPose'],
    given: '@group(0) @binding(0) var uDecoCopy: texture_2d<u32>;\n', returns: { texelFetch: 'uvec4' },
  });
  const wgslRes = { resources: { uDecoCopy: u } };
  const glslRes = { resources: { uDecoCopy: wgslTexture(DECO_COPY_TEX_WIDTH, 1, u) } };
  for (let slot = 0; slot < DECOS.length; slot++) {
    const want = Array.from(decoAttachedPose(u, f, slot, clocks, new Float64Array(8)));
    const args = { slot: { u32: slot } };
    const pre = { prelude: 'let d = weedDecoPose(slot);' };
    near([
      ...wgslCall(DECO_POSE_WGSL, 'vec4<f32>(d.xy, d.rot)', args, { ...pre, ...wgslRes }),
      ...wgslCall(DECO_POSE_WGSL, 'vec4<f32>(d.lift, d.foot, d.scale)', args, { ...pre, ...wgslRes }),
    ], want, `WGSL, slot ${slot}`, 1e-4);
    assert.deepEqual(wgslCall(DECO_POSE_WGSL, 'vec2<f32>(d.fade, select(0.0, 1.0, d.onParent))', args, { ...pre, ...wgslRes, returns: 'vec2<f32>' }),
      [Math.fround(0.6), slot === 0 ? 0 : 1], `WGSL, slot ${slot}: the fade, on a parent`);
    const gl = { prelude: 'weedDecoPose(slot);', ...glslRes };
    near([
      ...wgslCall(glsl, 'vec4<f32>(weedDecoPose_xy, weedDecoPose_rot)', args, gl),
      ...wgslCall(glsl, 'vec4<f32>(weedDecoPose_lift, weedDecoPose_foot, weedDecoPose_scale)', args, gl),
    ], want, `GLSL, slot ${slot}`, 1e-4);
    assert.deepEqual(wgslCall(glsl, 'vec2<f32>(weedDecoPose_fade, select(0.0, 1.0, weedDecoPose_onParent))', args, { ...gl, returns: 'vec2<f32>' }),
      [Math.fround(0.6), slot === 0 ? 0 : 1], `GLSL, slot ${slot}: the fade, on a parent`);
  }
});

test('DX-GPUDECO: weedDecoFaceMirror is decoFaceMirrorX, and weedDecoTint fades the alpha, in GLSL and WGSL', () => {
  const glsl = glslAsWgsl(DECO_POSE_GLSL, { functions: ['weedDecoFaceMirror', 'weedDecoTint'] });
  for (const code of [0, 1000, 4095, (FACE_OCT_MID << 12) | 5, (100 << 12) | 77, (4000 << 12) | 4095, (1 << 12)]) {
    const want = decoFaceMirrorX(code) / FACE_CODE_SCALE;
    for (const [form, src] of [['WGSL', DECO_POSE_WGSL], ['GLSL', glsl]]) {
      assert.equal(wgslCall(src, 'weedDecoFaceMirror(off)', { off: code / FACE_CODE_SCALE }, { returns: 'f32' }), want, `${form}: code ${code}`);
    }
  }
  for (const [bits, fade] of [[0x80123456, 1], [0xff00ff00, 0.5], [0x40abcdef, 0.3], [0xffffffff, 0], [0x10000001, 1.5]]) {
    const a = fade >= 1 ? bits >>> 24 : Math.floor(Math.min(255, Math.max(0, Math.fround((bits >>> 24) * Math.fround(fade)))) + 0.5);
    const want = ((a << 24) | (bits & 0xffffff)) >>> 0;
    for (const [form, src] of [['WGSL', DECO_POSE_WGSL], ['GLSL', glsl]]) {
      assert.equal(wgslCall(src, 'weedDecoTint(bits, fade)', { bits: { u32: bits }, fade }, { returns: 'u32' }), want, `${form}: ${bits.toString(16)} at ${fade}`);
    }
  }
});

/** Every program that draws decoration rows by queue row, as instancedSpriteBatch.js makes them. */
function rowPrograms() {
  const vert = readEngineShader('instancedSprite.vert.glsl');
  const wgsl = readEngineShader('instancedSprite.wgsl');
  const pb = { poseBlock: 4096 };
  const depth = { gbuf: false, faces: true, cull: 'flat' };
  const gbufDepth = { faces: true, split: 0 };
  const colourDepthGl = pixelDepthVertex(spriteIndexedVertex(vert, pb), depth);
  return {
    gl: {
      colour: spriteIndexedVertex(vert, pb),
      colourDepth: colourDepthGl,
      opaque: opaqueRowVertex(colourDepthGl, false),
      gbuf: spriteIndexedVertex(gbufDepthVertex(faceMapVertex(vert, { gbuf: true }), gbufDepth), pb),
      faceMap: spriteIndexedVertex(faceMapVertex(vert, { gbuf: true }), pb),
    },
    gpu: {
      colour: spriteRowsWgsl(spriteIndexedWgsl(wgsl), 4096),
      colourDepth: spriteRowsWgsl(pixelDepthWgsl(spriteIndexedWgsl(wgsl), depth), 4096),
      // The batch's opaque pass over a keyed frame (instancedSpriteBatch.js opaqueKeyed: a batch without pixel depth).
      opaque: opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(spriteIndexedWgsl(wgsl), true), pb),
      gbuf: spriteRowsWgsl(gbufDepthWgsl(spriteIndexedWgsl(faceMapWgsl(wgsl, { gbuf: true })), gbufDepth), 4096),
      faceMap: spriteRowsWgsl(spriteIndexedWgsl(faceMapWgsl(wgsl, { gbuf: true })), 4096),
    },
  };
}

/** The uniforms the runs give, each where the program's uniform struct has it. */
const ROW_UNIFORMS = { uTileWorld: [0, 0, 1, 0], uFaceSpace: [0.5, 1.25, 0, 0], uDepth: [0.01, 1, 0, 1], uOpDepth: 0.001 };

/**
 * A by-row program's mainVert for decoration slot `slot` (a by-row instance's word DECO_ROW_MARK | slot) over statics row
 * `key` of `statics` (staticsRow's), the copy `u`, a 10 x 20 frame whose maps have heights, the corner `quad`; `gbufZ` the
 * G-buffer's foot word (below -1e29: none). The opaque pass's program takes the row's word and key from its streams.
 */
function decoRowRun(source, { slot, key, statics, u, quad = [1, 1], gbufZ = -1e30 }) {
  const declared = wgslResources(source);
  const inputs = wgslEntry(source, 'mainVert').inputs;
  const struct = wgslStruct(source, declared.uniforms.type);
  const uniforms = Object.fromEntries(Object.entries(ROW_UNIFORMS).filter(([name]) => name in struct));
  const all = {
    ...MATRICES, uniforms, uTexLut: frameTable(10, 20), uMapsLut: mapsTable(MAPS_HEIGHTS), uStatics: new Uint32Array(statics), uDecoCopy: u,
    uOpPoses: new Uint32Array([(DECO_ROW_MARK | slot) >>> 0]), uOpSlots: new Float32Array([key]),
  };
  const given = { aQuad: quad, aInstRow: (DECO_ROW_MARK | slot) >>> 0, aInstSlot: key, aInstPainter: 0, weedInstance: 0, aInstGbuf: [0, 0, gbufZ] };
  const pick = (values, names) => Object.fromEntries(Object.entries(values).filter(([name]) => name in names));
  return runWgsl(source, 'mainVert', pick(given, inputs), pick(all, declared)).out;
}

// DX-GPUDECO: an attached decoration draws as a world decoration drawn at its parent's pose would: its place and facing
// (decoAttachedPose), its scale times its parent's (a flip negative), its face mirrored under a flip in x, raised by its
// parent's lift; its depth and sort feet on its parent's foot.
test('DX-GPUDECO: every program drawing decoration rows takes the parent\'s scale, lift, face flip and foot', () => {
  const { gl, gpu } = rowPrograms();
  const parent = PARENTS[1]; // flipped in x, lifted
  const attached = { x: 9, y: -14, c: Math.cos(0.3), s: Math.sin(0.3), flags: DECO_ATTACHED | DECO_INHERIT, parent: 0, off: [3, -2] };
  const alone = copyOf([attached], [parent]);
  const pose = decoAttachedPose(alone.u, alone.f, 0, alone.clocks, new Float32Array(8));
  // Slot 1: a world row where slot 0 is drawn.
  const { u } = copyOf([attached, { x: pose[0], y: pose[1], c: pose[2], s: pose[3] }], [parent], 0.5);
  const own = { aInstScale: [0.8, 1.1], aInstAnchor: [0.5, 1], tint: 0xc0336699 };
  const face = (5 << 12) | 3000; // a face code (FACE_CODE_SCALE), turned east: its mirror is far from it
  const footCode = 8388608 + 5 * 256; // a depth and sort foot code: 5 px under the foot
  const statics = [
    ...staticsRow({ ...own, aInstTileOff: [face / FACE_CODE_SCALE, 0] }),
    ...staticsRow({ ...own, aInstScale: [0.8 * parent[6], 1.1 * parent[7]], aInstTileOff: [decoFaceMirrorX(face) / FACE_CODE_SCALE, 0] }),
    ...staticsRow({ ...own, aInstTileOff: [0, footCode / FACE_CODE_SCALE] }),
  ];
  const lift = parent[4];
  assert.notEqual(parent[5], pose[1], 'the parent\'s foot is not the row\'s y');
  for (const [name, src] of Object.entries(gpu)) {
    for (const quad of [[0, 0], [1, 0.5]]) {
      const drawn = decoRowRun(src, { slot: 0, key: 0, statics, u, quad });
      const asWorld = decoRowRun(src, { slot: 1, key: 1, statics, u, quad });
      // The world row's corner, worked out here: the frame's point, anchored, scaled, turned, at its place.
      const l = [(quad[0] * 10 - 5) * 0.8 * parent[6], (quad[1] * 20 - 20) * 1.1 * parent[7]];
      const corner = [pose[0] + pose[2] * l[0] - pose[3] * l[1], pose[1] + pose[3] * l[0] + pose[2] * l[1]];
      near(asWorld.position.slice(0, 2), corner, `${name}: the world row's corner ${quad}`, 1e-3);
      near(drawn.position.slice(0, 2), [corner[0], corner[1] - lift], `${name}: the attached row's corner ${quad}, raised by the lift`, 1e-3);
      for (const [out, value] of Object.entries(asWorld)) {
        if (out === 'position' || out === 'vRenderLift') continue;
        near([drawn[out]].flat(), [value].flat(), `${name}: ${out} at ${quad}`, 1e-4);
      }
      if (drawn.vRenderLift) near([drawn.vRenderLift[1]], [lift / ROW_UNIFORMS.uFaceSpace[0]], `${name}: the lift`, 1e-4);
      // The tint's alpha faded by the header's fade (0xc0 · 0.5).
      near([drawn.vColor[3]], [96 / 255], `${name}: the faded tint`, 1e-6);
    }
    // The feet: an attached row's on its parent's foot, a world row's on its own y; 5 px under it.
    for (const [slot, foot] of [[0, parent[5] + 5], [1, pose[1] + 5]]) {
      const out = decoRowRun(src, { slot, key: 2, statics, u });
      if (out.vDepthFoot) near([out.vDepthFoot[0]], [foot * ROW_UNIFORMS.uDepth[0]], `${name}: the depth foot of slot ${slot}`, 1e-4);
      if (out.vGbufPainter) near([out.vGbufPainter[1]], [foot / ROW_UNIFORMS.uFaceSpace[1]], `${name}: the depth foot of slot ${slot}`, 1e-3);
      if (out.vFootY !== undefined) near([out.vFootY], [foot], `${name}: the sort foot of slot ${slot}`, 1e-3);
    }
  }
  // N-699: kept pins: the WebGL programs' lines (a GLSL main does not run on the CPU; their WGSL twins run above).
  for (const [name, src] of Object.entries(gl)) {
    // N-699: kept pin: the pose with the parent's lift, foot and scale.
    assert.ok(src.includes('weedDecoPose(uint(weedPr), aInstXY, aInstRotCS, weedDecoFade, weedLift, weedDecoFootY, weedDecoScale, weedDecoOnParent);'), name);
    // N-699: kept pin: the parent's scale on the row's.
    assert.ok(src.includes('aInstScale = uintBitsToFloat(weedS0.xy) * weedDecoScale;'), `${name}: the parent's scale`);
    // N-699: kept pin: the face mirrored after it is read.
    assert.ok(src.includes('  aInstTileOff = uintBitsToFloat(weedS2.yz);\n  if (weedDecoScale.x < 0.0) aInstTileOff.x = weedDecoFaceMirror(aInstTileOff.x);\n'),
      `${name}: the face mirrored`);
  }
  for (const name of ['colourDepth', 'opaque', 'gbuf']) {
    // N-699: kept pin: the depth foot on the parent's.
    assert.ok(gl[name].includes('depthFootY = (weedDecoOnParent ? weedDecoFootY : depthFootY) + (float(dfFoot) - '), `${name}: the depth foot`);
  }
  for (const name of ['gbuf', 'faceMap']) {
    // N-699: kept pin: the sort foot on the parent's.
    assert.ok(gl[name].includes('vFootY = (weedDecoOnParent ? weedDecoFootY : aInstXY.y) + (float(sortFoot) - '), `${name}: the sort foot`);
  }
});
