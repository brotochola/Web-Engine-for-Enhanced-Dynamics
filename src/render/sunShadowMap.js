/**
 * DX-SHADOW3D (the sun, first version): a shadow map in the floor's terms. Each texel holds the height of the highest
 * caster point whose sun ray lands on the floor there; a point of the world is in the sun's shadow when the map, where
 * its own ray lands, holds something higher than it. One map for every caster, whatever their number, drawn each frame
 * with max blending from the caster rows the layer shadows already use.
 *
 * Space: the floor's (x along the screen, y across the floor towards the camera, z up). A point (x, y, z) lands at
 * (x - z·kx, y - z·ky) with (kx, ky) = the sun's horizontal direction over its height. The map is laid out on the screen
 * as the shadows' layer is (that landing point drawn where the floor there is drawn), so the light pass samples it
 * with the same coordinates.
 *
 * A caster without a height map is a card standing on its foot that faces the sun: its picture's columns along the floor
 * across the sun's direction, never mirrored (the picture's right on the screen's right, sunMapTerms), its rows up (a px of
 * the picture's height is 1 / heightScaleY px of height), its alpha the silhouette; a render's frame, the view from the
 * sun, keeps the sun's right. A caster with one casts columns (sunMapColumnsVertex): each cell of its picture where it is in 3D, with
 * the column under it, so its shadow is its solid's, turned as it is.
 */

import { FOOTPRINT_MAX_VERTICES, baseIsMapless } from './frameBase.js';
import { MAPS_TABLE_GLSL, MAPS_TABLE_WGSL, twinGlsl, twinWgsl } from './twinTexel.js';
import { hasOnce, requireMarks } from './shaderEdit.js';
import { halfToFloat } from './casterWays.js';
import { gbufWideIds } from './gbufWord.js';
import {
  CASTER_WAY_FRAME, CASTER_WAY_RECORD_WORDS, CASTER_WAY_SCALE_X, CASTER_WAY_SCALE_Y, CASTER_WAY_SET, GPU_KEYED_CASTER_FLOATS,
  KEYED_FRAME_ID, KEYED_FRAME_MIRROR, PIECE_CAST_LAYER0, floatFrameWord,
} from './gpuQueueLayout.js';

const INF = Infinity;

/** Height (px) that the map's 8 bits span: 2 px a step. */
export const SUN_MAP_ZMAX = 512;
/**
 * N-192: the least height a texel a caster covers holds in the sun's map, one step of its 8 bits (SUN_MAP_ZMAX / 255 px).
 * The light pass shades a floor point under a texel whose height is above 0, so a caster point lower than half a step
 * (a box's or a card's base, where its side's landing starts) rounded to the empty texel's 0 and the floor at the base
 * stayed lit: every shadow lost about a px along its caster's base.
 */
export const SUN_MAP_MIN_Z = SUN_MAP_ZMAX / 255;
const SUN_MAP_MIN_Z_WGSL = SUN_MAP_MIN_Z.toFixed(6);
/**
 * N-317: the most a margin of the sun map reaches past the screen, as a share of the screen's side (sunMapMargins): a low
 * sun throws a tall frame's ray far, and the map at most 2.25 times the screen's texels. Past it a ray reads lit.
 */
export const SUN_MAP_MARGIN_MAX = 0.5;
/** Below this, a sun ray is too flat to shift by its height (kx, ky are clamped). */
export const SUN_MAP_MIN_ELEVATION = 0.05;

/**
 * The sun's terms for a frame: the landing shift per px of height (kx, ky) and the floor direction a card's columns run
 * along. That direction is across the sun, the one of its two senses whose screen x is not negative (the owner's
 * convention, 2026-12-06): a card turns towards the sun but is never mirrored, so the picture's right stays on the
 * screen's right whatever side the sun is on. Its columns ran to the right of someone at the sun looking at the caster,
 * and a sun behind the character (north of it) cast the silhouette mirrored against what the camera sees (a cap's brim
 * pointing the wrong way). With the sun due east or west (that x is 0) it is (y, -x) / h: the columns flip as the sun
 * crosses there, which the owner accepted.
 * With six entries in `out`, out[4] and out[5] keep the old direction, to the right of someone at the sun: a render's
 * frame is the view from the sun (pre-render keys the frame the sun sees), its picture's right the sun's right, so its card
 * takes that one (instancedSpriteShadow's render branch, uSunPerp.zw).
 * @param {ArrayLike<number>} towardsSun the sun's direction in the floor's space (x, y, z), any length
 * @param {Float32Array|number[]} out kx, ky, perpX, perpY, and with six entries the sun's right: x, y
 * @param {number} [maxLength] the longest shadow, in px per px of height (Sun.shadowMaxLengthRatio)
 */
export function sunMapTerms(towardsSun, out, maxLength = Infinity) {
  const x = towardsSun[0];
  const y = towardsSun[1];
  const z = Math.max(towardsSun[2], SUN_MAP_MIN_ELEVATION * Math.sqrt(x * x + y * y + towardsSun[2] * towardsSun[2]));
  const h = Math.sqrt(x * x + y * y);
  const k = h > maxLength * z ? maxLength / h : 1 / z;
  // To the right of someone at the sun looking at the caster.
  const rightX = h > 1e-9 ? y / h : 1;
  const rightY = h > 1e-9 ? -x / h : 0;
  out[0] = x * k;
  out[1] = y * k;
  // Never mirrored: that direction, or its opposite where its x is negative.
  out[2] = rightX < 0 ? -rightX : rightX;
  out[3] = rightX < 0 ? -rightY : rightY;
  if (out.length >= 6) {
    out[4] = rightX;
    out[5] = rightY;
  }
  return out;
}

/**
 * DX-FACES: towards the sun in the floor's space (x, y, z), from its elevation and the shadows' direction on the screen (the
 * floor's y drawn groundScaleY tall). The light pass's faceSun and the sunProjected layers' shift both start here.
 * @param {number} elevation Sun.elevation, radians
 * @param {number} shadowDirX Sun.shadowDirX
 * @param {number} shadowDirY Sun.shadowDirY
 * @param {number} groundScaleY config.camera.floorScaleY (0 or NaN taken as 1)
 * @param {Float32Array|number[]} out x, y, z (out[3] is left as it is)
 * @returns {number} the elevation's sine
 */
