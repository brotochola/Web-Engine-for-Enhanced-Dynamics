/**
 * Shared GPU-format queues: pre-render writes interleaved instance rows,
 * pixi copies those bytes into the Mesh buffer and draws.
 *
 * Regions (after the header): the sprite instances (a keyed frame's: each one's queue row, then its slot), the glows, the
 * sprites' G-buffer words, the indexed statics' update lists.
 * LW-3 (version 10): the shadow rows left the GPU queue for the two light slots (lightSlots.js), which keep their
 * regions' names and the keyed caster rows' format defined here: a pose, a key, the frame a light sees, the shadow terms
 * and the caster's height (GPU_KEYED_CASTER_FLOATS), a stamp row's light vec4 after them (GPU_KEYED_STAMP_FLOATS).
 */

export const GPU_SPRITE_FLOATS = 15;
/**
 * The full caster rows' layout (the 15 sprite floats, shadowH and its offsets, the light vec4: x, y, intensity, rangeSq),
 * which pre-render wrote until DX-ONEPATH 4b: the shadow stamp kernel still reads any row layout it is given (its tests'
 * frames and the JS reference's), and its light float defaults to this one.
 */
export const GPU_CASTER_LIGHT_FLOAT = GPU_SPRITE_FLOATS + 3;
export const GPU_CASTER_FLOATS = GPU_CASTER_LIGHT_FLOAT + 4;
/**
 * E-82b. The same terms as 15-float rows in two streams: the poses (x, y, rotC, rotS, GPU_POSE_FLOATS a row), then the
 * statics (scale, anchor, depth, packed tint, texture, tile terms, GPU_STATIC_FLOATS a row: E-82's static order), which
 * Pixi's split rows keep (instancedSpriteBatch.js SPLIT_POSE_FLOATS, POSE_STATIC_FLOATS). The GPU queue's sprite region
 * held them (GPU_FLAG_SPLIT) until pre-render packed keyed frames only (DX-ONEPATH step 3: gpuSpriteRegionFloats).
 */
export const GPU_POSE_FLOATS = 4;
export const GPU_STATIC_FLOATS = 11;
/**
 * E-201, DX-WORLD3D 1b: the blocks of a by-row batch's pose texture or buffer (spriteIndexed.js): the queue's x, y, rotC
 * and rotS columns, then each row's lift (its z times the camera's heightScaleY, gpuPack.c keyed_pose_diff), which the
 * colour programs raise the drawn row by while its floor y stays the sort's and the G-buffer's.
 */
export const POSE_BLOCKS = 5;
/**
 * E-162. An indexed frame's statics, in the queue's row order: GPU_STATIC_FLOATS and a zero, so a row is three RGBA
 * texels of the texture its vertex shader fetches them from (the keyed packs of gpuPack.c).
 */
export const GPU_INDEXED_STATIC_FLOATS = 12;
/** E-514. The word of an indexed statics row that holds its texture (gpuPack.c INDEXED_TEX_WORD, spriteIndexed.js weedS1.z). */
export const GPU_INDEXED_TEX_WORD = 6;
/** E-162. An indexed frame's slot pair, in draw order: the statics' row (a float) and the slot's depth. */
// E-186: a slot is its statics row alone (a float); the depth it carried was never read (no batch draws with a depth
// test).
export const GPU_INDEXED_SLOT_FLOATS = 1;
/**
 * A keyed frame's instance in the sprite region: its queue row word (a u32: row | layer << ROW_LAYER_SHIFT, gpuPack.c
 * pack_keyed), which the GPU fetches the instance's pose and its piece's layer by. Its slot follows in a stream of its own.
 */
export const GPU_PACKED_ROW_WORDS = 1;
/**
 * A glow's word in the glow region: its queue row (u32). DX-ONEPATH step 3: Pre-render pack mode's glow split lists the
 * glow rows there in draw order (gpuSpritePack.js _writePackedGlow), which Pixi's glow batch packs keyed by queue row
 * (keyedFrames.js uploadListedGlow); no 15-float glow row is written or read.
 */
export const GPU_GLOW_ROW_WORDS = 1;
/** E-162. Statics rows a texture row holds: three RGBA32UI texels each, a texture 3 072 texels wide. */
export const GPU_INDEXED_TEX_ROW = 1024;
export const GPU_HEADER_INTS = 18;
// DX-WORLD3D 1b: 9, the by-row poses in POSE_BLOCKS blocks (the lift) and their records POSE_BLOCKS texels; 1c: caster
// rows of 8 floats (the caster's z), stamp rows of 12. LW-3: 10, no shadow regions and no shadow words (the light slots
// hold them: lightSlots.js).
export const GPU_QUEUE_VERSION = 10;

