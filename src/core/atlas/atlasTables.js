// E-602: what the engine knows of a packed atlas, as columns: where each frame lies, what it was cut from, how it stands, and
// which frames each animation and sheet has. One SharedArrayBuffer (util/typedTree.js) that the page, the workers and the
// renderer read in place; a baked atlas's file and the atlas cache hold the same columns (atlasFile.js). Nothing is kept
// by name: a name is looked up the first time someone asks for it.
//
// Three numberings, each a dense range from 0:
//   frame      a picture of the atlas, the sheetless ones first, then each sheet's
//   animation  in the order components name them (frameIds.js), a piece character's last
//   texture    a frame of an animation, the animations' frames one after the other: what the render queue draws
// Sheet 0 is the atlas itself, whose animations are all of them under their full names; sheet s > 0 is the scene's, its
// animations numbered from 0 under their own names. A sheet's full names are `<sheet>_<name>`.

import { FOOTPRINT_TEXELS, frameBaseWithBuiltinTexels, writeFootprintRow } from '../../render/frameBase.js';
import { LATHE_PROFILE_FLOATS } from '../../render/latheProfile.js';
import { MAPS_HEIGHTS, MAPS_RELIEF, MAPS_TWIN, MAPS_UNSHADED } from '../../render/mapsTable.js';
import { shareTree } from '../../util/typedTree.js';

/** A frame's marks (`flags`): the maps table's own (mapsTable.js MAPS_*) in the low bits, then how it stands and is read. */
export const FRAME_FLAGS = Object.freeze({
  TWIN: MAPS_TWIN,
  HEIGHTS: MAPS_HEIGHTS,
  RELIEF: MAPS_RELIEF,
  UNSHADED: MAPS_UNSHADED,
  /** `base` is a picture's of one view: the centre and the radii of what stands on the floor. */
  ELLIPSE: 16,
  /** `base` is a render's: its lowest contact, its height per row, the floorScaleY it was drawn with (0: the scene's). */
  CONTACT: 32,
  /** The render casts its card for the sun. */
  CARD: 64,
  /** N-412: a render with no height map. */
  MAPLESS: 128,
  /** Its texels were read: `texels`, `solidTexels` and `solidRect` hold (frameBase.js FRAME_*). */
  SCANNED: 256,
});
const F = FRAME_FLAGS;

/** The index of `value` in the sorted `starts` whose range holds it: starts[i] <= value < starts[i + 1]. */
function rangeOf(starts, value) {
  let lo = 0;
  let hi = starts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= value) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Where `value` is in a sorted column, or -1. */
function placeOf(sorted, value) {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] === value) return mid;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

export class AtlasTables {
  /** @param {object} data the columns and the few plain values: what a message, a bake and the cache carry */
  constructor(data) {
    this.data = data;
    /** The texture array's size, each page's, the twin page's (null: no sheet has maps) and its format. */
    this.size = data.size;
    this.pages = data.pages;
    this.mapsSize = data.mapsSize;
    this.mapsFormat = data.mapsFormat;
    /** Whether a sheet is unshaded. */
    this.unshaded = data.unshaded;
    /** The scene's own textures, which a sprite also takes as a sheet. */
    this.individualTextures = data.individualTextures;
    /** @type {Array<{ name: string, pieces: boolean, directions?: object, artCamera?: { floorScaleY: number, heightScaleY: number } }>} sheet s is sheets[s - 1] */
    this.sheets = data.sheets;

    // By frame. rect: x, y, w, h in its page. source: where the packed picture starts in the frame it was trimmed from, and
    // that frame's size. base, flags: FRAME_FLAGS. mapsAt: its window in the twin page. solidRect: x, y, w, h in the frame.
    this.rect = data.rect;
    this.source = data.source;
    this.page = data.page;
    this.flags = data.flags;
    this.base = data.base;
    this.texels = data.texels;
    this.solidTexels = data.solidTexels;
    this.solidRect = data.solidRect;
    this.mapsAt = data.mapsAt;
    this.frameName = data.frameName;
    // The few frames with a footprint and with a lathe profile, in order, and the rows their textures hold.
    this.footprintFrame = data.footprintFrame;
    this.footprintRows = data.footprintRows;
    this.latheFrame = data.latheFrame;
    this.latheRows = data.latheRows;
    // By animation: its first texture (one more at the end: the textures' count), its sheet and its name there.
    this.animationStart = data.animationStart;
    this.animationSheet = data.animationSheet;
    this.animationName = data.animationName;
    // By texture: its frame.
    this.textureFrame = data.textureFrame;
    // By sheet (0: the atlas's own): where its frames and its list of animations start, one more at the end.
    this.sheetFrameStart = data.sheetFrameStart;
    this.sheetAnimationStart = data.sheetAnimationStart;
    this.sheetAnimations = data.sheetAnimations;

    this.frameCount = this.page.length;
    this.animationCount = this.animationSheet.length;
    this.textureCount = this.textureFrame.length;

    this._nameBytes = data.names;
    /** @type {string[] | null} the names' text, read on the first lookup */
    this._names = null;
    /** @type {Map<string, number>} a sheet's number by its name */
    this._sheetByName = new Map(this.sheets.map((sheet, i) => [sheet.name, i + 1]));
    /** @type {Array<Map<string, number> | undefined>} each sheet's animations and frames by their names there, made on its first lookup */
    this._animationsOfSheet = [];
    this._framesOfSheet = [];
    /** @type {Map<string, number>} the atlas's animations asked for by full name */
    this._animationsAsked = new Map();
  }