export function towardsSunInFloor(elevation, shadowDirX, shadowDirY, groundScaleY, out) {
  const sinE = Math.sin(elevation);
  const cosE = Math.cos(elevation);
  const dirX = shadowDirX;
  const dirY = shadowDirY / (groundScaleY || 1);
  const len = Math.sqrt(dirX * dirX + dirY * dirY) || 1;
  out[0] = (-dirX / len) * cosE;
  out[1] = (-dirY / len) * cosE;
  out[2] = sinE;
  return sinE;
}

/**
 * The screen shift a px of a vertex's height (in screen px) lands it by, from the sun's terms: h screen px are
 * h / heightScaleY px of height, which land (kx, ky) further each, the floor's y drawn groundScaleY tall. The sun's map
 * moves a sunProjected layer's vertices by it (_drawVolumesInSunMap), and since N-468 the layer itself (sunProjectedShift).
 * @param {ArrayLike<number>} terms sunMapTerms (kx, ky)
 * @param {number} heightScaleY config.camera.heightScaleY (not above 0 taken as 1)
 * @param {number} groundScaleY config.camera.floorScaleY (0 or NaN taken as 1)
 * @param {Float32Array|number[]} out the shift: x, y (the rest left as it is)
 * @returns {Float32Array|number[]} out
 */
export function volumeShiftFromTerms(terms, heightScaleY, groundScaleY, out) {
  const hs = heightScaleY > 0 ? heightScaleY : 1;
  const g = groundScaleY || 1;
  out[0] = -terms[0] / hs;
  out[1] = (-terms[1] * g) / hs;
  return out;
}

const _towards = new Float32Array(4);
const _terms = new Float32Array(4);

/**
 * N-468: how far a sunProjected layer's vertex moves on the screen per screen px of its height (the layer shader's
 * uSunShadow.xy), as the sun's map lands that point (_drawVolumesInSunMap's terms, the same float32 steps): h screen px
 * are h / heightScaleY px of height, which land (kx, ky) away a px of height along the sun's real elevation, no longer
 * than maxLength, the floor's y drawn groundScaleY tall. A volume's shadow on its layer then has the length and the
 * direction it has in the sun's map, under any camera.
 * @param {number} elevation Sun.elevation, radians
 * @param {number} shadowDirX Sun.shadowDirX
 * @param {number} shadowDirY Sun.shadowDirY
 * @param {number} groundScaleY config.camera.floorScaleY (0 or NaN taken as 1)
 * @param {number} heightScaleY config.camera.heightScaleY (not above 0 taken as 1)
 * @param {number} maxLength Sun.shadowMaxLengthRatio
 * @param {Float32Array|number[]} out the shift: x, y
 * @returns {Float32Array|number[]} out
 */
export function sunProjectedShift(elevation, shadowDirX, shadowDirY, groundScaleY, heightScaleY, maxLength, out) {
  towardsSunInFloor(elevation, shadowDirX, shadowDirY, groundScaleY, _towards);
  sunMapTerms(_towards, _terms, maxLength);
  return volumeShiftFromTerms(_terms, heightScaleY, groundScaleY, out);
}

/**
 * N-317: how far past the screen the sun's map must reach, in its texels (left, top, right, bottom), so that every pixel on
 * the screen finds the landing of its sun ray in it. A pixel of height z (px of height) is drawn heightScaleY · z above its
 * foot, and its ray lands z · (kx, ky) away from that foot on the floor (the floor's y drawn groundScaleY tall), so on the
 * screen its landing is
 *   dx = -kx · z,  dy = (heightScaleY - groundScaleY · ky) · z   (world px; the map's texels are screenScale of them)
 * from the pixel itself: below it when the sun is high (at noon a point lands on its own foot), above it when a low sun
 * in front of the camera throws long shadows up the screen, to a side by the sun's sideways part. The tallest point there
 * can be (`tallest`, px of height) sets each margin.
 * @param {ArrayLike<number>} terms sunMapTerms (kx, ky)
 * @param {number} tallest the tallest point's height, px of height
 * @param {number} heightScaleY screen px a px of height rises
 * @param {number} groundScaleY the floor's y drawn on the screen
 * @param {number} screenScale the map's texels a world px
 * @param {Float64Array|number[]} out left, top, right, bottom (texels, not rounded)
 */
export function sunMapMargins(terms, tallest, heightScaleY, groundScaleY, screenScale, out) {
  const z = tallest > 0 ? tallest * screenScale : 0;
  const dx = -terms[0] * z;
  const dy = (heightScaleY - groundScaleY * terms[1]) * z;
  out[0] = dx < 0 ? -dx : 0;
  out[1] = dy < 0 ? -dy : 0;
  out[2] = dx > 0 ? dx : 0;
  out[3] = dy > 0 ? dy : 0;
  return out;
}

/**
 * DX-GBUF: a caster row's entity as the G-buffer's id (entity + 1, gbufWord.js gbufEntityId), 0 for none. A full
 * caster row carries its entity in its tint float (pre-render's _tagCasterEntities, a stamp row copies it); a row the
 * frame could not match keeps its tint's bits there, which this reads as none unless they happen to be a whole number.
 * The shadow maps keep it with their highest caster (a depth test), and the light pass skips a pixel's own.
 */
/**
 * E-395: the sprite shadow vertex shader's first statement of main, which follows a keyed source's prologue: where the maps
 * read a row's own values (its entity) once spriteIndexedVertex has set them.
 */
export const FIRST_LINE = '  float height = aInstShadow.x;\n';

export const CASTER_ID_GLSL = `float casterEntityId(float e) {
  return e >= 0.0 && e < 16777216.0 && e == floor(e) ? e + 1.0 : 0.0;
}
`;

/** CASTER_ID_GLSL's WGSL form. */
export const CASTER_ID_WGSL = `fn casterEntityId(e: f32) -> f32 {
  if (e >= 0.0 && e < 16777216.0 && e == floor(e)) { return e + 1.0; }
  return 0.0;
}
`;

/** Cells across (and down) a frame when it casts columns: SUN_MAP_COLUMNS² columns a caster with a height map. */
export const SUN_MAP_COLUMNS = 24;
/** E-379: the px a column's cell spans at most: a frame wider than SUN_MAP_COLUMNS such cells draws as blocks of the grid. */
export const COLUMN_CELL_PX = 8;
/** E-379: the most blocks a side a frame draws as (a k x k of grids). */
export const COLUMN_MAX_BLOCKS = 4;

