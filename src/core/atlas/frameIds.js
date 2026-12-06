/**
 * The global frame id: a frame's place in the big atlas, counted over every animation in order. It is 16 bits wherever it
 * is stored (the statics' texture word, the piece tables, the decoration and mesh columns) and 0xffff names no frame (a
 * piece root's texture), so an atlas holds at most ATLAS_FRAME_IDS_MAX frames: past it the id wraps and a sprite or a
 * character's piece draws another frame. The scene does not load.
 */

export const ATLAS_FRAME_IDS_MAX = 65535;

/**
 * The load error for `frames` frames in the big atlas: how many, and the sheets that hold the most.
 * @param {number} frames
 * @param {Array<[string, number]>} sheets each sheet's name and frames
 * @param {string} consequence what the wrapped id does ("a sprite would draw another frame")
 * @returns {string}
 */
export function atlasFramesError(frames, sheets, consequence) {
  const most = sheets.slice().sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => `${name}: ${count}`).join(', ');
  return `WeedJS: the atlas holds ${frames} frames (${most || 'no sheet named'}), more than the ${ATLAS_FRAME_IDS_MAX} a frame id of 16 bits names: `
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
