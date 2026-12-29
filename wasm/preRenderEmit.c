/* Pre-render's emit (E-76 W4a, E-112): the full emit of PreRenderWorker.emitSpriteQueue
   (src/workers/preRenderWorker.js) for sprite rows (type 0), poses taken from the collector's stash, on a frame the persist check missed. Every column is a byte offset into the
   render-queue memory (src/workers/preRenderEmitClient.js writes the table); 0 marks a column the worker
   does not have. Arithmetic as the JS does it: the sort key in double, the animation clock in float as
   src/util/animationClock.js counts it (DX-GPUANIM), each value stored as the typed array would store it. W4d: bullet and
   (DX-GPUBULLETS: bullets are GPU particles, no queue rows) glow rows (type 3) when LightEmitter is;
   LiquidFun rows (type 7) when its render buffer is. Rows of other types (bullets or glows whose component is
   elsewhere) are listed with the queue row they go to and left for the JS to write; a frame with a LiquidFun row whose
   buffer is elsewhere is declined (0xffffffff) before anything is written. Missing animations come back as a list too:
   the warnings stay JS.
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

/* The column table: EMIT_SLOTS in src/wasm/kernelTables.js, each slot's meaning written there. */
#include "gen/preRenderEmitTable.h"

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
/* E-188, E-194: a keyed LiquidFun particle's record (wasmMemoryMap.js EMIT_KEYED_RECORD_BYTES): scaleX, scaleY, alpha,
   tint and texture as the row got them, two words unused, and the epoch of that emit. */
#define KEYED_RECORD_WORDS 8u
/* E-312, N-238: an entity's change words (K_CHANGE: statics frame, texture frame, last emitted frame), and a keyed
   LiquidFun particle's (LF_CHANGE: record frame, last emitted frame). */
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
/* 2 was a decoration's missing first frame (no decoration rows since DX-GPUDECO), 3 a bullet's (none since
   DX-GPUBULLETS). */
#define WARN_LF_START 4u /* LiquidFun particle: its animation has no first frame */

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
/* The global animation of (sheet, state), or -1: proxyToGlobalAnim?.[sheet]?.[state]. DX-ONEPATH decision 2 (the owner's
   of 2026-12-06): both ids are u16 and the table is a sheet's: span[2 * sheet] its first entry in the sheet map,
   span[2 * sheet + 1] its states (wasmMemoryMap.js emitTextureTablesLayout). */
INLINE int32_t global_anim(const uint32_t *span, const int32_t *map, uint32_t nSheets, uint32_t sheet, uint32_t anim) {
  if (sheet >= nSheets) return -1;
  const uint32_t *s = span + 2u * sheet;
  return anim < s[1] ? map[s[0] + anim] : -1;
}

/* The clock (DX-GPUANIM): CLOCK_MASK, CLOCK_UNITS_MAX, CLOCK_AHEAD_MS, clock_units. */
#include "animClock.h"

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
  uint32_t keyEpoch;
  uint32_t *lfKeyed;
  uint32_t lfKeyBase, lfKeyedCount;
  uint32_t *lfChecked;
  uint32_t lfCmpEpoch;
  /* E-312: the change frames (0 when the scene has none: this frame's changes alone mark a key) and the frames. */
  uint32_t *kChange, *lfChange;
  uint32_t kFrame, kSince, kAll, kSkip;
  uint32_t *warns;
  PieceCols aa, lp;
  const AdobeAsset *dir;
  uint32_t nAssets;
  const uint32_t *lColor;
  const float *lBright, *lRadius, *lGlowOff, *lGlow, *tX, *tY, *lOffX, *lOffY, *tRc, *tRs, *lGlowRadius, *tZ;
  /* N-677: 0, or Transform.lifeEnd; this frame's number. */
  const int32_t *tLifeEnd;
  int32_t drawFrame;
  uint32_t lGlowTex;
  uint32_t lfWhiteTex;
  double poseAlpha;
  const float *lfX, *lfY, *lfScaleX, *lfScaleY, *lfAlpha, *lfBase, *lfRotC, *lfRotS;
  const uint32_t *lfTint;
  const uint16_t *lfTexture;
  const float *lfPrevX, *lfPrevY;
  uint32_t lfPrevCount;
  int sortKey, ySort, tilesDirty, bounds;
  double deltaSeconds, band;
  uint32_t nWarns, tiled;
  /* E-687, E-688: the z words and the turns' words (pose_turn_word) the emit wrote into the queue that the collect did not
     (a copied row's, a sprite's own facing, a halo's, a LiquidFun particle's, a root's) or that it left as they were (a
     recycled row's turn), or-ed: R_COUNTS[7] says which held something (pose_seen). N-722: in one word, the z words in its
     high half (aloft_word), the turns' in its low (turn_word): the row loops hold one register for them, not two. */
  uint64_t poseWords;
} Emit;

