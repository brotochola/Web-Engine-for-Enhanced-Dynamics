// E-423: lighting.selfShadowMarch picks the self-shadow's walk: 'steps' (6 fixed steps of 4 floor px from 8 px on) or
// 'everyCell' (every cell the ray crosses, in order, the pixel's own skipped). Each backend's light pass keeps exactly one of the
// two selfShadowToward bodies, with the ids filter inside it when the ids map is on. N-699: both backends' walks run on the
// CPU (the WGSL through tests/helpers/wgslRun.mjs, the GLSL through tests/helpers/glslAsWgsl.mjs) over a face map row.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lightingSource } from '../../src/render/faceMap.js';
import { LIGHTING_DEFAULTS, SELF_SHADOW_MARCHES, selfShadowMarchOf } from '../../src/util/configDefaults.js';
import { glslAsWgsl, glslFunction } from '../helpers/glslAsWgsl.mjs';
import { wgslCall } from '../helpers/spriteRun.mjs';
import { wgslPart, wgslReflect, wgslTexture } from '../helpers/wgslRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const FLAGS = { faces: true, sunMap: true, selfShadow: true, lampMap: true, ids: true };
const SOURCES = { GLSL: readEngineShader('lightingBasic.frag.glsl'), WGSL: readEngineShader('lightingBasic.wgsl') };

/** The light pass's uniforms the walks read: a 16 x 16 face map, a world px a texel (no zoom, turn, flip or oblique). */
const UNIFORMS = {
  uGroundInvScaleY: 1, uFullCanvasSize: [16, 16], uZoom: 1, uFaceLight: [0, 0, 0, 0], uFlipY: 0, uCameraRot: [1, 0],
  uSelfShadow: [1, 8, 0, 0], uCameraPos: [0, 0],
};
const MAPS = '@group(0) @binding(0) var uFaceMap: texture_2d<f32>;\n@group(0) @binding(1) var uFaceIds: texture_2d<f32>;\n' +
  '@group(0) @binding(2) var uFaceMapSampler: sampler;\n@group(0) @binding(3) var uFaceIdsSampler: sampler;';
const literal = (v) => (Array.isArray(v) ? `vec${v.length}<f32>(${v.map((x) => x.toFixed(6)).join(', ')})` : v.toFixed(6));

/**
 * A pass's selfShadowToward (`march`'s) as a run: the pixel at `p` (default (2.5, 8.5)) on the floor, the light along +x
 * rising half a px a px; the face map's row 8 holds `cells` (x: height px), its ids map `ids` (x: entity id, 7 elsewhere);
 * `selfId` the pixel's.
 */
function walk(name, source, march) {
  const consts = march === 'everyCell' ? ['SELF_DDA_CELLS'] : [];
  const fns = ['weedWorldToNorm', 'faceHeight', 'selfShadowToward'];
  const wgsl = name === 'WGSL';
  const module = wgsl
    ? wgslPart(source, [...consts, 'LightingUniforms', 'uniforms', 'uFaceMap', 'uFaceIds', ...fns])
    : glslAsWgsl(source, { functions: fns, consts, globals: Object.keys(UNIFORMS), given: MAPS });
  const prelude = wgsl ? '' : Object.entries(UNIFORMS).map(([n, v]) => `${n} = ${literal(v)};`).join(' ');
  return (cells, { ids = {}, selfId = 0, p = [2.5, 8.5, 0] } = {}) => {
    const face = new Float32Array(16 * 16 * 4);
    const idMap = new Float32Array(16 * 16 * 4);
    for (let x = 0; x < 16; x++) {
      const at = (8 * 16 + x) * 4;
      const id = ids[x] ?? 7;
      idMap.set([Math.floor(id / 256) / 255, (id % 256) / 255, 0, 1], at);
      // faceHeight: eighths of a px in the blue and alpha bytes.
      if (cells[x] !== undefined) face.set([1, 0, Math.floor((cells[x] * 8) / 256) / 255, ((cells[x] * 8) % 256) / 255], at);
    }
    const resources = { uFaceMap: wgslTexture(16, 16, face), uFaceIds: wgslTexture(16, 16, idMap), ...(wgsl ? { uniforms: UNIFORMS } : {}) };
    return wgslCall(module, 'selfShadowToward(p, l, 1e9, selfId)', { p, l: [1, 0, 0.5], selfId }, { prelude, returns: 'f32', resources });
  };
}

/** Both backends' pass with `flags`: [name, source]. */
const passes = (flags) => Object.entries(SOURCES).map(([name, source]) => [name, lightingSource(source, flags)]);

/** The pass keeps one selfShadowToward (GLSL: glslFunction finds the first, a second would follow it; WGSL: reflection). */
function keepsOne(name, source) {
  if (name === 'WGSL') {
    assert.equal(wgslReflect(source).functions.filter((f) => f.name === 'selfShadowToward').length, 1, 'one selfShadowToward');
    return;
  }
  const fn = glslFunction(source, 'selfShadowToward');
  assert.ok(fn, 'the pass keeps selfShadowToward');
  assert.equal(glslFunction(source.replace(fn, ''), 'selfShadowToward'), null, 'one selfShadowToward, not two');
}

