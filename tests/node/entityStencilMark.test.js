// N-299: the entities batch that marks the stencil (stencilMark, a flat view with walls whose light is drawn under the
// canvas's size) in a draw of its own: each colour program's mark twin (its vertex shader, the solid texels kept:
// lightEdges.js entityMarkGlsl, entityMarkWgsl; DX-ONEPATH step 3: the keyed programs', a split batch having no plain one),
// one mesh over the batch's geometry following the program of the frame,
// between steps that set the stencil mark with the colour off and then put both back (markHost). The colour programs,
// the opaque pass's and the States are those of a batch without it. Without the option, or for an additive batch or one
// with pixel depth, there is no mark.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { ENTITY_MARK_ENTRY } from '../../src/render/lightEdges.js';
import { RenderStep, STENCIL_MARK, STENCIL_OFF } from '../../src/render/renderStep.js';
import { TextureSource } from '../../src/vendor/pixi.min.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';
import { runGlsl } from '../helpers/glslAsWgsl.mjs';
import { spritePixelRun } from '../helpers/spriteRun.mjs';
import { wgslTexture } from '../helpers/wgslRun.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

// N-699: the fragments run for one pixel, [texel alpha, tint alpha] a case: the solid texels (their alpha times the tint's
// 0.5 and up) kept, the rest discarded; an additive tint (alpha negative) discarded too.
const CASES = [[1, 0.6], [1, 0.4], [0.8, 0.75], [0.8, 0.5], [0.3, 1], [1, -1]];
const MARK_DISCARDS = [false, true, false, true, true, true];
const texelOf = (a) => [a, a, a, a];
const glslDiscards = (fragment) => CASES.map(([a, tint]) => runGlsl(fragment, 'fragment',
  { vColor: [1, 1, 1, tint], vAtlasUV: [0, 0, 1, 1], vPlace: [0.5, 0.5], vLocal: [0.5, 0.5], vRepeat: [0, 0, 0] },
  { uTexture: wgslTexture(1, 1, new Float32Array(texelOf(a))) }, { pick: true }).discarded);