INLINE void load_emit(Emit *e, const uint32_t *t, uint32_t flags, double deltaSeconds, double band) {
  e->cType = PTR(const uint8_t, C_TYPE);
  e->cIndex = PTR(const int32_t, C_INDEX);
  e->cY = PTR(const float, C_Y);
  e->stX = PTR(const float, STASH_X);
  e->stY = PTR(const float, STASH_Y);
  e->stRc = PTR(const float, STASH_RC);
  e->stRs = PTR(const float, STASH_RS);
  e->stZ = PTR(const float, STASH_Z);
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
  e->keyEpoch = t[KEY_EPOCH];
  e->lfKeyed = PTR(uint32_t, LF_KEYED);
  e->lfKeyBase = t[LF_KEY_BASE];
  e->lfKeyedCount = t[LF_KEYED_COUNT];
  e->lfChecked = PTR(uint32_t, LF_CHECKED);
  e->lfCmpEpoch = t[LF_CMP_EPOCH];
  e->kChange = PTR(uint32_t, K_CHANGE);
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
  e->tLifeEnd = PTR(const int32_t, T_LIFE_END);
  e->drawFrame = (int32_t)t[E_DRAW_FRAME];
  e->lGlowTex = t[L_GLOW_TEXTURE];
  e->lfWhiteTex = t[LF_WHITE_TEXTURE];
  {
    const double *params = PTR(const double, E_PARAMS);
    e->poseAlpha = params ? params[0] : 0.0;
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
  e->band = band;
  e->nWarns = 0;
  e->tiled = 0;
  e->poseWords = 0;
}

/* A float's bits. */
INLINE uint32_t word_of(float v) {
  uint32_t w;
  __builtin_memcpy(&w, &v, 4);
  return w;
}

/* E-688: 0 for the turn (1, +0) alone: rotC's bits but 1.0f's, or-ed with rotS's. */
INLINE uint32_t pose_turn_word(float c, float s) { return (word_of(c) ^ 0x3f800000u) | word_of(s); }

/* N-722: a pose's words as the emit's poseWords holds them: a z word in the high half, a turn's (pose_turn_word) in the low. */
INLINE uint64_t aloft_word(float z) { return (uint64_t)word_of(z) << 32; }
INLINE uint64_t turn_word(float c, float s) { return (uint64_t)pose_turn_word(c, s); }

/* R_COUNTS[7] (emit_rows, persist_frame): EMIT_ALOFT where a z word written was not +0 (poseWords' high half), EMIT_TURNED
   where a turn was not (1, +0) (its low half); preRenderCollect.c's COLLECT_ALOFT and COLLECT_TURNED, preRenderWorker.js
   POSE_SEEN_*. */
#define EMIT_ALOFT 2u
#define EMIT_TURNED 4u
INLINE uint32_t pose_seen(uint64_t words) {
  return ((words >> 32) != 0u ? EMIT_ALOFT : 0u) | ((uint32_t)words != 0u ? EMIT_TURNED : 0u);
}

/* _writeQueueShadow: entity idx's shadow terms at row out. */
INLINE void queue_shadow(const Emit *e, uint32_t out, int32_t idx) {
  if (!e->qShadowH) return;
  const int cast = e->scActive && e->scActive[idx];
  e->qShadowH[out] = cast ? (e->scH ? or0(e->scH[idx]) : 0.0f) : 0.0f;
  if (e->qShadowOffX) e->qShadowOffX[out] = cast ? (e->scOx ? or0(e->scOx[idx]) : 0.0f) : 0.0f;
  if (e->qShadowOffY) e->qShadowOffY[out] = cast ? (e->scOy ? or0(e->scOy[idx]) : 0.0f) : 0.0f;
}

/* A row that is no tiled sprite, on a queue whose tile columns a repeating sprite wrote (E-102b). */
INLINE void clear_tiles(const Emit *e, uint32_t out) {
  if (e->qRepeatX) e->qRepeatX[out] = 0;
  if (e->qRepeatY) e->qRepeatY[out] = 0;
  if (e->qTileMode) e->qTileMode[out] = 0;
  if (e->qTileOffU) e->qTileOffU[out] = 0;
  if (e->qTileOffV) e->qTileOffV[out] = 0;
  if (e->qTileMulX) e->qTileMulX[out] = 0.0f;
  if (e->qTileMulY) e->qTileMulY[out] = 0.0f;
}

/* The sort key of a sprite or an Adobe root: orderSortKey(yKey, zIndex | 0, ySort, band). */
INLINE double order_key(const Emit *e, uint32_t i, int32_t idx) {
  const double z = e->sZ ? (double)e->sZ[idx] : 0.0;
  return e->ySort ? z * e->band + (double)e->cY[i] : z;
}

/* DX-GPUANIM phase 4: whether sprite idx, of global animation g and repeat counts rx/ry, carries an animation record on
   a keyed queue with records: an animated sprite of a known clip of more than one frame that does not repeat its
   texture. */
INLINE uint32_t sprite_record(const Emit *e, int32_t g, int32_t idx, uint32_t rx, uint32_t ry) {
  return e->qAnimWord != 0 && (uint32_t)g <= ANIM_CLIP_MAX && (uint32_t)g < e->nAnims && e->sAnimated[idx]
         && e->frameCount[g] > 1 && rx == 0 && ry == 0;
}

INLINE void hide_row(const Emit *e, uint32_t out);

/* N-677: whether entity idx's slot may have been recycled after the collect listed it: its life ended in this frame (a
   despawn, and maybe the next spawn, ran on logic's thread since the frame's number was stamped). The row may hold the
   pose the collect stashed for the entity that is gone; the slot's columns are the next one's. (A slot recycled before
   the collect read it is hidden too: the new entity is drawn a frame later.) */
INLINE int recycled(const Emit *e, int32_t idx) { return e->tLifeEnd != 0 && e->tLifeEnd[idx] == e->drawFrame; }

/* N-677: the sprite row of a recycled slot draws nothing this frame (hide_row, no texture, no shadow, type 0), and takes
   no keyed flag nor change frame: the next frame lists the new entity where it is and sends its statics in full. Its turn
   stays as the row held it (E-688: counted, for a row the emit moves up may hold one the collect did not write). */
INLINE void recycled_row(Emit *e, uint32_t out) {
  hide_row(e, out);
  e->poseWords |= turn_word(e->qRotC[out], e->qRotS[out]);
  e->qTexture[out] = INVALID_TEXTURE;
  if (e->qType) e->qType[out] = 0;
  if (e->qShadowH) e->qShadowH[out] = 0.0f;
  if (e->qShadowOffX) e->qShadowOffX[out] = 0.0f;
  if (e->qShadowOffY) e->qShadowOffY[out] = 0.0f;
}

/* Sprite idx's clock moved to frame `frame` of the clip whose first texture is `first`: the frame, and the bounds of its
   picture, which may be another size. */
INLINE void new_frame(const Emit *e, uint32_t idx, int32_t first, int32_t frame) {
  e->aFrame[idx] = (uint16_t)frame;
  if (!e->bounds) return;
  const int32_t texId = first + frame;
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

/* Four entities' values of a column, a lane each: one load where their ids follow each other (`run`, a constant). */
INLINE v128_t four_words(const void *column, const uint32_t *ids, int run) {
  const uint32_t *c = (const uint32_t *)column;
  if (run) return wasm_v128_load(c + ids[0]);
  v128_t v = wasm_v128_load32_zero(c + ids[0]);
  v = wasm_v128_load32_lane(c + ids[1], v, 1);
  v = wasm_v128_load32_lane(c + ids[2], v, 2);
  return wasm_v128_load32_lane(c + ids[3], v, 3);
}

INLINE v128_t four_shorts(const uint16_t *c, const uint32_t *ids, int run) {
  if (run) return wasm_u32x4_load16x4(c + ids[0]);
  v128_t v = wasm_v128_load16_lane(c + ids[0], wasm_i32x4_splat(0), 0);
  v = wasm_v128_load16_lane(c + ids[1], v, 2);
  v = wasm_v128_load16_lane(c + ids[2], v, 4);
  return wasm_v128_load16_lane(c + ids[3], v, 6);
}

INLINE v128_t four_bytes(const uint8_t *c, const uint32_t *ids, int run) {
  if (run) return wasm_u32x4_extend_low_u16x8(wasm_u16x8_extend_low_u8x16(wasm_v128_load32_zero(c + ids[0])));
  v128_t v = wasm_v128_load8_lane(c + ids[0], wasm_i32x4_splat(0), 0);
  v = wasm_v128_load8_lane(c + ids[1], v, 4);
  v = wasm_v128_load8_lane(c + ids[2], v, 8);
  return wasm_v128_load8_lane(c + ids[3], v, 12);
}

/* or0 of four floats: 0, -0 and NaN are not over 0 either way. */
INLINE v128_t four_or0(v128_t v) { return wasm_v128_and(v, wasm_f32x4_gt(wasm_f32x4_abs(v), wasm_f32x4_splat(0.0f))); }

/* Whether a frame's sprite rows may go four at a time (sprite_block): a keyed queue whose unmarked rows leave their statics
   unwritten, no repeating sprite's tiles to clear. */
INLINE int fours(const Emit *e) {
  return e->kSkip && !e->kAll && !e->tilesDirty && e->qKey && e->kChange && e->aLastTex && e->sKeyedDirty && e->qType;
}

/* Sprite rows a block at a time, a few columns a pass, four rows a step. The row writer above reads and writes some forty
   columns a row, more streams than a core's prefetchers follow, and its exchange of a setter's flag waits for every store
   before it: in a game whose other workers had those lines last, a row cost three times what it costs alone. */
#define BLOCK_ROWS 256u
/* A block's key column while it is written: a row sprite_row must write, for one of its sprites has more than its pose, its
   depth and its clock to say; the setters' flags it took (KEY_CHANGED its statics', KEY_TEX_ONLY its texture's); its slot
   recycled since the collect (N-677). Entities stay under 2^24 (a row word's bits). */
#define ROW_ODD 0x20000000u
#define ROW_RECYCLED 0x10000000u
#define ROW_FLAGS 0xf0000000u

/* The first pass: the ids into the key column, with the rows that are odd by a setter's flag (taken here, before any column
   it covers is read, all of a block's together) or a repeat. */
INLINE void block_flags(Emit *e, const uint32_t *ids, uint32_t *keys, uint32_t m, uint64_t runs) {
  uint8_t *dirty = e->sKeyedDirty;
  const uint16_t *rx = e->sRepeatX, *ry = e->sRepeatY;
  for (uint32_t r = 0; r < m; r += RUN, runs >>= 1) {
    const uint32_t *id = ids + r;
    wasm_v128_store(keys + r, wasm_v128_load(id));
    if (runs & 1u) {
      if (((uint64_t)four8(dirty + id[0]) | four16(rx + id[0]) | four16(ry + id[0])) == 0u) continue;
    }
    for (uint32_t j = 0; j < RUN; j++) {
      const uint32_t s = id[j];
      uint32_t odd = (rx[s] | ry[s]) != 0 ? ROW_ODD : 0u;
      if (dirty[s]) {
        if (recycled(e, (int32_t)s)) {
          odd |= ROW_ODD | ROW_RECYCLED;
        } else {
          const uint32_t d = __atomic_exchange_n(&dirty[s], (uint8_t)0, __ATOMIC_SEQ_CST);
          odd |= ROW_ODD | ((d & (KEYED_DIRTY_STATICS | KEYED_DIRTY_LATE)) != 0 ? KEY_CHANGED : 0u)
                 | ((d & KEYED_DIRTY_TEXTURE) != 0 ? KEY_TEX_ONLY : 0u);
        }
      }
      if (odd) keys[r + j] = s | odd;
    }
  }
}

/* The second: the rows odd by K_CHANGE (a change after K_SINCE, or a frame missed), and the others seen in this frame. */
INLINE void block_change(const Emit *e, const uint32_t *ids, uint32_t *keys, uint32_t m, uint64_t runs) {
  const uint32_t since = e->kSince, frame = e->kFrame;
  const v128_t since4 = wasm_i32x4_splat((int32_t)since);
  const v128_t now = wasm_i32x4_splat((int32_t)frame);
  const v128_t one = wasm_i32x4_splat(1);
  const v128_t odd = wasm_i32x4_splat((int32_t)ROW_ODD);
  /* A run's twelve words as they lie: the last emitted frames at 2, 5, 8 and 11. */
  const v128_t seen0 = wasm_i32x4_const(0, 0, -1, 0);
  const v128_t seen1 = wasm_i32x4_const(0, -1, 0, 0);
  const v128_t seen2 = wasm_i32x4_const(-1, 0, 0, -1);
  uint32_t *change = e->kChange;
  for (uint32_t r = 0; r < m; r += RUN, runs >>= 1) {
    const uint32_t *id = ids + r;
    if ((runs & 1u) && !wasm_v128_any_true(wasm_v128_and(wasm_v128_load(keys + r), odd))) {
      uint32_t *k = change + K_CHANGE_WORDS * id[0];
      const v128_t k0 = wasm_v128_load(k), k1 = wasm_v128_load(k + 4), k2 = wasm_v128_load(k + 8);
#define KC_BAD(w, seen) wasm_v128_bitselect(wasm_u32x4_gt(wasm_i32x4_sub(now, w), one), wasm_u32x4_gt(w, since4), seen)
      if (!wasm_v128_any_true(wasm_v128_or(wasm_v128_or(KC_BAD(k0, seen0), KC_BAD(k1, seen1)), KC_BAD(k2, seen2)))) {
        wasm_v128_store(k, wasm_v128_bitselect(now, k0, seen0));
        wasm_v128_store(k + 4, wasm_v128_bitselect(now, k1, seen1));
        wasm_v128_store(k + 8, wasm_v128_bitselect(now, k2, seen2));
        continue;
      }
#undef KC_BAD
    }
    for (uint32_t j = 0; j < RUN; j++) {
      if (keys[r + j] & ROW_ODD) continue;
      uint32_t *k = change + K_CHANGE_WORDS * id[j];
      if ((k[0] > since) | (k[1] > since) | (frame - k[2] > 1u)) keys[r + j] |= ROW_ODD;
      else k[2] = frame;
    }
  }
}

/* The third: each sprite's frame by its clock (its texture's row, what a frame that moved leaves), and the rows odd by it: a
   clip not known, or a texture that marks the key. */
INLINE void block_frames(Emit *e, const uint32_t *ids, uint32_t *keys, uint32_t *textures, uint32_t m, uint64_t runs) {
  const v128_t zero = wasm_i32x4_splat(0);
  const v128_t one = wasm_i32x4_splat(1);
  const v128_t odd = wasm_i32x4_splat((int32_t)ROW_ODD);
  const v128_t clockNow = wasm_i32x4_splat((int32_t)e->clockNow);
  const uint32_t clips = e->nAnims < ANIM_CLIP_MAX + 1u ? e->nAnims : ANIM_CLIP_MAX + 1u;
  /* The clip looked up last: its neighbours often play it too. */
  uint32_t clipOf = 0xffffffffu;
  uint32_t clip = 0;
  for (uint32_t r = 0; r < m; r += RUN, runs >>= 1) {
    const uint32_t *id = ids + r;
    v128_t key = wasm_v128_load(keys + r);
    const int run = (int)(runs & 1u);
#define FOUR_OF(kind, column) (run ? kind(column, id, 1) : kind(column, id, 0))
    const v128_t clipIds = wasm_v128_or(FOUR_OF(four_shorts, e->sSheet), wasm_i32x4_shl(FOUR_OF(four_shorts, e->sAnim), 16));
    uint32_t g[4];
#define CLIP(j) \
    { \
      const uint32_t w = (uint32_t)wasm_i32x4_extract_lane(clipIds, j); \
      if (w != clipOf) { \
        clipOf = w; \
        clip = (uint32_t)global_anim(e->sheetSpan, e->sheetMap, e->nSheets, w & 0xffffu, w >> 16); \
      } \
      g[j] = clip; \
    }
    CLIP(0) CLIP(1) CLIP(2) CLIP(3)
#undef CLIP
    if ((g[0] >= clips) | (g[1] >= clips) | (g[2] >= clips) | (g[3] >= clips)) {
      wasm_v128_store(keys + r, wasm_v128_or(key, odd));
      continue;
    }
    v128_t count = wasm_v128_load32_splat(e->frameCount + g[0]);
    v128_t first = wasm_v128_load32_splat(e->frameStart + g[0]);
    if ((g[1] ^ g[0]) | (g[2] ^ g[0]) | (g[3] ^ g[0])) {
      count = wasm_v128_load32_lane(e->frameCount + g[1], count, 1);
      count = wasm_v128_load32_lane(e->frameCount + g[2], count, 2);
      count = wasm_v128_load32_lane(e->frameCount + g[3], count, 3);
      first = wasm_v128_load32_lane(e->frameStart + g[1], first, 1);
      first = wasm_v128_load32_lane(e->frameStart + g[2], first, 2);
      first = wasm_v128_load32_lane(e->frameStart + g[3], first, 3);
    }
    const v128_t held = FOUR_OF(four_shorts, e->aFrame);
    v128_t plays = wasm_i32x4_gt(count, one);
    v128_t frame = held;
    v128_t bad = zero;
    if (wasm_v128_any_true(plays)) plays = wasm_v128_and(plays, wasm_i32x4_ne(FOUR_OF(four_bytes, e->sAnimated), zero));
    if (wasm_v128_any_true(plays)) {
      /* clock_units and sprite_frame. Under 2^24 frames every step is exact in float32: a quotient short of an integer
         never rounds to it. */
      const v128_t start = FOUR_OF(four_words, e->sStart);
      const v128_t rate = FOUR_OF(four_words, e->sRate);
      v128_t ran = wasm_v128_and(wasm_i32x4_sub(clockNow, start), wasm_i32x4_splat((int32_t)CLOCK_MASK));
      ran = wasm_v128_andnot(ran, wasm_i32x4_gt(ran, wasm_i32x4_splat((int32_t)(CLOCK_MASK - CLOCK_AHEAD_MS))));
      const v128_t u = wasm_f32x4_mul(wasm_f32x4_convert_i32x4(ran), rate);
      const v128_t going = wasm_f32x4_gt(rate, wasm_f32x4_splat(0.0f));
      const v128_t exact = wasm_v128_bitselect(wasm_f32x4_lt(u, wasm_f32x4_splat(16777216.0f)),
                                               wasm_u32x4_lt(start, wasm_i32x4_splat(1 << 24)), going);
      const v128_t units = wasm_v128_bitselect(wasm_i32x4_trunc_sat_f32x4(u), start, going);
      const v128_t whole = wasm_i32x4_trunc_sat_f32x4(
        wasm_f32x4_div(wasm_f32x4_convert_i32x4(units), wasm_f32x4_convert_i32x4(count)));
      const v128_t wrapped = wasm_i32x4_sub(units, wasm_i32x4_mul(whole, count));
      const v128_t last = wasm_i32x4_min(units, wasm_i32x4_sub(count, one));
      const v128_t loops = wasm_i32x4_eq(FOUR_OF(four_bytes, e->sLoop), one);
      frame = wasm_v128_bitselect(wasm_v128_bitselect(wrapped, last, loops), held, plays);
      /* Without records a frame the clock moved is a mark. */
      bad = e->qAnimWord ? wasm_v128_andnot(plays, exact) : plays;
    }
    const v128_t tex = wasm_i32x4_add(first, frame);
    const v128_t drawn = FOUR_OF(four_words, e->aLastTex);
#undef FOUR_OF
    const v128_t moved = wasm_i32x4_ne(drawn, tex);
    wasm_v128_store(textures + r, tex);
    const v128_t stepped = wasm_i32x4_ne(frame, held);
    if (!wasm_v128_any_true(wasm_v128_or(wasm_v128_or(moved, stepped), wasm_v128_or(bad, wasm_i32x4_ge(held, count))))) continue;
    /* What marks a key: another texture than the last drawn that is no other frame of the same clip playing. And a still
       sprite's frame past its clip, which starts it over. */
    const v128_t sameClip = wasm_v128_and(plays, wasm_u32x4_lt(wasm_i32x4_sub(drawn, first), count));
    bad = wasm_v128_or(bad, wasm_v128_or(wasm_v128_andnot(moved, sameClip), wasm_v128_andnot(wasm_i32x4_ge(held, count), plays)));
    if (wasm_v128_any_true(bad)) {
      key = wasm_v128_or(key, wasm_v128_and(bad, odd));
      wasm_v128_store(keys + r, key);
    }
    const uint32_t good = ~(uint32_t)wasm_i32x4_bitmask(wasm_i32x4_shl(key, 2));
    const uint32_t turned = wasm_i32x4_bitmask(stepped) & good;
    if (turned & 1u) new_frame(e, id[0], wasm_i32x4_extract_lane(first, 0), wasm_i32x4_extract_lane(frame, 0));
    if (turned & 2u) new_frame(e, id[1], wasm_i32x4_extract_lane(first, 1), wasm_i32x4_extract_lane(frame, 1));
    if (turned & 4u) new_frame(e, id[2], wasm_i32x4_extract_lane(first, 2), wasm_i32x4_extract_lane(frame, 2));
    if (turned & 8u) new_frame(e, id[3], wasm_i32x4_extract_lane(first, 3), wasm_i32x4_extract_lane(frame, 3));
    const uint32_t other = wasm_i32x4_bitmask(moved) & good;
    if (other & 1u) wasm_v128_store32_lane(e->aLastTex + id[0], tex, 0);
    if (other & 2u) wasm_v128_store32_lane(e->aLastTex + id[1], tex, 1);
    if (other & 4u) wasm_v128_store32_lane(e->aLastTex + id[2], tex, 2);
    if (other & 8u) wasm_v128_store32_lane(e->aLastTex + id[3], tex, 3);
  }
}

/* The rest, for every row of the block, odd or not: the depth, the pose where the collect did not write it into the queue
   (`inq`: it did), a sprite's own facing, the shadow terms, the alpha and the scale. */
INLINE void block_columns(Emit *e, const uint32_t *ids, uint32_t i, uint32_t out, uint32_t m, uint64_t runs, const int inq) {
  const v128_t zero = wasm_i32x4_splat(0);
#define EACH_FOUR(r) uint64_t left = runs; for (uint32_t r = 0; r < m; r += RUN, left >>= 1)
#define FOUR_OF(kind, column) ((left & 1u) ? kind(column, ids + r, 1) : kind(column, ids + r, 0))
  /* orderSortKey, in doubles where a sprite has a zIndex (its band times 0 is nothing). */
  if (e->sortKey) {
    EACH_FOUR(r) {
      const v128_t y = wasm_v128_load(e->cY + i + r);
      v128_t key = e->ySort ? wasm_f32x4_add(y, wasm_f32x4_splat(0.0f)) : zero;
      const v128_t z = e->sZ ? FOUR_OF(four_shorts, (const uint16_t *)e->sZ) : zero;
      if (wasm_v128_any_true(z)) {
        const v128_t zi = wasm_i32x4_shr(wasm_i32x4_shl(z, 16), 16);
        if (e->ySort) {
          const v128_t band = wasm_f64x2_splat(e->band);
          const v128_t lo = wasm_f64x2_add(wasm_f64x2_mul(wasm_f64x2_convert_low_i32x4(zi), band), wasm_f64x2_promote_low_f32x4(y));
          const v128_t hi = wasm_f64x2_add(wasm_f64x2_mul(wasm_f64x2_convert_low_i32x4(wasm_i32x4_shuffle(zi, zi, 2, 3, 2, 3)), band),
                                           wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(y, y, 2, 3, 2, 3)));
          key = wasm_i32x4_shuffle(wasm_f32x4_demote_f64x2_zero(lo), wasm_f32x4_demote_f64x2_zero(hi), 0, 1, 4, 5);
        } else {
          key = wasm_f32x4_convert_i32x4(zi);
        }
      }
      wasm_v128_store(e->qSortKey + out + r, key);
    }
  }
  if (!inq) {
    v128_t up = zero;
    for (uint32_t r = 0; r < m; r += RUN) {
      const v128_t z = wasm_v128_load(e->stZ + i + r);
      up = wasm_v128_or(up, z);
      wasm_v128_store(e->qX + out + r, wasm_v128_load(e->stX + i + r));
      wasm_v128_store(e->qY + out + r, wasm_v128_load(e->stY + i + r));
      wasm_v128_store(e->qZ + out + r, z);
    }
    e->poseWords |= (uint64_t)wasm_v128_any_true(up) << 32;
  }
  {
    v128_t turned = zero;
    EACH_FOUR(r) {
      const v128_t own = wasm_i32x4_eq(FOUR_OF(four_bytes, e->sInherit), zero);
      const int owns = wasm_v128_any_true(own);
      if (inq && !owns) continue;
      v128_t rc = wasm_v128_load(inq ? e->qRotC + out + r : e->stRc + i + r);
      v128_t rs = wasm_v128_load(inq ? e->qRotS + out + r : e->stRs + i + r);
      if (owns) {
        rc = wasm_v128_bitselect(FOUR_OF(four_words, e->sRotC), rc, own);
        rs = wasm_v128_bitselect(FOUR_OF(four_words, e->sRotS), rs, own);
      }
      wasm_v128_store(e->qRotC + out + r, rc);
      wasm_v128_store(e->qRotS + out + r, rs);
      const v128_t turn = wasm_v128_or(wasm_v128_xor(rc, wasm_i32x4_const_splat(0x3f800000)), rs);
      turned = wasm_v128_or(turned, inq ? wasm_v128_and(turn, own) : turn);
    }
    e->poseWords |= (uint64_t)wasm_v128_any_true(turned);
  }
  /* queue_shadow_k. */
  if (e->qShadowH) {
    const int casts = e->scActive && e->scH && e->scOx && e->scOy;
    EACH_FOUR(r) {
      v128_t h = zero, x = zero, y = zero;
      if (casts) {
        const v128_t cast = wasm_i32x4_ne(FOUR_OF(four_bytes, e->scActive), zero);
        h = wasm_v128_and(four_or0(FOUR_OF(four_words, e->scH)), cast);
        x = wasm_v128_and(four_or0(FOUR_OF(four_words, e->scOx)), cast);
        y = wasm_v128_and(four_or0(FOUR_OF(four_words, e->scOy)), cast);
      }
      wasm_v128_store(e->qShadowH + out + r, h);
      wasm_v128_store(e->qShadowOffX + out + r, x);
      wasm_v128_store(e->qShadowOffY + out + r, y);
    }
  }
  {
    EACH_FOUR(r) {
      wasm_v128_store(e->qAlpha + out + r, FOUR_OF(four_words, e->sAlpha));
      wasm_v128_store(e->qScaleX + out + r, FOUR_OF(four_words, e->sScaleX));
      wasm_v128_store(e->qScaleY + out + r, FOUR_OF(four_words, e->sScaleY));
    }
  }
  for (uint32_t r = 0; r < m; r += RUN) __builtin_memset(e->qType + out + r, 0, 4);
#undef FOUR_OF
#undef EACH_FOUR
}

/* sprite_row for the sprites from collector row i on, at queue rows from out on, while they are sprites one after the other:
   a multiple of four, at most BLOCK_ROWS and `most`; returns how many. But for the odd ones (ROW_ODD in the key column),
   which the caller writes with sprite_row, every word is the one sprite_row writes. `inq` as sprite_row's. */
INLINE uint32_t sprite_block(Emit *e, uint32_t i, uint32_t out, uint32_t most, const int inq) {
  const uint32_t end = most < BLOCK_ROWS ? most & ~(RUN - 1u) : BLOCK_ROWS;
  const uint32_t *ids = (const uint32_t *)e->cIndex + i;
  /* A bit for each four whose ids follow each other. */
  uint64_t runs = 0;
  uint32_t m = 0;
  for (; m < end && four8(e->cType + i + m) == 0u; m += RUN) {
    const uint64_t run = (uint64_t)wasm_i32x4_all_true(wasm_i32x4_eq(wasm_v128_load(ids + m), run_of(ids[m])));
    runs |= run << (m >> 2);
  }
  if (m == 0u) return 0;
  block_flags(e, ids, e->qKey + out, m, runs);
  block_change(e, ids, e->qKey + out, m, runs);
  block_frames(e, ids, e->qKey + out, e->qTexture + out, m, runs);
  block_columns(e, ids, i, out, m, runs, inq);
  return m;
}

/* The odd ones of four rows whose keys are at `keys`, a bit each. */
INLINE uint32_t odd_rows(const uint32_t *keys) { return wasm_i32x4_bitmask(wasm_i32x4_shl(wasm_v128_load(keys), 2)); }

/* emitSpriteQueue's sprite branch: collector row i at queue row out. E-320: with `inq` (a constant) the stash is this
   queue's pose columns and out is i (E-98d), so the pose is already in the row: only a rotation of the sprite's own is
   written. `blocked` (a constant): an odd row of a block, whose key holds the flags block_flags took. */
INLINE void sprite_row(Emit *e, uint32_t i, uint32_t out, int inq, int blocked) {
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
  if (blocked) {
    const uint32_t state = e->qKey[out];
    if ((state & ROW_RECYCLED) || recycled(e, idx)) {
      /* Recycled since the flags were taken: they are the new entity's (or were the old one's), for the frame that draws it. */
      if (state & (KEY_CHANGED | KEY_TEX_ONLY)) {
        const uint8_t back = (uint8_t)(((state & KEY_CHANGED) != 0 ? KEYED_DIRTY_STATICS : 0u)
                                       | ((state & KEY_TEX_ONLY) != 0 ? KEYED_DIRTY_TEXTURE : 0u));
        __atomic_fetch_or(&e->sKeyedDirty[idx], back, __ATOMIC_SEQ_CST);
      }
      recycled_row(e, out);
      return;
    }
    changed = state >> 31;
    texSet = (state >> 30) & 1u;
    texMoved = texSet;
  } else if (e->sKeyedDirty && e->sKeyedDirty[idx]) {
    /* N-677: a spawn sets the flag, so a slot recycled since the collect is found here, off the rows that changed
       nothing. Before the flag is taken: it stays for the frame that draws the new entity. */
    if (recycled(e, idx)) {
      recycled_row(e, out);
      return;
    }
    const uint32_t d = __atomic_exchange_n(&e->sKeyedDirty[idx], (uint8_t)0, __ATOMIC_SEQ_CST);
    changed = (d & (KEYED_DIRTY_STATICS | KEYED_DIRTY_LATE)) != 0;
    texSet = (d & KEYED_DIRTY_TEXTURE) != 0;
    texMoved = texSet;
  } else if (!e->sKeyedDirty && recycled(e, idx)) {
    /* A queue without keyed flags tests every row (none in the copy with every column). */
    recycled_row(e, out);
    return;
  }
  /* E-312: the frame this sprite's statics changed in, now; its key is marked for a change after K_SINCE. N-238: the
     frame it enters the view in too (missing from the queue frame before). */
  uint32_t *kc = e->qKey && e->kChange ? e->kChange + K_CHANGE_WORDS * (uint32_t)idx : 0;
  if (kc) {
    const uint32_t seen = kc[2];
    kc[2] = e->kFrame;
    if (changed | (e->kFrame - seen > 1u)) kc[0] = e->kFrame;
  }
  const uint32_t lastTex = e->qKey && e->aLastTex ? e->aLastTex[idx] : 0;
  if (e->sortKey) e->qSortKey[out] = (float)order_key(e, i, idx);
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
  queue_shadow(e, out, idx);
  const uint32_t rx = e->sRepeatX[idx];
  const uint32_t ry = e->sRepeatY[idx];
  /* E-312 step 2: an unmarked keyed row's tint and anchor are read by no one when K_SKIP says so: they stay unwritten.
     The same test marks the key below (a change after K_SINCE, every row while K_SINCE is 0, a repeating sprite). Its
     alpha and scale are written every frame: the GPU queue's per-row passes read them by queue row, which holds another
     entity from one frame to the next (the sun's and the lamps' keyed casters take a frame's mirror from the scale's
     sign: gpuPack.c casters_keyed_scan; the opaque pass takes the opaque rows by alpha and their cover by scale:
     opaque_keyed_rows). Left unwritten they held whatever sprite this buffer last put in that row: a mirrored tree's
     sun shadow came out unmirrored in one buffer and mirrored in the other, every other frame. */
  const int statics = !e->kSkip || !kc || changed || e->kAll || kc[0] > e->kSince || rx != 0 || ry != 0;
  e->qAlpha[out] = e->sAlpha[idx];
  if (rx != 0 || ry != 0) {
    e->tiled = 1;
    if (e->qRepeatX) e->qRepeatX[out] = (uint16_t)rx;
    if (e->qRepeatY) e->qRepeatY[out] = (uint16_t)ry;
    /* writeEntityTileFields */
    const uint32_t mode = e->sTileMode[idx];
    if (e->qTileMode) e->qTileMode[out] = (uint8_t)mode;
    if (e->qTileOffU) e->qTileOffU[out] = e->sTileOffU[idx];
    if (e->qTileOffV) e->qTileOffV[out] = e->sTileOffV[idx];
    double mx = 0.0;
    double my = 0.0;
    if (rx > 0) mx = mode == TILE_MODE_LOCAL ? -((double)e->sHalfW[idx] * 2.0) / (double)rx : 1.0 / (double)rx;
    if (ry > 0) my = mode == TILE_MODE_LOCAL ? -((double)e->sHalfH[idx] * 2.0) / (double)ry : 1.0 / (double)ry;
    if (e->qTileMulX) e->qTileMulX[out] = (float)mx;
    if (e->qTileMulY) e->qTileMulY[out] = (float)my;
  } else if (e->tilesDirty) {
    if (e->qRepeatX) e->qRepeatX[out] = 0;
    if (e->qRepeatY) e->qRepeatY[out] = 0;
    if (e->qTileOffU) e->qTileOffU[out] = 0;
    if (e->qTileOffV) e->qTileOffV[out] = 0;
    if (e->qTileMulX) e->qTileMulX[out] = 0.0f;
    if (e->qTileMulY) e->qTileMulY[out] = 0.0f;
  }
  if (!inq) {
    const float z = e->stZ[i];
    e->qX[out] = x;
    e->qY[out] = y;
    e->qZ[out] = z;
    e->poseWords |= aloft_word(z);
  }
  if (!inq || !inherit) {
    e->qRotC[out] = rc;
    e->qRotS[out] = rs;
    e->poseWords |= turn_word(rc, rs);
  }
  e->qScaleX[out] = e->sScaleX[idx];
  e->qScaleY[out] = e->sScaleY[idx];
  if (statics) {
    e->qTint[out] = e->sTint[idx];
    e->qAnchorX[out] = e->sAnchorX[idx];
    e->qAnchorY[out] = e->sAnchorY[idx];
  }
  if (e->qType) e->qType[out] = 0;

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
        new_frame(e, (uint32_t)idx, known ? e->frameStart[g] : 0, (int32_t)frame);
        texMoved = 1;
      }
    } else if ((int32_t)e->aFrame[idx] >= fc) {
      e->aFrame[idx] = 0;
      texMoved = 1;
    }
    if (known) {
      tex = (uint32_t)(e->frameStart[g] + (int32_t)e->aFrame[idx]);
      if (e->aLastTex) e->aLastTex[idx] = tex;
    } else {
      e->warns[2 * e->nWarns] = (uint32_t)idx;
      e->warns[2 * e->nWarns + 1] = WARN_NO_START;
      e->nWarns++;
    }
  } else {
    /* Never reuse a stale last texture (pool recycle, spawn before setSprite). */
    if (e->aLastTex) e->aLastTex[idx] = INVALID_TEXTURE;
    if (sheet) {
      e->warns[2 * e->nWarns] = (uint32_t)idx;
      e->warns[2 * e->nWarns + 1] = WARN_NO_ANIM;
      e->nWarns++;
    }
  }
  e->qTexture[out] = tex;
  /* A repeating sprite is always flagged: its local tile multiplier follows the frame size the clock changes for the
     next frame. */
  if (e->qKey) {
    const uint32_t moved = e->aLastTex && lastTex != tex;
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
    if (kc) {
      if (texMark) kc[1] = e->kFrame;
      full |= e->kAll | (kc[0] > e->kSince);
      texOnly = !full && (kc[1] > e->kSince);
    }
    e->qKey[out] = (uint32_t)idx | (full << 31) | (texOnly ? (KEY_CHANGED | KEY_TEX_ONLY) : 0u);
    /* DX-GPUANIM phase 4: the record goes with a mark only. Pixi's keyed pack reads it for the rows it sends (a marked
       key), and takes it from entities' keys alone; written on every row, its two columns cost the emit 13 % (it is
       bound by its stores). */
    if (e->qAnimWord && (full | texOnly)) {
      if (record == 2) record = sprite_record(e, g, idx, rx, ry);
      e->qAnimWord[out] = record ? ANIM_RECORD | ((uint32_t)g << 16) | half_bits(e->sRate[idx]) : 0u;
      e->qAnimStart[out] = record ? anim_start_word(e->sStart[idx], e->sLoop[idx] == 1) : 0u;
    }
  }
}