test('E-423: \'everyCell\' walks every cell: two cells under the ray in a row shade, a lone one does not, another entity\'s skipped', () => {
  for (const [name, source] of passes({ ...FLAGS, selfShadowMarch: 'everyCell' })) {
    keepsOne(name, source);
    const run = walk(name, source, 'everyCell');
    assert.equal(run({ 5: 20 }), 1, `${name}: a lone cell`);
    assert.equal(run({ 5: 20, 6: 20 }), 0, `${name}: two in a row`);
    assert.equal(run({ 5: 20, 7: 20 }), 1, `${name}: two a cell apart`);
    assert.equal(run({ 5: 1, 6: 1 }), 1, `${name}: under the ray`);
    // The ids filter: only the pixel's own entity's heights count; another's, skipped, neither counts nor breaks the run.
    assert.equal(run({ 5: 20, 6: 20 }, { selfId: 7 }), 0, `${name}: its own entity's`);
    assert.equal(run({ 5: 20, 6: 20 }, { selfId: 7, ids: { 6: 9 } }), 1, `${name}: one of them another's`);
    assert.equal(run({ 5: 20, 7: 20 }, { selfId: 7, ids: { 6: 9 } }), 0, `${name}: another's between two of its own`);
  }
});

test('E-423: \'steps\' and the default keep the fixed steps: one cell under a step shades, another entity\'s does not', () => {
  for (const [name, source] of passes({ ...FLAGS, selfShadowMarch: 'steps' })) {
    assert.equal(lightingSource(SOURCES[name], FLAGS), source, `${name}: the default is the steps`);
    keepsOne(name, source);
    const run = walk(name, source, 'steps');
    assert.equal(run({ 5: 20 }), 0, `${name}: a lone cell under a step`);
    assert.equal(run({ 5: 1, 6: 1 }), 1, `${name}: under the ray`);
    assert.equal(run({ 5: 20 }, { selfId: 7, ids: { 5: 9 } }), 1, `${name}: another entity's`);
    // Steps from the second on, as far as uSelfShadow.y + 1 of them: the pixel's next cell none, the ninth px's cell the last.
    assert.equal(run({ 3: 20 }), 1, `${name}: before the first step`);
    assert.equal(run({ 11: 20 }), 0, `${name}: the last`);
    assert.equal(run({ 13: 20 }), 1, `${name}: past the last`);
  }
});

// N-708: a step past the face map's edge reads the edge's texel, on both backends and in both walks: WebGL's sampler
// clamps to the edge, WebGPU's textureLoad clamps its texel the same way. N-272 keeps that ring empty, so such a step finds
// nothing there; a height on the edge texel (which no frame draws) shades alike everywhere. The pixel stands next to the
// edge, so the steps' first (2 px on) is already past it.
test('N-708: every walk reads a step past the map\'s edge as the edge\'s texel, WebGL and WebGPU alike', () => {
  const edge = { p: [14.5, 8.5, 0] };
  for (const march of SELF_SHADOW_MARCHES) {
    for (const [name, source] of passes({ ...FLAGS, selfShadowMarch: march })) {
      const run = walk(name, source, march);
      assert.equal(run({}, edge), 1, `${march}, ${name}: the ring empty (N-272): nothing past the edge`);
      assert.equal(run({ 15: 20 }, edge), 0, `${march}, ${name}: a height on the edge texel`);
      assert.equal(run({ 15: 20 }, { ...edge, selfId: 7, ids: { 15: 9 } }), 1, `${march}, ${name}: another entity's`);
    }
  }
});

test('E-423: without self-shadow neither walk is in the pass, whatever the march', () => {
  for (const [name, source] of passes({ ...FLAGS, selfShadow: false, selfShadowMarch: 'everyCell' })) {
    const kept = name === 'WGSL' ? wgslReflect(source).functions.some((f) => f.name === 'selfShadowToward') : glslFunction(source, 'selfShadowToward') !== null;
    assert.equal(kept, false, name);
  }
});

// N-699: kept pin: lightingSource's flags are text (#if blocks); a marker left over is text to look for.
test('E-423: every self-shadow block resolved, whatever the flags', () => {
  for (const flags of [{ ...FLAGS, selfShadowMarch: 'everyCell' }, { ...FLAGS, selfShadowMarch: 'steps' }, { ...FLAGS, selfShadow: false }]) {
    for (const [name, source] of passes(flags)) assert.doesNotMatch(source, /#(if|endif) !?SELFSHADOW/, name);
  }
});

test('E-423: lighting.selfShadowMarch reads \'steps\' or \'dda\', anything else the default (\'steps\')', () => {
  assert.equal(LIGHTING_DEFAULTS.selfShadowMarch, 'steps');
  assert.deepEqual([...SELF_SHADOW_MARCHES], ['steps', 'everyCell']);
  assert.equal(selfShadowMarchOf({ selfShadowMarch: 'everyCell' }), 'everyCell');
  assert.equal(selfShadowMarchOf({ selfShadowMarch: 'steps' }), 'steps');
  for (const v of [undefined, 'DDA', true, 1, null]) assert.equal(selfShadowMarchOf({ selfShadowMarch: v }), 'steps', String(v));
  assert.equal(selfShadowMarchOf(undefined), 'steps');
});
