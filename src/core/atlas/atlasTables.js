// E-602: what the engine knows of a packed atlas, as columns: where each frame lies, what it was cut from, how it stands, and
// which frames each animation and sheet has. One SharedArrayBuffer (util/typedTree.js) that the page, the workers and the
// renderer read in place; a baked atlas's file and the atlas cache hold the same columns (atlasFile.js). The packer writes
// them (packedTables.js). Nothing is kept by name: a name is looked up the first time someone asks for it.
//
// Three numberings, each a dense range from 0:
//   frame      a picture of the atlas, the sheetless ones first, then each sheet's
//   animation  in the order components name them (frameIds.js), a piece character's last
//   texture    a frame of an animation, the animations' frames one after the other: what the render queue draws
// Sheet 0 is the atlas itself, whose animations are all of them under their full names; sheet s > 0 is the scene's, its
// animations, which are together in the atlas, numbered from 0 under their own names. A sheet's full names are `<sheet>_<name>`.

import { MAPS_HEIGHTS, MAPS_RELIEF, MAPS_TWIN, MAPS_UNSHADED } from '../../render/mapsTable.js';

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
    // E-461: each frame's highest height in its window (the twin's units; spriteMaps.js HEIGHT_UNITS a px); null in a
    // bake made before it (the lamps' columns then draw every row in the ceiling's half, as before).
    this.mapsPeak = data.mapsPeak ?? null;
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
    // By sheet (0: the atlas itself): its first frame (one more at the end), its first animation, and how many it has.
    this.sheetFrameStart = data.sheetFrameStart;
    this.sheetFirstAnimation = data.sheetFirstAnimation;
    this.sheetAnimationCount = data.sheetAnimationCount;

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
    /** @type {Map<string, number>} the animations and the frames asked for by full name, the ones there are not too */
    this._animationsAsked = new Map();
    this._framesAsked = new Map();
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
    return this.sheetAnimationCount[sheet];
  }

  /** The atlas's animation that a sheet's is, -1 past the sheet's. */
  globalOf(sheet, index) {
    return index >= 0 && index < this.sheetAnimationCount[sheet] ? this.sheetFirstAnimation[sheet] + index : -1;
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
    return animation - this.sheetFirstAnimation[this.animationSheet[animation]];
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
    let animation = this._animationsAsked.get(name);
    if (animation === undefined) {
      animation = this._ownAnimations().get(name) ?? this._inItsSheet(name, (sheet, rest) => this.globalOf(sheet, this.indexIn(sheet, rest)));
      this._animationsAsked.set(name, animation);
    }
    return animation;
  }

  /** The frame of this full name, -1 for none. */
  frameOf(name) {
    let frame = this._framesAsked.get(name);
    if (frame === undefined) {
      frame = this._framesIn(0).get(name) ?? this._inItsSheet(name, (sheet, rest) => this._framesIn(sheet).get(rest) ?? -1);
      this._framesAsked.set(name, frame);
    }
    return frame;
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
