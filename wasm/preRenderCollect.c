/* Pre-render's collect (E-76 W4b): the per-entity loop of PreRenderWorker.collectVisibleEntities
   (src/workers/preRenderWorker.js), written into the main collector as the JS writes it (E-98c/e/f): the sort
   key, type 0, the entity, and the display pose into the collector's pose columns. Every column is a byte offset
   into one shared memory, from the table; 0 marks a column the scene does not have. Arithmetic as the JS does
   it: the cull in double from float32 inputs, the pose in double as _displayPoseOut holds it, each value stored
   as the typed array would store it (`v || 0` is +0 for 0, -0 and NaN).
   `mode` picks a compiled copy of the loop, so the plain walk carries no test it does not need:
   - MODE_BODIES: a sprite with a body takes the published pose (Phase 4: the pose buffers are regions of Box2D's
     block), interpolated toward the latched frame as _displayPose does;
   - MODE_SORT_Y: the sort key is the sprite's foot line (_storeEntitySortY), from the emit's copy of the frame
     sizes and the last texture each sprite drew with.
   A sprite with a layer mask goes through collectRenderable, which stays JS, and so does one whose sort line needs
   a frame that is not resolved yet: the walk stops there and returns its position, the JS collects that one
   sprite and calls again from the next.
   A sprite out of the view may cast its shadow into it (a tree under a low sun, a flyer), and casters are made from the
   queue's rows alone: collect_sprites_casting and collect_sprites_turned_casting queue those too (shadow_in_view, asked only of
   a sprite the cull leaves out). They are the walks of a frame where a shadow may fall in the view from past it (C_CASTS not
   0), so that the others' carry no test for it.
   E-609: with nothing culled, sprites with neither body nor sort line go four at a time where their ids are consecutive
   (collect_plain).
   E-618: with the cull on, collect_screen first leaves out of the list the sprites clearly off the view, and the walk takes
   the ids it kept.
   E-598: collect_roots is _collectPieceRoots' loop: the characters of pieces (Adobe Animate and .lpc), one row each.
   E-702: beside each row it writes, the row under its entity in the row index (O_ROW_OF, pre-render's _spriteRowOf), which
   _drawnPose reads where a halo, a light, an attached decoration or a child needs the pose its entity was collected at:
   the JS walked every row of the frame to build it (N-678's _indexRows, which stays for a frame the kernel does not
   index). A run of four consecutive ids is one store. O_ROW_OF is 0 in a frame that asks no drawn pose (BunnyMark): the
   store is a stream of its own (1 MB at 250 000 sprites, a tenth of the collect's traffic), so the walks test it. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

#include "idRuns.h"
#include "spriteSortLine.h"

/* The column table: COLLECT_SLOTS in src/wasm/kernelTables.js, each slot's meaning written there. */
#include "gen/preRenderCollectTable.h"

enum { MODE_BODIES = 1, MODE_SORT_Y = 2 };

#define INVALID_TEXTURE_ID 0xFFFFFFu

#define PTR(T, c) ((T *)(uintptr_t)t[c])

/* `v || 0` on a number: 0, -0 and NaN become +0. */
INLINE float or0(float v) { return (v == 0.0f || v != v) ? 0.0f : v; }

typedef struct {
  const uint16_t *list16;
  const uint32_t *list32;
  uint32_t wide;
  const uint8_t *tActive;
  const float *x, *y, *rotC, *rotS, *z;
  const uint8_t *sActive, *sVisible;
  const float *halfW, *halfH;
  /* DX-ONEPATH decision 2: SpriteRenderer.spritesheetId is u16. */
  const uint16_t *sSheet;
  const uint16_t *sMask;
  const float *visualRange;
  float *oY;
  uint8_t *oType;
  int32_t *oIndex;
  float *oX, *oPy, *oRc, *oRs, *oZ;
  int32_t *rowOf;
  uint32_t flatRows;
  int32_t *res;
  const uint8_t *rb;
  const float *px, *py, *pc, *ps;
  const float *qx, *qy, *qc, *qs;
  uint32_t interpolate;
  const float *anchorX, *anchorY, *scaleX, *scaleY;
  const uint8_t *inherit;
  const float *faceC, *faceS;
  const uint32_t *lastTexture;
  const uint16_t *frameW, *frameH;
  uint32_t frames;
  const uint8_t *casts;
  const float *castHeight;
  const uint32_t *castTexture;
} cols_t;

