/* Pre-render's children passes (WS-7): src/workers/preRenderWorker.js _composeChildren and _placeChildren, whose
   JavaScript is tests/reference/childPlaceJs.mjs (childPassesJs, in doubles as they were; childPassesInFloats, this
   kernel's arithmetic, which its tests hold it to bit for bit).

   place_compose (before the collect): each child of the list logic published whose parent is drawn apart from
   Transform's columns (a body, a child composed here, or with no logic frame held any parent) composed from its parent's
   drawn pose (_displayPose: a body's latched pose, lerped by alpha toward it from the one before when pre-render
   interpolates; a child composed here; else Transform's), with the local pose of the logic frame held where logic copied
   one for it (N-714), else the live one; marked, listed, its pose kept for _displayPose. place_rows (after the collect):
   each child so listed, without a body, composed again from its parent's drawn pose this frame (_drawnPose: the row the
   collect wrote for it, else its display pose and z), its row of the main collector rewritten where the pose differs,
   with its z and turn words or-ed and its sort key (MODE_SORT_Y). In the list's order, a parent before its children: a
   grandchild follows its parent's new pose.

   Floats throughout, as logic's walk (wasm/childCompose.c, N-711): x = (px + pc lx) - ps ly, y = (py + ps lx) + pc ly,
   rotC = pc lc - ps ls, rotS = ps lc + pc ls, z = pz + lz, each operation rounded to a float in that order (no FMA:
   -ffp-contract=off), the localRotation's cos and sin sincos4f's (musl's past SINCOS_F_MAX rad). A body's display pose
   is lerped in doubles (as the collect kernel draws it, preRenderCollect.c display_pose) and rounded once. So a child at
   rest gets the bits logic's walk gave it, which the collect drew: the placement leaves its row, and a still frame stays
   the frame Pixi keeps.

   Four entries at a time in SIMD when they are four children of one parent (a fan: parentStress's ring, a car's lights)
   and plain (active, the parent active and drawn apart and not one of them; the placement's: none with a body): the
   parent's pose computed once, whole-vector loads and stores where the four children are consecutive entities, and where
   their rows are consecutive. Every load before any store. Other entries go one at a time.

   Back to the caller: a localRotation past musl's reduction (2^20 pi/2 rad): place_compose stops at its entry and returns
   it (PLACE_ANGLE_CHILD, PLACE_ANGLE), the caller writes Math's cos and sin into the cache and calls again from there; a
   row whose sort key needs the JavaScript (a sprite whose frame is not resolved, a piece root): listed in `back`.
   Every column is a byte offset into the engine block, from the table (src/workers/childPlaceClient.js). */
#include <stdint.h>
#include <wasm_simd128.h>

#include "fdlibmSincos.h"
#include "sincos4f.h"
#include "spriteSortLine.h"

/* The column table: CHILD_PLACE_SLOTS in src/wasm/kernelTables.js, each slot's meaning written there. */
#include "gen/childPlaceTable.h"

#define PTR(T, c) ((T *)(uintptr_t)t[c])
#define INLINE static inline __attribute__((always_inline))

/* The mode bits (childPlaceClient.js): 32-bit entity ids (the u32 parent column), the bodies' latched poses, the sort key.
   The walks are copied for the first and the last; the bodies' is read once per parent pose. */
enum { MODE_WIDE = 1, MODE_BODIES = 2, MODE_SORT_Y = 4 };
/* The results words (src/core/childPlaceLayout.js PLACE_*). */
enum { R_MARKED = 0, R_MOVED = 1, R_ALOFT = 2, R_TURNED = 3, R_BACK = 4, R_ANGLE_CHILD = 5, R_ANGLE = 6 };

#define INVALID_TEXTURE_ID 0xFFFFFFu
/* 1.0f's bits. */
#define ONE_BITS 0x3f800000u

/* `v || 0` on a number: 0, -0 and NaN become +0. */
INLINE float or0(float v) { return (v == 0.0f || v != v) ? 0.0f : v; }

INLINE uint32_t load_u32(const void *at) {
  uint32_t v;
  __builtin_memcpy(&v, at, 4);
  return v;
}

INLINE void store_u32(void *at, uint32_t v) {
  __builtin_memcpy(at, &v, 4);
}

INLINE uint32_t bits_of(float f) {
  uint32_t v;
  __builtin_memcpy(&v, &f, 4);
  return v;
}