  _name(index) {
    // slice: TextDecoder reads no shared memory.
    if (this._names === null) this._names = new TextDecoder().decode(this._nameBytes.slice()).split('\0');
    return this._names[index];
  }

  /** The number of the sheet of this name, 0 for none. */
  sheetOf(name) {
    return this._sheetByName.get(name) ?? 0;
  }

  // --- A sheet's animations (sheet 0: the atlas's) ---

  animationsIn(sheet) {
    return sheet === 0 ? this.animationCount : this.sheetAnimationStart[sheet + 1] - this.sheetAnimationStart[sheet];
  }

  /** The atlas's animation that a sheet's is, -1 past the sheet's. */
  globalOf(sheet, index) {
    if (!(index >= 0 && index < this.animationsIn(sheet))) return -1;
    return sheet === 0 ? index : this.sheetAnimations[this.sheetAnimationStart[sheet] + index];
  }

  nameIn(sheet, index) {
    const g = this.globalOf(sheet, index);
    if (g < 0) return undefined;
    return sheet === 0 ? this.fullAnimationName(g) : this._name(this.animationName[g]);
  }

  /** The index in a sheet of its animation of this name, -1 for none. */
  indexIn(sheet, name) {
    if (sheet === 0) return this.animationOf(name);
    let byName = this._animationsOfSheet[sheet];
    if (byName === undefined) {
      byName = new Map();
      for (let i = 0; i < this.animationsIn(sheet); i++) byName.set(this.nameIn(sheet, i), i);
      this._animationsOfSheet[sheet] = byName;
    }
    return byName.get(name) ?? -1;
  }

  /** The frames of one of the atlas's animations. */
  framesIn(animation) {
    return this.animationStart[animation + 1] - this.animationStart[animation];
  }

  /** The atlas's animation that a texture belongs to. */
  animationOfTexture(texture) {
    return rangeOf(this.animationStart, texture);
  }

  /** An animation's name and index in the sheet that has it (a texture's and a built-in's: the atlas's own). */
  nameInItsSheet(animation) {
    return this._name(this.animationName[animation]);
  }

  indexInItsSheet(animation) {
    const sheet = this.animationSheet[animation];
    if (sheet === 0) return animation;
    return this.sheetAnimations.indexOf(animation, this.sheetAnimationStart[sheet]) - this.sheetAnimationStart[sheet];
  }

  // --- Full names ---

  fullAnimationName(animation) {
    const sheet = this.animationSheet[animation];
    const name = this._name(this.animationName[animation]);
    return sheet === 0 ? name : `${this.sheets[sheet - 1].name}_${name}`;
  }

