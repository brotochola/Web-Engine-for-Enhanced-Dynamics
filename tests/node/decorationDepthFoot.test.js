// N-450: with pixel depth (renderer.pixelDepth, src/render/pixelDepth.js) a sprite that is no face is depth-tested at
// its foot. That foot was its drawn y, while the painter sorts a decoration at its y plus its sortOffsetY (world-owned)
// or at its parent's sort line plus its sortOffsetY (attached): a water tank hung at roof height with a sortOffsetY to its
// house's front was tested 136 px behind it, and the roof's plane hid it. A depth foot code in the row's V tile offset
// carries the painter's foot, less where the row is drawn, and the depth programs add it to the instance's y (depthFootY
// is their JS twin). Here: the code, and the programs that read it.
// N-699: the WGSL programs run on the CPU (tests/helpers/spriteRun.mjs) against depthFootY; the GLSL twins, which WebGL
// cannot run here, by what they declare (their foot is DEPTH_FOOT_GLSL, the twin of the DEPTH_FOOT_WGSL that runs).
import test from 'node:test';
import assert from 'node:assert/strict';

import { DEPTH_FOOT_BIAS, DEPTH_FOOT_UNITS } from '../../src/render/depthFootTerms.js';
import { gbufDepthVertex, gbufDepthWgsl, pixelDepthTerms, pixelDepthVertex, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { DEPTH_FOOT_MAX, depthFootCode, depthFootY } from '../reference/renderMathJs.mjs';
import { FACE_CODE_SCALE, faceMapVertex, faceMapWgsl, gbufAttributeWgsl } from '../../src/render/faceMap.js';
import { spriteIndexedVertex, spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { spriteVertexRun } from '../helpers/spriteRun.mjs';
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

/** The colour pass's depth terms: the floor drawn half as tall, a px of height 0.8 px up, a 600 px view from y 100. */
const TERMS = Array.from(pixelDepthTerms(new Float32Array(4), 0.5, 0.8, 100, 600));
/** The G-buffer's uFaceSpace: heightScaleY, floorScaleY, the view's top floor place, 1 / its span. */
const SPACE = [0.5, 0.8, 10, 0.004];
const close = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));

/**
 * Rows of spriteRun.mjs's instance (drawn at y 50): a decoration sorted 136 px below it, one 40.5 px above it, a row with
 * no code, and a tiled one with a code (a tile's offset, no foot): each with the tile offset and multiplier the batch
 * streams (the code as code / 65536 in a float32).
 */
const ROWS = [[136, [0, 0]], [-40.5, [0, 0]], [0, [0, 0]], [136, [0.5, 0]]].map(([dy, tileInv]) => {
  const code = depthFootCode(dy);
  return { dy, row: { aInstTileOff: [0, Math.fround(code / FACE_CODE_SCALE)], aInstTileInv: tileInv }, footY: depthFootY(50, tileInv[0], tileInv[1], 0, code) };
});

test('N-450: every depth program stands its instance on the decoded foot (WebGL and WebGPU, colour and G-buffer)', () => {
  const glsl = readEngineShader('instancedSprite.vert.glsl');
  const wgsl = readEngineShader('instancedSprite.wgsl');
  assert.deepEqual(ROWS.map((r) => r.footY), [186, 9.5, 50, 50], 'the feet the rows stand on (depthFootY)');
  for (const faces of [false, true]) {
    const options = { gbuf: true, faces, cull: faces ? 'heights' : 'none' };
    // The WGSL, plain and indexed, run: the foot the fragments test (vDepthFoot.x) and, with faces, the vertex's floor
    // place, are the decoded foot's, never the drawn y's.
    for (const [form, source] of [['plain', wgsl], ['indexed', spriteIndexedWgsl(wgsl)]]) {
      const w = pixelDepthWgsl(gbufAttributeWgsl(source), options);
      for (const { dy, row, footY } of ROWS) {
        const out = spriteVertexRun(w, row, { uniforms: { uDepth: TERMS } });
        const what = `WGSL ${form}, faces ${faces}, foot ${dy}${row.aInstTileInv[0] ? ', tiled' : ''}`;
        assert.ok(close(out.vDepthFoot[0], footY * TERMS[0]), `${what}: ${out.vDepthFoot[0]}`);
        if (faces) assert.ok(close(out.vDepthFloor, footY * TERMS[0]), `${what}: its floor place ${out.vDepthFloor}`);
      }
    }
    // GLSL: the outputs the foot goes to, and the terms it takes.
    for (const source of [glsl, spriteIndexedVertex(glsl)]) {
      const d = glslDeclarations(pixelDepthVertex(source, options));
      assert.deepEqual([d.out.vFootFloor, d.out.vDepthFloor, d.uniform.uDepth], ['float', faces ? 'float' : undefined, 'vec4'], `GLSL, faces ${faces}`);
    }
  }
  // The G-buffer: its painter's foot (vGbufPainter.y, floor px) the decoded foot's.
  const g = glslDeclarations(gbufDepthVertex(faceMapVertex(glsl, { gbuf: true })));
  assert.deepEqual([g.out.vGbufPainter, g.uniform.uFaceSpace], ['vec3', 'vec4'], 'the G-buffer (GLSL)');
  const gw = gbufDepthWgsl(faceMapWgsl(gbufAttributeWgsl(wgsl), { gbuf: true }));
  for (const { dy, row, footY } of ROWS) {
    const painter = spriteVertexRun(gw, row, { uniforms: { uFaceSpace: SPACE } }).vGbufPainter;
    assert.ok(close(painter[1], footY / SPACE[1]), `the G-buffer (WGSL), foot ${dy}: ${painter[1]}`);
  }
});
