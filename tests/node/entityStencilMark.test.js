// N-299: the entities batch that marks the stencil (stencilMark, a flat view with walls whose light is drawn under the
// canvas's size) in a draw of its own: each colour program's mark twin (its vertex shader, the solid texels kept:
// lightEdges.js entityMarkGlsl, entityMarkWgsl), one mesh over the batch's geometry following the program of the frame,
// between steps that set the stencil mark with the colour off and then put both back (markHost). The colour programs,
// the opaque pass's and the States are those of a batch without it. Without the option, or for an additive batch or one
// with pixel depth, there is no mark.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { EntityChunks } from '../../src/render/gpuParticleChunks.js';
import { ENTITY_MARK_ENTRY } from '../../src/render/lightEdges.js';
import { RenderStep, STENCIL_MARK, STENCIL_OFF } from '../../src/render/renderStep.js';
import { Container, TextureSource } from '../../src/vendor/pixi.min.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const SOLID_GLSL = /if \(t\.a \* vColor\.a < 0\.5\) discard;/;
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
  assert.equal(batch.opaqueOn, plain.opaqueOn);
  assert.deepEqual(hostSteps(batch.markHost), [
    `stencil ${STENCIL_MARK} ref 1 colour 0`,
    'n299-mark blend false depth false false',
    `stencil ${STENCIL_OFF} ref 0 colour 15`,
  ]);
  // The twins: the colour program's vertex shader, the mark's fragment.
  for (const [colour, mark] of [[batch.shader, batch._markShader], [batch._indexedShader, batch._markIndexedShader]]) {
    assert.equal(named(mark.glProgram.vertex), named(colour.glProgram.vertex));
    assert.match(mark.glProgram.fragment, SOLID_GLSL);
    assert.doesNotMatch(colour.glProgram.fragment, SOLID_GLSL);
  }
  assert.equal(batch.markShaderFor(batch.shader), batch._markShader);
  assert.equal(batch.markShaderFor(batch._indexedShader), batch._markIndexedShader);
  // Every colour program as a plain batch's, byte for byte.
  for (const key of ['shader', '_indexedShader']) {
    assert.equal(named(batch[key].glProgram.fragment), named(plain[key].glProgram.fragment), key);
    assert.equal(named(batch[key].glProgram.vertex), named(plain[key].glProgram.vertex), key);
  }
  assert.equal(batch.mesh.state.data, plain.mesh.state.data);
  // The mesh follows the batch's program and geometry of the frame, and its visibility.
  batch.mesh.shader = batch._indexedShader;
  batch._pointMarkTwin();
  assert.equal(batch.markMesh.shader, batch._markIndexedShader);
  assert.equal(batch.markMesh.geometry, batch.mesh.geometry);
  assert.equal(batch.markMesh.visible, false, 'hidden until the batch draws');
  batch._show(true);
  assert.equal(batch.markMesh.visible, true);
});

test('WebGPU: the same, the mark an entry of its own over each colour program\'s module', () => {
  const batch = gpuBatch({ stencilMark: true });
  const plain = gpuBatch();
  for (const [colour, mark] of [[batch.shader, batch._markShader], [batch._indexedShader, batch._markIndexedShader]]) {
    assert.equal(mark.gpuProgram.fragment.entryPoint, ENTITY_MARK_ENTRY);
    assert.match(mark.gpuProgram.fragment.source, /if \(t\.a \* in\.vColor\.a < 0\.5\) \{ discard; \}/);
    assert.ok(mark.gpuProgram.vertex.source.startsWith(colour.gpuProgram.vertex.source.split('\n// N-299')[0]));
    assert.equal(colour.gpuProgram.fragment.entryPoint, 'mainFrag');
  }
  for (const key of ['shader', '_indexedShader']) {
    assert.equal(batch[key].gpuProgram.fragment.source, plain[key].gpuProgram.fragment.source, key);
  }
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

test("the painter's chunks leave the mark drawn (it marks every instance once, wherever it stands)", () => {
  const batch = glBatch({ stencilMark: true, opaquePass: null });
  const root = new Container();
  root.addChild(batch.mesh);
  root.addChild(batch.markHost);
  batch._show(true);
  const chunks = new EntityChunks({ batch, root });
  chunks._baseSlot(batch.mesh.geometry);
  const chunk = chunks._chunk(0, 0);
  chunks._show([chunk], 1);
  assert.equal(batch.markHost.visible, true);
  assert.equal(batch.markHost.parent, root);
  assert.equal(batch.mesh.renderable, false, "the batch's own mesh not drawn while the chunks draw its instances");
  chunks.active = true;
  chunks.clear();
  assert.equal(batch.markHost.visible, true);
  assert.equal(batch.markMesh.geometry, batch.mesh.geometry, 'over every instance of the frame');
});
