// SpriteSheetRegistry.js: the sprite sheets a scene loaded, by name: which animation a name is, and the numbers components
// store for it. Names are looked up at setup; the game loop uses the numbers. The sheets' animations, frames and sizes are
// the atlas's tables (atlas/atlasTables.js), which every worker reads in the same shared memory.

import { resolveFloorScaleY, resolveHeightScaleY } from '../util/cameraView.js';
import { drawBuiltinTextures } from './atlas/atlasBuiltins.js';
import { debugWorkerLog } from '../util/debugLog.js';
import { COLUMN_ANIMATION_INDEX_MAX, assertAtlasFrameIds, assertColumnAnimations } from './atlas/frameIds.js';
import { AtlasTables } from './atlas/atlasTables.js';
import { MaxRectsPacker } from './atlas/maxRectsPacker.js';
import { buildBigAtlas, loadImage, loadSpritesheet, markFrameTexels, orderAtlasByDeclaration, paintMapsPage, twinFormatFor } from './atlas/atlasBuild.js';

export { orderAtlasByDeclaration };

/**
 * A static sprite (setSprite) is its bigAtlas animation in SpriteRenderer's spritesheetId and animationState, u16 both
 * (DX-ONEPATH decision 2, the owner's of 2026-12-06): bigAtlas and the animation's own index for bigAtlas's first
 * SPRITE_STATE_NONE animations, which hold every animation but a piece character's pieces (those come last: atlasBuild.js
 * putPiecesLast, B3); a piece past them, its character's sheet and the piece's index there: SpriteSheetRegistry.
 * bigAtlasSpriteKey.
 */

/** A character's piece named as a texture: past the components' 16-bit columns, so none (warned once a name). */
const _columnWarned = new Set();
function columnIndexMissing(name) {
  if (!_columnWarned.has(name)) {
    _columnWarned.add(name);
    console.warn(`WeedJS: "${name}" is a character's piece: no decoration, bullet, particle, mesh or LiquidFun group takes it as its texture`);
  }
  return undefined;
}

/**
 * DX-ONEPATH decision 2 (the owner's of 2026-12-06): SpriteRenderer.spritesheetId and animationState are u16: sheet ids 1
 * to SPRITE_SHEETS_MAX (0: none) and animation states 0 to SPRITE_STATE_NONE - 1 (SPRITE_STATE_NONE: none, what a sprite
 * without one holds).
 */
export const SPRITE_SHEETS_MAX = 65535;
export const SPRITE_STATE_NONE = 65535;

/**
 * A sprite's (sheet id, animation state) as one number, setSprite's and a save's key: sheet × SPRITE_KEY_STATES + state.
 * It reaches 2^32: divide and take the remainder, never `<<` or `| 0` the key itself.
 */
export const SPRITE_KEY_STATES = 65536;

/** The numbers of the sheets by their ids before a scene has any (-1: no sheet of the atlas). */
const NO_SHEETS = new Int32Array(0);

class SpriteSheetRegistry {
  /** @type {AtlasTables | null} the scene's atlas: what its sheets' animations and frames are read from */
  static atlas = null;

  /**
   * The atlas's sheets by name, bigAtlas itself first (`sheet` 0: all its animations, under their full names). `sheet`: the
   * sheet's number in the atlas's tables; `directions`: its direction table (DX-DIRSPRITE), null without one; `castsSolid`:
   * the sun casts its solid (DX-CASTER); `artCamera`: the camera it was drawn for (DX-MAPCAMERA), null: the scene's.
   * @type {Map<string, { name: string, sheet: number, directions: object | null, castsSolid: boolean, artCamera: object | null }>}
   */
  static spritesheets = new Map();

  // Components store a sheet as a number: its place in this list ('' at 0: none). A scene's own texture has one too.
  static spritesheetNames = [''];
  static spritesheetNameToId = new Map([['', 0]]);
  /** By sheet id, its number in the atlas's tables; -1 for an id that is no sheet (a texture's). */
  static _sheetOfId = NO_SHEETS;

