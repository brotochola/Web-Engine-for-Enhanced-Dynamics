// A scene's atlas for a test, installed in SpriteSheetRegistry as a loaded scene's is (its tables: src/core/atlas/atlasTables.js),
// from a few names. Every frame nobody sized is 16 x 16, at (0, 0) of the one page.

import { atlasTablesOf } from '../../src/core/atlas/atlasTables.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';

const FRAME_SIZE = 16;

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
 * The packer's json of an atlas from names (what atlasTablesOf reads).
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