typedef struct {
  const int32_t *list;
  const uint16_t *parent16;
  const uint32_t *parent32;
  const uint8_t *active, *drawnApart;
  const float *x, *y, *rotC, *rotS, *z;
  const float *localX, *localY, *localRot, *localZ;
  const float *heldX, *heldY, *heldRot, *heldZ;
  const int32_t *heldAt;
  int32_t held;
  const uint8_t *body;
  const float *pX, *pY, *pC, *pS, *qX, *qY, *qC, *qS;
  uint32_t interpolate;
  float *poseX, *poseY, *poseC, *poseS;
  float *turn, *cosT, *sinT;
  float *locX, *locY, *locZ;
  uint8_t *mark;
  int32_t *marked, *back, *res;
  float *oX, *oPy, *oRc, *oRs, *oZ, *oY;
  const int32_t *oIndex;
  const uint8_t *oType;
  const int32_t *rowOf;
  int32_t rows;
  const float *anchorX, *anchorY, *scaleX, *scaleY;
  const uint8_t *inherit;
  const float *faceC, *faceS;
  const uint32_t *lastTexture;
  const uint16_t *frameW, *frameH;
  uint32_t frames, n;
} cols_t;

INLINE cols_t columns(const uint32_t *t) {
  cols_t k;
  k.list = PTR(const int32_t, T_LIST);
  k.parent16 = PTR(const uint16_t, T_PARENT);
  k.parent32 = PTR(const uint32_t, T_PARENT);
  k.active = PTR(const uint8_t, T_ACTIVE);
  k.drawnApart = PTR(const uint8_t, T_DRAWN_APART);
  k.x = PTR(const float, T_X);
  k.y = PTR(const float, T_Y);
  k.rotC = PTR(const float, T_ROT_C);
  k.rotS = PTR(const float, T_ROT_S);
  k.z = PTR(const float, T_Z);
  k.localX = PTR(const float, T_LOCAL_X);
  k.localY = PTR(const float, T_LOCAL_Y);
  k.localRot = PTR(const float, T_LOCAL_ROT);
  k.localZ = PTR(const float, T_LOCAL_Z);
  k.heldX = PTR(const float, T_HELD_X);
  k.heldY = PTR(const float, T_HELD_Y);
  k.heldRot = PTR(const float, T_HELD_ROT);
  k.heldZ = PTR(const float, T_HELD_Z);
  k.heldAt = PTR(const int32_t, T_HELD_AT);
  k.held = (int32_t)t[T_HELD];
  k.body = PTR(const uint8_t, T_BODY);
  k.pX = PTR(const float, T_P_X);
  k.pY = PTR(const float, T_P_Y);
  k.pC = PTR(const float, T_P_ROT_C);
  k.pS = PTR(const float, T_P_ROT_S);
  k.qX = PTR(const float, T_Q_X);
  k.qY = PTR(const float, T_Q_Y);
  k.qC = PTR(const float, T_Q_ROT_C);
  k.qS = PTR(const float, T_Q_ROT_S);
  k.interpolate = t[T_INTERPOLATE];
  k.poseX = PTR(float, T_POSE_X);
  k.poseY = PTR(float, T_POSE_Y);
  k.poseC = PTR(float, T_POSE_C);
  k.poseS = PTR(float, T_POSE_S);
  k.turn = PTR(float, T_TURN);
  k.cosT = PTR(float, T_COS);
  k.sinT = PTR(float, T_SIN);
  k.locX = PTR(float, T_LOC_X);
  k.locY = PTR(float, T_LOC_Y);
  k.locZ = PTR(float, T_LOC_Z);
  k.mark = PTR(uint8_t, T_MARK);
  k.marked = PTR(int32_t, T_MARKED);
  k.back = PTR(int32_t, T_BACK);
  k.res = PTR(int32_t, T_RESULTS);
  k.oX = PTR(float, T_O_X);
  k.oPy = PTR(float, T_O_PY);
  k.oRc = PTR(float, T_O_ROT_C);
  k.oRs = PTR(float, T_O_ROT_S);
  k.oZ = PTR(float, T_O_Z);
  k.oY = PTR(float, T_O_Y);
  k.oIndex = PTR(const int32_t, T_O_INDEX);
  k.oType = PTR(const uint8_t, T_O_TYPE);
  k.rowOf = PTR(const int32_t, T_ROW_OF);
  k.rows = (int32_t)t[T_ROWS];
  k.anchorX = PTR(const float, T_S_ANCHOR_X);
  k.anchorY = PTR(const float, T_S_ANCHOR_Y);
  k.scaleX = PTR(const float, T_S_SCALE_X);
  k.scaleY = PTR(const float, T_S_SCALE_Y);
  k.inherit = PTR(const uint8_t, T_S_INHERIT);
  k.faceC = PTR(const float, T_S_FACE_C);
  k.faceS = PTR(const float, T_S_FACE_S);
  k.lastTexture = PTR(const uint32_t, T_E_LAST_TEXTURE);
  k.frameW = PTR(const uint16_t, T_E_FRAME_W);
  k.frameH = PTR(const uint16_t, T_E_FRAME_H);
  k.frames = t[T_E_FRAMES];
  k.n = t[T_ENTITIES];
  return k;
}

