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
   (0xffffffff) before anything is written. Play-once ends and missing animations come back as
   lists too:
   the end message, its entity-type filter and the warnings stay JS.
   W27: an Adobe Animate root (type 6) expands into its pieces as _emitAdobePieces expands it, the frame
   resolved as _resolveAdobeFrameIndex resolves it, from AdobeAnimComponent and the asset directory the JS
   copies the registry's assets into (AdobeAsset); rows after it move down. Without those tables the frame is
   declined; a root whose asset they do not hold (no room, malformed: the client says so) draws nothing.
   adobe_advance is advanceAdobeAnimations.
   W4c: the persist path of the entity queue, from the same table. persist_frame is _type0PersistHit (with
   _repairPersistFrame) and _writeType0PosesOnly (with _writeQueueShadow and _advancePersistFrame) in one
   walk (E-116), persist_remember is _rememberType0Set; the rows a queue buffer last held are the P_
   columns, the slots of that buffer. persist_take_dirty takes the sprites' renderDirty before a full emit (N-408). */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))
#define INVALID_TEXTURE 0xffffu
#define DECLINED 0xffffffffu
#define TILE_MODE_LOCAL 2u
/* proxyToGlobalAnim[sheetId][animationState] flattened: both are u8, so 256 states per sheet. */
#define PROXY_STATES 256u

