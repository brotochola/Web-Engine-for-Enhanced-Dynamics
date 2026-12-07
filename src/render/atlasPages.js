/**
 * DX-ONEPATH step 5: the bigAtlas as one texture array, a layer a page. Every program that reads the atlas binds the
 * array (a GLSL `sampler2DArray`, a WGSL `texture_2d_array`) and reads a frame on its page: the texture table keeps the
 * page over the frame's trim x (instancedSpriteBatch.js TEX_LUT_PAGE_STRIDE), the vertex shaders take it out and pass it
 * on in vTileInv.z (weedAt / weedPage, shaderChunks.js). One bind and one draw whatever the pages.
 *
 * The pages are uploaded as Pixi uploads the one picture it had (premultiplied on the way, the same levels made after):
 * an upload method of our own (ATLAS_PAGES_UPLOAD) in each renderer's texture system, over the pages' bitmaps.
 */
import { TextureSource } from '../vendor/pixi.min.js';

/** The atlas's view: an array, one layer a page (a 1-layer atlas too, so every program has one form). */
export const ATLAS_VIEW = '2d-array';

/** The upload method of the atlas's source (registerAtlasPagesUpload): its resource is the pages' bitmaps. */
export const ATLAS_PAGES_UPLOAD = 'weedAtlasPages';

/**
 * WebGL 2: the pages into the layers of level 0, premultiplied as Pixi's ImageSource has the GL do it on upload; Pixi then
 * makes the levels (generateMipmap over the array). A page smaller than the array leaves the rest of its layer at 0.
 */
const glAtlasPagesUpload = {
  id: ATLAS_PAGES_UPLOAD,
  upload(source, glTexture, gl) {
    const pages = source.resource;
    const width = source.pixelWidth;
    const height = source.pixelHeight;
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, glTexture.internalFormat, width, height, pages.length, 0, glTexture.format, glTexture.type, null);
    // Pixi turned the premultiply off for an array (GlTextureSystem.onSourceUpdate) and keeps that state cached: on for
    // the pages, off again after.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, page.width, page.height, 1, glTexture.format, glTexture.type, page);
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    glTexture.width = width;
    glTexture.height = height;
  },
};

/** WebGPU: each page into its layer, premultiplied as Pixi's image upload copies it; Pixi's generator makes each layer's levels. */
const gpuAtlasPagesUpload = {
  type: 'image',
  upload(source, gpuTexture, gpu) {
    const pages = source.resource;
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      gpu.device.queue.copyExternalImageToTexture(
        { source: page },
        { texture: gpuTexture, origin: { x: 0, y: 0, z: i }, premultipliedAlpha: true },
        { width: Math.min(page.width, gpuTexture.width), height: Math.min(page.height, gpuTexture.height) },
      );
    }
  },
};

/**
 * The atlas's upload method in a renderer's texture system (once; Pixi's systems keep their uploaders by method id).
 * @param {object} renderer Pixi's renderer (WebGL or WebGPU)
 */
export function registerAtlasPagesUpload(renderer) {
  const uploads = renderer?.texture?._uploads;
  if (!uploads || uploads[ATLAS_PAGES_UPLOAD]) return;
  uploads[ATLAS_PAGES_UPLOAD] = renderer.gpu ? gpuAtlasPagesUpload : glAtlasPagesUpload;
}

/**
 * The atlas's source over its pages' bitmaps: an array of the largest page's size, a layer a page, with the style and
 * the levels the one picture had (the worker's atlasScaleMode, mipmaps and atlasMipmapFilter, E-595).
 * @param {ImageBitmap[]} pages
 * @param {{ scaleMode: string, mipmaps: boolean, mipmapFilter: 'linear' | 'nearest' }} opts
 */
export function atlasPagesSource(pages, { scaleMode, mipmaps, mipmapFilter }) {
  let width = 1;
  let height = 1;
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].width > width) width = pages[i].width;
    if (pages[i].height > height) height = pages[i].height;
  }
  const source = new TextureSource({
    resource: pages,
    width,
    height,
    viewDimension: ATLAS_VIEW,
    arrayLayerCount: Math.max(1, pages.length),
    autoGenerateMipmaps: mipmaps,
    scaleMode,
    mipmapFilter,
    label: 'weed-atlas',
  });
  source.uploadMethodId = ATLAS_PAGES_UPLOAD;
  return source;
}

/** The white 1-layer array every atlas reader binds before the atlas loads (Texture.WHITE's twin as an array). */
let whiteAtlas = null;
export function whiteAtlasSource() {
  if (whiteAtlas !== null) return whiteAtlas;
  whiteAtlas = new TextureSource({
    resource: new Uint8Array([255, 255, 255, 255]),
    width: 1,
    height: 1,
    format: 'rgba8unorm',
    viewDimension: ATLAS_VIEW,
    arrayLayerCount: 1,
    alphaMode: 'premultiplied-alpha',
    label: 'weed-atlas-white',
  });
  whiteAtlas.uploadMethodId = 'buffer';
  return whiteAtlas;
}
