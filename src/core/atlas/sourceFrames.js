// What an atlas is packed from, read: each texture and each spritesheet loaded, its pixels read back once, and its frames
// cut to what shows of them, with what those pixels tell of each (where it stands, what it holds, its hash). A sheet's go to
// its own AtlasSheet, so the atlas numbers them as the scene declares them, whatever order the loads end in.

import { isRenderDirections, measureStandingBase, readFootprint } from '../../render/frameBase.js';
import { LATHE_PROFILE_FLOATS, measureLatheProfile } from '../../render/latheProfile.js';
import { RELIEF_STRENGTH, artCameraHeightScale, heightMapObjectProblem, readArtCamera } from '../../render/spriteMaps.js';
import { fetchAssetJson, fetchAssetRead, imageLoadError } from '../../util/fetchAsset.js';
import { SheetPictures } from './atlasDedup.js';
import { AtlasFrame } from './packedFrame.js';
import { exportedFrame } from './atlasFrames.js';
import { readImagePixels } from './canvas2d.js';
import { scanFrames } from './frameScan.js';
import { floorScaleFromCorner, inferPrism, prismMapsFor } from './prismInference.js';

/**
 * @typedef {{ data: Uint8ClampedArray | Uint8Array, x: number, y: number, width: number, height: number }} ReadPixels a
 *   region of an image (canvas2d.js readImagePixels)
 * @typedef {{ trimImages: boolean, trimAlphaThreshold: number, sceneHeightScaleY: number, sceneFloorScaleY: number }} SourceOptions
 *   atlasBuild.js buildBigAtlas's
 */

// --- Files ---

export async function loadImage(url) {
  // Workers (and some environments) have no HTMLImageElement: fetch and ImageBitmap.
  if (typeof Image === 'undefined') {
    const { body } = await fetchAssetRead(url, 'image', (r) => r.blob());
    return createImageBitmap(body);
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    // DX-GUARDS C6: an <img> error carries no status; the error names the URL and asks the server for it.
    img.onerror = () => imageLoadError(url).then(reject);
    img.src = url;
  });
}

/**
 * A spritesheet's json, picture and maps.
 * @param {string} name
 * @param {object} config its assets entry, or a decoded sheet (pieceAssets.js): { jsonData, img, maps }
 * @returns {Promise<{ img: CanvasImageSource, jsonData: object, maps: object | null, unshaded: boolean,
 *   artCamera: { floorScaleY: number, heightScaleY: number } | null }>}
 */
export async function loadSpritesheet(name, config) {
  // N-519: a decoded sheet brings its maps already made (an .lpc character's normal map).
  if (config.jsonData && config.img) return { img: config.img, jsonData: config.jsonData, maps: config.maps ?? null, unshaded: false, artCamera: null };
  if (!config.json || !config.png) throw new Error(`Invalid spritesheet config for "${name}": missing json or png`);

  const heightSpec = config.heightMap;
  // A heightMap written as { png, maxHeight } fails the sheet before anything loads (a plain URL is WeedJS's 16 bits).
  if (heightSpec && typeof heightSpec === 'object') {
    const problem = heightMapObjectProblem(heightSpec);
    if (problem !== null) throw new Error(`WeedJS: assets.spritesheets.${name}.${problem}`);
  }
  const heightUrl = typeof heightSpec === 'string' ? heightSpec : heightSpec?.png;
  // DX-RELIEF: a greyscale relief map, `{ png, strength }` (or its url): its normals, its surface's height.
  const reliefSpec = config.reliefMap;
  const reliefUrl = typeof reliefSpec === 'string' ? reliefSpec : reliefSpec?.png;
  const [jsonData, img, heightImg, normalImg, reliefImg] = await Promise.all([
    // DX-GUARDS C6: a 404 used to reach .json() and read "Unexpected token '<'".
    fetchAssetJson(config.json, `spritesheet "${name}" JSON`),
    loadImage(config.png),
    // DX-MAPS: the sheet's twins, same frames in the same places.
    heightUrl ? loadImage(heightUrl) : null,
    config.normalMap ? loadImage(config.normalMap) : null,
    reliefUrl ? loadImage(reliefUrl) : null,
  ]);
  const maxHeight = Number(heightSpec?.maxHeight) > 0 ? Number(heightSpec.maxHeight) : 0;
  const reliefStrength = Number(reliefSpec?.strength) > 0 ? Number(reliefSpec.strength) : RELIEF_STRENGTH;
  // E-496: which map files these are: sheets with the same key share the twin page's rectangles (twinPage.js).
  const key = JSON.stringify([heightUrl || '', config.normalMap || '', maxHeight, reliefUrl || '', reliefUrl ? reliefStrength : 0]);
  return {
    img,
    jsonData,
    maps: heightImg || normalImg || reliefImg ? { heightImg, normalImg, reliefImg, maxHeight, reliefStrength, key, heightScale: 1 } : null,
    // DX-UNSHADED: a sheet no light touches (its assets config or its json's meta): a mark a frame in the maps table, no
    // twin page.
    unshaded: config.unshaded === true || jsonData?.meta?.unshaded === true,
    // DX-MAPCAMERA: the camera its art was drawn for: its assets entry's, else its json's.
    artCamera: readArtCamera(config.artCamera) ?? readArtCamera(jsonData?.meta?.artCamera),
  };
}