INLINE cols_t columns(uint32_t table) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  cols_t k;
  k.list16 = PTR(const uint16_t, LIST);
  k.list32 = PTR(const uint32_t, LIST);
  k.wide = t[LIST_U32];
  k.tActive = PTR(const uint8_t, T_ACTIVE);
  k.x = PTR(const float, T_X);
  k.y = PTR(const float, T_Y);
  k.rotC = PTR(const float, T_ROT_C);
  k.rotS = PTR(const float, T_ROT_S);
  k.z = PTR(const float, T_Z);
  k.sActive = PTR(const uint8_t, S_ACTIVE);
  k.sVisible = PTR(const uint8_t, S_VISIBLE);
  k.halfW = PTR(const float, S_HALF_W);
  k.halfH = PTR(const float, S_HALF_H);
  k.sSheet = PTR(const uint16_t, S_SHEET);
  k.sMask = PTR(const uint16_t, S_MASK);
  k.visualRange = PTR(const float, C_VISUAL_RANGE);
  k.oY = PTR(float, O_Y);
  k.oType = PTR(uint8_t, O_TYPE);
  k.oIndex = PTR(int32_t, O_INDEX);
  k.oX = PTR(float, O_X);
  k.oPy = PTR(float, O_PY);
  k.oRc = PTR(float, O_ROT_C);
  k.oRs = PTR(float, O_ROT_S);
  k.oZ = PTR(float, O_Z);
  k.rowOf = PTR(int32_t, O_ROW_OF);
  k.flatRows = t[O_FLAT_ROWS];
  k.res = PTR(int32_t, RESULTS);
  k.rb = PTR(const uint8_t, B_ACTIVE);
  k.px = PTR(const float, P_X);
  k.py = PTR(const float, P_Y);
  k.pc = PTR(const float, P_ROT_C);
  k.ps = PTR(const float, P_ROT_S);
  k.qx = PTR(const float, Q_X);
  k.qy = PTR(const float, Q_Y);
  k.qc = PTR(const float, Q_ROT_C);
  k.qs = PTR(const float, Q_ROT_S);
  k.interpolate = t[B_INTERPOLATE];
  k.anchorX = PTR(const float, S_ANCHOR_X);
  k.anchorY = PTR(const float, S_ANCHOR_Y);
  k.scaleX = PTR(const float, S_SCALE_X);
  k.scaleY = PTR(const float, S_SCALE_Y);
  k.inherit = PTR(const uint8_t, S_INHERIT);
  k.faceC = PTR(const float, S_FACE_C);
  k.faceS = PTR(const float, S_FACE_S);
  k.lastTexture = PTR(const uint32_t, E_LAST_TEXTURE);
  k.frameW = PTR(const uint16_t, E_FRAME_W);
  k.frameH = PTR(const uint16_t, E_FRAME_H);
  k.frames = t[E_FRAMES];
  k.casts = PTR(const uint8_t, C_CASTS);
  k.castHeight = PTR(const float, C_HEIGHT);
  k.castTexture = PTR(const uint32_t, C_TEXTURE);
  return k;
}

/* A float32 value kept in a word of the table. */
INLINE double value_of(const uint32_t *t, uint32_t slot) {
  float f;
  __builtin_memcpy(&f, &t[slot], sizeof f);
  return (double)f;
}

#include "collectScreen.h"

/* The square of the half extent the cull pads the view with (N-140, src/util/spriteCullReach.js): the sprite's reach from its
   anchor to its farthest corner, so a turn or a flip stays inside; the cached half bounds are half the drawn size,
   and a sprite anchored at its foot (the default) reaches its whole height above its pose. Without bounds, the
   collider's visual range. The square: every sprite out of the view takes this test, and its root was most of it. */
INLINE double half_extent2(const cols_t *k, uint32_t i) {
  float w = 0.0f, h = 0.0f;
  if (k->halfW) {
    w = or0(k->halfW[i]);
    h = k->halfH ? or0(k->halfH[i]) : 0.0f;
    if (!(w > 0.0f)) w = 0.0f;
    if (!(h > 0.0f)) h = 0.0f;
  }
  if (w == 0.0f && h == 0.0f) {
    const float r = k->visualRange ? k->visualRange[i] : 0.0f;
    return r > 0.0f ? (double)r * (double)r : 0.0;
  }
  double ax = k->anchorX ? (double)k->anchorX[i] : 0.5;
  double ay = k->anchorY ? (double)k->anchorY[i] : 0.5;
  if (ax != ax) ax = 0.5;
  if (ay != ay) ay = 0.5;
  const double mx = ax > 1.0 - ax ? ax : 1.0 - ax;
  const double my = ay > 1.0 - ay ? ay : 1.0 - ay;
  const double rx = 2.0 * (double)w * mx;
  const double ry = 2.0 * (double)h * my;
  return rx * rx + ry * ry;
}

/* A pose in double, as _displayPoseOut holds it (a value, so it lives in locals: the kernels have no stack). */
typedef struct { double x, y, c, s; } pose_t;

/* The display pose (_displayPose): a body's published pose when it is live, lerped from the one before it when
   pre-render interpolates, else Transform's. */
INLINE pose_t display_pose(const cols_t *k, uint32_t i, int bodies, double alpha) {
  pose_t p;
  if (bodies && k->rb[i]) {
    const double c = k->pc[i];
    const double s = k->ps[i];
    if (c * c + s * s > 0.25) {
      if (k->interpolate && k->qx) {
        const double c0 = k->qc[i];
        const double s0 = k->qs[i];
        if (c0 * c0 + s0 * s0 > 0.25) {
          const double x0 = k->qx[i];
          const double y0 = k->qy[i];
          p.x = x0 + ((double)k->px[i] - x0) * alpha;
          p.y = y0 + ((double)k->py[i] - y0) * alpha;
          if (c0 == c && s0 == s) {
            p.c = c;
            p.s = s;
            return p;
          }
          const double rc = c0 + (c - c0) * alpha;
          const double rs = s0 + (s - s0) * alpha;
          double len = __builtin_sqrt(rc * rc + rs * rs);
          if (!(len != 0.0)) len = 1.0; /* `|| 1`: 0 and NaN */
          p.c = rc / len;
          p.s = rs / len;
          return p;
        }
      }
      p.x = k->px[i];
      p.y = k->py[i];
      p.c = c;
      p.s = s;
      return p;
    }
  }
  p.x = k->x[i];
  p.y = k->y[i];
  p.c = k->rotC ? (double)k->rotC[i] : 1.0;
  p.s = k->rotS ? (double)or0(k->rotS[i]) : 0.0;
  return p;
}

