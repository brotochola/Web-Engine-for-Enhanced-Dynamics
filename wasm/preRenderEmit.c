/* Pre-render's emit (E-76 W4a, E-112): the full emit of PreRenderWorker.emitSpriteQueue
   (src/workers/preRenderWorker.js) for sprite rows (type 0) and decoration rows (type 2), poses taken from
   the collector's stash, on a frame the persist check missed. Every column is a byte offset into the
   render-queue memory (src/workers/preRenderEmitClient.js writes the table); 0 marks a column the worker
   does not have. Arithmetic as the JS does it: the sort key in double, the animation clock in float as
   src/util/animationClock.js counts it (DX-GPUANIM), each value stored as the typed array would store it. W4d: bullet and trail rows (types 4 and 5) too, when
   BulletComponent is in the memory; glow rows (type 3) when LightEmitter is; particle rows (type 1) when
   ParticleComponent is (the particle memory, a region of this one); LiquidFun rows (type 7) when its render buffer
   is. Rows of other types (bullets, glows or particles whose component is elsewhere) are listed with the queue row
   they go to and left for the JS to write; a frame with a LiquidFun row whose buffer is elsewhere is declined
   (0xffffffff) before anything is written. Missing animations come back as a list too: the warnings stay JS.
   (DX-GPUANIM phase 2: a play-once end is the logic side's to hear, from the sprite's clock.)
   W27, DX-GPUANIM phase 6: a piece root (type 6, AdobeAnimComponent or LpcAnimComponent) is one row the GPU expands
   into its layers (adobe_root), read with the asset directory the JS copies the registry's assets into (AdobeAsset),
   or no row (held back); rows after a held one move up. Without those tables the frame is declined; a root whose
   asset they do not hold (no room, malformed: the client says so) draws nothing. DX-ONEPATH: nothing here expands a
   root on the CPU any more.
   W4c: the persist path of the entity queue, from the same table. persist_frame is _type0PersistHit (with
   _repairPersistFrame) and _writeType0PosesOnly (with _writeQueueShadow and _advancePersistFrame) in one
   walk (E-116), persist_remember is _rememberType0Set; the rows a queue buffer last held are the P_
   columns, the slots of that buffer. persist_take_dirty takes the sprites' renderDirty before a full emit (N-408). */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

#include "idRuns.h"

/* No frame: a texture id is under the atlas's frames (frameIds.js ATLAS_FRAME_IDS_MAX), and 2^24 - 1 stays exact as the
   float the keyed statics send it as (gpuPack.c record_words), so a shader's table lookup leaves it out. */
#define INVALID_TEXTURE 0xffffffu
#define DECLINED 0xffffffffu
#define TILE_MODE_LOCAL 2u

enum {
  C_TYPE, C_INDEX, C_Y, C_STASH_X, C_STASH_Y, C_STASH_RC, C_STASH_RS,
  S_SCALE_X, S_SCALE_Y, S_ALPHA, S_TINT, S_ANCHOR_X, S_ANCHOR_Y, S_INHERIT, S_ROT_C, S_ROT_S,
  S_REPEAT_X, S_REPEAT_Y, S_TILE_MODE, S_TILE_OFF_U, S_TILE_OFF_V, S_HALF_W, S_HALF_H,
  S_SHEET, S_ANIM, S_ANIMATED, S_RATE, S_LOOP, S_Z,
  SC_ACTIVE, SC_H, SC_OFF_X, SC_OFF_Y,
  D_SCALE_X, D_SCALE_Y, D_ALPHA, D_TINT, D_TEXTURE, D_ANCHOR_X, D_ANCHOR_Y,
  A_FRAME, A_LAST_TEX,
  T_SHEET_SPANS, T_SHEETS, T_FRAME_COUNT, T_FRAME_START, T_ANIMS, T_FRAME_W, T_FRAME_H, T_FRAMES,
  Q_X, Q_Y, Q_SCALE_X, Q_SCALE_Y, Q_ROT_C, Q_ROT_S, Q_ALPHA, Q_TINT, Q_TEXTURE, Q_ANCHOR_X, Q_ANCHOR_Y,
  Q_TYPE, Q_SORT_KEY, Q_REPEAT_X, Q_REPEAT_Y, Q_TILE_MODE, Q_TILE_OFF_U, Q_TILE_OFF_V, Q_TILE_MUL_X,
  Q_TILE_MUL_Y, Q_SHADOW_H, Q_SHADOW_OFF_X, Q_SHADOW_OFF_Y,
  R_WARNS, R_FOREIGN, R_COUNTS,
  /* W4c: the sprites' dirty flags, the rows of the queue buffer being written as it last held them
     (type, entity, frame, animation state) and the length of the frame column (a value, not an offset). */
  S_DIRTY, P_TYPE, P_ENTITY, P_FRAME, P_ANIM, A_ENTITIES,
  /* W27: AdobeAnimComponent's columns (DX-GPUANIM: its clock's start and rate); the asset directory (0: no Adobe
     tables this frame, so a frame with a root is declined) and its records (a value). */
  AA_ACTIVE, AA_START, AA_RATE, AA_LOOP, AA_ASSET, AA_CLIP,
  AA_SCALE_X, AA_SCALE_Y, AA_ANCHOR_X, AA_ANCHOR_Y, AA_ROT_C, AA_ROT_S, AA_ALPHA, AA_TINT,
  AD_DIR, AD_ASSETS,
  /* W4d: BulletComponent's columns (B_ACTIVE 0: not in the memory, so bullet and trail rows are listed for
     the JS) and the trail's texture (a value: _resolveBuiltinTextureId('_bulletTrail')). */
  B_ACTIVE, B_X, B_Y, B_START_X, B_START_Y, B_OFFSET_Y, B_SCALE, B_ALPHA, B_TINT, B_TEXTURE,
  B_SPRITE_ROT_C, B_SPRITE_ROT_S, B_ROT_C, B_ROT_S, B_TRAIL_W, B_ANCHOR_X, B_ANCHOR_Y, B_TRAIL_TEX,
  /* The glow rows (type 3): LightEmitter's columns (L_COLOR 0: not in the memory, so they are listed for the JS),
     the light entity's Transform x and y, and the halo's texture (a value: _resolveBuiltinTextureId('_lightHalo'),
     E-498's compact glow, every halo's since E-547).
     DX-LIGHTAPI: brightness, radius, glowOffsetY and glow, in the slots intensity, its root, the glow's height and
     hasGlowSprite had (append, don't move). */
  L_COLOR, L_BRIGHTNESS, L_RADIUS, L_GLOW_OFFSET, L_GLOW, T_X, T_Y, L_GLOW_TEX,
  /* The particle rows (type 1): ParticleComponent's columns (PC_X 0: not in the memory, so they are listed for the
     JS; PC_FLAT and PC_VIEW may be 0), the default texture (a value: _resolveBuiltinTextureId('_whiteCircle')) and
     the emit's doubles (E_PARAMS: zenithalMaxHeight, zenithalScaleFactor, zenithalAlphaFade). */
  PC_X, PC_Y, PC_Z, PC_SCALE_X, PC_SCALE_Y, PC_FLIP_X, PC_FLIP_Y, PC_ROT_C, PC_ROT_S, PC_ALPHA, PC_TINT,
  PC_TEXTURE, PC_FLAT, PC_VIEW, PC_WHITE_TEX, E_PARAMS,
  /* The LiquidFun rows (type 7): the render buffer's columns (LF_X 0: not in the memory, so a frame with one is
     declined; x, y and alpha may be views of LiquidFun's heap in Box2D's memory; LF_BASE_ALPHA may be 0),
     pre-render's previous positions and how many of them to interpolate from (a value, 0 without interpolation;
     E_PARAMS[3] is the pose alpha). Their default texture is PC_WHITE_TEX. */
  LF_X, LF_Y, LF_SCALE_X, LF_SCALE_Y, LF_ALPHA, LF_BASE_ALPHA, LF_ROT_C, LF_ROT_S, LF_TINT, LF_TEXTURE,
  LF_PREV_X, LF_PREV_Y, LF_PREV_COUNT,
  /* E-177: the queue's key column (0: a queue without one, or one whose frames are not keyed): a sprite row's entity,
     KEY_CHANGED or-ed in when its statics changed since the emit before (E-189: with KEY_TEX_ONLY too when its texture
     alone did); a keyed decoration's, LiquidFun particle's (E-188, E-194) or particle's (E-492) its own; KEY_NONE for
     every other row. */
  Q_KEY,
  /* E-177: SpriteRenderer.keyedDirty (set by whatever changes a sprite's statics; the emit clears it as it flags them).
     E-189: bit 1 (KEYED_DIRTY_STATICS, what the setters write) any static, bit 2 (KEYED_DIRTY_TEXTURE, the persist
     path's clock and repairs) the texture alone. */
  S_KEYED_DIRTY,
  /* E-188: the keyed decorations' records (DECO_KEYED_WORDS u32 a decoration slot: the statics it last emitted, then the
     epoch it emitted them in; 0: decoration rows keyless), the key of decoration slot 0 (a value: the scene's entities)
     and the records' epoch (a value, from 1: pre-render moves it when Pixi asks for every statics again, which makes
     every record stale). */
  D_KEYED, D_KEY_BASE, D_KEY_EPOCH,
  /* DX-LIGHTOFFSET: the glow rows' light offset (local px) and the light entity's facing that turns it. */
  L_OFFSET_X, L_OFFSET_Y, T_ROT_C, T_ROT_S,
  /* DX-FACES: a decoration's normal and height (0: a scene without faces), written to its row's tile offsets. */
  D_FACE_OCT, D_FACE_Z,
  /* E-194: the keyed LiquidFun particles' records (DECO_KEYED_WORDS u32 a particle index, under D_KEY_EPOCH; 0: LiquidFun
     rows keyless), the key of particle 0 (a value: past the keyed decorations) and how many records (a value). */
  LF_KEYED, LF_KEY_BASE, LF_KEYED_COUNT,
  /* E-194 step 2: the compare epoch each particle's record was last checked at (u32 an index; 0: every record read)
     and the current one (a value, from 1): no static can have changed since a record checked at it. */
  LF_CHECKED, LF_CMP_EPOCH,
  /* E-312, keyed frames v2: a keyed row's KEY_CHANGED says its statics changed in a queue frame after K_SINCE, the
     frame Pixi last drew keyed (a value; 0: none yet, every keyed row marked), so a queue frame Pixi skips loses no
     change. K_CHANGE: K_CHANGE_WORDS u32 an entity, the queue frame its statics last changed, the one its texture last
     did and (N-238) the last one it was emitted in; D_CHANGE and LF_CHANGE: CHANGE_WORDS u32 a keyed decoration slot and
     LiquidFun particle, the frame its record last changed and the last one it was emitted in (0 for each: the old
     marks, this frame's changes only). K_FRAME: the queue frame being written (a value). N-238: a key missing from the
     queue frame before (it entered the view; the emitted frames start at 0, never) counts as changed in this one: a
     mark it took in a frame Pixi never drew keyed, while it was out of view in the one Pixi then drew keyed, would
     otherwise be lost, its statics never sent. */
  K_CHANGE, D_CHANGE, LF_CHANGE, K_FRAME, K_SINCE,
  /* E-312 step 2: 1 when nothing reads an unmarked keyed sprite row's statics this frame (a value): the emit leaves its
     tint and anchor unwritten (Pixi's statics texture holds them by key). Its alpha and scale it writes every frame: the
     per-row passes read them (sprite_row). */
  K_SKIP,
  /* DX-GLOWRADIUS: the glow rows' halo radius (LightEmitter.glowRadius, px; 0: 0.85 of the light's radius). */
  L_GLOW_RADIUS,
  /* N-450: DecorationComponent.depthFootDy, how far below its drawn y each decoration's painter foot is this frame (the
     collect writes it), for the depth foot codes of the rows that are no face (0: none, the camera draws no pixel
     depth). */
  D_DEPTH_FOOT,
  /* E-492: the key of particle slot 0 (a value: past the keyed LiquidFun particles) and how many particle slots are keyed
     (a value; 0: particle rows keyless). A keyed particle row is always marked: Pixi's keyed pack sends its statics only
     where they differ from what its texture holds for the key (gpuPack.c's held words), so a particle that holds still
     sends nothing however the draw order moves it. */
  P_KEY_BASE, P_KEYED_COUNT,
  /* DX-GPUANIM: the sprites' clock starts (SpriteRenderer.animationStart; S_RATE above is animationRate) and the frame's
     clock time (a value). */
  S_START, CLOCK_NOW,
  /* DX-GPUANIM phase 4: the keyed queue's animation records (0 in every other queue): a sprite whose frame the GPU picks
     carries its clock there instead of its frame (Q_ANIM_START: start | loop << 30; Q_ANIM_WORD: ANIM_RECORD | clip << 16
     | rate as an f16; 0 for a row that shows its texture). */
  Q_ANIM_START, Q_ANIM_WORD,
  /* DX-GPUANIM phase 5: LpcAnimComponent's columns, in AA_ACTIVE..AA_TINT's order (0 without the component). */
  LP_ACTIVE, LP_START, LP_RATE, LP_LOOP, LP_ASSET, LP_CLIP,
  LP_SCALE_X, LP_SCALE_Y, LP_ANCHOR_X, LP_ANCHOR_Y, LP_ROT_C, LP_ROT_S, LP_ALPHA, LP_TINT,
  /* DX-GPUANIM phase 6: the keyed queue's instance counts (0 unless the GPU expands piece roots), SpriteRenderer.active
     and the roots' last emitted records. DX-ONEPATH: without Q_PIECES a root has no row (held back: Pixi's by-row batch
     has not yet said its clip table holds the piece clips, or its shadow maps that they draw keyed caster rows, both
     told at load before the first frame); the emit never expands one into its layers. */
  Q_PIECES, S_ACTIVE, ROOT_KEYED,
  /* DX-ONEPATH decision 2: the sheet map (global_anim). */
  T_SHEET_MAP,
  /* DX-WORLD3D: the collector's z column (beside C_STASH_X..RS) and the queue's: each row's height above the floor, its
     entity's (an attached decoration's owner's), 0 for every row with no height. */
  C_STASH_Z, Q_Z,
  /* DX-WORLD3D 1d: Transform.z, a glow's entity's height (its halo drawn that much higher, as its light is). */
  T_Z,
  /* N-505: DecorationComponent.owner, whose id a keyed decoration's statics carry as its G-buffer word (0: no G-buffer). */
  D_OWNER,
  SLOT_COUNT
};

/* E-177: the key of a row whose statics have no entity to stay with (rewritten every frame), and the bit of a sprite's key
   whose statics changed since the emit before (entities stay under 2^31 - 1, so a sprite's key never reads KEY_NONE). */
#define KEY_NONE 0xffffffffu
#define KEY_CHANGED 0x80000000u
/* E-189: with KEY_CHANGED, the texture alone changed (an animation's frame): the renderer's copy needs that word only.
   Entities and decoration keys stay under 2^30. */
#define KEY_TEX_ONLY 0x40000000u
#define KEYED_DIRTY_STATICS 1u
#define KEYED_DIRTY_TEXTURE 2u
/* N-459: a persist frame took this sprite's statics mark and sent the statics its queue row held; the setter may have
   come after the walk read its renderDirty, so the next full emit, which writes the new ones, marks it again. */
#define KEYED_DIRTY_LATE 4u
/* E-188: a keyed decoration's record: scaleX, scaleY, alpha, tint, texture, anchorX, anchorY as the row got them, and the
   epoch of that emit. */
#define DECO_KEYED_WORDS 8u
/* E-312, N-238: an entity's change words (K_CHANGE: statics frame, texture frame, last emitted frame), and a keyed
   decoration slot's or LiquidFun particle's (D_CHANGE, LF_CHANGE: record frame, last emitted frame). */
#define K_CHANGE_WORDS 3u
#define CHANGE_WORDS 2u

/* emitSpriteQueue's loop-invariant switches. */
#define F_SORT_KEY 1u    /* rqSortKey && source.hasOrder */
#define F_Y_SORT 2u      /* source.ySort */
#define F_TILES_DIRTY 4u /* a repeating sprite wrote this queue's tile columns before */
#define F_BOUNDS 8u      /* frameWidth, frameHeight, boundsHalfW and boundsHalfH all exist */
/* persist_frame (E-117): the scene has no ShadowCaster, so a sprite row's shadow terms are the zeros the
   full emit wrote when this buffer last held the row, and the walk leaves them. */
