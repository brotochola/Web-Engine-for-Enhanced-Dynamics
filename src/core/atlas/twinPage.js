// The atlas's twin page (DX-MAPS): the frames' height and normal maps, each frame's in a window of its own. The windows
// that hold the same maps are kept once, and so are the normals of one part that are alike (sharedNormals.js); the rest
// are placed and painted, and each frame learns where its window is (d.mapsAt). atlasBuild.js calls it once the atlas's
// own rectangles are placed.

import { maskTwinTexels, opaqueMask, readHeights, twinPageInFormat } from '../../render/spriteMaps.js';
import { evenTexels, TWIN_PAD } from '../../render/mapsTable.js';
import { measureHeightPerRow, measureLowestContact } from '../../render/frameBase.js';
import { hashTexels, sameTexels, texelWords } from './atlasDedup.js';
import { cutPixels } from './atlasFrames.js';
import { makeCanvas2d, readImagePixels } from './canvas2d.js';
import { MaxRectsPacker } from './maxRectsPacker.js';
import { shareAlikeNormals, windowRoom } from './sharedNormals.js';

/**
 * DX-MAPS: the atlas's twin page (spriteMaps.js). E-496: it holds the frames with maps alone, not the atlas's whole size:
 * each frame's heights and normals in a rectangle of the page, which frames of sheets naming the same map files share
 * (the same map pixels, at the same place of their sheets: the untrimmed frameRect), the union of their trims, each
 * frame's window in it its own trim (d.mapsAt, its top left in the page). The opaque pixels a shared rectangle holds maps
 * for are those of every frame in it (a frame's own colour still decides what it draws). The rectangles are TWIN_PAD
 * texels apart from each other and from the page's edges, at even texels and with even sizes (the Sobel's taps read
 * zeros past them; E-497's half resolution splits no rectangle). Each sheet's colour and maps are read back once, each
 * frame cut out of them in memory.
 * @param {Array<object>} imagesToPack the atlas's frames (createBigAtlas), placed (`rect`)
 * @param {number} maxWidth the page's width (the atlas's largest; more when the maps do not fit it: placeMapRects)
 * @param {number} maxHeight
 * @param {boolean} [keep] also return the texels as they are (`texels`: the bake, and the packed page's bitmap; its 2D
 *   canvas keeps premultiplied alpha, which loses a height under a low A)
 * @param {boolean} [withCanvas] the page as a 2D canvas too (default: true); false (with keep) leaves canvas null
 * @param {number} [shareNormalsWithinDegrees] E-603: frames of one part (`part`: { name, x, y }, its name and where the
 *   untrimmed frame's corner lies in its space) with normals alone share a window when their normals differ by this mean
 *   angle or less (sharedNormals.js); 0 (the default here), only windows whose texels are the same
 * @returns {{ canvas: HTMLCanvasElement|OffscreenCanvas|null, texels: Uint8ClampedArray|null, width: number, height: number }
 *   | null} null when no sheet has maps
 */