/* spriteSortFootY (src/util/sortIndexByKey.js) for a sprite that is not feet-anchored (spriteSortLine.h). */
INLINE double foot_y(const cols_t *k, uint32_t i, double poseY, double rc, double rs, double w, double h) {
  return sprite_foot_y(k->anchorX, k->anchorY, k->scaleX, k->scaleY, k->inherit, k->faceC, k->faceS, i, poseY, rc, rs, w, h);
}

/* DX-ONEPATH: collector row n's pose, its four words compared with the ones they overwrite, the bits that differ into
   *differs (by bits; the walk writes RESULTS[3] |= 1 where any did when it stops). Where the collect writes the poses into the queue buffer itself (E-98d), those are the poses that
   buffer held two queue frames ago, so a frame whose rows and poses are all the same says so (pre-render then tells
   Pixi, which may keep its frame: instancedSpriteBatch.js). The old word is in the line the store writes.
   E-687, E-688: the words written are or-ed too into *pose (pose_words: its z in the high half, its turn's, rotC's but
   1.0f's bits and rotS's, in the low), which the walk turns into RESULTS[3]'s COLLECT_ALOFT and COLLECT_TURNED: none set,
   no row it wrote has a z (+0 alone) or a turn (1, +0), which pre-render tells Pixi (preRenderWorker.js, the keyed
   header's POSE word). N-722: one 64-bit word, not two, so the walks' loops hold one register more than before E-687,
   not two. */
INLINE uint32_t pose_word_differs(const float *at, float v) {
  uint32_t a, b;
  __builtin_memcpy(&a, at, 4);
  __builtin_memcpy(&b, &v, 4);
  return a ^ b;
}

INLINE uint32_t word_of(float v) {
  uint32_t w;
  __builtin_memcpy(&w, &v, 4);
  return w;
}

/* RESULTS[3]: bit 0 a pose word differed (DX-ONEPATH), COLLECT_ALOFT a z written was not +0, COLLECT_TURNED a turn written
   was not (1, +0). preRenderWorker.js POSE_SEEN_ALOFT and POSE_SEEN_TURNED are the same bits. */
#define COLLECT_ALOFT 2u
#define COLLECT_TURNED 4u
/* 1.0f's bits. */
#define ONE_BITS 0x3f800000u

/* A pose's z and turn words in one: the z word in the high half, the turn's (rotC's but 1.0f's bits, or-ed with rotS's)
   in the low. Or-ed over rows, the high half is 0 when no z was written but +0, the low when no turn but (1, +0). */
INLINE uint64_t pose_words(float z, float c, float s) {
  return ((uint64_t)word_of(z) << 32) | (uint64_t)((word_of(c) ^ ONE_BITS) | word_of(s));
}

/* A walk's RESULTS[3] bits from its words: the pose compares and the z and turn words or-ed (pose_words). */
INLINE int32_t pose_flags(uint32_t differs, uint64_t pose) {
  return (int32_t)((differs != 0u) | ((pose >> 32) != 0u ? COLLECT_ALOFT : 0u) | ((uint32_t)pose != 0u ? COLLECT_TURNED : 0u));
}

INLINE void put_pose(const cols_t *k, int32_t n, float x, float y, float c, float s, float z, uint32_t *differs,
                     uint64_t *pose) {
  const uint32_t d = pose_word_differs(k->oX + n, x) | pose_word_differs(k->oPy + n, y) | pose_word_differs(k->oRc + n, c)
                     | pose_word_differs(k->oRs + n, s) | pose_word_differs(k->oZ + n, z);
  k->oX[n] = x;
  k->oPy[n] = y;
  k->oRc[n] = c;
  k->oRs[n] = s;
  k->oZ[n] = z;
  *differs |= d;
  *pose |= pose_words(z, c, s);
}

/* The shared tail: queue an on-screen sprite. Returns 0 when it must go through collectRenderable instead. */
INLINE int queue_sprite(const cols_t *k, uint32_t i, float keyY, uint32_t maxItems, double alpha, double sortK,
                        int bodies, int sortY, uint32_t *differs, uint64_t *pose) {
  if (!k->sVisible[i] || !k->sSheet || !k->sSheet[i]) return 1;
  if (k->sMask && k->sMask[i] != 0) return 0;
  int32_t *res = k->res;
  const int32_t n = res[0];
  if ((uint32_t)n < maxItems) {
    float key = keyY;
    if (bodies || sortY) {
      const pose_t p = display_pose(k, i, bodies, alpha);
      if (sortY) {
        double footY = p.y;
        if (!(k->anchorX[i] == 0.5f && k->anchorY[i] == 1.0f)) {
          const uint32_t tex = k->lastTexture[i];
          if (tex == INVALID_TEXTURE_ID) return 0; /* the JS resolves the frame */
          const double w = tex < k->frames ? (double)k->frameW[tex] : 0.0;
          const double h = tex < k->frames ? (double)k->frameH[tex] : 0.0;
          footY = foot_y(k, i, p.y, p.c, p.s, w, h);
        }
        key = (float)(js_round(footY) * sortK);
      }
      put_pose(k, n, (float)p.x, (float)p.y, (float)p.c, (float)p.s, k->z[i], differs, pose);
    } else {
      put_pose(k, n, k->x[i], k->y[i], k->rotC ? k->rotC[i] : 1.0f, k->rotS ? or0(k->rotS[i]) : 0.0f, k->z[i], differs,
               pose);
    }
    k->oY[n] = key;
    k->oType[n] = 0;
    k->oIndex[n] = (int32_t)i;
    if (k->rowOf) k->rowOf[i] = n;
    res[0] = n + 1;
  } else {
    res[2] = 1;
  }
  res[1]++;
  return 1;
}