#define F_NO_CASTERS 16u
/* A persist frame (W4c): persist_frame wrote the sprite rows, so emit_rows writes every other row, in its own loop
   (the full emit's sprite loop carries no test of it). A frame with an Adobe root never gets here (persist_frame
   misses on one); it is declined. */
#define F_OTHERS_ONLY 128u
/* E-557, persist_frame of a keyed queue: every sprite the walked rows hold was in the queue frame before (both buffers hold
   the same sprites and that frame was a persist one), so the walk reads no K_CHANGE. */
#define F_SEEN 256u
/* E-557: this buffer's keys hold marks, or a change Pixi may not have drawn: the keys are written whatever the walk finds. */
#define F_MARKS 512u

/* Warning kinds, for the JS to replay with its own keys. */
#define WARN_NO_ANIM 0u    /* sprite: no global animation for (sheet, state), sheet set */
#define WARN_NO_START 1u   /* sprite: the global animation has no first frame */
#define WARN_DECO_START 2u /* decoration: its animation has no first frame */
#define WARN_BULLET_START 3u /* bullet: its animation has no first frame */
#define WARN_PARTICLE_START 4u /* particle: its animation has no first frame */
#define WARN_LF_START 5u /* LiquidFun particle: its animation has no first frame */

/* CAMERA_TYPES.ZENITHAL (src/util/configDefaults.js), a particle's viewMode. */
#define CAMERA_ZENITHAL 1u

/* lightGlowScale (src/util/utils.js): LIGHT_GLOW_RADIUS_SCALE, LIGHT_GRADIENT_TEXTURE_RADIUS. */
#define GLOW_RADIUS_SCALE ((300.0 * 4.0) / __builtin_sqrt(20000.0))
/* E-498, E-547: LIGHT_GLOW_COMPACT_SPAN (src/util/utils.js), the share of the gradient's curve the compact glow holds. */
#define GLOW_COMPACT_SPAN 0.16
#define GRADIENT_RADIUS 100.0

/* W27: an asset directory record (preRenderEmitClient.js writeEmitAdobeAssets): what adobe_root reads of a piece asset.
   Each array is a byte offset with its length (an index past it reads as the JS reads undefined there). DX-ONEPATH: the
   clip bounds, frame lists and piece arrays the CPU expansion read are not copied (Pixi's clip table holds the pieces). */
#define ASSET_NONE 0u /* no asset at this id, or one the tables could not take: its roots draw nothing */
#define ASSET_IN 1u   /* in the tables */
typedef struct {
  uint32_t kind;
  uint32_t clipCountLen, clipCount;   /* clipFrameCount, u16 */
  uint32_t clipRateLen, clipRate;     /* clipFrameRate, f32 */
  /* DX-GPUANIM phase 5: a .lpc asset's clip timing rows (CLIP_TIMING_WORDS a clip: LUT base, q | loop, duration, loop
     start, ground x and y as f32) and its LUT (u16, a slot's frame within its clip); 0 lengths for an Adobe asset. */
  uint32_t timingLen, timing, lutLen, lut;
  /* DX-GPUANIM phase 6: the asset's first global piece clip (pieceClipTable.js pieceClipBases) and its clips' most
     layers (u16, pieceClipMaxLayers). */
  uint32_t pieceBase;
  uint32_t maxLayersLen, maxLayers;
} AdobeAsset;
_Static_assert(sizeof(AdobeAsset) == 48, "EMIT_ADOBE_ASSET_BYTES");
/* animationClips.js CLIP_TIMING_WORDS: a clip's timing row. */
#define CLIP_TIMING_WORDS 6u

#define PTR(T, c) ((T *)(uintptr_t)t[c])
#define AT(T, byte) ((const T *)(uintptr_t)(byte))

/* `v || 0` on a number: 0, -0 and NaN become 0. */
INLINE float or0(float v) { return (v == 0.0f || v != v) ? 0.0f : v; }
INLINE double fabs_d(double v) { return __builtin_fabs(v); }
/* Math.min(1, v) and Math.max(0, v): NaN stays a NaN (V8's own NaN has the CPU's sign, so the parity tests take any NaN
   as a NaN), and Math.max(0, -0) is +0. */
INLINE double js_min1(double v) { return v != v ? v : v < 1.0 ? v : 1.0; }
INLINE double js_max0(double v) { return v != v ? v : v > 0.0 ? v : 0.0; }

/* The global animation of (sheet, state), or -1: proxyToGlobalAnim?.[sheet]?.[state]. DX-ONEPATH decision 2 (the owner's
   of 2026-12-06): both ids are u16 and the table is a sheet's: span[2 * sheet] its first entry in the sheet map,
   span[2 * sheet + 1] its states (wasmMemoryMap.js emitTextureTablesLayout). */
INLINE int32_t global_anim(const uint32_t *span, const int32_t *map, uint32_t nSheets, uint32_t sheet, uint32_t anim) {
  if (sheet >= nSheets) return -1;
  const uint32_t *s = span + 2u * sheet;
  return anim < s[1] ? map[s[0] + anim] : -1;
}

/* DX-GPUANIM (docs/internal/GPU_ANIMATION_PLAN.md): every sprite animation's frame comes from a clock, as
   src/util/animationClock.js counts it, float for float. A sprite plays from its anchor: SpriteRenderer.animationStart
   (the sim ms its animation started, 30 bits; its frozen frames when the rate is 0) and animationRate (frames a ms, an
   f16 as the GPU record will hold it). Its frame is the frames run since the start, wrapped when it loops, held on its
   last when it plays once. Nothing advances per frame, and the emit only reads the anchor: the logic side's setters keep
   it (a new animation restarts it, a rate change of 1/64 or more re-anchors it where it is). Keeping the anchor here
   instead cost the emit 9 to 14 % on Predator's mix, even on frames whose anchors all stood. */
#define CLOCK_MASK 0x3fffffffu
#define CLOCK_UNITS_MAX 1073741824.0f
/* A start up to this many ms ahead of the frame's clock has run nothing (animationClock.js CLOCK_AHEAD_MS). */
#define CLOCK_AHEAD_MS 0x10000u

/* The frames an anchor has run at `now`; its frozen frames at rate 0 (or a rate written by hand that is no positive
   number) (animationClock.js clockUnits). */
INLINE uint32_t clock_units(uint32_t now, uint32_t start, float rate) {
  if (!(rate > 0.0f)) return start;
  const uint32_t ran = (now - start) & CLOCK_MASK;
  const float u = (float)(ran > CLOCK_MASK - CLOCK_AHEAD_MS ? 0u : ran) * rate;
  return u < CLOCK_UNITS_MAX ? (uint32_t)u : (uint32_t)CLOCK_UNITS_MAX;
}

/* The frame of an animation of `fc` frames whose clock has run `units` (animationClock.js clockFrame): wrapped when it
   loops, held on its last frame when it plays once. Its end is the logic side's to hear (DX-GPUANIM phase 2: the logic
   worker that ticks a sprite compares its clock with its frame count). */
INLINE uint32_t sprite_frame(uint32_t units, int loop, uint32_t fc) {
  /* An i32.rem_u: through a double division and back (exact here) the emit was 16 % slower in Chrome. */
  if (loop) return units % fc;
  return units < fc ? units : fc - 1u;
}

/* DX-GPUANIM phase 4: a keyed sprite's animation record, the statics' words 4 and 6 (src/render/animRecord.js): the GPU
   picks its frame from it, at the queue frame's clock, with the clip table's first frame and frame count of clip `g`
   (a global animation). ANIM_RECORD marks word 6 as a record (a texture word is a positive float: its sign bit is free);
   a clip past ANIM_CLIP_MAX keeps its texture. */
#define ANIM_RECORD 0x80000000u
#define ANIM_LOOP 0x40000000u
#define ANIM_CLIP_MAX 0x7fffu

/* The f16 bits of a rate the setters rounded to an f16 (animationClock.js toHalf; exact for those), 0 for no positive
   number; a subnormal half truncated. */
INLINE uint32_t half_bits(float v) {
  if (!(v > 0.0f)) return 0u;
  uint32_t x;
  __builtin_memcpy(&x, &v, 4);
  const int32_t ex = (int32_t)((x >> 23) & 0xffu) - 127 + 15;
  const uint32_t m = x & 0x7fffffu;
  if (ex >= 31) return 0x7bffu;
  if (ex <= 0) return ex < -10 ? 0u : (m | 0x800000u) >> (uint32_t)(14 - ex);
  return ((uint32_t)ex << 10) | (m >> 13);
}

/* Word 4: the start (its frozen frames at rate 0, held under 2^30) and the loop bit. */
INLINE uint32_t anim_start_word(uint32_t start, int loop) {
  return (start < CLOCK_MASK ? start : CLOCK_MASK) | (loop ? ANIM_LOOP : 0u);
}

/* Everything emit_rows reads, loaded from the table once (the stores may alias the table as far as the
   compiler knows); the row writers below are inlined into each of its loops. */
/* DX-GPUANIM phase 5: a piece-animation component's columns the root expansion reads (AdobeAnimComponent's, or
   LpcAnimComponent's for a .lpc character: preRenderEmitClient.js EMIT_ADOBE_COLUMNS, EMIT_LPC_COLUMNS); 0 pointers for
   a component the scene does not pool. */
typedef struct {
  const uint8_t *active;
  const uint16_t *asset, *clip;
  const uint32_t *start;
  const float *rate;
  const uint8_t *loop;
  const float *scaleX, *scaleY, *anchorX, *anchorY, *rotC, *rotS, *alpha;
  const uint32_t *tint;
} PieceCols;

/* A piece component's column pointers from the table, from its first slot (AA_ACTIVE or LP_ACTIVE; the rest follow in
   that order). */
INLINE void piece_cols(PieceCols *c, const uint32_t *t, uint32_t first) {
  c->active = (const uint8_t *)(uintptr_t)t[first + 0];
  c->start = (const uint32_t *)(uintptr_t)t[first + 1];
  c->rate = (const float *)(uintptr_t)t[first + 2];
  c->loop = (const uint8_t *)(uintptr_t)t[first + 3];
  c->asset = (const uint16_t *)(uintptr_t)t[first + 4];
  c->clip = (const uint16_t *)(uintptr_t)t[first + 5];
  c->scaleX = (const float *)(uintptr_t)t[first + 6];
  c->scaleY = (const float *)(uintptr_t)t[first + 7];
  c->anchorX = (const float *)(uintptr_t)t[first + 8];
  c->anchorY = (const float *)(uintptr_t)t[first + 9];
  c->rotC = (const float *)(uintptr_t)t[first + 10];
  c->rotS = (const float *)(uintptr_t)t[first + 11];
  c->alpha = (const float *)(uintptr_t)t[first + 12];
  c->tint = (const uint32_t *)(uintptr_t)t[first + 13];
}

typedef struct {
  const uint8_t *cType;
  const int32_t *cIndex;
  const float *cY, *stX, *stY, *stRc, *stRs, *stZ;
  const float *sScaleX, *sScaleY, *sAlpha;
  const uint32_t *sTint;
  const float *sAnchorX, *sAnchorY;
  const uint8_t *sInherit;
  const float *sRotC, *sRotS;
  const uint16_t *sRepeatX, *sRepeatY;
  const uint8_t *sTileMode;
  const uint16_t *sTileOffU, *sTileOffV;
  float *sHalfW, *sHalfH;
  /* DX-ONEPATH decision 2: SpriteRenderer's spritesheetId and animationState are u16. */
  const uint16_t *sSheet, *sAnim;
  const uint8_t *sAnimated;
  const float *sRate;
  const uint8_t *sLoop;
  const int16_t *sZ;
  const uint8_t *scActive;
  const float *scH, *scOx, *scOy;
  const float *dScaleX, *dScaleY, *dAlpha;
  const uint32_t *dTint;
  const uint32_t *dFaceOct, *dFaceZ;
  const float *dDepthFoot;
  const uint32_t *dOwner;
  const uint16_t *dTexture;
  const float *dAnchorX, *dAnchorY;
  uint16_t *aFrame;
  /* DX-GPUANIM: the sprites' clock starts (sRate above: their rates) and the frame's clock time. */
  const uint32_t *sStart;
  uint32_t clockNow;
  /* DX-GPUANIM phase 4: the keyed queue's record columns (0 elsewhere). */
  uint32_t *qAnimStart, *qAnimWord;
  /* DX-GPUANIM phase 6: with qPieces, a piece root is one row (adobe_root) and qPieces holds each row's instances
     (0: a plain row); without it a root has no row. rootKeyed, ROOT_KEYED_WORDS u32 an entity; pieceInstances, the
     roots' instances this emit. */
  uint8_t *qPieces;
  const uint8_t *sActive;
  uint32_t *rootKeyed;
  uint32_t pieceInstances;
  uint32_t *aLastTex;
  const uint32_t *sheetSpan;
  const int32_t *sheetMap;
  uint32_t nSheets;
  const int32_t *frameCount, *frameStart;
  uint32_t nAnims;
  const uint16_t *frameW, *frameH;
  uint32_t nFrames;
  float *qX, *qY, *qScaleX, *qScaleY, *qRotC, *qRotS, *qAlpha, *qZ;
  uint32_t *qTint;
  uint32_t *qTexture;
  float *qAnchorX, *qAnchorY;
  uint8_t *qType;
  float *qSortKey;
  uint16_t *qRepeatX, *qRepeatY;
  uint8_t *qTileMode;
  uint32_t *qTileOffU, *qTileOffV;
  float *qTileMulX, *qTileMulY, *qShadowH, *qShadowOffX, *qShadowOffY;
  uint32_t *qKey;
  uint8_t *sKeyedDirty;
  uint32_t *dKeyed;
  uint32_t dKeyBase, dKeyEpoch;
  uint32_t *lfKeyed;
  uint32_t lfKeyBase, lfKeyedCount;
  /* E-492: the particle slots' keys (P_KEY_BASE, P_KEYED_COUNT). */
  uint32_t pKeyBase, pKeyedCount;
  uint32_t *lfChecked;
  uint32_t lfCmpEpoch;
  /* E-312: the change frames (0 when the scene has none: this frame's changes alone mark a key) and the frames. */
  uint32_t *kChange, *dChange, *lfChange;
  uint32_t kFrame, kSince, kAll, kSkip;
  uint32_t *warns;
  PieceCols aa, lp;
  const AdobeAsset *dir;
  uint32_t nAssets;
  const uint8_t *bActive;
  const float *bX, *bY, *bStartX, *bStartY, *bOffY, *bScale, *bAlpha;
  const uint32_t *bTint;
  const uint16_t *bTexture;
  const float *bSpriteRc, *bSpriteRs, *bRc, *bRs, *bTrailW, *bAnchorX, *bAnchorY;
  uint32_t bTrailTex;
  const uint32_t *lColor;
  const float *lBright, *lRadius, *lGlowOff, *lGlow, *tX, *tY, *lOffX, *lOffY, *tRc, *tRs, *lGlowRadius, *tZ;
  uint32_t lGlowTex;
  const float *pcX, *pcY, *pcZ, *pcScaleX, *pcScaleY;
  const uint8_t *pcFlipX, *pcFlipY;
  const float *pcRotC, *pcRotS, *pcAlpha;
  const uint32_t *pcTint;
  const uint16_t *pcTexture;
  const uint8_t *pcFlat, *pcView;
  uint32_t pcWhiteTex;
  double zMaxHeight, zScale, zFade;
  const float *lfX, *lfY, *lfScaleX, *lfScaleY, *lfAlpha, *lfBase, *lfRotC, *lfRotS;
  const uint32_t *lfTint;
  const uint16_t *lfTexture;
  const float *lfPrevX, *lfPrevY;
  uint32_t lfPrevCount;
  double poseAlpha;
  int sortKey, ySort, tilesDirty, bounds;
  double deltaSeconds, zoomAlpha, band;
  uint32_t nWarns, tiled;
} Emit;