  /**
   * A scene's atlas in place of any other: its sheets are the registry's, in the atlas's order, then its textures' names.
   * @param {AtlasTables} atlas
   * @param {Record<string, { directions?: object | null, castsSolid?: boolean }>} [marks] what the scene worked out of its
   *   sheets, by name
   */
  static installAtlas(atlas, marks = {}) {
    assertAtlasFrameIds(atlas);
    assertColumnAnimations(atlas);
    this.clearForSceneUnload();
    const add = (name, sheet, artCamera) => {
      const { directions = null, castsSolid = false } = marks[name] ?? {};
      this.spritesheets.set(name, { name, sheet, directions, castsSolid, artCamera });
      this.registerSpritesheetId(name);
    };
    add('bigAtlas', 0, null);
    atlas.sheets.forEach(({ name, artCamera = null }, i) => add(name, i + 1, artCamera));
    for (const name of atlas.individualTextures) this.registerSpritesheetId(name);
    this._readAtlas(atlas);
    debugWorkerLog(`✅ Registered bigAtlas: ${atlas.animationCount} animations, ${atlas.sheets.length} sheets`);
  }

  static _readAtlas(atlas) {
    this.atlas = atlas;
    this._sheetOfId = Int32Array.from(this.spritesheetNames, (name) => this.spritesheets.get(name)?.sheet ?? -1);
    this._frameSizeCache.clear();
  }

  /** The registry as a worker's init carries it: the atlas's tables by reference. */
  static serialize() {
    return { atlas: this.atlas?.data ?? null, sheets: [...this.spritesheets.values()], spritesheetNames: this.spritesheetNames };
  }

  /** In a worker: the page's registry. */
  static deserialize({ atlas, sheets, spritesheetNames }) {
    this.clearForSceneUnload();
    this.spritesheetNames = spritesheetNames;
    spritesheetNames.forEach((name, id) => this.spritesheetNameToId.set(name, id));
    for (const sheet of sheets) this.spritesheets.set(sheet.name, sheet);
    if (atlas !== null) this._readAtlas(new AtlasTables(atlas));
  }

  /** Nothing registered, as before any scene. */
  static clearForSceneUnload() {
    this.atlas = null;
    this.spritesheets.clear();
    this._sheetOfId = NO_SHEETS;
    this._frameSizeCache.clear();
    this.spritesheetNames = [''];
    this.spritesheetNameToId.clear();
    this.spritesheetNameToId.set('', 0);
  }

  // --- A sheet's animations, by name ---

  /** The number of the sheet of this name in the atlas's tables, -1 for none. */
  static _sheetNamed(sheetName) {
    return this.spritesheets.get(sheetName)?.sheet ?? -1;
  }

  /** A sheet's animation as one of the atlas's, -1 for none. */
  static _atlasAnimation(sheetName, animName) {
    const sheet = this._sheetNamed(sheetName);
    return sheet < 0 ? -1 : this.atlas.globalOf(sheet, this.atlas.indexIn(sheet, animName));
  }

  /** An animation's index in its sheet, -1 for none (no message: getAnimationIndex's is a game's). */
  static _animationIndexOf(sheetName, animName) {
    const sheet = this._sheetNamed(sheetName);
    return sheet < 0 ? -1 : this.atlas.indexIn(sheet, animName);
  }

  /**
   * An animation's index in its sheet, which a component stores. undefined for a name the sheet does not have (reported).
   * @param {string} sheetName
   * @param {string} animName e.g. "walk_right"
   * @returns {number|undefined}
   */
  static getAnimationIndex(sheetName, animName) {
    const sheet = this._sheetNamed(sheetName);
    if (sheet < 0) {
      console.error(`❌ Spritesheet "${sheetName}" not found in registry`);
      return undefined;
    }
    const index = this.atlas.indexIn(sheet, animName);
    if (index < 0) {
      const available = this.getAnimationNames(sheetName);
      const suggestions = this._findSimilar(animName, available).slice(0, 3);
      console.error(
        `❌ Animation "${animName}" not found in "${sheetName}"\n` +
        `   Available animations: ${available.length}\n` +
        (suggestions.length > 0 ? `   Did you mean: ${suggestions.join(', ')}?` : '')
      );
      return undefined;
    }
    // B3: past the components' 16-bit texture columns only a character's piece (frameIds.js COLUMN_ANIMATION_INDEX_MAX).
    return sheet === 0 && index > COLUMN_ANIMATION_INDEX_MAX ? columnIndexMissing(animName) : index;
  }