  fullFrameName(frame) {
    const sheet = rangeOf(this.sheetFrameStart, frame);
    const name = this._name(this.frameName[frame]);
    return sheet === 0 ? name : `${this.sheets[sheet - 1].name}_${name}`;
  }

  /** The atlas's animation of this full name, -1 for none. */
  animationOf(name) {
    let g = this._animationsAsked.get(name);
    if (g !== undefined) return g;
    g = this._ownAnimations().get(name) ?? this._inItsSheet(name, (sheet, rest) => this.globalOf(sheet, this.indexIn(sheet, rest)));
    if (g >= 0) this._animationsAsked.set(name, g);
    return g;
  }

  /** The frame of this full name, -1 for none. */
  frameOf(name) {
    return this._framesIn(0).get(name) ?? this._inItsSheet(name, (sheet, rest) => this._framesIn(sheet).get(rest) ?? -1);
  }

  /** `find` of a full name's sheet and the rest of it, for each sheet whose name it starts with: the first found, or -1. */
  _inItsSheet(name, find) {
    for (let at = name.indexOf('_'); at >= 0; at = name.indexOf('_', at + 1)) {
      const sheet = this.sheetOf(name.slice(0, at));
      const found = sheet > 0 ? find(sheet, name.slice(at + 1)) : -1;
      if (found >= 0) return found;
    }
    return -1;
  }

  /** The animations of no sheet (the scene's textures, the engine's built-ins) by name: each one's index in the atlas. */
  ownAnimations() {
    return Object.fromEntries(this._ownAnimations());
  }

  _ownAnimations() {
    let byName = this._animationsOfSheet[0];
    if (byName === undefined) {
      byName = new Map();
      for (let g = 0; g < this.animationCount; g++) if (this.animationSheet[g] === 0) byName.set(this._name(this.animationName[g]), g);
      this._animationsOfSheet[0] = byName;
    }
    return byName;
  }

  _framesIn(sheet) {
    let byName = this._framesOfSheet[sheet];
    if (byName === undefined) {
      byName = new Map();
      for (let f = this.sheetFrameStart[sheet]; f < this.sheetFrameStart[sheet + 1]; f++) byName.set(this._name(this.frameName[f]), f);
      this._framesOfSheet[sheet] = byName;
    }
    return byName;
  }

  // --- A frame ---

  /** The first texture that shows a frame, -1 for a frame no animation has. */
  textureOfFrame(frame) {
    return this.textureFrame.indexOf(frame);
  }

  /** The size of an animation's first frame before its trim, or null for an animation of none. */
  firstFrameSize(animation) {
    if (!(animation >= 0 && animation < this.animationCount) || this.framesIn(animation) === 0) return null;
    return this.frameSize(this.textureFrame[this.animationStart[animation]]);
  }

  /** A frame's size before its trim. */
  frameSize(frame) {
    return { w: this.source[frame * 4 + 2], h: this.source[frame * 4 + 3] };
  }

  has(frame, flag) {
    return (this.flags[frame] & flag) !== 0;
  }

  /** Where a frame stands, as frameBase.js measures it (its texels apart), or null for a frame with nothing on the floor. */
  standingBase(frame) {
    const { base } = this;
    const at = frame * 3;
    if (this.has(frame, F.CONTACT)) {
      return {
        contact: base[at], heightPerRow: base[at + 1], artFloor: base[at + 2], card: this.has(frame, F.CARD), mapless: this.has(frame, F.MAPLESS),
      };
    }
    return this.has(frame, F.ELLIPSE) ? { cx: base[at], rx: base[at + 1], ry: base[at + 2] } : null;
  }

  /** The row of a frame in the footprints' texture, -1 without one. */
  footprintRowOf(frame) {
    return placeOf(this.footprintFrame, frame);
  }

  // --- A sheet's stance (a render's sheet stands on contacts) ---

  _someFirstFrame(sheet, test) {
    for (let i = 0; i < this.animationsIn(sheet); i++) {
      const g = this.globalOf(sheet, i);
      if (this.framesIn(g) > 0 && test(this.textureFrame[this.animationStart[g]])) return true;
    }
    return false;
  }

