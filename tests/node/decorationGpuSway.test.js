// E-203: the sway worked out on the GPU (src/render/decorationGpuSway.js). Its JS form, which mirrors the shaders float
// for float but for the sine, gives the facing the particle worker's sway gave (a loop sin(t · 0.002 · f + slot · 0.1) ·
// amp, an impulse the half sine from its start), composed the same way, within float steps; and it keeps doing so after
// hours of play, through its clock bases, where one float clock would step by hundredths of a radian. The GLSL and WGSL
// forms say the same operations (tests/bench/decoSwayParity.mjs runs them on a GPU against this form).
// DX-GPUDECO: weedDecoPose's attached branch reads the header's regions, the attach texel and the parent's two texels,
// and every program that draws decoration rows (colour, pixel depth, G-buffer, opaque; WebGL and WebGPU) takes its
// parent's scale into the row's, mirrors its face under a flip, and stands its depth and sort foot on its parent's foot
// (decorationAttachedPose.test.js holds the JS form, decoAttachedPose, to the CPU's numbers).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DECO_ATTACHED, DECO_COPY, DECO_COPY_WORDS, DECO_HEAD, DECO_INHERIT, DECO_POSE_GLSL, DECO_POSE_WGSL, DECO_SWAY_BASE_BIT,
  DECO_SWAY_GLSL, DECO_SWAY_REBASE_MS, DECO_SWAY_WGSL, decoSwayAngle, decoSwayClocks, decoSwayFacing, decoSwayPhase,
  decoSwayRate,
} from '../../src/render/decorationGpuSway.js';
import { DECO_COPY_TEX_WIDTH } from '../../src/render/decorationCopy.js';
import { FACE_OCT_MID, faceMapVertex, faceMapWgsl } from '../../src/render/faceMap.js';
import { opaqueKeyedDepthWgsl, opaqueRowVertex, opaqueSlotsVertexWgsl } from '../../src/render/opaquePass.js';
import { gbufDepthVertex, gbufDepthWgsl, pixelDepthVertex, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { spriteIndexedVertex, spriteIndexedWgsl, spriteRowsWgsl } from '../../src/render/spriteIndexed.js';
import { SKEW_C_MIN, SWAY_IMPULSE, SWAY_LOOP, SWAY_LOOP_SKEW, SWAY_OFF, SWAY_SKEW_C } from '../../src/util/decorationSway.js';
import { readEngineShader } from './engineShaderSources.mjs';

/**
 * The particle worker's facing for a decoration at sim time `now` (ms, double), its impulse from `start`, in double, at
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

test('the GPU sway gives the particle worker\'s facing, every mode, within float steps', () => {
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

test('the GLSL and WGSL forms read the same words and constants', () => {
  for (const src of [DECO_SWAY_GLSL, DECO_SWAY_WGSL]) {
    assert.match(src, /weedDecoSway/);
    assert.ok(src.includes(`& ${DECO_SWAY_BASE_BIT}u`), 'the base bit');
    assert.ok(src.includes('1.5'), 'the shear marker');
    assert.ok(src.includes('0.08'), 'the small angle');
    assert.ok(src.includes('3.14159'), 'the impulse end');
  }
});

test('DX-GPUDECO: weedDecoPose reads an attached row\'s attach texel and its parent\'s two, in GLSL and WGSL', () => {
  // The header's region words are texel 0's w and texel 1's x; the texture is DECO_COPY_TEX_WIDTH texels wide.
  assert.deepEqual([DECO_HEAD.ATTACH_AT, DECO_HEAD.PARENTS_AT], [3, 4]);
  assert.ok(DECO_POSE_GLSL.includes(`at & ${DECO_COPY_TEX_WIDTH - 1}u`) && DECO_POSE_GLSL.includes(`at >> ${Math.log2(DECO_COPY_TEX_WIDTH)}u`));
  assert.ok(DECO_POSE_GLSL.includes('weedDecoTexel(h.w + slot)') && DECO_POSE_GLSL.includes('texelFetch(uDecoCopy, ivec2(1, 0), 0).x'));
  assert.ok(DECO_POSE_WGSL.includes('uDecoCopy[h.w + slot]') && DECO_POSE_WGSL.includes('uDecoCopy[1].x'));
  for (const src of [DECO_POSE_GLSL, DECO_POSE_WGSL]) {
    assert.ok(src.includes(`& ${DECO_ATTACHED}u) != 0u`), 'the attached bit');
    assert.ok(src.includes(`& ${DECO_INHERIT}u) != 0u`), 'the inherit bit');
    assert.ok(src.includes('(a.x - 1u) * 2u'), 'parent + 1, two texels a parent');
    assert.ok(src.includes('p.xy * q1.zw'), 'the local place scaled with the parent');
    assert.ok(src.includes('(q1.z < 0.0) != (q1.w < 0.0)'), 'a flip: the scale\'s signs differ');
    assert.ok(src.includes(`> ${SKEW_C_MIN}`), 'a shear marker is not turned');
    assert.ok(src.includes('3.0 - r'), 'a shear marker mirrored');
    assert.ok(src.includes(`${2 * FACE_OCT_MID}u - (code >> 12u)`), 'a face mirrored about FACE_OCT_MID');
    assert.ok(src.includes('code < 4096u'), 'no face stays none');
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
  const colourDepthGpu = spriteRowsWgsl(pixelDepthWgsl(spriteIndexedWgsl(wgsl), depth), 4096);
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
      colourDepth: colourDepthGpu,
      opaque: opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(pixelDepthWgsl(spriteIndexedWgsl(wgsl), depth), true), pb),
      gbuf: spriteRowsWgsl(gbufDepthWgsl(spriteIndexedWgsl(faceMapWgsl(wgsl, { gbuf: true })), gbufDepth), 4096),
      faceMap: spriteRowsWgsl(spriteIndexedWgsl(faceMapWgsl(wgsl, { gbuf: true })), 4096),
    },
  };
}

test('DX-GPUDECO: every program drawing decoration rows takes the parent\'s scale, lift, face flip and foot', () => {
  const { gl, gpu } = rowPrograms();
  for (const [name, src] of Object.entries(gl)) {
    assert.ok(src.includes('weedDecoPose(uint(weedPr), aInstXY, aInstRotCS, weedDecoFade, weedLift, weedDecoFootY, weedDecoScale, weedDecoOnParent);'),
      `${name}: the pose with the parent's lift, foot and scale`);
    assert.ok(src.includes('aInstScale = uintBitsToFloat(weedS0.xy) * weedDecoScale;'), `${name}: the parent's scale on the row's`);
    const off = src.indexOf('  aInstTileOff = uintBitsToFloat(weedS2.yz);\n');
    const mirror = src.indexOf('if (weedDecoScale.x < 0.0) aInstTileOff.x = weedDecoFaceMirror(aInstTileOff.x);');
    assert.ok(off >= 0 && mirror > off, `${name}: the face mirrored after it is read`);
    assert.ok(!src.includes('depthFootY += (float(dfFoot) - '), `${name}: no depth foot left on the drawn y alone`);
    assert.ok(!src.includes('vFootY = aInstXY.y + (float(sortFoot) - '), `${name}: no sort foot left on the drawn y alone`);
  }
  for (const name of ['colourDepth', 'opaque', 'gbuf']) {
    assert.ok(gl[name].includes('depthFootY = (weedDecoOnParent ? weedDecoFootY : depthFootY) + (float(dfFoot) - '), `${name}: the depth foot`);
  }
  for (const name of ['gbuf', 'faceMap']) {
    assert.ok(gl[name].includes('vFootY = (weedDecoOnParent ? weedDecoFootY : aInstXY.y) + (float(sortFoot) - '), `${name}: the sort foot`);
  }
  for (const [name, src] of Object.entries(gpu)) {
    assert.ok(src.includes('weedLift = weedDp.lift;') && src.includes('weedDecoScale = weedDp.scale;')
      && src.includes('weedDecoFootY = weedDp.foot;') && src.includes('weedDecoOnParent = weedDp.onParent;'), `${name}: the pose's parent terms`);
    // A `var` where pieces scale it again, a `let` elsewhere.
    assert.match(src, /(let|var) aInstScale = bitcast<vec2<f32>>\(weedS0\.xy\) \* weedDecoScale;/, `${name}: the parent's scale on the row's`);
    const off = src.indexOf('var aInstTileOff = bitcast<vec2<f32>>(weedS2.yz);');
    const mirror = src.indexOf('if (weedDecoScale.x < 0.0) { aInstTileOff.x = weedDecoFaceMirror(aInstTileOff.x); }');
    assert.ok(off >= 0 && mirror > off, `${name}: the face mirrored after it is read`);
    assert.ok(!src.includes('depthFootY += (f32(dfFoot) - '), `${name}: no depth foot left on the drawn y alone`);
    assert.ok(!src.includes('out.vFootY = aInstXY.y + (f32(sortFoot) - '), `${name}: no sort foot left on the drawn y alone`);
  }
  for (const name of ['colourDepth', 'opaque', 'gbuf']) {
    assert.ok(gpu[name].includes('depthFootY = select(depthFootY, weedDecoFootY, weedDecoOnParent) + (f32(dfFoot) - '), `${name}: the depth foot`);
  }
  for (const name of ['gbuf', 'faceMap']) {
    assert.ok(gpu[name].includes('out.vFootY = select(aInstXY.y, weedDecoFootY, weedDecoOnParent) + (f32(sortFoot) - '), `${name}: the sort foot`);
  }
});
