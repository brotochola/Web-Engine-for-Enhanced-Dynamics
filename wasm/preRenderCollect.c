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
   A sprite in the air (z not 0) out of the view may cast its shadow into it, and casters are made from the queue's rows
   alone: collect_sprites_aloft and collect_sprites_turned_aloft queue those too. They are the walk of a frame where
   something has a z and casts, so that the others' carries no test for it.
   E-609: with nothing culled, sprites with neither body nor sort line go four at a time where their ids are consecutive
   (collect_plain).
   E-618: with the cull on, collect_screen first leaves out of the list the sprites clearly off the view, and the walk takes
   the ids it kept.
   E-520: collect_decorations is collectVisibleDecorations' loop the same way, for the decorations with no parent that go
   to the main collector alone (a barrio's house faces: R-1360 found their cost is the count of pieces, and the JS collect
   was ~40 ns a decoration); an attached one, or one a custom layer takes, is handed back.
   E-598: collect_roots is _collectPieceRoots' loop: the characters of pieces (Adobe Animate and .lpc), one row each. */
#include <stdint.h>
#include <wasm_simd128.h>
#include "anyBits.h"

#define INLINE static inline __attribute__((always_inline))

#include "idRuns.h"

enum {
  L_LIST,      /* the sprite query's entity list, or 0 for a scan of every index */
  L_LIST_U32,  /* a value: 1 when the list holds 32-bit ids, 0 for 16-bit */
  T_ACTIVE, T_X, T_Y, T_ROT_C, T_ROT_S,
  S_ACTIVE, S_VISIBLE, S_HALF_W, S_HALF_H, S_SHEET, S_MASK,
  C_VISUAL_RANGE,
  O_Y, O_TYPE, O_INDEX, O_X, O_PY, O_ROT_C, O_ROT_S,
  R_RESULTS,   /* i32: [0] the collector's count, [1] sprites queued or full, [2] 1 once the collector was full */
  /* MODE_BODIES: RigidBody.active, the latched pose (x, y, rotC, rotS) and the one before it (0 when none) */
  B_ACTIVE, P_X, P_Y, P_ROT_C, P_ROT_S, Q_X, Q_Y, Q_ROT_C, Q_ROT_S,
  B_INTERPOLATE, /* a value: 1 when pre-render interpolates the physics pose */
  /* MODE_SORT_Y: SpriteRenderer's anchor, scale and own facing, the last texture, the frame sizes */
  S_ANCHOR_X, S_ANCHOR_Y, S_SCALE_X, S_SCALE_Y, S_INHERIT, S_FACE_C, S_FACE_S,
  E_LAST_TEXTURE, E_FRAME_W, E_FRAME_H,
  E_FRAMES,    /* a value: the frame sizes' length */
  /* E-520, collect_decorations: the visible decorations' ids (a copy of the particle worker's published list), a value 1
     when they are 32-bit, DecorationComponent.parentEntityIndex and a value 1 when it is 32-bit, then the columns the
     collect reads (layerMask, x, y, offsetX, offsetY, sortOffsetY, innerZ, rotC, rotS) and depthFootDy, which it writes.
     The collector is the O_* columns, its count R_RESULTS[0]. */
  D_LIST, D_LIST_U32, D_PARENT, D_PARENT_U32,
  D_MASK, D_X, D_Y, D_OFF_X, D_OFF_Y, D_SORT_OFF_Y, D_INNER_Z, D_ROT_C, D_ROT_S, D_FOOT,
  /* DX-WORLD3D: Transform.z (px of height above the floor) and the collector's z column (the queue's, as the pose's). */
  T_Z, O_Z,
  /* ShadowCaster.active, which the aloft walks alone read (the JS takes them where the scene has casters). */
  C_CASTS,
  SLOT_COUNT
};

enum { MODE_BODIES = 1, MODE_SORT_Y = 2 };

#define INVALID_TEXTURE_ID 0xFFFFFFu

#define PTR(T, c) ((T *)(uintptr_t)t[c])

/* `v || 0` on a number: 0, -0 and NaN become +0. */
INLINE float or0(float v) { return (v == 0.0f || v != v) ? 0.0f : v; }