  /** The name of a sheet's animation, or undefined. */
  static getAnimationName(sheetName, index) {
    const sheet = this._sheetNamed(sheetName);
    return sheet < 0 ? undefined : this.atlas.nameIn(sheet, index);
  }

  /**
   * A sheet's animation: its index there and its frames' names in the atlas, or undefined.
   * @returns {{ index: number, frameCount: number, frames: string[] } | undefined}
   */
  static getAnimationData(sheetName, animName) {
    const g = this._atlasAnimation(sheetName, animName);
    if (g < 0) return undefined;
    const { atlas } = this;
    const shown = atlas.textureFrame.subarray(atlas.animationStart[g], atlas.animationStart[g + 1]);
    return {
      index: atlas.indexIn(this._sheetNamed(sheetName), animName),
      frameCount: shown.length,
      frames: Array.from(shown, (frame) => atlas.fullFrameName(frame)),
    };
  }

  /** The names of a sheet's animations, in their indexes' order. */
  static getAnimationNames(sheetName) {
    const sheet = this._sheetNamed(sheetName);
    return sheet < 0 ? [] : Array.from({ length: this.atlas.animationsIn(sheet) }, (_, i) => this.atlas.nameIn(sheet, i));
  }

  static hasAnimation(sheetName, animName) {
    return this._atlasAnimation(sheetName, animName) >= 0;
  }

  /** The frames of a sheet's animation, 0 for a name it does not have. */
  static getAnimationFrameCount(sheetName, animName) {
    const g = this._atlasAnimation(sheetName, animName);
    return g < 0 ? 0 : this.atlas.framesIn(g);
  }

  /** The atlas's full name of a sheet's animation ("civil1", "hurt": "civil1_hurt"), or null. */
  static getBigAtlasAnimName(sheetName, animName) {
    const g = this._atlasAnimation(sheetName, animName);
    return g < 0 ? null : this.atlas.fullAnimationName(g);
  }

  /**
   * The atlas's full name of one frame of a sheet's animation ("civil1", "hurt", -1: "civil1_hurt_5"), or null (reported).
   * @param {string} sheetName "bigAtlas" for a texture or an animation's full name
   * @param {string} animName
   * @param {number} [frameIndex] from the animation's start; a negative one from its end (-1: the last)
   * @returns {string|null}
   */
  static getFrameName(sheetName, animName, frameIndex = 0) {
    if (this.atlas === null) {
      console.warn('getFrameName: bigAtlas not loaded yet');
      return null;
    }
    const g = this._atlasAnimation(sheetName, animName);
    const count = g < 0 ? 0 : this.atlas.framesIn(g);
    if (count === 0) {
      console.warn(`getFrameName: Animation "${animName}" not found in sheet "${sheetName}"`);
      return null;
    }
    const k = frameIndex < 0 ? count + frameIndex : frameIndex;
    if (k < 0 || k >= count) {
      console.warn(`getFrameName: Frame index ${frameIndex} out of range for "${sheetName}" "${animName}" (has ${count} frames)`);
      return null;
    }
    return this.atlas.fullFrameName(this.atlas.textureFrame[this.atlas.animationStart[g] + k]);
  }

  // --- By the numbers components store ---

  /** The number of a sheet id's sheet in the atlas's tables, -1 for none. */
  static _sheetNumbered(spritesheetId) {
    return spritesheetId > 0 && spritesheetId < this._sheetOfId.length ? this._sheetOfId[spritesheetId] : -1;
  }

  /** The atlas's animation that a sprite of these ids shows, -1 for none. */
  static _animationShown(spritesheetId, animIndex) {
    const sheet = this._sheetNumbered(spritesheetId);
    return sheet < 0 ? -1 : this.atlas.globalOf(sheet, animIndex);
  }