/* Whether (x, y) is within `reach` of the box [lo, hi] on each axis (a NaN is not). */
INLINE int near_box(v128_t lo, v128_t hi, double x, double y, double reach) {
  const v128_t p = wasm_f64x2_make(x, y);
  const v128_t r = wasm_f64x2_splat(reach);
  return wasm_i64x2_all_true(wasm_v128_and(wasm_f64x2_ge(p, wasm_f64x2_sub(lo, r)), wasm_f64x2_le(p, wasm_f64x2_add(hi, r))));
}

/* Whether the shadow of a caster standing at (x, y) falls in the view: the cull's box [lo, hi] without the part of its margin
   that a shadow does not need (L_INSET_*). The caster stands from z to `top` px of height, `reach` px of picture round each of
   its points. The sun lays its shadow from where its foot lands to where its top does (the box round that line, so one that
   passes near a corner is kept too). A lamp in the view throws no shadow back into it; one past the view throws it L_LAMP_K
   px a px of height at most, and what it throws into the view is no farther from it than the lamp is (L_LAMP_REACH). */
INLINE int shadow_lands(const uint32_t *t, double x, double y, double z, double top, double reach, v128_t lo, v128_t hi) {
  const v128_t at = wasm_f64x2_make(x, y);
  const v128_t sun = wasm_f64x2_make(value_of(t, L_SUN_X), value_of(t, L_SUN_Y));
  const v128_t inset = wasm_f64x2_make(value_of(t, L_INSET_X), value_of(t, L_INSET_Y));
  const v128_t from = wasm_f64x2_add(lo, inset);
  const v128_t to = wasm_f64x2_sub(hi, inset);
  const v128_t foot = wasm_f64x2_add(at, wasm_f64x2_mul(wasm_f64x2_splat(z), sun));
  const v128_t tip = wasm_f64x2_add(at, wasm_f64x2_mul(wasm_f64x2_splat(top), sun));
  const v128_t r = wasm_f64x2_splat(reach);
  const v128_t lit = wasm_v128_and(wasm_f64x2_ge(wasm_f64x2_pmax(foot, tip), wasm_f64x2_sub(from, r)),
                                   wasm_f64x2_le(wasm_f64x2_pmin(foot, tip), wasm_f64x2_add(to, r)));
  if (wasm_i64x2_all_true(lit)) return 1;
  const double up = __builtin_wasm_max_f64(__builtin_fabs(z), __builtin_fabs(top));
  const double lamp = __builtin_wasm_min_f64(up * value_of(t, L_LAMP_K), value_of(t, L_LAMP_REACH));
  return lamp > 0.0 && near_box(from, to, x, y, reach + lamp);
}

/* An anchor's farther side of a picture, as half_extent2 takes it. */
INLINE double anchor_side(float own, float sprites) {
  double a = own != own ? (double)sprites : (double)own;
  if (a != a) a = 0.5;
  return a > 1.0 - a ? a : 1.0 - a;
}

/* Whether sprite i, which the cull leaves out, casts its shadow into the view (shadow_lands), its floor point at (x, y) and
   the square of its picture's reach reach2, both in screen px. It stands as tall as its picture, or as the frame it casts in
   its place (a tree whose sprite is its trunk casts its crown's), times its height scale. Out of line: few sprites are asked,
   and the walk's registers are its rows'. */
static __attribute__((noinline)) int shadow_in_view(uint32_t table, uint32_t i, double x, double y, double zoom,
                                                    double reach2, v128_t lo, v128_t hi) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const double scale = PTR(const float, C_HEIGHT)[i];
  if (!PTR(const uint8_t, C_CASTS)[i] || !(scale > 0.0)) return 0;
  const float *halfH = PTR(const float, S_HALF_H);
  const double half = halfH ? (double)halfH[i] : 0.0;
  double tall = half > 0.0 ? 2.0 * half : 0.0;
  double reach = __builtin_sqrt(reach2);
  const uint32_t own = PTR(const uint32_t, C_TEXTURE)[i];
  if (own != 0 && own <= t[E_FRAMES]) {
    const float ownX = PTR(const float, C_TEX_SCALE_X)[i];
    const float ownY = PTR(const float, C_TEX_SCALE_Y)[i];
    const double sx = __builtin_fabs((double)(ownX != 0.0f ? ownX : PTR(const float, S_SCALE_X)[i]));
    const double sy = __builtin_fabs((double)(ownY != 0.0f ? ownY : PTR(const float, S_SCALE_Y)[i]));
    const double w = (double)PTR(const uint16_t, E_FRAME_W)[own - 1] * sx;
    tall = (double)PTR(const uint16_t, E_FRAME_H)[own - 1] * sy;
    const double rx = w * anchor_side(PTR(const float, C_TEX_ANCHOR_X)[i], PTR(const float, S_ANCHOR_X)[i]);
    const double ry = tall * anchor_side(PTR(const float, C_TEX_ANCHOR_Y)[i], PTR(const float, S_ANCHOR_Y)[i]);
    reach = __builtin_sqrt(rx * rx + ry * ry) * zoom;
  }
  const double z = PTR(const float, T_Z)[i];
  return shadow_lands(t, x, y, z, z + tall * scale * value_of(t, L_TOP), reach, lo, hi);
}