/* What emitSpriteQueue writes first on a row that is no sprite and casts no shadow (a LiquidFun particle): the sort key
   with z 0 (_orderKey), the tile columns cleared, the shadow terms zeroed. */
INLINE void plain_head(const Emit *e, uint32_t i, uint32_t out) {
  if (e->sortKey) e->qSortKey[out] = (float)(e->ySort ? 0.0 * e->band + (double)e->cY[i] : 0.0);
  if (e->tilesDirty) clear_tiles(e, out);
  if (e->qShadowH) e->qShadowH[out] = 0.0f;
  if (e->qShadowOffX) e->qShadowOffX[out] = 0.0f;
  if (e->qShadowOffY) e->qShadowOffY[out] = 0.0f;
}

/* E-312: whether a keyed LiquidFun particle's key is marked (`changed`: its record moved in this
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

/* A row that draws nothing, parked off screen; its other columns keep what they held. */
INLINE void hide_row(const Emit *e, uint32_t out) {
  if (e->qKey) e->qKey[out] = KEY_NONE;
  e->qAlpha[out] = 0.0f;
  e->qScaleX[out] = 0.0f;
  e->qScaleY[out] = 0.0f;
  e->qX[out] = -10000.0f;
  e->qY[out] = -10000.0f;
  e->qZ[out] = 0.0f;
}

