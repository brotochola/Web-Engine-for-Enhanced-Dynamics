// The render queue's texture metadata (Scene.buildTextureMetadata's body, moved here with the atlas's other page work):
// the lookup tables from which the particle worker computes a globalTextureId and the Pixi worker finds a texture in one
// step, built from the registry once bigAtlas and its proxies are registered.

import { SpriteSheetRegistry, SPRITE_STATE_NONE } from '../spriteSheetRegistry.js';
import { COLUMN_ANIMATION_INDEX_MAX } from './frameIds.js';

/** The queue's id of no texture (preRenderEmit.c INVALID_TEXTURE). */
const INVALID_TEXTURE_ID = 0xffffff;

/**
 * The first texture of every id a texture column can hold: the animations' (`starts`), then past them each single frame's
 * (`ids`, by name: atlasFrames.js frameTextureIds), its own place in the list of every animation's frames; `none` for a
 * frame no animation shows. An atlas with more animations than a column's ids (a crowd's pieces) names no frame.
 * @param {number[]} starts animationFrameStart
 * @param {string[][]} frameNames each animation's frames, in the same order
 * @param {Record<string, number> | null} ids
 * @param {number} none
 * @returns {number[]} a new list
 */
export function textureIdStarts(starts, frameNames, ids, none) {
  const out = starts.slice();
  if (!ids || starts.length > COLUMN_ANIMATION_INDEX_MAX) return out;
  const at = new Map();
  for (let a = 0; a < starts.length; a++) {
    const frames = frameNames[a];
    for (let f = 0; f < frames.length; f++) if (!at.has(frames[f])) at.set(frames[f], starts[a] + f);
  }
  for (const [name, id] of Object.entries(ids)) if (id <= COLUMN_ANIMATION_INDEX_MAX) out[id] = at.get(name) ?? none;
  return out;
}

/**
 * Build texture metadata for the render queue system. animationFrameStart and animationFrameCount go on past the
 * animations with the single frames' ids (textureIdStarts), one frame each, so whatever draws a texture column's id
 * draws a frame's too.
 * @param {typeof SpriteSheetRegistry} [registry]
 * @returns {{ animationFrameStart: number[], animationFrameCount: number[], proxyToGlobalAnim: object,
 *   animationNameToIndex: Record<string, number>, totalFrames: number, frameWidth?: Uint16Array, frameHeight?: Uint16Array } | null}
 */
export function buildTextureMetadata(registry = SpriteSheetRegistry) {
  const bigAtlas = registry.spritesheets.get('bigAtlas');
  if (!bigAtlas) {
    console.warn('[Scene] bigAtlas not found, texture metadata not built');
    return null;
  }

  // Build animation frame offsets
  // animationFrameStart[animIdx] = starting index in flat texture array
  // animationFrameCount[animIdx] = number of frames
  const animationFrameStart = [];
  const animationFrameCount = [];
  let currentOffset = 0;

  const animCount = bigAtlas.totalAnimations;
  for (let animIdx = 0; animIdx < animCount; animIdx++) {
    const animName = bigAtlas.indexToName[animIdx];
    const animData = bigAtlas.animations[animName];
    const frameCount = animData ? animData.frameCount : 1;

    animationFrameStart[animIdx] = currentOffset;
    animationFrameCount[animIdx] = frameCount;
    currentOffset += frameCount;
  }

  // Get frame dimension arrays from SpriteSheetRegistry
  const frameDimensions = registry.buildFrameDimensionArrays();

  // Build proxy sheet mapping: proxyToGlobalAnim[sheetId][localAnimIdx] = globalAnimIdx
  // This maps (spritesheetId, animationState) → bigAtlas animation index; a state up to the u16 column's (DX-ONEPATH
  // decision 2: SPRITE_STATE_NONE is none), so bigAtlas maps its first 65 535 (a piece past them goes by its own sheet).
  const proxyToGlobalAnim = {};
  const spritesheetNames = registry.spritesheetNames;

  for (let sheetId = 0; sheetId < spritesheetNames.length; sheetId++) {
    const sheetName = spritesheetNames[sheetId];
    if (!sheetName) continue;

    const sheet = registry.spritesheets.get(sheetName);
    if (!sheet) continue;

    if (sheet.isProxy) {
      // Proxy sheet - map local animation indices to bigAtlas indices
      proxyToGlobalAnim[sheetId] = {};
      for (const [, animInfo] of Object.entries(sheet.animations)) {
        const localIdx = animInfo.index;
        if (!(localIdx < SPRITE_STATE_NONE)) continue;
        const prefixedName = animInfo.prefixedName;
        // Look up the global index in bigAtlas
        const globalAnimData = bigAtlas.animations[prefixedName];
        if (globalAnimData) {
          proxyToGlobalAnim[sheetId][localIdx] = globalAnimData.index;
        }
      }
    } else if (sheetName === 'bigAtlas') {
      // bigAtlas itself - direct 1:1 mapping
      proxyToGlobalAnim[sheetId] = {};
      const states = animCount < SPRITE_STATE_NONE ? animCount : SPRITE_STATE_NONE;
      for (let i = 0; i < states; i++) {
        proxyToGlobalAnim[sheetId][i] = i;
      }
    }
  }

  // Build animation name → index lookup (for direct texture lookups like _lightGradient)
  const animationNameToIndex = {};
  for (let animIdx = 0; animIdx < animCount; animIdx++) {
    const animName = bigAtlas.indexToName[animIdx];
    animationNameToIndex[animName] = animIdx;
  }

  const frameNames = animationFrameStart.map((_, animIdx) => bigAtlas.animations[bigAtlas.indexToName[animIdx]]?.frames || []);
  const textureStarts = textureIdStarts(animationFrameStart, frameNames, registry.decalFrameNameToId, INVALID_TEXTURE_ID);
  while (animationFrameCount.length < textureStarts.length) animationFrameCount.push(1);

  return {
    animationFrameStart: textureStarts,
    animationFrameCount,
    proxyToGlobalAnim,
    animationNameToIndex,
    totalFrames: currentOffset,
    frameWidth: frameDimensions?.frameWidth, // Uint16Array[textureId] → pixel width
    frameHeight: frameDimensions?.frameHeight, // Uint16Array[textureId] → pixel height
  };
}