/* Math.round: the nearest integer, halves toward +Infinity, -0 for [-0.5, -0]. */
INLINE double js_round(double v) {
  double r = __builtin_floor(v);
  if (v - r >= 0.5) r += 1.0;
  if (r == 0.0 && v < 0.0) r = -0.0;
  return r;
}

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
} cols_t;

INLINE cols_t columns(uint32_t table) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  cols_t k;
  k.list16 = PTR(const uint16_t, L_LIST);
  k.list32 = PTR(const uint32_t, L_LIST);
  k.wide = t[L_LIST_U32];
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
  k.res = PTR(int32_t, R_RESULTS);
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
  return k;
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

/* spriteSortFootY (src/util/sortIndexByKey.js) for a sprite that is not feet-anchored. */
INLINE double foot_y(const cols_t *k, uint32_t i, double poseY, double rc, double rs, double w, double h) {
  const double ax = k->anchorX[i];
  const double ay = k->anchorY[i];
  const double sy = k->scaleY[i];
  const double ox = (0.5 - ax) * w * (double)k->scaleX[i];
  const double oy = sy < 0 ? -ay * h * sy : (1 - ay) * h * sy;
  if (k->inherit && !k->inherit[i]) {
    rc = k->faceC[i];
    rs = k->faceS[i];
  }
  return poseY + ox * rs + oy * rc;
}

/* DX-ONEPATH: collector row n's pose, its four words compared with the ones they overwrite, the bits that differ into
   *differs (by bits; the walk writes R_RESULTS[3] |= 1 where any did when it stops). Where the collect writes the poses into the queue buffer itself (E-98d), those are the poses that
   buffer held two queue frames ago, so a frame whose rows and poses are all the same says so (pre-render then tells
   Pixi, which may keep its frame: instancedSpriteBatch.js). The old word is in the line the store writes. */
INLINE uint32_t pose_word_differs(const float *at, float v) {
  uint32_t a, b;
  __builtin_memcpy(&a, at, 4);
  __builtin_memcpy(&b, &v, 4);
  return a ^ b;
}

INLINE void put_pose(const cols_t *k, int32_t n, float x, float y, float c, float s, float z, uint32_t *differs) {
  const uint32_t d = pose_word_differs(k->oX + n, x) | pose_word_differs(k->oPy + n, y) | pose_word_differs(k->oRc + n, c)
                     | pose_word_differs(k->oRs + n, s) | pose_word_differs(k->oZ + n, z);
  k->oX[n] = x;
  k->oPy[n] = y;
  k->oRc[n] = c;
  k->oRs[n] = s;
  k->oZ[n] = z;
  *differs |= d;
}

/* The shared tail: queue an on-screen sprite. Returns 0 when it must go through collectRenderable instead. */
INLINE int queue_sprite(const cols_t *k, uint32_t i, float keyY, uint32_t maxItems, double alpha, double sortK,
                        int bodies, int sortY, uint32_t *differs) {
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
      put_pose(k, n, (float)p.x, (float)p.y, (float)p.c, (float)p.s, k->z[i], differs);
    } else {
      put_pose(k, n, k->x[i], k->y[i], k->rotC ? k->rotC[i] : 1.0f, k->rotS ? or0(k->rotS[i]) : 0.0f, k->z[i], differs);
    }
    k->oY[n] = key;
    k->oType[n] = 0;
    k->oIndex[n] = (int32_t)i;
    res[0] = n + 1;
  } else {
    res[2] = 1;
  }
  res[1]++;
  return 1;
}

/* Where the shadows of a sprite in the air land, in screen px a px of its z: the sun's shift of the floor point (x, y), and
   how far from it a lamp throws one at most (lampK a px of z, never past lampReach: preRenderWorker.js _findFlyers). */
typedef struct { double sunX, sunY, lampK, lampReach; } land_t;