/* Child c's parent, from the column of this width. */
#define PAR(c) (WIDE ? k->parent32[c] : (uint32_t)k->parent16[c])

/* A pose in floats: x, y, rotC, rotS, and z where the placement reads one. */
typedef struct { float x, y, c, s, z; } posef_t;

/* Entity p's display pose (_displayPose) in floats: a body's latched pose when it is live (its rotation a unit complex),
   lerped from the one before it in doubles and rounded once when pre-render interpolates (as the collect draws it); a
   child composed this frame, its pose here; else Transform's. */
INLINE posef_t display_pose(const cols_t *k, uint32_t p, int bodies, double alpha) {
  posef_t o;
  o.z = 0.0f;
  if (bodies && k->body[p]) {
    const float c1 = k->pC[p];
    const float s1 = k->pS[p];
    if ((double)c1 * c1 + (double)s1 * s1 > 0.25) {
      if (k->interpolate) {
        const float c0 = k->qC[p];
        const float s0 = k->qS[p];
        if ((double)c0 * c0 + (double)s0 * s0 > 0.25) {
          const double x0 = k->qX[p];
          const double y0 = k->qY[p];
          o.x = (float)(x0 + ((double)k->pX[p] - x0) * alpha);
          o.y = (float)(y0 + ((double)k->pY[p] - y0) * alpha);
          if (c0 == c1 && s0 == s1) {
            o.c = c1;
            o.s = s1;
            return o;
          }
          const double rc = (double)c0 + ((double)c1 - c0) * alpha;
          const double rs = (double)s0 + ((double)s1 - s0) * alpha;
          double len = __builtin_sqrt(rc * rc + rs * rs);
          if (!(len != 0.0)) len = 1.0; /* `|| 1`: 0 and NaN */
          o.c = (float)(rc / len);
          o.s = (float)(rs / len);
          return o;
        }
      }
      o.x = k->pX[p];
      o.y = k->pY[p];
      o.c = c1;
      o.s = s1;
      return o;
    }
  }
  if (k->mark[p] == 1) {
    o.x = k->poseX[p];
    o.y = k->poseY[p];
    o.c = k->poseC[p];
    o.s = k->poseS[p];
    return o;
  }
  o.x = k->x[p];
  o.y = k->y[p];
  o.c = k->rotC[p];
  o.s = or0(k->rotS[p]);
  return o;
}

/* Entity p's drawn pose (_drawnPose): the row of the main collector the collect wrote for its sprite or piece root this
   frame, else its display pose and Transform's z. Past the entities (a parent unlinked meanwhile), what the JavaScript
   read there: no pose, upright. */
INLINE posef_t drawn_pose(const cols_t *k, uint32_t p, int bodies, double alpha) {
  posef_t o;
  if (p >= k->n) {
    o.x = __builtin_nanf("");
    o.y = o.x;
    o.c = 1.0f;
    o.s = 0.0f;
    o.z = o.x;
    return o;
  }
  const int32_t r = k->rowOf[p];
  if (r >= 0 && r < k->rows && k->oIndex[r] == (int32_t)p) {
    const uint8_t type = k->oType[r];
    if (type == 0 || type == 6) {
      o.x = k->oX[r];
      o.y = k->oPy[r];
      o.c = k->oRc[r];
      o.s = k->oRs[r];
      o.z = k->oZ[r];
      return o;
    }
  }
  o = display_pose(k, p, bodies, alpha);
  o.z = k->z[p];
  return o;
}

/* The turn of a local rotation lr of child c (its cos and sin) from the cache, made again where lr changed: 1 when it
   needs Math's, nothing written. */
/* A changed local rotation lr's cos and sin into child c's cache (once per change: out of the walks' copies), 1 when it
   needs Math's (past musl's reduction), nothing written. */