#define ENTITY(idx) (k.list16 ? (k.wide ? k.list32[idx] : (uint32_t)k.list16[idx]) : (uint32_t)(idx))

/* collectVisibleEntities' loop, camera not turned. `casting` (a constant): the sprites shadow_in_view keeps too. */
INLINE uint32_t walk(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, uint32_t skipCull,
                     double keyYd, double zoom, double offX, double offY, double minX, double maxX, double minY,
                     double maxY, double alpha, double sortK, double liftK, int bodies, int sortY, int casting) {
  const cols_t k = columns(table);
  const float keyY = (float)keyYd;
  const double zoom2 = zoom * zoom;
  /* DX-ONEPATH: the bits of the poses written that differ from the words they overwrote (put_pose). */
  uint32_t differs = 0;
  /* E-687, E-688: the z and turn words written (put_pose). */
  uint64_t poseWords = 0;
  const v128_t lo = wasm_f64x2_make(minX, minY);
  const v128_t hi = wasm_f64x2_make(maxX, maxY);
  const v128_t zero = wasm_f64x2_splat(0.0);
  for (uint32_t idx = from; idx < count; idx++) {
    const uint32_t i = ENTITY(idx);
    if (!k.tActive[i] || !k.sActive[i]) continue;
    if (!skipCull) {
      const double sx = (double)k.x[i] * zoom - offX;
      const double sy = (double)k.y[i] * zoom - offY;
      /* DX-WORLD3D: drawn z × heightScaleY higher (liftK: that times the zoom), so the sprite spans its floor point and
         its lifted one (below the floor for a negative z): the span's ends are tested, the same point twice at z = 0. */
      const double sl = sy - (double)k.z[i] * liftK;
      /* How far past the view it is on each axis (a NaN stays one, and is in no view). A pose in the view needs no extent
         (the same answer, without its four loads). */
      const v128_t top = wasm_f64x2_make(sx, sl < sy ? sl : sy);
      const v128_t bottom = wasm_f64x2_make(sx, sl < sy ? sy : sl);
      const v128_t d = wasm_f64x2_pmax(wasm_f64x2_pmax(wasm_f64x2_sub(lo, bottom), wasm_f64x2_sub(top, hi)), zero);
      if (!wasm_i64x2_all_true(wasm_f64x2_le(d, zero))) {
        const double extent2 = half_extent2(&k, i) * zoom2;
        if (!wasm_i64x2_all_true(wasm_f64x2_le(wasm_f64x2_mul(d, d), wasm_f64x2_splat(extent2)))
            && !(casting && shadow_in_view(table, i, sx, sy, zoom, extent2, lo, hi))) continue;
      }
    }
    if (!queue_sprite(&k, i, keyY, maxItems, alpha, sortK, bodies, sortY, &differs, &poseWords)) {
      k.res[3] |= pose_flags(differs, poseWords);
      return idx;
    }
  }
  k.res[3] |= pose_flags(differs, poseWords);
  return count;
}

/* The turned camera's copy (E-51): each point turns into view space and is tested against the view plus the
   margin, limW and limH as the JS computes them. */
INLINE uint32_t walk_turned(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, double keyYd,
                            double zoom, double offX, double offY, double halfCw, double halfCh, double rc,
                            double rs, double limW, double limH, double alpha, double sortK, double liftK, int bodies,
                            int sortY, int casting) {
  const cols_t k = columns(table);
  const float keyY = (float)keyYd;
  const double zoom2 = zoom * zoom;
  uint32_t differs = 0;
  uint64_t poseWords = 0;
  const v128_t lim = wasm_f64x2_make(limW, limH);
  const v128_t zero = wasm_f64x2_splat(0.0);
  for (uint32_t idx = from; idx < count; idx++) {
    const uint32_t i = ENTITY(idx);
    if (!k.tActive[i] || !k.sActive[i]) continue;
    /* DX-WORLD3D: the span from the floor point to the lifted one (walk's sl) as its middle and half its length, which
       pads the reach (both nothing at z = 0). */
    const double half = 0.5 * (double)k.z[i] * liftK;
    const double dx = (double)k.x[i] * zoom - offX - halfCw;
    const double dy = (double)k.y[i] * zoom - offY - halfCh - half;
    const double u = rc * dx - rs * dy;
    const double v = rs * dx + rc * dy;
    const v128_t e = wasm_f64x2_sub(wasm_f64x2_abs(wasm_f64x2_make(u, v)), lim);
    if (wasm_v128_any_true(wasm_f64x2_gt(e, zero))) {
      const v128_t past = wasm_f64x2_pmax(e, zero);
      const double reach2 = half_extent2(&k, i) * zoom2;
      const double pad = __builtin_fabs(half);
      const double extent2 = reach2 + pad * (2.0 * __builtin_sqrt(reach2) + pad);
      /* (u, v) is the span's middle: the floor point is `half` back. */
      if (wasm_v128_any_true(wasm_f64x2_gt(wasm_f64x2_mul(past, past), wasm_f64x2_splat(extent2)))
          && !(casting && shadow_in_view(table, i, u - rs * half, v + rc * half, zoom, reach2, wasm_f64x2_neg(lim), lim))) continue;
    }
    if (!queue_sprite(&k, i, keyY, maxItems, alpha, sortK, bodies, sortY, &differs, &poseWords)) {
      k.res[3] |= pose_flags(differs, poseWords);
      return idx;
    }
  }
  k.res[3] |= pose_flags(differs, poseWords);
  return count;
}