enum {
  C_TYPE, C_INDEX, C_Y, C_STASH_X, C_STASH_Y, C_STASH_RC, C_STASH_RS,
  S_SCALE_X, S_SCALE_Y, S_ALPHA, S_TINT, S_ANCHOR_X, S_ANCHOR_Y, S_INHERIT, S_ROT_C, S_ROT_S,
  S_REPEAT_X, S_REPEAT_Y, S_TILE_MODE, S_TILE_OFF_U, S_TILE_OFF_V, S_HALF_W, S_HALF_H,
  S_SHEET, S_ANIM, S_ANIMATED, S_SPEED, S_LOOP, S_Z,
  SC_ACTIVE, SC_H, SC_OFF_X, SC_OFF_Y,
  D_SCALE_X, D_SCALE_Y, D_ALPHA, D_TINT, D_TEXTURE, D_ANCHOR_X, D_ANCHOR_Y,
  A_FRAME, A_RATE, A_LAST_TEX,
  T_PROXY, T_SHEETS, T_FRAME_COUNT, T_FRAME_START, T_ANIMS, T_FRAME_W, T_FRAME_H, T_FRAMES,
  Q_X, Q_Y, Q_SCALE_X, Q_SCALE_Y, Q_ROT_C, Q_ROT_S, Q_ALPHA, Q_TINT, Q_TEXTURE, Q_ANCHOR_X, Q_ANCHOR_Y,
  Q_TYPE, Q_SORT_KEY, Q_REPEAT_X, Q_REPEAT_Y, Q_TILE_MODE, Q_TILE_OFF_U, Q_TILE_OFF_V, Q_TILE_MUL_X,
  Q_TILE_MUL_Y, Q_SHADOW_H, Q_SHADOW_OFF_X, Q_SHADOW_OFF_Y,
  R_ENDS, R_WARNS, R_FOREIGN, R_COUNTS,
  /* W4c: the sprites' dirty flags, the rows of the queue buffer being written as it last held them
     (type, entity, frame, animation state) and the length of the frame column (a value, not an offset). */
  S_DIRTY, P_TYPE, P_ENTITY, P_FRAME, P_ANIM, A_ENTITIES,
  /* W27: AdobeAnimComponent's columns; the asset directory (0: no Adobe tables this frame, so a frame with a
     root is declined) and its records (a value); the frame's Adobe entities for adobe_advance. */
  AA_ACTIVE, AA_PLAYING, AA_RATE, AA_TIME, AA_LOOP, AA_ASSET, AA_CLIP,
  AA_SCALE_X, AA_SCALE_Y, AA_ANCHOR_X, AA_ANCHOR_Y, AA_ROT_C, AA_ROT_S, AA_ALPHA, AA_TINT,
  AD_DIR, AD_ASSETS, AD_LIST,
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
     alpha, scale, tint and anchor unwritten (Pixi's statics texture holds them by key). */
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
  /* DX-GPUANIM: each sprite's clock anchor, pre-render's (A_START: the clock time it plays from, or its frozen frames at
     rate 0; A_RATE above: frames a ms; A_PLAY: the stamp it was anchored from, with CLOCK_ANCHORED), the sprites' stamps
     (SpriteRenderer.animationStart) and the frame's clock time (a value). */
  A_START, A_PLAY, S_PLAY, CLOCK_NOW,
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
/* E-138: the collector was sorted before the emit, so nothing reads this frame's sort keys (no painter) or shadow
   terms (no sun casters): emit_rows writes neither, for any row (fewer bytes stored per Adobe piece). */
#define F_PRESORTED 64u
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

/* W27: an asset directory record (preRenderEmitClient.js writeEmitAdobeAssets). Each array is a byte offset
   with its length (an index past it reads as the JS reads undefined there); the piece arrays share one length,
   past every frame's last piece. The rotations are doubles: the asset's pieceRotC/pieceRotS widened, or
   Math.cos/Math.sin of pieceRotation as the JS computes them for an asset without them. */
#define ASSET_NONE 0u /* no asset at this id, or one the tables could not take: its roots draw nothing */
#define ASSET_IN 1u   /* in the tables */
typedef struct {
  uint32_t kind;
  uint32_t clipStartLen, clipStart;   /* clipFrameStart, u32 */
  uint32_t clipCountLen, clipCount;   /* clipFrameCount, u16 */
  uint32_t clipRateLen, clipRate;     /* clipFrameRate, f32 */
  uint32_t minXLen, minX, minYLen, minY, maxXLen, maxX, maxYLen, maxY; /* clipBounds*, f32 */
  uint32_t frames, frameStart, frameCount; /* framePieceStart u32, framePieceCount u16 */
  uint32_t pieces;
  uint32_t px, py, psx, psy, prc, prs, palpha, pax, pay, ptex; /* f32 x4, f64 x2, f32 x3, u16 */
  uint32_t pad[3];
  double assetMinX, assetMinY, assetMaxX, assetMaxY; /* assetBounds* ?? 0 */
} AdobeAsset;
_Static_assert(sizeof(AdobeAsset) == 160, "EMIT_ADOBE_ASSET_BYTES");

#define PTR(T, c) ((T *)(uintptr_t)t[c])
#define AT(T, byte) ((const T *)(uintptr_t)(byte))

/* `v || 0` on a number: 0, -0 and NaN become 0. */
INLINE float or0(float v) { return (v == 0.0f || v != v) ? 0.0f : v; }
INLINE double fabs_d(double v) { return __builtin_fabs(v); }
/* Math.min(1, v) and Math.max(0, v): NaN stays NaN, and Math.max(0, -0) is +0. */
INLINE double js_min1(double v) { return v != v ? v : v < 1.0 ? v : 1.0; }
INLINE double js_max0(double v) { return v != v ? v : v > 0.0 ? v : 0.0; }

/* JS `x % y` on doubles: the exact remainder, the sign of x (musl's fmod, the normalisation by count). */
static double js_fmod(double x, double y) {
  union { double f; uint64_t i; } ux = {x}, uy = {y};
  int ex = (int)(ux.i >> 52 & 0x7ff);
  int ey = (int)(uy.i >> 52 & 0x7ff);
  const uint64_t sx = ux.i >> 63;
  uint64_t i;
  uint64_t uxi = ux.i;
  if (uy.i << 1 == 0 || y != y || ex == 0x7ff) return (x * y) / (x * y);
  if (uxi << 1 <= uy.i << 1) {
    if (uxi << 1 == uy.i << 1) return 0 * x;
    return x;
  }
  if (!ex) {
    for (i = uxi << 12; i >> 63 == 0; ex--, i <<= 1) {}
    uxi <<= -ex + 1;
  } else {
    uxi &= -1ULL >> 12;
    uxi |= 1ULL << 52;
  }
  if (!ey) {
    for (i = uy.i << 12; i >> 63 == 0; ey--, i <<= 1) {}
    uy.i <<= -ey + 1;
  } else {
    uy.i &= -1ULL >> 12;
    uy.i |= 1ULL << 52;
  }
  for (; ex > ey; ex--) {
    i = uxi - uy.i;
    if (i >> 63 == 0) {
      if (i == 0) return 0 * x;
      uxi = i;
    }
    uxi <<= 1;
  }
  i = uxi - uy.i;
  if (i >> 63 == 0) {
    if (i == 0) return 0 * x;
    uxi = i;
  }
  {
    const int sh = __builtin_clzll(uxi) - 11;
    uxi <<= sh;
    ex -= sh;
  }
  if (ex > 0) {
    uxi -= 1ULL << 52;
    uxi |= (uint64_t)ex << 52;
  } else {
    uxi >>= -ex + 1;
  }
  uxi |= sx << 63;
  ux.i = uxi;
  return ux.f;
}

/* JS `v | 0`: NaN and the infinities are 0, the rest truncated and wrapped to 32 bits. */
INLINE int32_t js_toint32(double v) {
  if (v != v || v - v != 0.0) return 0;
  const double r = __builtin_trunc(v);
  if (r >= -2147483648.0 && r <= 2147483647.0) return (int32_t)r;
  double m = js_fmod(r, 4294967296.0);
  if (m < 0.0) m += 4294967296.0;
  return (int32_t)(uint32_t)m;
}

/* DX-GPUANIM (docs/internal/GPU_ANIMATION_PLAN.md): every sprite animation's frame comes from a clock, as
   src/util/animationClock.js computes it, float for float. A sprite plays from a stamp (SpriteRenderer.animationStart:
   the sim ms its animation started) at a rate (frames a ms from animationSpeed, rounded to an f16 as the GPU record will
   hold it): its frame is the frames elapsed since the stamp, wrapped when it loops, held on its last when it plays once.
   Nothing advances per frame. Pre-render owns each sprite's anchor (sprite_clock): a new stamp restarts it at frame 0, a
   rate change of 1/CLOCK_RESTEP or more re-anchors it where it is, a smaller one keeps the old rate. */
#define CLOCK_MASK 0x3fffffffu
#define CLOCK_ANCHORED 0x80000000u
#define CLOCK_RESTEP 64.0f
#define CLOCK_RATE_MAX 1.0f
#define CLOCK_UNITS_MAX 1073741824.0f

/* IEEE 754 half bits of v, rounded to nearest even (animationClock.js toHalf). */
INLINE uint32_t to_half(float v) {
  uint32_t x;
  __builtin_memcpy(&x, &v, 4);
  const uint32_t sign = (x >> 16) & 0x8000u;
  const uint32_t exp = (x >> 23) & 0xffu;
  uint32_t mant = x & 0x7fffffu;
  if (exp == 0xffu) return sign | 0x7c00u | (mant ? 0x200u : 0u);
  const int32_t e = (int32_t)exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00u;
  if (e <= 0) {
    if (e < -10) return sign;
    mant |= 0x800000u;
    const uint32_t shift = (uint32_t)(14 - e);
    uint32_t half = mant >> shift;
    const uint32_t rest = mant & ((1u << shift) - 1u);
    const uint32_t mid = 1u << (shift - 1u);
    if (rest > mid || (rest == mid && (half & 1u))) half++;
    return sign | half;
  }
  uint32_t half = ((uint32_t)e << 10) | (mant >> 13);
  const uint32_t rest = mant & 0x1fffu;
  if (rest > 0x1000u || (rest == 0x1000u && (half & 1u))) half++;
  return sign | half;
}

/* The float a positive, finite half stands for (animationClock.js fromHalf: exact either way). */
INLINE float from_half(uint32_t h) {
  const uint32_t exp = (h >> 10) & 0x1fu;
  const uint32_t mant = h & 0x3ffu;
  if (exp == 0) return (float)mant * 5.9604644775390625e-8f; /* mant · 2^-24 */
  const uint32_t bits = ((exp - 15u + 127u) << 23) | (mant << 13);
  float f;
  __builtin_memcpy(&f, &bits, 4);
  return f;
}

/* The clock's rate for an animationSpeed (frames per 1/60 s): frames a ms, at most CLOCK_RATE_MAX, rounded to an f16; 0
   (the frame holds) for 0, a negative speed or NaN. */
INLINE float clock_rate(float speed) {
  const float r = speed * 0.06f;
  if (!(r > 0.0f)) return 0.0f;
  return from_half(to_half(r < CLOCK_RATE_MAX ? r : CLOCK_RATE_MAX));
}

/* The frames an anchor has run at `now`; its frozen frames at rate 0. */
INLINE uint32_t clock_units(uint32_t now, uint32_t start, float rate) {
  if (rate == 0.0f) return start;
  const float u = (float)((now - start) & CLOCK_MASK) * rate;
  return u < CLOCK_UNITS_MAX ? (uint32_t)u : (uint32_t)CLOCK_UNITS_MAX;
}

/* The ms `units` frames take at `rate`, rounded up: a re-anchor that far back shows the frame it showed, or the next. */
INLINE uint32_t clock_ms_for(uint32_t units, float rate) {
  const float d = (float)units / rate;
  uint32_t ms = d < CLOCK_UNITS_MAX ? (uint32_t)d : CLOCK_MASK;
  if ((float)ms < d) ms++;
  return ms;
}

/* Sprite idx's anchor brought up to its stamp `play` and its speed at `now` (animationClock.js clockAnchor); returns the
   frames it has run. */
INLINE uint32_t sprite_clock(uint32_t *aStart, float *aRate, uint32_t *aPlay, int32_t idx, uint32_t play, float speed,
                             uint32_t now) {
  const float rate = clock_rate(speed);
  const uint32_t stamp = (play & CLOCK_MASK) | CLOCK_ANCHORED;
  if (aPlay[idx] != stamp) {
    aPlay[idx] = stamp;
    aStart[idx] = rate == 0.0f ? 0u : (play & CLOCK_MASK);
    aRate[idx] = rate;
  } else {
    const float old = aRate[idx];
    if (rate != old && (old == 0.0f || rate == 0.0f || __builtin_fabsf(rate - old) * CLOCK_RESTEP >= old)) {
      const uint32_t t = clock_units(now, aStart[idx], old);
      aStart[idx] = rate == 0.0f ? t : ((now - clock_ms_for(t, rate)) & CLOCK_MASK);
      aRate[idx] = rate;
    }
  }
  return clock_units(now, aStart[idx], aRate[idx]);
}

/* Everything emit_rows reads, loaded from the table once (the stores may alias the table as far as the
   compiler knows); the row writers below are inlined into each of its loops. */
typedef struct {
  const uint8_t *cType;
  const int32_t *cIndex;
  const float *cY, *stX, *stY, *stRc, *stRs;
  const float *sScaleX, *sScaleY, *sAlpha;
  const uint32_t *sTint;
  const float *sAnchorX, *sAnchorY;
  const uint8_t *sInherit;
  const float *sRotC, *sRotS;
  const uint16_t *sRepeatX, *sRepeatY;
  const uint8_t *sTileMode;
  const uint16_t *sTileOffU, *sTileOffV;
  float *sHalfW, *sHalfH;
  const uint8_t *sSheet, *sAnim, *sAnimated;
  const float *sSpeed;
  const uint8_t *sLoop;
  const int16_t *sZ;
  const uint8_t *scActive;
  const float *scH, *scOx, *scOy;
  const float *dScaleX, *dScaleY, *dAlpha;
  const uint32_t *dTint;
  const uint32_t *dFaceOct, *dFaceZ;
  const float *dDepthFoot;
  const uint16_t *dTexture;
  const float *dAnchorX, *dAnchorY;
  uint16_t *aFrame;
  /* DX-GPUANIM: the sprites' clock anchors, their stamps and the frame's clock time. */
  float *aRate;
  uint32_t *aStart, *aPlay;
  const uint32_t *sPlay;
  uint32_t clockNow;
  uint16_t *aLastTex;
  const int32_t *proxy;
  uint32_t nSheets;
  const int32_t *frameCount, *frameStart;
  uint32_t nAnims;
  const uint16_t *frameW, *frameH;
  uint32_t nFrames;
  float *qX, *qY, *qScaleX, *qScaleY, *qRotC, *qRotS, *qAlpha;
  uint32_t *qTint;
  uint16_t *qTexture;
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
  uint32_t *ends, *warns;
  const uint16_t *aaAsset, *aaClip;
  const float *aaTime;
  const uint8_t *aaLoop;
  const float *aaScaleX, *aaScaleY, *aaAnchorX, *aaAnchorY, *aaRotC, *aaRotS, *aaAlpha;
  const uint32_t *aaTint;
  const AdobeAsset *dir;
  uint32_t nAssets;
  const uint8_t *bActive;
  const float *bX, *bY, *bStartX, *bStartY, *bOffY, *bScale, *bAlpha;
  const uint32_t *bTint;
  const uint16_t *bTexture;
  const float *bSpriteRc, *bSpriteRs, *bRc, *bRs, *bTrailW, *bAnchorX, *bAnchorY;
  uint32_t bTrailTex;
  const uint32_t *lColor;
  const float *lBright, *lRadius, *lGlowOff, *lGlow, *tX, *tY, *lOffX, *lOffY, *tRc, *tRs, *lGlowRadius;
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
  uint32_t nEnds, nWarns, tiled;
} Emit;

INLINE void load_emit(Emit *e, const uint32_t *t, uint32_t flags, double deltaSeconds, double zoomAlpha, double band) {
  e->cType = PTR(const uint8_t, C_TYPE);
  e->cIndex = PTR(const int32_t, C_INDEX);
  e->cY = PTR(const float, C_Y);
  e->stX = PTR(const float, C_STASH_X);
  e->stY = PTR(const float, C_STASH_Y);
  e->stRc = PTR(const float, C_STASH_RC);
  e->stRs = PTR(const float, C_STASH_RS);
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
  e->sSheet = PTR(const uint8_t, S_SHEET);
  e->sAnim = PTR(const uint8_t, S_ANIM);
  e->sAnimated = PTR(const uint8_t, S_ANIMATED);
  e->sSpeed = PTR(const float, S_SPEED);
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
  e->dTexture = PTR(const uint16_t, D_TEXTURE);
  e->dAnchorX = PTR(const float, D_ANCHOR_X);
  e->dAnchorY = PTR(const float, D_ANCHOR_Y);
  e->aFrame = PTR(uint16_t, A_FRAME);
  e->aRate = PTR(float, A_RATE);
  e->aStart = PTR(uint32_t, A_START);
  e->aPlay = PTR(uint32_t, A_PLAY);
  e->sPlay = PTR(const uint32_t, S_PLAY);
  e->clockNow = t[CLOCK_NOW];
  e->aLastTex = PTR(uint16_t, A_LAST_TEX);
  e->proxy = PTR(const int32_t, T_PROXY);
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
  e->qAlpha = PTR(float, Q_ALPHA);
  e->qTint = PTR(uint32_t, Q_TINT);
  e->qTexture = PTR(uint16_t, Q_TEXTURE);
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
  e->kSkip = t[K_SKIP];
  e->ends = PTR(uint32_t, R_ENDS);
  e->warns = PTR(uint32_t, R_WARNS);
  e->aaAsset = PTR(const uint16_t, AA_ASSET);
  e->aaClip = PTR(const uint16_t, AA_CLIP);
  e->aaTime = PTR(const float, AA_TIME);
  e->aaLoop = PTR(const uint8_t, AA_LOOP);
  e->aaScaleX = PTR(const float, AA_SCALE_X);
  e->aaScaleY = PTR(const float, AA_SCALE_Y);
  e->aaAnchorX = PTR(const float, AA_ANCHOR_X);
  e->aaAnchorY = PTR(const float, AA_ANCHOR_Y);
  e->aaRotC = PTR(const float, AA_ROT_C);
  e->aaRotS = PTR(const float, AA_ROT_S);
  e->aaAlpha = PTR(const float, AA_ALPHA);
  e->aaTint = PTR(const uint32_t, AA_TINT);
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
  if (flags & F_PRESORTED) {
    e->sortKey = 0;
    e->qSortKey = 0;
    e->qShadowH = 0;
    e->qShadowOffX = 0;
    e->qShadowOffY = 0;
  }
  e->deltaSeconds = deltaSeconds;
  e->zoomAlpha = zoomAlpha;
  e->band = band;
  e->nEnds = 0;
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
  /* E-189: whether the texture alone changed (the clock, a wrapped frame, the texture the emit before wrote). */
  uint32_t texMoved = 0;
  if (HAS(e->sKeyedDirty) && e->sKeyedDirty[idx]) {
    const uint32_t d = __atomic_exchange_n(&e->sKeyedDirty[idx], (uint8_t)0, __ATOMIC_SEQ_CST);
    changed = (d & (KEYED_DIRTY_STATICS | KEYED_DIRTY_LATE)) != 0;
    texMoved = (d & KEYED_DIRTY_TEXTURE) != 0;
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
  /* E-312 step 2: an unmarked keyed row's statics are read by no one when K_SKIP says so: they stay unwritten. The
     same test marks the key below (a change after K_SINCE, every row while K_SINCE is 0, a repeating sprite). */
  const int statics = !e->kSkip || !HAS(kc) || changed || e->kAll || kc[0] > e->kSince || rx != 0 || ry != 0;
  if (statics) e->qAlpha[out] = e->sAlpha[idx];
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
  }
  if (!inq || !inherit) {
    e->qRotC[out] = rc;
    e->qRotS[out] = rs;
  }
  if (statics) {
    e->qScaleX[out] = e->sScaleX[idx];
    e->qScaleY[out] = e->sScaleY[idx];
    e->qTint[out] = e->sTint[idx];
    e->qAnchorX[out] = e->sAnchorX[idx];
    e->qAnchorY[out] = e->sAnchorY[idx];
  }
  if (HAS(e->qType)) e->qType[out] = 0;

  const uint32_t sheet = e->sSheet[idx];
  const uint32_t anim = e->sAnim[idx];
  const int32_t g = sheet < e->nSheets ? e->proxy[sheet * PROXY_STATES + anim] : -1;
  uint32_t tex = INVALID_TEXTURE;
  if (g >= 0) {
    const int known = (uint32_t)g < e->nAnims;
    const int32_t fc = known ? e->frameCount[g] : 1;
    if (e->sAnimated[idx] && fc > 1) {
      /* DX-GPUANIM: the frame the clock shows now (sprite_clock); a play-once animation holds its last frame and, while
         it runs on, reports its end each emit (the JS sends it once per animation and spawn). */
      const uint32_t units = sprite_clock(e->aStart, e->aRate, e->aPlay, idx, e->sPlay[idx], e->sSpeed[idx], e->clockNow);
      uint32_t frame;
      if (e->sLoop[idx] == 1) {
        frame = units % (uint32_t)fc;
      } else if (units >= (uint32_t)fc) {
        frame = (uint32_t)fc - 1u;
        if (e->aRate[idx] > 0.0f) {
          e->ends[2 * e->nEnds] = (uint32_t)idx;
          e->ends[2 * e->nEnds + 1] = anim;
          e->nEnds++;
        }
      } else {
        frame = units;
      }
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
      if (HAS(e->aLastTex)) e->aLastTex[idx] = (uint16_t)tex;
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
  e->qTexture[out] = (uint16_t)tex;
  /* A repeating sprite is always flagged: its local tile multiplier follows the frame size the clock changes for the
     next frame. */
  if (HAS(e->qKey)) {
    const uint32_t moved = HAS(e->aLastTex) && lastTex != (tex & 0xffffu);
    /* E-189: a repeating sprite's tile multiplier follows its frame's size, so it always sends every static. E-312: a
       change after the frame Pixi last drew keyed marks the key, the texture's alone the texture word. */
    uint32_t full = changed | (rx != 0) | (ry != 0);
    uint32_t texOnly = !full && (texMoved | moved);
    if (HAS(kc)) {
      if (texMoved | moved) kc[1] = e->kFrame;
      full |= e->kAll | (kc[0] > e->kSince);
      texOnly = !full && (kc[1] > e->kSince);
    }
    e->qKey[out] = (uint32_t)idx | (full << 31) | (texOnly ? (KEY_CHANGED | KEY_TEX_ONLY) : 0u);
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
  e->qTexture[out] = (uint16_t)tex;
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
    e->qTexture[out] = (uint16_t)tex;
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
      e->qScaleX[out] = (float)(lengthApprox / 10.0);
      e->qScaleY[out] = e->bTrailW[idx];
      e->qRotC[out] = e->bRc[idx];
      e->qRotS[out] = e->bRs[idx];
      e->qAlpha[out] = (float)((double)e->bAlpha[idx] * 0.9);
      e->qTint[out] = 0xffffffu;
    }
  }
  e->qTexture[out] = (uint16_t)e->bTrailTex;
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
  /* E-498, E-547: every halo draws the compact glow (its visible part fills the quad). */
  e->qTexture[out] = (uint16_t)e->lGlowTex;
  e->qAnchorX[out] = 0.5f;
  e->qAnchorY[out] = (float)anchorY;
  if (e->qType) e->qType[out] = 3;
  if (e->qKey) e->qKey[out] = KEY_NONE;
}

/* emitSpriteQueue's particle branch (type 1): collector row i, particle slot cIndex[i], at queue row out. A
   zenithal particle that is not flat draws its height as scale (and alpha), a flat one at its y, any other at
   y + z; the doubles as the JS computes them, left to right. */
INLINE void particle_row(Emit *e, uint32_t i, uint32_t out) {
  const int32_t idx = e->cIndex[i];
  plain_head(e, i, out);
  e->qX[out] = e->pcX[idx];
  const double fx = e->pcFlipX[idx] ? -1.0 : 1.0;
  const double fy = e->pcFlipY[idx] ? -1.0 : 1.0;
  const int flat = e->pcFlat && e->pcFlat[idx];
  if (e->pcView && e->pcView[idx] == CAMERA_ZENITHAL && !flat) {
    e->qY[out] = e->pcY[idx];
    const double height = -(double)e->pcZ[idx];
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
    e->qY[out] = flat ? e->pcY[idx] : (float)((double)e->pcY[idx] + (double)e->pcZ[idx]);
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
  e->qTexture[out] = (uint16_t)tex;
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
  e->qTexture[out] = (uint16_t)tex;
  e->qAnchorX[out] = 0.5f;
  e->qAnchorY[out] = 0.5f;
  if (e->qType) e->qType[out] = 1;
  if (e->qKey) e->qKey[out] = e->lfKeyed ? lf_key(e, idx, out) : KEY_NONE;
}

/* _resolveAdobeFrameIndex for an asset in the tables: the clip's frame at this time, or -1 when the root
   draws nothing (no frames, no frame rate). */
INLINE int32_t adobe_frame(const AdobeAsset *as, uint32_t clip, double time, int loop) {
  const int32_t frameCount = clip < as->clipCountLen ? (int32_t)AT(uint16_t, as->clipCount)[clip] : 0;
  const double frameRate = clip < as->clipRateLen ? (double)AT(float, as->clipRate)[clip] : 0.0;
  if (frameCount <= 0 || frameRate <= 0.0) return -1;
  const double duration = (double)frameCount / frameRate;
  if (duration > 0.0) {
    if (loop) time = js_fmod(js_fmod(time, duration) + duration, duration);
    else if (time >= duration) time = duration;
    else if (time < 0.0) time = 0.0;
  } else {
    time = 0.0;
  }
  int32_t frameIndex = frameCount > 1 ? js_toint32(time * frameRate) : 0;
  if (frameIndex >= frameCount) frameIndex = frameCount - 1;
  if (frameIndex < 0) frameIndex = 0;
  return frameIndex;
}

/* _emitAdobePieces: root collector row i, its pieces from queue row w while the queue has room (cap).
   Returns the next free row; *overflow is set when pieces did not fit. */
INLINE uint32_t adobe_root(Emit *e, uint32_t i, uint32_t w, uint32_t cap, double sortKey, uint32_t *overflow) {
  const int32_t idx = e->cIndex[i];
  const uint32_t id = e->aaAsset[idx];
  if (id >= e->nAssets) return w;
  const AdobeAsset *as = &e->dir[id];
  if (as->kind != ASSET_IN) return w;
  const uint32_t clip = e->aaClip[idx];
  const int32_t frameIndex = adobe_frame(as, clip, (double)e->aaTime[idx], e->aaLoop[idx] != 0);
  if (frameIndex < 0) return w;

  const double rootX = (double)e->stX[i];
  const double rootY = (double)e->stY[i];
  const double poseC = (double)e->stRc[i];
  const double poseS = (double)e->stRs[i];
  /* body pose CS x AdobeAnimComponent CS */
  const double ac = (double)e->aaRotC[idx];
  const double asn = (double)e->aaRotS[idx];
  const double rootC = poseC * ac - poseS * asn;
  const double rootS = poseS * ac + poseC * asn;
  const double rootScaleX = (double)e->aaScaleX[idx];
  const double rootScaleY = (double)e->aaScaleY[idx];
  const double rootAnchorX = (double)e->aaAnchorX[idx];
  const double rootAnchorY = (double)e->aaAnchorY[idx];
  const double rootAlpha = (double)e->aaAlpha[idx];
  const uint32_t rootTint = e->aaTint[idx];

  const uint64_t absoluteFrame = (uint64_t)(clip < as->clipStartLen ? AT(uint32_t, as->clipStart)[clip] : 0u)
    + (uint64_t)frameIndex;
  uint32_t start = 0;
  uint32_t end = 0;
  if (absoluteFrame < as->frames) {
    start = AT(uint32_t, as->frameStart)[absoluteFrame];
    end = start + AT(uint16_t, as->frameCount)[absoluteFrame];
  }
  const double minX = clip < as->minXLen ? (double)AT(float, as->minX)[clip] : as->assetMinX;
  const double minY = clip < as->minYLen ? (double)AT(float, as->minY)[clip] : as->assetMinY;
  const double maxX = clip < as->maxXLen ? (double)AT(float, as->maxX)[clip] : as->assetMaxX;
  const double maxY = clip < as->maxYLen ? (double)AT(float, as->maxY)[clip] : as->assetMaxY;
  const double pivotX = minX + (maxX - minX) * rootAnchorX;
  const double pivotY = minY + (maxY - minY) * rootAnchorY;
  /* -1 when exactly one of the root's scales is negative (a reflection): the pieces' rotations flip. */
  const double mirrorSign = ((rootScaleX < 0.0) != (rootScaleY < 0.0)) ? -1.0 : 1.0;

  const float *pieceX = AT(float, as->px);
  const float *pieceY = AT(float, as->py);
  const float *pieceScaleX = AT(float, as->psx);
  const float *pieceScaleY = AT(float, as->psy);
  const double *pieceRotC = AT(double, as->prc);
  const double *pieceRotS = AT(double, as->prs);
  const float *pieceAlpha = AT(float, as->palpha);
  const float *pieceAnchorX = AT(float, as->pax);
  const float *pieceAnchorY = AT(float, as->pay);
  const uint16_t *textureIds = AT(uint16_t, as->ptex);
  const float sk = (float)sortKey;

  int64_t feetSlot = -1;
  float feetY = 0.0f;
  uint32_t p = start;
  for (; p < end && w < cap; p++) {
    const double localX = ((double)pieceX[p] - pivotX) * rootScaleX;
    const double localY = ((double)pieceY[p] - pivotY) * rootScaleY;
    const float y = (float)(rootY + rootS * localX + rootC * localY);
    e->qX[w] = (float)(rootX + rootC * localX - rootS * localY);
    e->qY[w] = y;
    e->qScaleX[w] = (float)((double)pieceScaleX[p] * rootScaleX);
    e->qScaleY[w] = (float)((double)pieceScaleY[p] * rootScaleY);
    const double pc = pieceRotC[p];
    const double ps = pieceRotS[p] * mirrorSign;
    e->qRotC[w] = (float)(rootC * pc - rootS * ps);
    e->qRotS[w] = (float)(rootS * pc + rootC * ps);
    e->qAlpha[w] = (float)((double)pieceAlpha[p] * rootAlpha);
    e->qTint[w] = rootTint;
    e->qTexture[w] = textureIds[p];
    e->qAnchorX[w] = pieceAnchorX[p];
    e->qAnchorY[w] = pieceAnchorY[p];
    if (e->qType) e->qType[w] = 6;
    if (e->qKey) e->qKey[w] = KEY_NONE;
    if (e->tilesDirty) clear_tiles(e, w);
    if (e->qSortKey) e->qSortKey[w] = sk;
    if (e->qShadowH) {
      e->qShadowH[w] = 0.0f;
      if (e->qShadowOffX) e->qShadowOffX[w] = 0.0f;
      if (e->qShadowOffY) e->qShadowOffY[w] = 0.0f;
    }
    /* The lowest piece on screen carries the root's shadow. */
    if (feetSlot < 0 || y >= feetY) {
      feetY = y;
      feetSlot = w;
    }
    w++;
  }
  if (feetSlot >= 0) queue_shadow(e, (uint32_t)feetSlot, idx);
  if (p < end) *overflow = 1;
  return w;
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

__attribute__((export_name("emit_rows")))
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
  uint32_t overflow = 0;
  uint32_t w;
  /* E-320: the collect wrote the poses into this queue's columns (E-98d, no Adobe root this frame): the full emit's rows
     in place leave them there, in a copy of the loop of their own (the test stays out of the per-row work). A persist
     frame's rows keep the copying loop: persist misses in the scenes this is for, and the copy is ~5 KB of code. */
  const int inQueue = e.stX == e.qX && e.stY == e.qY && e.stRc == e.qRotC && e.stRs == e.qRotS;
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
        w = adobe_root(&e, i, w, maxItems, sk, &overflow);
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
      w++;
    }
  }
  counts[0] = e.nEnds;
  counts[1] = e.nWarns;
  counts[2] = e.tiled;
  counts[3] = nForeign;
  counts[4] = overflow;
  return w;
}

/* advanceAdobeAnimations: the clocks of the frame's Adobe entities (AD_LIST, listCount of them). Returns how
   many play-once clips ended, their entities listed in order at the start of the same list (for the JS's end
   message), or DECLINED without the tables; a clock whose asset they do not hold does not move. */
__attribute__((export_name("adobe_advance")))
uint32_t adobe_advance(uint32_t table, uint32_t listCount, double deltaSeconds) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const AdobeAsset *dir = PTR(const AdobeAsset, AD_DIR);
  const uint32_t nAssets = t[AD_ASSETS];
  uint32_t *list = PTR(uint32_t, AD_LIST);
  const uint8_t *active = PTR(const uint8_t, AA_ACTIVE);
  uint8_t *playing = PTR(uint8_t, AA_PLAYING);
  const float *rate = PTR(const float, AA_RATE);
  float *time = PTR(float, AA_TIME);
  const uint8_t *loop = PTR(const uint8_t, AA_LOOP);
  const uint16_t *asset = PTR(const uint16_t, AA_ASSET);
  const uint16_t *clip = PTR(const uint16_t, AA_CLIP);
  if (!dir) return DECLINED;
  uint32_t ended = 0;
  for (uint32_t k = 0; k < listCount; k++) {
    const uint32_t i = list[k];
    if (!active[i] || !playing[i]) continue;
    const uint32_t id = asset[i];
    if (id >= nAssets || dir[id].kind != ASSET_IN) continue;
    const AdobeAsset *as = &dir[id];
    const uint32_t c = clip[i];
    const int32_t frameCount = c < as->clipCountLen ? (int32_t)AT(uint16_t, as->clipCount)[c] : 0;
    const double frameRate = c < as->clipRateLen ? (double)AT(float, as->clipRate)[c] : 0.0;
    if (frameCount <= 0 || frameRate <= 0.0) continue;
    const double duration = (double)frameCount / frameRate;
    const double nextTime = (double)time[i] + deltaSeconds * (double)rate[i];
    if (loop[i]) {
      time[i] = (float)(duration > 0.0 ? js_fmod(js_fmod(nextTime, duration) + duration, duration) : 0.0);
    } else if (nextTime >= duration) {
      time[i] = (float)duration;
      playing[i] = 0;
      list[ended++] = i;
    } else if (nextTime <= 0.0) {
      time[i] = 0.0f;
      playing[i] = 0;
      list[ended++] = i;
    } else {
      time[i] = (float)nextTime;
    }
  }
  return ended;
}

/* What persist_check returns when the rows are not the ones this buffer last held. */
#define PERSIST_MISS 0xffffffffu

/* The global animation of (sheet, state), or -1: proxyToGlobalAnim?.[sheet]?.[state]. */
INLINE int32_t global_anim(const int32_t *proxy, uint32_t nSheets, uint32_t sheet, uint32_t anim) {
  return sheet < nSheets ? proxy[sheet * PROXY_STATES + anim] : -1;
}

/* _type0PersistHit and _writeType0PosesOnly in one walk (W4c, E-116), once the JS has matched the buffer's
   count. A row misses when its type or entity is not the one this buffer last held, when it is an Adobe
   root, or when a sprite is dirty or changed its animation; a sprite whose frame moved since gets its
   current frame's texture (_repairPersistFrame, which misses when that frame has none). As the walk passes
   a sprite it writes what _writeType0PosesOnly writes but the clock: the rotation of a sprite drawn with
   its own facing (the pose too when the collect did not write it into the queue), the sort key and the
   shadow terms (_writeQueueShadow; not with F_NO_CASTERS, E-117). On a miss the full emit that follows rewrites every one of those, so
   the frame ends as the two JS passes leave it. The clocks, whose anchors that full emit would move again,
   wait until every row has passed: the animated sprites' rows are listed in R_FOREIGN (unused on a
   persist frame) and their frames taken from the clock in row order after it (_advancePersistFrame; DX-GPUANIM:
   sprite_clock and the full emit's frame rule; a NaN speed holds its frame, N-65). deltaSeconds is unused since.
   E-557: on a keyed queue a hit then writes the sprites' keys and marks. With F_SEEN and no F_MARKS, a frame whose
   sprites carry no keyed flag leaves them: this buffer's keys stand without a mark, and each sprite's last emitted frame
   (K_CHANGE's third word) stays behind until persist_seen or the next pass over the keys.
   Returns PERSIST_MISS or the rows of other types; R_COUNTS gets [play-once ends ([entity, state] pairs in
   R_ENDS), sprites whose frame moved, repairs, whether the keys were written, the rows marked, whether a flag was
   taken]. */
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
  const float *sScaleX = PTR(const float, S_SCALE_X);
  const float *sScaleY = PTR(const float, S_SCALE_Y);
  const uint8_t *sInherit = PTR(const uint8_t, S_INHERIT);
  const float *sRotC = PTR(const float, S_ROT_C);
  const float *sRotS = PTR(const float, S_ROT_S);
  float *sHalfW = PTR(float, S_HALF_W);
  float *sHalfH = PTR(float, S_HALF_H);
  const uint8_t *sSheet = PTR(const uint8_t, S_SHEET);
  const uint8_t *sAnim = PTR(const uint8_t, S_ANIM);
  const uint8_t *sAnimated = PTR(const uint8_t, S_ANIMATED);
  const float *sSpeed = PTR(const float, S_SPEED);
  const uint8_t *sLoop = PTR(const uint8_t, S_LOOP);
  const int16_t *sZ = PTR(const int16_t, S_Z);
  const uint8_t *sDirty = PTR(const uint8_t, S_DIRTY);
  uint8_t *sKeyedDirty = PTR(uint8_t, S_KEYED_DIRTY);
  const uint8_t *scActive = PTR(const uint8_t, SC_ACTIVE);
  const float *scH = PTR(const float, SC_H);
  const float *scOx = PTR(const float, SC_OFF_X);
  const float *scOy = PTR(const float, SC_OFF_Y);
  uint16_t *aFrame = PTR(uint16_t, A_FRAME);
  float *aRate = PTR(float, A_RATE);
  uint32_t *aStart = PTR(uint32_t, A_START);
  uint32_t *aPlay = PTR(uint32_t, A_PLAY);
  const uint32_t *sPlay = PTR(const uint32_t, S_PLAY);
  const uint32_t clockNow = t[CLOCK_NOW];
  uint16_t *aLastTex = PTR(uint16_t, A_LAST_TEX);
  const int32_t *proxy = PTR(const int32_t, T_PROXY);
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
  uint16_t *qTexture = PTR(uint16_t, Q_TEXTURE);
  float *qSortKey = PTR(float, Q_SORT_KEY);
  float *qShadowH = PTR(float, Q_SHADOW_H);
  float *qShadowOffX = PTR(float, Q_SHADOW_OFF_X);
  float *qShadowOffY = PTR(float, Q_SHADOW_OFF_Y);
  const uint8_t *pType = PTR(const uint8_t, P_TYPE);
  const int32_t *pEntity = PTR(const int32_t, P_ENTITY);
  uint16_t *pFrame = PTR(uint16_t, P_FRAME);
  const uint16_t *pAnim = PTR(const uint16_t, P_ANIM);
  uint32_t *ends = PTR(uint32_t, R_ENDS);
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
  /* N-238: a sprite missing from the queue frame before (the other buffer's) enters the view in this one, and its mark
     sends the statics its row holds, which this buffer's last emit may have left unwritten (K_SKIP): a miss, so the full
     emit writes them. */
  const uint32_t *kSeen = keyed && (flags & F_SEEN) == 0 ? PTR(const uint32_t, K_CHANGE) : 0;
  const uint32_t kNow = t[K_FRAME];
  uint32_t flagged = 0;
  /* Rows past the buffer pass the check (the JS reads undefined on both sides of each comparison there)
     and count as other types (their type reads undefined). */
  const uint32_t n = count < maxItems ? count : maxItems;
  uint32_t others = count - n;
  uint32_t repaired = 0;
  uint32_t nAnimated = 0;
  for (uint32_t i = 0; i < n; i++) {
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
      const int32_t g = global_anim(proxy, nSheets, sSheet[idx], anim);
      if (g < 0 || (uint32_t)g >= nAnims) return PERSIST_MISS;
      if ((int32_t)frame >= frameCount[g]) return PERSIST_MISS;
      const uint32_t tex = (uint32_t)(frameStart[g] + (int32_t)frame);
      qTexture[i] = (uint16_t)tex;
      if (aLastTex) aLastTex[idx] = (uint16_t)tex;
      if (keyed) __atomic_fetch_or(&sKeyedDirty[idx], (uint8_t)KEYED_DIRTY_TEXTURE, __ATOMIC_SEQ_CST);
      pFrame[i] = (uint16_t)frame;
      repaired++;
    }
    if (inQueue) {
      if (!sInherit[idx]) {
        qRotC[i] = sRotC[idx];
        qRotS[i] = sRotS[idx];
      }
    } else {
      qX[i] = stX[i];
      qY[i] = stY[i];
      if (sInherit[idx]) {
        qRotC[i] = stRc[i];
        qRotS[i] = stRs[i];
      } else {
        qRotC[i] = sRotC[idx];
        qRotS[i] = sRotS[idx];
      }
    }
    if (sortKey) {
      const double z = sZ ? (double)sZ[idx] : 0.0;
      qSortKey[i] = (float)(ySort ? z * band + (double)cY[i] : z);
    }
    if (shadows) {
      const int cast = scActive && scActive[idx];
      qShadowH[i] = cast ? (scH ? or0(scH[idx]) : 0.0f) : 0.0f;
      if (qShadowOffX) qShadowOffX[i] = cast ? (scOx ? or0(scOx[idx]) : 0.0f) : 0.0f;
      if (qShadowOffY) qShadowOffY[i] = cast ? (scOy ? or0(scOy[idx]) : 0.0f) : 0.0f;
    }
    if (sAnimated[idx]) animated[nAnimated++] = i;
  }

  /* Every row passed: the clocks' frames, in row order. */
  uint32_t moved = 0;
  uint32_t nEnds = 0;
  for (uint32_t a = 0; a < nAnimated; a++) {
    const uint32_t i = animated[a];
    const int32_t idx = cIndex[i];
    const uint32_t anim = sAnim[idx];
    const int32_t g = global_anim(proxy, nSheets, sSheet[idx], anim);
    if (g < 0) continue;
    const int32_t fc = (uint32_t)g < nAnims ? frameCount[g] : 1;
    if (fc <= 1) continue;
    /* DX-GPUANIM: the full emit's clock (sprite_clock and the same frame rule). */
    const uint32_t units = sprite_clock(aStart, aRate, aPlay, idx, sPlay[idx], sSpeed[idx], clockNow);
    uint32_t frame;
    if (sLoop[idx] == 1) {
      frame = units % (uint32_t)fc;
    } else if (units >= (uint32_t)fc) {
      frame = (uint32_t)fc - 1u;
      if (aRate[idx] > 0.0f) {
        ends[2 * nEnds] = (uint32_t)idx;
        ends[2 * nEnds + 1] = anim;
        nEnds++;
      }
    } else {
      frame = units;
    }
    if (frame == aFrame[idx]) continue;
    aFrame[idx] = (uint16_t)frame;
    const int32_t tex = frameStart[g] + (int32_t)frame;
    qTexture[i] = (uint16_t)tex;
    if (keyed) __atomic_fetch_or(&sKeyedDirty[idx], (uint8_t)KEYED_DIRTY_TEXTURE, __ATOMIC_SEQ_CST);
    if (aLastTex) aLastTex[idx] = (uint16_t)tex;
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
      }
      marked += c | texOnly;
      qKey[i] = (uint32_t)idx | (c << 31) | (texOnly ? (KEY_CHANGED | KEY_TEX_ONLY) : 0u);
    }
  }
  counts[0] = nEnds;
  counts[1] = moved;
  counts[2] = repaired;
  counts[3] = (uint32_t)keys;
  counts[4] = marked;
  counts[5] = taken;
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
  const uint8_t *sAnim = PTR(const uint8_t, S_ANIM);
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