__attribute__((noinline)) static int turn_make(float *turn, float *cosT, float *sinT, uint32_t c, float lr) {
  float co, si;
  if (__builtin_fabsf(lr) > SINCOS_F_MAX) {
    double s, cd;
    if (!weed_sincos((double)lr, &s, &cd)) return 1;
    co = (float)cd;
    si = (float)s;
  } else {
    v128_t ns, nc;
    sincos4f(wasm_f32x4_splat(lr), &ns, &nc);
    co = wasm_f32x4_extract_lane(nc, 0);
    si = wasm_f32x4_extract_lane(ns, 0);
  }
  turn[c] = lr;
  cosT[c] = co;
  sinT[c] = si;
  return 0;
}

INLINE int turn_of(const cols_t *k, uint32_t c, float lr, float *lc, float *ls) {
  if (lr != k->turn[c] && turn_make(k->turn, k->cosT, k->sinT, c, lr)) return 1;
  *lc = k->cosT[c];
  *ls = k->sinT[c];
  return 0;
}

/* ---- The compose ---- */

/* Entry e alone: 1 when it goes back to the caller (Math's cos and sin), else 0 (composed, or left alone). */
INLINE int compose_one(const cols_t *k, int32_t e, uint32_t *m, const int WIDE, int bodies, double alpha) {
  const uint32_t c = (uint32_t)k->list[e];
  /* An entry past the entities (a negative one too). */
  if (c >= k->n) return 0;
  const uint32_t p = PAR(c);
  /* No parent (none is past the entities), or either not active. */
  if (p >= k->n || k->active[c] != 1 || k->active[p] != 1) return 0;
  if (k->drawnApart[p] != 1 && k->mark[p] != 1) return 0;
  const posef_t P = display_pose(k, p, bodies, alpha);
  const int held = k->heldAt[c] == k->held;
  const float lx = held ? k->heldX[c] : k->localX[c];
  const float ly = held ? k->heldY[c] : k->localY[c];
  const float lr = held ? k->heldRot[c] : k->localRot[c];
  const float lz = held ? k->heldZ[c] : k->localZ[c];
  float lc, ls;
  if (turn_of(k, c, lr, &lc, &ls)) {
    k->res[R_ANGLE_CHILD] = (int32_t)c;
    k->res[R_ANGLE] = (int32_t)bits_of(lr);
    return 1;
  }
  k->locX[c] = lx;
  k->locY[c] = ly;
  k->locZ[c] = lz;
  k->poseX[c] = P.x + P.c * lx - P.s * ly;
  k->poseY[c] = P.y + P.s * lx + P.c * ly;
  k->poseC[c] = P.c * lc - P.s * ls;
  k->poseS[c] = P.s * lc + P.c * ls;
  k->mark[c] = 1;
  k->marked[(*m)++] = (int32_t)c;
  return 0;
}

/* Column a's values for the group's four children (one load from c0 when they are consecutive). */
#define CHILD_F(a) (cseq ? wasm_v128_load((a) + c0) : wasm_f32x4_make((a)[c0], (a)[c1], (a)[c2], (a)[c3]))
#define CHILD_I(a) (cseq ? wasm_v128_load((a) + c0) : wasm_i32x4_make((a)[c0], (a)[c1], (a)[c2], (a)[c3]))
/* Vector v into column a at the group's children. */
#define CHILD_STORE(a, v)                          \
  if (cseq) {                                      \
    wasm_v128_store((a) + c0, (v));                \
  } else {                                         \
    wasm_v128_store32_lane((a) + c0, (v), 0);      \
    wasm_v128_store32_lane((a) + c1, (v), 1);      \
    wasm_v128_store32_lane((a) + c2, (v), 2);      \
    wasm_v128_store32_lane((a) + c3, (v), 3);      \
  }

/* The group's four children from vc, whether they are consecutive entities, and their one parent p (a fan); 0 when they
   do not share one, or it is past the entities, or it is one of them. */
#define FAN                                                                                                     \
  const uint32_t c0 = (uint32_t)wasm_i32x4_extract_lane(vc, 0);                                                 \
  const uint32_t c1 = (uint32_t)wasm_i32x4_extract_lane(vc, 1);                                                 \
  const uint32_t c2 = (uint32_t)wasm_i32x4_extract_lane(vc, 2);                                                 \
  const uint32_t c3 = (uint32_t)wasm_i32x4_extract_lane(vc, 3);                                                 \
  const int cseq = wasm_i32x4_all_true(                                                                         \
      wasm_i32x4_eq(wasm_i32x4_sub(vc, wasm_i32x4_splat((int32_t)c0)), wasm_i32x4_make(0, 1, 2, 3)));           \
  const uint32_t p = PAR(c0);                                                                                   \
  if (p >= k->n || PAR(c1) != p || PAR(c2) != p || PAR(c3) != p) return 0;                                      \
  if (wasm_v128_any_true(wasm_i32x4_eq(vc, wasm_i32x4_splat((int32_t)p)))) return 0;