/* Four words of a collector column taken from four entities; the bits that differ from the ones overwritten are or-ed into
   *differs (put_pose's word, for four rows). */
INLINE void put_four(float *at, v128_t v, v128_t *differs) {
  *differs = wasm_v128_or(*differs, wasm_v128_xor(wasm_v128_load(at), v));
  wasm_v128_store(at, v);
}

/* Four words where they are not the ones there already: a column that rarely changes, whose lines then need not go back to
   memory. */
INLINE void keep_four(void *at, v128_t v) {
  if (wasm_v128_any_true(wasm_v128_xor(wasm_v128_load(at), v))) wasm_v128_store(at, v);
}

/* E-687, E-688: put_pose's z and turn words, for four rows (the rotS words as written, after or0), in one vector (N-722: a
   register the run loop holds, not two): run_pose_words. */
typedef struct { v128_t differs, pose; } run_words_t;

/* Four rows' z words narrowed into the low four 16-bit lanes, their turns' (pose_words' low half) into the high four.
   Signed saturation keeps a word that is not 0 so (a positive one to 1 .. 32767, a negative one to -32768 .. -1), so the
   lanes or-ed over the runs are 0 exactly where every word was. */
INLINE v128_t run_pose_words(v128_t z, v128_t c, v128_t s) {
  return wasm_i16x8_narrow_i32x4(z, wasm_v128_or(wasm_v128_xor(c, wasm_i32x4_splat((int32_t)ONE_BITS)), s));
}

/* List positions idx .. idx + 3 as queue_sprite queues each with no body and no sort line, a column at a time, when they are
   four consecutive ids, each active, visible, with a sheet and no layer mask. Else 0, with nothing written: they go one by
   one. */
INLINE int queue_run(const cols_t *k, uint32_t idx, uint32_t n, float keyY, run_words_t *w) {
  const uint32_t i = k->list32[idx];
  const v128_t ids = run_of(i);
  if (!wasm_i32x4_all_true(wasm_i32x4_eq(ids, wasm_v128_load(k->list32 + idx)))) return 0;
  if (!all_four(four8(k->tActive + i) & four8(k->sActive + i) & four8(k->sVisible + i))) return 0;
  if (k->sMask && four16(k->sMask + i) != 0) return 0;
  if (!wasm_i16x8_all_true(wasm_v128_load64_splat(k->sSheet + i))) return 0;
  const v128_t c = wasm_v128_load(k->rotC + i);
  /* or0: 0, -0 and NaN are not over 0 either way. */
  const v128_t s0 = wasm_v128_load(k->rotS + i);
  const v128_t s = wasm_v128_and(s0, wasm_f32x4_gt(wasm_f32x4_abs(s0), wasm_f32x4_splat(0.0f)));
  const v128_t z = wasm_v128_load(k->z + i);
  put_four(k->oX + n, wasm_v128_load(k->x + i), &w->differs);
  put_four(k->oPy + n, wasm_v128_load(k->y + i), &w->differs);
  /* No turn and no z where the rows hold none (flatRows): the three columns, a third of the walk's traffic, stay unread. */
  const v128_t pose = run_pose_words(z, c, s);
  if (n + RUN > k->flatRows || wasm_v128_any_true(pose)) {
    put_four(k->oRc + n, c, &w->differs);
    put_four(k->oRs + n, s, &w->differs);
    put_four(k->oZ + n, z, &w->differs);
    w->pose = wasm_v128_or(w->pose, pose);
  }
  keep_four(k->oY + n, wasm_f32x4_splat(keyY));
  if (four8(k->oType + n) != 0u) __builtin_memset(k->oType + n, 0, 4);
  keep_four(k->oIndex + n, ids);
  /* E-702: ids i .. i + 3 at rows n .. n + 3. */
  if (k->rowOf) wasm_v128_store(k->rowOf + i, wasm_i32x4_add(wasm_i32x4_splat((int32_t)n), wasm_i32x4_make(0, 1, 2, 3)));
  return 1;
}

/* Every run of four from list position idx on, up to the first four that are none; returns the positions taken. */
INLINE uint32_t queue_runs(const cols_t *k, uint32_t idx, uint32_t count, uint32_t maxItems, float keyY, uint32_t *differs,
                           uint64_t *pose) {
  const uint32_t first = (uint32_t)k->res[0];
  uint32_t n = first;
  run_words_t w = {wasm_i32x4_splat(0), wasm_i32x4_splat(0)};
  while (count - idx >= RUN && n + RUN <= maxItems && queue_run(k, idx, n, keyY, &w)) {
    idx += RUN;
    n += RUN;
  }
  k->res[0] = (int32_t)n;
  k->res[1] += (int32_t)(n - first);
  *differs |= (uint32_t)wasm_v128_any_true(w.differs);
  /* pose_words' halves: a z lane not 0 into the high one, a turn lane into the low. */
  *pose |= ((uint64_t)(wasm_i64x2_extract_lane(w.pose, 0) != 0) << 32) | (uint64_t)(wasm_i64x2_extract_lane(w.pose, 1) != 0);
  return n - first;
}

/* E-609: collect_sprites' walk where nothing is culled and no sprite has a body or a sort line, its sprites four at a time
   where they can be. A function of its own (exported, or wasm-opt would put it into its one caller): the loops of the
   other scenes keep their registers. */