  /** The animations of a sheet id's sheet, 0 for none. */
  static animationCountOf(spritesheetId) {
    const sheet = this._sheetNumbered(spritesheetId);
    return sheet < 0 ? 0 : this.atlas.animationsIn(sheet);
  }

  /**
   * DX-GPUANIM: the frames of animation `animIndex` of sheet `spritesheetId` as the renderer plays them, 0 when unknown: the
   * logic worker's end scan asks for every playing sprite (logicWorker.js _scanAnimationEnds), so it allocates nothing.
   * @param {number} spritesheetId SpriteRenderer.spritesheetId (u16)
   * @param {number} animIndex SpriteRenderer.animationState (u16)
   * @returns {number}
   */
  static frameCountOf(spritesheetId, animIndex) {
    const g = animIndex < SPRITE_STATE_NONE ? this._animationShown(spritesheetId, animIndex) : -1;
    return g < 0 ? 0 : this.atlas.framesIn(g);
  }

  /** (spritesheetId, animIndex) → { w, h }; see frameSizeOf. */
  static _frameSizeCache = new Map();

  /**
   * First-frame size in px of an animation (or static sprite), the size the renderer scales: drawn width = w × scaleX.
   * Cached by a numeric key, so a repeat call allocates nothing. null when unknown; an unknown size is not cached.
   * @param {number} spritesheetId
   * @param {number} animIndex
   * @returns {{w: number, h: number} | null}
   */
  static frameSizeOf(spritesheetId, animIndex) {
    if (!(spritesheetId > 0)) return null;
    const key = spritesheetId * 65536 + (animIndex | 0);
    let dims = this._frameSizeCache.get(key);
    if (dims === undefined) {
      dims = this.getFrameDimensionsById(spritesheetId, animIndex);
      if (!dims) return null;
      this._frameSizeCache.set(key, dims);
    }
    return dims;
  }

  /** frameSizeOf without its cache: a new object a call. */
  static getFrameDimensionsById(spritesheetId, animIndex) {
    const g = this._animationShown(spritesheetId, animIndex);
    return g < 0 ? null : this.atlas.firstFrameSize(g);
  }

  /** The size of the first frame of a sheet's animation before its trim, or null. */
  static getFrameDimensions(sheetName, animName) {
    const g = this._atlasAnimation(sheetName, animName);
    return g < 0 ? null : this.atlas.firstFrameSize(g);
  }

  /** The names of the sheets. */
  static getSpritesheetNames() {
    return Array.from(this.spritesheets.keys());
  }

  /**
   * Find similar strings (for typo suggestions)
   * Simple Levenshtein-like similarity check
   *
   * @private
   * @param {string} target - String to match
   * @param {string[]} candidates - Possible matches
   * @returns {string[]} Sorted array of similar strings
   */
  static _findSimilar(target, candidates) {
    const scored = candidates.map((candidate) => ({
      name: candidate,
      score: this._similarity(target.toLowerCase(), candidate.toLowerCase()),
    }));

    return scored
      .filter((s) => s.score > 0.3) // Only reasonably similar
      .sort((a, b) => b.score - a.score)
      .map((s) => s.name);
  }

  /**
   * Simple string similarity score (0-1)
   *
   * @private
   * @param {string} a - First string
   * @param {string} b - Second string
   * @returns {number} Similarity score (0-1)
   */
  static _similarity(a, b) {
    const longer = a.length > b.length ? a : b;
    const shorter = a.length > b.length ? b : a;

    if (longer.length === 0) return 1.0;

    // Count matching characters
    let matches = 0;
    for (let i = 0; i < shorter.length; i++) {
      if (longer.includes(shorter[i])) matches++;
    }

    return matches / longer.length;
  }