/**
 * E-549: which textures can cast columns from a keyed caster row (compactKeyedColumnRows' test for either light: a
 * render, its frame's base a contact, that has a height map), as a flag a textureId, and how many: the keyed statics'
 * copy keeps only the slots that show one, and nothing at all in an atlas without one.
 * @param {Float32Array} lut the texture table (`lutFloats` an id: the base at 10)
 * @param {number} lutFloats
 * @returns {{ flags: Uint8Array, count: number }}
 */
export function keyedColumnTextures(lut, lutFloats) {
  const ids = (lut.length / lutFloats) | 0;
  const flags = new Uint8Array(ids);
  let count = 0;
  for (let id = 0; id < ids; id++) {
    const base = lut[id * lutFloats + 10];
    if (base < 0 && !baseIsMapless(base)) {
      flags[id] = 1;
      count++;
    }
  }
  return { flags, count };
}

/**
 * E-379: the instances a columns pass draws. The columns programs ran their grid (SUN_MAP_COLUMNS² cells) for every caster
 * row and threw away the rows that cast none: 2 000 cards beside 20 renders cost the sun map's columns 5.1 ms against
 * 0.1 for the renders alone (gpuPassBench, GTX 1650). Of `rows` keyed caster rows of `rowFloats` floats in `src`
 * (gpuQueueLayout.js GPU_KEYED_CASTER_FLOATS, or GPU_KEYED_STAMP_FLOATS), the ones that cast columns for the sun (`light`
 * 0) or the lamps (1), as the programs test it (their kind 2, a solid, or 0, the sheet's way, on a render: its frame's
 * base a contact; for the sun, not one that casts its card), are copied into `out`; a frame more than
 * SUN_MAP_COLUMNS · COLUMN_CELL_PX px a side (its trim times its scale) as k x k instances, each its block's x, y and k in
 * `blocks` (4 floats an instance), so a barn's columns are 6 px, not 18.
 * E-395: a row's frame is its fourth float when it carries one (±(textureId + 1), negative mirrored), else its slot's texture in
 * `statics` (the entity batch's CPU copy: textureId, scaleX, scaleY a slot), and its scale the slot's (its x mirrored with
 * a negative frame), as the keyed programs read them. DX-ONEPATH item 4: a row whose key has a record in `ways` (the
 * entity batch's casters' records, casterWays.js; null: none) casts as its code says (a kind other than 0 and 2 casts no
 * columns; 2, its solid, casts them whatever its frame's base), and its frame of its own, when it has one, before the
 * fourth float's (its scale's magnitudes the record's where it sets them). A piece root's layer casts no columns.
 * The rows that cast columns are copied whole into `out` with their blocks.
 * E-461: with `peaks` (each textureId's highest height, px: mapsTable.js packMapsTable) and `tiles` (the lamps' tiles, 4
 * floats a tile: lampShadowMap.js writeLampTile), stamp rows only: each instance's fourth block float is 1 where its
 * highest point may stand above its lamp (the ceiling's half may draw it: lampMapColumnsVertex's cull), else 0;
 * partitionLampCeilingRows puts those first.
 * @returns {number} the instances written (may pass `out`'s room: the caller grows it and calls again)
 */
export function compactKeyedColumnRows(src, rows, rowFloats, statics, lut, lutFloats, light, out, blocks, ways = null, peaks = null, tiles = null) {
  const ids = (lut.length / lutFloats) | 0;
  const slots = (statics.length / 3) | 0;
  const wayKeys = ways !== null ? (ways.length / CASTER_WAY_RECORD_WORDS) | 0 : 0;
  const cap = Math.min((out.length / rowFloats) | 0, (blocks.length / 4) | 0);
  const span = SUN_MAP_COLUMNS * COLUMN_CELL_PX;
  let n = 0;
  for (let r = 0; r < rows; r++) {
    const at = r * rowFloats;
    const slot = src[at + 2] | 0;
    if (slot < 0 || slot >= slots) continue;
    // B3: the frame word (gpuQueueLayout.js KEYED_FRAME_ID); a piece's cast code (bit 30) casts no columns.
    const word = floatFrameWord(src[at + 3]);
    if ((word & PIECE_CAST_LAYER0) !== 0) continue;
    let mirrored = word >= KEYED_FRAME_MIRROR;
    let sx = statics[slot * 3 + 1];
    let sy = statics[slot * 3 + 2];
    let id = -1;
    let kind = 0;
    if (slot < wayKeys) {
      const w = slot * CASTER_WAY_RECORD_WORDS;
      const w0 = ways[w];
      if ((w0 & CASTER_WAY_SET) !== 0) {
        kind = light === 0 ? w0 & 7 : (w0 >> 3) & 7;
        if (kind !== 0 && kind !== 2) continue;
        const own = ways[w + 1] & CASTER_WAY_FRAME;
        if (own !== 0) {
          id = own - 1;
          mirrored = false;
          if ((w0 & CASTER_WAY_SCALE_X) !== 0) sx = halfToFloat(ways[w + 2] & 0xffff);
          if ((w0 & CASTER_WAY_SCALE_Y) !== 0) sy = halfToFloat(ways[w + 2] >>> 16);
        }
      }
    }
    if (id < 0) id = word !== 0 ? (word & KEYED_FRAME_ID) - 1 : statics[slot * 3] | 0;
    if (id < 0 || id >= ids) continue;
    const l = id * lutFloats;
    // N-412: a render with no height map casts its card for every light, no columns.
    if (kind === 0 && !(lut[l + 10] < 0 && !baseIsMapless(lut[l + 10]) && (light === 1 || lut[l + 11] >= 0))) continue;
    const w = lut[l + 8] * (mirrored ? -(sx < 0 ? -sx : sx) : sx);
    const h = lut[l + 9] * sy;
    const side = Math.max(w < 0 ? -w : w, h < 0 ? -h : h);
    let k = Math.ceil(side / span);
    if (!(k >= 1)) k = 1;
    else if (k > COLUMN_MAX_BLOCKS) k = COLUMN_MAX_BLOCKS;
    const ceiling = tiles !== null ? lampCeilingReach(src, at, peaks, id, sy, tiles) : 0;
    for (let by = 0; by < k; by++) {
      for (let bx = 0; bx < k; bx++) {
        if (n < cap) {
          const to = n * rowFloats;
          for (let f = 0; f < rowFloats; f++) out[to + f] = src[at + f];
          const b = n * 4;
          blocks[b] = bx;
          blocks[b + 1] = by;
          blocks[b + 2] = k;
          blocks[b + 3] = ceiling;
        }
        n++;
      }
    }
  }
  return n;
}