INLINE void load_emit(Emit *e, const uint32_t *t, uint32_t flags, double deltaSeconds, double zoomAlpha, double band) {
  e->cType = PTR(const uint8_t, C_TYPE);
  e->cIndex = PTR(const int32_t, C_INDEX);
  e->cY = PTR(const float, C_Y);
  e->stX = PTR(const float, C_STASH_X);
  e->stY = PTR(const float, C_STASH_Y);
  e->stRc = PTR(const float, C_STASH_RC);
  e->stRs = PTR(const float, C_STASH_RS);
  e->stZ = PTR(const float, C_STASH_Z);
  e->sScaleX = PTR(const float, S_SCALE_X);
  e->sScaleY = PTR(const float, S_SCALE_Y);
  e->sAlpha = PTR(const float, S_ALPHA);
  e->sTint = PTR(const uint32_t, S_TINT);
  e->sAnchorX = PTR(const float, S_ANCHOR_X);
  e->sAnchorY = PTR(const float, S_ANCHOR_Y);
  e->sInherit = PTR(const uint8_t, S_INHERIT);
  e->sRotC = PTR(const float, S_ROT_C);
  e->sRotS = PTR(const float, S_ROT_S);
  e->sRepeatX = PTR(const uint16_t, S_REPEAT_X);
  e->sRepeatY = PTR(const uint16_t, S_REPEAT_Y);
  e->sTileMode = PTR(const uint8_t, S_TILE_MODE);
  e->sTileOffU = PTR(const uint16_t, S_TILE_OFF_U);
  e->sTileOffV = PTR(const uint16_t, S_TILE_OFF_V);
  e->sHalfW = PTR(float, S_HALF_W);
  e->sHalfH = PTR(float, S_HALF_H);
  e->sSheet = PTR(const uint16_t, S_SHEET);
  e->sAnim = PTR(const uint16_t, S_ANIM);
  e->sAnimated = PTR(const uint8_t, S_ANIMATED);
  e->sRate = PTR(const float, S_RATE);
  e->sLoop = PTR(const uint8_t, S_LOOP);
  e->sZ = PTR(const int16_t, S_Z);
  e->scActive = PTR(const uint8_t, SC_ACTIVE);
  e->scH = PTR(const float, SC_H);
  e->scOx = PTR(const float, SC_OFF_X);
  e->scOy = PTR(const float, SC_OFF_Y);
  e->dScaleX = PTR(const float, D_SCALE_X);
  e->dScaleY = PTR(const float, D_SCALE_Y);
  e->dAlpha = PTR(const float, D_ALPHA);
  e->dTint = PTR(const uint32_t, D_TINT);
  e->dFaceOct = PTR(const uint32_t, D_FACE_OCT);
  e->dFaceZ = PTR(const uint32_t, D_FACE_Z);
  e->dDepthFoot = PTR(const float, D_DEPTH_FOOT);
  e->dOwner = PTR(const uint32_t, D_OWNER);
  e->dTexture = PTR(const uint16_t, D_TEXTURE);
  e->dAnchorX = PTR(const float, D_ANCHOR_X);
  e->dAnchorY = PTR(const float, D_ANCHOR_Y);
  e->aFrame = PTR(uint16_t, A_FRAME);
  e->sStart = PTR(const uint32_t, S_START);
  e->clockNow = t[CLOCK_NOW];
  e->qAnimStart = PTR(uint32_t, Q_ANIM_START);
  e->qAnimWord = PTR(uint32_t, Q_ANIM_WORD);
  e->qPieces = PTR(uint8_t, Q_PIECES);
  e->sActive = PTR(uint8_t, S_ACTIVE);
  e->rootKeyed = PTR(uint32_t, ROOT_KEYED);
  e->pieceInstances = 0;
  e->aLastTex = PTR(uint32_t, A_LAST_TEX);
  e->sheetSpan = PTR(const uint32_t, T_SHEET_SPANS);
  e->sheetMap = PTR(const int32_t, T_SHEET_MAP);
  e->nSheets = t[T_SHEETS];
  e->frameCount = PTR(const int32_t, T_FRAME_COUNT);
  e->frameStart = PTR(const int32_t, T_FRAME_START);
  e->nAnims = t[T_ANIMS];
  e->frameW = PTR(const uint16_t, T_FRAME_W);
  e->frameH = PTR(const uint16_t, T_FRAME_H);
  e->nFrames = t[T_FRAMES];
  e->qX = PTR(float, Q_X);
  e->qY = PTR(float, Q_Y);
  e->qScaleX = PTR(float, Q_SCALE_X);
  e->qScaleY = PTR(float, Q_SCALE_Y);
  e->qRotC = PTR(float, Q_ROT_C);
  e->qRotS = PTR(float, Q_ROT_S);
  e->qZ = PTR(float, Q_Z);
  e->qAlpha = PTR(float, Q_ALPHA);
  e->qTint = PTR(uint32_t, Q_TINT);
  e->qTexture = PTR(uint32_t, Q_TEXTURE);
  e->qAnchorX = PTR(float, Q_ANCHOR_X);
  e->qAnchorY = PTR(float, Q_ANCHOR_Y);
  e->qType = PTR(uint8_t, Q_TYPE);
  e->qSortKey = PTR(float, Q_SORT_KEY);
  e->qRepeatX = PTR(uint16_t, Q_REPEAT_X);
  e->qRepeatY = PTR(uint16_t, Q_REPEAT_Y);
  e->qTileMode = PTR(uint8_t, Q_TILE_MODE);
  e->qTileOffU = PTR(uint32_t, Q_TILE_OFF_U);
  e->qTileOffV = PTR(uint32_t, Q_TILE_OFF_V);
  e->qTileMulX = PTR(float, Q_TILE_MUL_X);
  e->qTileMulY = PTR(float, Q_TILE_MUL_Y);
  e->qShadowH = PTR(float, Q_SHADOW_H);
  e->qShadowOffX = PTR(float, Q_SHADOW_OFF_X);
  e->qShadowOffY = PTR(float, Q_SHADOW_OFF_Y);
  e->qKey = PTR(uint32_t, Q_KEY);
  e->sKeyedDirty = PTR(uint8_t, S_KEYED_DIRTY);
  e->dKeyed = PTR(uint32_t, D_KEYED);
  e->dKeyBase = t[D_KEY_BASE];
  e->dKeyEpoch = t[D_KEY_EPOCH];
  e->lfKeyed = PTR(uint32_t, LF_KEYED);
  e->lfKeyBase = t[LF_KEY_BASE];
  e->lfKeyedCount = t[LF_KEYED_COUNT];
  e->pKeyBase = t[P_KEY_BASE];
  e->pKeyedCount = t[P_KEYED_COUNT];
  e->lfChecked = PTR(uint32_t, LF_CHECKED);
  e->lfCmpEpoch = t[LF_CMP_EPOCH];
  e->kChange = PTR(uint32_t, K_CHANGE);
  e->dChange = PTR(uint32_t, D_CHANGE);
  e->lfChange = PTR(uint32_t, LF_CHANGE);
  e->kFrame = t[K_FRAME];
  e->kSince = t[K_SINCE];
  e->kAll = e->kSince == 0;
  if (!e->qKey || !e->qAnimStart || !e->qAnimWord || !e->rootKeyed) e->qPieces = 0;
  e->kSkip = t[K_SKIP];
  e->warns = PTR(uint32_t, R_WARNS);
  piece_cols(&e->aa, t, AA_ACTIVE);
  piece_cols(&e->lp, t, LP_ACTIVE);
  e->dir = PTR(const AdobeAsset, AD_DIR);
  e->nAssets = t[AD_ASSETS];
  e->bActive = PTR(const uint8_t, B_ACTIVE);
  e->bX = PTR(const float, B_X);
  e->bY = PTR(const float, B_Y);
  e->bStartX = PTR(const float, B_START_X);
  e->bStartY = PTR(const float, B_START_Y);
  e->bOffY = PTR(const float, B_OFFSET_Y);
  e->bScale = PTR(const float, B_SCALE);
  e->bAlpha = PTR(const float, B_ALPHA);
  e->bTint = PTR(const uint32_t, B_TINT);
  e->bTexture = PTR(const uint16_t, B_TEXTURE);
  e->bSpriteRc = PTR(const float, B_SPRITE_ROT_C);
  e->bSpriteRs = PTR(const float, B_SPRITE_ROT_S);
  e->bRc = PTR(const float, B_ROT_C);
  e->bRs = PTR(const float, B_ROT_S);
  e->bTrailW = PTR(const float, B_TRAIL_W);
  e->bAnchorX = PTR(const float, B_ANCHOR_X);
  e->bAnchorY = PTR(const float, B_ANCHOR_Y);
  e->bTrailTex = t[B_TRAIL_TEX];
  e->lColor = PTR(const uint32_t, L_COLOR);
  e->lBright = PTR(const float, L_BRIGHTNESS);
  e->lRadius = PTR(const float, L_RADIUS);
  e->lGlowOff = PTR(const float, L_GLOW_OFFSET);
  e->lGlow = PTR(const float, L_GLOW);
  e->lGlowRadius = PTR(const float, L_GLOW_RADIUS);
  e->tX = PTR(const float, T_X);
  e->tY = PTR(const float, T_Y);
  e->lOffX = PTR(const float, L_OFFSET_X);
  e->lOffY = PTR(const float, L_OFFSET_Y);
  e->tRc = PTR(const float, T_ROT_C);
  e->tRs = PTR(const float, T_ROT_S);
  e->tZ = PTR(const float, T_Z);
  e->lGlowTex = t[L_GLOW_TEX];
  e->pcX = PTR(const float, PC_X);
  e->pcY = PTR(const float, PC_Y);
  e->pcZ = PTR(const float, PC_Z);
  e->pcScaleX = PTR(const float, PC_SCALE_X);
  e->pcScaleY = PTR(const float, PC_SCALE_Y);
  e->pcFlipX = PTR(const uint8_t, PC_FLIP_X);
  e->pcFlipY = PTR(const uint8_t, PC_FLIP_Y);
  e->pcRotC = PTR(const float, PC_ROT_C);
  e->pcRotS = PTR(const float, PC_ROT_S);
  e->pcAlpha = PTR(const float, PC_ALPHA);
  e->pcTint = PTR(const uint32_t, PC_TINT);
  e->pcTexture = PTR(const uint16_t, PC_TEXTURE);
  e->pcFlat = PTR(const uint8_t, PC_FLAT);
  e->pcView = PTR(const uint8_t, PC_VIEW);
  e->pcWhiteTex = t[PC_WHITE_TEX];
  {
    const double *params = PTR(const double, E_PARAMS);
    e->zMaxHeight = params ? params[0] : 0.0;
    e->zScale = params ? params[1] : 0.0;
    e->zFade = params ? params[2] : 0.0;
    e->poseAlpha = params ? params[3] : 0.0;
  }
  e->lfX = PTR(const float, LF_X);
  e->lfY = PTR(const float, LF_Y);
  e->lfScaleX = PTR(const float, LF_SCALE_X);
  e->lfScaleY = PTR(const float, LF_SCALE_Y);
  e->lfAlpha = PTR(const float, LF_ALPHA);
  e->lfBase = PTR(const float, LF_BASE_ALPHA);
  e->lfRotC = PTR(const float, LF_ROT_C);
  e->lfRotS = PTR(const float, LF_ROT_S);
  e->lfTint = PTR(const uint32_t, LF_TINT);
  e->lfTexture = PTR(const uint16_t, LF_TEXTURE);
  e->lfPrevX = PTR(const float, LF_PREV_X);
  e->lfPrevY = PTR(const float, LF_PREV_Y);
  e->lfPrevCount = e->lfPrevX && e->lfPrevY ? t[LF_PREV_COUNT] : 0u;
  e->sortKey = (flags & F_SORT_KEY) != 0;
  e->ySort = (flags & F_Y_SORT) != 0;
  e->tilesDirty = (flags & F_TILES_DIRTY) != 0;
  e->bounds = (flags & F_BOUNDS) != 0;
  e->deltaSeconds = deltaSeconds;
  e->zoomAlpha = zoomAlpha;
  e->band = band;
  e->nWarns = 0;
  e->tiled = 0;
}

/* E-330: in the row writers below, `all` (a constant) says the frame passed all_columns: every column they test is
   present, the keyed frames v2 bound, and the sort key written in Y order. HAS(p) is then 1 and the test is gone. */
#define HAS(p) (all || (p) != 0)
#define FLAG(f) (all || (f))

/* _writeQueueShadow: entity idx's shadow terms at row out. */
INLINE void queue_shadow_k(const Emit *e, uint32_t out, int32_t idx, int all) {
  if (!HAS(e->qShadowH)) return;
  const int cast = HAS(e->scActive) && e->scActive[idx];
  e->qShadowH[out] = cast ? (HAS(e->scH) ? or0(e->scH[idx]) : 0.0f) : 0.0f;
  if (HAS(e->qShadowOffX)) e->qShadowOffX[out] = cast ? (HAS(e->scOx) ? or0(e->scOx[idx]) : 0.0f) : 0.0f;
  if (HAS(e->qShadowOffY)) e->qShadowOffY[out] = cast ? (HAS(e->scOy) ? or0(e->scOy[idx]) : 0.0f) : 0.0f;
}

INLINE void queue_shadow(const Emit *e, uint32_t out, int32_t idx) { queue_shadow_k(e, out, idx, 0); }

/* A row that is no tiled sprite, on a queue whose tile columns a repeating sprite wrote (E-102b). */
INLINE void clear_tiles_k(const Emit *e, uint32_t out, int all) {
  if (HAS(e->qRepeatX)) e->qRepeatX[out] = 0;
  if (HAS(e->qRepeatY)) e->qRepeatY[out] = 0;
  if (HAS(e->qTileMode)) e->qTileMode[out] = 0;
  if (HAS(e->qTileOffU)) e->qTileOffU[out] = 0;
  if (HAS(e->qTileOffV)) e->qTileOffV[out] = 0;
  if (HAS(e->qTileMulX)) e->qTileMulX[out] = 0.0f;
  if (HAS(e->qTileMulY)) e->qTileMulY[out] = 0.0f;
}

INLINE void clear_tiles(const Emit *e, uint32_t out) { clear_tiles_k(e, out, 0); }

/* The sort key of a sprite or an Adobe root: orderSortKey(yKey, zIndex | 0, ySort, band). */
INLINE double order_key_k(const Emit *e, uint32_t i, int32_t idx, int all) {
  const double z = HAS(e->sZ) ? (double)e->sZ[idx] : 0.0;
  return FLAG(e->ySort) ? z * e->band + (double)e->cY[i] : z;
}

INLINE double order_key(const Emit *e, uint32_t i, int32_t idx) { return order_key_k(e, i, idx, 0); }

/* E-330: whether the frame's columns and flags let the sprite and decoration rows run their all-present copy. */
INLINE int all_columns(const Emit *e) {
  return e->sortKey && e->ySort && e->qKey && e->kChange && e->aLastTex && e->sKeyedDirty && e->qType && e->sZ
         && e->scActive && e->scH && e->scOx && e->scOy && e->qShadowH && e->qShadowOffX && e->qShadowOffY
         && e->qRepeatX && e->qRepeatY && e->qTileMode && e->qTileOffU && e->qTileOffV && e->qTileMulX && e->qTileMulY;
}

/* DX-GPUANIM phase 4: whether sprite idx, of global animation g and repeat counts rx/ry, carries an animation record on
   a keyed queue with records: an animated sprite of a known clip of more than one frame that does not repeat its
   texture. */
INLINE uint32_t sprite_record(const Emit *e, int32_t g, int32_t idx, uint32_t rx, uint32_t ry) {
  return e->qAnimWord != 0 && (uint32_t)g <= ANIM_CLIP_MAX && (uint32_t)g < e->nAnims && e->sAnimated[idx]
         && e->frameCount[g] > 1 && rx == 0 && ry == 0;
}

/* emitSpriteQueue's sprite branch: collector row i at queue row out. E-320: with `inq` (a constant) the stash is this
   queue's pose columns and out is i (E-98d), so the pose is already in the row: only a rotation of the sprite's own is
   written. */