/* Entries e..e+3 in SIMD, four children of one parent: 1 when done (composed, or none composes: their parent is not
   active, or not drawn apart), 0 when they are not four children of one parent or not all active (nothing written). */
INLINE int compose_group(const cols_t *k, int32_t e, uint32_t *m, const int WIDE, int bodies, double alpha) {
  const v128_t vc = wasm_v128_load(k->list + e);
  if (!wasm_i32x4_all_true(wasm_u32x4_lt(vc, wasm_i32x4_splat((int32_t)k->n)))) return 0;
  FAN
  /* The parent active and drawn apart or composed (else none of the four is composed), each child active. */
  const uint8_t *active = k->active;
  if (active[p] != 1 || (k->drawnApart[p] != 1 && k->mark[p] != 1)) return 1;
  const uint32_t bad = cseq ? load_u32(active + c0) ^ 0x01010101u
                            : (active[c0] ^ 1u) | (active[c1] ^ 1u) | (active[c2] ^ 1u) | (active[c3] ^ 1u);
  if (bad) return 0;
  /* Every load, then every store. */
  const v128_t held = wasm_i32x4_eq(CHILD_I(k->heldAt), wasm_i32x4_splat(k->held));
  const v128_t vlr = wasm_v128_bitselect(CHILD_F(k->heldRot), CHILD_F(k->localRot), held);
  const v128_t vturn = CHILD_F(k->turn);
  const v128_t changed = wasm_f32x4_ne(vlr, vturn);
  const int turned = wasm_v128_any_true(changed);
  v128_t vlc = CHILD_F(k->cosT);
  v128_t vls = CHILD_F(k->sinT);
  if (turned) {
    /* Past SINCOS_F_MAX: musl's, one entry at a time. */
    const v128_t far = wasm_f32x4_gt(wasm_f32x4_abs(vlr), wasm_f32x4_splat(SINCOS_F_MAX));
    if (wasm_v128_any_true(wasm_v128_and(changed, far))) return 0;
    v128_t ns, nc;
    sincos4f(vlr, &ns, &nc);
    vlc = wasm_v128_bitselect(nc, vlc, changed);
    vls = wasm_v128_bitselect(ns, vls, changed);
  }
  const v128_t lx = wasm_v128_bitselect(CHILD_F(k->heldX), CHILD_F(k->localX), held);
  const v128_t ly = wasm_v128_bitselect(CHILD_F(k->heldY), CHILD_F(k->localY), held);
  const v128_t lz = wasm_v128_bitselect(CHILD_F(k->heldZ), CHILD_F(k->localZ), held);
  const posef_t P = display_pose(k, p, bodies, alpha);
  const v128_t px = wasm_f32x4_splat(P.x);
  const v128_t py = wasm_f32x4_splat(P.y);
  const v128_t pc = wasm_f32x4_splat(P.c);
  const v128_t ps = wasm_f32x4_splat(P.s);
  const v128_t vx = wasm_f32x4_sub(wasm_f32x4_add(px, wasm_f32x4_mul(pc, lx)), wasm_f32x4_mul(ps, ly));
  const v128_t vy = wasm_f32x4_add(wasm_f32x4_add(py, wasm_f32x4_mul(ps, lx)), wasm_f32x4_mul(pc, ly));
  const v128_t vrc = wasm_f32x4_sub(wasm_f32x4_mul(pc, vlc), wasm_f32x4_mul(ps, vls));
  const v128_t vrs = wasm_f32x4_add(wasm_f32x4_mul(ps, vlc), wasm_f32x4_mul(pc, vls));
  if (turned) {
    CHILD_STORE(k->turn, wasm_v128_bitselect(vlr, vturn, changed))
    CHILD_STORE(k->cosT, vlc)
    CHILD_STORE(k->sinT, vls)
  }
  CHILD_STORE(k->locX, lx)
  CHILD_STORE(k->locY, ly)
  CHILD_STORE(k->locZ, lz)
  CHILD_STORE(k->poseX, vx)
  CHILD_STORE(k->poseY, vy)
  CHILD_STORE(k->poseC, vrc)
  CHILD_STORE(k->poseS, vrs)
  if (cseq) {
    store_u32(k->mark + c0, 0x01010101u);
  } else {
    k->mark[c0] = 1;
    k->mark[c1] = 1;
    k->mark[c2] = 1;
    k->mark[c3] = 1;
  }
  wasm_v128_store(k->marked + *m, vc);
  *m += 4;
  return 1;
}