  /**
   * N-203: whether a sheet stands on a contact (a render with height maps): the lamps cast its solid. N-412: a render
   * without one stands on a contact for its card alone.
   */
  sheetStandsOnContact(sheet) {
    return this._someFirstFrame(sheet, (f) => this.has(f, F.CONTACT) && !this.has(f, F.MAPLESS));
  }

  /** Whether the sun casts a sheet's solid: it stands on a contact and does not cast its card. */
  sheetCastsSolid(sheet) {
    return this._someFirstFrame(sheet, (f) => this.has(f, F.CONTACT) && !this.has(f, F.MAPLESS) && !this.has(f, F.CARD));
  }

  /** The floorScaleY a sheet's renders were drawn with, 0 for none of their own. */
  sheetArtFloor(sheet) {
    let floor = 0;
    this._someFirstFrame(sheet, (f) => {
      floor = this.has(f, F.CONTACT) ? this.base[f * 3 + 2] : 0;
      return floor > 0;
    });
    return floor;
  }
}

/** Distinct strings in the order they come, and the text they are kept as. */
class NameList {
  constructor() {
    this._indexes = new Map();
  }

  indexOf(name) {
    if (!this._indexes.has(name)) this._indexes.set(name, this._indexes.size);
    return this._indexes.get(name);
  }

  text() {
    return new TextEncoder().encode([...this._indexes.keys()].join('\0'));
  }
}

/**
 * The atlas's frames as the tables number them: by sheet, each sheet's in its animations' order, then the ones no animation shows.
 * @returns {{ names: string[], sheetStart: Uint32Array, rest: string[] }} full names; each one's name in its sheet
 */
function orderedFrames(json, sheets) {
  const sheetOfName = new Map(sheets.map((name, i) => [name, i + 1]));
  const sheetOfFrame = (name) => {
    let sheet = 0;
    for (let at = name.indexOf('_'); at >= 0; at = name.indexOf('_', at + 1)) sheet = sheetOfName.get(name.slice(0, at)) ?? sheet;
    return sheet;
  };
  const bySheet = Array.from({ length: sheets.length + 1 }, () => []);
  const seen = new Set();
  const add = (name) => {
    if (seen.has(name) || !json.frames[name]) return;
    seen.add(name);
    bySheet[sheetOfFrame(name)].push(name);
  };
  for (const list of Object.values(json.animations)) for (const name of list) add(name);
  for (const name of Object.keys(json.frames)) add(name);
  const sheetStart = new Uint32Array(sheets.length + 2);
  bySheet.forEach((names, s) => { sheetStart[s + 1] = sheetStart[s] + names.length; });
  return {
    names: bySheet.flat(),
    sheetStart,
    rest: bySheet.flatMap((names, s) => names.map((name) => (s === 0 ? name : name.slice(sheets[s - 1].length + 1)))),
  };
}

/** What a frame's json entry says, into the columns at frame f. */
function writeFrame(c, f, name, entry) {
  const { frame, spriteSourceSize: at, sourceSize: size } = entry;
  c.rect.set([frame.x, frame.y, frame.w, frame.h], f * 4);
  c.source.set([at?.x ?? 0, at?.y ?? 0, size?.w ?? frame.w, size?.h ?? frame.h], f * 4);
  c.page[f] = entry.page ?? 0;
  let flags = entry.unshaded === true ? F.UNSHADED : 0;
  if (entry.maps) {
    c.mapsAt.set([entry.maps.x, entry.maps.y], f * 2);
    flags |= F.TWIN | (entry.maps.heights === true ? F.HEIGHTS : 0) | (entry.maps.relief === true ? F.RELIEF : 0);
  }
  const base = frameBaseWithBuiltinTexels(name, entry.base);
  if (base?.contact >= 0) {
    c.base.set([base.contact, base.heightPerRow, base.artFloor ?? 0], f * 3);
    flags |= F.CONTACT | (base.card === true ? F.CARD : 0) | (base.mapless === true ? F.MAPLESS : 0);
  } else if (base?.cx !== undefined) {
    c.base.set([base.cx, base.rx, base.ry], f * 3);
    flags |= F.ELLIPSE;
  }
  if (typeof base?.texels === 'number') {
    c.texels[f] = base.texels;
    c.solidTexels[f] = base.solidTexels ?? 0;
    c.solidRect.set(base.solidRect ?? [0, 0, 0, 0], f * 4);
    flags |= F.SCANNED;
  }
  c.flags[f] = flags;
}