INLINE void sprite_row(Emit *e, uint32_t i, uint32_t out, int inq, int all) {
  const int32_t idx = e->cIndex[i];
  /* E-177: whether this sprite's statics changed since the emit before: its keyed flag, taken (an atomic exchange, a full
     barrier) before its columns are read, so a change after this sets it again for the next frame; the clock below
     moving its frame; or its texture not the last one this emit wrote for it (frame tables rewritten, an animation or a
     sheet written without a setter), read before the clock writes it. */
  uint32_t changed = 0;
  /* E-189: whether the texture alone changed (the clock, a wrapped frame, the texture the emit before wrote). DX-GPUANIM
     phase 4: texSet, the setters' part of it (a clock restarted or re-anchored), which alone marks a record. */
  uint32_t texMoved = 0;
  uint32_t texSet = 0;
  if (HAS(e->sKeyedDirty) && e->sKeyedDirty[idx]) {
    const uint32_t d = __atomic_exchange_n(&e->sKeyedDirty[idx], (uint8_t)0, __ATOMIC_SEQ_CST);
    changed = (d & (KEYED_DIRTY_STATICS | KEYED_DIRTY_LATE)) != 0;
    texSet = (d & KEYED_DIRTY_TEXTURE) != 0;
    texMoved = texSet;
  }
  /* E-312: the frame this sprite's statics changed in, now; its key is marked for a change after K_SINCE. N-238: the
     frame it enters the view in too (missing from the queue frame before). */
  uint32_t *kc = HAS(e->qKey) && HAS(e->kChange) ? e->kChange + K_CHANGE_WORDS * (uint32_t)idx : 0;
  if (HAS(kc)) {
    const uint32_t seen = kc[2];
    kc[2] = e->kFrame;
    if (changed | (e->kFrame - seen > 1u)) kc[0] = e->kFrame;
  }
  const uint32_t lastTex = HAS(e->qKey) && HAS(e->aLastTex) ? e->aLastTex[idx] : 0;
  if (FLAG(e->sortKey)) e->qSortKey[out] = (float)order_key_k(e, i, idx, all);
  const float x = inq ? 0.0f : e->stX[i];
  const float y = inq ? 0.0f : e->stY[i];
  const int inherit = e->sInherit[idx];
  float rc = 0.0f;
  float rs = 0.0f;
  if (inherit) {
    if (!inq) {
      rc = e->stRc[i];
      rs = e->stRs[i];
    }
  } else {
    rc = e->sRotC[idx];
    rs = e->sRotS[idx];
  }
  queue_shadow_k(e, out, idx, all);
  const uint32_t rx = e->sRepeatX[idx];
  const uint32_t ry = e->sRepeatY[idx];
  /* E-312 step 2: an unmarked keyed row's tint and anchor are read by no one when K_SKIP says so: they stay unwritten.
     The same test marks the key below (a change after K_SINCE, every row while K_SINCE is 0, a repeating sprite). Its
     alpha and scale are written every frame: the GPU queue's per-row passes read them by queue row, which holds another
     entity from one frame to the next (the sun's and the lamps' keyed casters take a frame's mirror from the scale's
     sign: gpuPack.c casters_keyed_scan; the opaque pass takes the opaque rows by alpha and their cover by scale:
     opaque_keyed_rows). Left unwritten they held whatever sprite this buffer last put in that row: a mirrored tree's
     sun shadow came out unmirrored in one buffer and mirrored in the other, every other frame. */
  const int statics = !e->kSkip || !HAS(kc) || changed || e->kAll || kc[0] > e->kSince || rx != 0 || ry != 0;
  e->qAlpha[out] = e->sAlpha[idx];
  if (rx != 0 || ry != 0) {
    e->tiled = 1;
    if (HAS(e->qRepeatX)) e->qRepeatX[out] = (uint16_t)rx;
    if (HAS(e->qRepeatY)) e->qRepeatY[out] = (uint16_t)ry;
    /* writeEntityTileFields */
    const uint32_t mode = e->sTileMode[idx];
    if (HAS(e->qTileMode)) e->qTileMode[out] = (uint8_t)mode;
    if (HAS(e->qTileOffU)) e->qTileOffU[out] = e->sTileOffU[idx];
    if (HAS(e->qTileOffV)) e->qTileOffV[out] = e->sTileOffV[idx];
    double mx = 0.0;
    double my = 0.0;
    if (rx > 0) mx = mode == TILE_MODE_LOCAL ? -((double)e->sHalfW[idx] * 2.0) / (double)rx : 1.0 / (double)rx;
    if (ry > 0) my = mode == TILE_MODE_LOCAL ? -((double)e->sHalfH[idx] * 2.0) / (double)ry : 1.0 / (double)ry;
    if (HAS(e->qTileMulX)) e->qTileMulX[out] = (float)mx;
    if (HAS(e->qTileMulY)) e->qTileMulY[out] = (float)my;
  } else if (e->tilesDirty) {
    if (HAS(e->qRepeatX)) e->qRepeatX[out] = 0;
    if (HAS(e->qRepeatY)) e->qRepeatY[out] = 0;
    /* DX-FACES: a decoration that held this row left its face in the offsets. */
    if (HAS(e->qTileOffU)) e->qTileOffU[out] = 0;
    if (HAS(e->qTileOffV)) e->qTileOffV[out] = 0;
    if (HAS(e->qTileMulX)) e->qTileMulX[out] = 0.0f;
    if (HAS(e->qTileMulY)) e->qTileMulY[out] = 0.0f;
  }
  if (!inq) {
    e->qX[out] = x;
    e->qY[out] = y;
    e->qZ[out] = e->stZ[i];
  }
  if (!inq || !inherit) {
    e->qRotC[out] = rc;
    e->qRotS[out] = rs;
  }
  e->qScaleX[out] = e->sScaleX[idx];
  e->qScaleY[out] = e->sScaleY[idx];
  if (statics) {
    e->qTint[out] = e->sTint[idx];
    e->qAnchorX[out] = e->sAnchorX[idx];
    e->qAnchorY[out] = e->sAnchorY[idx];
  }
  if (HAS(e->qType)) e->qType[out] = 0;

  const uint32_t sheet = e->sSheet[idx];
  const uint32_t anim = e->sAnim[idx];
  const int32_t g = global_anim(e->sheetSpan, e->sheetMap, e->nSheets, sheet, anim);
  uint32_t tex = INVALID_TEXTURE;
  if (g >= 0) {
    const int known = (uint32_t)g < e->nAnims;
    const int32_t fc = known ? e->frameCount[g] : 1;
    if (e->sAnimated[idx] && fc > 1) {
      /* DX-GPUANIM: the frame the clock shows now (clock_units, sprite_frame). */
      const uint32_t units = clock_units(e->clockNow, e->sStart[idx], e->sRate[idx]);
      const uint32_t frame = sprite_frame(units, e->sLoop[idx] == 1, (uint32_t)fc);
      if (frame != e->aFrame[idx]) {
        e->aFrame[idx] = (uint16_t)frame;
        texMoved = 1;
        if (e->bounds) {
          /* Bounds may change (variable frame sizes). */
          const int32_t texId = (known ? e->frameStart[g] : 0) + (int32_t)frame;
          const int inRange = texId >= 0 && (uint32_t)texId < e->nFrames;
          const double w = inRange ? (double)e->frameW[texId] : 0.0;
          const double h = inRange ? (double)e->frameH[texId] : 0.0;
          double ax = fabs_d((double)e->sScaleX[idx]);
          double ay = fabs_d((double)e->sScaleY[idx]);
          if (ax == 0.0 || ax != ax) ax = 1.0;
          if (ay == 0.0 || ay != ay) ay = 1.0;
          e->sHalfW[idx] = (float)((w * ax) * 0.5);
          e->sHalfH[idx] = (float)((h * ay) * 0.5);
        }
      }
    } else if ((int32_t)e->aFrame[idx] >= fc) {
      e->aFrame[idx] = 0;
      texMoved = 1;
    }
    if (known) {
      tex = (uint32_t)(e->frameStart[g] + (int32_t)e->aFrame[idx]);
      if (HAS(e->aLastTex)) e->aLastTex[idx] = tex;
    } else {
      e->warns[2 * e->nWarns] = (uint32_t)idx;
      e->warns[2 * e->nWarns + 1] = WARN_NO_START;
      e->nWarns++;
    }
  } else {
    /* Never reuse a stale last texture (pool recycle, spawn before setSprite). */
    if (HAS(e->aLastTex)) e->aLastTex[idx] = INVALID_TEXTURE;
    if (sheet) {
      e->warns[2 * e->nWarns] = (uint32_t)idx;
      e->warns[2 * e->nWarns + 1] = WARN_NO_ANIM;
      e->nWarns++;
    }
  }
  e->qTexture[out] = tex;
  /* A repeating sprite is always flagged: its local tile multiplier follows the frame size the clock changes for the
     next frame. */
  if (HAS(e->qKey)) {
    const uint32_t moved = HAS(e->aLastTex) && lastTex != tex;
    /* E-189: a repeating sprite's tile multiplier follows its frame's size, so it always sends every static. E-312: a
       change after the frame Pixi last drew keyed marks the key, the texture's alone the texture word. */
    uint32_t full = changed | (rx != 0) | (ry != 0);
    /* DX-GPUANIM phase 4: on the keyed queue, an animated sprite of a known clip carries its record, and the GPU picks its
       frame: the clock moving it marks nothing, a setter's restart or re-anchor (texSet) marks the record, and so does a
       clip written without a setter (the texture this emit wrote last is not one of the clip's frames, which moves the
       texture too). A repeating sprite keeps its texture (its tile multiplier follows its frame's size, which the CPU's
       frame gives). Decided only for a row whose texture moved or that is written: most rows are neither. */
    uint32_t record = 2;
    uint32_t texMark = 0;
    if (texMoved | moved | texSet) {
      record = sprite_record(e, g, idx, rx, ry);
      texMark = record ? (texSet | (moved && (uint32_t)((int32_t)lastTex - e->frameStart[g]) >= (uint32_t)e->frameCount[g]))
                       : (texMoved | moved);
    }
    uint32_t texOnly = !full && texMark;
    if (HAS(kc)) {
      if (texMark) kc[1] = e->kFrame;
      full |= e->kAll | (kc[0] > e->kSince);
      texOnly = !full && (kc[1] > e->kSince);
    }
    e->qKey[out] = (uint32_t)idx | (full << 31) | (texOnly ? (KEY_CHANGED | KEY_TEX_ONLY) : 0u);
    /* DX-GPUANIM phase 4: the record goes with a mark only. Pixi's keyed pack reads it for the rows it sends (a marked
       key), and takes it from entities' keys alone; written on every row, its two columns cost the emit 13 % (it is
       bound by its stores). */
    if (HAS(e->qAnimWord) && (full | texOnly)) {
      if (record == 2) record = sprite_record(e, g, idx, rx, ry);
      e->qAnimWord[out] = record ? ANIM_RECORD | ((uint32_t)g << 16) | half_bits(e->sRate[idx]) : 0u;
      e->qAnimStart[out] = record ? anim_start_word(e->sStart[idx], e->sLoop[idx] == 1) : 0u;
    }
  }
}

/* What emitSpriteQueue writes first on a row that is no sprite and casts no shadow (a decoration, a bullet, a
   trail): the sort key with z 0 (_orderKey), the tile columns cleared, the shadow terms zeroed. */
INLINE void plain_head_k(const Emit *e, uint32_t i, uint32_t out, int all) {
  if (FLAG(e->sortKey)) e->qSortKey[out] = (float)(FLAG(e->ySort) ? 0.0 * e->band + (double)e->cY[i] : 0.0);
  if (e->tilesDirty) clear_tiles_k(e, out, all);
  if (HAS(e->qShadowH)) e->qShadowH[out] = 0.0f;
  if (HAS(e->qShadowOffX)) e->qShadowOffX[out] = 0.0f;
  if (HAS(e->qShadowOffY)) e->qShadowOffY[out] = 0.0f;
}

INLINE void plain_head(const Emit *e, uint32_t i, uint32_t out) { plain_head_k(e, i, out, 0); }

/* E-312: whether a keyed decoration slot's or LiquidFun particle's key is marked (`changed`: its record moved in this
   row), from its change words `c` (CHANGE_WORDS: the frame its record last changed or it entered the view, the last frame
   it was emitted in): on any row whose record changed; on its first row of this frame, for a change or (N-238) an entrance
   (missing from the queue frame before) after K_SINCE, and every key while K_SINCE is 0. Its later rows of the frame are
   not marked again. N-469: the sprites' rule (K_CHANGE): a mark that only repeats a change leaves its frame where it was.
   It moved to the marking frame, so with Pixi a frame behind the emit (K_SINCE two frames back) a key that changed once
   was marked again on every frame after it (E-566 met it on the particles: 5 569 rows marked a frame for 1 296 sent). */
INLINE uint32_t change_mark(const Emit *e, uint32_t *c, uint32_t changed) {
  const uint32_t seen = c[1];
  c[1] = e->kFrame;
  if (changed | (e->kFrame - seen > 1u)) c[0] = e->kFrame;
  return changed | ((seen != e->kFrame) & (e->kAll | (c[0] > e->kSince)));
}

/* N-450: the depth foot code (src/render/pixelDepth.js depthFootCode, which the depth programs decode): how far below its
   drawn y a decoration that is no face stands for the depth, the painter's foot (the collect's depthFootDy, world px), as
   DEPTH_FOOT_BIAS + that · DEPTH_FOOT_UNITS rounded half up, within 24 bits (a float32 holds the GPU's code / 65536
   exactly); 0 for none (it rounds to 0, or is not a number). It rides in the row's V tile offset, whose U is 0. */
#define DEPTH_FOOT_UNITS 256.0
#define DEPTH_FOOT_BIAS 8388608
#define DEPTH_FOOT_MAX 16777215u
INLINE uint32_t depth_foot_code(float dy) {
  const double r = __builtin_floor((double)dy * DEPTH_FOOT_UNITS + 0.5);
  if (!(r != 0.0 && r == r)) return 0u;
  if (r <= -(double)DEPTH_FOOT_BIAS) return 1u;
  if (r >= (double)(DEPTH_FOOT_MAX - DEPTH_FOOT_BIAS)) return DEPTH_FOOT_MAX;
  return (uint32_t)((int32_t)DEPTH_FOOT_BIAS + (int32_t)r);
}

/* E-188: a decoration row's key: its pool slot past the entities, with KEY_CHANGED when the statics the row got differ
   from the ones the slot last emitted, or those are from an earlier epoch (a resync, or never emitted: the records start
   at zero and the epochs at 1); the record then takes this row's. */
INLINE uint32_t deco_key(const Emit *e, int32_t idx, uint32_t out) {
  union { float f; uint32_t u; } sx = {e->qScaleX[out]}, sy = {e->qScaleY[out]}, al = {e->qAlpha[out]},
                                 ax = {e->qAnchorX[out]}, ay = {e->qAnchorY[out]};
  uint32_t *r = e->dKeyed + (uint32_t)idx * DECO_KEYED_WORDS;
  /* DX-FACES: a slot's face is a static too. It joins the tint's word, so a record needs no room for it. N-450: so does
     the depth foot code of one that is no face (an odd factor: every code a different term). */
  const uint32_t oct = e->dFaceOct ? e->dFaceOct[idx] : 0u;
  uint32_t face = e->dFaceOct ? oct * 65599u + (uint32_t)e->dFaceZ[idx] : 0u;
  if (e->dDepthFoot && oct == 0u) face += depth_foot_code(e->dDepthFoot[idx]) * 2654435761u;
  /* N-505: and so does the entity it is part of: a slot spawned again on another owner is often the same in all the rest. */
  if (e->dOwner) face += e->dOwner[idx] * 2246822519u;
  const uint32_t tint = e->qTint[out] ^ face;
  const uint32_t tex = e->qTexture[out];
  const uint32_t changed = (r[0] != sx.u) | (r[1] != sy.u) | (r[2] != al.u) | (r[3] != tint) | (r[4] != tex)
                           | (r[5] != ax.u) | (r[6] != ay.u) | (r[7] != e->dKeyEpoch);
  if (changed) {
    r[0] = sx.u;
    r[1] = sy.u;
    r[2] = al.u;
    r[3] = tint;
    r[4] = tex;
    r[5] = ax.u;
    r[6] = ay.u;
    r[7] = e->dKeyEpoch;
  }
  /* E-312: marked for a change after the frame Pixi last drew keyed, on the slot's first row of this frame (its later
     rows here are not); N-238: and as it enters the view (change_mark). */
  const uint32_t mark = e->dChange ? change_mark(e, e->dChange + CHANGE_WORDS * (uint32_t)idx, changed) : changed;
  return (e->dKeyBase + (uint32_t)idx) | (mark << 31);
}

/* emitSpriteQueue's decoration branch: collector row i at queue row out. E-320: with `inq` (a constant) its pose is
   already in the row, as in sprite_row. */
