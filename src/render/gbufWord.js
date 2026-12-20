/**
 * DX-GBUF (plan §5.4, §6.4): what the G-buffer pass needs to know about each sprite instance, beyond its pixels. Two
 * floats an instance, each an exact integer under 2^24 (a float32 holds every one), in the batch's draw order. The
 * shaders read a word as it is, `u32(x)` (N-698: past 2^23, selfShadow 'off' and up, x + 0.5 rounds an odd word one up):
 *
 * x, the sprite's word:
 * - bits 0-15: the low part of its entity's id, (entity % 65535) + 1 (gbufIdLow: never 0 for an entity); 0 for a row that
 *   is no entity (a decoration, a
 *   LiquidFun particle) or a frame whose rows were not matched to their entities: such a row is lit as it always was. N-273: a
 *   decoration with an owner (DecorationComponent.owner: a house's walls) carries its owner's id, its other bits 0, so
 *   the owner's own shadow volume leaves its pixels lit, as an entity's own sprite;
 * - bits 16-21: SpriteRenderer.gbufFlags (normals, surface, unshaded: GBUF_FLAGS);
 * - bits 22-23: ShadowCaster.selfShadow (0 the asset's way, 1 on, 2 off).
 *
 * y, the row's place: its zIndex band (DX-DEPTH, plan §6.5: the rank of its zIndex among the frame's, in draw order,
 * which the painter sorts zIndex first), bits 0-7; N-185: bits 8-12 the high part of its entity's id (gbufIdHigh,
 * floor(entity / 65535), 0 under 65 535 entities), so the shaders read the band as y mod 256. The id the ids map and the
 * shadow maps keep is high · 65535 + low = entity + 1 (gbufEntityId), which never repeats up to the engine's 2^20 - 1
 * entities. A frame whose words ride in the statics (E-455 step 3) carries the high part in the statics word's bits
 * 24-28 instead (GBUF_STATICS_HIGH_SHIFT).
 *
 * z, the foot it stands on: GBUF_FOOT_NONE, its own. N-505: an owned decoration stands on its painter's foot (its
 * owner's line, N-450's depth foot code, which its row carries), so the face map stands a tree's crown on its trunk's
 * base instead of lighting each pixel as the floor under it (faceMap.js FOOT_SORT_GLSL).
 *
 * Every frame is keyed (DX-ONEPATH): the keyed pack writes the words from the queue's key column (wasm/gpuPack.c
 * pack_keyed: pre-render's in its pack mode, Pixi's in its own), and writeGbufWords the same words for a frame the pack
 * did not take. A change to the words is made in both: gpuPackKeyedGbuf.test.js holds them equal. N-719 item 2:
 * pre-render's pack writes a drawn piece root's words once, the roots in draw order, and Pixi gives each of its
 * instances them (sharedCopy.js expand12; expandGbufWordsByRoot without an arena).
 */

import { ENTITY_ID_WIDTH_32, entityIdWidth } from '../util/entityIdWidth.js';

/**
 * SpriteRenderer.gbufFlags: normals in bits 0-1, the surface in bit 2, unshaded in bit 5 (DX-UNSHADED; bits 3-4 free). Bit 5
 * was the top bit of DX-EMISSIVE's level, so a save from before reads a sprite's `emissive = true` (level 4) as unshaded.
 */
export const GBUF_FLAGS = Object.freeze({
  NORMALS_MASK: 3,
  FLOOR: 4,
  UNSHADED: 32,
});

/** SpriteRenderer.normals: where a sprite's normals come from (plan §5.4). */
export const SPRITE_NORMALS = Object.freeze({ AUTO: 0, MAP: 1, HEIGHT: 2, FLAT: 3 });
export const SPRITE_NORMALS_NAMES = Object.freeze(['auto', 'map', 'height', 'flat']);

/** Word bits (the shaders decode them the same way). */
export const GBUF_ID_MASK = 0xffff;
export const GBUF_FLAGS_SHIFT = 16;
export const GBUF_SELF_SHIFT = 22;
/** DX-UNSHADED: the word's unshaded bit (GBUF_FLAGS.UNSHADED's): the shaders read `(word >> 21u) & 1u`. */
export const GBUF_UNSHADED_BIT = 21;
/** The most zIndex bands the depth holds (plan §6.5's bands, 3 bits of it). */
export const GBUF_MAX_BANDS = 8;