export const GPU_HDR_SPRITE = 0;
export const GPU_HDR_GLOW = 1;
// Words 2, 3, 4 and 11 are reserved: up to version 9 the sun rows', the stamp rows', the caster ways' updates' and the
// stamp lights' counts (LW-3: the light slot's header holds them, LIGHT_HDR_SUN, _STAMP, _CASTER_WAYS, _STAMP_LIGHTS).
// Nothing writes or reads them. Word 5 has been unused since E-531.
export const GPU_HDR_FLAGS = 6;
export const GPU_HDR_VERSION = 7;
export const GPU_HDR_STATIC_GEN = 8;

export const GPU_FLAG_SORTED = 1;
export const GPU_FLAG_SPLIT = 2;
/**
 * E-162. The sprite region holds an indexed frame: the poses and slot pairs in draw order, every queue row's statics in
 * row order; GPU_HDR_STATIC_GEN names those statics' generation and GPU_HDR_INDEXED_ROWS how many queue rows they cover.
 */
export const GPU_FLAG_INDEXED = 4;
// Flag 8 is reserved: up to version 9 GPU_FLAG_KEYED_CASTERS (LW-3: the light slot's LIGHT_FLAG_KEYED_CASTERS).
/**
 * DX-GBUF (plan §6.4): the gbuf region holds each sprite instance's G-buffer word pair (src/render/gbufWord.js:
 * GPU_GBUF_FLOATS an instance, in the sprite rows' draw order, whatever their layout: rows, two streams or indexed).
 */
export const GPU_FLAG_GBUF = 16;
// Flag 64 is reserved: up to version 9 GPU_FLAG_PIECE_CASTERS (LW-3: the light slot's LIGHT_FLAG_PIECE_CASTERS).
/**
 * DX-ONEPATH step 1(c): the sprite region holds a keyed frame pre-render packed (preRender.packGpuSprites 'preRender',
 * gpuPackClient.packKeyedAllByRowWasm): GPU_HDR_SPRITE instances, each one's queue row (a u32) at spritePose and its
 * slot at spriteSlots, and GPU_HDR_IXUP updates and GPU_HDR_IXUP_TEX texture updates (every row marked
 * since the keyed header's SINCE for this buffer, and every row without a key) in spriteIxUpdates and
 * spriteIxTexUpdates. With GPU_FLAG_GBUF the instances' G-buffer words are in spriteGbuf; with GPU_FLAG_GBUF_STATICS
 * they ride in the slots' statics.
 */
export const GPU_FLAG_KEYED = 128;
export const GPU_FLAG_GBUF_STATICS = 512;
/**
 * DX-ONEPATH step 3: pre-render's keyed pack declined the frame (gpuPack.wasm's keyed kernel did not take it): no sprite
 * rows, and Pixi's keyed entity batch keeps the frame before and asks for a frame with every row marked.
 */
export const GPU_FLAG_KEYED_DECLINED = 1024;
/**
 * E-191. Keyed caster rows (a light slot's sun and stamp regions, lightSlots.js): x, y, the key as a float (the slot the
 * shadow program reads the statics by, from the keyed frames' statics texture), the frame the light sees (DX-SHADOW3D:
 * ±(textureId + 1), negative mirrored, 0 the sprite's own), the shadow terms and (DX-WORLD3D 1c) the caster's height above
 * the floor, its Transform.z in px of height (GPU_KEYED_CASTER_FLOATS); a stamp row adds the light vec4 at
 * GPU_KEYED_CASTER_FLOATS (GPU_KEYED_STAMP_FLOATS). Pre-render writes them once Pixi's shadow maps registered them
 * (PIXI_KEYED_HEADER.LIVE), and says so with the slot's LIGHT_FLAG_KEYED_CASTERS.
 * DX-GPUANIM phase 6 step 7: with the slot's LIGHT_FLAG_PIECE_CASTERS the rows hold piece roots the GPU expands (gpuPack.c
 * casters_keyed_scan): a root's row has PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP · L in its frame word (L its clip's most
 * layers), and Pixi writes it as L rows, layer j's frame word PIECE_CAST_LAYER0 + j (keyedCasterRows.js), which the shadow
 * programs draw as that layer of its clip standing on the clip's ground (spriteIndexed.js PIECE_CAST_GLSL). The codes have
 * the word's bit 30, which no frame has (KEYED_FRAME_ID), so a sprite's statics with one draw nothing. A root's row
 * carries its turn (rotC, rotS) in its last two floats, where a sprite's has its shadow offsets.
 *
 * B3: a keyed caster row's fourth float is a u32 word in a float's bits, which the shadow programs read as a u32
 * attribute (aInstFrame): the frame a light sees as its global id + 1 (KEYED_FRAME_ID, bits 0-23; 0: the sprite's own),
 * N-297's turn of that frame from the sun's view (KEYED_FRAME_TURN_SHIFT, bits 24-29: 0 none, else 32 no turn and a
 * code a step of 0.75 degrees), a piece's cast code (bit 30: PIECE_CAST_LAYER0 and up) and KEYED_FRAME_MIRROR (bit 31:
 * mirrored). Sign and magnitude: the float the word reads as is never a NaN (a copy through a Float32Array keeps it),
 * below 0 when mirrored and 0 for none, as the frame floats were.
 */