/* emitSpriteQueue's glow branch (type 3): collector row i, light entity cIndex[i], at queue row out. Its sort key
   takes the entity's z (_orderKey), as a sprite's does. pre-render's _glowLayerAlpha is always 1, so the sprite
   mode's alpha product is the stored alpha. N-678: the light's entity where it is drawn this frame, the pose the collect
   stashed in row i (preRenderWorker.js _drawnPose: its sprite's collected pose), not Transform read again: logic and
   physics run beside the emit, and a halo read from them stood a frame ahead of its sprite. Read before any column of
   row out is written (out may be i, the stash this queue's own pose columns). N-677: the light's slot recycled since the
   collect hides it (recycled). */
INLINE void glow_row(Emit *e, uint32_t i, uint32_t out) {
  const int32_t idx = e->cIndex[i];
  const double px = (double)e->stX[i];
  const double py = (double)e->stY[i];
  const double c = (double)e->stRc[i];
  const double s = (double)e->stRs[i];
  const float pz = e->stZ[i];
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
  if ((ownRadius ? scale < 0.01 : wide < 0.1) || glowAlpha < 0.001 || recycled(e, idx)) {
    hide_row(e, out);
  } else {
    const double ox = (double)e->lOffX[idx];
    const double oy = (double)e->lOffY[idx];
    /* DX-GLOWRADIUS: at its light's foot, so its pixel depth is its lamp's (a person just behind the lamp stays behind
       its halo); glowOffsetY lifts the picture through its anchor (the quad is 2 * GRADIENT_RADIUS * scale tall). */
    e->qX[out] = (float)(px + ox * c - oy * s);
    e->qY[out] = (float)(py + ox * s + oy * c);
    anchorY = 0.5 - (double)or0(e->lGlowOff[idx]) / (2.0 * GRADIENT_RADIUS * scale);
    e->qScaleX[out] = (float)scale;
    e->qScaleY[out] = (float)scale;
    e->qAlpha[out] = (float)glowAlpha;
    e->qTint[out] = e->lColor[idx];
  }
  e->qRotC[out] = 1.0f;
  e->qRotS[out] = 0.0f;
  e->qZ[out] = pz;
  e->poseWords |= aloft_word(pz);
  /* E-498, E-547: every halo draws the compact glow (its visible part fills the quad). */
  e->qTexture[out] = e->lGlowTex;
  e->qAnchorX[out] = 0.5f;
  e->qAnchorY[out] = (float)anchorY;
  if (e->qType) e->qType[out] = 3;
  if (e->qKey) e->qKey[out] = KEY_NONE;
}