  /**
   * Validate entity spriteConfig against registry
   * Called during entity class registration
   *
   * @param {string} entityName - Entity class name (for error messages)
   * @param {Object} spriteConfig - Entity's static spriteConfig
   * @returns {boolean} True if valid
   */
  static validateSpriteConfig(entityName, spriteConfig) {
    if (!spriteConfig) {
      console.error(`❌ ${entityName}: Missing spriteConfig`);
      return false;
    }

    const { spritesheet, defaultAnimation } = spriteConfig;

    if (!spritesheet) {
      console.error(`❌ ${entityName}: spriteConfig missing "spritesheet" property`);
      return false;
    }

    if (!this.spritesheets.has(spritesheet)) {
      console.error(
        `❌ ${entityName}: Unknown spritesheet "${spritesheet}"\n` +
        `   Available: ${this.getSpritesheetNames().join(', ')}`
      );
      return false;
    }

    if (defaultAnimation && !this.hasAnimation(spritesheet, defaultAnimation)) {
      console.error(
        `❌ ${entityName}: Invalid defaultAnimation "${defaultAnimation}"\n` +
        `   Available: ${this.getAnimationNames(spritesheet).join(', ')}`
      );
      return false;
    }

    // Validate custom animation settings if provided
    if (spriteConfig.animations) {
      for (const animName of Object.keys(spriteConfig.animations)) {
        if (!this.hasAnimation(spritesheet, animName)) {
          console.warn(
            `⚠️ ${entityName}: Animation "${animName}" in spriteConfig.animations not found in spritesheet`
          );
        }
      }
    }

    return true;
  }

  /**
   * Register a spritesheet name in the ID mapping system
   * Called during asset loading to build the string → ID map
   *
   * @param {string} name - Spritesheet name to register
   * @returns {number} The assigned ID (1 to SPRITE_SHEETS_MAX), 0 past them
   */
  static registerSpritesheetId(name) {
    if (this.spritesheetNameToId.has(name)) {
      return this.spritesheetNameToId.get(name);
    }

    const id = this.spritesheetNames.length;
    if (id > SPRITE_SHEETS_MAX) {
      console.error(`❌ Too many spritesheets (max ${SPRITE_SHEETS_MAX}). Cannot register "${name}"`);
      return 0;
    }

    this.spritesheetNames.push(name);
    this.spritesheetNameToId.set(name, id);

    return id;
  }

  /**
   * Get numeric ID for a spritesheet name
   * Used when setting per-instance spritesheet
   *
   * @param {string} name - Spritesheet name
   * @returns {number} Spritesheet ID (0 = not found/use default, 1 to SPRITE_SHEETS_MAX = valid)
   */
  static getSpritesheetId(name) {
    return this.spritesheetNameToId.get(name) || 0;
  }

  /**
   * The key (sheet id × SPRITE_KEY_STATES + index) setSprite stores for bigAtlas's animation `g`: bigAtlas itself for its
   * first SPRITE_STATE_NONE animations; past them (a piece character's pieces: last in the atlas), its character's sheet and
   * its index there. -1 for none: no atlas, no such animation, or its sheet past the SPRITE_SHEETS_MAX ids.
   * @param {number} g
   * @returns {number}
   */
  static bigAtlasSpriteKey(g) {
    const { atlas } = this;
    if (atlas === null || !(g >= 0 && g < atlas.animationCount)) return -1;
    if (g < SPRITE_STATE_NONE) return this.getSpritesheetId('bigAtlas') * SPRITE_KEY_STATES + g;
    const sheet = atlas.animationSheet[g];
    const id = sheet === 0 ? 0 : this.getSpritesheetId(atlas.sheets[sheet - 1].name);
    return id === 0 ? -1 : id * SPRITE_KEY_STATES + atlas.indexInItsSheet(g);
  }

  /**
   * SpriteRenderer.getSpritesheetName's work (DX-ONEPATH decision 2: a game reads no id column): the name of the sheet
   * a sprite of these ids comes from, as setSprite and setSpritesheet take it. A sheet's own ids are that sheet; bigAtlas
   * and one of its animations, the sheet that declares the animation (setSprite stores a spritesheet's, an .lpc's or an
   * Adobe asset's sprite as bigAtlas's), else bigAtlas (a texture, a built-in). null for sheet id 0 or one no sheet has.
   * @param {number} sheetId SpriteRenderer.spritesheetId
   * @param {number} state SpriteRenderer.animationState
   * @returns {string|null}
   */
  static _sheetNameOfSprite(sheetId, state) {
    if (this._sheetNumbered(sheetId) === 0 && state < this.atlas.animationCount) {
      const sheet = this.atlas.animationSheet[state];
      return sheet === 0 ? 'bigAtlas' : this.atlas.sheets[sheet - 1].name;
    }
    return this.getSpritesheetName(sheetId);
  }