INLINE void deco_row(Emit *e, uint32_t i, uint32_t out, int inq, int all) {
  const int32_t idx = e->cIndex[i];
  plain_head_k(e, i, out, all);
  if (!inq) {
    e->qX[out] = e->stX[i];
    e->qY[out] = e->stY[i];
    e->qZ[out] = e->stZ[i];
  }
  e->qScaleX[out] = e->dScaleX[idx];
  e->qScaleY[out] = e->dScaleY[idx];
  if (!inq) {
    e->qRotC[out] = e->stRc[i];
    e->qRotS[out] = e->stRs[i];
  }
  e->qAlpha[out] = (float)((double)e->dAlpha[idx] * e->zoomAlpha);
  e->qTint[out] = e->dTint[idx];
  const uint32_t a = e->dTexture[idx];
  uint32_t tex = INVALID_TEXTURE;
  if (a < e->nAnims) {
    tex = (uint32_t)e->frameStart[a];
  } else {
    e->warns[2 * e->nWarns] = (uint32_t)idx;
    e->warns[2 * e->nWarns + 1] = WARN_DECO_START;
    e->nWarns++;
  }
  e->qTexture[out] = tex;
  e->qAnchorX[out] = e->dAnchorX[idx];
  e->qAnchorY[out] = e->dAnchorY[idx];
  if (HAS(e->qType)) e->qType[out] = 2;
  if (HAS(e->qKey)) e->qKey[out] = e->dKeyed ? deco_key(e, idx, out) : KEY_NONE;
}

/* DX-FACES: a decoration's face in its row's tile offsets. */
INLINE void deco_face(const Emit *e, uint32_t i, uint32_t out) {
  const int32_t idx = e->cIndex[i];
  e->qTileOffU[out] = e->dFaceOct[idx];
  e->qTileOffV[out] = e->dFaceZ[idx];
}

/* N-450: deco_face where the depth reads feet (D_DEPTH_FOOT): a face's normal and height as before, and one that is no
   face U 0 and its depth foot code in V (a stale height in its slot never reaches the depth). Faces may be off. */
INLINE void deco_foot(const Emit *e, uint32_t i, uint32_t out) {
  const int32_t idx = e->cIndex[i];
  const uint32_t oct = e->dFaceOct ? e->dFaceOct[idx] : 0u;
  e->qTileOffU[out] = oct;
  e->qTileOffV[out] = oct != 0u ? e->dFaceZ[idx] : depth_foot_code(e->dDepthFoot[idx]);
}

/* The rows of a frame without Adobe roots, where row i is collector row i: a loop of their own, so that a scene without
   faces pays one test a frame and deco_row none (it is on every decoration's path). It takes the columns, not the Emit:
   a call the inliner leaves out would otherwise put emit_rows' Emit on the stack (E-330's copy made it leave it out). */
static void deco_faces(const uint8_t *cType, const int32_t *cIndex, const uint32_t *faceOct, const uint32_t *faceZ,
                       uint32_t *offU, uint32_t *offV, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) {
    if (cType[i] == 2) {
      const int32_t idx = cIndex[i];
      offU[i] = faceOct[idx];
      offV[i] = faceZ[idx];
    }
  }
}

/* N-450: deco_faces where the depth reads feet, deco_foot's words (faceOct 0: no faces), a loop of its own so neither
   scene pays the other's test. */
static void deco_feet(const uint8_t *cType, const int32_t *cIndex, const uint32_t *faceOct, const uint32_t *faceZ,
                      const float *footDy, uint32_t *offU, uint32_t *offV, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) {
    if (cType[i] == 2) {
      const int32_t idx = cIndex[i];
      const uint32_t oct = faceOct ? faceOct[idx] : 0u;
      offU[i] = oct;
      offV[i] = oct != 0u ? faceZ[idx] : depth_foot_code(footDy[idx]);
    }
  }
}

/* A bullet or trail row that draws nothing, parked off screen; its other columns keep what they held. */
INLINE void hide_row(const Emit *e, uint32_t out) {
  if (e->qKey) e->qKey[out] = KEY_NONE;
  e->qAlpha[out] = 0.0f;
  e->qScaleX[out] = 0.0f;
  e->qScaleY[out] = 0.0f;
  e->qX[out] = -10000.0f;
  e->qY[out] = -10000.0f;
  e->qZ[out] = 0.0f;
}

/* W4d. emitSpriteQueue's bullet branch (type 4): collector row i, bullet slot cIndex[i], at queue row out. */
INLINE void bullet_row(Emit *e, uint32_t i, uint32_t out) {
  const int32_t idx = e->cIndex[i];
  plain_head(e, i, out);
  if (!e->bActive[idx]) {
    hide_row(e, out);
  } else {
    const float s = e->bScale[idx];
    e->qX[out] = e->bX[idx];
    e->qY[out] = (float)((double)e->bY[idx] + (double)e->bOffY[idx]);
    e->qZ[out] = 0.0f;
    e->qScaleX[out] = s;
    e->qScaleY[out] = s;
    e->qRotC[out] = e->bSpriteRc[idx];
    e->qRotS[out] = e->bSpriteRs[idx];
    e->qAlpha[out] = e->bAlpha[idx];
    e->qTint[out] = e->bTint[idx];
    const uint32_t a = e->bTexture[idx];
    uint32_t tex = INVALID_TEXTURE;
    if (a < e->nAnims) {
      tex = (uint32_t)e->frameStart[a];
    } else {
      e->warns[2 * e->nWarns] = (uint32_t)idx;
      e->warns[2 * e->nWarns + 1] = WARN_BULLET_START;
      e->nWarns++;
    }
    e->qTexture[out] = tex;
    e->qAnchorX[out] = e->bAnchorX[idx];
    e->qAnchorY[out] = e->bAnchorY[idx];
  }
  if (e->qType) e->qType[out] = 4;
  if (e->qKey) e->qKey[out] = KEY_NONE;
}

/* W4d. emitSpriteQueue's trail branch (type 5): the line from the bullet's start to where it is, in double as the
   JS computes it; shorter than 0.1 it is hidden. */
INLINE void trail_row(Emit *e, uint32_t i, uint32_t out) {
  const int32_t idx = e->cIndex[i];
  plain_head(e, i, out);
  if (!e->bActive[idx]) {
    hide_row(e, out);
  } else {
    const double off = (double)e->bOffY[idx];
    const double currX = (double)e->bX[idx];
    const double currY = (double)e->bY[idx] + off;
    const double startX = (double)e->bStartX[idx];
    const double startY = (double)e->bStartY[idx] + off;
    const double dx = currX - startX;
    const double dy = currY - startY;
    const double lenSq = dx * dx + dy * dy;
    if (lenSq < 0.01) {
      hide_row(e, out);
    } else {
      /* The JS's ternaries, not fabs: a -0 difference stays -0. */
      const double adx = dx < 0.0 ? -dx : dx;
      const double ady = dy < 0.0 ? -dy : dy;
      const double mx = adx > ady ? adx : ady;
      const double mn = adx > ady ? ady : adx;
      const double lengthApprox = 0.96 * mx + 0.4 * mn;
      e->qX[out] = (float)((startX + currX) * 0.5);
      e->qY[out] = (float)((startY + currY) * 0.5);
      e->qZ[out] = 0.0f;
      e->qScaleX[out] = (float)(lengthApprox / 10.0);
      e->qScaleY[out] = e->bTrailW[idx];
      e->qRotC[out] = e->bRc[idx];
      e->qRotS[out] = e->bRs[idx];
      e->qAlpha[out] = (float)((double)e->bAlpha[idx] * 0.9);
      e->qTint[out] = 0xffffffu;
    }
  }
  e->qTexture[out] = e->bTrailTex;
  e->qAnchorX[out] = 0.5f;
  e->qAnchorY[out] = 0.5f;
  if (e->qType) e->qType[out] = 5;
  if (e->qKey) e->qKey[out] = KEY_NONE;
}

/* emitSpriteQueue's glow branch (type 3): collector row i, light entity cIndex[i], at queue row out. Its sort key
   takes the entity's z (_orderKey), as a sprite's does. pre-render's _glowLayerAlpha is always 1, so the sprite
   mode's alpha product is the stored alpha. */
INLINE void glow_row(Emit *e, uint32_t i, uint32_t out) {
  const int32_t idx = e->cIndex[i];
  if (e->sortKey) e->qSortKey[out] = (float)order_key(e, i, idx);
  if (e->tilesDirty) clear_tiles(e, out);
  if (e->qShadowH) e->qShadowH[out] = 0.0f;
  if (e->qShadowOffX) e->qShadowOffX[out] = 0.0f;
  if (e->qShadowOffY) e->qShadowOffY[out] = 0.0f;
  /* DX-GLOWRADIUS: its own radius (px) over the gradient's; without one, 0.85 of the light's radius (sqrt(I) = radius /
     10 times lightGlowScale's factor), hidden under a scale of 0.1 as before. An own radius is hidden under 1 px.
     E-547: without one it still draws the compact glow, on GLOW_COMPACT_SPAN of that quad: the wide gradient's part past
     it is under 2^-7 of the halo, and drawn whole it was most of a halo's fill (sorted halos: Predator light3d's
     unshaded pass 0.70 -> 4.85 ms of GPU). */
  const double glowRadius = (double)or0(e->lGlowRadius[idx]);
  const int ownRadius = glowRadius > 0.0;
  const double wide = (((double)or0(e->lRadius[idx]) / 10.0) * GLOW_RADIUS_SCALE) / GRADIENT_RADIUS;
  const double scale = ownRadius ? glowRadius / GRADIENT_RADIUS : wide * GLOW_COMPACT_SPAN;
  const double glowAlpha = (double)e->lGlow[idx] * (double)e->lBright[idx];
  double anchorY = 0.5;
  if ((ownRadius ? scale < 0.01 : wide < 0.1) || glowAlpha < 0.001) {
    hide_row(e, out);
  } else {
    const double ox = (double)e->lOffX[idx];
    const double oy = (double)e->lOffY[idx];
    const double c = (double)e->tRc[idx];
    const double s = (double)e->tRs[idx];
    /* DX-GLOWRADIUS: at its light's foot, so its pixel depth is its lamp's (a person just behind the lamp stays behind
       its halo); glowOffsetY lifts the picture through its anchor (the quad is 2 * GRADIENT_RADIUS * scale tall). */
    e->qX[out] = (float)((double)e->tX[idx] + ox * c - oy * s);
    e->qY[out] = (float)((double)e->tY[idx] + ox * s + oy * c);
    anchorY = 0.5 - (double)or0(e->lGlowOff[idx]) / (2.0 * GRADIENT_RADIUS * scale);
    e->qScaleX[out] = (float)scale;
    e->qScaleY[out] = (float)scale;
    e->qAlpha[out] = (float)glowAlpha;
    e->qTint[out] = e->lColor[idx];
  }
  e->qRotC[out] = 1.0f;
  e->qRotS[out] = 0.0f;
  e->qZ[out] = e->tZ[idx];
  /* E-498, E-547: every halo draws the compact glow (its visible part fills the quad). */
  e->qTexture[out] = e->lGlowTex;
  e->qAnchorX[out] = 0.5f;
  e->qAnchorY[out] = (float)anchorY;
  if (e->qType) e->qType[out] = 3;
  if (e->qKey) e->qKey[out] = KEY_NONE;
}

/* emitSpriteQueue's particle branch (type 1): collector row i, particle slot cIndex[i], at queue row out. A
   zenithal particle that is not flat draws its height as scale (and alpha), a flat one at its y, any other at its
   floor point y with its height z in the queue's z column (DX-WORLD3D 1e: px of height, positive up; the keyed lift
   draws it z x heightScaleY higher, as a sprite at Transform.z); the doubles as the JS computes them, left to right. */
INLINE void particle_row(Emit *e, uint32_t i, uint32_t out) {
  const int32_t idx = e->cIndex[i];
  plain_head(e, i, out);
  e->qX[out] = e->pcX[idx];
  e->qY[out] = e->pcY[idx];
  const double fx = e->pcFlipX[idx] ? -1.0 : 1.0;
  const double fy = e->pcFlipY[idx] ? -1.0 : 1.0;
  const int flat = e->pcFlat && e->pcFlat[idx];
  if (e->pcView && e->pcView[idx] == CAMERA_ZENITHAL && !flat) {
    e->qZ[out] = 0.0f;
    const double height = (double)e->pcZ[idx];
    const double heightFactor = 1.0 + (height / e->zMaxHeight) * e->zScale;
    e->qScaleX[out] = (float)((double)e->pcScaleX[idx] * heightFactor * fx);
    e->qScaleY[out] = (float)((double)e->pcScaleY[idx] * heightFactor * fy);
    double a = (double)e->pcAlpha[idx];
    if (e->zFade > 0.0) {
      const double alphaFade = js_min1((height / e->zMaxHeight) * e->zFade);
      a *= js_max0(1.0 - alphaFade);
    }
    e->qAlpha[out] = (float)a;
  } else {
    e->qZ[out] = flat ? 0.0f : e->pcZ[idx];
    e->qScaleX[out] = (float)((double)e->pcScaleX[idx] * fx);
    e->qScaleY[out] = (float)((double)e->pcScaleY[idx] * fy);
    e->qAlpha[out] = e->pcAlpha[idx];
  }
  e->qRotC[out] = e->pcRotC[idx];
  e->qRotS[out] = e->pcRotS[idx];
  e->qTint[out] = e->pcTint[idx];
  const uint32_t a = e->pcTexture[idx];
  uint32_t tex = INVALID_TEXTURE;
  if (a == 0) {
    tex = e->pcWhiteTex;
  } else if (a < e->nAnims) {
    tex = (uint32_t)e->frameStart[a];
  } else {
    e->warns[2 * e->nWarns] = (uint32_t)idx;
    e->warns[2 * e->nWarns + 1] = WARN_PARTICLE_START;
    e->nWarns++;
  }
  e->qTexture[out] = tex;
  e->qAnchorX[out] = 0.5f;
  e->qAnchorY[out] = 0.5f;
  if (e->qType) e->qType[out] = 1;
  /* E-492: its slot's key past the keyed LiquidFun particles, always marked (P_KEY_BASE); keyless past the keyed slots. */
  if (e->qKey) e->qKey[out] = (uint32_t)idx < e->pKeyedCount ? (e->pKeyBase + (uint32_t)idx) | KEY_CHANGED : KEY_NONE;
}

/* E-194: a LiquidFun row's key: its particle index past the keyed decorations, marked as deco_key marks a decoration
   (the statics its row got against the record of the ones that index last emitted, or a record from an earlier epoch).
   A particle that moved to another index (LiquidFun compacts its buffers) is marked when its statics differ from the
   last ones there. An index past the records goes keyless. */
INLINE uint32_t lf_key(const Emit *e, int32_t idx, uint32_t out) {
  if ((uint32_t)idx >= e->lfKeyedCount) return KEY_NONE;
  /* Step 2: a record checked at the current compare epoch still holds this row's statics. */
  if (e->lfChecked && e->lfChecked[idx] == e->lfCmpEpoch) {
    /* E-312: unread, but still marked while Pixi has not drawn the frame it last changed in (once a frame, as below),
       and (N-238) as it enters the view. */
    const uint32_t mark = e->lfChange ? change_mark(e, e->lfChange + CHANGE_WORDS * (uint32_t)idx, 0u) : 0u;
    return (e->lfKeyBase + (uint32_t)idx) | (mark << 31);
  }
  union { float f; uint32_t u; } sx = {e->qScaleX[out]}, sy = {e->qScaleY[out]}, al = {e->qAlpha[out]};
  uint32_t *r = e->lfKeyed + (uint32_t)idx * DECO_KEYED_WORDS;
  const uint32_t tint = e->qTint[out];
  const uint32_t tex = e->qTexture[out];
  const uint32_t changed = (r[0] != sx.u) | (r[1] != sy.u) | (r[2] != al.u) | (r[3] != tint) | (r[4] != tex)
                           | (r[7] != e->dKeyEpoch);
  if (changed) {
    r[0] = sx.u;
    r[1] = sy.u;
    r[2] = al.u;
    r[3] = tint;
    r[4] = tex;
    r[7] = e->dKeyEpoch;
  }
  if (e->lfChecked) e->lfChecked[idx] = e->lfCmpEpoch;
  const uint32_t mark = e->lfChange ? change_mark(e, e->lfChange + CHANGE_WORDS * (uint32_t)idx, changed) : changed;
  return (e->lfKeyBase + (uint32_t)idx) | (mark << 31);
}

/* emitSpriteQueue's LiquidFun branch (type 7, queued as type 1): collector row i, LiquidFun particle cIndex[i], at
   queue row out; its position interpolated from pre-render's previous one when there is one. */