// --- What a frame's pixels tell ---

/**
 * The alpha test a frame's base and lathe are measured with: pixel (x0 + i, y0 + j) of the image, in the pixels a trim
 * read, opaque above 127 (outside them, clear).
 * @param {ReadPixels} pixels
 * @param {number} x0 the frame's left in the image's px
 * @param {number} y0 its top
 * @returns {(i: number, j: number) => boolean}
 */
function rectOpaque({ data, x: px, y: py, width: pw, height: ph }, x0, y0) {
  // Whole pixels: a frame off them (N-520) read another channel of the pixel.
  const left = Math.floor(x0 - px);
  const top = Math.floor(y0 - py);
  return (i, j) => {
    const x = left + i;
    const y = top + j;
    return x >= 0 && y >= 0 && x < pw && y < ph && data[(y * pw + x) * 4 + 3] > 127;
  };
}

/** The same test over the frame the picture was exported from (atlasFrames.js exportedFrame): clear round the picture. */
function exportedOpaque(opaque, whole, w, h) {
  const x0 = Math.round(whole.x);
  const y0 = Math.round(whole.y);
  return (i, j) => i >= x0 && j >= y0 && i < x0 + w && j < y0 + h && opaque(i - x0, j - y0);
}

/** A frame's lathe profile (DX-LATHE) from its alpha test, its whole size and its base; null for one that has none. */
function latheProfileOf(opaque, w, h, base) {
  if (!base) return null;
  const out = new Float32Array(LATHE_PROFILE_FLOATS);
  measureLatheProfile(opaque, w, h, base, out);
  return out[0] > 1.5 ? out : null;
}

// --- A texture ---

/**
 * One of the scene's textures, its frame its trimmed picture (an anchor is a fraction of what shows).
 * @param {import('./packedFrame.js').AtlasSheet} sheet the atlas's own
 * @param {string} name
 * @param {string} url
 * @param {SourceOptions} options
 * @returns {Promise<AtlasFrame>}
 */
export async function readTexture(sheet, name, url, { trimImages, trimAlphaThreshold }) {
  const img = await loadImage(url);
  const whole = { x: 0, y: 0, w: img.width, h: img.height };
  const pixels = readImagePixels(img);
  const scan = scanFrames(pixels, [whole], trimImages ? trimAlphaThreshold : -1)[0];
  const { trim } = scan;
  const frame = new AtlasFrame(sheet, name, img, trim === null ? whole : { x: trim.x, y: trim.y, w: trim.width, h: trim.height });
  frame.sourceUrl = url;
  if (trimImages && trim === null) {
    console.warn(`  ⚠️ Image "${name}" is fully transparent`);
    return frame;
  }
  frame.texelHash = scan.hash;
  if (!trimImages) return frame;
  frame.setTexels(scan);
  // N-530: it stands as a sheet's frame does: a light's card stands on the base's edge towards the light, and baseRadius
  // corrects it.
  const opaque = rectOpaque(pixels, trim.x, trim.y);
  frame.base = measureStandingBase(opaque, trim.width, trim.height);
  frame.lathe = latheProfileOf(opaque, trim.width, trim.height, frame.base);
  return frame;
}

