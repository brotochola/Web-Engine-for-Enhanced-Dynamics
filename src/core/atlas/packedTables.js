// The atlas's tables (atlasTables.js) from what the packer placed (atlasBuild.js): its frames, numbered by sheet, and the
// animations that show them. Frames and animations are the packer's own objects: no name is looked up here.

import { FOOTPRINT_TEXELS, FRAME_GLOW, writeFootprintRow } from '../../render/frameBase.js';
import { LATHE_PROFILE_FLOATS } from '../../render/latheProfile.js';
import { shareTree } from '../../util/typedTree.js';
import { AtlasTables, FRAME_FLAGS as F } from './atlasTables.js';

/**
 * @typedef {import('./packedFrame.js').AtlasFrame} AtlasFrame
 * @typedef {import('./packedFrame.js').AtlasSheet} AtlasSheet
 * @typedef {import('./packedFrame.js').AtlasAnimation} AtlasAnimation
 */

/** Distinct strings in the order they come, and the text they are kept as. */
class NameList {
  constructor() {
    this._indexes = new Map();
  }

  indexOf(name) {
    let index = this._indexes.get(name);
    if (index === undefined) this._indexes.set(name, (index = this._indexes.size));
    return index;
  }

  text() {
    return new TextEncoder().encode([...this._indexes.keys()].join('\0'));
  }
}

/**
 * Numbers the frames (`index`): by sheet, each sheet's in its animations' order, then the ones no animation shows.
 * @param {AtlasSheet[]} sheets the atlas's own first
 * @returns {{ frames: AtlasFrame[], sheetFrameStart: Uint32Array }}
 */
function numberFrames(sheets) {
  const frames = [];
  const sheetFrameStart = new Uint32Array(sheets.length + 1);
  const add = (frame) => {
    if (frame === undefined || frame.index >= 0) return;
    frame.index = frames.length;
    frames.push(frame);
  };
  sheets.forEach((sheet, s) => {
    for (const animation of sheet.animations) animation.frames.forEach(add);
    sheet.frames.forEach(add);
    sheetFrameStart[s + 1] = frames.length;
  });
  return { frames, sheetFrameStart };
}

/** Where a frame stands (frameBase.js), into its three floats at `at`; returns its marks. */
function writeStance(base, at, { base: stands, maps, renderDirections, sunCard, artFloor }) {
  if (stands === null) return 0;
  const { contact, heightPerRow, bottom, cx, rx, ry } = stands;
  if (contact >= 0) {
    base[at] = contact;
    base[at + 1] = heightPerRow;
    base[at + 2] = artFloor;
    return F.CONTACT | (sunCard ? F.CARD : 0);
  }
  // N-412: a render with no height map (its frames drawn from many directions, a light shown the frame it sees) stands on
  // its lowest opaque row, that far from its anchor towards the light, as a render with one stands on its contact; measured
  // as a picture of one view, its card stood that far towards the camera, and a barn's or a car's shadow came out below it.
  // It casts its card for every light (no heights to build columns from).
  if (renderDirections && !maps?.heightImg) {
    base[at] = bottom - 0.5;
    base[at + 1] = -1;
    base[at + 2] = artFloor;
    return F.CONTACT | F.CARD | F.MAPLESS;
  }
  base[at] = cx;
  base[at + 1] = rx;
  base[at + 2] = ry;
  return F.ELLIPSE;
}

/** A frame into the columns, at its number. */
function writeFrame(c, frame) {
  const f = frame.index;
  const { rect, mapsAt, maps, texels, solidRect } = frame;
  const at = f * 4;
  c.rect[at] = rect.x;
  c.rect[at + 1] = rect.y;
  c.rect[at + 2] = rect.width;
  c.rect[at + 3] = rect.height;
  c.source[at] = frame.sourceX + frame.exportedX;
  c.source[at + 1] = frame.sourceY + frame.exportedY;
  c.source[at + 2] = frame.sourceWidth;
  c.source[at + 3] = frame.sourceHeight;
  c.page[f] = rect.page;
  let flags = (frame.unshaded ? F.UNSHADED : 0) | writeStance(c.base, f * 3, frame);
  if (mapsAt !== null) {
    c.mapsAt[f * 2] = mapsAt.x;
    c.mapsAt[f * 2 + 1] = mapsAt.y;
    c.mapsPeak[f] = frame.mapsPeak;
    // DX-RELIEF: a relief map counts where there is no height map.
    flags |= F.TWIN | (maps.heightImg ? F.HEIGHTS : maps.reliefImg ? F.RELIEF : 0);
  }
  if (texels >= 0) {
    // H-EDGE: an unshaded sheet's solid pixels may be drawn in DX-DEPTH's edge pass.
    c.texels[f] = texels | (frame.unshaded ? FRAME_GLOW : 0);
    c.solidTexels[f] = frame.solidTexels;
    if (solidRect !== undefined) c.solidRect.set(solidRect, at);
    flags |= F.SCANNED;
  }
  c.flags[f] = flags;
}