/**
 * E-461: 1 where stamp row `at` of `src` (its frame `id`, its scale's y `sy`) may stand above its lamp, so its columns
 * may draw in the tile's ceiling half: its z (the row's eighth float) and its frame's highest height (`peaks`, px) times its
 * height scale (the fifth) and |sy|, as lampMapColumnsVertex's cell is (twinZ · height · |aInstScale.y|) against the lamp's
 * height (`tiles`, the third of its tile's 4 floats); 0 where it cannot, or where its tile casts nothing. Past the lamp's
 * height by a margin of float32 rounding, so a row the GPU may keep is kept.
 */
function lampCeilingReach(src, at, peaks, id, sy, tiles) {
  const tile = Math.floor(src[at + GPU_KEYED_CASTER_FLOATS + 2] + 0.5) - 1;
  if (tile < 0 || tile * 4 + 3 >= tiles.length) return 0;
  const lampZ = tiles[tile * 4 + 2];
  if (!(lampZ > 0) || !(tiles[tile * 4 + 3] > 0)) return 0;
  const scale = src[at + 4] * sy;
  const top = src[at + 7] + (id < peaks.length ? peaks[id] : INF) * (scale < 0 ? -scale : scale);
  return top <= lampZ * (1 - 1e-5) - 0.01 ? 0 : 1;
}

/**
 * E-461: the instances compactKeyedColumnRows wrote with tiles (`n` of `rowFloats` floats in `rows`, 4 in `blocks`),
 * those that may draw in the ceiling's half (their fourth block float 1) first, each part in its own order, through
 * `scratchRows` and `scratchBlocks` (as long as the rows and blocks they hold); the ceiling's draw then takes the first.
 * @returns {number} how many may draw in the ceiling's half
 */
export function partitionLampCeilingRows(rows, blocks, n, rowFloats, scratchRows, scratchBlocks) {
  let up = 0;
  let down = 0;
  for (let i = 0; i < n; i++) {
    const b = i * 4;
    if (blocks[b + 3] !== 0) {
      if (up !== i) {
        rows.copyWithin(up * rowFloats, i * rowFloats, (i + 1) * rowFloats);
        blocks.copyWithin(up * 4, b, b + 4);
      }
      up++;
    } else {
      scratchRows.set(rows.subarray(i * rowFloats, (i + 1) * rowFloats), down * rowFloats);
      scratchBlocks.set(blocks.subarray(b, b + 4), down * 4);
      down++;
    }
  }
  if (down > 0) {
    rows.set(scratchRows.subarray(0, down * rowFloats), up * rowFloats);
    blocks.set(scratchBlocks.subarray(0, down * 4), up * 4);
  }
  return up;
}

/**
 * The atlas's twin page (heights), which the columns read. Which frames cast columns is the frame's base's to say
 * (frameBase.js): a render with a height map has a contact (aInstBase.x < 0) and casts its solid; a picture of one view
 * (a person, a tree), maps or not, casts its card, as the light bench did (its solid would fill the light under a crown).
 */
const MAPPED_GLSL = 'uniform sampler2D uMaps;\n';

/**
 * DX-SHADOW3D: the column programs' footprint lookup (GLSL): the northmost floor y (floor px around the anchor) where
 * footprint row `slot`'s boundary crosses x, 1e9 when it does not (frameBase.js writeFootprintRow; in JS, tests/reference/shaderReads.mjs footprintNorthY).
 */
const FOOTPRINT_GLSL = `uniform highp sampler2D uFoot;
float footprintNorth(int slot, float x) {
  int count = int(texelFetch(uFoot, ivec2(0, slot), 0).x + 0.5);
  float ym = 1e9;
  for (int k = 0; k < ${FOOTPRINT_MAX_VERTICES}; k++) {
    if (k >= count) break;
    int k2 = k + 1 < count ? k + 1 : 0;
    vec4 tp = texelFetch(uFoot, ivec2(1 + k / 2, slot), 0);
    vec4 tq = texelFetch(uFoot, ivec2(1 + k2 / 2, slot), 0);
    vec2 p = k % 2 == 0 ? tp.xy : tp.zw;
    vec2 q = k2 % 2 == 0 ? tq.xy : tq.zw;
    if (x >= min(p.x, q.x) && x <= max(p.x, q.x) && abs(q.x - p.x) > 1e-4) ym = min(ym, p.y + (x - p.x) / (q.x - p.x) * (q.y - p.y));
  }
  return ym;
}
`;

/** FOOTPRINT_GLSL's WGSL form, with its binding (group 2, binding 7). */
export const FOOTPRINT_WGSL = `// DX-SHADOW3D: the renders' footprints (frameBase.js writeFootprintRow).
@group(2) @binding(7) var uFoot: texture_2d<f32>;
fn footprintNorth(slot: i32, x: f32) -> f32 {
  let count = i32(textureLoad(uFoot, vec2<i32>(0, slot), 0).x + 0.5);
  var ym = 1e9;
  for (var k = 0; k < ${FOOTPRINT_MAX_VERTICES}; k++) {
    if (k >= count) { break; }
    let k2 = select(0, k + 1, k + 1 < count);
    let tp = textureLoad(uFoot, vec2<i32>(1 + k / 2, slot), 0);
    let tq = textureLoad(uFoot, vec2<i32>(1 + k2 / 2, slot), 0);
    let p = select(tp.zw, tp.xy, k % 2 == 0);
    let q = select(tq.zw, tq.xy, k2 % 2 == 0);
    if (x >= min(p.x, q.x) && x <= max(p.x, q.x) && abs(q.x - p.x) > 1e-4) { ym = min(ym, p.y + (x - p.x) / (q.x - p.x) * (q.y - p.y)); }
  }
  return ym;
}
`;