/**
 * A packed atlas's description (atlasBuild.js's json: frames and animations by name, meta) as its tables.
 * @param {{ frames: Record<string, object>, animations: Record<string, string[]>, meta: object }} json
 * @returns {AtlasTables}
 */
export function atlasTablesOf(json) {
  const { meta = {} } = json;
  const sheetEntries = Object.entries(meta.proxySheets ?? {});
  const sheetNames = sheetEntries.map(([name]) => name);
  const names = new NameList();
  const { names: frames, sheetStart, rest } = orderedFrames({ frames: json.frames ?? {}, animations: json.animations }, sheetNames);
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
    frameName: Uint32Array.from(rest, (name) => names.indexOf(name)),
  };
  const footprints = [];
  const lathes = [];
  frames.forEach((name, f) => {
    const entry = json.frames[name];
    writeFrame(columns, f, name, entry);
    if (entry.footprint) footprints.push([f, entry.footprint]);
    if (entry.lathe?.length === LATHE_PROFILE_FLOATS) lathes.push([f, entry.lathe]);
  });
  const footprintRows = new Float32Array(footprints.length * FOOTPRINT_TEXELS * 4);
  footprints.forEach(([, polygon], row) => writeFootprintRow(footprintRows, row, polygon));

  const animations = Object.entries(json.animations);
  const animationByName = new Map(animations.map(([name], g) => [name, g]));
  const animationSheet = new Uint16Array(animations.length);
  const animationName = Uint32Array.from(animations, ([name]) => names.indexOf(name));
  const sheetAnimationStart = new Uint32Array(sheetNames.length + 2);
  const sheetAnimations = [];
  sheetEntries.forEach(([, sheet], i) => {
    const inOrder = Object.entries(sheet.animations ?? {}).sort(([, a], [, b]) => a.index - b.index);
    for (const [name, { prefixedName }] of inOrder) {
      const g = animationByName.get(prefixedName);
      sheetAnimations.push(g);
      animationSheet[g] = i + 1;
      animationName[g] = names.indexOf(name);
    }
    sheetAnimationStart[i + 2] = sheetAnimations.length;
  });
  const animationStart = new Uint32Array(animations.length + 1);
  const frameByName = new Map(frames.map((name, f) => [name, f]));
  const textureFrame = [];
  animations.forEach(([, list], g) => {
    for (const name of list) textureFrame.push(frameByName.get(name) ?? 0);
    animationStart[g + 1] = textureFrame.length;
  });

  return new AtlasTables(shareTree({
    size: meta.size ?? { w: 1, h: 1 },
    pages: (meta.pages ?? [meta.size ?? { w: 1, h: 1 }]).map(({ w, h }) => ({ w, h })),
    mapsSize: meta.mapsSize ?? null,
    mapsFormat: meta.mapsFormat ?? 'heightAndNormal',
    unshaded: meta.unshaded === true,
    individualTextures: meta.individualTextures ?? [],
    sheets: sheetEntries.map(([name, { pieces, directionsSpec, artCamera }]) => ({
      name,
      pieces: pieces === true,
      ...(directionsSpec ? { directions: directionsSpec } : {}),
      ...(artCamera ? { artCamera } : {}),
    })),
    ...columns,
    footprintFrame: Uint32Array.from(footprints, ([f]) => f),
    footprintRows,
    latheFrame: Uint32Array.from(lathes, ([f]) => f),
    latheRows: Float32Array.from(lathes.flatMap(([, profile]) => profile)),
    animationStart,
    animationSheet,
    animationName,
    textureFrame: Uint32Array.from(textureFrame),
    sheetFrameStart: sheetStart,
    sheetAnimationStart,
    sheetAnimations: Uint32Array.from(sheetAnimations),
    names: names.text(),
  }));
}
