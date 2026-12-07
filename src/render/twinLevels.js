/**
 * E-596: the atlas's twin page (heights and normals: data, spriteMaps.js) with a point-sampled level chain. Pixel depth
 * reads a frame's heights at the level its atlas UV's rate asks for (pixelDepth.js twinLevel) rather than at level 0,
 * where a sprite drawn far out reads texels scattered across the page. A level never averages: each of its texels is one
 * texel of the level above, the first of its 2 x 2 block that holds a map (any byte not 0; else the block's first), so
 * heights and normals stay values the page holds. Every other reader keeps reading level 0.
 *
 * The page's bytes come back exactly through a WebGL 2 context of its own (the bitmap uploaded unpremultiplied, as the
 * renderer's own upload takes it, and read back): a 2D canvas would premultiply them, and the normal's byte in A would
 * eat the heights. The levels are made on the CPU once and uploaded by an upload method of their own on either backend.
 */
import { TextureSource } from '../vendor/pixi.min.js';

/** The upload method of the twin page's source (registerTwinLevelsUpload): its resource is { levels, widths, heights }. */
export const TWIN_LEVELS_UPLOAD = 'weedTwinLevels';

/**
 * The page's RGBA8 bytes as the GPU receives them (unpremultiplied), rows from the top.
 * @param {ImageBitmap} bitmap
 * @returns {Uint8Array}
 */
export function twinPageBytes(bitmap) {
  const w = bitmap.width;
  const h = bitmap.height;
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, antialias: false, depth: false, stencil: false });
  if (!gl) throw new Error('WeedJS: E-596 needs a WebGL 2 context to read the twin page');
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const bytes = new Uint8Array(w * h * 4);
  gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  gl.deleteFramebuffer(fb);
  gl.deleteTexture(tex);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return bytes;
}

/**
 * The level chain from level 0's bytes: every level down to 1 x 1 (a mipmap-complete texture on WebGL), each texel the
 * first of its block above that holds a map (any byte not 0), else the block's first. A level's sides are the one
 * above's halved and rounded down (WebGL's and WebGPU's level sizes): an odd side's last texel is in no block, and a
 * side of 1 stays 1.
 * @param {Uint8Array} bytes level 0, RGBA8, w x h
 * @param {number} w
 * @param {number} h
 * @returns {{ levels: Uint8Array[], widths: number[], heights: number[] }}
 */
export function twinPickLevels(bytes, w, h) {
  const levels = [bytes];
  const widths = [w];
  const heights = [h];
  let src = bytes;
  let sw = w;
  let sh = h;
  while (sw > 1 || sh > 1) {
    const dw = Math.max(1, sw >> 1);
    const dh = Math.max(1, sh >> 1);
    const dst = new Uint8Array(dw * dh * 4);
    for (let y = 0; y < dh; y++) {
      const y0 = Math.min(sh - 1, 2 * y);
      const y1 = Math.min(sh - 1, 2 * y + 1);
      for (let x = 0; x < dw; x++) {
        const x0 = Math.min(sw - 1, 2 * x);
        const x1 = Math.min(sw - 1, 2 * x + 1);
        let pick = (y0 * sw + x0) * 4;
        // The block's texels in order (top left, top right, bottom left, bottom right): the first that holds a map.
        const a = pick;
        const b = (y0 * sw + x1) * 4;
        const c = (y1 * sw + x0) * 4;
        const d = (y1 * sw + x1) * 4;
        if ((src[a] | src[a + 1] | src[a + 2] | src[a + 3]) !== 0) pick = a;
        else if ((src[b] | src[b + 1] | src[b + 2] | src[b + 3]) !== 0) pick = b;
        else if ((src[c] | src[c + 1] | src[c + 2] | src[c + 3]) !== 0) pick = c;
        else if ((src[d] | src[d + 1] | src[d + 2] | src[d + 3]) !== 0) pick = d;
        const o = (y * dw + x) * 4;
        dst[o] = src[pick];
        dst[o + 1] = src[pick + 1];
        dst[o + 2] = src[pick + 2];
        dst[o + 3] = src[pick + 3];
      }
    }
    levels.push(dst);
    widths.push(dw);
    heights.push(dh);
    src = dst;
    sw = dw;
    sh = dh;
  }
  return { levels, widths, heights };
}

/** WebGL 2: each level's bytes into its level (the renderer turned the premultiply off for this source's alpha mode). */
const glTwinLevelsUpload = {
  id: TWIN_LEVELS_UPLOAD,
  upload(source, glTexture, gl) {
    const r = source.resource;
    for (let l = 0; l < r.levels.length; l++) {
      gl.texImage2D(gl.TEXTURE_2D, l, gl.RGBA8, r.widths[l], r.heights[l], 0, gl.RGBA, gl.UNSIGNED_BYTE, r.levels[l]);
    }
    glTexture.width = r.widths[0];
    glTexture.height = r.heights[0];
  },
};

/** WebGPU: each level's bytes into its mip level. */
const gpuTwinLevelsUpload = {
  type: 'image',
  upload(source, gpuTexture, gpu) {
    const r = source.resource;
    for (let l = 0; l < r.levels.length; l++) {
      gpu.device.queue.writeTexture(
        { texture: gpuTexture, mipLevel: l },
        r.levels[l],
        { bytesPerRow: r.widths[l] * 4, rowsPerImage: r.heights[l] },
        { width: r.widths[l], height: r.heights[l] },
      );
    }
  },
};

/**
 * The twin page's upload method in a renderer's texture system (once; Pixi's systems keep their uploaders by method id).
 * @param {object} renderer Pixi's renderer (WebGL or WebGPU)
 */
export function registerTwinLevelsUpload(renderer) {
  const uploads = renderer?.texture?._uploads;
  if (!uploads || uploads[TWIN_LEVELS_UPLOAD]) return;
  uploads[TWIN_LEVELS_UPLOAD] = renderer.gpu ? gpuTwinLevelsUpload : glTwinLevelsUpload;
}

/**
 * The twin page's source with its point-sampled levels: data, nearest within and between levels, unpremultiplied.
 * @param {ImageBitmap} bitmap
 * @returns {TextureSource}
 */
export function twinLevelsSource(bitmap) {
  const w = bitmap.width;
  const h = bitmap.height;
  const resource = twinPickLevels(twinPageBytes(bitmap), w, h);
  const source = new TextureSource({
    resource,
    width: w,
    height: h,
    format: 'rgba8unorm',
    mipLevelCount: resource.levels.length,
    autoGenerateMipmaps: false,
    scaleMode: 'nearest',
    mipmapFilter: 'nearest',
    alphaMode: 'no-premultiply-alpha',
    label: 'weed-twin-levels',
  });
  source.uploadMethodId = TWIN_LEVELS_UPLOAD;
  return source;
}
