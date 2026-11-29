import { test } from 'node:test';
import assert from 'node:assert/strict';

import { gpuParticleGpuProgram, gpuParticleStorageWgsl } from '../../src/render/gpuParticleBatch.js';
import { Buffer, Geometry, GpuEncoderSystem, GpuProgram, PipelineSystem } from '../../src/vendor/pixi.min.js';
import { readEngineShader } from './engineShaderSources.mjs';

// N-470: Pixi's WebGPU encoder binds a draw's vertex buffers by the attribute names PipelineSystem.getBufferNamesToBind
// gives, cached by the geometry's layout and the program's attribute locations (scripts/buildPixi.mjs
// attributeNamesKeyed). A GPU particle layer reading its records from storage (E-570) draws a mesh whose one attribute
// is aQuad, laid out as a screen quad's aPosition: the barrio on WebGPU threw in every frame
// ("Cannot read properties of undefined (reading 'buffer')" in setGeometry). Pixi's own encoder and pipeline system
// here, a fake pass that logs what is bound.

const QUAD_WGSL = `
@vertex fn mainVert(@location(0) aPosition: vec2<f32>) -> @builtin(position) vec4<f32> {
  return vec4<f32>(aPosition, 0.0, 1.0);
}
@fragment fn mainFrag() -> @location(0) vec4<f32> {
  return vec4<f32>(1.0);
}
`;

const quadProgram = () =>
  new GpuProgram({
    vertex: { source: QUAD_WGSL, entryPoint: 'mainVert' },
    fragment: { source: QUAD_WGSL, entryPoint: 'mainFrag' },
    name: 'n470-quad',
  });

/** The GPU particle layer's WebGPU program as the batch makes it where its rings fit a storage buffer. */
const particleProgram = () =>
  gpuParticleGpuProgram(GpuProgram, gpuParticleStorageWgsl(readEngineShader('gpuParticle.wgsl')), 'mainFrag', 'n470-particles', true);

/** A geometry of one float32x2 attribute, 8 bytes a vertex, as the screen quads and the particles' stand-in mesh are. */
const oneAttribute = (name, label) =>
  new Geometry({
    attributes: { [name]: { buffer: new Buffer({ data: new Float32Array(8), label }), format: 'float32x2', stride: 8, offset: 0 } },
    indexBuffer: [0, 1, 2, 0, 2, 3],
  });

/** Pixi's encoder over its pipeline system, drawing into a pass that logs each vertex buffer set: [slot, label]. */
function encoderOf() {
  const bound = [];
  const renderer = {
    pipeline: new PipelineSystem({}),
    buffer: { updateBuffer: (buffer) => ({ label: buffer.descriptor.label }) },
  };
  const encoder = new GpuEncoderSystem(renderer);
  encoder.renderPassEncoder = {
    setVertexBuffer: (slot, gpuBuffer) => bound.push([slot, gpuBuffer.label]),
    setIndexBuffer() {},
  };
  return { encoder, bound, pipeline: renderer.pipeline };
}

test('N-470: a GPU particle layer drawn from storage after a screen quad binds its own corners, and the other way round', () => {
  {
    const { encoder, bound } = encoderOf();
    encoder.setGeometry(oneAttribute('aPosition', 'quad'), quadProgram());
    encoder.setGeometry(oneAttribute('aQuad', 'corners'), particleProgram());
    assert.deepEqual(bound, [[0, 'quad'], [0, 'corners']]);
  }
  {
    const { encoder, bound } = encoderOf();
    encoder.setGeometry(oneAttribute('aQuad', 'corners'), particleProgram());
    encoder.setGeometry(oneAttribute('aPosition', 'quad'), quadProgram());
    assert.deepEqual(bound, [[0, 'corners'], [0, 'quad']]);
  }
});

test('N-470: geometries laid out alike under one program still share the buffer names Pixi cached', () => {
  const { pipeline } = encoderOf();
  const program = quadProgram();
  const first = pipeline.getBufferNamesToBind(oneAttribute('aPosition', 'a'), program);
  assert.deepEqual(first, ['aPosition']);
  assert.equal(pipeline.getBufferNamesToBind(oneAttribute('aPosition', 'b'), quadProgram()), first, 'one entry for both');
});
