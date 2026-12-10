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
 * B3: the load check that every animation but a piece character's has an index a component's texture column holds.
 * @param {import('./atlasTables.js').AtlasTables} atlas
 */
export function assertColumnAnimations(atlas) {
  for (let g = atlas.animationCount - 1; g > COLUMN_ANIMATION_INDEX_MAX; g--) {
    const sheet = atlas.animationSheet[g];
    if (sheet > 0 && atlas.sheets[sheet - 1].pieces) continue;
    throw new Error(`WeedJS: bigAtlas animation ${g} ("${atlas.fullAnimationName(g)}") is past the ${COLUMN_ANIMATION_INDEX_MAX} a decoration's, `
      + "bullet's, particle's, mesh's or LiquidFun texture column names: the sprite sheets, images and built-ins hold more "
      + "animations than that (a character's pieces do not count). Load fewer sprite sheet animations, or bake the atlas again.");
  }
}

/**
 * The load check that a global frame id names every texture of the atlas: the error says which sheets hold the most.
 * @param {import('./atlasTables.js').AtlasTables} atlas
 */
export function assertAtlasFrameIds(atlas) {
  if (atlas.textureCount <= ATLAS_FRAME_IDS_MAX) return;
  const most = atlas.sheets
    .map(({ name }, i) => {
      let frames = 0;
      for (let k = 0; k < atlas.animationsIn(i + 1); k++) frames += atlas.framesIn(atlas.globalOf(i + 1, k));
      return { name, frames };
    })
    .sort((a, b) => b.frames - a.frames)
    .slice(0, 5)
    .map(({ name, frames }) => `${name}: ${frames}`)
    .join(', ');
  throw new Error(`WeedJS: the atlas holds ${atlas.textureCount} frames (${most || 'no sheet named'}), more than the ${ATLAS_FRAME_IDS_MAX} a `
    + 'frame id of 20 bits names: a sprite would draw another frame. Load fewer or smaller spritesheets, or fewer .lpc and '
    + 'Adobe Animate characters.');
}