export const KEYED_FRAME_ID = 0xffffff;
export const KEYED_FRAME_TURN_SHIFT = 24;
export const KEYED_FRAME_TURN = 63;
export const KEYED_FRAME_MIRROR = 0x80000000;
export const PIECE_CAST_LAYER0 = 0x40000000;
export const PIECE_CAST_ROOT_STEP = 256;

const FRAME_WORD_U32 = new Uint32Array(1);
const FRAME_WORD_F32 = new Float32Array(FRAME_WORD_U32.buffer);

/** The float whose bits are frame word `word` (what a row's fourth float holds). */
export function frameWordFloat(word) {
  FRAME_WORD_U32[0] = word;
  return FRAME_WORD_F32[0];
}

/** The frame word a row's fourth float `f` holds. */
export function floatFrameWord(f) {
  FRAME_WORD_F32[0] = f;
  return FRAME_WORD_U32[0];
}

export const GPU_GBUF_FLOATS = 3;
export const GPU_KEYED_CASTER_FLOATS = 8;
export const GPU_KEYED_STAMP_FLOATS = GPU_KEYED_CASTER_FLOATS + 4;
/**
 * DX-ONEPATH item 4: a keyed caster's record of its own way (gpuPack.c caster_way: CASTER_WAY_RECORD_WORDS u32), and an
 * update of Pixi's records (CW_UPDATE_WORDS: the key, then the record). The record's first word: CASTER_WAY_SET (not the
 * default), DX-CASTER's code (CASTER_WAY_CODE, the bits of a full row's code), and which of a frame of its own's scale
 * and anchor and the corrected base it sets, and the base's f16's low 4 bits (CASTER_WAY_RADIUS_LOW_SHIFT); the second
 * its own frame's global id + 1 (CASTER_WAY_FRAME, 20 bits: 0, the sprite's) | the base's f16's high 12 bits <<
 * CASTER_WAY_FRAME_BITS (a base is above 0: its sign bit is 0); the third its frame's scale (x, y as f16), the fourth
 * its anchor (x, y as f16). casterWays.js and sunShadowMap.js compactKeyedColumnRows read it on the CPU,
 * spriteIndexed.js on the GPU.
 */
export const CASTER_WAY_RECORD_WORDS = 4;
export const GPU_CASTER_WAY_UPDATE_WORDS = 5;
export const CASTER_WAY_SET = 0x80000000;
export const CASTER_WAY_CODE = 0x1fffff;
export const CASTER_WAY_SCALE_X = 1 << 22;
export const CASTER_WAY_SCALE_Y = 1 << 23;
export const CASTER_WAY_ANCHOR_X = 1 << 24;
export const CASTER_WAY_ANCHOR_Y = 1 << 25;
export const CASTER_WAY_RADIUS = 1 << 26;
export const CASTER_WAY_RADIUS_LOW_SHIFT = 27;
/**
 * DX-LATHE: the record's first word's bit 21 (between the code and the set flags): setLathe({ alphaCut }), a lathe cut by
 * the picture's alpha as the camera sees it. Set only on a record whose kind for a light is CASTER_WAY_LATHE.
 */
export const CASTER_WAY_LATHE_ALPHA = 1 << 21;
/** DX-LATHE: the kind (the code's three bits for the sun, the next three for the lamps) of a lathe: ShadowCaster's CAST_KIND.LATHE. */
export const CASTER_WAY_LATHE = 7;
export const CASTER_WAY_FRAME_BITS = 20;
export const CASTER_WAY_FRAME = (1 << CASTER_WAY_FRAME_BITS) - 1;
/**
 * ShadowCaster's view (shadowCaster.js CAST_VIEW), on a record with no frame of its own (its second word's CASTER_WAY_FRAME
 * 0): its third word's CASTER_WAY_VIEW bits, the sun's two low, the lamps' two CASTER_WAY_VIEW_LAMP_SHIFT up. A frame of
 * its own is one picture, with no view to choose: that word is its scale there. A view that is not auto sets the record.
 */