/** The frames with a footprint and with a lathe profile, and the rows their textures hold. */
function rowTables(frames, flags) {
  // A render with its footprint casts its solid swept north to it: only one that stands on a contact of its heights.
  const withFootprint = frames.filter(({ index, footprint }) => footprint !== null && (flags[index] & (F.CONTACT | F.MAPLESS)) === F.CONTACT);
  const footprintRows = new Float32Array(withFootprint.length * FOOTPRINT_TEXELS * 4);
  withFootprint.forEach((f, row) => writeFootprintRow(footprintRows, row, f.footprint, f.footprintFloor, f.footprintAnchorX, f.footprintAnchorY));
  const withLathe = frames.filter(({ lathe }) => lathe !== null);
  const latheRows = new Float32Array(withLathe.length * LATHE_PROFILE_FLOATS);
  // To half a px.
  withLathe.forEach(({ lathe }, row) => latheRows.set(lathe.map((v) => Math.round(v * 2) / 2), row * LATHE_PROFILE_FLOATS));
  const numbers = (list) => Uint32Array.from(list, ({ index }) => index);
  return { footprintFrame: numbers(withFootprint), footprintRows, latheFrame: numbers(withLathe), latheRows };
}

/**
 * The tables of a packed atlas.
 * @param {object} packed
 * @param {AtlasSheet[]} packed.sheets the atlas's own (number 0: the scene's textures, the built-ins), then the scene's
 * @param {AtlasAnimation[]} packed.animations all of them in the atlas's order, each sheet's together and in its own order.
 *   A frame its sheet lacks (undefined) shows the atlas's first, _empty
 * @param {{ w: number, h: number }} packed.size the texture array's: its largest page's
 * @param {Array<{ w: number, h: number }>} packed.pages
 * @param {{ w: number, h: number } | null} packed.mapsSize the twin page's, null without one
 * @param {'heightAndNormal' | 'normalOnly'} packed.mapsFormat
 * @param {string[]} packed.individualTextures the scene's textures
 * @returns {AtlasTables}
 */
export function packedTables({ sheets, animations, size, pages, mapsSize, mapsFormat, individualTextures }) {
  const { frames, sheetFrameStart } = numberFrames(sheets);
  const names = new NameList();
  const n = frames.length;
  const columns = {
    rect: new Float32Array(n * 4),
    source: new Float32Array(n * 4),
    page: new Uint8Array(n),
    flags: new Uint16Array(n),
    base: new Float32Array(n * 3),
    texels: new Uint8Array(n),
    solidTexels: new Uint32Array(n),
    solidRect: new Uint16Array(n * 4),
    mapsAt: new Uint16Array(n * 2),
    mapsPeak: new Uint16Array(n),
    frameName: Uint32Array.from(frames, ({ name }) => names.indexOf(name)),
  };
  for (const frame of frames) writeFrame(columns, frame);

  const animationStart = new Uint32Array(animations.length + 1);
  const sheetFirstAnimation = new Uint32Array(sheets.length);
  const sheetAnimationCount = new Uint32Array(sheets.length);
  animations.forEach(({ sheet, frames: shown }, g) => {
    animationStart[g + 1] = animationStart[g] + shown.length;
    if (sheetAnimationCount[sheet.number]++ === 0) sheetFirstAnimation[sheet.number] = g;
  });
  // Sheet 0 is the whole atlas: every animation, under its full name.
  sheetFirstAnimation[0] = 0;
  sheetAnimationCount[0] = animations.length;
  const textureFrame = new Uint32Array(animationStart[animations.length]);
  let texture = 0;
  for (const { frames: shown } of animations) for (const frame of shown) textureFrame[texture++] = frame === undefined ? 0 : frame.index;

  return new AtlasTables(shareTree({
    size,
    pages,
    mapsSize,
    mapsFormat,
    unshaded: frames.some(({ unshaded }) => unshaded),
    individualTextures,
    sheets: sheets.slice(1).map(({ name, pieces, directions, artCamera }) => ({
      name,
      pieces,
      ...(directions ? { directions } : {}),
      ...(artCamera ? { artCamera } : {}),
    })),
    ...columns,
    ...rowTables(frames, columns.flags),
    animationStart,
    animationSheet: Uint16Array.from(animations, ({ sheet }) => sheet.number),
    animationName: Uint32Array.from(animations, ({ name }) => names.indexOf(name)),
    textureFrame,
    sheetFrameStart,
    sheetFirstAnimation,
    sheetAnimationCount,
    names: names.text(),
  }));
}