export function paintMapsPage(imagesToPack, maxWidth, maxHeight, keep = false, withCanvas = true, shareNormalsWithinDegrees = 0) {
  const withMaps = imagesToPack.filter((d) => d.maps && d.rect && d.sourceRect);
  if (withMaps.length === 0) return null;
  const read = new Map();
  const pixelsOf = (img) => {
    if (!img) return null;
    let px = read.get(img);
    if (px === undefined) read.set(img, (px = readImagePixels(img)));
    return px;
  };
  // A rectangle of read pixels, a row at a time; outside them transparent.
  const cut = (px, sr) => cutPixels(px, sr.x, sr.y, sr.w, sr.h);
  // A frame's colour: from the pixels its sheet's trim read (they hold every frame it keeps), else its sheet read back.
  const colourPixelsOf = (d) => d.sheetPixels || pixelsOf(d.sourceImg);
  // A sheet's maps say which files they are (atlasBuild.js loadSpritesheet's key); maps without one are their own.
  const ids = new Map();
  const keyOf = (maps) => {
    if (typeof maps.key === 'string') return maps.key;
    let id = ids.get(maps);
    if (id === undefined) ids.set(maps, (id = `#${ids.size}`));
    return id;
  };
  const groups = new Map();
  const colours = new Map();
  for (const d of withMaps) {
    const sr = d.sourceRect;
    const w = sr.w | 0;
    const h = sr.h | 0;
    if (w <= 0 || h <= 0 || w !== d.rect.width || h !== d.rect.height) continue;
    const tx = d.sourceX | 0;
    const ty = d.sourceY | 0;
    const fr = d.frameRect || { x: sr.x - tx, y: sr.y - ty, w: d.sourceWidth | 0, h: d.sourceHeight | 0 };
    const key = `${keyOf(d.maps)}|${fr.x},${fr.y},${fr.w},${fr.h}`;
    let g = groups.get(key);
    if (g === undefined) {
      g = { members: [], fr, maps: d.maps, part: partOf(d.part), x0: tx, y0: ty, x1: tx + w, y1: ty + h, window: null };
      groups.set(key, g);
    }
    g.members.push(d);
    if (tx < g.x0) g.x0 = tx;
    if (ty < g.y0) g.y0 = ty;
    if (tx + w > g.x1) g.x1 = tx + w;
    if (ty + h > g.y1) g.y1 = ty + h;
  }
  const windows = [];
  // N-540: the windows by their texels' hash: a rectangle that holds the same texels reads that window (characters whose
  // bodies are the same drawings, as the colour atlas shares them). 29 whole .lpc characters did not fit 4096 x 4096.
  const byTexels = new Map();
  for (const g of groups.values()) {
    const gw = g.x1 - g.x0;
    const gh = g.y1 - g.y0;
    // The union of its frames' opaque pixels, in the rectangle's own texels.
    const opaque = new Uint8Array(gw * gh);
    for (const d of g.members) {
      const sr = d.sourceRect;
      const color = cut(colourPixelsOf(d), sr);
      colours.set(d, color);
      const mask = opaqueMask(color, sr.w, sr.h);
      const ox = (d.sourceX | 0) - g.x0;
      const oy = (d.sourceY | 0) - g.y0;
      for (let y = 0; y < sr.h; y++) {
        for (let x = 0; x < sr.w; x++) if (mask[y * sr.w + x] !== 0) opaque[(oy + y) * gw + ox + x] = 1;
      }
    }
    const src = { x: g.fr.x + g.x0, y: g.fr.y + g.y0, w: gw, h: gh };
    const texels = maskTwinTexels({
      opaque,
      height: g.maps.heightImg ? cut(pixelsOf(g.maps.heightImg), src) : null,
      normal: g.maps.normalImg ? cut(pixelsOf(g.maps.normalImg), src) : null,
      relief: g.maps.reliefImg ? cut(pixelsOf(g.maps.reliefImg), src) : null,
      w: gw,
      h: gh,
      maxHeight: g.maps.maxHeight,
      reliefStrength: g.maps.reliefStrength,
      heightScale: g.maps.heightScale ?? 1,
    });
    if (texels === null) continue;
    const words = texelWords({ data: texels });
    const key = `${gw}x${gh}:${hashTexels(words, gw, 0, 0, gw, gh)}`;
    const same = byTexels.get(key);
    g.window = same?.find((w) => sameTexels(w.words, gw, 0, 0, words, gw, 0, 0, gw, gh)) ?? null;
    if (g.window !== null) continue;
    // Heights are not compared: only a window of normals alone has a part to share by.
    const part = g.part !== null && normalsAlone(g.maps) ? g.part : null;
    g.window = windowOf(words, gw, gh, part !== null ? part.name : null, part !== null ? part.x + g.x0 : 0, part !== null ? part.y + g.y0 : 0);
    if (same) same.push(g.window);
    else byTexels.set(key, [g.window]);
    windows.push(g.window);
  }
  // DX-SHADOW3D: a render stands on its contact nearest the light (frameBase.js), in its untrimmed frame's rows: its own
  // colour's opaque pixels, its own trim of the heights.
  for (const g of groups.values()) {
    if (!g.maps.heightImg) continue;
    for (const d of g.members) {
      if (!d.renderDirections && d.prism !== true) continue;
      const sr = d.sourceRect;
      const opaque = opaqueMask(colours.get(d), sr.w, sr.h);
      const heights = readHeights(cut(pixelsOf(g.maps.heightImg), sr), sr.w, sr.h, g.maps.maxHeight);
      const k = g.maps.heightScale ?? 1;
      if (k !== 1) for (let p = 0; p < heights.length; p++) heights[p] *= k;
      const isOpaque = (i, j) => opaque[j * sr.w + i] !== 0;
      const heightAt = (i, j) => heights[j * sr.w + i];
      const lowest = measureLowestContact(isOpaque, heightAt, sr.w, sr.h);
      // N-297: and how much of its picture is height, for the card it casts (frameBase.js measureHeightPerRow).
      if (lowest !== null) {
        d.base = { contact: lowest + (d.sourceY | 0) + d.exportedY, heightPerRow: measureHeightPerRow(isOpaque, heightAt, sr.w, sr.h, lowest) };
      }
    }
  }
  if (windows.length === 0) return null;
  shareAlikeNormals(windows, shareNormalsWithinDegrees);
  const placed = windows.filter((w) => w.host === null);
  const { right, bottom } = placeMapRects(placed, maxWidth, maxHeight);
  const width = evenTexels(right + TWIN_PAD);
  const height = evenTexels(bottom + TWIN_PAD);
  const page = withCanvas || !keep ? makeCanvas2d(width, height) : null;
  const ctx = page !== null ? page.getContext('2d', { willReadFrequently: true }) : null;
  const texels = keep ? new Uint8ClampedArray(width * height * 4) : null;
  const pageWords = texels !== null ? new Uint32Array(texels.buffer) : null;
  for (const w of placed) {
    if (ctx !== null) ctx.putImageData(new ImageData(new Uint8ClampedArray(w.words.buffer), w.w, w.h), w.x, w.y);
    if (pageWords !== null) {
      for (let y = 0; y < w.h; y++) pageWords.set(w.words.subarray(y * w.w, (y + 1) * w.w), (w.y + y) * width + w.x);
    }
  }
  for (const g of groups.values()) {
    if (g.window === null) continue;
    // The rectangle of the page its window is in: its own, or its host's, over which it lies by their part's space.
    const at = g.window.host ?? g.window;
    const x = at.x + g.window.cornerX - at.left - g.x0;
    const y = at.y + g.window.cornerY - at.top - g.y0;
    for (const d of g.members) d.mapsAt = { x: x + (d.sourceX | 0), y: y + (d.sourceY | 0) };
  }
  return { canvas: page, texels, width, height };
}

