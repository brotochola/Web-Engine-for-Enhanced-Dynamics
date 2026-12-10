// SST-5: what the page needs from an atlas's pixels besides the renderer's texture, read from pixels instead of from a 2D
// canvas of the whole atlas on the page: the decal textures (every frame's RGBA, as the page once read them from it)
// and, for a bake from before H-EDGE, each frame's texels (frameBase.js fillFrameTexels). Plain functions on RGBA arrays:
// the atlas worker (src/workers/atlasWorker.js) runs them, and the page when it has no worker.

import { fillFrameTexels } from '../../render/frameBase.js';

/**
 * A rectangle of RGBA pixels, as a canvas's getImageData returns it: what lies outside the read region is transparent.
 * @param {{ data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixels a region of an image
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @returns {Uint8ClampedArray} w × h × 4 bytes
 */
export function cutPixels(pixels, x, y, w, h) {
  const width = Math.max(0, w | 0);
  const height = Math.max(0, h | 0);
  const out = new Uint8ClampedArray(width * height * 4);
  const iw = pixels.width;
  const x0 = Math.max(x, pixels.x);
  const x1 = Math.min(x + width, pixels.x + iw);
  if (x1 <= x0) return out;
  const y0 = Math.max(y, pixels.y);
  const y1 = Math.min(y + height, pixels.y + pixels.height);
  const data = pixels.data;
  for (let row = y0; row < y1; row++) {
    const from = ((row - pixels.y) * iw + (x0 - pixels.x)) * 4;
    out.set(data.subarray(from, from + (x1 - x0) * 4), ((row - y) * width + (x0 - x)) * 4);
  }
  return out;
}

/**
 * The frame a sheet's picture was cut from, when its exporter trimmed it (TexturePacker's trimmed, spriteSourceSize and
 * sourceSize): its size, and where the picture lies in it. The picture itself when it was not trimmed.
 * @param {{ frame: { w: number, h: number }, spriteSourceSize?: { x: number, y: number }, sourceSize?: { w: number, h: number } }} frameData
 * @returns {{ x: number, y: number, w: number, h: number }}
 */
export function exportedFrame({ frame, spriteSourceSize: at, sourceSize: size }) {
  if (!at || !size || !(at.x >= 0 && at.y >= 0 && size.w >= at.x + frame.w && size.h >= at.y + frame.h)) {
    return { x: 0, y: 0, w: frame.w, h: frame.h };
  }
  return { x: at.x, y: at.y, w: size.w, h: size.h };
}

/**
 * The textureId of each single frame of an atlas, by its name: past its A animations' (0 … A − 1), A, A + 1, … in the
 * json's order. What a decal, a particle or a mesh that names a frame holds (SpriteSheetRegistry.getTextureId).
 * @param {{ frames?: Record<string, object>, animations?: Record<string, string[]> }} json
 * @param {number} [last] the last id to give: a component's column holds COLUMN_ANIMATION_INDEX_MAX (frameIds.js), a decal any
 * @returns {Record<string, number>}
 */
export function frameTextureIds(json, last = Infinity) {
  const frames = json.frames || {};
  const ids = {};
  let id = Object.keys(json.animations || {}).length;
  if (id > last) return ids;
  for (const name of Object.keys(frames)) {
    if (!frames[name]) continue;
    ids[name] = id++;
    if (id > last) break;
  }
  return ids;
}

/**
 * The decal textures of an atlas, by textureId: ids 0 … A − 1 each animation's
 * first frame (an animation without frames, or whose first frame is not in the json, has none), then every single frame's
 * (frameTextureIds). Each frame is read once: an animation's id shares its first frame's pixels (the same
 * ArrayBuffer under both ids; nothing writes them, and a structured clone keeps one copy).
 * @param {{ frames: Record<string, { frame: { x: number, y: number, w: number, h: number }, page?: number }>, animations: Record<string, string[]> }} json
 * @param {(x: number, y: number, w: number, h: number, page: number) => Uint8ClampedArray} readRect the atlas's pixels in a
 *   rectangle of a page (DX-ONEPATH step 5: the frame's, 0 without one; getImageData's, un-premultiplied), w × h × 4 bytes
 * @returns {{ textures: Record<number, { width: number, height: number, rgba: ArrayBuffer }>, frameNameToId: Record<string, number> }}
 */
export function decalTexturesFrom(json, readRect) {
  const frames = json.frames || {};
  const animations = json.animations || {};
  const animationNames = Object.keys(animations);
  const textures = {};
  const frameNameToId = frameTextureIds(json);
  /** @type {Map<string, ArrayBuffer>} */
  const read = new Map();
  const pixelsOf = (name, frame, page) => {
    let rgba = read.get(name);
    if (rgba === undefined) {
      rgba = readRect(frame.x, frame.y, frame.w, frame.h, page | 0).buffer;
      read.set(name, rgba);
    }
    return rgba;
  };
  for (const [frameName, frameTextureId] of Object.entries(frameNameToId)) {
    const { frame, page } = frames[frameName];
    textures[frameTextureId] = { width: frame.w, height: frame.h, rgba: pixelsOf(frameName, frame, page) };
  }
  for (let textureId = 0; textureId < animationNames.length; textureId++) {
    const frameList = animations[animationNames[textureId]];
    if (!frameList || frameList.length === 0) continue;
    const frameData = frames[frameList[0]];
    if (!frameData) continue;
    const frame = frameData.frame;
    textures[textureId] = { width: frame.w, height: frame.h, rgba: pixelsOf(frameList[0], frame, frameData.page) };
  }
  return { textures, frameNameToId };
}

