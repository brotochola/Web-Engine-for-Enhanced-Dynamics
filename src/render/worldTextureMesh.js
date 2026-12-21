// One world rectangle. The engine vertex passes world position through.
// The scene fragment samples pictures by name. The camera moves the mesh.

import {
  Buffer,
  BufferUsage,
  Geometry,
  Mesh,
  Shader,
  GlProgram,
  GpuProgram,
  TextureSource,
} from '../vendor/pixi.min.js';
import { bytesPerTexel } from '../core/layerTextureUpload.js';
import { isFloatFormat } from './sharedTextureUpload.js';
import { gpuStageF, gpuStageVF, pixiGroupsGpuLayout, pixiGroupsLayout } from './webgpu/pixiMeshWgsl.js';
import { pinGpuTexture } from './webgpu/pinGpuTexture.js';
import { buildWorldRectWgsl, findWgslUseBeforeDeclare } from './webgpu/wgslPrelude.js';

const VERT_GLSL = `#version 300 es
in vec2 aPosition;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
out vec2 vWorld;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vWorld = aPosition;
}
`;

function sampleType(format) {
  if (format === 'r8uint' || format === 'rgba8uint') return 'uint';
  if (format === 'rgba8unorm' || format === 'bgra8unorm') return 'float';
  return 'unfilterable-float';
}

export function createSharedTextureSource(spec, renderer, useWebGpu) {
  const w = spec.width | 0;
  const h = spec.height | 0;
  const bpp = bytesPerTexel(spec.format);
  // N-127: a float picture's first contents are floats: WebGL allocates it with a FLOAT upload, which takes no bytes.
  const bytes = Math.max(4, w * h * bpp);
  const source = TextureSource.from({
    resource: isFloatFormat(spec.format) ? new Float32Array(bytes >> 2) : new Uint8Array(bytes),
    width: Math.max(1, w),
    height: Math.max(1, h),
    format: spec.format || 'r8unorm',
    scaleMode: 'nearest',
    addressMode: 'clamp-to-edge',
    autoGenerateMipmaps: false,
    alphaMode: 'no-premultiply-alpha',
  });
  source.autoGarbageCollect = false;
  const device = renderer && renderer.gpu && renderer.gpu.device;
  if (useWebGpu && device && w > 0 && h > 0) {
    const gpuTex = device.createTexture({
      label: spec.name || 'shared-picture',
      size: { width: w, height: h },
      format: spec.format || 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
    });
    pinGpuTexture(renderer, source, gpuTex);
    source.uploadMethodId = 'external';
  }
  return source;
}

/**
 * A worldRect layer's shader over the engine's vertex: its fragment, its uniforms (uniformDefs, or `sharedUniforms`: another
 * shader's UniformGroup, so both read the same values) and its pictures by name.
 * @param {{ useWebGpu: boolean, fragmentSource: string, uniformDefs?: object, sharedUniforms?: object|null, uniformMap?: object,
 *   uniformTypes?: object, pictures?: Array<{ name: string, format: string, source: object }>, name?: string }} opts
 */
export function createWorldRectShader(opts) {
  const pictures = opts.pictures || [];
  const uniforms = opts.sharedUniforms || opts.uniformDefs || {};
  if (opts.useWebGpu) {
    const wgsl = buildWorldRectWgsl(
      opts.fragmentSource,
      opts.uniformMap,
      opts.uniformTypes,
      pictures,
    );
    const early = findWgslUseBeforeDeclare(wgsl);
    if (early.length) {
      throw new Error(
        early.map((e) => `'${e.name}' used before declaration (line ${e.line})`).join('; '),
      );
    }
    const vf = gpuStageVF();
    const f = gpuStageF();
    const layout2 = { customUniforms: 0 };
    const gpuGroup = [{ binding: 0, visibility: vf, buffer: { type: 'uniform' } }];
    const resources = { customUniforms: uniforms };
    for (let i = 0; i < pictures.length; i++) {
      const pic = pictures[i];
      layout2[pic.name] = i + 1;
      gpuGroup.push({
        binding: i + 1,
        visibility: f,
        texture: { sampleType: sampleType(pic.format), viewDimension: '2d', multisampled: false },
      });
      resources[pic.name] = pic.source;
    }
    const gpuProgram = GpuProgram.from({
      name: opts.name || 'world-rect',
      vertex: { source: wgsl, entryPoint: 'mainVert' },
      fragment: { source: wgsl, entryPoint: 'mainFrag' },
      layout: pixiGroupsLayout(layout2),
      gpuLayout: [
        ...pixiGroupsGpuLayout(),
        gpuGroup,
      ],
    });
    return new Shader({ gpuProgram, resources });
  }
  const resources = { customUniforms: uniforms };
  for (let i = 0; i < pictures.length; i++) resources[pictures[i].name] = pictures[i].source;
  const glProgram = GlProgram.from({
    name: opts.name || 'world-rect',
    vertex: VERT_GLSL,
    fragment: opts.fragmentSource,
  });
  return new Shader({ glProgram, resources });
}

export function createWorldRectMesh(opts) {
  const shader = createWorldRectShader(opts);
  const worldW = opts.worldW | 0;
  const worldH = opts.worldH | 0;
  const geometry = new Geometry({
    attributes: {
      aPosition: [0, 0, worldW, 0, worldW, worldH, 0, worldH],
    },
    indexBuffer: [0, 1, 2, 0, 2, 3],
  });
  const mesh = new Mesh({ geometry, shader });
  mesh.eventMode = 'none';
  mesh.cullable = false;
  return { mesh, shader };
}

/**
 * E-703: the mesh that paints a scrolled target's strips (worldRectCache.js writeWorldRectStrips): the layer's shader over
 * two world-space quads written every scroll. Its own geometry and buffer, released by destroyWorldRectStripMesh.
 * @param {Shader} shader the layer's (shared, not released here)
 * @param {number} floats the quads' floats (WORLD_RECT_STRIP_FLOATS)
 */
export function createWorldRectStripMesh(shader, floats) {
  const positions = new Float32Array(floats);
  const buffer = new Buffer({ data: positions, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'weed-world-rect-strips' });
  const geometry = new Geometry({
    attributes: { aPosition: { buffer, format: 'float32x2', stride: 8, offset: 0 } },
    indexBuffer: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7],
  });
  const mesh = new Mesh({ geometry, shader });
  mesh.eventMode = 'none';
  mesh.cullable = false;
  return { mesh, geometry, buffer, positions };
}

/** E-703: a strip mesh let go: the mesh, its geometry and its buffer (the layer's shader stays with the layer). */
export function destroyWorldRectStripMesh(strips) {
  strips.mesh.destroy(false);
  strips.geometry.destroy();
  strips.buffer.destroy();
}