/** The part a frame says it draws, when it says a name and a whole pixel (a sheet's json is anybody's); else null. */
function partOf(part) {
  return part && typeof part.name === 'string' && Number.isInteger(part.x) && Number.isInteger(part.y) ? part : null;
}

/**
 * A rectangle of maps: its twin texels, the part it draws (null: none to share by) and its corner in that part's space.
 * `left` and `top` are its box's corner, which moves when the window grows for one that joined it (sharedNormals.js);
 * `host`, the window that one reads instead; `x` and `y`, its place in the page.
 */
function windowOf(words, w, h, part, cornerX, cornerY) {
  return { words, w, h, part, cornerX, cornerY, left: cornerX, top: cornerY, host: null, x: 0, y: 0 };
}

/** The twin page's largest side: what every WebGPU device and nearly every WebGL2 one hold (scene.js asks the GPU past 4096). */
const TWIN_MAX_SIDE = 8192;

/** The page's first side: a square of this many times its rectangles' room. They fit 1.03 to 1.05 of it when they are many. */
const PAGE_START = 1.05;
/** How much its side grows when they do not fit. */
const PAGE_GROWTH = 1.03;

/**
 * Places the twin page's rectangles (`x`, `y` of each), largest side first, in a square page sized to them, which grows
 * until they fit: in the atlas's largest page, MaxRects spread 3.3 M texels over 8.1. It grows up to the atlas's largest
 * size or, N-540, past it: the colour atlas takes another page when it is full, and the twin, one page, refused the scene
 * (29 whole lit .lpc characters), so the bound is then twice as large by its shorter side.
 * @param {Array<{ w: number, h: number, x: number, y: number }>} rects
 * @returns {{ right: number, bottom: number }} the room they took
 */