/**
 * Whether a scene's sprite instances carry G-buffer words: lit, with a sheet with maps or an unshaded sheet, shadows on (the shadow maps keep their highest caster's entity, which a
 * sprite's pixels compare with their own: a caster's own shadow never paints its own sprite), or lighting.unshaded (a
 * sprite's own spriteRenderer.unshaded), or walls (OL-4, lighting.walls: a wall's own pixels stay lit beyond its edge, so
 * the light pass must know whose each pixel is). Pre-render and Pixi decide it the same way.
 * @param {object} config the scene's config
 * @param {{ mapsSize?: object | null, unshaded?: boolean } | null} atlas its tables or their data (atlasTables.js): mapsSize,
 *   it has a twin page; unshaded, an unshaded sheet
 */
export function gbufWanted(config, atlas) {
  const lighting = config?.lighting;
  if (!lighting || !lighting.enabled) return false;
  const atlasMaps = Boolean(atlas?.mapsSize) || atlas?.unshaded === true;
  // DX-BARRIOS: faces need no words (a decoration is no entity); they turn the G-buffer pass on by themselves.
  return atlasMaps || lighting.shadows === true || lighting.unshaded === true
    || lighting.walls === true;
}

/**
 * N-185: an entity's id in the G-buffer's ids map, the shadow maps' texels and a lamp's owner: entity + 1, 1 to 2^20 - 1
 * (MAX_ENTITIES_U32), never 0 (0 is "no entity"). Under 65 536 it fits the maps' 16 bits as it always did; past that
 * (32-bit entity ids, gbufWideIds) the ids map keeps its top 4 bits in B's bits 1-4 and the shadow maps in G's low 4 bits.
 */
export function gbufEntityId(entity) {
  return entity + 1;
}

/** N-185: the id's span in a word's 16 bits: the low part runs 1..GBUF_ID_SPAN. */
export const GBUF_ID_SPAN = 65535;
/** N-185: y = band + high part · GBUF_ID_HIGH_SCALE. */
export const GBUF_ID_HIGH_SCALE = 256;
/** N-185: the statics word (E-455 step 3) is the word | the high part << GBUF_STATICS_HIGH_SHIFT, a u32. */
export const GBUF_STATICS_HIGH_SHIFT = 24;

/** N-185: the low part of an entity's id, a word's bits 0-15: 1 to 65535, never 0; a wall's edge code keeps it (OL-4). */
export function gbufIdLow(entity) {
  return (entity % GBUF_ID_SPAN) + 1;
}

/** N-185: the high part of an entity's id, floor(entity / 65535): 0 to 16, 0 under 65 535 entities. */
export function gbufIdHigh(entity) {
  return Math.floor(entity / GBUF_ID_SPAN);
}

/**
 * N-185: whether the scene's ids pass 16 bits (its entity ids are 32-bit, util/entityIdWidth.js): its shadow maps then
 * keep the id's top 4 bits in G's low 4 and the caster's opacity in G's high 4 (16 steps), and its light pass reads them
 * so (lightingBasic WIDEIDS). Under 65 536 entities nothing changes: 8 bits of opacity, 16 of id.
 */
export function gbufWideIds() {
  return entityIdWidth() === ENTITY_ID_WIDTH_32;
}

/**
 * One instance's word (x): its entity, its sprite's G-buffer flags and its caster's selfShadow.
 * @param {number} entity -1 for none
 * @param {number} flags SpriteRenderer.gbufFlags (6 bits)
 * @param {number} selfShadow ShadowCaster.selfShadow (0..2)
 */
export function gbufWord(entity, flags, selfShadow) {
  if (entity < 0) return 0;
  return gbufIdLow(entity) + (flags & 63) * 65536 + (selfShadow & 3) * 4194304;
}

/** The words' third float for a row that stands on its own foot: under every world y. */
export const GBUF_FOOT_NONE = -(2 ** 100);

