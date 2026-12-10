// DX-LATHE (item 2 of the world3d plan): a frame's lathe profile, the round volume its picture implies (each silhouette
// row's half width turned about a vertical axis), which a lathe caster casts instead of its card (latheShadowMap.js draws
// it). Measured once a frame when the atlas is made, in the pass that already reads the frame's alpha for its base
// (frameBase.js measureStandingBase): it takes the base's lowest row and foot, and reads only its own rings' rows.
//
// A profile is LATHE_RINGS rings from the frame's lowest opaque row (height 0) to its top, evenly spaced in rows. Ring k
// stands k / (LATHE_RINGS - 1) of the frame's height up; its centre is the middle of that row's opaque span and its radius
// half the span's width, both in the frame's own px (untrimmed, from its top left), so the anchor an entity draws the frame
// on applies when the lathe is drawn, not here. Where the lathe stands follows N-530's rule, as the cards do
// (instancedSpriteShadow.vert.glsl's atAnchor): at anchorY 1 its axis is the measured base's depth radius north of the
// lowest row; at any other anchorY on the anchor. Its heights always count from the lowest row.
//
// A profile is one row of the profiles' texture, RGBA32F, LATHE_TEXELS texels (the footprints' shape, frameBase.js
// writeFootprintRow): texel 0 the header (ring count, lowest row's bottom edge, top row, the base's depth radius), then the
// rings two a texel (centre, radius, centre, radius). Its row is the frame's texture id.

/** Rings a lathe profile keeps, from the frame's foot to its top (the unit lathe's bands are one fewer). */
export const LATHE_RINGS = 16;
/** RGBA32F texels a profile: its header, then two rings a texel. */
export const LATHE_TEXELS = 1 + LATHE_RINGS / 2;
/** Floats a profile (a row of the profiles' texture). */
export const LATHE_PROFILE_FLOATS = LATHE_TEXELS * 4;

/**
 * A frame's lathe profile into `out` at `at` (LATHE_PROFILE_FLOATS floats): see the file's comment for its layout. A frame
 * with no base (empty) gets a ring count of 0, which draws nothing.
 * @param {(i: number, j: number) => boolean} opaque the frame's alpha test, the one its base was measured with (sourceFrames
 *   builds it once for both)
 * @param {number} w the frame's untrimmed width
 * @param {number} h its height
 * @param {{ bottom: number, ry: number } | null} base measureStandingBase's result for the same frame
 * @param {Float32Array} out
 * @param {number} [at]
 * @param {number} [firstRow] the first row that may hold an opaque pixel (the trim's top: the rows above are not read)
 */
export function measureLatheProfile(opaque, w, h, base, out, at = 0, firstRow = 0) {
  out.fill(0, at, at + LATHE_PROFILE_FLOATS);
  if (!base || !(base.bottom > 0)) return;
  const bottom = base.bottom;
  let top = -1;
  for (let j = Math.max(0, firstRow | 0); j < bottom && top < 0; j++) {
    for (let i = 0; i < w; i++) {
      if (opaque(i, j)) {
        top = j;
        break;
      }
    }
  }
  if (top < 0) return;
  out[at] = LATHE_RINGS;
  out[at + 1] = bottom;
  out[at + 2] = top;
  out[at + 3] = base.ry > 0 ? base.ry : 0;
  let centre = 0.5 * w;
  for (let k = 0; k < LATHE_RINGS; k++) {
    // The row the ring's height crosses: the lowest row for ring 0, the top row for the last.
    const row = Math.min(bottom - 1, Math.max(top, Math.floor(bottom - (k / (LATHE_RINGS - 1)) * (bottom - top))));
    let lo = 0;
    while (lo < w && !opaque(lo, row)) lo++;
    let radius = 0;
    if (lo < w) {
      let hi = w - 1;
      while (hi > lo && !opaque(hi, row)) hi--;
      centre = 0.5 * (lo + hi + 1);
      radius = 0.5 * (hi - lo + 1);
    }
    // An empty row (a gap in the picture) pinches the lathe to the axis there, on the ring below's centre.
    out[at + 4 + 2 * k] = centre;
    out[at + 5 + 2 * k] = radius;
  }
}

/**
 * One profile into row `row` of the profiles' texture floats (LATHE_PROFILE_FLOATS a row), as writeFootprintRow writes a
 * footprint: `profile` from `from` (a row of another array, or a profile of its own); null writes an empty row (no lathe).
 * @param {Float32Array} out
 * @param {number} row
 * @param {Float32Array | null} profile
 * @param {number} [from]
 */
export function writeLatheRow(out, row, profile, from = 0) {
  const at = row * LATHE_PROFILE_FLOATS;
  if (profile === null) out.fill(0, at, at + LATHE_PROFILE_FLOATS);
  else out.set(profile.subarray(from, from + LATHE_PROFILE_FLOATS), at);
}

/**
 * The profiles' texture for `count` rows: one profile a texture row while they fit `maxSide`, else several side by side
 * (`perRow`), as the texture table wraps its ids. Profile p is at texel (LATHE_TEXELS · (p % perRow), p / perRow): the
 * same floats as row p of a texture LATHE_TEXELS wide, so writeLatheRow's rows need no other layout.
 * @param {number} count
 * @param {number} [maxSide] the texture's largest side (MAX_TEXTURE_SIZE)
 * @returns {{ perRow: number, width: number, height: number }}
 */
export function latheProfileLayout(count, maxSide = 4096) {
  const n = Math.max(1, count | 0);
  const perRow = Math.min(Math.max(1, Math.ceil(n / maxSide)), Math.max(1, Math.floor(maxSide / LATHE_TEXELS)));
  return { perRow, width: perRow * LATHE_TEXELS, height: Math.ceil(n / perRow) };
}