// N-492: the whole byte, the view's four bits and the foot length's four (CASTER_WAY_FOOT_SHIFT).
export const CASTER_WAY_VIEW = 255;
export const CASTER_WAY_VIEW_LAMP_SHIFT = 2;
/**
 * N-492: a character of layers' foot length (ShadowCaster.footLength, whole cell px 0-15), in the same third word's
 * bits 4-7: the bottom of its layers that lies on the floor before its card stands (spriteIndexed.js PIECE_SUN_GLSL).
 */
export const CASTER_WAY_FOOT_SHIFT = 4;
export const CASTER_WAY_VIEW_AUTO = 0;
export const CASTER_WAY_VIEW_FROM_CAMERA = 2;
export const GPU_HDR_INDEXED_ROWS = 9;
/**
 * E-162. An indexed frame's slot pairs' generation: the same while the painter's order, the slots and the depth
 * scale hold, so the renderer takes the pairs again only when it moves (0: take them).
 */
export const GPU_HDR_SLOTS_GEN = 10;
/**
 * E-514: with an indexed frame whose statics were written, the rows of them that changed (the keyed pack's held-words compare, gpuPack.c):
 * GPU_HDR_IXUP updates in spriteIxUpdates and GPU_HDR_IXUP_TEX texture updates in spriteIxTexUpdates (the keyed formats,
 * GPU_KEYED_ROW_WORDS and GPU_KEYED_TEX_WORDS), relative to either of two bases, a statics generation and its rows each
 * (GPU_HDR_IXUP_GEN_A / _ROWS_A, GPU_HDR_IXUP_GEN_B / _ROWS_B; generation 0: no base). -1 updates: no list (the renderer
 * takes every row). A renderer whose statics are one base takes the lists instead of every row.
 */
export const GPU_HDR_IXUP = 12;
export const GPU_HDR_IXUP_TEX = 13;
const GPU_HDR_IXUP_GEN_A = 14;
const GPU_HDR_IXUP_ROWS_A = 15;
const GPU_HDR_IXUP_GEN_B = 16;
const GPU_HDR_IXUP_ROWS_B = 17;
export const GPU_SPACE_WORLD = 0;
export const GPU_SPACE_SCREEN = 1;

/** E-162. An indexed frame's statics rows for `maxSprites`: whole texture rows. */
export function gpuIndexedStaticRows(maxSprites) {
  const n = maxSprites | 0;
  return n > 0 ? Math.ceil(n / GPU_INDEXED_TEX_ROW) * GPU_INDEXED_TEX_ROW : 0;
}

/**
 * The sprite region's words for `maxPacked` instances: a keyed frame's, the one form pre-render packs (DX-ONEPATH step 3;
 * Pixi refuses any other, keyedFrames.js refusePackedFrame): each instance's queue row (GPU_PACKED_ROW_WORDS) at
 * spritePose, then its slot (GPU_INDEXED_SLOT_FLOATS) at spriteSlots (gpuPackClient.packKeyedAllByRowWasm writes both,
 * InstancedSpriteBatch.commitKeyed and the opaque pass read both). Its statics go in the update lists; nothing writes
 * 15-float rows, E-82b's two streams or E-162's indexed statics here, for which the region kept room (17 words an
 * instance, 15 never written).
 */
export function gpuSpriteRegionFloats(maxPacked) {
  const n = maxPacked | 0;
  return n > 0 ? n * (GPU_PACKED_ROW_WORDS + GPU_INDEXED_SLOT_FLOATS) : 0;
}

function align4(n) {
  return (n + 3) & ~3;
}

/**
 * @param {number} maxSprites
 * @param {object} [lighting]
 * @param {boolean} [indexedSprites] E-162: Pixi's entity batch draws indexed frames (rendererBackend.indexedSpritesEnabled;
 *   caps.indexedSprites, layerBatches.js); the sprite region holds a keyed frame's words either way
 * @param {boolean} [keyedPack] DX-ONEPATH step 1(c): pre-render runs the keyed pack (rendererBackend.preRenderKeyedPack):
 *   the update lists hold an update and a texture update a queue row (every row marked since Pixi's last keyed frame)
 * @param {boolean} [pixiPacks] E-678: Pixi packs the sprites (preRender.packGpuSprites 'pixi', in rows of its own): the
 *   regions only pre-render's pack writes (the instances, the glow rows, the G-buffer words) hold none (maxPacked 0).
 * @param {number} [queueRows] the render queue's rows (renderer.maxVisibleRenderables; E-678: a piece character is one
 *   row, `maxSprites` its layers' instances): the glow region's words, the update lists' rows and the light slots' caps
 *   (maxSun, maxStamp: the caster scan writes a row a queue row at most, a piece root's one whatever its layers, which
 *   Pixi expands); default maxSprites, a queue without pieces
 * @param {boolean} [glowsAdded] lighting.lightGlow is 'add' (the halos in a batch of their own, which pre-render pack mode
 *   lists into the glow region); with 'sorted' they are rows of the entities and the region holds none
 */
