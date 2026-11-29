// N-299: the stencil mode Pixi gets from scripts/buildPixi.mjs (patchPixiStencilMark), renderStep.js STENCIL_MARK:
// 'always', 'replace' with the reference, on both faces. WebGPU's pipeline takes the mode's whole stencil state (and keys
// it); WebGL's stencil system takes its compare and pass op. Pixi's own systems here, on fake renderers that log.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Geometry, GlStencilSystem, GpuProgram, PipelineSystem, State } from '../../src/vendor/pixi.min.js';
import { STENCIL_MARK, STENCIL_OFF } from '../../src/render/renderStep.js';

const WGSL = `
@vertex fn mainVert(@location(0) aPosition: vec2<f32>) -> @builtin(position) vec4<f32> {
  return vec4<f32>(aPosition, 0.0, 1.0);
}
@fragment fn mainFrag() -> @location(0) vec4<f32> {
  return vec4<f32>(1.0);
}
`;

test("WebGPU: the mark's pipeline compares always and replaces on both faces, a pipeline of its own; the colour mask as set", () => {
  const made = [];
  const device = {
    createShaderModule: (d) => ({ code: d.code }),
    createRenderPipeline: (d) => {
      made.push({ depthStencil: d.depthStencil, writeMask: d.fragment.targets[0].writeMask });
      return made[made.length - 1];
    },
  };
  const renderer = {
    state: { getColorTargets: (state, formats) => formats.map((format) => ({ format })) },
    renderTarget: { isFrontFaceInverted: () => false },
    shader: { getProgramData: () => ({ pipeline: 'layout' }) },
    limits: { supportsOverrideConstants: true },
  };
  const system = new PipelineSystem(renderer);
  system.contextChange({ device });
  system.setRenderTarget({
    colorAttachments: [{ texture: { format: 'bgra8unorm', source: { antialias: false } } }],
    depthStencilAttachment: { texture: { format: 'depth24plus-stencil8' }, depthReadOnly: false },
    flipY: false,
  });
  const geometry = new Geometry({ attributes: { aPosition: [0, 0, 1, 0, 1, 1] } });
  const program = new GpuProgram({
    vertex: { source: WGSL, entryPoint: 'mainVert' },
    fragment: { source: WGSL, entryPoint: 'mainFrag' },
    name: 'n299-mark',
  });
  const state = new State();
  state.blend = false;
  state.depthTest = false;
  state.depthMask = false;
  system.setStencilMode(STENCIL_OFF);
  const off = system.getPipeline(geometry, program, state);
  assert.equal(off.depthStencil.stencilFront, undefined, 'the stencil off: no stencil state');
  system.setStencilMode(STENCIL_MARK);
  system.setColorMask(0);
  const marked = system.getPipeline(geometry, program, state);
  assert.notEqual(marked, off, 'another pipeline under the mark');
  for (const face of ['stencilFront', 'stencilBack']) {
    assert.deepEqual(marked.depthStencil[face], { compare: 'always', passOp: 'replace' }, face);
  }
  assert.equal(marked.depthStencil.depthCompare, 'always', 'the depth test off as the State says');
  assert.equal(marked.writeMask, 0, 'no colour written');
});

test('WebGL: the mark sets the stencil test on, ALWAYS with the reference and REPLACE where it passes', () => {
  const calls = [];
  const gl = {
    ALWAYS: 'ALWAYS', NEVER: 'NEVER', EQUAL: 'EQUAL', NOTEQUAL: 'NOTEQUAL', LESS: 'LESS', LEQUAL: 'LEQUAL', GREATER: 'GREATER',
    GEQUAL: 'GEQUAL', KEEP: 'KEEP', ZERO: 'ZERO', REPLACE: 'REPLACE', INVERT: 'INVERT', INCR: 'INCR', DECR: 'DECR',
    INCR_WRAP: 'INCR_WRAP', DECR_WRAP: 'DECR_WRAP', STENCIL_TEST: 'STENCIL_TEST',
    enable: (c) => calls.push(`enable ${c}`),
    disable: (c) => calls.push(`disable ${c}`),
    stencilFunc: (f, r, m) => calls.push(`func ${f} ${r} ${m}`),
    stencilOp: (a, b, c) => calls.push(`op ${a} ${b} ${c}`),
  };
  const target = { stencilMode: STENCIL_OFF, stencilReference: 0 };
  const renderer = { renderTarget: { onRenderTargetChange: { add() {} }, getGpuRenderTarget: () => target } };
  const stencil = new GlStencilSystem(renderer);
  stencil.contextChange(gl);
  stencil.setStencilMode(STENCIL_MARK, 1);
  stencil.setStencilMode(STENCIL_OFF, 0);
  assert.deepEqual(calls, ['enable STENCIL_TEST', 'func ALWAYS 1 255', 'op KEEP KEEP REPLACE', 'disable STENCIL_TEST']);
});
