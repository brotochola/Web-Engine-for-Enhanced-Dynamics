// DX-PIXELSHADOW: lighting.pixelArt's light pass: every term at the world pixel's centre and the maps read with one tap;
// off, the five-tap pass as before. N-699: both backends' passes run on the CPU for one pixel (lightPassRun.mjs for the
// WGSL, glslAsWgsl.mjs runGlsl for the GLSL), over a 100 x 100 canvas whose camera stands at 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lightingSource } from '../../src/render/faceMap.js';
import { runGlsl } from '../helpers/glslAsWgsl.mjs';
import { lightPassPixel } from '../helpers/lightPassRun.mjs';
import { wgslTexture } from '../helpers/wgslRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const GLSL = readEngineShader('lightingBasic.frag.glsl');
const WGSL = readEngineShader('lightingBasic.wgsl');

const everywhere = (texel) => wgslTexture(4, 4, new Float32Array(Array(16).fill(texel).flat()));
/** lightPassPixel's uniforms, for the GLSL pass: ambient 0.1, a white sun of 0.5 overhead. */
const GLSL_VALUES = {
  uCameraPos: [0, 0], uZoom: 1, uViewport: [100, 100], uFullCanvasSize: [100, 100], uCameraRot: [1, 0], uBaseAmbient: 0.1,
  uSunIntensity: 0.5, uSunR: 1, uSunG: 1, uSunB: 1, uGroundInvScaleY: 1, uFaceLight: [1, 0, 0, 1], uFaceSun: [0, 0, 1, 1], uColor: [1, 1, 1, 1],
  uFaceIds: everywhere([0, 0, 0, 1]),
};

/** The red of the pass's pixel at `position` (screen px), its face map `face` everywhere, `flags` over faces and ids. */
function red(lang, flags, { position = [2.5, 2.5], face = [0, 0, 0, 0], uniforms = {}, resources = {} } = {}) {
  if (lang === 'WGSL') return lightPassPixel(flags, { position, face, uniforms, resources, source: WGSL })[0];
  const glsl = lightingSource(GLSL, { faces: true, sunMap: false, ids: true, ...flags }).replace(/MAX_LIGHTS/g, '64');
  const values = { ...GLSL_VALUES, uFaceMap: everywhere(face), ...uniforms, ...resources };
  return runGlsl(glsl, 'fragment', { gl_FragCoord: [...position, 0, 1] }, values, { pick: true }).out.finalColor[0];
}

// A lamp of 0.5 alone (no ambient, no sun) at (x, y), in the one tile's light word; `tag` its tile of the lamps' map,
// `height` its height, its shadows reaching 100 px.
const lampLights = (x, y, { tag = 0, height = 0 } = {}) => ({
  uLightData: wgslTexture(1, 4, new Float32Array([x, y, 400, tag, 0.5, 0.5, 0.5, height, 0, 0, 0, 0, 1, -100, 0, 0])),
  uLightTiles: wgslTexture(1, 2, new Uint32Array([1, 0, 0, 0, 1, 0, 0, 0])),
});
const LAMP_ONLY = { uBaseAmbient: 0, uSunIntensity: 0, uTileGrid: [1000, 0, 1, 1], uTileWords: [1, 1, 0, 0], uConeCount: 0, uNormalShade: [0, 0, 0, 0] };

/** The pixels at x 0.5 to 4.5 of row 0.5, at zoom 4 (a world pixel four screen px wide), under a lamp at (2.5, 0.5). */
const rowUnderLamp = (lang, pixelArt) => [0.5, 1.5, 2.5, 3.5, 4.5].map((x) => red(lang, { pixelArt }, {
  position: [x, 0.5], uniforms: { ...LAMP_ONLY, uZoom: 4 }, resources: lampLights(2.5, 0.5),
}));

// The sun's map, 4 x 4 over the canvas, casting (`cast`) from the texel right of the pixel's (2.5, 2.5 lands on texel 0, 0):
// one of the five taps shaded. With the sun at 0.5 over ambient 0.1, the five taps leave 0.1 + 0.5 * 4/5; one tap, 0.6.
const sunShaded = (lang, pixelArt, cast) => {
  const map = new Float32Array(4 * 4 * 4);
  if (cast) map.set([1, 1, 0, 0], 4);
  return red(lang, { sunMap: true, pixelArt }, {
    uniforms: { uSunMapK: [0, 0, 1, 1], uSunMapRect: [1, 1, 0, 0] }, resources: { uSunMap: wgslTexture(4, 4, map) },
  });
};

// The lamps' map: a lamp 20 px up over the pixel, its tile the atlas's first (16 texels a half, the floor's at 0, 0: tag
// -(1 << 16) - 1), read texel by texel as the engine's target is (nearest); the texel right of the lamp's a caster when
// `cast`: one of five taps shaded, as the floor reads it and as a face does (lampVisibilityFloor, lampVisibility). The
// lamp's 0.5 times 4/5 or, one tap, the whole.
const FLAT_FACE = [254 / 255, 254 / 255, 0, 0];
const NEAREST = { magFilter: 'nearest', minFilter: 'nearest' };
const lampShaded = (lang, pixelArt, face, cast) => {
  const map = new Float32Array(32 * 16 * 4);
  if (cast) map.set([1, 1, 0, 0], (8 * 32 + 9) * 4);
  return red(lang, { lampMap: true, pixelArt }, {
    face, uniforms: { ...LAMP_ONLY, uLampAtlas: [1, 16, 32, 16] },
    resources: { ...lampLights(2.5, 2.5, { tag: -65537, height: 20 }), uLampMap: wgslTexture(32, 16, map), ...(lang === 'GLSL' ? { uLampMapSampler: NEAREST } : {}) },
  });
};

const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} against ${b}`);

for (const lang of ['GLSL', 'WGSL']) {
  test(`DX-PIXELSHADOW (${lang}): pixel art snaps the point and reads each map once`, () => {
    const row = rowUnderLamp(lang, true);
    for (const x of [1, 2, 3]) assert.equal(row[x], row[0], `screen px ${x} of world pixel 0 lit as its centre`);
    assert.notEqual(row[4], row[0], 'the next world pixel');
    near(sunShaded(lang, true, true), 0.6, 'the sun: the pixel\'s texel alone');
    for (const face of [[0, 0, 0, 0], FLAT_FACE]) {
      near(lampShaded(lang, true, face, true), 0.5, `a lamp, ${face[0] ? 'a face' : 'the floor'}: the pixel's texel alone`);
    }
  });

  test(`DX-PIXELSHADOW (${lang}): off, the pass keeps its five taps and its point`, () => {
    const row = rowUnderLamp(lang, false);
    for (let x = 1; x < 5; x++) assert.notEqual(row[x], row[x - 1], `screen px ${x} lit at its own point`);
    near(sunShaded(lang, false, false), 0.6, 'the sun, nothing cast');
    near(sunShaded(lang, false, true), 0.1 + 0.5 * 0.8, 'the sun: one tap of five shaded');
    for (const face of [[0, 0, 0, 0], FLAT_FACE]) {
      const where = face[0] ? 'a face' : 'the floor';
      near(lampShaded(lang, false, face, false), 0.5, `a lamp, ${where}, nothing cast`);
      near(lampShaded(lang, false, face, true), 0.5 * 0.8, `a lamp, ${where}: one tap of five shaded`);
    }
  });
}
