/**
 * The global frame id: a frame's place in the big atlas, counted over every animation in order. B3: a u32 in the render
 * queue and the last-texture columns, a float in the statics' texture word (exact to 2^24), 24 bits in a keyed caster
 * row's frame word, 20 bits in a piece layer's word and, as id + 1, in a caster's ways record; 0xffffff names no frame (a
 * piece root's texture). So an atlas holds at most ATLAS_FRAME_IDS_MAX frames (2^20 - 1: its last id + 1 still fits
 * the 20 bits): past it a character's piece or a caster's own frame would name another frame. The scene does not load.
 * (The components' texture columns name an animation, not a frame: COLUMN_ANIMATION_INDEX_MAX.)
 */

export const ATLAS_FRAME_IDS_MAX = 0xfffff;

/**
 * The largest bigAtlas animation index a component's texture column names (decorations, bullets, particles and their
 * frames, meshes, LiquidFun: u16 columns; 0xffff is a mesh's MESH_NO_TEXTURE). A piece character's animations are named
 * by global frame id alone and come after every other one (atlasBuild.js), so only the sheets', images' and built-ins'
 * count.
 */
export const COLUMN_ANIMATION_INDEX_MAX = 0xfffe;

/**
 * B3: the load check that every bigAtlas animation but a piece character's has an index a component's texture column
 * holds (COLUMN_ANIMATION_INDEX_MAX).
 * @param {{ animations?: Record<string, unknown> }} json bigAtlas's JSON, its animations in index order
 * @param {Set<string>} pieceNames the piece characters' animations (spriteSheetRegistry.js pieceAnimationNames)
 */
export function assertColumnAnimations(json, pieceNames) {
  const names = Object.keys(json?.animations || {});
  for (let index = names.length - 1; index > COLUMN_ANIMATION_INDEX_MAX; index--) {
    if (pieceNames.has(names[index])) continue;
    throw new Error(`WeedJS: bigAtlas animation ${index} ("${names[index]}") is past the ${COLUMN_ANIMATION_INDEX_MAX} a decoration's, `
      + 'bullet\'s, particle\'s, mesh\'s or LiquidFun texture column names: the sprite sheets, images and built-ins hold more '
      + `animations than that (a character's pieces do not count). Load fewer sprite sheet animations, or bake the atlas again.`);
  }
}

/**
 * The load error for `frames` frames in the big atlas: how many, and the sheets that hold the most.
 * @param {number} frames
 * @param {Array<[string, number]>} sheets each sheet's name and frames
 * @param {string} consequence what the wrapped id does ("a sprite would draw another frame")
 * @returns {string}
 */
export function atlasFramesError(frames, sheets, consequence) {
  const most = sheets.slice().sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => `${name}: ${count}`).join(', ');
  return `WeedJS: the atlas holds ${frames} frames (${most || 'no sheet named'}), more than the ${ATLAS_FRAME_IDS_MAX} a frame id of 20 bits names: `
    + `${consequence}. Load fewer or smaller spritesheets, or fewer .lpc and Adobe Animate characters.`;
}

/**
 * Each proxy sheet's frames in the big atlas. bigAtlas and its chunk sheets (`bigAtlas@k`, ED-74: they list animations
 * the proxy sheets hold) are not counted.
 * @param {Iterable<[string, object]>} sheets [name, { animations: { [anim]: { prefixedName } } }]
 * @param {(prefixedName: string) => number} framesOf an atlas animation's frame count (0: none)
 * @returns {Array<[string, number]>}
 */
export function framesBySheet(sheets, framesOf) {
  const out = [];
  for (const [name, sheet] of sheets) {
    if (name === 'bigAtlas' || name.startsWith('bigAtlas@') || !sheet || !sheet.animations) continue;
    let count = 0;
    for (const animation of Object.values(sheet.animations)) count += framesOf(animation?.prefixedName) || 0;
    if (count > 0) out.push([name, count]);
  }
  return out;
}

/**
 * The load check of a big atlas JSON ({ animations: { name: frameNames[] }, meta.proxySheets }): the frames its
 * animations hold (an animation of none takes one id).
 * @param {object} json
 */
export function assertAtlasFrameIds(json) {
  let frames = 0;
  for (const frameNames of Object.values(json.animations)) frames += (frameNames && frameNames.length) || 1;
  if (frames <= ATLAS_FRAME_IDS_MAX) return;
  const sheets = framesBySheet(
    Object.entries(json.meta?.proxySheets || {}),
    (prefixedName) => json.animations[prefixedName]?.length || 0,
  );
  throw new Error(atlasFramesError(frames, sheets, 'a sprite would draw another frame'));
}
