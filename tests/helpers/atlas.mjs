// A scene's atlas for a test, installed in SpriteSheetRegistry as a loaded scene's is (its tables: src/core/atlas/atlasTables.js),
// from a few names. Every frame nobody sized is 16 x 16, at (0, 0) of the one page.

import { AtlasFrame, AtlasSheet } from '../../src/core/atlas/packedFrame.js';
import { packedTables } from '../../src/core/atlas/packedTables.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { BUILTIN_FRAME_TEXELS } from '../../src/render/frameBase.js';

const FRAME_SIZE = 16;
const NO_SHEET = new AtlasSheet(0, '');
const A_MAP = {};

/**
 * A frame as the packer has it while it makes an atlas, with the fields a test gives; the rest as a new one's. Placed at the
 * page's corner, its whole source (an image with its `data`) in it, its sheet's pixels read.
 */
export function packedFrame({
  sheet = NO_SHEET, name = 'frame', sourceImg = null, sourceRect = { x: 0, y: 0, w: sourceImg?.width ?? FRAME_SIZE, h: sourceImg?.height ?? FRAME_SIZE }, ...rest
}) {
  const frame = new AtlasFrame(sheet, name, sourceImg, sourceRect);
  frame.rect = { x: 0, y: 0, width: sourceRect.w, height: sourceRect.h, page: 0 };
  if (sourceImg?.data) frame.sheetPixels = { data: sourceImg.data, x: 0, y: 0, width: sourceImg.width, height: sourceImg.height };
  return Object.assign(frame, rest);
}

/** Where a frame stands, as the packer measured it, from what its json entry says. */
function stance(base) {
  if (base?.contact >= 0 && base.mapless) return { base: { bottom: base.contact + 0.5 }, renderDirections: true };
  if (base?.contact >= 0) return { base: { contact: base.contact, heightPerRow: base.heightPerRow }, sunCard: base.card === true };
  return { base: base?.cx !== undefined ? { cx: base.cx, rx: base.rx, ry: base.ry } : null };
}

/** A frame from its entry in an atlas's json (src/core/atlas/atlasJson.js). */
function frameOf(sheet, name, { frame, spriteSourceSize: at, sourceSize: size, page = 0, base, maps, unshaded = false, footprint, lathe }) {
  const made = packedFrame({
    sheet,
    name,
    sourceRect: frame,
    rect: { x: frame.x, y: frame.y, width: frame.w, height: frame.h, page },
    sourceX: at?.x ?? 0,
    sourceY: at?.y ?? 0,
    sourceWidth: size?.w ?? frame.w,
    sourceHeight: size?.h ?? frame.h,
    ...stance(base),
    artFloor: base?.artFloor ?? 0,
    maps: maps ? { heightImg: maps.heights ? A_MAP : null, reliefImg: maps.relief ? A_MAP : null } : null,
    mapsAt: maps ? { x: maps.x, y: maps.y } : null,
    unshaded,
    footprint: footprint ?? null,
    lathe: lathe ? Float32Array.from(lathe) : null,
  });
  if (base?.texels !== undefined) made.setTexels({ kinds: base.texels, solidTexels: base.solidTexels ?? 0, solidRect: base.solidRect });
  else if (sheet.number === 0 && Object.hasOwn(BUILTIN_FRAME_TEXELS, name)) made.setTexels(BUILTIN_FRAME_TEXELS[name]);
  return made;
}

/**
 * An atlas described by name (as atlasJson.js tells one) as its tables: the packer's frames and animations, made from it.
 * @param {{ frames: Record<string, object>, animations: Record<string, string[]>, meta?: object }} json
 * @returns {import('../../src/core/atlas/atlasTables.js').AtlasTables}
 */