/**
 * The grid sunMapColumnsVertex draws over a frame, SUN_MAP_COLUMNS² cells of four corners (two triangles by
 * sunMapColumnIndex): per vertex the cell's centre (u, v in the frame), t (0 at the floor, 1 at the column's top) and its
 * side (-1, 1).
 * @returns {Float32Array}
 */
export function sunMapColumnGrid(cells = SUN_MAP_COLUMNS) {
  const corners = [[0, -1], [1, -1], [1, 1], [0, 1]];
  const out = new Float32Array(cells * cells * corners.length * 4);
  let at = 0;
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      for (const [tt, side] of corners) {
        out[at++] = (i + 0.5) / cells;
        out[at++] = (j + 0.5) / cells;
        out[at++] = tt;
        out[at++] = side;
      }
    }
  }
  return out;
}

/**
 * The index buffer the columns' grid is drawn with: each cell's two triangles over its four corners (0 1 2, 0 2 3), so
 * the vertex shader runs four times a cell, not six (E-376: the vertex cache keeps the corners both triangles share; a
 * render's 576 cells are most of a column pass's work).
 * @param {number} [cells]
 * @returns {Uint16Array}
 */
export function sunMapColumnIndex(cells = SUN_MAP_COLUMNS) {
  const out = new Uint16Array(cells * cells * 6);
  for (let c = 0, at = 0; c < cells * cells; c++) {
    const v = c * 4;
    out[at++] = v;
    out[at++] = v + 1;
    out[at++] = v + 2;
    out[at++] = v;
    out[at++] = v + 2;
    out[at++] = v + 3;
  }
  return out;
}

/**
 * The columns' vertex shader: a frame with a height map stands each of its cells where it is in 3D (its screen place and
 * its height: floor y = (screen y + heightScaleY · z) / groundScaleY) and casts the column under it: a strip from that
 * floor point (height 0) to where the cell's sun ray lands (height z). The union of the columns is the object's solid
 * shadow, whatever way it is turned. Only a render's frames cast them (its base has a contact); transparent cells and
 * cells without a map draw nothing. Each column carries its height into the map.
 * @param {string} source instancedSpriteShadow.vert.glsl
 * @param {number} [cells]
 */
export function sunMapColumnsVertex(source, cells = SUN_MAP_COLUMNS) {
  const card = sunMapVertex(source);
  const quad = 'in vec2 aQuad;\n';
  const main = 'void main() {\n';
  const after = '  // weed:afterAnchor\n';
  if (!hasOnce(card, quad) || !hasOnce(card, main) || !hasOnce(card, after)) {
    throw new Error('WeedJS: the sun shadow map columns need the sprite shadow vertex shader (aQuad, main, weed:afterAnchor)');
  }
  const head = card
    .slice(0, card.indexOf(after))
    .replace(quad, 'in vec4 aCell; // the cell\'s centre in the frame, t (floor 0, top 1), side\nin vec4 aBlock; // E-379: this instance\'s block of its frame (x, y) and the blocks a side (z, 0 or 1: one)\nvec2 aQuad;\nuniform lowp sampler2DArray uTexture;\n')
    .replace(main, `${FOOTPRINT_GLSL}${twinGlsl()}${MAPS_TABLE_GLSL}${main}  float blocks = max(aBlock.z, 1.0);\n  aQuad = (aBlock.xy + aCell.xy) / blocks;\n`);
  return `${head}  vec2 uvc = mix(aInstUV.xy, aInstUV.zw, aQuad);
  // E-496: the cell's twin texel, through its frame's window (the maps table). N-257: only heights stand a column.
  vec4 win = twinWindow(tid);
  vec4 m = twinTexel(uvc, win);
  float cellAlpha = texelFetch(uTexture, ivec3(ivec2(uvc * vec2(textureSize(uTexture, 0))), int(aInstPage)), 0).a;
  float z = twinHeights(win) ? twinZ(m) * height * abs(aInstScale.y) : 0.0;
  bool solid = sunKind == 2 || (sunKind == 0 && aInstBase.x < 0.0 && aInstBase.y >= 0.0);
  if (!solid || !twinPresent(m) || cellAlpha < 0.5 || z < 0.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    vSunZ = 0.0;
    return;
  }
  vec2 content = aInstTrim.xy + aQuad * aInstTrim.zw;
  vec2 pix = aInstXY + (content - anchor * aInstSize) * aInstScale;
  vec2 base = vec2(pix.x, (pix.y + uSunK.w * z) * uGroundInvScaleY);
  vec2 cell = abs(aInstTrim.zw * aInstScale) / (${cells.toFixed(1)} * blocks);
  // N-192: half the strip's width (its side runs -1 to 1): a cell and a tenth with half a px either way, so neighbours
  // overlap; twice that grew the solid's shadow by up to a cell and a px past its outline.
  float halfWidth = 0.55 * max(cell.x, cell.y * uGroundInvScaleY) + 0.5;
  // A column from the cell's floor point (height 0) to where its top lands; with a footprint, the cell swept north at
  // its own height to the footprint's edge, as the light bench's heightmap did (light passes under a belly, between
  // legs and rails).
  // DX-WORLD3D 1c: the caster's height above the floor (aInstShadow.w, its Transform.z) lifts the whole column: it runs
  // from there to that plus the cell's.
  vec2 a = base - aInstShadow.w * uSunK.xy;
  z += aInstShadow.w;
  vec2 b = base - z * uSunK.xy;
  float zA = aInstShadow.w;
  // N-727: only a render's base keeps a footprint's row there: a picture of one view set to cast its solid keeps its feet's
  // radius (frameBase.js lutBaseFloats), and swept to whatever render had that row.
  bool swept = aInstBase.x < 0.0 && aInstBase.y >= 1.0;
  if (swept) {
    float north = aInstXY.y * uGroundInvScaleY
      + footprintNorth(int(aInstBase.y + 0.5) - 1, content.x - aInstAnchor.x * aInstSize.x) * abs(aInstScale.y)
        * artFloorRatio(aInstBase.y, uGroundInvScaleY);
    float halfCell = 0.5 * cell.y * uGroundInvScaleY + 0.5;
    a = vec2(base.x, base.y + halfCell) - z * uSunK.xy;
    b = vec2(base.x, min(north, base.y) - halfCell) - z * uSunK.xy;
    zA = z;
  }
  vec2 along = b - a;
  float len = length(along);
  vec2 across = len > 1e-3 ? vec2(-along.y, along.x) / len : vec2(1.0, 0.0);
  // N-192: a quarter cell past both ends of the line. The strip's ends stopped at the cell's centre, its far edge in
  // steps up to half a cell inside the outline; a whole half put it as far outside.
  if (!swept && len > 1e-3) {
    vec2 endPad = along / len * (0.25 * max(cell.x, cell.y * uGroundInvScaleY));
    a -= endPad;
    b += endPad;
  }
  vec2 p = mix(a, b, aCell.z) + across * aCell.w * halfWidth;
  vec2 world = vec2(p.x, p.y / uGroundInvScaleY);
  vec2 screen = (world - uCam.xy) * uCam.z;
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  vec3 clip = mvp * vec3(screen, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
  // Never true (a cosine): keeps the rows' attributes in the program, which Pixi otherwise warns about (aInstLight).
  if (abs(aInstRotCS.x) > 2.0) gl_Position.x += aInstRotCS.y + aInstDepth + aInstTintBits + aInstLight.x;
  vLocal = aQuad;
  vColor = vec4(1.0, castOpacity, 1.0, 1.0);
  vWorld = world;
  vAtlasUV = aInstUV;
  vRepeat = weedRepeats(aInstTileInv, aInstPage);
  vPlace = weedPlace(vLocal, vWorld, aInstTileInv, aInstTileOff);
  vSunZ = mix(zA, z, aCell.z);
  gl_Position.z = 1.0 - 2.0 * clamp(vSunZ / ${SUN_MAP_ZMAX}.0, 0.0, 1.0);
}
`;
}