export function gpuQueueCaps(maxSprites, lighting, indexedSprites = false, keyedPack = false, pixiPacks = false,
  queueRows = maxSprites, glowsAdded = false) {
  const sprites = Math.max(1, maxSprites | 0);
  const packed = pixiPacks ? 0 : sprites;
  const rows = Math.max(1, queueRows | 0);
  const lightsOn = !!(lighting && lighting.enabled);
  const shadowOn = !!(lighting && lighting.shadows);
  const maxLights = Math.max(1, (lighting && lighting.maxLights) | 0 || 1);
  const castLights = shadowOn
    ? Math.max(1, (lighting.maxShadowCastingLights | 0) || maxLights)
    : 0;
  const perLight = shadowOn ? Math.max(0, lighting.maxShadowsPerLight | 0) : 0;
  const perEnt = shadowOn ? Math.max(0, lighting.maxShadowsPerEntity | 0) : 0;
  // N-713's light slot follower: the sun's casters and the stamp's are queue rows (gpuPack.c casters_keyed_scan: a row a
  // caster in the queue's order, a piece root one row with its layers in its code, PIECE_CAST_LAYER0), not instances.
  let stamp = 0;
  if (shadowOn && castLights > 0) {
    const lightCap = perLight > 0 ? perLight : rows;
    const fromLights = castLights * lightCap;
    const fromEnt = perEnt > 0 ? rows * perEnt : rows * castLights;
    stamp = Math.max(1, Math.min(fromLights, fromEnt));
  }
  return {
    maxSprites: sprites,
    // E-678: the instances the sprite region holds: pre-render's pack writes them, none where Pixi packs.
    maxPacked: packed,
    // N-713's GPU queue follower: a word a glow row, at most the queue's rows (the glow split lists some of them, a root once
    // whatever its layers), only where pre-render packs and the halos are added (E-678 had 15 floats an instance). With
    // lighting off too: pre-render's split lists the halos apart whatever lighting says, and Pixi draws them (in its own
    // pack mode as well, with its painter: keyedFrames.js splitGlow); a region of none dropped them.
    maxGlow: glowsAdded && packed > 0 ? rows : 0,
    maxSun: shadowOn ? rows : 0,
    maxStamp: stamp,
    // DX-SHADOW3D (F7): the lights a frame's stamps can go to (stampLightIds).
    maxStampLights: shadowOn ? castLights : 0,
    // DX-GBUF: each sprite instance's G-buffer words (GPU_FLAG_GBUF), in a lit scene (the G-buffer, the glow and the
    // zIndex bands of the pixel depth read them).
    maxGbuf: lightsOn ? packed : 0,
    indexedSprites: !!indexedSprites,
    // E-514: a keyed frame's lists of the statics that changed, an update and a texture update a queue row: the keyed
    // pack lists each row it scans once at most (N-704: a piece root once, whatever its layers), and it scans the queue's
    // rows at most (the emit writes as many, the painter's lists hold as many), as Pixi's copy of them is sized
    // (keyedStatics.js _updates: the layout's pixiKeyUpdateRows). Only that pack writes them (E-678 had sized them by
    // the instances; the indexed frames' quarter of the rows went with their pack, DX-ONEPATH step 3).
    maxIndexedUpdates: keyedPack ? rows : 0,
    keyedPack: !!keyedPack,
  };
}

export function computeGpuQueueBufferSize(caps) {
  const c = caps || gpuQueueCaps(1, null);
  let offset = GPU_HEADER_INTS * 4;
  offset += gpuSpriteRegionFloats(c.maxPacked, c.indexedSprites) * 4;
  offset += (c.maxGlow | 0) * GPU_GLOW_ROW_WORDS * 4;
  // LW-3: the sun's and the stamp's rows, the stamp rows' lights and the lights' ids and fades went to the light slots
  // (lightSlots.js computeLightSlotBytes).
  offset += (c.maxGbuf | 0) * GPU_GBUF_FLOATS * 4;
  // E-514: the indexed statics' update lists.
  offset += (c.maxIndexedUpdates | 0) * (GPU_IXUP_ROW_WORDS + GPU_IXUP_TEX_WORDS) * 4;
  return align4(offset);
}