/* Whether (x, y) is within `reach` of the box [lo, hi] on each axis (a NaN is not). */
INLINE int near_box(v128_t lo, v128_t hi, double x, double y, double reach) {
  const v128_t p = wasm_f64x2_make(x, y);
  const v128_t r = wasm_f64x2_splat(reach);
  return wasm_i64x2_all_true(wasm_v128_and(wasm_f64x2_ge(p, wasm_f64x2_sub(lo, r)), wasm_f64x2_le(p, wasm_f64x2_add(hi, r))));
}

/* Whether a sprite the cull leaves out, its floor point at (x, y) and its reach squared reach2, may cast a shadow into the
   view [lo, hi]: one that casts, in the air, its reach round where the sun lands that point, or round the point itself as
   far as a lamp could throw it. */
INLINE int shadow_in_view(const cols_t *k, uint32_t i, const land_t *land, v128_t lo, v128_t hi, double x, double y,
                          double reach2) {
  const double z = k->z[i];
  if (z == 0.0 || !k->casts[i]) return 0;
  const double reach = __builtin_sqrt(reach2);
  const double lamp = __builtin_fabs(z) * land->lampK;
  return near_box(lo, hi, x + z * land->sunX, y + z * land->sunY, reach)
         || near_box(lo, hi, x, y, reach + (lamp < land->lampReach ? lamp : land->lampReach));
}

#define ENTITY(idx) (k.list16 ? (k.wide ? k.list32[idx] : (uint32_t)k.list16[idx]) : (uint32_t)(idx))

/* collectVisibleEntities' loop, camera not turned. `aloft` (a constant): the sprites shadow_in_view keeps too. */
INLINE uint32_t walk(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, uint32_t skipCull,
                     double keyYd, double zoom, double offX, double offY, double minX, double maxX, double minY,
                     double maxY, double alpha, double sortK, double liftK, int bodies, int sortY, int aloft,
                     const land_t land) {
  const cols_t k = columns(table);
  const float keyY = (float)keyYd;
  const double zoom2 = zoom * zoom;
  /* DX-ONEPATH: the bits of the poses written that differ from the words they overwrote (put_pose). */
  uint32_t differs = 0;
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
            && !(aloft && shadow_in_view(&k, i, &land, lo, hi, sx, sy, extent2))) continue;
      }
    }
    if (!queue_sprite(&k, i, keyY, maxItems, alpha, sortK, bodies, sortY, &differs)) {
      k.res[3] |= (int32_t)(differs != 0u);
      return idx;
    }
  }
  k.res[3] |= (int32_t)(differs != 0u);
  return count;
}

/* The turned camera's copy (E-51): each point turns into view space and is tested against the view plus the
   margin, limW and limH as the JS computes them. */
INLINE uint32_t walk_turned(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, double keyYd,
                            double zoom, double offX, double offY, double halfCw, double halfCh, double rc,
                            double rs, double limW, double limH, double alpha, double sortK, double liftK, int bodies,
                            int sortY, int aloft, const land_t land) {
  const cols_t k = columns(table);
  const float keyY = (float)keyYd;
  const double zoom2 = zoom * zoom;
  uint32_t differs = 0;
  const v128_t lim = wasm_f64x2_make(limW, limH);
  const v128_t zero = wasm_f64x2_splat(0.0);
  /* The sun's shift in view space. */
  const land_t turned = {rc * land.sunX - rs * land.sunY, rs * land.sunX + rc * land.sunY, land.lampK, land.lampReach};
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
          && !(aloft && shadow_in_view(&k, i, &turned, wasm_f64x2_neg(lim), lim, u - rs * half, v + rc * half, reach2))) continue;
    }
    if (!queue_sprite(&k, i, keyY, maxItems, alpha, sortK, bodies, sortY, &differs)) {
      k.res[3] |= (int32_t)(differs != 0u);
      return idx;
    }
  }
  k.res[3] |= (int32_t)(differs != 0u);
  return count;
}

/* Four words of a collector column taken from four entities; the bits that differ from the ones overwritten are or-ed into
   *differs (put_pose's word, for four rows). */
INLINE void put_four(float *at, v128_t v, v128_t *differs) {
  *differs = wasm_v128_or(*differs, wasm_v128_xor(wasm_v128_load(at), v));
  wasm_v128_store(at, v);
}