/**
 * The map's vertex shader: instancedSpriteShadow.vert.glsl with its sun card kept (the same landing points the sprite
 * shadows draw) and its height passed on (vSunZ), so the map holds the highest caster point landing at each texel. Frames
 * with a height map skip the card: they cast columns (sunMapColumnsVertex). Same inputs, same early outs.
 * @param {string} source instancedSpriteShadow.vert.glsl
 */
export function sunMapVertex(source) {
  const decl = 'uniform vec4 uSunPerp;\n';
  const main = 'void main() {\n';
  const card = '    // weed:sunCard\n';
  const out = '    // weed:sunOut\n';
  const color = '  vColor = vec4(0.0, 0.0, 0.0, alpha);\n';
  for (const mark of [decl, main, card, out, color]) {
    if (!hasOnce(source, mark)) {
      throw new Error(`WeedJS: the sun shadow map needs the sprite shadow vertex shader (${mark.trim()})`);
    }
  }
  const skipped = source.replace(
    card,
    `${card}    // A caster whose frame has a height map casts columns instead (sunMapColumnsVertex): its card would face the sun
    // whatever the object's shape (a crate's shadow turned with the sun). Unless its sheet casts its card for the sun
    // (frameBase.js lutBaseFloats: a negative second float), as the light bench's cow and cars did.
    if (sunKind >= 3 || sunKind == 2 || (sunKind == 0 && aInstBase.x < 0.0 && aInstBase.y >= 0.0)) {
      gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
      return;
    }
`,
  );
  return skipped
    .replace(decl, `${decl}out float vSunZ;\nflat out float vSunId;\n${MAPPED_GLSL}${CASTER_ID_GLSL}`)
    .replace(main, `${main}  vSunZ = 0.0;\n`)
    // E-395: after a keyed source's prologue (spriteIndexedVertex sets aInstTintBits there), before main's own first line.
    .replace(FIRST_LINE, `  vSunId = casterEntityId(aInstTintBits);\n${FIRST_LINE}`)
    .replace(out, `${out}    vSunZ = sunZ;\n`)
    // The depth that keeps the highest point (sunShadowMap.frag.glsl), from the vertex: NDC z = 2 (1 - h) - 1.
    .replace(color, `  vColor = vec4(1.0, castOpacity, 1.0, 1.0);\n  gl_Position.z = 1.0 - 2.0 * clamp(vSunZ / ${SUN_MAP_ZMAX}.0, 0.0, 1.0);\n`);
}


/**
 * DX-SHADOW3D: a shadow map's texel (sunShadowMap.frag.glsl): the height (R), the caster's opacity (G: how much light it
 * takes out, DX-CASTER) and its G-buffer id (B·256 + A). A depth test keeps the highest caster with its opacity and id;
 * the depth comes from the vertices (E-374: a fragment that writes its depth turns the early depth test off for the whole
 * pass): 1 - height / ZMAX on the sun's map, lampClipZ's on a lamp's.
 */
export const MAP_TEXEL_WGSL = `fn weedMapTexel(z: f32, idf: f32, opacity: f32) -> vec4<f32> {
  let h = clamp(z / ${SUN_MAP_ZMAX}.0, 0.0, 1.0);
  let id = u32(idf);
  return vec4<f32>(h, clamp(opacity, 0.0, 1.0), f32(id >> 8u) / 255.0, f32(id & 255u) / 255.0);
}
`;

const MAP_TEXEL_GLSL_RE = /finalColor = vec4\(h, (.+?), float\(id >> 8\) \/ 255\.0, float\(id & 255\) \/ 255\.0\);/g;
const MAP_TEXEL_WGSL_LINE = '  return vec4<f32>(h, clamp(opacity, 0.0, 1.0), f32(id >> 8u) / 255.0, f32(id & 255u) / 255.0);';

/**
 * N-185: a shadow map's fragment (GLSL or WGSL, any of the maps' programs) for the scene's ids. Under 65 536 entities
 * (gbufWord.js gbufWideIds false) it comes back as it is: G the caster's opacity, B·256 + A its id. Past them G keeps the
 * opacity in its high 4 bits (16 steps) and the id's bits 16-19 in its low 4, which the light pass reads so (lightingBasic
 * WIDEIDS): two entities 65 536 apart no longer share an id.
 * @param {string} source
 * @param {boolean} [wide] gbufWideIds() by default
 * @returns {string}
 */