function placeMapRects(rects, maxWidth, maxHeight) {
  rects.sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h));
  let area = 0;
  for (const r of rects) area += windowRoom(r.w, r.h);
  let mostW = maxWidth;
  let mostH = maxHeight;
  for (let side = Math.sqrt(area * PAGE_START); ; side *= PAGE_GROWTH) {
    const w = Math.min(Math.ceil(side), mostW);
    const h = Math.min(Math.ceil(side), mostH);
    // What its area alone does not hold is not tried: a pack of 50 000 rectangles takes a quarter of a second.
    const took = area <= w * h ? packMapRects(rects, w, h) : null;
    if (took !== null) return took;
    if (w < mostW || h < mostH) continue;
    if (Math.min(mostW, mostH) * 2 > TWIN_MAX_SIDE) {
      throw new Error(`The height and normal maps do not fit in one ${w}x${h} page: fewer sheets with maps, or smaller ones (a .lpc character's excludedActions leave actions out).`);
    }
    if (mostW > mostH) mostH *= 2;
    else mostW *= 2;
  }
}

/** One try of placeMapRects, in a page of `w` x `h`: null when a rectangle finds no room. */
function packMapRects(rects, w, h) {
  const sizes = rects.flatMap((rect) => [evenTexels(rect.w), evenTexels(rect.h)]);
  const corners = new MaxRectsPacker(w, h, TWIN_PAD).insertAll(sizes, true);
  if (corners[corners.length - 1] < 0) return null;
  let right = 0;
  let bottom = 0;
  rects.forEach((rect, i) => {
    rect.x = corners[2 * i];
    rect.y = corners[2 * i + 1];
    right = Math.max(right, rect.x + sizes[2 * i]);
    bottom = Math.max(bottom, rect.y + sizes[2 * i + 1]);
  });
  return { right, bottom };
}

/**
 * E-519: whether a frame's maps fit 'normalOnly' (a normal map alone).
 * @param {{ heightImg?: unknown, reliefImg?: unknown, normalImg?: unknown }} maps
 */
const normalsAlone = (maps) => !!maps.normalImg && !maps.heightImg && !maps.reliefImg;

/**
 * E-519: the twin page's format for an atlas, by the maps the sheets bring: 'normalOnly' where every frame with maps fits
 * it (a normal map alone: the same picture as heightAndNormal, half the memory, the same GPU time), else
 * 'heightAndNormal'.
 */
export function twinFormatFor(imagesToPack) {
  let any = false;
  for (const d of imagesToPack) {
    if (!d.maps) continue;
    if (!normalsAlone(d.maps)) return 'heightAndNormal';
    any = true;
  }
  return any ? 'normalOnly' : 'heightAndNormal';
}

/**
 * E-497: a heightAndNormal twin page (paintMapsPage's, with its texels) in another format, its canvas and (`keep`)
 * texels.
 */
export function twinPageIn(twin, format, keep, withCanvas = true) {
  const page = twinPageInFormat(twin.texels, twin.width, twin.height, format);
  let canvas = null;
  if (withCanvas || !keep) {
    canvas = makeCanvas2d(page.width, page.height);
    canvas.getContext('2d', { willReadFrequently: true }).putImageData(new ImageData(page.texels, page.width, page.height), 0, 0);
  }
  return { canvas, texels: keep ? page.texels : null, width: page.width, height: page.height };
}