/* List positions idx .. idx + 3 as queue_sprite queues each with no body and no sort line, a column at a time, when they are
   four consecutive ids, each active, visible, with a sheet and no layer mask. Else 0, with nothing written: they go one by
   one. */
INLINE int queue_run(const cols_t *k, uint32_t idx, uint32_t n, float keyY, v128_t *differs) {
  const uint32_t i = k->list32[idx];
  const v128_t ids = run_of(i);
  if (!wasm_i32x4_all_true(wasm_i32x4_eq(ids, wasm_v128_load(k->list32 + idx)))) return 0;
  if (!all_four(four8(k->tActive + i) & four8(k->sActive + i) & four8(k->sVisible + i))) return 0;
  if (k->sMask && four16(k->sMask + i) != 0) return 0;
  if (!wasm_i16x8_all_true(wasm_v128_load64_splat(k->sSheet + i))) return 0;
  const v128_t s = wasm_v128_load(k->rotS + i);
  put_four(k->oX + n, wasm_v128_load(k->x + i), differs);
  put_four(k->oPy + n, wasm_v128_load(k->y + i), differs);
  put_four(k->oRc + n, wasm_v128_load(k->rotC + i), differs);
  /* or0: 0, -0 and NaN are not over 0 either way. */
  put_four(k->oRs + n, wasm_v128_and(s, wasm_f32x4_gt(wasm_f32x4_abs(s), wasm_f32x4_splat(0.0f))), differs);
  put_four(k->oZ + n, wasm_v128_load(k->z + i), differs);
  wasm_v128_store(k->oY + n, wasm_f32x4_splat(keyY));
  __builtin_memset(k->oType + n, 0, 4);
  wasm_v128_store(k->oIndex + n, ids);
  return 1;
}

/* Every run of four from list position idx on, up to the first four that are none; returns the positions taken. */
INLINE uint32_t queue_runs(const cols_t *k, uint32_t idx, uint32_t count, uint32_t maxItems, float keyY, uint32_t *differs) {
  const uint32_t first = (uint32_t)k->res[0];
  uint32_t n = first;
  v128_t d = wasm_i32x4_splat(0);
  while (count - idx >= RUN && n + RUN <= maxItems && queue_run(k, idx, n, keyY, &d)) {
    idx += RUN;
    n += RUN;
  }
  k->res[0] = (int32_t)n;
  k->res[1] += (int32_t)(n - first);
  *differs |= (uint32_t)wasm_v128_any_true(d);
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
  uint32_t wait = RUN;
  uint32_t idx = from;
  while (idx < count) {
    uint32_t end = count;
    if (runs) {
      const uint32_t taken = queue_runs(&k, idx, count, maxItems, keyY, &differs);
      idx += taken;
      wait = run_wait(wait, taken);
      if (count - idx > wait) end = idx + wait;
    }
    for (; idx < end; idx++) {
      const uint32_t i = ENTITY(idx);
      if (!k.tActive[i] || !k.sActive[i]) continue;
      if (!queue_sprite(&k, i, keyY, maxItems, 0.0, 0.0, 0, 0, &differs)) {
        k.res[3] |= (int32_t)(differs != 0u);
        return idx;
      }
    }
  }
  k.res[3] |= (int32_t)(differs != 0u);
  return count;
}

/* E-618: screens the list's first `count` sprites into `kept` (collectScreen.h), and returns how many it kept: `count` where
   it left none out, or where a column it needs is not there (`kept` is then not to be read). The view in screen px, its middle
   and half its size with the cull's margin, the camera's turn (1, 0 without one). `aloft`: a sprite off the floor is kept,
   for its shadow may be in the view. */