// --- A sheet ---

/** The rectangle of a sheet that holds these frames, or null for none. */
function regionOf(frames) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const { x, y, w, h } of frames) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x + w > x1) x1 = x + w;
    if (y + h > y1) y1 = y + h;
  }
  return x1 > x0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** DX-MAPCAMERA: a sheet's heights scaled from the camera they were drawn for to the scene's. */
function scaleMaps(maps, artCamera, sceneHeightScaleY) {
  const scale = maps !== null && artCamera !== null ? artCameraHeightScale(artCamera, sceneHeightScaleY) : 1;
  if (scale === 1) return;
  maps.heightScale = scale;
  maps.key += `|${scale}`;
}

/**
 * DX-PRISM: what an isometric sheet (`isometricPrism: true`) needs to have its frames' prisms inferred: the twin buffers
 * its maps are written into (prismMapsFor, over the pixels read), those buffers as the sheet's maps, and the camera its
 * art was drawn for (its artCamera, else the scene's), whose anchor each frame fills in. Null, warned, when it cannot be:
 * the sheet brings maps of its own (they win), or there is no camera to read the picture with.
 */
function prismSheet(sheetName, pixels, ownMaps, artCamera, { sceneFloorScaleY, sceneHeightScaleY }) {
  if (ownMaps) {
    console.warn(`WeedJS: spritesheet "${sheetName}": isometricPrism is left out, the sheet's own height and normal maps are used`);
    return null;
  }
  const floorScaleY = artCamera !== null ? artCamera.floorScaleY : sceneFloorScaleY;
  const heightScaleY = artCamera !== null ? artCamera.heightScaleY : sceneHeightScaleY;
  if (!(floorScaleY > 0) || !(heightScaleY > 0)) {
    console.warn(`WeedJS: spritesheet "${sheetName}": isometricPrism needs a camera that shows height (config.camera, or the sheet's artCamera)`);
    return null;
  }
  if (pixels === null) return null;
  const { heights, normals } = prismMapsFor(pixels);
  return {
    pixels: { heights, normals },
    // Its own key: no other sheet shares these maps' rectangles (twinPage.js, E-496). The heights are px of height of the
    // art's camera, scaled to the scene's as a sheet's own maps are.
    maps: {
      heightImg: heights, normalImg: normals, reliefImg: null, maxHeight: 0, key: `prism|${sheetName}`,
      heightScale: artCamera !== null ? artCameraHeightScale(artCamera, sceneHeightScaleY) : 1,
    },
    spec: { anchorX: 0.5, anchorY: 1, floorScaleY, heightScaleY },
    // The frames seen front-on (N-571), named in one warning once the sheet is read.
    frontOn: [],
    // N-570: the floorScaleY each frame's front corner says it was drawn for, and whether the camera it is read with is
    // the sheet's own (artCamera) or the scene's.
    readFloors: [],
    ownCamera: artCamera !== null,
  };
}

/**
 * The footprint of the prism a frame shows, around the anchor it is drawn on (its pivot, else the sprites' default), or null.
 * A frame seen front-on gets none, and its name joins the sheet's frontOn.
 */
function prismFootprint(prism, pixels, { frame, pivot }, whole, trim, name) {
  const { spec, pixels: maps } = prism;
  spec.anchorX = ((pivot ? pivot.x : 0.5) * whole.w - whole.x) / frame.w;
  spec.anchorY = ((pivot ? pivot.y : 1) * whole.h - whole.y) / frame.h;
  const found = inferPrism(pixels, frame, trim, spec, maps);
  if (found !== null && found.frontOn === true) prism.frontOn.push(name);
  if (found?.footprint) {
    const read = floorScaleFromCorner(found.footprint, spec.floorScaleY);
    if (read > 0) prism.readFloors.push(read);
  }
  return found?.footprint ?? null;
}

/**
 * N-570: how far the camera a sheet's frames say they were drawn for (their square front corners' median) may be from the
 * one they are read with before the sheet warns: the demo's corner house, its bays on its front, reads 0.540 for its 0.577
 * (6 %); a 2:1 picture read with the barn's camera is 47 % off.
 */
export const ART_CAMERA_SLACK = 0.15;

