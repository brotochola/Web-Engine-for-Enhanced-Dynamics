// The atlas's tables (atlasTables.js) described by name, as the builder writes them (atlasBuild.js's json: TexturePacker's
// fields and the engine's own): what the debug views read and the inspector downloads. Made when one of them asks.

import { FOOTPRINT_TEXELS } from '../../render/frameBase.js';
import { LATHE_PROFILE_FLOATS } from '../../render/latheProfile.js';
import { FRAME_FLAGS as F } from './atlasTables.js';

/** A frame's base as the builder writes it, or null for a frame with none. */
function baseOf(atlas, f) {
  const { artFloor, card, mapless, ...base } = atlas.standingBase(f) ?? {};
  if (artFloor > 0) base.artFloor = artFloor;
  if (card) base.card = true;
  if (mapless) base.mapless = true;
  if (atlas.has(f, F.SCANNED)) {
    base.texels = atlas.texels[f];
    base.solidTexels = atlas.solidTexels[f];
    const rect = Array.from(atlas.solidRect.subarray(f * 4, f * 4 + 4));
    if (rect[2] > 0) base.solidRect = rect;
  }
  return Object.keys(base).length > 0 ? base : null;
}

function footprintOf(atlas, f) {
  const row = atlas.footprintRowOf(f);
  if (row < 0) return null;
  const at = row * FOOTPRINT_TEXELS * 4;
  return Array.from({ length: atlas.footprintRows[at] }, (_, k) => [atlas.footprintRows[at + 4 + k * 2], atlas.footprintRows[at + 5 + k * 2]]);
}

function frameEntry(atlas, f) {
  const [x, y, w, h] = atlas.rect.subarray(f * 4, f * 4 + 4);
  const [sx, sy, sw, sh] = atlas.source.subarray(f * 4, f * 4 + 4);
  const entry = {
    frame: { x, y, w, h },
    rotated: false,
    trimmed: w !== sw || h !== sh,
    spriteSourceSize: { x: sx, y: sy, w, h },
    sourceSize: { w: sw, h: sh },
  };
  if (atlas.page[f] > 0) entry.page = atlas.page[f];
  if (atlas.has(f, F.TWIN)) {
    entry.maps = { x: atlas.mapsAt[f * 2], y: atlas.mapsAt[f * 2 + 1] };
    if (atlas.has(f, F.HEIGHTS)) entry.maps.heights = true;
    if (atlas.has(f, F.RELIEF)) entry.maps.relief = true;
  }
  if (atlas.has(f, F.UNSHADED)) entry.unshaded = true;
  const base = baseOf(atlas, f);
  if (base !== null) entry.base = base;
  const footprint = footprintOf(atlas, f);
  if (footprint !== null) entry.footprint = footprint;
  const lathe = atlas.latheFrame.indexOf(f);
  if (lathe >= 0) entry.lathe = Array.from(atlas.latheRows.subarray(lathe * LATHE_PROFILE_FLOATS, (lathe + 1) * LATHE_PROFILE_FLOATS));
  return entry;
}

function sheetEntry(atlas, s) {
  const { name, pieces, directions, artCamera } = atlas.sheets[s - 1];
  const animations = {};
  const indexToName = {};
  for (let i = 0; i < atlas.animationsIn(s); i++) {
    const own = atlas.nameIn(s, i);
    animations[own] = { index: i, prefixedName: atlas.fullAnimationName(atlas.globalOf(s, i)) };
    indexToName[i] = own;
  }
  return {
    isProxy: true, targetSheet: 'bigAtlas', prefix: `${name}_`, animations, indexToName,
    ...(pieces ? { pieces } : {}), ...(directions ? { directionsSpec: directions } : {}), ...(artCamera ? { artCamera } : {}),
  };
}

/** @param {import('./atlasTables.js').AtlasTables} atlas */
export function atlasJsonOf(atlas) {
  const names = Array.from({ length: atlas.frameCount }, (_, f) => atlas.fullFrameName(f));
  const animations = {};
  for (let g = 0; g < atlas.animationCount; g++) {
    const shown = atlas.textureFrame.subarray(atlas.animationStart[g], atlas.animationStart[g + 1]);
    animations[atlas.fullAnimationName(g)] = Array.from(shown, (f) => names[f]);
  }
  return {
    frames: Object.fromEntries(names.map((name, f) => [name, frameEntry(atlas, f)])),
    animations,
    meta: {
      format: 'RGBA8888',
      size: atlas.size,
      pages: atlas.pages,
      scale: 1,
      proxySheets: Object.fromEntries(atlas.sheets.map(({ name }, i) => [name, sheetEntry(atlas, i + 1)])),
      individualTextures: atlas.individualTextures,
      maps: atlas.mapsSize !== null,
      ...(atlas.mapsSize !== null ? { mapsSize: atlas.mapsSize } : {}),
      ...(atlas.mapsFormat !== 'heightAndNormal' ? { mapsFormat: atlas.mapsFormat } : {}),
      unshaded: atlas.unshaded,
    },
  };
}