  /**
   * SpriteRenderer.getAnimationName's work: the name of the animation a sprite of these ids shows, in the sheet
   * _sheetNameOfSprite names (a texture's own name in bigAtlas). null for no sheet, or a state its sheet does not have
   * (SPRITE_STATE_NONE: a sheet set, no animation yet).
   * @param {number} sheetId SpriteRenderer.spritesheetId
   * @param {number} state SpriteRenderer.animationState
   * @returns {string|null}
   */
  static _animationNameOfSprite(sheetId, state) {
    const g = state < SPRITE_STATE_NONE ? this._animationShown(sheetId, state) : -1;
    return g < 0 ? null : this.atlas.nameInItsSheet(g);
  }

  /**
   * DX-MAPCAMERA: the camera a sheet's pictures and maps were drawn for, `{ floorScaleY, heightScaleY }` (its json's
   * meta.artCamera or its assets entry's artCamera), or null: the scene's own. By sheet name or id, on every worker.
   * @param {string|number} sheet
   * @returns {{ floorScaleY: number, heightScaleY: number } | null}
   */
  static artCameraOf(sheet) {
    const name = typeof sheet === 'number' ? this.getSpritesheetName(sheet) : sheet;
    return this.spritesheets.get(name)?.artCamera ?? null;
  }

  /**
   * Get spritesheet name from numeric ID
   * Used by pixi worker to resolve spritesheet from SharedArrayBuffer
   *
   * @param {number} id - Spritesheet ID (1 to SPRITE_SHEETS_MAX)
   * @returns {string|null} Spritesheet name or null if invalid
   */
  static getSpritesheetName(id) {
    if (id < 0 || id >= this.spritesheetNames.length) {
      return null;
    }
    return this.spritesheetNames[id] || null;
  }

  static MaxRectsPacker = MaxRectsPacker;

  /**
   * Create a unified BigAtlas from individual images and spritesheets, on this thread (the bake; a page without the atlas
   * worker): atlasBuild.js buildBigAtlas with the built-ins drawn here and the scene camera's heightScaleY.
   *
   * @param {Object} assetsConfig - Asset configuration: images by name, plus { spritesheets }
   * @param {Object} options - Packing options from config.assets (buildBigAtlas's), and:
   * @param {object} [options.camera] - DX-MAPCAMERA: the scene's camera (config.camera)
   * @param {boolean} [options.unshadedGlows] - DX-GLOWRADIUS: the glows' frames unshaded (configDefaults.js unshadedGlowsOf)
   * @returns {Promise<Object>} - buildBigAtlas's { canvases (a page each), mapsCanvas, mapsTexels, mapsSize, json, proxySheets, decals }
   *
   * @example
   * const bigAtlas = await SpriteSheetRegistry.createBigAtlas({
   *   bg: "/img/bg.jpg",
   *   bunny: "/img/bunny.png",
   *   spritesheets: {
   *     person: { json: "/img/person.json", png: "/img/person.png" },
   *     lpc: { json: "/img/lpc.json", png: "/img/lpc.png" }
   *   }
   * }, config.assets);
   */
  static async createBigAtlas(assetsConfig, options = {}) {
    const { camera = null, unshadedGlows = false, ...rest } = options;
    const builtins = drawBuiltinTextures({ unshadedGlows }).map((b) => ({ ...b, image: b.canvas }));
    return buildBigAtlas(assetsConfig, {
      ...rest,
      // DX-MAPCAMERA: the scene's heightScaleY, to which a sheet drawn for another camera has its heights scaled.
      sceneHeightScaleY: camera ? resolveHeightScaleY(camera) : NaN,
      // DX-PRISM: the floor an isometric sheet without an artCamera was drawn on.
      sceneFloorScaleY: camera ? resolveFloorScaleY(camera) : NaN,
      builtins,
    });
  }