/* E-194: a LiquidFun row's key: its particle index past the decorations' keys, with KEY_CHANGED when the statics its row
   got differ from the record of the ones that index last emitted, or the record is from an earlier epoch (a resync, or
   never emitted: the records start at zero and the epochs at 1); the record then takes this row's.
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
  uint32_t *r = e->lfKeyed + (uint32_t)idx * KEYED_RECORD_WORDS;
  const uint32_t tint = e->qTint[out];
  const uint32_t tex = e->qTexture[out];
  const uint32_t changed = (r[0] != sx.u) | (r[1] != sy.u) | (r[2] != al.u) | (r[3] != tint) | (r[4] != tex)
                           | (r[7] != e->keyEpoch);
  if (changed) {
    r[0] = sx.u;
    r[1] = sy.u;
    r[2] = al.u;
    r[3] = tint;
    r[4] = tex;
    r[7] = e->keyEpoch;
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
  const float rc = e->lfRotC[idx];
  const float rs = e->lfRotS[idx];
  e->qRotC[out] = rc;
  e->qRotS[out] = rs;
  e->poseWords |= turn_word(rc, rs);
  e->qTint[out] = e->lfTint[idx];
  const uint32_t a = e->lfTexture[idx];
  uint32_t tex = INVALID_TEXTURE;
  if (a == 0) {
    tex = e->lfWhiteTex;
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
  /* N-677: the slot recycled since the collect: no row this frame (held back, as below). */
  if (recycled(e, idx)) return w;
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
  const float z = e->stZ[i];
  const float rc = (float)(poseC * ac - poseS * asn);
  const float rs = (float)(poseS * ac + poseC * asn);
  e->qX[w] = e->stX[i];
  e->qY[w] = e->stY[i];
  e->qZ[w] = z;
  e->qRotC[w] = rc;
  e->qRotS[w] = rs;
  e->poseWords |= aloft_word(z) | turn_word(rc, rs);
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
   columns. Both are constants, so each copy carries no test of them. Returns how many rows it listed for the JS. */
