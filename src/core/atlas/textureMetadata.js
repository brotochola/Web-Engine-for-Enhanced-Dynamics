// The render queue's texture metadata (Scene.buildTextureMetadata's body, moved here with the atlas's other page work):
// the lookup tables from which the particle worker computes a globalTextureId and the emit finds a sprite's texture in one
// step, read from the atlas's tables.

import { shareTree } from '../../util/typedTree.js';
import { SPRITE_STATE_NONE, SpriteSheetRegistry } from '../spriteSheetRegistry.js';
import { COLUMN_ANIMATION_INDEX_MAX } from './frameIds.js';

/** The queue's id of no texture (preRenderEmit.c INVALID_TEXTURE). */
const INVALID_TEXTURE_ID = 0xffffff;

/**
 * The first texture of every id a texture column can hold: the animations', then past them each single frame's (its first
 * texture, `none` for a frame no animation shows). An atlas with more animations than a column's ids (a crowd's pieces)
 * names no frame.
 * @param {import('./atlasTables.js').AtlasTables} atlas
 * @param {number} none
 * @returns {Int32Array}
 */
export function textureIdStarts(atlas, none) {
  const { animationCount, textureFrame } = atlas;
  const frames = Math.max(0, Math.min(atlas.frameCount, COLUMN_ANIMATION_INDEX_MAX + 1 - animationCount));
  const out = new Int32Array(animationCount + frames).fill(none, animationCount);
  out.set(atlas.animationStart.subarray(0, animationCount));
  for (let t = textureFrame.length - 1; t >= 0; t--) if (textureFrame[t] < frames) out[animationCount + textureFrame[t]] = t;
  return out;
}

/** Each texture's frame's size before its trim, a column each. */
function textureSizes({ textureFrame, source }) {
  return {
    frameWidth: Uint16Array.from(textureFrame, (frame) => source[frame * 4 + 2]),
    frameHeight: Uint16Array.from(textureFrame, (frame) => source[frame * 4 + 3]),
  };
}

/**
 * Build texture metadata for the render queue system. animationFrameStart and animationFrameCount go on past the
 * animations with the single frames' ids (textureIdStarts), one frame each, so whatever draws a texture column's id
 * draws a frame's too.
 *
 * proxyToGlobalAnim, by sheet id: the atlas's animation that each of the sheet's is, up to the last a sprite's state names
 * (DX-ONEPATH decision 2: SPRITE_STATE_NONE is none); bigAtlas's own are themselves. animationNameToIndex: the animations of
 * no sheet (the textures, the built-ins pre-render draws with). frameWidth, frameHeight: by texture, before its trim.
 * @param {typeof SpriteSheetRegistry} [registry]
 * @returns {{ animationFrameStart: Int32Array, animationFrameCount: Int32Array, proxyToGlobalAnim: Record<string, Uint32Array>,
 *   animationNameToIndex: Record<string, number>, totalFrames: number, frameWidth: Uint16Array, frameHeight: Uint16Array } | null}
 *   its arrays views of one SharedArrayBuffer
 */
export function buildTextureMetadata(registry = SpriteSheetRegistry) {
  const { atlas } = registry;
  if (atlas === null) {
    console.warn('[Scene] bigAtlas not found, texture metadata not built');
    return null;
  }
  const animationFrameStart = textureIdStarts(atlas, INVALID_TEXTURE_ID);
  const animationFrameCount = new Int32Array(animationFrameStart.length).fill(1);
  for (let g = 0; g < atlas.animationCount; g++) animationFrameCount[g] = atlas.framesIn(g);
  const proxyToGlobalAnim = {};
  for (const { name, sheet } of registry.spritesheets.values()) {
    const states = Math.min(atlas.animationsIn(sheet), SPRITE_STATE_NONE);
    proxyToGlobalAnim[registry.getSpritesheetId(name)] = Uint32Array.from({ length: states }, (_, state) => atlas.globalOf(sheet, state));
  }
  return shareTree({
    animationFrameStart,
    animationFrameCount,
    proxyToGlobalAnim,
    animationNameToIndex: atlas.ownAnimations(),
    totalFrames: atlas.textureCount,
    ...textureSizes(atlas),
  });
}