/** E-514: the words of an indexed statics update and of a texture update (gpuPackClient's GPU_KEYED_ROW_WORDS, _TEX_WORDS). */
const GPU_IXUP_ROW_WORDS = 16;
// DX-GPUANIM phase 4: a texture update carries words 4 and 6 (its row, then both).
const GPU_IXUP_TEX_WORDS = 3;

/**
 * DX-ONEPATH 4b's leftovers: the sun region's words for `maxSun` keyed rows: the rows (GPU_KEYED_CASTER_FLOATS each), then
 * the pack's frame number and room for an update of the casters' ways a row (GPU_CASTER_WAY_UPDATE_WORDS each: a scan
 * lists one a caster row it wrote at most, gpuPack.c caster_ways_rows, and one past its room goes in a later frame). LW-3:
 * a light slot's (lightSlots.js).
 */
export function gpuSunRegionWords(maxSun) {
  const n = maxSun | 0;
  return n > 0 ? n * GPU_KEYED_CASTER_FLOATS + 1 + n * GPU_CASTER_WAY_UPDATE_WORDS : 0;
}

function regionF32(sab, offset, count) {
  const n = count | 0;
  if (n <= 0) return { view: new Float32Array(0), u32: new Uint32Array(0), next: offset };
  const bytes = n * 4;
  const view = new Float32Array(sab, offset, n);
  const u32 = new Uint32Array(sab, offset, n);
  return { view, u32, next: offset + bytes };
}

/** The GPU queue's views on `sab`, from byte `base` (a region of the render-queue memory, or 0). */
export function createGpuQueueViews(sab, caps, base = 0) {
  const c = caps || gpuQueueCaps(1, null);
  const start = base | 0;
  let offset = start;
  const header = new Int32Array(sab, offset, GPU_HEADER_INTS);
  offset += GPU_HEADER_INTS * 4;
  // E-678: maxPacked instances (gpuQueueCaps' pixiPacks: none), a keyed frame's: their queue rows (u32 words in a
  // Float32Array, as Pixi's batch copies them), then their slots.
  const packed = c.maxPacked | 0;
  const spritePose = regionF32(sab, offset, packed * GPU_PACKED_ROW_WORDS);
  const spriteSlots = regionF32(sab, spritePose.next, packed * GPU_INDEXED_SLOT_FLOATS);
  offset += gpuSpriteRegionFloats(packed) * 4;
  // The glow rows' queue rows, a word each (GPU_GLOW_ROW_WORDS).
  const glow = regionF32(sab, offset, (c.maxGlow | 0) * GPU_GLOW_ROW_WORDS);
  offset = glow.next;
  // LW-3: the shadow regions (sun, sunWaysFrame, sunWays, stamp, stampLightIdx, stampLightIds, stampLightFade) are a
  // light slot's (lightSlots.js createLightSlotViews), under the same names.
  // DX-GBUF: the sprite instances' G-buffer words.
  const gbufN = (c.maxGbuf | 0) * GPU_GBUF_FLOATS;
  const spriteGbuf = gbufN > 0 ? new Float32Array(sab, offset, gbufN) : new Float32Array(0);
  offset += gbufN * 4;
  // E-514: the indexed statics' update lists, last, so every other region stays where it was.
  const ixUpN = c.maxIndexedUpdates | 0;
  const spriteIxUpdates = ixUpN > 0 ? new Uint32Array(sab, offset, ixUpN * GPU_IXUP_ROW_WORDS) : new Uint32Array(0);
  offset += ixUpN * GPU_IXUP_ROW_WORDS * 4;
  const spriteIxTexUpdates = ixUpN > 0 ? new Uint32Array(sab, offset, ixUpN * GPU_IXUP_TEX_WORDS) : new Uint32Array(0);
  offset += ixUpN * GPU_IXUP_TEX_WORDS * 4;
  return {
    header,
    spritePose: spritePose.view,
    spriteSlots: spriteSlots.view,
    glow: glow.view,
    glowU32: glow.u32,
    spriteGbuf,
    spriteIxUpdates,
    spriteIxTexUpdates,
    caps: c,
    byteLength: offset - start,
  };
}