/* The compose over list[from..end): end when it reached it, else the entry the caller takes over at. From 0 the marks of
   the `clear` children the last compose listed are taken off first. */
INLINE int32_t compose_walk(const uint32_t *table, int32_t from, int32_t end, int32_t clear, const int WIDE,
                            int bodies, double alpha) {
  const cols_t kc = columns(table);
  const cols_t *k = &kc;
  uint32_t m = 0;
  if (from == 0) {
    for (int32_t i = 0; i < clear; i++) k->mark[k->marked[i]] = 0;
  } else {
    m = (uint32_t)k->res[R_MARKED];
  }
  int32_t e = from;
  while (e < end) {
    if (e + 4 <= end && compose_group(k, e, &m, WIDE, bodies, alpha)) {
      e += 4;
      continue;
    }
    const int32_t stop = e + 4 <= end ? e + 4 : end;
    for (; e < stop; e++) {
      if (compose_one(k, e, &m, WIDE, bodies, alpha)) {
        k->res[R_MARKED] = (int32_t)m;
        return e;
      }
    }
  }
  k->res[R_MARKED] = (int32_t)m;
  return end;
}

/* ---- The placement ---- */

/* What the placement noted: a row changed, the z words and turn words of the rows it wrote, the children handed back. */
typedef struct {
  uint32_t moved, aloft, turned, back;
} noted_t;

/* Row r's sort key for child c at (y, rc, rs) (_storeEntitySortY): a piece root's, or a sprite's whose frame is not
   resolved, handed back. */
INLINE void sort_key(const cols_t *k, uint32_t c, int32_t r, uint8_t type, float y, float rc, float rs, double sortK,
                     noted_t *w) {
  if (type == 6) {
    k->back[w->back++] = (int32_t)c;
    return;
  }
  double footY = y;
  if (!(k->anchorX[c] == 0.5f && k->anchorY[c] == 1.0f)) {
    const uint32_t tex = k->lastTexture[c];
    if (tex == INVALID_TEXTURE_ID) {
      k->back[w->back++] = (int32_t)c;
      return;
    }
    const double fw = tex < k->frames ? (double)k->frameW[tex] : 0.0;
    const double fh = tex < k->frames ? (double)k->frameH[tex] : 0.0;
    footY = sprite_foot_y(k->anchorX, k->anchorY, k->scaleX, k->scaleY, k->inherit, k->faceC, k->faceS, c, y, rc, rs, fw,
                          fh);
  }
  k->oY[r] = (float)(js_round(footY) * sortK);
}

/* Child c's row with its placed pose: rewritten where a word differs (a compare, as the JavaScript's ===). */
INLINE void place_row(const cols_t *k, uint32_t c, float x, float y, float rc, float rs, float pz, const int SORT_Y,
                      double sortK, noted_t *w) {
  const int32_t r = k->rowOf[c];
  if (r < 0 || r >= k->rows || k->oIndex[r] != (int32_t)c) return;
  const uint8_t type = k->oType[r];
  if (type != 0 && type != 6) return;
  const float z = pz + k->locZ[c];
  if (k->oX[r] == x && k->oPy[r] == y && k->oRc[r] == rc && k->oRs[r] == rs && k->oZ[r] == z) return;
  k->oX[r] = x;
  k->oPy[r] = y;
  k->oRc[r] = rc;
  k->oRs[r] = rs;
  k->oZ[r] = z;
  w->aloft |= bits_of(z);
  w->turned |= (bits_of(rc) ^ ONE_BITS) | bits_of(rs);
  w->moved = 1;
  if (type == 6 || SORT_Y) sort_key(k, c, r, type, y, rc, rs, sortK, w);
}

/* Child c alone. */
INLINE void place_one(const cols_t *k, uint32_t c, const int WIDE, int bodies, const int SORT_Y, double alpha,
                      double sortK, noted_t *w) {
  /* A child given a body since logic published the list is drawn at its body's pose. */
  if (k->body[c]) return;
  const posef_t F = drawn_pose(k, PAR(c), bodies, alpha);
  const float lx = k->locX[c];
  const float ly = k->locY[c];
  const float lc = k->cosT[c];
  const float ls = k->sinT[c];
  const float x = F.x + F.c * lx - F.s * ly;
  const float y = F.y + F.s * lx + F.c * ly;
  const float rc = F.c * lc - F.s * ls;
  const float rs = F.s * lc + F.c * ls;
  k->poseX[c] = x;
  k->poseY[c] = y;
  k->poseC[c] = rc;
  k->poseS[c] = rs;
  place_row(k, c, x, y, rc, rs, F.z, SORT_Y, sortK, w);
}

