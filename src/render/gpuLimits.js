/**
 * The GPU's own limits that size a scene (the keyed statics table: rendererBackend.js keyedStaticsMax; the light-data
 * texture's width: textureSideMax), read where they are known: on the page before the queue is sized, only for a scene
 * past the portable limits (gpuLimitsForScene; the
 * renderer's GPU lives in a worker that starts with the page's load), and at the renderer's device once it exists
 * (limitsOfRenderer, which checks the page's read).
 * The shape is { maxStorageBytes, maxBufferBytes, maxTextureSize }; a field the GPU does not report is 0.
 */

import { webGpuAdapterOptions } from './webgpu/requestGpuDevice.js';

/** WebGPU's adapter limits, or the device's: the storage binding, the buffer size and the largest 2D texture side. */
export function limitsOfWebGpu(limits) {
  if (!limits) return null;
  return {
    maxStorageBytes: Number(limits.maxStorageBufferBindingSize) || 0,
    maxBufferBytes: Number(limits.maxBufferSize) || 0,
    maxTextureSize: Number(limits.maxTextureDimension2D) || 0,
  };
}

/** A WebGL context's limits: MAX_TEXTURE_SIZE (WebGL has no storage buffers). */
export function limitsOfGl(gl) {
  if (!gl || typeof gl.getParameter !== 'function') return null;
  return { maxStorageBytes: 0, maxBufferBytes: 0, maxTextureSize: Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0 };
}

/**
 * The limits of the device Pixi drew with.
 * @param {object|null|undefined} renderer Pixi's renderer
 * @param {boolean} webgpu
 * @returns {{ maxStorageBytes: number, maxBufferBytes: number, maxTextureSize: number }|null}
 */
export function limitsOfRenderer(renderer, webgpu) {
  return webgpu ? limitsOfWebGpu(renderer?.gpu?.device?.limits) : limitsOfGl(renderer?.gl);
}

import { keyedStaticsMax, textureSideMax, RENDERER_BACKEND_WEBGPU, normalizeRendererBackend } from './rendererBackend.js';

/**
 * The GPU's limits for a scene that needs `rows` statics rows and `lights` columns of the light-data texture: null while
 * the portable limits hold both (the GPU is not asked: a context or an adapter request on every load costs the start-up),
 * else what the page's probe reads.
 * @param {object} config the scene's config
 * @param {{ rows: number, lights: number }} need the statics rows (sceneSharedBuffers.js staticsRowsNeeded) and the lights
 *   (lighting.maxLights as set, or the LightEmitters the scene holds when it is automatic: lightsWanted)
 * @param {(webgpu: boolean) => Promise<object|null>} [probe] probeGpuLimits (a test's counts its calls)
 */
export async function gpuLimitsForScene(config, need, probe = probeGpuLimits) {
  if (need.rows <= keyedStaticsMax(config, null) && need.lights <= textureSideMax(config, null)) return null;
  return probe(normalizeRendererBackend(config?.renderer?.backend) === RENDERER_BACKEND_WEBGPU);
}

/**
 * The limits of the GPU the renderer will draw with, asked on the page: WebGPU's adapter (the same power preference the
 * renderer's device asks, requestGpuDevice.js), or a WebGL context made for the question and lost at once. Null where
 * the page cannot ask (no WebGPU, no context, a test): the caller then counts the portable limits.
 * @param {boolean} webgpu
 * @returns {Promise<{ maxStorageBytes: number, maxBufferBytes: number, maxTextureSize: number }|null>}
 */
export async function probeGpuLimits(webgpu) {
  try {
    if (webgpu) {
      const gpu = globalThis.navigator?.gpu;
      if (!gpu || typeof gpu.requestAdapter !== 'function') return null;
      const adapter = await gpu.requestAdapter(webGpuAdapterOptions('high-performance'));
      return adapter ? limitsOfWebGpu(adapter.limits) : null;
    }
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(1, 1)
      : (typeof document !== 'undefined' ? document.createElement('canvas') : null);
    const gl = canvas ? canvas.getContext('webgl2', { powerPreference: 'high-performance' }) : null;
    if (!gl) return null;
    const limits = limitsOfGl(gl);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return limits;
  } catch {
    return null;
  }
}
