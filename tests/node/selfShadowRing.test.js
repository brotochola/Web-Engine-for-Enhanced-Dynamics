// N-272: WebGL's self-shadow march samples the face map with clamp-to-edge, so its steps past the screen read the edge's
// texel (the wall standing there) and shaded pixels near the edge. The face map is drawn a texel inside its edges instead,
// so its edge ring stays empty and those steps read nothing; the march itself stays as it was (any code added to it cost an
// Intel HD 620 about 4.5 % of its drawn frames), and a pixel on the screen's edge reads its neighbour inside. N-699: the
// WGSL light pass runs for the ring's pixels (tests/helpers/lightPassRun.mjs); the GLSL main's lines stay pins, marked.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lightingSource } from '../../src/render/faceMap.js';
import { PixiLighting } from '../../src/render/pixi/lighting.js';
import { glslFunction } from '../helpers/glslAsWgsl.mjs';
import { lightPassPixel } from '../helpers/lightPassRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

/** A 4 x 4 face map: its edge ring empty (the floor), inside a turned face at (1, 1) and (2, 2), a flat one at (2, 1), (1, 2). */
const LIGHT_WGSL = readEngineShader('lightingBasic.wgsl');
const TURNED = [200 / 255, 128 / 255, 0, 0];
const FLAT = [254 / 255, 254 / 255, 0, 0];
const FACES = Array.from({ length: 16 }, (_, i) => {
  const [x, y] = [i % 4, Math.floor(i / 4)];
  if (x === 0 || y === 0 || x === 3 || y === 3) return [0, 0, 0, 0];
  return x === y ? TURNED : FLAT;
});

test('N-272: the light pass reads a pixel\'s own face and id a texel inside the edge ring, GLSL and WGSL', () => {
  const flags = { sunMap: true, selfShadow: true };
  // WebGPU: a pixel of the edge ring lights as its neighbour inside does (its corner's, the turned face), not as the floor.
  const pixel = (x, y) => lightPassPixel(flags, { faces: FACES, position: [x + 0.5, y + 0.5], source: LIGHT_WGSL });
  const floor = lightPassPixel(flags, { source: LIGHT_WGSL });
  assert.notDeepEqual(pixel(1, 1), floor, 'the turned face lights otherwise than the floor');
  for (const [[x, y], inside] of [[[0, 0], [1, 1]], [[3, 3], [2, 2]], [[3, 0], [2, 1]], [[0, 2], [1, 2]], [[2, 3], [2, 2]]]) {
    assert.deepEqual(pixel(x, y), pixel(...inside), `(${x}, ${y}) reads (${inside})`);
  }
  // Its id too: with the edges an entity's texel keeps the ids map's cover (entity 7, 0.75 inside, 0.25 on the ring).
  const ids = Array.from({ length: 16 }, (_, i) => [0, 7 / 255, 1 / 255, FACES[i][0] === 0 ? 0.25 : 0.75]);
  const covered = lightPassPixel({ ...flags, edges: true }, { faces: FACES.map(() => FLAT), idTexels: ids, position: [0.5, 0.5], source: LIGHT_WGSL });
  assert.equal(covered[3], 0.75, 'the corner\'s cover is its neighbour\'s inside');
  // WebGL: the same clamp, in its main.
  const glsl = lightingSource(readEngineShader('lightingBasic.frag.glsl'), { faces: true, sunMap: true, selfShadow: true, ids: true });
  // N-699: kept pin: the GLSL main does not run here (glslAsWgsl reads functions); its WGSL twin's does (above).
  assert.ok(glsl.includes('vec2 faceAt = clamp(gl_FragCoord.xy, vec2(1.5), uViewport - 1.5) / uViewport;'));
  // N-699: kept pin: as above.
  assert.ok(glsl.includes('textureLod(uFaceMap, faceAt, 0.0)') && glsl.includes('textureLod(uFaceIds, faceAt, 0.0)'));
  // N-699: kept pin: as above.
  assert.ok(!glsl.includes('gl_FragCoord.xy / uViewport'), 'no unclamped read of the face map is left');
});

test('N-272: the self-shadow march has no edge code of its own (the ring does it)', () => {
  // The rule is the code's size (any code added to the march cost the HD 620 its frames), not a result: its text.
  for (const march of ['steps', 'everyCell']) {
    const fn = glslFunction(lightingSource(readEngineShader('lightingBasic.frag.glsl'), { faces: true, selfShadow: true, selfShadowMarch: march }), 'selfShadowToward');
    // N-699: kept pin: the march's size is the rule (above), not what it computes.
    assert.ok(!/mapExit|tEnd|fc0|uViewport|gl_FragCoord/.test(fn), `${march}: the loop as before N-272`);
  }
});

test('N-272: the face map pass draws inside a frame a texel in from each edge, its transform a texel back', () => {
  // N-256 PW-6: the face map is the light pass's (src/render/pixi/lighting.js). The worker is a stand-in that records
  // what each draw was given; the camera transform it writes sits at (5, 7).
  for (const ids of [false, true]) {
    const draws = [];
    const worker = {
      lightingResolution: 1, entitiesBatch: null, assets: { atlasMapsSource: {} },
      _rtRenderOpts: {}, _rtEmptyContainer: {}, _clearTransparent: 0,
      _renderCameraX: 10, _renderCameraY: 20, _renderZoom: 1, _renderCameraRot: 0,
      _writeCameraRtTransform: (m) => m.set(1, 0, 0, 1, 5, 7),
      _submitRender: (o) => draws.push({ frame: o.frame && { ...o.frame }, tx: o.transform.tx, ty: o.transform.ty }),
    };
    const lighting = new PixiLighting(worker);
    lighting.faceIdsOn = ids;
    lighting.createFaceMap(64, 32);
    // DX-GBUF: with the ids map the pass draws both targets at once; the two-target target needs a renderer.
    lighting.ensureGbufTarget = () => ({});
    lighting._renderFaceMap();
    assert.equal(draws.length, 1);
    assert.deepEqual(draws[0], { frame: { type: 'rectangle', x: 1, y: 1, width: 62, height: 30 }, tx: 4, ty: 6 }, `ids ${ids}`);
    // Both ways out of the pass hand the shared options back without the frame.
    assert.equal(worker._rtRenderOpts.frame, null, `ids ${ids}`);
    assert.equal(worker._rtRenderOpts.transform, null, `ids ${ids}`);
  }
});