/* Entries e..e+3 of the marked list in SIMD, four children of one parent, none with a body: 1 when done, 0 when they are
   not (nothing written). */
INLINE int place_group(const cols_t *k, int32_t e, const int WIDE, int bodies, const int SORT_Y, double alpha,
                       double sortK, noted_t *w) {
  const v128_t vc = wasm_v128_load(k->marked + e);
  FAN
  const uint8_t *body = k->body;
  if (cseq ? load_u32(body + c0) != 0u : (body[c0] | body[c1] | body[c2] | body[c3]) != 0u) return 0;
  /* Every load, then every store. */
  const posef_t F = drawn_pose(k, p, bodies, alpha);
  const v128_t px = wasm_f32x4_splat(F.x);
  const v128_t py = wasm_f32x4_splat(F.y);
  const v128_t pc = wasm_f32x4_splat(F.c);
  const v128_t ps = wasm_f32x4_splat(F.s);
  const v128_t lx = CHILD_F(k->locX);
  const v128_t ly = CHILD_F(k->locY);
  const v128_t lc = CHILD_F(k->cosT);
  const v128_t ls = CHILD_F(k->sinT);
  const v128_t vx = wasm_f32x4_sub(wasm_f32x4_add(px, wasm_f32x4_mul(pc, lx)), wasm_f32x4_mul(ps, ly));
  const v128_t vy = wasm_f32x4_add(wasm_f32x4_add(py, wasm_f32x4_mul(ps, lx)), wasm_f32x4_mul(pc, ly));
  const v128_t vrc = wasm_f32x4_sub(wasm_f32x4_mul(pc, lc), wasm_f32x4_mul(ps, ls));
  const v128_t vrs = wasm_f32x4_add(wasm_f32x4_mul(ps, lc), wasm_f32x4_mul(pc, ls));
  /* The children's rows: four consecutive ones, each its child's sprite's (type 0) this frame, in whole vectors. */
  const v128_t vr = CHILD_I(k->rowOf);
  const int32_t r0 = wasm_i32x4_extract_lane(vr, 0);
  const int rseq = r0 >= 0 && r0 <= k->rows - 4
                   && wasm_i32x4_all_true(wasm_i32x4_eq(wasm_i32x4_sub(vr, wasm_i32x4_splat(r0)), wasm_i32x4_make(0, 1, 2, 3)))
                   && wasm_i32x4_all_true(wasm_i32x4_eq(wasm_v128_load(k->oIndex + r0), vc))
                   && load_u32(k->oType + r0) == 0u;
  if (!rseq) {
    CHILD_STORE(k->poseX, vx)
    CHILD_STORE(k->poseY, vy)
    CHILD_STORE(k->poseC, vrc)
    CHILD_STORE(k->poseS, vrs)
    /* Rows elsewhere (or none): one child at a time, in order, its pose as just stored. */
    for (int32_t i = e; i < e + 4; i++) {
      const uint32_t c = (uint32_t)k->marked[i];
      place_row(k, c, k->poseX[c], k->poseY[c], k->poseC[c], k->poseS[c], F.z, SORT_Y, sortK, w);
    }
    return 1;
  }
  const v128_t vz = wasm_f32x4_add(wasm_f32x4_splat(F.z), CHILD_F(k->locZ));
  const v128_t ox = wasm_v128_load(k->oX + r0);
  const v128_t oy = wasm_v128_load(k->oPy + r0);
  const v128_t orc = wasm_v128_load(k->oRc + r0);
  const v128_t ors = wasm_v128_load(k->oRs + r0);
  const v128_t oz = wasm_v128_load(k->oZ + r0);
  /* A lane whose five words compare equal (as the JavaScript's ===) keeps its row. */
  const v128_t differ = wasm_v128_not(wasm_v128_and(
      wasm_v128_and(wasm_v128_and(wasm_f32x4_eq(vx, ox), wasm_f32x4_eq(vy, oy)),
                    wasm_v128_and(wasm_f32x4_eq(vrc, orc), wasm_f32x4_eq(vrs, ors))),
      wasm_f32x4_eq(vz, oz)));
  CHILD_STORE(k->poseX, vx)
  CHILD_STORE(k->poseY, vy)
  CHILD_STORE(k->poseC, vrc)
  CHILD_STORE(k->poseS, vrs)
  const uint32_t lanes = (uint32_t)wasm_i32x4_bitmask(differ);
  if (lanes == 0u) return 1;
  wasm_v128_store(k->oX + r0, wasm_v128_bitselect(vx, ox, differ));
  wasm_v128_store(k->oPy + r0, wasm_v128_bitselect(vy, oy, differ));
  wasm_v128_store(k->oRc + r0, wasm_v128_bitselect(vrc, orc, differ));
  wasm_v128_store(k->oRs + r0, wasm_v128_bitselect(vrs, ors, differ));
  wasm_v128_store(k->oZ + r0, wasm_v128_bitselect(vz, oz, differ));
  /* The z and turn words of the rows written, or-ed (a lane kept adds none). */
  const v128_t za = wasm_v128_and(vz, differ);
  const v128_t ta = wasm_v128_and(wasm_v128_or(wasm_v128_xor(vrc, wasm_i32x4_splat((int32_t)ONE_BITS)), vrs), differ);
  const v128_t z2 = wasm_v128_or(za, wasm_i32x4_shuffle(za, za, 2, 3, 0, 1));
  const v128_t t2 = wasm_v128_or(ta, wasm_i32x4_shuffle(ta, ta, 2, 3, 0, 1));
  w->aloft |= (uint32_t)wasm_i32x4_extract_lane(z2, 0) | (uint32_t)wasm_i32x4_extract_lane(z2, 1);
  w->turned |= (uint32_t)wasm_i32x4_extract_lane(t2, 0) | (uint32_t)wasm_i32x4_extract_lane(t2, 1);
  w->moved = 1;
  if (SORT_Y) {
    for (int32_t i = 0; i < 4; i++) {
      if (((lanes >> i) & 1u) == 0u) continue;
      const uint32_t c = (uint32_t)k->marked[e + i];
      sort_key(k, c, r0 + i, 0, k->poseY[c], k->poseC[c], k->poseS[c], sortK, w);
    }
  }
  return 1;
}

