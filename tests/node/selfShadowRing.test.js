// N-272: WebGL's self-shadow march samples the face map with clamp-to-edge, so its steps past the screen read the edge's
// texel (the wall standing there) and shaded pixels near the edge. The face map is drawn a texel inside its edges instead,
// so its edge ring stays empty and those steps read nothing; the march itself stays as it was (any code added to it cost an
// Intel HD 620 about 4.5 % of its drawn frames), and a pixel on the screen's edge reads its neighbour inside.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lightingSource } from '../../src/render/faceMap.js';
import { PixiLighting } from '../../src/render/pixi/lighting.js';
import { readEngineShader } from './engineShaderSources.mjs';

test('N-272: the light pass reads a pixel\'s own face and id a texel inside the edge ring, GLSL and WGSL', () => {
  const flags = { faces: true, sunMap: true, selfShadow: true, ids: true };
  const glsl = lightingSource(readEngineShader('lightingBasic.frag.glsl'), flags);
  assert.ok(glsl.includes('vec2 faceAt = clamp(gl_FragCoord.xy, vec2(1.5), uViewport - 1.5) / uViewport;'));
  assert.ok(glsl.includes('textureLod(uFaceMap, faceAt, 0.0)') && glsl.includes('textureLod(uFaceIds, faceAt, 0.0)'));
  assert.ok(!glsl.includes('gl_FragCoord.xy / uViewport'), 'no unclamped read of the face map is left');
  const wgsl = lightingSource(readEngineShader('lightingBasic.wgsl'), flags);
  assert.ok(wgsl.includes('clamp(in.position.xy, vec2<f32>(1.5), vec2<f32>(textureDimensions(uFaceMap, 0)) - 1.5)'));
  assert.ok(wgsl.includes('textureLoad(uFaceMap, faceAt, 0)') && wgsl.includes('textureLoad(uFaceIds, faceAt, 0)'));
  assert.ok(!wgsl.includes('vec2<i32>(in.position.xy)'), 'no unclamped read of the face map is left');
});

test('N-272: the self-shadow march has no edge code of its own (the ring does it)', () => {
  const glsl = readEngineShader('lightingBasic.frag.glsl');
  const march = glsl.slice(glsl.indexOf('float selfShadowToward('), glsl.indexOf('float selfShadow(vec3'));
  assert.ok(march.includes('if (t >= reach) break;'));
  assert.ok(!/mapExit|tEnd|fc0/.test(march), 'the loop as before N-272');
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