INLINE uint32_t rows_in_place(Emit *e, uint32_t n, uint32_t *foreign, int othersOnly, int inq) {
  const uint8_t *cType = e->cType;
  uint32_t nForeign = 0;
  for (uint32_t i = 0; i < n; i++) {
    const uint8_t ty = cType[i];
    if (ty == 0) {
      if (!othersOnly) sprite_row(e, i, i, inq, 0);
    } else if (ty == 3 && e->lColor) {
      glow_row(e, i, i);
    } else if (ty == 7) {
      lf_row(e, i, i);
    } else {
      foreign[2 * nForeign] = i;
      foreign[2 * nForeign + 1] = i;
      nForeign++;
    }
  }
  return nForeign;
}

/* rows_in_place for a frame with the poses in the queue, its sprites a block at a time (sprite_block). */
INLINE uint32_t rows_by_four(Emit *e, uint32_t n, uint32_t *foreign) {
  const uint8_t *cType = e->cType;
  uint32_t nForeign = 0;
  uint32_t i = 0;
  while (i < n) {
    const uint32_t m = sprite_block(e, i, i, n - i, 1);
    if (m) {
      for (const uint32_t end = i + m; i < end; i += RUN) {
        for (uint32_t odd = odd_rows(e->qKey + i); odd; odd &= odd - 1u) {
          const uint32_t r = i + (uint32_t)__builtin_ctz(odd);
          sprite_row(e, r, r, 1, 1);
        }
      }
      continue;
    }
    /* Four rows that are not four sprites. */
    const uint32_t end = n - i < RUN ? n : i + RUN;
    for (; i < end; i++) {
      const uint8_t ty = cType[i];
      if (ty == 0) {
        sprite_row(e, i, i, 1, 0);
      } else if (ty == 3 && e->lColor) {
        glow_row(e, i, i);
      } else if (ty == 7) {
        lf_row(e, i, i);
      } else {
        foreign[2 * nForeign] = i;
        foreign[2 * nForeign + 1] = i;
        nForeign++;
      }
    }
  }
  return nForeign;
}