/** The least row word of a layer past 0 (row | layer << 24: spriteIndexed.js ROW_LAYER_SHIFT). */
const LAYER_ONE = 0x1000000;

/**
 * N-719 item 2: the words of `n` instances in draw order (out[3k] to out[3k + 2]) from `words`, a drawn piece root's
 * words after the other in draw order (pre-render's keyed pack, gpuPack.c pack_keyed byRoot): a root's instances follow
 * each other, the first of layer 0 (`rows[k]`, row | layer << 24), and each takes its root's words. Where the batch has
 * an arena, sharedCopy.js expand12 does it (ArenaCopy.expandRoots); this is the same without one.
 * @param {Uint32Array} rows each instance's row word, in draw order
 * @param {number} n
 * @param {Float32Array} words GBUF_FLOATS a drawn root
 * @param {Float32Array} out
 */
export function expandGbufWordsByRoot(rows, n, words, out) {
  let f = -3;
  let a = 0;
  let b = 0;
  let c = 0;
  for (let k = 0, o = 0; k < n; k++, o += 3) {
    if (rows[k] < LAYER_ONE || k === 0) {
      f += 3;
      a = words[f];
      b = words[f + 1];
      c = words[f + 2];
    }
    out[o] = a;
    out[o + 1] = b;
    out[o + 2] = c;
  }
}

/**
 * The words of `n` instances in draw order (out[3k] to out[3k + 2]): instance k is queue row `order[k]` (or k with no
 * order), whose key column entry names its entity (E-177: entity | flag bits). A key at or past `entities` is no
 * entity: the word 0, or (N-505) its owner's id where it is a keyed decoration's (E-188: its pool slot past the
 * entities) with an owner in `decorationOwner`. The band (y) counts the zIndex changes along the draw order when
 * `zIndex` is given and the order is the painter's (zIndex first): 0 otherwise, and a row that is no entity at zIndex 0.
 * The keyed pack's twin (gpuPack.c pack_keyed); a module function over the columns it is handed, hot in a scene with a
 * G-buffer whose frame the pack did not take.
 * @param {Float32Array} out
 * @param {number} n
 * @param {Uint32Array|Int32Array|null} order
 * @param {Uint32Array} rowKey the queue's key column
 * @param {number} entities the entity count (a key at or past it is a decoration's or a LiquidFun particle's)
 * @param {Uint8Array} flags SpriteRenderer.gbufFlags
 * @param {Uint8Array|null} selfShadow ShadowCaster.selfShadow
 * @param {Int16Array|null} zIndex SpriteRenderer.zIndex, when the order is the painter's
 * @param {Uint32Array|null} [decorationOwner] N-273: DecorationComponent.owner (an entity + 1; 0: none)
 */
export function writeGbufWords(out, n, order, rowKey, entities, flags, selfShadow, zIndex, decorationOwner = null) {
  let band = 0;
  let lastZ = -32769;
  const selfN = selfShadow !== null ? selfShadow.length : 0;
  const decoN = decorationOwner !== null ? decorationOwner.length : 0;
  for (let k = 0; k < n; k++) {
    const key = rowKey[order !== null ? order[k] : k];
    const e = key !== 0xffffffff ? key & 0x3fffffff : -1;
    let word = 0;
    let high = 0;
    let z = 0;
    if (e >= 0 && e < entities) {
      word = (e % 65535) + 1 + (flags[e] & 63) * 65536 + (e < selfN ? (selfShadow[e] & 3) * 4194304 : 0);
      high = Math.floor(e / 65535);
      if (zIndex !== null) z = zIndex[e];
    } else if (e - entities < decoN && e >= entities) {
      const owner = decorationOwner[e - entities];
      if (owner !== 0 && owner <= entities) {
        word = (owner - 1) % 65535 + 1;
        high = Math.floor((owner - 1) / 65535);
      }
    }
    if (zIndex !== null && z !== lastZ) {
      if (lastZ !== -32769 && band < GBUF_MAX_BANDS - 1) band++;
      lastZ = z;
    }
    out[3 * k] = word;
    out[3 * k + 1] = band + high * 256;
    out[3 * k + 2] = GBUF_FOOT_NONE;
  }
}