/** N-570: one warning when a sheet's pictures read as drawn for another camera than the one they are read with. */
function warnArtCamera(sheetName, { readFloors, ownCamera, spec }) {
  if (readFloors.length === 0) return;
  const sorted = readFloors.slice().sort((a, b) => a - b);
  const read = sorted[sorted.length >> 1];
  const used = spec.floorScaleY;
  if (Math.abs(read / used - 1) <= ART_CAMERA_SLACK) return;
  const pitch = Math.asin(Math.min(1, read));
  console.warn(`WeedJS: spritesheet "${sheetName}": isometricPrism reads its pictures with floorScaleY ${used.toFixed(3)} ` +
    `(${ownCamera ? 'its artCamera' : 'the scene\'s camera'}), but their front corners, if square, were drawn for about ` +
    `${read.toFixed(3)} (a camera.pitch of ${pitch.toFixed(2)}, ${Math.round((pitch * 180) / Math.PI)}° above the floor). If the art was drawn for another camera, say it: ` +
    `artCamera: { floorScaleY, heightScaleY } on the sheet's json meta or its spritesheets entry.`);
}

/** N-571: one warning for a sheet's frames seen front-on, naming them (the first few) and the ways out. */
function warnFrontOn(sheetName, names) {
  const shown = names.slice(0, 8).map((n) => `"${n}"`).join(', ') + (names.length > 8 ? ` and ${names.length - 8} more` : '');
  console.warn(`WeedJS: spritesheet "${sheetName}": isometricPrism reads no prism from ${shown}: seen front-on (a wall faces ` +
    `the camera), the outline cannot tell the wall's height from the roof's depth. Draw it turned (4° or more), or give ` +
    `its entity a volume by hand (shadowCaster.setBox, addLevel or setHull).`);
}

/**
 * Loads a spritesheet and gives `sheet` the frames and the animations the scene keeps of it.
 * @param {import('./packedFrame.js').AtlasSheet} sheet
 * @param {object} config its assets entry, or a decoded sheet
 * @param {SourceOptions} options
 */
