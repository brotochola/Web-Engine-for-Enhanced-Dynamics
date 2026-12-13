// What the packer knows of an atlas while it makes one: its sheets, their animations and their frames. sourceFrames.js fills
// them from the files, atlasBuild.js places them, packedTables.js writes them down.

import { BUILTIN_FRAME_TEXELS } from '../../render/frameBase.js';

/** @typedef {{ sheet: AtlasSheet, name: string, frames: Array<AtlasFrame | undefined> }} AtlasAnimation `name`: in its sheet */

/** A sheet. Number 0 is the atlas's own: the scene's textures and the engine's built-ins, each a frame and an animation. */
export class AtlasSheet {
  /**
   * @param {number} number
   * @param {string} name '' for the atlas's own
   * @param {boolean} [pieces] a piece character's (a .lpc's, an Adobe asset's), drawn by global frame id
   */
  constructor(number, name, pieces = false) {
    this.number = number;
    this.name = name;
    this.pieces = pieces;
    /** @type {object | null} DX-DIRSPRITE: the directions its json declares; the scene builds the table. */
    this.directions = null;
    /** @type {{ floorScaleY: number, heightScaleY: number } | null} DX-MAPCAMERA: the camera its art was drawn for, null: the scene's. */
    this.artCamera = null;
    /** @type {AtlasFrame[]} */
    this.frames = [];
    /** @type {AtlasAnimation[]} */
    this.animations = [];
  }

  addAnimation(name, frames) {
    this.animations.push({ sheet: this, name, frames });
  }

  /** A frame that is an animation too. */
  addPicture(frame) {
    this.frames.push(frame);
    this.addAnimation(frame.name, [frame]);
  }
}

/** A picture the atlas holds: where it comes from, what was measured of it and, once placed, where it lies. */
export class AtlasFrame {
  /**
   * @param {AtlasSheet} sheet
   * @param {string} name in its sheet
   * @param {CanvasImageSource} sourceImg
   * @param {{ x: number, y: number, w: number, h: number }} sourceRect the part of its source that is packed
   */
  constructor(sheet, name, sourceImg, sourceRect) {
    this.sheet = sheet;
    this.name = name;
    this.sourceImg = sourceImg;
    this.sourceRect = sourceRect;
    this.width = sourceRect.w;
    this.height = sourceRect.h;
    /** Where that part starts in its sheet's frame (the trim), and that frame in the one its exporter cut it from. */
    this.sourceX = 0;
    this.sourceY = 0;
    this.exportedX = 0;
    this.exportedY = 0;
    /** The size of the whole frame, which an anchor is a fraction of. */
    this.sourceWidth = sourceRect.w;
    this.sourceHeight = sourceRect.h;

    /** DX-UNSHADED: no light touches it. */
    this.unshaded = false;
    /** @type {object | null} DX-SHADOW3D: where it stands (frameBase.js), in its own px; a render's contact replaces it (twinPage.js). */
    this.base = null;
    /** @type {Float32Array | null} DX-LATHE: its profile (latheProfile.js). */
    this.lathe = null;
    /** @type {Array<[number, number]> | null} its outline on the floor, px around its anchor */
    this.footprint = null;
    /** DX-FOOTCOLLIDER: the floorScaleY the footprint's y is in (0: unknown), and the anchor it is around (fractions of
     * the untrimmed frame; NaN: the sprite's own, as a render's footprint). */
    this.footprintFloor = 0;
    this.footprintAnchorX = NaN;
    this.footprintAnchorY = NaN;
    /** DX-PRISM: a prism was inferred from it: it stands on its contact, as a render does. */
    this.prism = false;
    /** How a render casts the sun's shadow: its card (the frame the sun sees), or its solid. */
    this.sunCard = false;
    /** Its sheet is a render's, drawn from many directions. */
    this.renderDirections = false;
    /** The floorScaleY its picture was drawn with (0: the scene's own). */
    this.artFloor = 0;

    /** What the packed part holds (frameScan.js): its alphas (frameBase.js FRAME_SOFT, FRAME_HALF; -1: not read), its
     * solid texels and its largest solid rectangle. */
    this.texels = -1;
    this.solidTexels = 0;
    /** @type {ReadonlyArray<number> | undefined} */
    this.solidRect = undefined;

    /** @type {object | null} DX-MAPS: its sheet's height and normal maps, read through the same rectangle. */
    this.maps = null;
    /** E-496: its whole frame in its sheet. Sheets of the same map files share the twin page's window of a frame at the same place. */
    this.frameRect = sourceRect;
    /** @type {{ name: string, x: number, y: number } | null} E-603: the part it draws, by which frames alike share a normal map. */
    this.part = null;
    /** @type {object | null} its sheet's pixels, read, when it has maps: the twin page takes its colour from them */
    this.sheetPixels = null;
    /** @type {{ x: number, y: number } | null} its window in the twin page */
    this.mapsAt = null;
    /** E-461: its highest height in the twin page (spriteMaps.js HEIGHT_UNITS a px; 0 without heights). */
    this.mapsPeak = 0;

    /** @type {string | null} DX-ATLASDEDUP (atlasDedup.js): its file, its texels' hash (-1: never shared), the frame whose picture it shows. */
    this.sourceUrl = null;
    this.texelHash = -1;
    /** @type {AtlasFrame | null} */
    this.aliasOf = null;

    /** @type {{ x: number, y: number, width: number, height: number, page: number } | null} where it lies in the atlas */
    this.rect = null;
    /** Its number in the atlas's tables. */
    this.index = -1;
  }

  /** Its name in the atlas. */
  get fullName() {
    return this.sheet.number === 0 ? this.name : `${this.sheet.name}_${this.name}`;
  }

  /** What a scan (frameScan.js, BUILTIN_FRAME_TEXELS) found in the packed part. */
  setTexels({ kinds, solidTexels, solidRect }) {
    this.texels = kinds;
    this.solidTexels = solidTexels;
    this.solidRect = solidRect;
  }
}

/** One of the engine's textures (atlasBuiltins.js), drawn by the page. DX-GLOWRADIUS: `unshaded` where the halos join the entities. */
export function builtinFrame(sheet, { name, image, unshaded = false }) {
  const frame = new AtlasFrame(sheet, name, image, { x: 0, y: 0, w: image.width, h: image.height });
  frame.unshaded = unshaded;
  // E-378: no scan reads a built-in: the ones drawn solid or empty say so.
  if (Object.hasOwn(BUILTIN_FRAME_TEXELS, name)) frame.setTexels(BUILTIN_FRAME_TEXELS[name]);
  return frame;
}