export function clearGpuQueueHeader(header) {
  if (!header) return;
  header[GPU_HDR_SPRITE] = 0;
  header[GPU_HDR_GLOW] = 0;
  header[GPU_HDR_FLAGS] = 0;
  header[GPU_HDR_VERSION] = GPU_QUEUE_VERSION;
  header[GPU_HDR_STATIC_GEN] = 0;
  header[GPU_HDR_INDEXED_ROWS] = 0;
  header[GPU_HDR_SLOTS_GEN] = 0;
  header[GPU_HDR_IXUP] = -1;
  header[GPU_HDR_IXUP_TEX] = 0;
  header[GPU_HDR_IXUP_GEN_A] = 0;
  header[GPU_HDR_IXUP_ROWS_A] = 0;
  header[GPU_HDR_IXUP_GEN_B] = 0;
  header[GPU_HDR_IXUP_ROWS_B] = 0;
}

export function writeGpuQueueHeader(header, counts, flags) {
  if (!header) return;
  header[GPU_HDR_SPRITE] = counts.sprite | 0;
  header[GPU_HDR_GLOW] = counts.glow | 0;
  header[GPU_HDR_FLAGS] = flags | 0;
  header[GPU_HDR_VERSION] = GPU_QUEUE_VERSION;
  header[GPU_HDR_STATIC_GEN] = counts.staticGen | 0;
  header[GPU_HDR_INDEXED_ROWS] = counts.indexedRows | 0;
  header[GPU_HDR_SLOTS_GEN] = counts.slotsGen | 0;
  // E-514: the indexed statics' lists (none unless the frame wrote them).
  const ixUp = counts.ixUpdates;
  header[GPU_HDR_IXUP] = typeof ixUp === 'number' ? ixUp | 0 : -1;
  header[GPU_HDR_IXUP_TEX] = counts.ixTexUpdates | 0;
  header[GPU_HDR_IXUP_GEN_A] = counts.ixGenA | 0;
  header[GPU_HDR_IXUP_ROWS_A] = counts.ixRowsA | 0;
  header[GPU_HDR_IXUP_GEN_B] = counts.ixGenB | 0;
  header[GPU_HDR_IXUP_ROWS_B] = counts.ixRowsB | 0;
}

/**
 * A pack call's setup from its queue and options: the camera terms, the type filters, the depth denominator and the rows
 * to scan, into `out` (a context declared with every field). Pre-render's packs and InstancedSpriteBatch._beginUpload use
 * it (N-303 CR-18). Null when there is nothing to pack.
 */
export function makePackContext(q, opts, capacity, out) {
  const o = opts || {};
  const count = q && q.count != null ? q.count | 0 : 0;
  const indices = o.indices;
  const indexCount = o.indexCount | 0;
  const useIndices = indices != null;
  if ((!useIndices && count <= 0) || (useIndices && indexCount <= 0)) return null;
  const includeType = o.includeType == null ? -1 : o.includeType | 0;
  const hasInclude = includeType >= 0;
  if (!useIndices && hasInclude && !o.type) return null;
  const space = o.space | 0;
  const zoom = o.zoom ?? 1;
  const cameraX = o.cameraX ?? 0;
  const cameraY = o.cameraY ?? 0;
  const resolution = o.resolution ?? 1;
  const useScreen = space === GPU_SPACE_SCREEN;
  const screenScale = zoom * resolution;
  const typeArr = o.type || null;
  const exclude0 = o.excludeType0 == null ? -1 : o.excludeType0 | 0;
  const exclude1 = o.excludeType1 == null ? -1 : o.excludeType1 | 0;
  const hasExclude = exclude0 >= 0 || exclude1 >= 0;
  const filterTypes = !useIndices && typeArr && (hasInclude || hasExclude);
  const ctx = out || {};
  ctx.o = o;
  ctx.indices = indices;
  ctx.useIndices = useIndices;
  ctx.useScreen = useScreen;
  ctx.cameraX = cameraX;
  ctx.cameraY = cameraY;
  ctx.screenScale = screenScale;
  const rot = o.cameraRot || 0;
  ctx.cameraRot = rot;
  if (rot && useScreen) {
    const z = zoom || 1;
    const canvasW = o.canvasW || 0;
    const canvasH = o.canvasH || 0;
    const res = resolution || 1;
    ctx.camC = Math.cos(rot);
    ctx.camS = Math.sin(rot);
    ctx.focusX = cameraX + canvasW / (2 * z);
    ctx.focusY = cameraY + canvasH / (2 * z);
    ctx.halfW = canvasW * 0.5 * res;
    ctx.halfH = canvasH * 0.5 * res;
  } else {
    ctx.camC = 1;
    ctx.camS = 0;
    ctx.focusX = 0;
    ctx.focusY = 0;
    ctx.halfW = 0;
    ctx.halfH = 0;
  }
  ctx.typeArr = typeArr;
  ctx.includeType = includeType;
  ctx.exclude0 = exclude0;
  ctx.exclude1 = exclude1;
  ctx.hasInclude = hasInclude;
  ctx.hasExclude = hasExclude;
  ctx.filterTypes = filterTypes;
  ctx.depthDenom = (o.depthDenom || capacity) + 1;
  ctx.scanCount = useIndices
    ? indexCount
    : count > capacity && !filterTypes
      ? capacity
      : count;
  return ctx;
}