export async function readSheet(sheet, config, options) {
  const { img, jsonData, maps: ownMaps, unshaded, artCamera } = await loadSpritesheet(sheet.name, config);
  const { meta = {} } = jsonData;
  const { trimImages, trimAlphaThreshold } = options;
  sheet.directions = jsonData.directions ?? meta.directions ?? null;
  if (artCamera !== null) sheet.artCamera = { floorScaleY: artCamera.floorScaleY, heightScaleY: artCamera.heightScaleY };
  scaleMaps(ownMaps, artCamera, options.sceneHeightScaleY);

  // The animations it keeps, and the frames they show; all its frames when its json has no animations.
  const excluded = config.excludeAnimations ?? [];
  const animations = jsonData.animations ? Object.entries(jsonData.animations).filter(([name]) => !excluded.includes(name)) : null;
  const shown = animations !== null ? new Set(animations.flatMap(([, names]) => names)) : null;
  const kept = [];
  Object.entries(jsonData.frames).forEach(([name, data], ordinal) => {
    if (shown === null || shown.has(name)) kept.push({ name, data, ordinal });
  });

  // Its pixels under those frames, read back once: a readback and a canvas a frame cost 0.6 s of main thread for the
  // Buenos Aires demo's 4 386 frames. With trimming off they are read for the frames' hashes alone.
  const rects = kept.map(({ data }) => data.frame);
  const region = regionOf(rects);
  const pixels = region !== null ? readImagePixels(img, region.x, region.y, region.w, region.h) : null;
  const scans = pixels !== null ? scanFrames(pixels, rects, trimImages ? trimAlphaThreshold : -1) : null;
  const prism = config.isometricPrism === true ? prismSheet(sheet.name, pixels, ownMaps, artCamera, options) : null;
  const maps = prism !== null ? prism.maps : ownMaps;
  const pictures = pixels !== null ? new SheetPictures(pixels) : null;

  // DX-SHADOW3D: each frame's footprint (floor px around its anchor), when its json has them: a render's solid sweeps its
  // cells north to it (sunShadowMap.js); and how its renders cast the sun's shadow: 'sprite', their card; else their solid.
  // N-569: a frame's entry may hold its own (`footprint`), which wins over meta.footprints and over an inferred one; on an
  // isometricPrism sheet it is read as the inferred one is, around the frame's pivot on its art's floor.
  const footprints = meta.footprints ?? meta.light3d?.footprints;
  const sunCard = (meta.shadowCast?.sun ?? meta.light3d?.cast?.sun) === 'sprite';
  const renderDirections = isRenderDirections(config.directions ?? sheet.directions);
  const byName = new Map();
  kept.forEach(({ name, data, ordinal }, k) => {
    const rect = data.frame;
    const scan = scans !== null ? scans[k] : null;
    const measured = trimImages && scan !== null;
    const trim = measured ? scan.trim : null;
    const cut = trim !== null && (trim.width < rect.w || trim.height < rect.h);
    // Drawn from the sheet, through its trimmed rectangle.
    const frame = new AtlasFrame(sheet, name, img, cut ? { x: rect.x + trim.x, y: rect.y + trim.y, w: trim.width, h: trim.height } : rect);
    if (cut) {
      frame.sourceX = trim.x;
      frame.sourceY = trim.y;
    }
    const whole = exportedFrame(data);
    frame.exportedX = whole.x;
    frame.exportedY = whole.y;
    frame.sourceWidth = whole.w;
    frame.sourceHeight = whole.h;
    frame.frameRect = rect;
    if (measured) {
      const drawn = rectOpaque(pixels, rect.x, rect.y);
      const opaque = whole.w === rect.w && whole.h === rect.h ? drawn : exportedOpaque(drawn, whole, rect.w, rect.h);
      frame.base = measureStandingBase(opaque, whole.w, whole.h);
      // A character's pieces cast their card: no lathe.
      if (!sheet.pieces) frame.lathe = latheProfileOf(opaque, whole.w, whole.h, frame.base);
      frame.setTexels(scan);
    }
    // N-569: a footprint written in the json (the frame's own `footprint`, else meta.footprints by its place) wins over an
    // inferred one: a picture does not show its back, and a hand can correct it. The prism's height and maps stay inferred.
    const written = readFootprint(data.footprint) ?? (Array.isArray(footprints) ? readFootprint(footprints[ordinal]) : null);
    if (prism !== null) frame.footprint = prismFootprint(prism, pixels, data, whole, trim, name);
    frame.prism = frame.footprint !== null;
    if (frame.prism && written !== null) frame.footprint = written;
    if (frame.prism) {
      // DX-FOOTCOLLIDER: read around the frame's pivot (else the sprites' default), on the floor of the camera it was read with.
      frame.footprintFloor = prism.spec.floorScaleY;
      frame.footprintAnchorX = data.pivot ? data.pivot.x : 0.5;
      frame.footprintAnchorY = data.pivot ? data.pivot.y : 1;
    } else if (written !== null) {
      frame.footprint = written;
      // A render's: around the anchor its entity draws it on, on its art's floor, else the scene's.
      frame.footprintFloor = artCamera !== null ? artCamera.floorScaleY : options.sceneFloorScaleY > 0 ? options.sceneFloorScaleY : 1;
    }
    frame.unshaded = unshaded;
    frame.sunCard = sunCard;
    frame.renderDirections = renderDirections;
    frame.artFloor = artCamera !== null ? artCamera.floorScaleY : 0;
    frame.maps = maps;
    frame.part = data.part ?? null;
    frame.sheetPixels = maps !== null ? pixels : null;
    frame.sourceUrl = typeof config.png === 'string' ? config.png : null;
    pictures?.add(frame, scan.hash);
    byName.set(name, frame);
    sheet.frames.push(frame);
  });
  if (prism !== null && prism.frontOn.length > 0) warnFrontOn(sheet.name, prism.frontOn);
  if (prism !== null) warnArtCamera(sheet.name, prism);
  const turned = kept.findLast(({ data }) => data.rotated === true);
  if (turned) console.warn(`[assets] "${sheet.name}": ${turned.name} lies turned in the sheet (rotated: true), and frames are drawn as they lie. Export it without rotation.`);
  for (const [name, names] of animations ?? []) sheet.addAnimation(name, names.map((frameName) => byName.get(frameName)));
}