INLINE void lf_row(Emit *e, uint32_t i, uint32_t out) {
  const int32_t idx = e->cIndex[i];
  plain_head(e, i, out);
  if ((uint32_t)idx < e->lfPrevCount) {
    const double a = e->poseAlpha;
    const double px = (double)e->lfPrevX[idx];
    const double py = (double)e->lfPrevY[idx];
    e->qX[out] = (float)(px + ((double)e->lfX[idx] - px) * a);
    e->qY[out] = (float)(py + ((double)e->lfY[idx] - py) * a);
  } else {
    e->qX[out] = e->lfX[idx];
    e->qY[out] = e->lfY[idx];
  }
  e->qZ[out] = 0.0f;
  e->qScaleX[out] = e->lfScaleX[idx];
  e->qScaleY[out] = e->lfScaleY[idx];
  e->qAlpha[out] = (float)((double)e->lfAlpha[idx] * (e->lfBase ? (double)e->lfBase[idx] : 1.0));
  e->qRotC[out] = e->lfRotC[idx];
  e->qRotS[out] = e->lfRotS[idx];
  e->qTint[out] = e->lfTint[idx];
  const uint32_t a = e->lfTexture[idx];
  uint32_t tex = INVALID_TEXTURE;
  if (a == 0) {
    tex = e->pcWhiteTex;
  } else if (a < e->nAnims) {
    tex = (uint32_t)e->frameStart[a];
  } else {
    e->warns[2 * e->nWarns] = (uint32_t)idx;
    e->warns[2 * e->nWarns + 1] = WARN_LF_START;
    e->nWarns++;
  }
  e->qTexture[out] = tex;
  e->qAnchorX[out] = 0.5f;
  e->qAnchorY[out] = 0.5f;
  if (e->qType) e->qType[out] = 1;
  if (e->qKey) e->qKey[out] = e->lfKeyed ? lf_key(e, idx, out) : KEY_NONE;
}

/* _resolveAdobeFrameIndex for an asset in the tables: the clip's frame after `units` frames of its clock (sprite_frame),
   or -1 when the root draws nothing (no frames, no frame rate). */
INLINE int32_t adobe_frame(const AdobeAsset *as, uint32_t clip, uint32_t units, int loop) {
  const int32_t frameCount = clip < as->clipCountLen ? (int32_t)AT(uint16_t, as->clipCount)[clip] : 0;
  const float frameRate = clip < as->clipRateLen ? AT(float, as->clipRate)[clip] : 0.0f;
  if (frameCount <= 0 || !(frameRate > 0.0f)) return -1;
  /* DX-GPUANIM phase 5: a clip with a timing row (a .lpc clip: its unit a millisecond, its frames of different
     durations) picks its frame from the LUT (animationClips.js pieceClipFrame). */
  if ((uint64_t)clip * CLIP_TIMING_WORDS + CLIP_TIMING_WORDS <= as->timingLen) {
    const uint32_t *T = AT(uint32_t, as->timing) + clip * CLIP_TIMING_WORDS;
    const uint32_t q = T[1] & 0xffffu;
    const uint32_t duration = T[2];
    const uint32_t loopStart = T[3];
    uint32_t t = units;
    if (loop && t >= duration && duration > loopStart) t = loopStart + (t - loopStart) % (duration - loopStart);
    else if (t > duration) t = duration;
    const uint32_t slot = T[0] + t / (q ? q : 1u);
    return slot < as->lutLen ? (int32_t)AT(uint16_t, as->lut)[slot] : -1;
  }
  return (int32_t)sprite_frame(units, loop, (uint32_t)frameCount);
}

/* DX-GPUANIM phase 6: the bit of a record's word 4 that makes it a piece root's (animRecord.js ANIM_PIECE: a sprite's
   start stays under 2^30), the most instances a root row takes (qPieces is a u8), and a root's record of what it last
   emitted: its two record words, its scale, alpha, tint and anchor, and the queue frame it was last emitted in as one
   row. That frame is the root's own, not K_CHANGE's third word: a sprite row of the entity reads that one to see its
   slot held something else (it enters the view), and a root row reads this one, so a slot passed between a root and a
   sprite goes in full either way, in the frame it changes hands. */
#define ANIM_PIECE 0x80000000u
#define PIECE_ROOT_MAX_LAYERS 255u
/* A root row's texture: no frame (a texture id is under the atlas's frames), so whatever reads the row's texture and not
   its record draws nothing for it (an unexpanded row's quad has no size) and the opaque pass leaves its instances out
   (gpuPack.c opaque_keyed_rows). */
#define PIECE_ROOT_TEXTURE INVALID_TEXTURE
#define ROOT_KEYED_WORDS 9

/* The key of root row `out` of entity idx (its statics written), with its marks. A root's component columns change
   without a keyed flag (play, a column written directly), so its statics and record are compared with the last ones
   emitted; SpriteRenderer's flags, which its setters raise, are taken too. A record that alone changed marks its words
   (E-189's texture update); sprite_row's rules otherwise. */
INLINE uint32_t root_key(const Emit *e, int32_t idx, uint32_t out) {
  uint32_t changed = 0;
  uint32_t recordMoved = 0;
  if (e->sKeyedDirty && e->sKeyedDirty[idx]) {
    const uint32_t d = __atomic_exchange_n(&e->sKeyedDirty[idx], (uint8_t)0, __ATOMIC_SEQ_CST);
    changed = (d & (KEYED_DIRTY_STATICS | KEYED_DIRTY_LATE)) != 0;
    recordMoved = (d & KEYED_DIRTY_TEXTURE) != 0;
  }
  union { float f; uint32_t u; } sx = {e->qScaleX[out]}, sy = {e->qScaleY[out]}, al = {e->qAlpha[out]},
                                 ax = {e->qAnchorX[out]}, ay = {e->qAnchorY[out]};
  uint32_t *r = e->rootKeyed + (uint32_t)idx * ROOT_KEYED_WORDS;
  const uint32_t w4 = e->qAnimStart[out];
  const uint32_t w6 = e->qAnimWord[out];
  const uint32_t tint = e->qTint[out];
  recordMoved |= (r[0] != w4) | (r[1] != w6);
  changed |= (r[1] == 0u) | (r[2] != sx.u) | (r[3] != sy.u) | (r[4] != al.u) | (r[5] != tint) | (r[6] != ax.u) | (r[7] != ay.u);
  r[0] = w4;
  r[1] = w6;
  r[2] = sx.u;
  r[3] = sy.u;
  r[4] = al.u;
  r[5] = tint;
  r[6] = ax.u;
  r[7] = ay.u;
  const uint32_t seen = r[8];
  r[8] = e->kFrame;
  uint32_t full = changed;
  uint32_t recordOnly = !full && recordMoved;
  uint32_t *kc = e->kChange ? e->kChange + K_CHANGE_WORDS * (uint32_t)idx : 0;
  if (kc) {
    if (changed | (e->kFrame - seen > 1u)) kc[0] = e->kFrame;
    if (recordMoved) kc[1] = e->kFrame;
    full |= e->kAll | (kc[0] > e->kSince);
    recordOnly = !full && (kc[1] > e->kSince);
  }
  return (uint32_t)idx | (full << 31) | (recordOnly ? (KEY_CHANGED | KEY_TEX_ONLY) : 0u);
}

/* adobe_root: root collector row i as one queue row at w that the GPU expands (DX-GPUANIM phase 6), or none. Returns the
   next free row. The row: its pose (the root's position, and the body's rotation with the component's), its statics (the
   root's scale, anchor, alpha and tint) and its record, which names the global piece clip; the instances are the clip's
   most layers, whatever the frame. DX-ONEPATH: the emit never expands a root into its layers. A root has no row while
   the queue has no pieces column (held back: Pixi has not said its clips or keyed casters yet, or the queue is not
   keyed), and none for what a scene cannot load with (sceneLoadLimits.js: an entity that also draws a sprite, whose
   two rows would share its key; a clip past the record's 15 bits; a frame of more layers than qPieces counts). Its
   record and marks then stay as they were, so the frame it comes back in sends it in full (root_key: a frame missed
   counts as a change). */
INLINE uint32_t adobe_root(Emit *e, uint32_t i, uint32_t w, double sortKey) {
  if (!e->qPieces) return w;
  const int32_t idx = e->cIndex[i];
  /* DX-GPUANIM phase 5: a .lpc character's root reads LpcAnimComponent's columns, an Adobe one AdobeAnimComponent's
     (field by field: a pointer to either struct would put the Emit on the shadow stack). */
  const int lpc = e->lp.active != 0 && e->lp.active[idx] != 0;
#define PC(f) (lpc ? e->lp.f : e->aa.f)
  if (PC(asset) == 0) return w;
  const uint32_t id = PC(asset)[idx];
  if (id >= e->nAssets) return w;
  const AdobeAsset *as = &e->dir[id];
  if (as->kind != ASSET_IN) return w;
  const uint32_t clip = PC(clip)[idx];
  const uint32_t units = clock_units(e->clockNow, PC(start)[idx], PC(rate)[idx]);
  if (adobe_frame(as, clip, units, PC(loop)[idx] != 0) < 0) return w;
  if ((e->sActive && e->sActive[idx]) || clip >= as->maxLayersLen || as->pieceBase + clip > ANIM_CLIP_MAX) {
    return w;
  }
  const uint32_t layers = AT(uint16_t, as->maxLayers)[clip];
  if (layers == 0 || layers > PIECE_ROOT_MAX_LAYERS) return w;
  const double poseC = (double)e->stRc[i];
  const double poseS = (double)e->stRs[i];
  /* body pose CS x the component's CS */
  const double ac = (double)PC(rotC)[idx];
  const double asn = (double)PC(rotS)[idx];
  e->qX[w] = e->stX[i];
  e->qY[w] = e->stY[i];
  e->qZ[w] = e->stZ[i];
  e->qRotC[w] = (float)(poseC * ac - poseS * asn);
  e->qRotS[w] = (float)(poseS * ac + poseC * asn);
  e->qScaleX[w] = PC(scaleX)[idx];
  e->qScaleY[w] = PC(scaleY)[idx];
  e->qAnchorX[w] = PC(anchorX)[idx];
  e->qAnchorY[w] = PC(anchorY)[idx];
  e->qAlpha[w] = PC(alpha)[idx];
  e->qTint[w] = PC(tint)[idx];
  e->qTexture[w] = PIECE_ROOT_TEXTURE;
  if (e->qType) e->qType[w] = 6;
  e->qAnimStart[w] = anim_start_word(PC(start)[idx], PC(loop)[idx] != 0) | ANIM_PIECE;
  e->qAnimWord[w] = ANIM_RECORD | ((as->pieceBase + clip) << 16) | half_bits(PC(rate)[idx]);
#undef PC
  e->qPieces[w] = (uint8_t)layers;
  e->pieceInstances += layers;
  e->qKey[w] = root_key(e, idx, w);
  if (e->tilesDirty) clear_tiles(e, w);
  if (e->qSortKey) e->qSortKey[w] = (float)sortKey;
  queue_shadow(e, w, idx);
  return w + 1;
}

/* The rows of a frame without Adobe roots, where row i is collector row i: every type, or with `othersOnly` every type
   but the sprites (a persist frame: persist_frame wrote them); `inq` (E-320) says the stash is this queue's pose
   columns; `all` (E-330) that the frame passed all_columns. All three are constants, so each copy carries no test of
   them. Returns how many rows it listed for the JS. */
INLINE uint32_t rows_in_place(Emit *e, uint32_t n, uint32_t *foreign, int othersOnly, int inq, int all) {
  const uint8_t *cType = e->cType;
  uint32_t nForeign = 0;
  for (uint32_t i = 0; i < n; i++) {
    const uint8_t ty = cType[i];
    if (ty == 0) {
      if (!othersOnly) sprite_row(e, i, i, inq, all);
    } else if (ty == 2) {
      deco_row(e, i, i, inq, all);
    } else if (ty == 4 && e->bActive) {
      bullet_row(e, i, i);
    } else if (ty == 5 && e->bActive) {
      trail_row(e, i, i);
    } else if (ty == 3 && e->lColor) {
      glow_row(e, i, i);
    } else if (ty == 1 && e->pcX) {
      particle_row(e, i, i);
    } else if (ty == 7) {
      lf_row(e, i, i);
    } else {
      foreign[2 * nForeign] = i;
      foreign[2 * nForeign + 1] = i;
      nForeign++;
    }
  }
  if (e->dDepthFoot) deco_feet(cType, e->cIndex, e->dFaceOct, e->dFaceZ, e->dDepthFoot, e->qTileOffU, e->qTileOffV, n);
  else if (e->dFaceOct) deco_faces(cType, e->cIndex, e->dFaceOct, e->dFaceZ, e->qTileOffU, e->qTileOffV, n);
  return nForeign;
}

/* no_builtin("memset"): clang would turn short column fills into memory.fill, a C call in V8; __builtin_memset still
   makes one where it is meant. */
__attribute__((export_name("emit_rows"), no_builtin("memset")))
uint32_t emit_rows(uint32_t table, uint32_t count, uint32_t maxItems, uint32_t flags,
                   double deltaSeconds, double zoomAlpha, double band) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  Emit e;
  load_emit(&e, t, flags, deltaSeconds, zoomAlpha, band);
  uint32_t *foreign = PTR(uint32_t, R_FOREIGN);
  uint32_t *counts = PTR(uint32_t, R_COUNTS);
  const uint8_t *cType = e.cType;

  /* Without an Adobe root the loop visits min(count, maxItems) rows, each writing one: row i is queue row i. */
  const uint32_t n = count < maxItems ? count : maxItems;
  uint32_t roots = 0;
  for (uint32_t i = 0; i < n; i++) {
    const uint8_t ty = cType[i];
    if (ty == 7 && !e.lfX) return DECLINED;
    if (ty == 6) {
      if (!e.dir) return DECLINED;
      roots++;
    }
  }

  uint32_t nForeign = 0;
  uint32_t w;
  /* E-320: the collect wrote the poses into this queue's columns (E-98d, no Adobe root this frame): the full emit's rows
     in place leave them there, in a copy of the loop of their own (the test stays out of the per-row work). A persist
     frame's rows keep the copying loop: persist misses in the scenes this is for, and the copy is ~5 KB of code. */
  const int inQueue = e.stX == e.qX && e.stY == e.qY && e.stRc == e.qRotC && e.stRs == e.qRotS && e.stZ == e.qZ;
  if (flags & F_OTHERS_ONLY) {
    if (roots) return DECLINED;
    nForeign = rows_in_place(&e, n, foreign, 1, 0, 0);
    w = n;
  } else if (!roots) {
    /* E-330: with every column present, keyed frames v2 and Y-sorted keys (the frames the in-place copy runs in the
       scenes it is for), a further copy without the tests of them. */
    if (inQueue && all_columns(&e)) nForeign = rows_in_place(&e, n, foreign, 0, 1, 1);
    else if (inQueue) nForeign = rows_in_place(&e, n, foreign, 0, 1, 0);
    else nForeign = rows_in_place(&e, n, foreign, 0, 0, 0);
    w = n;
  } else {
    /* emitSpriteQueue's loop: until the collector or the queue runs out (the collector holds at most maxItems). */
    w = 0;
    for (uint32_t i = 0; i < n && w < maxItems; i++) {
      const uint8_t ty = cType[i];
      if (ty == 6) {
        const double sk = e.sortKey ? order_key(&e, i, e.cIndex[i]) : (double)e.cY[i];
        w = adobe_root(&e, i, w, sk);
        continue;
      }
      if (ty == 0) {
        sprite_row(&e, i, w, 0, 0);
      } else if (ty == 2) {
        deco_row(&e, i, w, 0, 0);
        if (e.dDepthFoot) deco_foot(&e, i, w);
        else if (e.dFaceOct) deco_face(&e, i, w);
      } else if (ty == 4 && e.bActive) {
        bullet_row(&e, i, w);
      } else if (ty == 5 && e.bActive) {
        trail_row(&e, i, w);
      } else if (ty == 3 && e.lColor) {
        glow_row(&e, i, w);
      } else if (ty == 1 && e.pcX) {
        particle_row(&e, i, w);
      } else if (ty == 7) {
        lf_row(&e, i, w);
      } else {
        foreign[2 * nForeign] = i;
        foreign[2 * nForeign + 1] = w;
        nForeign++;
      }
      if (e.qPieces) e.qPieces[w] = 0;
      w++;
    }
  }
  /* DX-GPUANIM phase 6: the piece roots' instances; 0: no row of this emit is a piece root's, and qPieces may be stale. */
  counts[0] = e.pieceInstances;
  counts[1] = e.nWarns;
  counts[2] = e.tiled;
  counts[3] = nForeign;
  return w;
}

