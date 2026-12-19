import { TextureSource } from '../vendor/pixi.min.js';

/**
 * N-303 (CR-17): an rgba32float data texture the shaders sample texel by texel (nearest, clamped, no mipmaps), written
 * by the engine itself: writeRgba32Float on WebGPU ('external': Pixi does not upload it), the worker's
 * PixiGpuRecording.uploadRgba32FloatGl on WebGL.
 * @param {Float32Array} resource its texels, 4 floats each
 * @param {number} width
 * @param {number} height
 * @param {boolean} useWebGpu
 * @param {string} [label]
 */
export function rgba32FloatSource(resource, width, height, useWebGpu, label) {
  const options = {
    resource,
    width,
    height,
    format: 'rgba32float',
    scaleMode: 'nearest',
    addressMode: 'clamp-to-edge',
    autoGenerateMipmaps: false,
  };
  if (label !== undefined) options.label = label;
  const source = TextureSource.from(options);
  source.uploadMethodId = useWebGpu ? 'external' : 'unknown';
  return source;
}