/** The ArrayBuffers of a set of decal textures, each once (a transfer list may not name one twice). */
export function decalTextureBuffers(textures) {
  const set = new Set();
  for (const t of Object.values(textures || {})) if (t && t.rgba) set.add(t.rgba);
  return [...set];
}

/**
 * Whether a baked atlas's json lacks frame texels its pixels must give (fillFrameTexels: a bake from before H-EDGE).
 * @param {{ frames?: Record<string, { frame?: object, base?: object }>, meta?: { maps?: boolean } }} json
 */
export function needsFrameTexels(json) {
  const frames = json?.frames;
  if (!frames || json.meta?.maps === true) return false;
  for (const f of Object.values(frames)) {
    if (f && f.frame && (typeof f.base?.texels !== 'number' || typeof f.base?.solidTexels !== 'number')) return true;
  }
  return false;
}

/**
 * fillFrameTexels on a copy of the frames, returning only what it wrote: { name: [texels, solidTexels, solidRect] } for each
 * frame it filled (solidRect null without one), which applyFrameTexels writes into the json on the other side of a postMessage.
 * @param {{ frames: object, meta?: object }} json
 * @param {(page: number) => { data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixelsOf a
 *   whole page of the atlas (DX-ONEPATH step 5)
 * @returns {Record<string, [number, number, number[]|null]>}
 */
export function frameTexelsFrom(json, pixelsOf) {
  const frames = {};
  for (const [name, f] of Object.entries(json.frames || {})) frames[name] = f ? { frame: f.frame, page: f.page, base: f.base } : f;
  fillFrameTexels({ frames, meta: { maps: json.meta?.maps } }, pixelsOf);
  const out = {};
  for (const [name, f] of Object.entries(frames)) {
    const orig = json.frames[name];
    if (f && f.base && f.base !== orig.base) out[name] = [f.base.texels, f.base.solidTexels, f.base.solidRect ?? null];
  }
  return out;
}

/**
 * Write frameTexelsFrom's result into an atlas json, as fillFrameTexels would have.
 * @returns {number} the frames written
 */
export function applyFrameTexels(json, texels) {
  let n = 0;
  for (const [name, [t, solid, rect]] of Object.entries(texels || {})) {
    const f = json.frames?.[name];
    if (!f) continue;
    f.base = { ...(f.base || {}), texels: t, solidTexels: solid };
    // E-576: its largest solid rectangle, where the scan found one.
    if (Array.isArray(rect)) f.base.solidRect = rect;
    n++;
  }
  return n;
}

/**
 * Read a decoded atlas's pixels for the page: its decal textures (when `decals`), and the texels a bake from before
 * H-EDGE lacks. Each page is drawn once into a 2D canvas (as the page drew the atlas before SST-5, so the pixels read are
 * the same: un-premultiplied from the canvas's premultiplied store); with texels to fill each page is read once and the
 * frames cut from it, else each frame is read where it is.
 * @param {Array<CanvasImageSource & { width: number, height: number }>} images the decoded atlas, a picture a page (its
 *   ImageBitmaps)
 * @param {{ frames: object, animations: object, meta?: object }} json
 * @param {{ decals: boolean, texels?: boolean, makeCanvas: (w: number, h: number) => { getContext: Function } }} opts
 *   texels: false reads no texels whatever the json lacks (a packed atlas's built-ins have none, as packed)
 * @returns {{ decals: ReturnType<typeof decalTexturesFrom> | null, texels: Record<string, [number, number]> | null }}
 */
export function readAtlasPixels(images, json, { decals, texels = true, makeCanvas }) {
  if (!decals && !(texels && needsFrameTexels(json))) return { decals: null, texels: null };
  const pages = images.map((image) => {
    const ctx = makeCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    return { ctx, width: image.width, height: image.height };
  });
  return readCanvasPixels(pages, json, { decals, texels });
}

/**
 * readAtlasPixels on an atlas already drawn into 2D contexts (willReadFrequently), one a page. A frame whose page is not
 * there reads transparent.
 * @param {Array<{ ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, width: number, height: number }>} pages
 * @param {{ frames: object, animations: object, meta?: object }} json
 * @param {{ decals: boolean, texels?: boolean }} opts
 */
export function readCanvasPixels(pages, json, { decals, texels = true }) {
  const texelsNeeded = texels && needsFrameTexels(json);
  if (!decals && !texelsNeeded) return { decals: null, texels: null };
  if (texelsNeeded) {
    const read = pages.map((p) => ({ data: p.ctx.getImageData(0, 0, p.width, p.height).data, x: 0, y: 0, width: p.width, height: p.height }));
    const none = { data: new Uint8ClampedArray(0), x: 0, y: 0, width: 0, height: 0 };
    const pixelsOf = (page) => read[page] ?? none;
    return {
      decals: decals ? decalTexturesFrom(json, (x, y, w, h, page) => cutPixels(pixelsOf(page), x, y, w, h)) : null,
      texels: frameTexelsFrom(json, pixelsOf),
    };
  }
  return {
    decals: decalTexturesFrom(json, (x, y, w, h, page) => (w > 0 && h > 0 && pages[page]
      ? pages[page].ctx.getImageData(x, y, w, h).data
      : new Uint8ClampedArray(Math.max(0, w * h * 4)))),
    texels: null,
  };
}