/* What persist_check returns when the rows are not the ones this buffer last held. */
#define PERSIST_MISS 0xffffffffu

/* _type0PersistHit and _writeType0PosesOnly in one walk (W4c, E-116), once the JS has matched the buffer's
   count. A row misses when its type or entity is not the one this buffer last held, when it is an Adobe
   root, or when a sprite is dirty or changed its animation; a sprite whose frame moved since gets its
   current frame's texture (_repairPersistFrame, which misses when that frame has none). As the walk passes
   a sprite it writes what _writeType0PosesOnly writes but the clock: the rotation of a sprite drawn with
   its own facing (the pose too when the collect did not write it into the queue), the sort key and the
   shadow terms (_writeQueueShadow; not with F_NO_CASTERS, E-117). On a miss the full emit that follows rewrites every one of those, so
   the frame ends as the two JS passes leave it. The animated sprites' frames wait until every row has
   passed: their rows are listed in R_FOREIGN (unused on a persist frame) and their frames taken from the clock
   in row order after it (_advancePersistFrame; DX-GPUANIM: clock_units and the full emit's frame rule; a rate
   that is no positive number holds its frame, N-65). deltaSeconds is unused since.
   E-557: on a keyed queue a hit then writes the sprites' keys and marks. With F_SEEN and no F_MARKS, a frame whose
   sprites carry no keyed flag leaves them: this buffer's keys stand without a mark, and each sprite's last emitted frame
   (K_CHANGE's third word) stays behind until persist_seen or the next pass over the keys.
   Returns PERSIST_MISS or the rows of other types; R_COUNTS gets [0 (the play-once ends' slot, DX-GPUANIM phase 2),
   sprites whose frame moved, repairs, whether the keys were written, the rows marked, whether a flag was
   taken, DX-ONEPATH's word]. DX-ONEPATH: counts[6] is 0 when every word the walk wrote (the poses it copies, the sort
   keys, the shadow terms, the keys) is the one it overwrote, by bits; bit 1 where one differed, bit 2 where a sprite drawn
   with its own facing had its rotation written over the collect's (which compared it with another word). With the
   collect's word (preRenderCollect.c put_pose) and nothing else written, this buffer holds what it held two queue
   frames ago, which pre-render tells Pixi (preRenderWorker.js emitSpriteQueue). */
/* DX-ONEPATH: whether float or u32 word `*at` differs from `v`'s bits (read through memcpy: the columns' own types). */
INLINE uint32_t word_differs(const void *at, const void *v) {
  uint32_t a, b;
  __builtin_memcpy(&a, at, 4);
  __builtin_memcpy(&b, v, 4);
  return a ^ b;
}
/* What a moved frame's texture is found by, and where it goes (keyedDirty 0 without keyed frames). */
typedef struct {
  const uint32_t *sheetSpan;
  const int32_t *sheetMap, *frameCount, *frameStart;
  const uint16_t *sheet;
  uint32_t sheets, anims;
  uint32_t *texture, *lastTexture;
  uint16_t *pFrame;
  uint8_t *keyedDirty;
} repair_t;

/* E-98g: row i, whose sprite idx shows another frame than this buffer holds, gets that frame's texture. 0 when the full emit
   must decide (no animation, or a frame past its end). */
INLINE int repair_row(const repair_t *k, uint32_t i, int32_t idx, uint32_t anim, uint32_t frame) {
  const int32_t g = global_anim(k->sheetSpan, k->sheetMap, k->sheets, k->sheet[idx], anim);
  if (g < 0 || (uint32_t)g >= k->anims) return 0;
  if ((int32_t)frame >= k->frameCount[g]) return 0;
  const uint32_t tex = (uint32_t)(k->frameStart[g] + (int32_t)frame);
  k->texture[i] = tex;
  if (k->lastTexture) k->lastTexture[idx] = tex;
  if (k->keyedDirty) __atomic_fetch_or(&k->keyedDirty[idx], (uint8_t)KEYED_DIRTY_TEXTURE, __ATOMIC_SEQ_CST);
  k->pFrame[i] = (uint16_t)frame;
  return 1;
}

/* E-609: the columns persist_run reads (keyedDirty may be 0). */
typedef struct {
  const uint8_t *cType, *pType, *dirty, *keyedDirty, *inherit, *animated;
  const int32_t *cIndex, *pEntity;
  const uint16_t *anim, *pAnim, *frame, *pFrame;
} stand_t;

/* Whether rows i .. i + 3 are four sprites of consecutive ids that this buffer holds as they are, with the transform's facing
   and no animation: where the collect wrote the poses into the queue and a row has neither order nor shadow terms, they
   leave the walk nothing to write. Their keyed flags are or-ed into *flagged. Else 0: one by one they say what is not. */
INLINE int persist_run(const stand_t *k, uint32_t i, uint32_t *flagged) {
  const uint32_t e = (uint32_t)k->cIndex[i];
  const v128_t ids = wasm_v128_load(k->cIndex + i);
  const v128_t moved = wasm_v128_or(wasm_v128_xor(ids, run_of(e)), wasm_v128_xor(ids, wasm_v128_load(k->pEntity + i)));
  /* Sprites all four, so e .. e + 3 are entities (another type's index may lie past their columns). */
  if (wasm_v128_any_true(moved) || (four8(k->cType + i) | four8(k->pType + i)) != 0) return 0;
  const uint32_t odd = four8(k->animated + e) | four8(k->dirty + e);
  const uint64_t drawn = (four16(k->anim + e) ^ four16(k->pAnim + i)) | (four16(k->frame + e) ^ four16(k->pFrame + i));
  if ((odd | drawn) != 0 || !all_four(four8(k->inherit + e))) return 0;
  if (k->keyedDirty) *flagged |= four8(k->keyedDirty + e);
  return 1;
}

/* Every run of four from row i on, up to the first four that are none; returns the rows passed. */
INLINE uint32_t persist_runs(const stand_t *k, uint32_t i, uint32_t n, uint32_t *flagged) {
  const uint32_t first = i;
  uint32_t flags = 0;
  while (n - i >= RUN && persist_run(k, i, &flags)) i += RUN;
  *flagged |= (flags | (flags >> 8) | (flags >> 16) | (flags >> 24)) & 0xffu;
  return i - first;
}

/* What persist_plain leaves persist_walk in counts[]. */
enum { PLAIN_OTHERS, PLAIN_REPAIRED, PLAIN_ANIMATED, PLAIN_FLAGGED, PLAIN_OWN_FACING };

/* persist_walk's row loop for a plain scene: `keyed` a constant, as there. */
INLINE uint32_t plain_walk(uint32_t table, uint32_t n, const int keyed) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint8_t *cType = PTR(const uint8_t, C_TYPE);
  const int32_t *cIndex = PTR(const int32_t, C_INDEX);
  const uint8_t *pType = PTR(const uint8_t, P_TYPE);
  const int32_t *pEntity = PTR(const int32_t, P_ENTITY);
  uint16_t *pFrame = PTR(uint16_t, P_FRAME);
  const uint16_t *pAnim = PTR(const uint16_t, P_ANIM);
  const uint8_t *sDirty = PTR(const uint8_t, S_DIRTY);
  uint8_t *sKeyedDirty = keyed ? PTR(uint8_t, S_KEYED_DIRTY) : 0;
  const uint8_t *sInherit = PTR(const uint8_t, S_INHERIT);
  const uint8_t *sAnimated = PTR(const uint8_t, S_ANIMATED);
  const uint16_t *sAnim = PTR(const uint16_t, S_ANIM);
  const uint16_t *aFrame = PTR(const uint16_t, A_FRAME);
  uint32_t *animated = PTR(uint32_t, R_FOREIGN);
  uint32_t *counts = PTR(uint32_t, R_COUNTS);
  const stand_t stand = {cType, pType, sDirty, sKeyedDirty, sInherit, sAnimated, cIndex, pEntity, sAnim, pAnim, aFrame, pFrame};
  const repair_t repair = {PTR(const uint32_t, T_SHEET_SPANS), PTR(const int32_t, T_SHEET_MAP), PTR(const int32_t, T_FRAME_COUNT),
                           PTR(const int32_t, T_FRAME_START), PTR(const uint16_t, S_SHEET), t[T_SHEETS], t[T_ANIMS],
                           PTR(uint32_t, Q_TEXTURE), PTR(uint32_t, A_LAST_TEX), pFrame, sKeyedDirty};
  uint32_t others = 0;
  uint32_t repaired = 0;
  uint32_t nAnimated = 0;
  uint32_t flagged = 0;
  uint32_t ownFacing = 0;
  uint32_t wait = RUN;
  uint32_t i = 0;
  while (i < n) {
    const uint32_t taken = persist_runs(&stand, i, n, &flagged);
    i += taken;
    wait = run_wait(wait, taken);
    const uint32_t end = n - i > wait ? i + wait : n;
    for (; i < end; i++) {
      const uint32_t ty = cType[i];
      const int32_t idx = cIndex[i];
      if (pType[i] != ty || pEntity[i] != idx) return PERSIST_MISS;
      if (ty == 6) return PERSIST_MISS;
      if (ty != 0) {
        others++;
        continue;
      }
      if (sDirty[idx]) return PERSIST_MISS;
      if (keyed) flagged |= sKeyedDirty[idx];
      const uint32_t anim = sAnim[idx];
      if (pAnim[i] != anim) return PERSIST_MISS;
      const uint32_t frame = aFrame[idx];
      if (pFrame[i] != frame) {
        if (!repair_row(&repair, i, idx, anim, frame)) return PERSIST_MISS;
        repaired++;
      }
      if (!sInherit[idx]) {
        PTR(float, Q_ROT_C)[i] = PTR(const float, S_ROT_C)[idx];
        PTR(float, Q_ROT_S)[i] = PTR(const float, S_ROT_S)[idx];
        ownFacing = 1;
      }
      if (sAnimated[idx]) animated[nAnimated++] = i;
    }
  }
  counts[PLAIN_OTHERS] = others;
  counts[PLAIN_REPAIRED] = repaired;
  counts[PLAIN_ANIMATED] = nAnimated;
  counts[PLAIN_FLAGGED] = flagged;
  counts[PLAIN_OWN_FACING] = ownFacing;
  return 0;
}

/* E-609: the check of persist_walk where its rows have nothing to write but a facing of their own or a repaired texture: the
   collect wrote the poses into the queue, and no row has order or shadow terms. Sprites of consecutive ids go four at a time.
   A function of its own (exported, or wasm-opt could put it into its caller), so the other scenes' loop keeps its registers
   and this one has few. PERSIST_MISS, or 0 and what it found in counts[]. */
__attribute__((noinline, export_name("persist_plain")))
uint32_t persist_plain(uint32_t table, uint32_t n) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  return t[Q_KEY] != 0 && t[S_KEYED_DIRTY] != 0 ? plain_walk(table, n, 1) : plain_walk(table, n, 0);
}