__attribute__((export_name("collect_screen")))
uint32_t collect_screen(uint32_t table, uint32_t count, uint32_t kept, double zoom, double midX, double midY, double halfW,
                        double halfH, double rc, double rs, double liftK, uint32_t aloft) {
  const cols_t k = columns(table);
  if (!k.list32 || !k.wide || !k.halfW || !k.halfH || !k.anchorX || !k.anchorY || !(zoom > 0.0)) return count;
  const double px = 1.0 / zoom;
  const double slack = VIEW_SLACK * px * (__builtin_fabs(midX) + __builtin_fabs(midY) + halfW + halfH);
  const screen_view_t s = {
    wasm_f32x4_splat((float)(midX * px)), wasm_f32x4_splat((float)(midY * px)),
    wasm_f32x4_splat((float)(halfW * px + slack)), wasm_f32x4_splat((float)(halfH * px + slack)),
    wasm_f32x4_splat((float)rc), wasm_f32x4_splat((float)rs),
    wasm_f32x4_splat(aloft ? __FLT_MAX__ : (float)(__builtin_fabs(liftK) * px * (1.0 + SHARE_SLACK))),
  };
  uint32_t *out = (uint32_t *)(uintptr_t)kept;
  return rs == 0.0 ? screen_list(&k, count, out, &s, 0) : screen_list(&k, count, out, &s, 1);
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
                        alpha, sortK, liftK, B, S, 0, (land_t){0.0, 0.0, 0.0, 0.0})
  if (skipCull && (mode & 3) == 0) return collect_plain(table, from, count, maxItems, keyYd);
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
                               limW, limH, alpha, sortK, liftK, B, S, 0, (land_t){0.0, 0.0, 0.0, 0.0})
  switch (mode & 3) {
    case MODE_BODIES: return WALK(1, 0);
    case MODE_SORT_Y: return WALK(0, 1);
    case MODE_BODIES | MODE_SORT_Y: return WALK(1, 1);
    default: return WALK(0, 0);
  }
#undef WALK
}

/* Whether any of the `count` floats at `at` is not +0 (Transform.z: whether anything is off the floor). */
__attribute__((export_name("any_nonzero")))
uint32_t any_nonzero(uint32_t at, uint32_t count) { return any_bits((const uint32_t *)(uintptr_t)at, count); }

/* collect_sprites for a frame where something has a z and casts: it queues too the sprites in the air whose shadow may
   fall in the view (shadow_in_view; sunX, sunY, lampK and lampReach as land_t has them). One copy, which tests the mode a
   row: few scenes have flyers. */
__attribute__((export_name("collect_sprites_aloft")))
uint32_t collect_sprites_aloft(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, uint32_t skipCull,
                               double keyYd, double zoom, double offX, double offY,
                               double minX, double maxX, double minY, double maxY,
                               uint32_t mode, double alpha, double sortK, double liftK,
                               double sunX, double sunY, double lampK, double lampReach) {
  return walk(table, from, count, maxItems, skipCull, keyYd, zoom, offX, offY, minX, maxX, minY, maxY, alpha, sortK, liftK,
              (int)(mode & MODE_BODIES), (int)(mode & MODE_SORT_Y), 1, (land_t){sunX, sunY, lampK, lampReach});
}

__attribute__((export_name("collect_sprites_turned_aloft")))
uint32_t collect_sprites_turned_aloft(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems,
                                      double keyYd, double zoom, double offX, double offY,
                                      double halfCw, double halfCh, double rc, double rs, double limW, double limH,
                                      uint32_t mode, double alpha, double sortK, double liftK,
                                      double sunX, double sunY, double lampK, double lampReach) {
  return walk_turned(table, from, count, maxItems, keyYd, zoom, offX, offY, halfCw, halfCh, rc, rs, limW, limH, alpha,
                     sortK, liftK, (int)(mode & MODE_BODIES), (int)(mode & MODE_SORT_Y), 1,
                     (land_t){sunX, sunY, lampK, lampReach});
}

/* E-598: the characters of pieces (type 6, one row a root) of one component, from list position `from` to `count`: its
   columns are in the S_* slots (writeRootColumns), Transform's, the poses' and the collector's where the sprites' walk of
   this frame left them. On screen: by the circle round the pivot that holds its clip's bounds at any rotation, at the larger
   scale; a character in the air as far again as it is drawn up (lift, world px a px of z) or, where it casts, as its shadow
   may land (_shadowShift: sunK by the sun, lampK by a lamp and never past lampReach). Its key is its pose's row
   (_storeEntitySortY), in every scene: its pieces take it. Few components have it and no mode is a test a row can feel, so
   there is one copy. results[1] counts the characters drawn. Returns `count`, or the position of one whose layer mask has a
   bit of `elsewhere` (the sprite-queue layers but the entities'), which collectRenderable queues. */