__attribute__((noinline, export_name("collect_plain")))
uint32_t collect_plain(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, double keyYd) {
  const cols_t k = columns(table);
  const float keyY = (float)keyYd;
  /* A 32-bit list, and every column a run loads. */
  const int runs = k.list32 && k.wide && k.sSheet && k.rotC && k.rotS;
  uint32_t differs = 0;
  uint64_t poseWords = 0;
  uint32_t wait = RUN;
  uint32_t idx = from;
  while (idx < count) {
    uint32_t end = count;
    if (runs) {
      const uint32_t taken = queue_runs(&k, idx, count, maxItems, keyY, &differs, &poseWords);
      idx += taken;
      wait = run_wait(wait, taken);
      if (count - idx > wait) end = idx + wait;
    }
    for (; idx < end; idx++) {
      const uint32_t i = ENTITY(idx);
      if (!k.tActive[i] || !k.sActive[i]) continue;
      if (!queue_sprite(&k, i, keyY, maxItems, 0.0, 0.0, 0, 0, &differs, &poseWords)) {
        k.res[3] |= pose_flags(differs, poseWords);
        return idx;
      }
    }
  }
  k.res[3] |= pose_flags(differs, poseWords);
  return count;
}

/* E-618: screens the list's first `count` sprites into `kept` (collectScreen.h), and returns how many it kept: `count` where
   it left none out, or where a column it needs is not there (`kept` is then not to be read). The view in screen px, its middle
   and half its size with the cull's margin, the camera's turn (1, 0 without one). In a frame where shadows are cast
   (C_CASTS), a caster whose shadow may be in the view is kept too. */
__attribute__((export_name("collect_screen")))
uint32_t collect_screen(uint32_t table, uint32_t count, uint32_t kept, double zoom, double midX, double midY, double halfW,
                        double halfH, double rc, double rs, double liftK) {
  const cols_t k = columns(table);
  if (!k.list32 || !k.wide || !k.halfW || !k.halfH || !k.anchorX || !k.anchorY || !(zoom > 0.0)) return count;
  const double px = 1.0 / zoom;
  const double slack = VIEW_SLACK * px * (__builtin_fabs(midX) + __builtin_fabs(midY) + halfW + halfH);
  const screen_view_t s = {
    wasm_f32x4_splat((float)(midX * px)), wasm_f32x4_splat((float)(midY * px)),
    wasm_f32x4_splat((float)(halfW * px + slack)), wasm_f32x4_splat((float)(halfH * px + slack)),
    wasm_f32x4_splat((float)rc), wasm_f32x4_splat((float)rs),
    wasm_f32x4_splat((float)(__builtin_fabs(liftK) * px * (1.0 + SHARE_SLACK))),
  };
  uint32_t *out = (uint32_t *)(uintptr_t)kept;
  if (!k.casts) return rs == 0.0 ? screen_list(&k, count, out, &s, 0, 0, 0) : screen_list(&k, count, out, &s, 0, 1, 0);
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const screen_land_t land = {
    wasm_f32x4_splat((float)(value_of(t, L_SUN_X) * px)), wasm_f32x4_splat((float)(value_of(t, L_SUN_Y) * px)),
    wasm_f32x4_splat((float)value_of(t, L_TOP)),
    wasm_f32x4_splat((float)(value_of(t, L_LAMP_K) * px)), wasm_f32x4_splat((float)(value_of(t, L_LAMP_REACH) * px)),
    wasm_f32x4_splat((float)((halfW - value_of(t, L_INSET_X)) * px + slack)),
    wasm_f32x4_splat((float)((halfH - value_of(t, L_INSET_Y)) * px + slack)),
  };
  return rs == 0.0 ? screen_list(&k, count, out, &s, &land, 0, 1) : screen_list(&k, count, out, &s, &land, 1, 1);
}

/* From list position `from` to `count`; returns `count` when it walked them all, or the position of a sprite the
   JS must collect. skipCull queues without the test. alpha and sortK serve MODE_BODIES and MODE_SORT_Y. liftK: the screen
   px a px of height lifts a sprite (DX-WORLD3D: heightScaleY times the zoom). */
__attribute__((export_name("collect_sprites")))
uint32_t collect_sprites(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, uint32_t skipCull,
                         double keyYd, double zoom, double offX, double offY,
                         double minX, double maxX, double minY, double maxY,
                         uint32_t mode, double alpha, double sortK, double liftK) {
#define WALK(B, S) walk(table, from, count, maxItems, skipCull, keyYd, zoom, offX, offY, minX, maxX, minY, maxY, \
                        alpha, sortK, liftK, B, S, 0)
  if (skipCull && (mode & 3) == 0) return collect_plain(table, from, count, maxItems, keyYd);
  switch (mode & 3) {
    case MODE_BODIES: return WALK(1, 0);
    case MODE_SORT_Y: return WALK(0, 1);
    case MODE_BODIES | MODE_SORT_Y: return WALK(1, 1);
    default: return WALK(0, 0);
  }
#undef WALK
}

/* collect_sprites in a frame where shadows are cast. */
__attribute__((export_name("collect_sprites_casting")))
uint32_t collect_sprites_casting(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, uint32_t skipCull,
                                 double keyYd, double zoom, double offX, double offY,
                                 double minX, double maxX, double minY, double maxY,
                                 uint32_t mode, double alpha, double sortK, double liftK) {
#define WALK(B, S) walk(table, from, count, maxItems, skipCull, keyYd, zoom, offX, offY, minX, maxX, minY, maxY, \
                        alpha, sortK, liftK, B, S, 1)
  switch (mode & 3) {
    case MODE_BODIES: return WALK(1, 0);
    case MODE_SORT_Y: return WALK(0, 1);
    case MODE_BODIES | MODE_SORT_Y: return WALK(1, 1);
    default: return WALK(0, 0);
  }