/* `keyed` a constant, a copy of the walk each: its test in the row loop cost the frames without keys 6 to 16 % (E-557). */
INLINE uint32_t persist_walk(uint32_t table, uint32_t count, uint32_t maxItems, uint32_t flags, double deltaSeconds,
                             double band, const int keyed) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint8_t *cType = PTR(const uint8_t, C_TYPE);
  const int32_t *cIndex = PTR(const int32_t, C_INDEX);
  const float *cY = PTR(const float, C_Y);
  const float *stX = PTR(const float, C_STASH_X);
  const float *stY = PTR(const float, C_STASH_Y);
  const float *stRc = PTR(const float, C_STASH_RC);
  const float *stRs = PTR(const float, C_STASH_RS);
  const float *stZ = PTR(const float, C_STASH_Z);
  const float *sScaleX = PTR(const float, S_SCALE_X);
  const float *sScaleY = PTR(const float, S_SCALE_Y);
  const uint8_t *sInherit = PTR(const uint8_t, S_INHERIT);
  const float *sRotC = PTR(const float, S_ROT_C);
  const float *sRotS = PTR(const float, S_ROT_S);
  float *sHalfW = PTR(float, S_HALF_W);
  float *sHalfH = PTR(float, S_HALF_H);
  const uint16_t *sSheet = PTR(const uint16_t, S_SHEET);
  const uint16_t *sAnim = PTR(const uint16_t, S_ANIM);
  const uint8_t *sAnimated = PTR(const uint8_t, S_ANIMATED);
  const float *sRate = PTR(const float, S_RATE);
  const uint8_t *sLoop = PTR(const uint8_t, S_LOOP);
  const int16_t *sZ = PTR(const int16_t, S_Z);
  const uint8_t *sDirty = PTR(const uint8_t, S_DIRTY);
  uint8_t *sKeyedDirty = PTR(uint8_t, S_KEYED_DIRTY);
  const uint8_t *scActive = PTR(const uint8_t, SC_ACTIVE);
  const float *scH = PTR(const float, SC_H);
  const float *scOx = PTR(const float, SC_OFF_X);
  const float *scOy = PTR(const float, SC_OFF_Y);
  uint16_t *aFrame = PTR(uint16_t, A_FRAME);
  const uint32_t *sStart = PTR(const uint32_t, S_START);
  const uint32_t clockNow = t[CLOCK_NOW];
  uint32_t *aLastTex = PTR(uint32_t, A_LAST_TEX);
  const uint32_t *sheetSpan = PTR(const uint32_t, T_SHEET_SPANS);
  const int32_t *sheetMap = PTR(const int32_t, T_SHEET_MAP);
  const uint32_t nSheets = t[T_SHEETS];
  const int32_t *frameCount = PTR(const int32_t, T_FRAME_COUNT);
  const int32_t *frameStart = PTR(const int32_t, T_FRAME_START);
  const uint32_t nAnims = t[T_ANIMS];
  const uint16_t *frameW = PTR(const uint16_t, T_FRAME_W);
  const uint16_t *frameH = PTR(const uint16_t, T_FRAME_H);
  const uint32_t nFrames = t[T_FRAMES];
  float *qX = PTR(float, Q_X);
  float *qY = PTR(float, Q_Y);
  float *qRotC = PTR(float, Q_ROT_C);
  float *qRotS = PTR(float, Q_ROT_S);
  float *qZ = PTR(float, Q_Z);
  uint32_t *qTexture = PTR(uint32_t, Q_TEXTURE);
  float *qSortKey = PTR(float, Q_SORT_KEY);
  float *qShadowH = PTR(float, Q_SHADOW_H);
  float *qShadowOffX = PTR(float, Q_SHADOW_OFF_X);
  float *qShadowOffY = PTR(float, Q_SHADOW_OFF_Y);
  const uint8_t *pType = PTR(const uint8_t, P_TYPE);
  const int32_t *pEntity = PTR(const int32_t, P_ENTITY);
  uint16_t *pFrame = PTR(uint16_t, P_FRAME);
  const uint16_t *pAnim = PTR(const uint16_t, P_ANIM);
  uint32_t *animated = PTR(uint32_t, R_FOREIGN);
  uint32_t *counts = PTR(uint32_t, R_COUNTS);

  const int sortKey = (flags & F_SORT_KEY) != 0;
  const int ySort = (flags & F_Y_SORT) != 0;
  const int bounds = (flags & F_BOUNDS) != 0;
  const int shadows = qShadowH != 0 && (flags & F_NO_CASTERS) == 0;
  /* E-98d: the collect wrote the poses into this queue's columns. */
  const int inQueue = stX == qX;
  /* E-177: with keyed frames, a repaired or advanced texture flags its sprite (the walk may miss after a repair, and the
     full emit then flags it), and a hit rewrites the sprites' keys below. */
  uint32_t *qKey = PTR(uint32_t, Q_KEY);
  /* DX-GPUANIM phase 4: the keyed queue's records, which a hit rewrites from the clocks (a setter's change reached them
     through its flag, a sprite that turned into a record or out of one through a miss). */
  uint32_t *qAnimStart = PTR(uint32_t, Q_ANIM_START);
  uint32_t *qAnimWord = PTR(uint32_t, Q_ANIM_WORD);
  const uint16_t *qRepeatX0 = PTR(const uint16_t, Q_REPEAT_X);
  const uint16_t *qRepeatY0 = PTR(const uint16_t, Q_REPEAT_Y);
  /* N-238: a sprite missing from the queue frame before (the other buffer's) enters the view in this one, and its mark
     sends the statics its row holds, which this buffer's last emit may have left unwritten (K_SKIP): a miss, so the full
     emit writes them. */
  const uint32_t *kSeen = keyed && (flags & F_SEEN) == 0 ? PTR(const uint32_t, K_CHANGE) : 0;
  const uint32_t kNow = t[K_FRAME];
  uint32_t flagged = 0;
  /* DX-ONEPATH: the bits of the words written that differ from the ones overwritten, and a sprite with its own facing. */
  uint32_t differs = 0;
  uint32_t ownFacing = 0;
  /* Rows past the buffer pass the check (the JS reads undefined on both sides of each comparison there)
     and count as other types (their type reads undefined). */
  const uint32_t n = count < maxItems ? count : maxItems;
  uint32_t others = count - n;
  uint32_t repaired = 0;
  uint32_t nAnimated = 0;
  const repair_t repair = {sheetSpan, sheetMap, frameCount, frameStart, sSheet, nSheets, nAnims, qTexture, aLastTex, pFrame,
                           keyed ? sKeyedDirty : 0};
  const int plain = inQueue && !sortKey && !shadows && !kSeen && sDirty;
  if (plain) {
    if (persist_plain(table, n) == PERSIST_MISS) return PERSIST_MISS;
    others += counts[PLAIN_OTHERS];
    repaired = counts[PLAIN_REPAIRED];
    nAnimated = counts[PLAIN_ANIMATED];
    flagged = counts[PLAIN_FLAGGED];
    ownFacing = counts[PLAIN_OWN_FACING];
  }
  for (uint32_t i = plain ? n : 0; i < n; i++) {
    const uint32_t ty = cType[i];
    const int32_t idx = cIndex[i];
    if (pType[i] != ty || pEntity[i] != idx) return PERSIST_MISS;
    if (ty == 6) return PERSIST_MISS;
    if (ty != 0) {
      others++;
      continue;
    }
    if (sDirty && sDirty[idx]) return PERSIST_MISS;
    if (kSeen && kNow - kSeen[K_CHANGE_WORDS * (uint32_t)idx + 2u] > 1u) return PERSIST_MISS;
    if (keyed) flagged |= sKeyedDirty[idx];
    const uint32_t anim = sAnim[idx];
    if (pAnim[i] != anim) return PERSIST_MISS;
    const uint32_t frame = aFrame[idx];
    if (pFrame[i] != frame) {
      if (!repair_row(&repair, i, idx, anim, frame)) return PERSIST_MISS;
      repaired++;
    }
    if (inQueue) {
      if (!sInherit[idx]) {
        qRotC[i] = sRotC[idx];
        qRotS[i] = sRotS[idx];
        ownFacing = 1;
      }
    } else {
      const float rc = sInherit[idx] ? stRc[i] : sRotC[idx];
      const float rs = sInherit[idx] ? stRs[i] : sRotS[idx];
      differs |= word_differs(qX + i, stX + i) | word_differs(qY + i, stY + i) | word_differs(qRotC + i, &rc)
                 | word_differs(qRotS + i, &rs) | word_differs(qZ + i, stZ + i);
      qX[i] = stX[i];
      qY[i] = stY[i];
      qRotC[i] = rc;
      qRotS[i] = rs;
      qZ[i] = stZ[i];
    }
    if (sortKey) {
      const double z = sZ ? (double)sZ[idx] : 0.0;
      const float key = (float)(ySort ? z * band + (double)cY[i] : z);
      differs |= word_differs(qSortKey + i, &key);
      qSortKey[i] = key;
    }
    if (shadows) {
      const int cast = scActive && scActive[idx];
      const float h = cast ? (scH ? or0(scH[idx]) : 0.0f) : 0.0f;
      differs |= word_differs(qShadowH + i, &h);
      qShadowH[i] = h;
      if (qShadowOffX) {
        const float ox = cast ? (scOx ? or0(scOx[idx]) : 0.0f) : 0.0f;
        differs |= word_differs(qShadowOffX + i, &ox);
        qShadowOffX[i] = ox;
      }
      if (qShadowOffY) {
        const float oy = cast ? (scOy ? or0(scOy[idx]) : 0.0f) : 0.0f;
        differs |= word_differs(qShadowOffY + i, &oy);
        qShadowOffY[i] = oy;
      }
    }
    if (sAnimated[idx]) animated[nAnimated++] = i;
  }

  /* Every row passed: the clocks' frames, in row order. */
  uint32_t moved = 0;
  for (uint32_t a = 0; a < nAnimated; a++) {
    const uint32_t i = animated[a];
    const int32_t idx = cIndex[i];
    const uint32_t anim = sAnim[idx];
    const int32_t g = global_anim(sheetSpan, sheetMap, nSheets, sSheet[idx], anim);
    if (g < 0) continue;
    const int32_t fc = (uint32_t)g < nAnims ? frameCount[g] : 1;
    if (fc <= 1) continue;
    /* DX-GPUANIM: the full emit's clock (clock_units, sprite_frame). */
    const uint32_t units = clock_units(clockNow, sStart[idx], sRate[idx]);
    const uint32_t frame = sprite_frame(units, sLoop[idx] == 1, (uint32_t)fc);
    /* DX-GPUANIM phase 4: a record row's frame is the GPU's, so a move flags nothing (sprite_row's rule; a repeating
       sprite keeps its texture). Its record goes with its marks, below. */
    const uint32_t record = qAnimWord && (uint32_t)g <= ANIM_CLIP_MAX
                            && !(qRepeatX0 && qRepeatX0[i] != 0) && !(qRepeatY0 && qRepeatY0[i] != 0);
    if (frame == aFrame[idx]) continue;
    aFrame[idx] = (uint16_t)frame;
    const int32_t tex = frameStart[g] + (int32_t)frame;
    qTexture[i] = (uint32_t)tex;
    if (keyed && !record) __atomic_fetch_or(&sKeyedDirty[idx], (uint8_t)KEYED_DIRTY_TEXTURE, __ATOMIC_SEQ_CST);
    if (aLastTex) aLastTex[idx] = (uint32_t)tex;
    /* This buffer now shows the new frame: its next check needs no repair (E-98g). */
    pFrame[i] = (uint16_t)frame;
    if (bounds) {
      /* Bounds may change (variable frame sizes). */
      const int inRange = tex >= 0 && (uint32_t)tex < nFrames;
      const double w = inRange ? (double)frameW[tex] : 0.0;
      const double h = inRange ? (double)frameH[tex] : 0.0;
      double ax = fabs_d((double)sScaleX[idx]);
      double ay = fabs_d((double)sScaleY[idx]);
      if (ax == 0.0 || ax != ax) ax = 1.0;
      if (ay == 0.0 || ay != ay) ay = 1.0;
      sHalfW[idx] = (float)((w * ax) * 0.5);
      sHalfH[idx] = (float)((h * ay) * 0.5);
    }
    moved++;
  }
  /* E-177: a hit, so the sprites' rows stand as this buffer last held them, keys too: rewritten, a sprite flagged since
     (a repair, an advance, a statics change) marked changed, and a repeating one too (as the full emit marks it: its
     row's tile multiplier is the one this buffer last got, which may be older than the other buffer's). */
  uint32_t marked = 0;
  uint32_t taken = 0;
  const int keys = keyed && ((flags & (F_SEEN | F_MARKS)) != F_SEEN || moved != 0 || repaired != 0
                             || (flagged & (KEYED_DIRTY_STATICS | KEYED_DIRTY_TEXTURE)) != 0);
  if (keys) {
    const uint16_t *qRepeatX = PTR(const uint16_t, Q_REPEAT_X);
    const uint16_t *qRepeatY = PTR(const uint16_t, Q_REPEAT_Y);
    uint32_t *kChange = PTR(uint32_t, K_CHANGE);
    const uint32_t kFrame = t[K_FRAME];
    const uint32_t kSince = t[K_SINCE];
    /* E-312 step 2: a full emit under K_SKIP left an unmarked row's statics unwritten, and a mark here (a flag alone, a
       change after K_SINCE, every row while K_SINCE is 0) sends them: a row marked here gets them from the sprite first,
       as sprite_row writes them (Pixi's keyed pack scatters the words the row holds). */
    const uint32_t kSkip = kChange != 0 && t[K_SKIP] != 0;
    const float *sAlpha = PTR(const float, S_ALPHA);
    const uint32_t *sTint = PTR(const uint32_t, S_TINT);
    const float *sAnchorX = PTR(const float, S_ANCHOR_X);
    const float *sAnchorY = PTR(const float, S_ANCHOR_Y);
    float *qAlpha = PTR(float, Q_ALPHA);
    float *qScaleX = PTR(float, Q_SCALE_X);
    float *qScaleY = PTR(float, Q_SCALE_Y);
    uint32_t *qTint = PTR(uint32_t, Q_TINT);
    float *qAnchorX = PTR(float, Q_ANCHOR_X);
    float *qAnchorY = PTR(float, Q_ANCHOR_Y);
    for (uint32_t i = 0; i < n; i++) {
      if (cType[i] != 0) continue;
      const int32_t idx = cIndex[i];
      uint32_t c = (qRepeatX && qRepeatX[i] != 0) | (qRepeatY && qRepeatY[i] != 0);
      uint32_t texOnly = 0;
      uint32_t d = 0;
      if (sKeyedDirty[idx] & (KEYED_DIRTY_STATICS | KEYED_DIRTY_TEXTURE)) {
        d = __atomic_fetch_and(&sKeyedDirty[idx], (uint8_t)KEYED_DIRTY_LATE, __ATOMIC_SEQ_CST);
        if (d & KEYED_DIRTY_STATICS) __atomic_fetch_or(&sKeyedDirty[idx], (uint8_t)KEYED_DIRTY_LATE, __ATOMIC_SEQ_CST);
        c |= d & KEYED_DIRTY_STATICS;
        texOnly = !c && (d & KEYED_DIRTY_TEXTURE) != 0;
        taken = 1;
      }
      if (kChange) {
        /* E-312: as sprite_row marks it (N-238: the walk missed on a sprite entering the view, so none does here). */
        uint32_t *kc = kChange + K_CHANGE_WORDS * (uint32_t)idx;
        kc[2] = kFrame;
        if (d & KEYED_DIRTY_STATICS) kc[0] = kFrame;
        if (d & KEYED_DIRTY_TEXTURE) kc[1] = kFrame;
        c |= (kSince == 0) | (kc[0] > kSince);
        texOnly = !c && (kc[1] > kSince);
        if (c & kSkip) {
          qAlpha[i] = sAlpha[idx];
          qScaleX[i] = sScaleX[idx];
          qScaleY[i] = sScaleY[idx];
          qTint[i] = sTint[idx];
          qAnchorX[i] = sAnchorX[idx];
          qAnchorY[i] = sAnchorY[idx];
        }
      }
      marked += c | texOnly;
      const uint32_t keyWord = (uint32_t)idx | (c << 31) | (texOnly ? (KEY_CHANGED | KEY_TEX_ONLY) : 0u);
      differs |= qKey[i] ^ keyWord;
      qKey[i] = keyWord;
      /* DX-GPUANIM phase 4: a marked row's record (sprite_row's rule), or 0 for one that shows its texture. */
      if (qAnimWord && (c | texOnly)) {
        const int32_t g = global_anim(sheetSpan, sheetMap, nSheets, sSheet[idx], sAnim[idx]);
        const uint32_t rec = g >= 0 && (uint32_t)g <= ANIM_CLIP_MAX && (uint32_t)g < nAnims && sAnimated[idx]
                             && frameCount[g] > 1 && !(qRepeatX && qRepeatX[i] != 0) && !(qRepeatY && qRepeatY[i] != 0);
        qAnimWord[i] = rec ? ANIM_RECORD | ((uint32_t)g << 16) | half_bits(sRate[idx]) : 0u;
        qAnimStart[i] = rec ? anim_start_word(sStart[idx], sLoop[idx] == 1) : 0u;
      }
    }
  }
  counts[0] = 0; /* was the play-once ends' count: DX-GPUANIM phase 2 gave the ends to the logic side */
  counts[1] = moved;
  counts[2] = repaired;
  counts[3] = (uint32_t)keys;
  counts[4] = marked;
  counts[5] = taken;
  counts[6] = (differs != 0u ? 1u : 0u) | (ownFacing << 1);
  return others;
}

__attribute__((export_name("persist_frame")))
uint32_t persist_frame(uint32_t table, uint32_t count, uint32_t maxItems, uint32_t flags,
                       double deltaSeconds, double band) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  /* E-177: the queue's keys and the sprites' flags are there. */
  if (t[Q_KEY] != 0 && t[S_KEYED_DIRTY] != 0) return persist_walk(table, count, maxItems, flags, deltaSeconds, band, 1);
  return persist_walk(table, count, maxItems, flags, deltaSeconds, band, 0);
}

/* E-557: the sprites of this buffer's remembered rows (`rows` of them) as emitted in queue frame `frame`: what the persist
   frames that left the keys alone did not write, before a frame that reads it. */
__attribute__((export_name("persist_seen")))
void persist_seen(uint32_t table, uint32_t rows, uint32_t frame) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint8_t *pType = PTR(const uint8_t, P_TYPE);
  const int32_t *pEntity = PTR(const int32_t, P_ENTITY);
  uint32_t *kChange = PTR(uint32_t, K_CHANGE);
  if (!kChange) return;
  for (uint32_t i = 0; i < rows; i++) {
    if (pType[i] == 0) kChange[K_CHANGE_WORDS * (uint32_t)pEntity[i] + 2u] = frame;
  }
}

/* N-408: before a full emit of the persist path, the queued sprites' renderDirty taken (an atomic exchange, a full
   barrier, as sprite_row takes keyedDirty) before the emit reads their rows: a setter after that marks its sprite again
   for the next frame. persist_remember cleared them after the emit, so a setter that landed while the emit ran (logic
   writes beside pre-render) lost its mark: this buffer kept the old row on its persist frames while the other, due a
   full emit, drew the new one, frame after frame. Returns 1 when it took one (the other buffer then still shows the old
   columns). */
__attribute__((export_name("persist_take_dirty")))
uint32_t persist_take_dirty(uint32_t table, uint32_t count, uint32_t maxItems) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint8_t *cType = PTR(const uint8_t, C_TYPE);
  const int32_t *cIndex = PTR(const int32_t, C_INDEX);
  uint8_t *sDirty = PTR(uint8_t, S_DIRTY);
  if (!sDirty) return 0;
  const uint32_t n = count < maxItems ? count : maxItems;
  uint32_t taken = 0;
  for (uint32_t i = 0; i < n; i++) {
    if (cType[i] != 0) continue;
    const int32_t idx = cIndex[i];
    if (sDirty[idx] && __atomic_exchange_n(&sDirty[idx], (uint8_t)0, __ATOMIC_SEQ_CST)) taken = 1;
  }
  return taken;
}

/* _rememberType0Set after a full emit: the rows this buffer now holds (persist_take_dirty took the sprites' dirty
   flags before the emit). */
__attribute__((export_name("persist_remember")))
void persist_remember(uint32_t table, uint32_t count, uint32_t maxItems) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint8_t *cType = PTR(const uint8_t, C_TYPE);
  const int32_t *cIndex = PTR(const int32_t, C_INDEX);
  uint8_t *pType = PTR(uint8_t, P_TYPE);
  int32_t *pEntity = PTR(int32_t, P_ENTITY);
  uint16_t *pFrame = PTR(uint16_t, P_FRAME);
  uint16_t *pAnim = PTR(uint16_t, P_ANIM);
  const uint16_t *sAnim = PTR(const uint16_t, S_ANIM);
  const uint16_t *aFrame = PTR(const uint16_t, A_FRAME);
  const uint32_t nEntities = t[A_ENTITIES];

  /* Stores past the buffer are dropped, as the JS's are. */
  const uint32_t n = count < maxItems ? count : maxItems;
  for (uint32_t i = 0; i < n; i++) {
    const uint32_t ty = cType[i];
    const int32_t idx = cIndex[i];
    pType[i] = (uint8_t)ty;
    pEntity[i] = idx;
    /* frameIndex[idx] | 0 for every row; past the column it reads undefined. */
    pFrame[i] = (uint32_t)idx < nEntities ? aFrame[idx] : 0;
    pAnim[i] = ty == 0 ? sAnim[idx] : 0;
  }
}