  /** atlasBuild.js paintMapsPage (tests). */
  static _paintMapsPage(imagesToPack, maxWidth, maxHeight, keep = false) {
    return paintMapsPage(imagesToPack, maxWidth, maxHeight, keep);
  }

  /** atlasBuild.js twinFormatFor (tests). */
  static _twinFormatFor(imagesToPack) {
    return twinFormatFor(imagesToPack);
  }

  /** atlasBuild.js markFrameTexels (tests). */
  static _markFrameTexels(frames, imagesToPack) {
    markFrameTexels(frames, imagesToPack);
  }

  /** An image from its URL (atlasBuild.js loadImage): an <img> on the page, fetch and createImageBitmap in a worker. */
  static _loadImage(url) {
    return loadImage(url);
  }

  /** A spritesheet's JSON, image and maps (atlasBuild.js loadSpritesheet). */
  static _loadSpritesheet(name, config) {
    return loadSpritesheet(name, config);
  }

  // --- Texture ids ---
  //
  // What a particle, a bullet, a decoration, a mesh or a decal stores for a picture: an animation of the atlas (its first
  // frame), by its index; past the A animations, a single frame, A + its number. Full names: a texture's own ("blood"), an
  // animation's ("civil1_hurt") or a frame's ("civil1_hurt_5"). What draws an id finds its picture in a table that goes on
  // past the animations with the frames (atlas/textureMetadata.js textureIdStarts).

  /**
   * The id of a picture by name, or 0 (which draws nothing), reported.
   * @param {string} textureName
   * @param {number} [last] the largest id the caller holds (a component's 16-bit column's; a decal holds any)
   * @returns {number}
   */
  static getTextureId(textureName, last = COLUMN_ANIMATION_INDEX_MAX) {
    const animation = this.atlas === null ? -1 : this.atlas.animationOf(textureName);
    if (animation > COLUMN_ANIMATION_INDEX_MAX) return columnIndexMissing(textureName) ?? 0;
    if (animation >= 0) return animation;
    const frame = this._frameTextureId(textureName);
    if (frame >= 0 && frame <= last) return frame;
    console.warn(`getTextureId: "${textureName}" not found in animations or frames`);
    return 0;
  }

  /** A single frame's id by its full name, -1 for none. */
  static _frameTextureId(name) {
    const frame = this.atlas === null ? -1 : this.atlas.frameOf(name);
    return frame < 0 ? -1 : this.atlas.animationCount + frame;
  }

  /**
   * The id a component's texture column (u16: a mesh's, the liquid's) holds for an atlas animation, or for one of its
   * frames, by name; -1 for a name the atlas lacks, or a character's piece past the column (COLUMN_ANIMATION_INDEX_MAX).
   * @param {string} name
   * @returns {number}
   */
  static _textureIdOf(name) {
    const animation = this.atlas === null ? -1 : this.atlas.animationOf(name);
    if (animation >= 0 && animation <= COLUMN_ANIMATION_INDEX_MAX) return animation;
    const frame = this._frameTextureId(name);
    return frame <= COLUMN_ANIMATION_INDEX_MAX ? frame : -1;
  }

  /** The size of the picture a texture id draws, before its trim, or null. Cached, as frameSizeOf (its keys are >= 0). */
  static textureSizeOf(id) {
    const { atlas } = this;
    if (atlas === null || !(id >= 0 && id < atlas.animationCount + atlas.frameCount)) return null;
    let size = this._frameSizeCache.get(-1 - id);
    if (size === undefined) {
      size = id < atlas.animationCount ? atlas.firstFrameSize(id) : atlas.frameSize(id - atlas.animationCount);
      this._frameSizeCache.set(-1 - id, size);
    }
    return size;
  }

  /** The name _textureIdOf gives `id` for, or undefined. */
  static _textureNameOf(id) {
    const { atlas } = this;
    if (atlas === null || !(id >= 0 && id < atlas.animationCount + atlas.frameCount)) return undefined;
    return id < atlas.animationCount ? atlas.fullAnimationName(id) : atlas.fullFrameName(id - atlas.animationCount);
  }
}

// ES6 module export

export { SpriteSheetRegistry };