export function mapTexelIds(source, wide = gbufWideIds()) {
  if (!wide || typeof source !== 'string') return source;
  let n = 0;
  let out = source.replace(MAP_TEXEL_GLSL_RE, (_, opacity) => {
    n++;
    return `finalColor = vec4(h, (floor(clamp(${opacity}, 0.0, 1.0) * 15.0 + 0.5) * 16.0 + float(id >> 16)) / 255.0, `
      + 'float((id >> 8) & 255) / 255.0, float(id & 255) / 255.0);';
  });
  if (out.includes(MAP_TEXEL_WGSL_LINE)) {
    n++;
    out = out.split(MAP_TEXEL_WGSL_LINE).join('  return vec4<f32>(h, (floor(clamp(opacity, 0.0, 1.0) * 15.0 + 0.5) * 16.0 + '
      + 'f32(id >> 16u)) / 255.0, f32((id >> 8u) & 255u) / 255.0, f32(id & 255u) / 255.0);');
  }
  if (n === 0) throw new Error('WeedJS: a shadow map fragment without its texel (sunShadowMap.js mapTexelIds)');
  return out;
}

/** The map's fragment (sunShadowMap.frag.glsl's WGSL): the caster point's height where its ray lands, and its id. */
const MAP_FRAGMENT_WGSL = `
${CASTER_ID_WGSL}
${MAP_TEXEL_WGSL}
// DX-SHADOW3D: a caster point's height where its sun ray lands, the highest kept by its depth (sunShadowMap.frag.glsl),
// which its vertices write.
@fragment
fn mainFragMap(in: VertexOut) -> @location(0) vec4<f32> {
  let t = textureSampleLevel(uTexture, uSampler, mix(in.vAtlasUV.xy, in.vAtlasUV.zw, in.vLocal), weedPage(in.vRepeat), 0.0);
  if (t.a < 0.5) { discard; }
  // N-192: one height step at least (SUN_MAP_MIN_Z), so a covered texel never reads as an empty one.
  return weedMapTexel(max(in.vSunZ, ${SUN_MAP_MIN_Z_WGSL}), in.vSunId, in.vColor.g);
}
`;

/**
 * sunMapVertex's WGSL form (WebGPU): instancedSpriteShadow.wgsl with its card skipping a render's frames (its columns
 * cast it) and its height passed on (vSunZ), with the map's fragment entry `mainFragMap`.
 * @param {string} source instancedSpriteShadow.wgsl
 */
export function sunMapWgsl(source) {
  const struct = '  @location(5) vPlace: vec2<f32>,\n';
  const card = '    // weed:sunCard\n';
  const out = '    // weed:sunOut\n';
  const color = '  out.vColor = vec4<f32>(0.0, 0.0, 0.0, alpha);\n';
  requireMarks(source, [struct, card, out, color], 'the sun shadow map needs the sprite shadow WGSL');
  const skipped = source.replace(
    card,
    `${card}    // A render's frame casts columns instead (sunMapColumnsWgsl), unless its sheet casts its card for the sun.
    if (sunKind >= 3 || sunKind == 2 || (sunKind == 0 && aInstBase.x < 0.0 && aInstBase.y >= 0.0)) {
      clipOff(&out, aQuad, aInstXY, aInstUV, aInstTileInv, aInstTileOff);
      return out;
    }
`,
  );
  // E-395: mainVert's first statement (a keyed source, spriteIndexedWgsl, puts its lets before it).
  const body = '  var out: VertexOut;\n';
  if (!hasOnce(skipped, body)) throw new Error('WeedJS: the sun shadow map needs the sprite shadow WGSL (mainVert)');
  return (
    skipped
      .replace(struct, `${struct}  @location(6) vSunZ: f32,\n  @location(8) @interpolate(flat) vSunId: f32,\n`)
      .replace(body, `${body}  out.vSunId = casterEntityId(aInstTintBits);\n`)
      .replace(out, `${out}    out.vSunZ = sunZ;\n`)
      .replace(color, `  out.vColor = vec4<f32>(1.0, castOpacity, 1.0, 1.0);\n  out.position.z = 1.0 - clamp(out.vSunZ / ${SUN_MAP_ZMAX}.0, 0.0, 1.0);\n`) + MAP_FRAGMENT_WGSL
  );
}

/**
 * sunMapColumnsVertex's WGSL form: a render's frame cast as columns, one a cell of the SUN_MAP_COLUMNS² grid (aCell
 * instead of aQuad), each where its cell is in 3D, down to the floor, its height into the map (vSunZ, `mainFragMap`).
 * @param {string} source instancedSpriteShadow.wgsl
 * @param {number} [cells]
 */
