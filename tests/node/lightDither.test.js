// N-277 (lighting.dither, off by default): the light pass dithers its output by half an 8-bit step, so a lamp's dim falloff
// does not band into rings in the light's 8-bit target. Both languages, both outputs (a face's texel and the floor's); with
// pixelArt the noise is the art pixel's, so each art pixel stays one colour; without the option the light is as it was.
// N-699: weedDither runs in both languages (the GLSL through tests/helpers/glslAsWgsl.mjs), the WGSL pass's pixel too
// (tests/helpers/lightPassRun.mjs); what only the GLSL main says stays a pin, marked.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lightingSource } from '../../src/render/faceMap.js';
import { glslAsWgsl } from '../helpers/glslAsWgsl.mjs';
import { lightPassPixel } from '../helpers/lightPassRun.mjs';
import { wgslCall } from '../helpers/spriteRun.mjs';
import { wgslPart } from '../helpers/wgslRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const SOURCES = { GLSL: readEngineShader('lightingBasic.frag.glsl'), WGSL: readEngineShader('lightingBasic.wgsl') };

// The shaders' noise in JS (interleaved gradient noise of a pixel's coordinates), as weedDither adds it.
const noise = (x, y) => {
  const f = (v) => v - Math.floor(v);
  return f(52.9829189 * f(x * 0.06711056 + y * 0.00583715)) - 0.5;
};

const near = (actual, expected, what, eps = 1e-6) => {
  assert.equal(actual.length, expected.length, what);
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= eps, `${what}: ${actual} ≈ ${expected}`));
};

/** A pass's weedDither as a run: (colour, pixel) gives the colour it stores. */
function weedDither(name, source) {
  const module = name === 'WGSL' ? wgslPart(source, ['weedDither']) : glslAsWgsl(source, { functions: ['weedDither'] });
  return (c, p) => wgslCall(module, 'vec4<f32>(weedDither(c, p), 0.0)', { c, p }).slice(0, 3);
}

const PIXELS = [[2.5, 2.5], [10.5, 3.5], [0.5, 99.5], [37.5, 61.5]];

test('N-277: the noise stays within half a step and spreads evenly over a tile of pixels', () => {
  let min = 1, max = -1, sum = 0;
  const n = 64;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const v = noise(x + 0.5, y + 0.5);
    min = Math.min(min, v);
    max = Math.max(max, v);
    sum += v;
  }
  assert.ok(min >= -0.5 && max < 0.5, 'within half a step either way');
  assert.ok(Math.abs(sum / (n * n)) < 0.01, 'no bias: the light keeps its level on average');
  assert.ok(max - min > 0.95, 'the whole step is used');
});

test('N-277: with lighting.dither weedDither adds the pixel\'s noise, a 255th of it, in GLSL and WGSL', () => {
  for (const [name, source] of Object.entries(SOURCES)) {
    const run = weedDither(name, lightingSource(source, { faces: true, sunMap: true, ids: true, dither: true }));
    for (const [x, y] of PIXELS) near(run([0.2, 0.5, 0.9], [x, y]), [0.2, 0.5, 0.9].map((c) => c + noise(x, y) / 255), `${name} at ${x}, ${y}`);
  }
});

test('N-277: the light pass dithers both outputs by the screen pixel, by the art pixel with pixelArt', () => {
  // WebGPU: the pass's pixel at (1.5, 2.5), the floor's and an entity's face (entity 7), dithered less undithered.
  const entity = { face: [254 / 255, 254 / 255, 0, 0], ids: [0, 7 / 255, 1 / 255, 1] };
  // A camera at (10.3, 20.6), zoom 2: the pixel's world point (11.05, 21.85), its art pixel's centre (11.5, 21.5).
  const camera = { uniforms: { uCameraPos: [10.3, 20.6], uZoom: 2 }, source: SOURCES.WGSL, position: [1.5, 2.5] };
  for (const [what, texel] of [['the floor', {}], ['a face', entity]]) {
    for (const [art, at] of [[false, [1.5, 2.5]], [true, [11.5, 21.5]]]) {
      const flags = { pixelArt: art };
      const on = lightPassPixel({ ...flags, dither: true }, { ...texel, ...camera });
      const off = lightPassPixel({ ...flags, dither: false }, { ...texel, ...camera });
      near(on, [...off.slice(0, 3).map((c) => c + noise(...at) / 255), off[3]], `${what}, pixelArt ${art}`);
    }
  }
  assert.ok(new Set([noise(1.5, 2.5), noise(2.5, 1.5), noise(11.5, 21.5), noise(11.5, 22.5)]).size === 4, 'the places tell apart');
  // WebGL: the same two outputs and the art pixel's noise, in its main.
  const plain = lightingSource(SOURCES.GLSL, { faces: true, sunMap: true, ids: true, dither: true });
  const art = lightingSource(SOURCES.GLSL, { faces: true, sunMap: true, ids: true, dither: true, pixelArt: true });
  // N-699: kept pin: the GLSL main does not run here (glslAsWgsl reads functions); its WGSL twin's does (above).
  assert.ok(plain.includes('finalColor = vec4(weedDither(min(faceLight(') && plain.includes('totalLight = weedDither(min(totalLight, vec3(1.0)), ditherAt);'));
  // N-699: kept pin: as above.
  assert.ok(!plain.includes('ditherAt = fragWorld;') && art.includes('ditherAt = fragWorld;'));
});

test('N-277: without lighting.dither the light is stored as it is (weedDither returns its colour)', () => {
  for (const [name, source] of Object.entries(SOURCES)) {
    const off = lightingSource(source, { faces: true, sunMap: true });
    const run = weedDither(name, off);
    for (const p of PIXELS) near(run([0.2, 0.5, 0.9], p), [0.2, 0.5, 0.9], `${name}: no noise`);
    // N-699: kept pin: lightingSource's flags are text (#if blocks); a marker left over is text to look for.
    assert.doesNotMatch(off, /#if !?DITHER/, `${name}: its blocks resolved`);
  }
});