// E-271: per index array, how many leading rows already hold 0, 1, 2, … from fillIdentity, unchanged since: only
// fillQueueIndices writes these lists (the painter's kernel reads its slot list), and its filtered fills forget the
// count. The painter scenes' pre-render spent 125 to 145 ms of the window rewriting the same identity every frame.
const _identityRows = new WeakMap();

function fillIdentity(outIdx, limit) {
  const held = _identityRows.get(outIdx) | 0;
  for (let i = held; i < limit; i++) outIdx[i] = i;
  if (limit > held) _identityRows.set(outIdx, limit);
  return limit;
}

/** The filtered fills forget the identity after their loop, as splitGlowQueueIndices does (why: there). */
export function fillQueueIndices(typeArr, count, includeType, excludeType, outIdx) {
  const cap = outIdx.length;
  const inc = includeType | 0;
  const exc = excludeType | 0;
  const hasInc = inc >= 0;
  const hasExc = exc >= 0;
  const nSrc = count | 0;
  const limit = nSrc < cap ? nSrc : cap;
  let n = 0;

  if (!hasInc && !hasExc) return fillIdentity(outIdx, limit);

  if (hasInc && !hasExc) {
    if (!typeArr) {
      if (inc === 0) return fillIdentity(outIdx, limit);
      return 0;
    }
    for (let i = 0; i < limit; i++) {
      if (typeArr[i] === inc) outIdx[n++] = i;
    }
    _identityRows.delete(outIdx);
    return n;
  }

  if (!hasInc && hasExc) {
    if (!typeArr) {
      if (exc !== 0) return fillIdentity(outIdx, limit);
      return 0;
    }
    for (let i = 0; i < limit; i++) {
      if (typeArr[i] !== exc) outIdx[n++] = i;
    }
    _identityRows.delete(outIdx);
    return n;
  }

  if (!typeArr) {
    if (inc === 0 && exc !== 0) return fillIdentity(outIdx, limit);
    return 0;
  }
  for (let i = 0; i < limit; i++) {
    const t = typeArr[i];
    if (t === inc && t !== exc) outIdx[n++] = i;
  }
  _identityRows.delete(outIdx);
  return n;
}

/** The light glows' row type in the render queue (the glow split's filter). */
const GLOW_ROW_TYPE = 3;

/**
 * E-456: the glow split in one pass over the queue. Writes the entity list (every row but the light glows) and the glow
 * list (the glows), their counts in out[0] and out[1]: the lists two filtered fillQueueIndices calls write, in one read
 * of every row a frame instead of two.
 */
export function splitGlowQueueIndices(typeArr, count, idxE, idxG, out) {
  // Lists of different lengths cap the two filters differently: the two passes keep that exact.
  if (!typeArr || !idxG || idxG.length !== idxE.length) return splitGlowTwoPasses(typeArr, count, idxE, idxG, out);
  const cap = idxE.length;
  const nSrc = count | 0;
  const limit = nSrc < cap ? nSrc : cap;
  let ne = 0;
  let ng = 0;
  for (let i = 0; i < limit; i++) {
    if (typeArr[i] === GLOW_ROW_TYPE) {
      idxG[ng++] = i;
    } else {
      idxE[ne++] = i;
    }
  }
  // After the loop, not before: a builtin call between the list's first use and the loop made TurboFan re-check its
  // map and decode its data pointer at every store (E-456's d8 read).
  _identityRows.delete(idxE);
  _identityRows.delete(idxG);
  out[0] = ne;
  out[1] = ng;
  return ne;
}

/** The glow split with two filtered fills, for lists of different lengths. */
function splitGlowTwoPasses(typeArr, count, idxE, idxG, out) {
  const ne = fillQueueIndices(typeArr, count, -1, GLOW_ROW_TYPE, idxE);
  const ng = idxG ? fillQueueIndices(typeArr, count, GLOW_ROW_TYPE, -1, idxG) : 0;
  out[0] = ne;
  out[1] = ng;
  return ne;
}