__attribute__((export_name("collect_roots")))
uint32_t collect_roots(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, uint32_t skipCull, double zoom,
                       double offX, double offY, double minX, double maxX, double minY, double maxY, uint32_t mode,
                       double alpha, double sortK, double lift, double sunK, double lampK, double lampReach,
                       uint32_t elsewhere) {
  const cols_t k = columns(table);
  const int bodies = (int)(mode & MODE_BODIES);
  const v128_t lo = wasm_f64x2_make(minX, minY);
  const v128_t hi = wasm_f64x2_make(maxX, maxY);
  int32_t *res = k.res;
  uint32_t differs = 0;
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
      double extent = __builtin_sqrt(hw * hw + hh * hh) * (sx > sy ? sx : sy) * zoom;
      if (z != 0.0) {
        const double up = __builtin_fabs(z);
        double shift = 0.0;
        if (k.casts && k.casts[i]) {
          const double lamp = __builtin_wasm_min_f64(up * lampK, lampReach);
          shift = __builtin_wasm_max_f64(up * sunK, lamp);
        }
        extent += __builtin_wasm_max_f64(up * lift, shift) * zoom;
      }
      if (!near_box(lo, hi, px, py, extent)) continue;
    }
    if (k.sMask && ((uint32_t)k.sMask[i] & elsewhere) != 0u) {
      stop = idx;
      break;
    }
    const int32_t n = res[0];
    if ((uint32_t)n < maxItems) {
      const pose_t p = display_pose(&k, i, bodies, alpha);
      put_pose(&k, n, (float)p.x, (float)p.y, (float)p.c, (float)p.s, (float)z, &differs);
      k.oY[n] = (float)(js_round(p.y) * sortK);
      k.oType[n] = 6;
      k.oIndex[n] = (int32_t)i;
      res[0] = n + 1;
    } else {
      res[2] = 1;
    }
    res[1]++;
  }
  res[3] |= (int32_t)(differs != 0u);
  return stop;
}

/* E-520: the decoration collect's columns (collect_decorations): the visible list's copy, DecorationComponent's columns
   the collect reads, its depthFootDy (written), and the main collector's columns (the table's O_* slots). */
typedef struct {
  const uint16_t *list16;
  const uint32_t *list32;
  uint32_t wide;
  const uint16_t *parent16;
  const uint32_t *parent32;
  uint32_t parentWide;
  const uint16_t *mask;
  const float *x, *y, *offX, *offY, *sortOffY;
  const int8_t *innerZ;
  const float *rotC, *rotS;
  float *foot;
  float *oY;
  uint8_t *oType;
  int32_t *oIndex;
  float *oX, *oPy, *oRc, *oRs, *oZ;
  int32_t *res;
} deco_cols_t;

INLINE deco_cols_t deco_columns(uint32_t table) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  deco_cols_t k;
  k.list16 = PTR(const uint16_t, D_LIST);
  k.list32 = PTR(const uint32_t, D_LIST);
  k.wide = t[D_LIST_U32];
  k.parent16 = PTR(const uint16_t, D_PARENT);
  k.parent32 = PTR(const uint32_t, D_PARENT);
  k.parentWide = t[D_PARENT_U32];
  k.mask = PTR(const uint16_t, D_MASK);
  k.x = PTR(const float, D_X);
  k.y = PTR(const float, D_Y);
  k.offX = PTR(const float, D_OFF_X);
  k.offY = PTR(const float, D_OFF_Y);
  k.sortOffY = PTR(const float, D_SORT_OFF_Y);
  k.innerZ = PTR(const int8_t, D_INNER_Z);
  k.rotC = PTR(const float, D_ROT_C);
  k.rotS = PTR(const float, D_ROT_S);
  k.foot = PTR(float, D_FOOT);
  k.oY = PTR(float, O_Y);
  k.oType = PTR(uint8_t, O_TYPE);
  k.oIndex = PTR(int32_t, O_INDEX);
  k.oX = PTR(float, O_X);
  k.oPy = PTR(float, O_PY);
  k.oRc = PTR(float, O_ROT_C);
  k.oRs = PTR(float, O_ROT_S);
  k.oZ = PTR(float, O_Z);
  k.res = PTR(int32_t, R_RESULTS);
  return k;
}

