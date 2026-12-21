// Copy a rectangle of a shared array into a picture.
// WebGL 2 uses texSubImage2D. WebGPU packs rows when the card requires it.
// N-127: on WebGL a float picture's bytes go up as floats (a FLOAT upload takes a Float32Array, its offset in floats),
// and a one-channel picture as RED whatever its texel's size (r32float too).

import { bytesPerTexel } from '../core/layerTextureUpload.js';

const ALIGN = 256;

let scratchBuf = null;

// WebGPU's writeTexture arguments, reused (the queue reads them during the call). The rectangle's corner is the
// destination's origin: an x and y in the copy's size are not WebGPU's and were ignored, so every rectangle went up at
// (0, 0) of the picture (an explosion's scorch drawn at the world's top left).
const GPU_DEST = { texture: null, origin: { x: 0, y: 0 } };
const GPU_LAYOUT = { offset: 0, bytesPerRow: 0, rowsPerImage: 0 };
const GPU_SIZE = { width: 0, height: 0 };

function writeGpuRect(device, texture, data, offset, bytesPerRow, x, y, w, h) {
  GPU_DEST.texture = texture;
  GPU_DEST.origin.x = x;
  GPU_DEST.origin.y = y;
  GPU_LAYOUT.offset = offset;
  GPU_LAYOUT.bytesPerRow = bytesPerRow;
  GPU_LAYOUT.rowsPerImage = h;
  GPU_SIZE.width = w;
  GPU_SIZE.height = h;
  device.queue.writeTexture(GPU_DEST, data, GPU_LAYOUT, GPU_SIZE);
  GPU_DEST.texture = null;
}

function rowOffset(width, y, x, bpp) {
  return (y * width + x) * bpp;
}

/**
 * Pack dirty rows so bytesPerRow is a multiple of 256.
 * `scratchIn` is reused by the caller. The returned `buffer` is that storage;
 * `packed` is the exact view writeTexture should take.
 */
export function packTextureRows(bytes, width, bpp, x, y, w, h, scratchIn) {
  const tight = w * bpp;
  const bytesPerRow = Math.ceil(tight / ALIGN) * ALIGN;
  const need = bytesPerRow * h;
  let dst = scratchIn;
  if (!dst || dst.length < need) dst = new Uint8Array(need);
  for (let row = 0; row < h; row++) {
    const src = rowOffset(width, y + row, x, bpp);
    dst.set(bytes.subarray(src, src + tight), row * bytesPerRow);
  }
  return { packed: dst.subarray(0, need), bytesPerRow, buffer: dst };
}

/** N-127: whether a picture's texels are floats. */
export function isFloatFormat(format) {
  return format === 'r32float' || format === 'rgba32float';
}

/** N-127: the picture's bytes as floats, the same memory (a float picture's bytes start on a float). */
function floatView(bytes) {
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2);
}

/**
 * @param {object} opts
 * @param {boolean} opts.useWebGpu
 * @param {object} [opts.device]
 * @param {WebGL2RenderingContext} [opts.gl]
 * @param {object} [opts.renderer]
 * @param {object} [opts.source] Pixi texture source (WebGL)
 * @param {GPUTexture} [opts.gpuTexture]
 * @param {Uint8Array} opts.bytes
 * @param {number} opts.width
 * @param {number} opts.height
 * @param {string} opts.format
 * @param {{x:number,y:number,w:number,h:number}} opts.rect
 */
export function uploadSharedImage(opts) {
  const bpp = bytesPerTexel(opts.format);
  const width = opts.width | 0;
  const height = opts.height | 0;
  const bytes = opts.bytes;
  let x = opts.rect.x | 0;
  let y = opts.rect.y | 0;
  let w = opts.rect.w | 0;
  let h = opts.rect.h | 0;
  if (w < 1 || h < 1) return;
  if (x < 0) x = 0;
  if (y < 0) y = 0;
  if (x + w > width) w = width - x;
  if (y + h > height) h = height - y;
  if (w < 1 || h < 1) return;

  if (opts.useWebGpu) {
    const texture = opts.gpuTexture;
    const device = opts.device;
    if (!texture || !device) return;
    const rowBytes = width * bpp;
    const direct = x === 0 && w === width && rowBytes % ALIGN === 0 && (y * rowBytes) % ALIGN === 0;
    if (direct) {
      writeGpuRect(device, texture, bytes, y * rowBytes, rowBytes, 0, y, w, h);
      return;
    }
    const packed = packTextureRows(bytes, width, bpp, x, y, w, h, scratchBuf);
    scratchBuf = packed.buffer;
    writeGpuRect(device, texture, packed.packed, 0, packed.bytesPerRow, x, y, w, h);
    return;
  }

  const gl = opts.gl;
  const source = opts.source;
  const renderer = opts.renderer;
  if (!gl || !source || !renderer) return;
  const texSys = renderer.texture;
  if (!opts.glReady) {
    source.update();
    opts.glReady = true;
  }
  if (!texSys) return;
  if (typeof texSys.bind === 'function') texSys.bind(source, 0);
  else if (typeof texSys.bindSource === 'function') texSys.bindSource(source, 0);
  const glSource = typeof texSys.getGlSource === 'function' ? texSys.getGlSource(source) : null;
  if (!glSource || !glSource.texture) {
    source.update();
    return;
  }
  const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
  gl.bindTexture(gl.TEXTURE_2D, glSource.texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, width);
  // The bytes as they are, as WebGPU's writeTexture copies them: Pixi leaves the premultiply on after a texture of its
  // default alphaMode (a render target made or resized).
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  const float = isFloatFormat(opts.format);
  const oneChannel = opts.format === 'r32float' || bpp === 1;
  const offset = rowOffset(width, y, x, bpp);
  gl.texSubImage2D(
    gl.TEXTURE_2D,
    0,
    x,
    y,
    w,
    h,
    oneChannel ? gl.RED : gl.RGBA,
    float ? gl.FLOAT : gl.UNSIGNED_BYTE,
    float ? floatView(bytes) : bytes,
    float ? offset >> 2 : offset,
  );
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  gl.bindTexture(gl.TEXTURE_2D, prev);
}