/* no_builtin("memset"): clang would turn short column fills into memory.fill, a C call in V8; __builtin_memset still
   makes one where it is meant. */
__attribute__((export_name("emit_rows"), no_builtin("memset")))
uint32_t emit_rows(uint32_t table, uint32_t count, uint32_t maxItems, uint32_t flags,
                   double deltaSeconds, double band) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  Emit e;
  load_emit(&e, t, flags, deltaSeconds, band);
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
    nForeign = rows_in_place(&e, n, foreign, 1, 0);
    w = n;
  } else if (!roots) {
    if (inQueue && fours(&e)) nForeign = rows_by_four(&e, n, foreign);
    else if (inQueue) nForeign = rows_in_place(&e, n, foreign, 0, 1);
    else nForeign = rows_in_place(&e, n, foreign, 0, 0);
    w = n;
  } else {
    /* emitSpriteQueue's loop: until the collector or the queue runs out (the collector holds at most maxItems). */
    w = 0;
    const int byFour = fours(&e);
    for (uint32_t i = 0; i < n && w < maxItems; i++) {
      if (byFour) {
        const uint32_t m = sprite_block(&e, i, w, maxItems - w < n - i ? maxItems - w : n - i, 0);
        if (m) {
          for (uint32_t r = 0; r < m; r += RUN) {
            for (uint32_t odd = odd_rows(e.qKey + w + r); odd; odd &= odd - 1u) {
              const uint32_t j = r + (uint32_t)__builtin_ctz(odd);
              sprite_row(&e, i + j, w + j, 0, 1);
            }
            if (e.qPieces) __builtin_memset(e.qPieces + w + r, 0, 4);
          }
          i += m - 1u;
          w += m;
          continue;
        }
      }
      const uint8_t ty = cType[i];
      if (ty == 6) {
        const double sk = e.sortKey ? order_key(&e, i, e.cIndex[i]) : (double)e.cY[i];
        w = adobe_root(&e, i, w, sk);
        continue;
      }
      if (ty == 0) {
        sprite_row(&e, i, w, 0, 0);
      } else if (ty == 3 && e.lColor) {
        glow_row(&e, i, w);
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
  counts[7] = pose_seen(e.poseWords);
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
   (K_CHANGE's third word) stays behind until persist_seen or the next pass over the keys. E-727: a sprite whose frame the
   GPU picks (gpu_frame) gets no flag from the walk when its clock moves the frame, nor when the frame is repaired in this
   buffer: a scene whose animations just play leaves the keys too.
   Returns PERSIST_MISS or the rows of other types; R_COUNTS gets [0 (the play-once ends' slot, DX-GPUANIM phase 2),
   sprites whose frame moved, repairs, whether the keys were written, the rows marked, whether a flag was
   taken, DX-ONEPATH's word, E-687/E-688's pose_seen]. DX-ONEPATH: counts[6] is 0 when every word the walk wrote (the poses it copies, the sort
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
/* What a moved frame's texture is found by, and where it goes (keyedDirty 0 without keyed frames); what says whose frame the
   GPU picks (gpu_frame: animWord 0 on a queue without records). */
typedef struct {
  const uint32_t *sheetSpan;
  const int32_t *sheetMap, *frameCount, *frameStart;
  const uint16_t *sheet;
  uint32_t sheets, anims;
  uint32_t *texture, *lastTexture;
  uint16_t *pFrame;
  uint8_t *keyedDirty;
  const uint8_t *animated;
  const uint32_t *animWord;
  const uint16_t *repeatX, *repeatY;
} repair_t;

/* E-727: whether the GPU picks the frame of sprite idx, which plays clip g (a known one), from the record its statics hold
   already: sprite_record's rule, and the last texture written for it one of the clip's frames. (Another says the clip was
   written without a setter, so the record is an older clip's: sprite_row marks that one too.) Read before that texture is
   written again. Such a sprite's texture and frame are the CPU readers' alone. */
INLINE int gpu_frame(const repair_t *k, int32_t idx, int32_t g) {
  if (!k->animWord || (uint32_t)g > ANIM_CLIP_MAX || !k->animated[idx] || k->frameCount[g] <= 1) return 0;
  if ((k->repeatX[idx] | k->repeatY[idx]) != 0) return 0;
  return !k->lastTexture || (uint32_t)((int32_t)k->lastTexture[idx] - k->frameStart[g]) < (uint32_t)k->frameCount[g];
}

/* Sprite idx's keyed flag set by the walk itself (the texture its statics hold is not its frame's now), and in *flagged, which
   sends this frame's hit over the keys: they take it. */
INLINE void flag_texture(const repair_t *k, int32_t idx, uint32_t *flagged) {
  __atomic_fetch_or(&k->keyedDirty[idx], (uint8_t)KEYED_DIRTY_TEXTURE, __ATOMIC_SEQ_CST);
  *flagged |= KEYED_DIRTY_TEXTURE;
}

/* E-98g: row i, whose sprite idx shows another frame than this buffer holds, gets that frame's texture. 0 when the full emit
   must decide (no animation, or a frame past its end). */
INLINE int repair_row(const repair_t *k, uint32_t i, int32_t idx, uint32_t anim, uint32_t frame, uint32_t *flagged) {
  const int32_t g = global_anim(k->sheetSpan, k->sheetMap, k->sheets, k->sheet[idx], anim);
  if (g < 0 || (uint32_t)g >= k->anims) return 0;
  if ((int32_t)frame >= k->frameCount[g]) return 0;
  if (k->keyedDirty && !gpu_frame(k, idx, g)) flag_texture(k, idx, flagged);
  const uint32_t tex = (uint32_t)(k->frameStart[g] + (int32_t)frame);
  k->texture[i] = tex;
  if (k->lastTexture) k->lastTexture[idx] = tex;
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
enum { PLAIN_OTHERS, PLAIN_REPAIRED, PLAIN_ANIMATED, PLAIN_FLAGGED, PLAIN_OWN_FACING, PLAIN_TURNED };

/* N-722: in the persist walks' pose word, a sprite drawn with its own facing (the high half, where no z is written: the
   collect wrote the poses into the queue). */
#define OWN_FACING ((uint64_t)1 << 32)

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
                           PTR(uint32_t, Q_TEXTURE), PTR(uint32_t, A_LAST_TEX), pFrame, sKeyedDirty, sAnimated,
                           PTR(const uint32_t, Q_ANIM_WORD), PTR(const uint16_t, S_REPEAT_X), PTR(const uint16_t, S_REPEAT_Y)};
  uint32_t others = 0;
  uint32_t repaired = 0;
  uint32_t nAnimated = 0;
  uint32_t flagged = 0;
  /* E-688: the own facings' turns written (turn_word), or-ed, with OWN_FACING where there was one (N-722: the walk's
     ownFacing, in the same register). */
  uint64_t facing = 0;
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
        if (!repair_row(&repair, i, idx, anim, frame, &flagged)) return PERSIST_MISS;
        repaired++;
      }
      if (!sInherit[idx]) {
        const float rc = PTR(const float, S_ROT_C)[idx];
        const float rs = PTR(const float, S_ROT_S)[idx];
        PTR(float, Q_ROT_C)[i] = rc;
        PTR(float, Q_ROT_S)[i] = rs;
        facing |= OWN_FACING | turn_word(rc, rs);
      }
      if (sAnimated[idx]) animated[nAnimated++] = i;
    }
  }
  counts[PLAIN_OTHERS] = others;
  counts[PLAIN_REPAIRED] = repaired;
  counts[PLAIN_ANIMATED] = nAnimated;
  counts[PLAIN_FLAGGED] = flagged;
  counts[PLAIN_OWN_FACING] = (uint32_t)(facing >> 32);
  counts[PLAIN_TURNED] = (uint32_t)facing;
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
  const float *stX = PTR(const float, STASH_X);
  const float *stY = PTR(const float, STASH_Y);
  const float *stRc = PTR(const float, STASH_RC);
  const float *stRs = PTR(const float, STASH_RS);
  const float *stZ = PTR(const float, STASH_Z);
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
     full emit then takes the flag) unless the GPU picks its frame (gpu_frame), and a hit rewrites the sprites' keys below. */
  uint32_t *qKey = PTR(uint32_t, Q_KEY);
  /* DX-GPUANIM phase 4: the keyed queue's records, which a hit rewrites from the clocks (a setter's change reached them
     through its flag, a sprite that turned into a record or out of one through a miss). */
  uint32_t *qAnimStart = PTR(uint32_t, Q_ANIM_START);
  uint32_t *qAnimWord = PTR(uint32_t, Q_ANIM_WORD);
  /* N-238: a sprite missing from the queue frame before (the other buffer's) enters the view in this one, and its mark
     sends the statics its row holds, which this buffer's last emit may have left unwritten (K_SKIP): a miss, so the full
     emit writes them. */
  const uint32_t *kSeen = keyed && (flags & F_SEEN) == 0 ? PTR(const uint32_t, K_CHANGE) : 0;
  const uint32_t kNow = t[K_FRAME];
  uint32_t flagged = 0;
  /* DX-ONEPATH: the bits of the words written that differ from the ones overwritten (a sprite with its own facing: OWN_FACING
     in poseWords). */
  uint32_t differs = 0;
  /* E-687, E-688: the z words and turns written that the collect did not write (emit_rows' poseWords). N-722: the walk writes
     z words only where the collect did not write the poses into the queue (inQueue 0), and a sprite has its own facing only
     where it did: there OWN_FACING takes the high half, so one register holds the three (ownFacing, after the loop). */
  uint64_t poseWords = 0;
  /* Rows past the buffer pass the check (the JS reads undefined on both sides of each comparison there)
     and count as other types (their type reads undefined). */
  const uint32_t n = count < maxItems ? count : maxItems;
  uint32_t others = count - n;
  uint32_t repaired = 0;
  uint32_t nAnimated = 0;
  const repair_t repair = {sheetSpan, sheetMap, frameCount, frameStart, sSheet, nSheets, nAnims, qTexture, aLastTex, pFrame,
                           keyed ? sKeyedDirty : 0, sAnimated, qAnimWord, PTR(const uint16_t, S_REPEAT_X), PTR(const uint16_t, S_REPEAT_Y)};
  const int plain = inQueue && !sortKey && !shadows && !kSeen && sDirty;
  if (plain) {
    if (persist_plain(table, n) == PERSIST_MISS) return PERSIST_MISS;
    others += counts[PLAIN_OTHERS];
    repaired = counts[PLAIN_REPAIRED];
    nAnimated = counts[PLAIN_ANIMATED];
    flagged = counts[PLAIN_FLAGGED];
    poseWords = ((uint64_t)counts[PLAIN_OWN_FACING] << 32) | counts[PLAIN_TURNED];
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
      if (!repair_row(&repair, i, idx, anim, frame, &flagged)) return PERSIST_MISS;
      repaired++;
    }
    if (inQueue) {
      if (!sInherit[idx]) {
        const float rc = sRotC[idx];
        const float rs = sRotS[idx];
        qRotC[i] = rc;
        qRotS[i] = rs;
        poseWords |= OWN_FACING | turn_word(rc, rs);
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
      poseWords |= aloft_word(stZ[i]) | turn_word(rc, rs);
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

  /* Every row passed. The pose words' R_COUNTS[7] now (N-722): the loops below write no pose, and hold no register for it. */
  counts[7] = pose_seen(inQueue ? (poseWords & 0xffffffffu) : poseWords);
  const uint32_t ownFacing = inQueue && (poseWords >> 32) != 0u;
  /* The clocks' frames, in row order. */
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
    if (frame == aFrame[idx]) continue;
    aFrame[idx] = (uint16_t)frame;
    const int32_t tex = frameStart[g] + (int32_t)frame;
    qTexture[i] = (uint32_t)tex;
    /* DX-GPUANIM phase 4: a record row's frame is the GPU's, so a move flags nothing. Its record goes with its marks, below. */
    if (keyed && !gpu_frame(&repair, idx, g)) flag_texture(&repair, idx, &flagged);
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
     row's tile multiplier is the one this buffer last got, which may be older than the other buffer's). E-727: `flagged`
     has the setters' flags and the walk's own (flag_texture): the frames the GPU picks alone do not bring a hit here (this
     loop goes over every row: 1.2 of the 3.3 ms of a persist frame of 100 000 animated sprites). */
  uint32_t marked = 0;
  uint32_t taken = 0;
  const int keys = keyed && ((flags & (F_SEEN | F_MARKS)) != F_SEEN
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