const wgslDiscards = (source, entry) => CASES.map(([a, tint]) => spritePixelRun(source, entry, { vColor: [1, 1, 1, tint] }, { texel: texelOf(a) }).discarded);
const named = (s) => s.replace(/#define SHADER_NAME [^\n]*\n/, '');

function glBatch(extra = {}) {
  return new InstancedSpriteBatch({
    capacity: 16,
    label: 'n299',
    split: true,
    useWebGpu: false,
    shaders: spriteGlslShaders(),
    depthTest: false,
    depthMask: false,
    statics: {
      maxSize: 16384,
      make: (bits, width, height, label) => new TextureSource({ width, height, label }),
      upload() {},
      scatter() {},
    },
    opaquePass: {
      make: (bits, width, height, label) => new TextureSource({ width, height, label }),
    },
    ...extra,
  });
}

function gpuBatch(extra = {}) {
  return new InstancedSpriteBatch({
    capacity: 16,
    label: 'n299-gpu',
    split: true,
    useWebGpu: true,
    shaders: { sprite: readEngineShader('instancedSprite.wgsl') },
    depthTest: false,
    depthMask: false,
    statics: { maxStorageBytes: 1 << 30, scatter() {}, writeBlocks() {} },
    opaquePass: { maxStorageBytes: 1 << 30 },
    ...extra,
  });
}

/** What the mark's host does, in order: each step's stencil mode, reference and colour mask, and the mesh. */
function hostSteps(host) {
  const out = [];
  const renderer = {
    stencil: { setStencilMode: (mode, ref) => out.push(`stencil ${mode} ref ${ref}`) },
    colorMask: { setMask: (m) => { out[out.length - 1] += ` colour ${m}`; } },
  };
  for (const child of host.children) {
    if (child instanceof RenderStep) child.render(renderer);
    else out.push(`${child.label} blend ${child.state.blend} depth ${child.state.depthTest} ${child.state.depthMask}`);
  }
  return out;
}

test('WebGL: the marking batch draws its mark in a host of its own, colour off, the solid texels only; its colour programs are a plain batch\'s', () => {
  const batch = glBatch({ stencilMark: true });
  const plain = glBatch();
  assert.equal(batch.stencilMarkOn, true);
  assert.equal(plain.stencilMarkOn, false);
  assert.equal(plain.markHost, null);
  // The opaque pass as a plain batch takes it (none here: it draws keyed frames, and these batches have no keys).
  assert.equal(batch.opaque.on, plain.opaque.on);
  assert.deepEqual(hostSteps(batch.markHost), [
    `stencil ${STENCIL_MARK} ref 1 colour 0`,
    'n299-mark blend false depth false false',
    `stencil ${STENCIL_OFF} ref 0 colour 15`,
  ]);
  // The twins: the colour program's vertex shader, the mark's fragment.
  const colour = batch._rowShader;
  const mark = batch._markRowShader;
  assert.equal(named(mark.glProgram.vertex), named(colour.glProgram.vertex));
  assert.deepEqual(glslDiscards(mark.glProgram.fragment), MARK_DISCARDS, 'the mark: the solid texels kept');
  assert.deepEqual(glslDiscards(colour.glProgram.fragment), CASES.map(() => false), 'the colour: every texel');
  assert.equal(batch.markShaderFor(batch._rowShader), batch._markRowShader);
  assert.equal(batch.markMesh.shader, batch._markRowShader, 'the mesh starts on the twin of the batch\'s program');
  // The colour program as a plain batch's, byte for byte.
  assert.equal(named(colour.glProgram.fragment), named(plain._rowShader.glProgram.fragment));
  assert.equal(named(colour.glProgram.vertex), named(plain._rowShader.glProgram.vertex));
  assert.equal(batch.mesh.state.data, plain.mesh.state.data);
  // The mesh follows the batch's program and geometry of the frame, and its visibility.
  batch.mesh.shader = batch._rowShader;
  batch._pointMarkTwin();
  assert.equal(batch.markMesh.shader, batch._markRowShader);
  assert.equal(batch.markMesh.geometry, batch.mesh.geometry);
  assert.equal(batch.markMesh.visible, false, 'hidden until the batch draws');
  batch._show(true);
  assert.equal(batch.markMesh.visible, true);
});

test('WebGPU: the same, the mark an entry of its own over each colour program\'s module', () => {
  const batch = gpuBatch({ stencilMark: true });
  const plain = gpuBatch();
  const colour = batch._rowShader;
  const mark = batch._markRowShader;
  assert.equal(mark.gpuProgram.fragment.entryPoint, ENTITY_MARK_ENTRY);
  assert.deepEqual(wgslDiscards(mark.gpuProgram.fragment.source, ENTITY_MARK_ENTRY), MARK_DISCARDS, 'the mark: the solid texels kept');
  assert.deepEqual(wgslDiscards(colour.gpuProgram.fragment.source, 'mainFrag'), CASES.map(() => false), 'the colour: every texel');
  assert.ok(mark.gpuProgram.vertex.source.startsWith(colour.gpuProgram.vertex.source.split('\n// N-299')[0]));
  assert.equal(colour.gpuProgram.fragment.entryPoint, 'mainFrag');
  assert.equal(colour.gpuProgram.fragment.source, plain._rowShader.gpuProgram.fragment.source);
  assert.deepEqual(hostSteps(batch.markHost), [
    `stencil ${STENCIL_MARK} ref 1 colour 0`,
    'n299-gpu-mark blend false depth false false',
    `stencil ${STENCIL_OFF} ref 0 colour 15`,
  ]);
});

test('no mark for an additive batch (the glows) or one with pixel depth (its depth marks the entities)', () => {
  assert.equal(glBatch({ stencilMark: true, premultiplyAlpha: false, opaquePass: null }).markHost, null);
  const depth = glBatch({ stencilMark: true, opaquePass: null, pixelDepth: { maps: new TextureSource({ width: 1, height: 1 }) } });
  assert.equal(depth.stencilMarkOn, false);
  assert.equal(depth.markHost, null);
});