/* collectVisibleDecorations' loop over the visible list from `from` to `count`, for the decorations with no parent whose
   layer mask sends them to the main collector alone (no bit of `elsewhere`, the sprite-queue layers but the entities':
   a spawned decoration's mask is the entities' bit, collectRenderable's one row there): the main collector's row as
   _writeRenderable writes it (the key, type 2, the slot, the drawn pose: the position plus the draw offset, the facing)
   and the slot's depthFootDy (the painter's foot less the drawn y, N-450). With `ySort` (a constant) the key is
   (y + sortOffsetY) · sortK + innerZ and the foot y + sortOffsetY, in double from the float32 columns as the JS computes
   them; without, the key 0 and the foot NaN. A full collector takes no row and sets results[2]. Returns `count`, or the
   position of a decoration with a parent or a mask bit of `elsewhere`, which the JS collects. */
INLINE uint32_t deco_walk(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, int ySort, double sortK,
                          uint32_t noParent, uint32_t elsewhere) {
  const deco_cols_t k = deco_columns(table);
  int32_t *res = k.res;
  int32_t n = res[0];
  for (uint32_t idx = from; idx < count; idx++) {
    const uint32_t i = k.wide ? k.list32[idx] : (uint32_t)k.list16[idx];
    const uint32_t p = k.parentWide ? k.parent32[i] : (uint32_t)k.parent16[i];
    if (p != noParent || ((uint32_t)k.mask[i] & elsewhere) != 0u) {
      res[0] = n;
      return idx;
    }
    if ((uint32_t)n >= maxItems) {
      res[2] = 1;
      continue;
    }
    const double py = (double)k.y[i] + (double)k.offY[i];
    float key = 0.0f;
    float footDy = __builtin_nanf("");
    if (ySort) {
      const double sortY = (double)k.y[i] + (double)k.sortOffY[i];
      key = (float)(sortY * sortK + (double)k.innerZ[i]);
      footDy = (float)(sortY - py);
    }
    k.oY[n] = key;
    k.oType[n] = 2;
    k.oIndex[n] = (int32_t)i;
    k.oX[n] = (float)((double)k.x[i] + (double)k.offX[i]);
    k.oPy[n] = (float)py;
    k.oRc[n] = k.rotC[i];
    k.oRs[n] = k.rotS[i];
    /* DX-WORLD3D: a decoration with no parent stands on the floor. */
    k.oZ[n] = 0.0f;
    k.foot[i] = footDy;
    n++;
  }
  res[0] = n;
  return count;
}

/* E-520: from list position `from` to `count` of the visible decorations' copy (D_LIST); returns `count` when it walked
   them all, or the position of one the JS must collect. ySort: some layer y-sorts (Layer.anyYSorting); sortK the key's
   scale (DECORATION_Y_SORT_SCALE); noParent DecorationComponent.parentEntityIndex's "none"; elsewhere the layer bits
   that take a decoration to another collector (Layer._spriteQueueBits but the entities' bit). results[0] is the main
   collector's count, in and out. */
__attribute__((export_name("collect_decorations")))
uint32_t collect_decorations(uint32_t table, uint32_t from, uint32_t count, uint32_t maxItems, uint32_t ySort,
                             double sortK, uint32_t noParent, uint32_t elsewhere) {
  if (ySort) return deco_walk(table, from, count, maxItems, 1, sortK, noParent, elsewhere);
  return deco_walk(table, from, count, maxItems, 0, sortK, noParent, elsewhere);
}