export function sunMapColumnsWgsl(source, cells = SUN_MAP_COLUMNS) {
  const card = sunMapWgsl(source);
  const quad = '  @location(0) aQuad: vec2<f32>,\n';
  // E-395: mainVert's first statement (a keyed source, spriteIndexedWgsl, puts its lets before it).
  const body = '  var out: VertexOut;\n';
  const after = '  // weed:afterAnchor\n';
  const end = '  out.vPlace = weedPlace(out.vLocal, out.vWorld, aInstTileInv, aInstTileOff);\n  return out;\n}\n';
  requireMarks(card, [quad, body, after], 'the sun shadow map columns need the sprite shadow WGSL');
  const from = card.indexOf(after);
  const to = card.indexOf(end, from);
  if (to < 0) throw new Error('WeedJS: the sun shadow map columns need the sprite shadow WGSL (mainVert\'s end)');
  const head = card
    .slice(0, from)
    .replace(quad, "  @location(0) aCell: vec4<f32>, // the cell's centre in the frame, t (floor 0, top 1), side\n  @location(12) aBlock: vec4<f32>, // E-379: this instance's block of its frame (x, y) and the blocks a side (z)\n")
    .replace(body, `${body}  let blocks = max(aBlock.z, 1.0);\n  let aQuad = (aBlock.xy + aCell.xy) / blocks;\n`);
  const columns = `  let uvc = mix(aInstUV.xy, aInstUV.zw, aQuad);
  // E-496: the cell's twin texel, through its frame's window (the maps table). N-257: only heights stand a column.
  let win = twinWindow(tid);
  let m = twinTexel(uvc, win);
  let cellAlpha = textureLoad(uTexture, vec2<i32>(uvc * vec2<f32>(textureDimensions(uTexture, 0))), i32(aInstPage), 0).a;
  var z = select(0.0, twinZ(m) * height * abs(aInstScale.y), twinHeights(win));
  let solid = sunKind == 2 || (sunKind == 0 && aInstBase.x < 0.0 && aInstBase.y >= 0.0);
  if (!solid || !twinPresent(m) || cellAlpha < 0.5 || z < 0.5) {
    clipOff(&out, aQuad, aInstXY, aInstUV, aInstTileInv, aInstTileOff);
    return out;
  }
  let content = aInstTrim.xy + aQuad * aInstTrim.zw;
  let pix = aInstXY + (content - anchor * aInstSize) * aInstScale;
  let base = vec2<f32>(pix.x, (pix.y + uniforms.uSunK.w * z) * uniforms.uGroundInvScaleY);
  let cell = abs(aInstTrim.zw * aInstScale) / (${cells.toFixed(1)} * blocks);
  // N-192: half the strip's width (sunMapColumnsVertex says why).
  let halfWidth = 0.55 * max(cell.x, cell.y * uniforms.uGroundInvScaleY) + 0.5;
  // A column, or with a footprint the cell swept north at its own height (sunMapColumnsVertex says why).
  // DX-WORLD3D 1c: the caster's z lifts the whole column (sunMapColumnsVertex says how).
  var a = base - aInstShadow.w * uniforms.uSunK.xy;
  z += aInstShadow.w;
  var b = base - z * uniforms.uSunK.xy;
  var zA = aInstShadow.w;
  // N-727: only a render's base keeps a footprint's row there (sunMapColumnsVertex says why).
  let swept = aInstBase.x < 0.0 && aInstBase.y >= 1.0;
  if (swept) {
    let north = aInstXY.y * uniforms.uGroundInvScaleY
      + footprintNorth(i32(aInstBase.y + 0.5) - 1, content.x - aInstAnchor.x * aInstSize.x) * abs(aInstScale.y)
        * artFloorRatio(aInstBase.y, uniforms.uGroundInvScaleY);
    let halfCell = 0.5 * cell.y * uniforms.uGroundInvScaleY + 0.5;
    a = vec2<f32>(base.x, base.y + halfCell) - z * uniforms.uSunK.xy;
    b = vec2<f32>(base.x, min(north, base.y) - halfCell) - z * uniforms.uSunK.xy;
    zA = z;
  }
  let along = b - a;
  let len = length(along);
  var across = vec2<f32>(1.0, 0.0);
  if (len > 1e-3) { across = vec2<f32>(-along.y, along.x) / len; }
  // N-192: a quarter cell past both ends of the line (sunMapColumnsVertex says why).
  if (!swept && len > 1e-3) {
    let endPad = along / len * (0.25 * max(cell.x, cell.y * uniforms.uGroundInvScaleY));
    a -= endPad;
    b += endPad;
  }
  let p = mix(a, b, aCell.z) + across * aCell.w * halfWidth;
  let world = vec2<f32>(p.x, p.y / uniforms.uGroundInvScaleY);
  let screen = (world - uniforms.uCam.xy) * uniforms.uCam.z;
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(screen, 1.0);
  out.position = vec4<f32>(clip.xy, 0.0, 1.0);
  if (abs(aInstRotCS.x) > 2.0) {
    out.position.x += aInstRotCS.y + aInstDepth + aInstTintBits;
  }
  out.vLocal = aQuad;
  out.vColor = vec4<f32>(1.0, castOpacity, 1.0, 1.0);
  out.vWorld = world;
  out.vAtlasUV = aInstUV;
  out.vRepeat = weedRepeats(aInstTileInv, aInstPage);
  out.vPlace = weedPlace(out.vLocal, out.vWorld, aInstTileInv, aInstTileOff);
  out.vSunZ = mix(zA, z, aCell.z);
  out.position.z = 1.0 - clamp(out.vSunZ / ${SUN_MAP_ZMAX}.0, 0.0, 1.0);
  return out;
}
`;
  return `${head}${columns}${card.slice(to + end.length)}`.replace(
    '@group(2) @binding(3) var<uniform> uniforms: ShadowUniforms;\n',
    `@group(2) @binding(3) var<uniform> uniforms: ShadowUniforms;\n// DX-MAPS: the atlas's twin page (a column's height).\n@group(2) @binding(5) var uMaps: texture_2d<f32>;\n${twinWgsl()}${MAPS_TABLE_WGSL}${FOOTPRINT_WGSL}`,
  );
}

/**
 * DX-SHADOW3D (F6): VolumeShadowCaster's volumes in the sun's map: meshUvFill.vert.glsl, whose vertices already move by
 * their height (the U column) times uSunShadow.xy, passing that height on in the map's units (uSunShadow.w: 1 /
 * heightScaleY, the volumes' heights being screen px). Pixi sets uSunShadow.xy to the map's own landing shift.
 * @param {string} source meshUvFill.vert.glsl
 */
export function volumeMapVertex(source) {
  const decl = 'out vec2 vMeshUV;\n';
  // E-453: the vertex's own height (meshUvFill.vert.glsl's `height`, its U), no corner to place.
  const pos = 'gl_Position = vec4(clip.xy, 0.5, 1.0);';
  requireMarks(source, [decl, pos], `the sun map's volumes need the mesh vertex shader`);
  return source
    .replace(decl, `${decl}out float vSunZ;\nflat out float vSunId;\n`)
    .replace(
      pos,
      `${pos}\n  vSunZ = height * uSunShadow.w;\n  vSunId = floor(aInstBody + 0.5) + 1.0;\n  gl_Position.z = 1.0 - 2.0 * clamp(vSunZ / ${SUN_MAP_ZMAX}.0, 0.0, 1.0);`,
    );
}

/**
 * The volumes' fragment in the sun's map: the height and the volume's entity (sunShadowMap.frag.glsl without the
 * picture); the depth that keeps the highest comes from volumeMapVertex.
 */
export const VOLUME_MAP_FRAGMENT = `#version 300 es
precision highp float;
in float vSunZ;
flat in float vSunId;
out vec4 finalColor;
void main() {
  float h = clamp(vSunZ / ${SUN_MAP_ZMAX}.0, 0.0, 1.0);
  // N-192: one height step at least (SUN_MAP_MIN_Z), so a covered texel never reads as an empty one.
  h = max(h, 1.0 / 255.0);
  int id = int(vSunId);
  finalColor = vec4(h, 1.0, float(id >> 8) / 255.0, float(id & 255) / 255.0);
}
`;