#undef WALK
}

__attribute__((export_name("collect_sprites_turned")))
uint32_t collect_sprites_turned(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems,
                                double keyYd, double zoom, double offX, double offY,
                                double halfCw, double halfCh, double rc, double rs, double limW, double limH,
                                uint32_t mode, double alpha, double sortK, double liftK) {
#define WALK(B, S) walk_turned(table, from, count, maxItems, keyYd, zoom, offX, offY, halfCw, halfCh, rc, rs, \
                               limW, limH, alpha, sortK, liftK, B, S, 0)
  switch (mode & 3) {
    case MODE_BODIES: return WALK(1, 0);
    case MODE_SORT_Y: return WALK(0, 1);
    case MODE_BODIES | MODE_SORT_Y: return WALK(1, 1);
    default: return WALK(0, 0);
  }
#undef WALK
}

/* collect_sprites_turned in a frame where shadows are cast. */
__attribute__((export_name("collect_sprites_turned_casting")))
uint32_t collect_sprites_turned_casting(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems,
                                        double keyYd, double zoom, double offX, double offY,
                                        double halfCw, double halfCh, double rc, double rs, double limW, double limH,
                                        uint32_t mode, double alpha, double sortK, double liftK) {
#define WALK(B, S) walk_turned(table, from, count, maxItems, keyYd, zoom, offX, offY, halfCw, halfCh, rc, rs, \
                               limW, limH, alpha, sortK, liftK, B, S, 1)
  switch (mode & 3) {
    case MODE_BODIES: return WALK(1, 0);
    case MODE_SORT_Y: return WALK(0, 1);
    case MODE_BODIES | MODE_SORT_Y: return WALK(1, 1);
    default: return WALK(0, 0);
  }
#undef WALK
}

/* E-598: the characters of pieces (type 6, one row a root) of one component, from list position `from` to `count`: its
   columns are in the S_* slots (writeRootColumns), Transform's, the poses' and the collector's where the sprites' walk of
   this frame left them. On screen: by the circle round the pivot that holds its clip's bounds at any rotation, at the larger
   scale; one in the air as far again as it is drawn up (lift, world px a px of z); or, where shadows are cast, by where its own
   may fall (shadow_lands: it stands as tall as its clip reaches from the pivot). Its key is its pose's row
   (_storeEntitySortY), in every scene: its pieces take it. Few components have it and no mode is a test a row can feel, so
   there is one copy. results[1] counts the characters drawn. Returns `count`, or the position of one whose layer mask has a
   bit of `elsewhere` (the sprite-queue layers but the entities'), which collectRenderable queues. */
__attribute__((export_name("collect_roots")))
uint32_t collect_roots(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, uint32_t skipCull, double zoom,
                       double offX, double offY, double minX, double maxX, double minY, double maxY, uint32_t mode,
                       double alpha, double sortK, double lift, uint32_t elsewhere) {
  const cols_t k = columns(table);
  const int bodies = (int)(mode & MODE_BODIES);
  const v128_t lo = wasm_f64x2_make(minX, minY);
  const v128_t hi = wasm_f64x2_make(maxX, maxY);
  int32_t *res = k.res;
  uint32_t differs = 0;
  uint64_t poseWords = 0;
  uint32_t stop = count;
  for (uint32_t idx = from; idx < count; idx++) {
    const uint32_t i = ENTITY(idx);
    if (!k.tActive[i] || !k.sActive[i] || !k.sVisible[i]) continue;
    const double z = k.z[i];
    const double px = (double)k.x[i] * zoom - offX;
    const double py = (double)k.y[i] * zoom - offY;
    /* A pose in the view needs no extent. */
    if (!skipCull && !near_box(lo, hi, px, py, 0.0)) {
      const double hw = k.halfW[i];
      const double hh = k.halfH[i];
      const double sx = __builtin_fabs((double)k.scaleX[i]);
      const double sy = __builtin_fabs((double)k.scaleY[i]);
      const double reach = __builtin_sqrt(hw * hw + hh * hh) * (sx > sy ? sx : sy) * zoom;
      if (!near_box(lo, hi, px, py, reach + __builtin_fabs(z) * lift * zoom)) {
        if (!k.casts || !k.casts[i] || !(k.castHeight[i] > 0.0f)) continue;
        const uint32_t *t = (const uint32_t *)(uintptr_t)table;
        const double top = z + hh * sy * (double)k.castHeight[i] * value_of(t, L_TOP);
        if (!shadow_lands(t, px, py, z, top, reach, lo, hi)) continue;
      }
    }
    if (k.sMask && ((uint32_t)k.sMask[i] & elsewhere) != 0u) {
      stop = idx;
      break;
    }
    const int32_t n = res[0];
    if ((uint32_t)n < maxItems) {
      const pose_t p = display_pose(&k, i, bodies, alpha);
      put_pose(&k, n, (float)p.x, (float)p.y, (float)p.c, (float)p.s, (float)z, &differs, &poseWords);
      k.oY[n] = (float)(js_round(p.y) * sortK);
      k.oType[n] = 6;
      k.oIndex[n] = (int32_t)i;
      if (k.rowOf) k.rowOf[i] = n;
      res[0] = n + 1;
    } else {
      res[2] = 1;
    }
    res[1]++;
  }
  res[3] |= pose_flags(differs, poseWords);
  return stop;
}
