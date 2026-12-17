/**
 * The end of the renderer worker's module in a --no-draw run (runIntegratedWorkerBenchmark.mjs): every call that makes pixels
 * does nothing, on WebGL and on WebGPU. A machine without a GPU then times the workers, Pixi's uploads and state calls among
 * them, and not a software rasterizer on the same cores. Chromium's --disable-gl-drawing-for-tests is not enough: with it
 * SwiftShader still drew on Linux (bunnyMark drew four times the frames in a canvas of a sixteenth of the pixels).
 */
export const NO_DRAW_SOURCE = `{
  const none = () => {};
  const off = (proto, names) => {
    for (const name of names) if (proto && name in proto) Object.defineProperty(proto, name, { value: none, configurable: true, writable: true });
  };
  const gl = globalThis.WebGL2RenderingContext?.prototype;
  off(gl, ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'clear', 'clearBufferfv',
    'clearBufferfi', 'clearBufferiv', 'clearBufferuiv', 'blitFramebuffer', 'generateMipmap']);
  if (gl) {
    const getExtension = gl.getExtension;
    gl.getExtension = function (name) {
      const ext = getExtension.call(this, name);
      if (ext && /draw/i.test(name)) {
        for (const key in ext) if (typeof ext[key] === 'function' && /^(multi)?draw/i.test(key)) ext[key] = none;
      }
      return ext;
    };
  }
  off(globalThis.GPURenderPassEncoder?.prototype, ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect']);
  off(globalThis.GPURenderBundleEncoder?.prototype, ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect']);
  off(globalThis.GPUComputePassEncoder?.prototype, ['dispatchWorkgroups', 'dispatchWorkgroupsIndirect']);
}`;

/**
 * The page's init script for --no-draw on a bundle. The bundle's renderer is a classic worker made from a Blob of its
 * embedded source, which the server's append to /src/workers/pixiWorker.js never reaches: on a machine without a GPU it
 * drew on SwiftShader, on the cores the other workers time (2026-12-14, GitHub VMs: predatorCrowd's bundle side drew
 * 3 frames in 8 s, its sources' side 477, and every worker read slower). Each JavaScript Blob the page makes from strings
 * (the bundle's workers, worker_common, Box2D's host) ends with NO_DRAW_SOURCE; in a worker that draws nothing it changes
 * nothing.
 */
export const NO_DRAW_BUNDLE_INIT = `{
  const NativeBlob = globalThis.Blob;
  const end = ${JSON.stringify(`\n;${NO_DRAW_SOURCE}\n`)};
  globalThis.Blob = class Blob extends NativeBlob {
    constructor(parts, options) {
      const js = Array.isArray(parts) && parts.length > 0 && parts.every((p) => typeof p === 'string') && /javascript/.test(String(options?.type));
      super(js ? [...parts, end] : parts, options);
    }
  };
}`;