export function atlasTablesOf({ frames, animations, meta = {} }) {
  const { size = { w: 1, h: 1 }, pages = [size], mapsSize = null, mapsFormat = 'heightAndNormal', individualTextures = [], proxySheets = {} } = meta;
  const sheets = [new AtlasSheet(0, '')];
  const animationSheet = new Map();
  for (const [name, entry] of Object.entries(proxySheets)) {
    const sheet = new AtlasSheet(sheets.length, name, entry.pieces === true);
    sheet.directions = entry.directionsSpec ?? null;
    sheet.artCamera = entry.artCamera ?? null;
    sheets.push(sheet);
    for (const [own, { prefixedName }] of Object.entries(entry.animations ?? {})) animationSheet.set(prefixedName, [sheet, own]);
  }
  // A name's sheet is the longest whose name starts it.
  const sheetOf = (name) => sheets.reduce((found, sheet) => (name.startsWith(`${sheet.name}_`) && sheet.name.length > found.name.length ? sheet : found));
  const made = new Map();
  for (const [fullName, entry] of Object.entries(frames)) {
    const sheet = sheetOf(fullName);
    const frame = frameOf(sheet, sheet.number === 0 ? fullName : fullName.slice(sheet.name.length + 1), entry);
    sheet.frames.push(frame);
    made.set(fullName, frame);
  }
  const all = Object.entries(animations).map(([fullName, list]) => {
    const [sheet, name] = animationSheet.get(fullName) ?? [sheets[0], fullName];
    sheet.addAnimation(name, list.map((frame) => made.get(frame)));
    return sheet.animations.at(-1);
  });
  return packedTables({ sheets, animations: all, size, pages, mapsSize, mapsFormat, individualTextures });
}

/** A frame's json entry from { w, h }, or the entry itself. */
function frameEntry(size) {
  if (size?.frame) return size;
  const { w = FRAME_SIZE, h = FRAME_SIZE } = size ?? {};
  return { frame: { x: 0, y: 0, w, h } };
}

/** An animation's frames: the names given, or that many named `<full name>_<k>`. */
function framesOf(fullName, frames) {
  return typeof frames === 'number' ? Array.from({ length: frames }, (_, k) => (frames === 1 ? fullName : `${fullName}_${k}`)) : frames;
}

/**
 * An atlas's json from names (what atlasTablesOf reads).
 * @param {object} spec
 * @param {Record<string, string[] | number>} [spec.animations] the atlas's own (a texture is an animation of one frame): the
 *   frames' names, or how many. In this order, before the sheets'
 * @param {Record<string, { animations: Record<string, string[] | number>, artCamera?: object, pieces?: boolean }>} [spec.sheets]
 *   each sheet's animations under their own names, in their indexes' order; in the atlas they are `<sheet>_<name>`
 * @param {Record<string, object>} [spec.frames] a frame's { w, h }, or its whole json entry, by its name in the atlas
 * @param {object} [spec.meta] the rest of the json's meta (size, pages, individualTextures, mapsSize...)
 */
export function atlasJson({ animations = {}, sheets = {}, frames = {}, meta = {} }) {
  const all = {};
  for (const [name, list] of Object.entries(animations)) all[name] = framesOf(name, list);
  const proxySheets = {};
  for (const [sheet, { animations: own, ...marks }] of Object.entries(sheets)) {
    const entries = {};
    Object.entries(own).forEach(([name, list], index) => {
      const prefixedName = `${sheet}_${name}`;
      all[prefixedName] = framesOf(prefixedName, list);
      entries[name] = { index, prefixedName };
    });
    proxySheets[sheet] = { animations: entries, ...marks };
  }
  return { frames, animations: all, meta: { size: { w: 64, h: 64 }, ...meta, proxySheets } };
}

/**
 * Installs an atlas's json (the packer's, or one a test wrote) in the registry, in place of any other atlas.
 * @param {{ frames?: object, animations: object, meta?: object }} json
 * @param {Record<string, { directions?: object, castsSolid?: boolean }>} [marks] what a scene works out of its sheets, by name
 * @returns {import('../../src/core/atlas/atlasTables.js').AtlasTables}
 */
export function installAtlasJson(json, marks = {}) {
  const frames = { ...json.frames };
  for (const list of Object.values(json.animations)) for (const name of list) frames[name] ??= {};
  for (const name of Object.keys(frames)) frames[name] = frameEntry(frames[name]);
  const atlas = atlasTablesOf({ ...json, frames });
  SpriteSheetRegistry.installAtlas(atlas, marks);
  return atlas;
}

/** atlasJson installed: installAtlas({ animations: { rock: 1 }, sheets: { civil: { animations: { walk: 4 } } } }). */
export function installAtlas(spec, marks = {}) {
  return installAtlasJson(atlasJson(spec), marks);
}
