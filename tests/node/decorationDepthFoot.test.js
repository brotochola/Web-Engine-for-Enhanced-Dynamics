// N-450: with pixel depth (renderer.pixelDepth, src/render/pixelDepth.js) a sprite that is no face is depth-tested at
// its foot. That foot was its drawn y, while the painter sorts a decoration at its y plus its sortOffsetY (world-owned)
// or at its parent's sort line plus its sortOffsetY (attached): a water tank hung at roof height with a sortOffsetY to its
// house's front was tested 136 px behind it, and the roof's plane hid it. A depth foot code in the row's V tile offset
// carries the painter's foot, less where the row is drawn, and the depth programs add it to the instance's y (depthFootY
// is their JS twin). Here: the code, and the programs that read it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DEPTH_FOOT_BIAS, DEPTH_FOOT_UNITS } from '../../src/render/depthFootTerms.js';
import { gbufDepthVertex, gbufDepthWgsl, pixelDepthVertex, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { DEPTH_FOOT_MAX, depthFootCode, depthFootY } from '../reference/renderMathJs.mjs';
import { faceMapVertex, faceMapWgsl, gbufAttributeWgsl } from '../../src/render/faceMap.js';
import { spriteIndexedVertex, spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { readEngineShader } from './engineShaderSources.mjs';

test('N-450: the depth foot code holds a foot to 1/256 px; none, a NaN and -0 are 0, and past its reach it clamps', () => {
  for (const dy of [136, -136, 0.5, -0.25, 1 / 256, 12.4, -3000.75, 32767]) {
    const code = depthFootCode(dy);
    assert.ok(code > 0 && code <= DEPTH_FOOT_MAX, `${dy}: a code`);
    assert.ok(Math.abs(depthFootY(100, 0, 0, 0, code) - Math.fround(100 + Math.fround(dy))) <= 1 / 512, `${dy}: back`);
  }
  for (const dy of [0, -0, NaN, 1 / 1024, -1 / 1024]) assert.equal(depthFootCode(dy), 0, `${dy}: none`);
  assert.equal(depthFootCode(1e9), DEPTH_FOOT_MAX);
  assert.equal(depthFootCode(-1e9), 1);
  assert.equal(depthFootCode(Infinity), DEPTH_FOOT_MAX);
  assert.equal(depthFootCode(-Infinity), 1);
  // A row with no code, a face's normal (U), or a tiled one stands at its y.
  const code = depthFootCode(50);
  assert.equal(depthFootY(10, 0, 0, 0, 0), 10);
  assert.equal(depthFootY(10, 0, 0, 0x0101, code), 10, 'a face');
  assert.equal(depthFootY(10, 0.5, 0, 0, code), 10, 'tiled');
  assert.equal(depthFootY(10, 0, 0, 0, code), 60);
  // Within 24 bits: the GPU reads the offset as code / 65536, exact in a float32.
  assert.equal(DEPTH_FOOT_BIAS, 2 ** 23);
  assert.equal(DEPTH_FOOT_MAX, 2 ** 24 - 1);
  assert.equal(Math.fround(DEPTH_FOOT_MAX / 65536) * 65536, DEPTH_FOOT_MAX);
  assert.equal(DEPTH_FOOT_UNITS, 256);
});

test('N-450: every depth program stands its instance on the decoded foot (WebGL and WebGPU, colour and G-buffer)', () => {
  const glsl = readEngineShader('instancedSprite.vert.glsl');
  const wgsl = readEngineShader('instancedSprite.wgsl');
  const decodeGlsl = `depthFootY += (float(dfFoot) - ${DEPTH_FOOT_BIAS}.0) / ${DEPTH_FOOT_UNITS}.0;`;
  const decodeWgsl = `depthFootY += (f32(dfFoot) - ${DEPTH_FOOT_BIAS}.0) / ${DEPTH_FOOT_UNITS}.0;`;
  for (const faces of [false, true]) {
    for (const source of [glsl, spriteIndexedVertex(glsl)]) {
      const v = pixelDepthVertex(source, { gbuf: true, faces, cull: faces ? 'heights' : 'none' });
      assert.ok(v.includes(decodeGlsl) && v.includes('vFootFloor = depthFootY * uDepth.x;'), `GLSL, faces ${faces}`);
      if (faces) assert.ok(v.includes('float depthFloor = depthFootY * uDepth.x;'));
      assert.doesNotMatch(v, /aInstXY\.y \* uDepth\.x/, `GLSL, faces ${faces}: no foot at the drawn y`);
    }
    for (const source of [wgsl, spriteIndexedWgsl(wgsl)]) {
      const w = pixelDepthWgsl(gbufAttributeWgsl(source), { gbuf: true, faces, cull: faces ? 'heights' : 'none' });
      assert.ok(w.includes(decodeWgsl) && w.includes('out.vDepthFoot = vec4<f32>(depthFootY * uniforms.uDepth.x,'), `WGSL, faces ${faces}`);
      if (faces) assert.ok(w.includes('var depthFloor = depthFootY * uniforms.uDepth.x;'));
      assert.doesNotMatch(w, /aInstXY\.y \* uniforms\.uDepth\.x/, `WGSL, faces ${faces}: no foot at the drawn y`);
    }
  }
  const g = gbufDepthVertex(faceMapVertex(glsl, { gbuf: true }));
  assert.ok(g.includes(decodeGlsl) && !/aInstXY\.y \* uDepth\.x/.test(g), 'the G-buffer (GLSL)');
  const gw = gbufDepthWgsl(faceMapWgsl(gbufAttributeWgsl(wgsl), { gbuf: true }));
  assert.ok(gw.includes(decodeWgsl) && !/aInstXY\.y \* weedDepth\.x/.test(gw), 'the G-buffer (WGSL)');
});