/* The placement over the marked list's `count` children: the children handed back for their sort key. */
INLINE int32_t place_walk(const uint32_t *table, int32_t count, const int WIDE, int bodies, const int SORT_Y,
                          double alpha, double sortK) {
  const cols_t kc = columns(table);
  const cols_t *k = &kc;
  noted_t w = {0u, 0u, 0u, 0u};
  int32_t e = 0;
  while (e < count) {
    if (e + 4 <= count && place_group(k, e, WIDE, bodies, SORT_Y, alpha, sortK, &w)) {
      e += 4;
      continue;
    }
    const int32_t stop = e + 4 <= count ? e + 4 : count;
    for (; e < stop; e++) place_one(k, (uint32_t)k->marked[e], WIDE, bodies, SORT_Y, alpha, sortK, &w);
  }
  k->res[R_MOVED] = (int32_t)w.moved;
  k->res[R_ALOFT] = (int32_t)w.aloft;
  k->res[R_TURNED] = (int32_t)w.turned;
  k->res[R_BACK] = (int32_t)w.back;
  return (int32_t)w.back;
}

#define COMPOSE(WIDE) compose_walk((const uint32_t *)(uintptr_t)table, from, end, clear, WIDE, bodies, alpha)
__attribute__((export_name("place_compose"))) int32_t place_compose(uint32_t table, int32_t from, int32_t end,
                                                                    int32_t clear, uint32_t mode, double alpha) {
  const int bodies = (mode & MODE_BODIES) != 0;
  return (mode & MODE_WIDE) ? COMPOSE(1) : COMPOSE(0);
}

#define PLACE(WIDE, SORT_Y) place_walk((const uint32_t *)(uintptr_t)table, count, WIDE, bodies, SORT_Y, alpha, sortK)
__attribute__((export_name("place_rows"))) int32_t place_rows(uint32_t table, int32_t count, uint32_t mode, double alpha,
                                                              double sortK) {
  const int bodies = (mode & MODE_BODIES) != 0;
  switch (mode & (MODE_WIDE | MODE_SORT_Y)) {
    case 0: return PLACE(0, 0);
    case MODE_WIDE: return PLACE(1, 0);
    case MODE_SORT_Y: return PLACE(0, 1);
    default: return PLACE(1, 1);
  }
}
