/**
 * The limits of the sprite pipeline a scene is checked against at load, before any worker draws a frame: a scene past
 * one does not load, naming what it holds and what to lower (it never draws wrong, or falls to a slower path). The
 * keyed statics table's size is the GPU's (rendererBackend.js assertKeyedStaticsFit, at the queue's sizing).
 */

import { SpriteRenderer } from '../components/spriteRenderer.js';
import { AdobeAnimComponent } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../components/lpcAnimComponent.js';
import { ANIM_CLIP_MAX } from '../render/animRecord.js';
import { pieceClipMaxLayers } from '../render/pieceClipTable.js';
import { MAX_ENTITIES_U32 } from './entityIdWidth.js';

/** The piece clips a record's clip field names (animRecord.js: 15 bits). */
export const MAX_PIECE_CLIPS = ANIM_CLIP_MAX + 1;
/** The layers a piece root's instance count holds (the queue's pieces byte). */
export const MAX_PIECE_LAYERS = 255;

/** A count with its thousands apart ("1 048 575"), for a message. */
function spaced(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** The name a registered class goes by in a message. */
function className(reg) {
  return reg.class?.name || 'an unnamed class';
}

/**
 * At most MAX_ENTITIES_U32 entities (the id's 20 bits: the free list's index, the spatial pair stamp).
 * @param {{ totalEntityCount: number, registeredClasses?: Array<{ class?: Function, count: number }> }} scene
 */
export function assertEntityLimit(scene) {
  const total = scene.totalEntityCount | 0;
  if (total <= MAX_ENTITIES_U32) return;
  const biggest = (scene.registeredClasses || []).slice().sort((a, b) => (b.count | 0) - (a.count | 0)).slice(0, 4)
    .filter((reg) => (reg.count | 0) > 0).map((reg) => `${className(reg)} x ${spaced(reg.count)}`).join(', ');
  throw new Error(
    `WeedJS: the scene declares ${spaced(total)} entities (${biggest}), more than the engine's ${spaced(MAX_ENTITIES_U32)} entity ids. `
    + 'Lower the pools in static entities.',
  );
}

/**
 * No entity is a sprite and a piece character at once: a piece character (AdobeAnimComponent, LpcAnimComponent) draws
 * its own pieces, and its keyed row is its root's.
 * @param {{ registeredClasses?: Array<{ class?: Function, count: number, components?: Function[] }> }} scene
 */
export function assertNoSpriteWithPieces(scene) {
  for (const reg of scene.registeredClasses || []) {
    const components = reg.components;
    if (!components || components.indexOf(SpriteRenderer) < 0) continue;
    const piece = components.indexOf(AdobeAnimComponent) >= 0 ? AdobeAnimComponent
      : components.indexOf(LpcAnimComponent) >= 0 ? LpcAnimComponent : null;
    if (piece === null) continue;
    throw new Error(
      `WeedJS: entity class "${className(reg)}" has both a SpriteRenderer and ${piece.name}: a piece character draws its own pieces, `
      + 'so an entity is a sprite or a piece character, not both. Put the sprite on a child GameObject.',
    );
  }
}

/**
 * The piece assets the scene's characters play (Adobe Animate and .lpc, compiled at load): at most MAX_PIECE_CLIPS clips
 * in all (each takes an id in a root's record), and no frame of a clip draws more than MAX_PIECE_LAYERS layers.
 * @param {Record<string, object>|null|undefined} compiledAssets by asset name
 */
export function assertPieceLimits(compiledAssets) {
  if (!compiledAssets) return;
  let clips = 0;
  const perAsset = [];
  for (const [name, asset] of Object.entries(compiledAssets)) {
    if (!asset || !asset.clipFrameCount) continue;
    const n = asset.clipFrameCount.length;
    clips += n;
    perAsset.push([name, n]);
    const layers = pieceClipMaxLayers(asset);
    for (let c = 0; c < layers.length; c++) {
      if (layers[c] <= MAX_PIECE_LAYERS) continue;
      throw new Error(
        `WeedJS: the clip "${asset.clipNames?.[c] ?? c}" of piece asset "${name}" draws ${spaced(layers[c])} layers in one frame, `
        + `more than the ${MAX_PIECE_LAYERS} a character can draw. Split the clip's pieces into fewer layers.`,
      );
    }
  }
  if (clips <= MAX_PIECE_CLIPS) return;
  const most = perAsset.sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, n]) => `${name}: ${spaced(n)}`).join(', ');
  throw new Error(
    `WeedJS: the scene's piece characters have ${spaced(clips)} clips in all (${most}), more than the ${spaced(MAX_PIECE_CLIPS)} `
    + 'the engine numbers. Load fewer .lpc and Adobe Animate assets, or fewer clips in them.',
  );
}

/**
 * Every load limit of the sprite pipeline that the scene's classes and compiled assets decide, in Scene.init once both
 * are known.
 * @param {object} scene
 */
export function assertSceneLoadLimits(scene) {
  assertEntityLimit(scene);
  assertNoSpriteWithPieces(scene);
  assertPieceLimits(scene._preparedAdobeAssets?.compiledAssets);
}
