/* Logic's walk of the entity trees (N-711), logic's only one (tests/reference/childWalk.mjs holds the JavaScript it
   replaced, and its arithmetic in floats, which the kernel's tests hold it to): each body-less child where its parent
   is, each child's height, in the child list's depth order, so a parent is written before its children read it. Floats
   throughout: x = (px + pc lx) - ps ly, y = (py + ps lx) + pc ly, rotC = pc lc - ps ls, rotS = ps lc + pc ls,
   rotation = rp + lr wrapped into (-pi, pi], z = pz + lz, each operation rounded to a float in that order (no FMA:
   -ffp-contract=off), so a child comes out the same whichever path below takes it. A child's localRotation's cos and sin
   are kept per entry as floats until it changes.

   Four entries at a time in SIMD when all four are plain (active, not queued, linked to an active parent in the life
   they were linked in, no parent among the group's own children): each column of the four children and of their four
   parents in one vector, a whole-vector load or store where their entities are consecutive (two pools spawned in the
   same order: a tank and its turret), the parent's one value spread where the four share a parent (a fan), else one
   lane at a time. Every load before any store, so a store does not alias a later load in the CPU's 4 KB check (columns
   a multiple of 4 KB apart). A group that is not plain goes one entry at a time, as does the tail. A changed
   localRotation's cos and sin are sincos4f's, four at a time in floats (musl's, in doubles, past SINCOS_F_MAX rad).

   E-698: a child whose pose it changes is marked for logic's capture (src/util/logicCapture.js copies only the marked
   entities): Transform._poseMoved where x or y changes, _poseTurned where rotC, rotS or z does (E-699's two groups; the
   rotation is not in the capture), each compared to the bit with the value it replaces, before any store. A mark is a
   store of 1 where a lane changed, never a read and write of the byte: another logic worker may mark the entity at the
   same time. A child under a still parent with a still local pose is marked once and then no more; a grandchild is
   marked whenever its own pose moves, its parent's move included.

   Two cases go back to the caller, which is the only one that writes the orphan ring (with Atomics) and the only one
   with the large reduction of an angle: the walk stops at the entry and returns it, and the caller calls it again from
   there. Rare (a parent despawned, a localRotation past 2^20 * pi/2 rad).
   Every column is a byte offset into the engine block, from the table (src/core/childComposeClient.js). */
#include <stdint.h>
#include <wasm_simd128.h>

#include "fdlibmSincos.h"

/* The column table: CHILD_COMPOSE_SLOTS in src/wasm/kernelTables.js, each slot's meaning written there. */
#include "gen/childComposeTable.h"

#define PTR(T, c) ((T *)(uintptr_t)t[c])
#define INLINE static inline __attribute__((always_inline))

/* pi and 2 pi as floats: a turn past PI_F takes TWO_PI_F off (exact: Sterbenz), one at or under -PI_F adds it. */
#define PI_F 3.14159265358979323846f
#define TWO_PI_F 6.28318530717958647692f

/* Past this many radians a localRotation's cos and sin are musl's, in doubles (one entry at a time); up to it, sincos4f's. */
#define SINCOS_F_MAX 8192.0f

/* cos and sin of four floats, in floats: x less q pi/2 in three parts (q = x 2/pi to the nearest, at most 13 bits up to
   SINCOS_F_MAX, so q times the first two parts, of 8 and 11 bits, is exact), then Cephes' sinf and cosf polynomials on
   [-pi/4, pi/4], swapped and signed by q's quadrant. About an ulp from cos and sin; NaN and the infinities give NaN.
   tests/reference/childWalk.mjs sincosInFloats is the same operations in JavaScript. */
INLINE void sincos4f(v128_t x, v128_t *sinOut, v128_t *cosOut) {
  const v128_t q = wasm_f32x4_nearest(wasm_f32x4_mul(x, wasm_f32x4_splat(0.636619772367581343076f)));
  v128_t r = wasm_f32x4_sub(x, wasm_f32x4_mul(q, wasm_f32x4_splat(1.5703125f)));
  r = wasm_f32x4_sub(r, wasm_f32x4_mul(q, wasm_f32x4_splat(4.837512969970703125e-4f)));
  r = wasm_f32x4_sub(r, wasm_f32x4_mul(q, wasm_f32x4_splat(7.54978995489188216e-8f)));
  const v128_t z = wasm_f32x4_mul(r, r);
  v128_t sp = wasm_f32x4_add(wasm_f32x4_mul(wasm_f32x4_splat(-1.9515295891e-4f), z), wasm_f32x4_splat(8.3321608736e-3f));
  sp = wasm_f32x4_add(wasm_f32x4_mul(sp, z), wasm_f32x4_splat(-1.6666654611e-1f));
  sp = wasm_f32x4_add(wasm_f32x4_mul(wasm_f32x4_mul(sp, z), r), r);
  v128_t cp = wasm_f32x4_add(wasm_f32x4_mul(wasm_f32x4_splat(2.443315711809948e-5f), z), wasm_f32x4_splat(-1.388731625493765e-3f));
  cp = wasm_f32x4_add(wasm_f32x4_mul(cp, z), wasm_f32x4_splat(4.166664568298827e-2f));
  cp = wasm_f32x4_add(wasm_f32x4_sub(wasm_f32x4_mul(wasm_f32x4_mul(cp, z), z), wasm_f32x4_mul(wasm_f32x4_splat(0.5f), z)),
                      wasm_f32x4_splat(1.0f));
  /* Quadrant n: an odd one swaps the two; sin is negative in 2 and 3, cos in 1 and 2. */
  const v128_t n = wasm_i32x4_trunc_sat_f32x4(q);
  const v128_t odd = wasm_i32x4_eq(wasm_v128_and(n, wasm_i32x4_splat(1)), wasm_i32x4_splat(1));
  const v128_t sinSign = wasm_i32x4_shl(wasm_v128_and(n, wasm_i32x4_splat(2)), 30);
  const v128_t cosSign = wasm_i32x4_shl(wasm_v128_and(wasm_i32x4_add(n, wasm_i32x4_splat(1)), wasm_i32x4_splat(2)), 30);
  *sinOut = wasm_v128_xor(wasm_v128_bitselect(cp, sp, odd), sinSign);
  *cosOut = wasm_v128_xor(wasm_v128_bitselect(sp, cp, odd), cosSign);
}

INLINE uint32_t load_u32(const void *at) {
  uint32_t v;
  __builtin_memcpy(&v, at, 4);
  return v;
}

INLINE void store_u32(void *at, uint32_t v) {
  __builtin_memcpy(at, &v, 4);
}

/* A float's bits: two poses are the same when these are. */
INLINE uint32_t bits_of(float f) {
  uint32_t v;
  __builtin_memcpy(&v, &f, 4);
  return v;
}

/* E-698: the marks of the group's lanes that changed, mm (x or y) and tm (rotC, rotS or z), a bit a lane. Four
   consecutive children all changed in both (every one of a moving parent's): a word of ones into each column. */
INLINE void mark_lanes(uint8_t *markMoved, uint8_t *markTurned, uint32_t c0, uint32_t c1, uint32_t c2, uint32_t c3,
                       int cseq, uint32_t mm, uint32_t tm) {
  if (cseq && (mm & tm) == 15u) {
    store_u32(markMoved + c0, 0x01010101u);
    store_u32(markTurned + c0, 0x01010101u);
    return;
  }
  /* Every lane of a group (a moving parent's children, lane by lane): four stores, no test each. */
  if (mm == 15u) {
    markMoved[c0] = 1;
    markMoved[c1] = 1;
    markMoved[c2] = 1;
    markMoved[c3] = 1;
  } else if (mm != 0) {
    if (mm & 1u) markMoved[c0] = 1;
    if (mm & 2u) markMoved[c1] = 1;
    if (mm & 4u) markMoved[c2] = 1;
    if (mm & 8u) markMoved[c3] = 1;
  }
  if (tm == 15u) {
    markTurned[c0] = 1;
    markTurned[c1] = 1;
    markTurned[c2] = 1;
    markTurned[c3] = 1;
  } else if (tm != 0) {
    if (tm & 1u) markTurned[c0] = 1;
    if (tm & 2u) markTurned[c1] = 1;
    if (tm & 4u) markTurned[c2] = 1;
    if (tm & 8u) markTurned[c3] = 1;
  }
}

/* The columns, from the table. */
#define COLUMNS                                                \
  const int32_t *list = PTR(const int32_t, LIST);              \
  const uint8_t *kind = PTR(const uint8_t, KIND);              \
  const uint8_t *queued = PTR(const uint8_t, QUEUED);          \
  float *turn = PTR(float, TURN);                              \
  float *cosT = PTR(float, COS);                               \
  float *sinT = PTR(float, SIN);                               \
  const uint16_t *parent16 = PTR(const uint16_t, PARENT);      \
  const uint32_t *parent32 = PTR(const uint32_t, PARENT);      \
  const uint8_t *active = PTR(const uint8_t, ACTIVE);          \
  const int32_t *life = PTR(const int32_t, LIFE);              \
  const int32_t *parentLife = PTR(const int32_t, PARENT_LIFE); \
  float *x = PTR(float, X);                                    \
  float *y = PTR(float, Y);                                    \
  float *rotation = PTR(float, ROTATION);                      \
  float *rotC = PTR(float, ROT_C);                             \
  float *rotS = PTR(float, ROT_S);                             \
  const float *localX = PTR(const float, LOCAL_X);             \
  const float *localY = PTR(const float, LOCAL_Y);             \
  const float *localRot = PTR(const float, LOCAL_ROT);         \
  float *z = PTR(float, Z);                                    \
  const float *localZ = PTR(const float, LOCAL_Z);             \
  uint8_t *markMoved = PTR(uint8_t, MOVED);                    \
  uint8_t *markTurned = PTR(uint8_t, TURNED);                  \
  const uint32_t none = t[NONE];                               \
  (void)parent16;                                              \
  (void)parent32;                                              \
  (void)kind;                                                  \
  (void)markMoved;                                             \
  (void)markTurned;

/* Child c's parent, from the column of this width. */
#define PAR(c) (WIDE ? parent32[c] : (uint32_t)parent16[c])

/* Four floats of column a at entities i0..i3, lane by lane. */
#define GATHER(a, i0, i1, i2, i3) wasm_f32x4_make((a)[i0], (a)[i1], (a)[i2], (a)[i3])
/* Column a's values for the group's children (one load from c0 when they are consecutive) or its parents. */
#define CHILD_F(a) (cseq ? wasm_v128_load((a) + c0) : GATHER(a, c0, c1, c2, c3))
#define PARENT_F(a) (pseq ? wasm_v128_load((a) + p0) : psame ? wasm_f32x4_splat((a)[p0]) : GATHER(a, p0, p1, p2, p3))

/* Lane L's pose into child c's columns, unless its entry has a body (its pose is Box2D's), and its height. */
#define STORE_LANE(L, c)                                      \
  if (!MIXED || ((kinds >> (8 * (L))) & 0xff) == 0) {         \
    wasm_v128_store32_lane(x + (c), vx, L);                   \
    wasm_v128_store32_lane(y + (c), vy, L);                   \
    wasm_v128_store32_lane(rotC + (c), vrc, L);               \
    wasm_v128_store32_lane(rotS + (c), vrs, L);               \
    wasm_v128_store32_lane(rotation + (c), vr, L);            \
  }                                                           \
  wasm_v128_store32_lane(z + (c), vz, L);

/* Entries k..k+3 in SIMD: 1 when done, 0 when one of them is not plain (nothing written). */
INLINE int group(const uint32_t *t, int32_t k, const int WIDE, const int MIXED) {
  COLUMNS
  const v128_t vc = wasm_v128_load(list + k);
  const uint32_t c0 = (uint32_t)list[k];
  const uint32_t c1 = (uint32_t)list[k + 1];
  const uint32_t c2 = (uint32_t)list[k + 2];
  const uint32_t c3 = (uint32_t)list[k + 3];
  const v128_t lanes = wasm_i32x4_make(0, 1, 2, 3);
  /* The four children's entities consecutive. */
  const int cseq = wasm_i32x4_all_true(wasm_i32x4_eq(wasm_i32x4_sub(vc, wasm_i32x4_splat((int32_t)c0)), lanes));
  /* Each active and not queued; their parents, none of them none. */
  uint32_t bad;
  v128_t vp;
  if (cseq) {
    bad = (load_u32(active + c0) ^ 0x01010101u) | load_u32(queued + c0);
    vp = WIDE ? wasm_v128_load(parent32 + c0) : wasm_u32x4_load16x4(parent16 + c0);
  } else {
    bad = (active[c0] ^ 1u) | (active[c1] ^ 1u) | (active[c2] ^ 1u) | (active[c3] ^ 1u) | queued[c0] | queued[c1]
        | queued[c2] | queued[c3];
    vp = wasm_i32x4_make((int32_t)PAR(c0), (int32_t)PAR(c1), (int32_t)PAR(c2), (int32_t)PAR(c3));
  }
  if (bad | wasm_v128_any_true(wasm_i32x4_eq(vp, wasm_i32x4_splat((int32_t)none)))) return 0;
  const uint32_t p0 = (uint32_t)wasm_i32x4_extract_lane(vp, 0);
  const uint32_t p1 = (uint32_t)wasm_i32x4_extract_lane(vp, 1);
  const uint32_t p2 = (uint32_t)wasm_i32x4_extract_lane(vp, 2);
  const uint32_t p3 = (uint32_t)wasm_i32x4_extract_lane(vp, 3);
  const int pseq = wasm_i32x4_all_true(wasm_i32x4_eq(wasm_i32x4_sub(vp, wasm_i32x4_splat((int32_t)p0)), lanes));
  const int psame = !pseq && wasm_i32x4_all_true(wasm_i32x4_eq(vp, wasm_i32x4_splat((int32_t)p0)));
  /* No parent among the group's earlier children (written in this group). */
  const v128_t inGroup = wasm_v128_or(
      wasm_v128_and(wasm_i32x4_eq(vp, wasm_i32x4_splat((int32_t)c0)), wasm_i32x4_make(0, -1, -1, -1)),
      wasm_v128_or(wasm_v128_and(wasm_i32x4_eq(vp, wasm_i32x4_splat((int32_t)c1)), wasm_i32x4_make(0, 0, -1, -1)),
                   wasm_v128_and(wasm_i32x4_eq(vp, wasm_i32x4_splat((int32_t)c2)), wasm_i32x4_make(0, 0, 0, -1))));
  /* The parents in the lives the children were linked in, not queued, active. */
  const v128_t vlife = pseq ? wasm_v128_load(life + p0)
                     : psame ? wasm_i32x4_splat(life[p0])
                             : wasm_i32x4_make(life[p0], life[p1], life[p2], life[p3]);
  const v128_t vlinked = cseq ? wasm_v128_load(parentLife + c0)
                              : wasm_i32x4_make(parentLife[c0], parentLife[c1], parentLife[c2], parentLife[c3]);
  if (pseq) {
    bad = load_u32(queued + p0) | (load_u32(active + p0) ^ 0x01010101u);
  } else {
    bad = queued[p0] | queued[p1] | queued[p2] | queued[p3] | (active[p0] ^ 1u) | (active[p1] ^ 1u) | (active[p2] ^ 1u)
        | (active[p3] ^ 1u);
  }
  if (bad | wasm_v128_any_true(wasm_v128_or(inGroup, wasm_v128_not(wasm_i32x4_eq(vlife, vlinked))))) return 0;
  /* MIXED: the entries with a body, a byte each (only their height is written). */
  const uint32_t kinds = MIXED ? load_u32(kind + k) : 0;
  /* Every load, then every store. */
  const v128_t vlr = CHILD_F(localRot);
  v128_t vlc = wasm_v128_load(cosT + k);
  v128_t vls = wasm_v128_load(sinT + k);
  const v128_t lx = CHILD_F(localX);
  const v128_t ly = CHILD_F(localY);
  const v128_t lz = CHILD_F(localZ);
  const v128_t pc = PARENT_F(rotC);
  const v128_t ps = PARENT_F(rotS);
  const v128_t px = PARENT_F(x);
  const v128_t py = PARENT_F(y);
  const v128_t pr = PARENT_F(rotation);
  const v128_t pz = PARENT_F(z);
  /* E-698: the children's pose the new one replaces. */
  const v128_t ox = CHILD_F(x);
  const v128_t oy = CHILD_F(y);
  const v128_t orc = CHILD_F(rotC);
  const v128_t ors = CHILD_F(rotS);
  const v128_t oz = CHILD_F(z);
  /* A body-less entry whose localRotation changed since its cos and sin were made (NaN: every frame). MIXED: the lanes
     without a body (only their pose is written, and compared). */
  const v128_t vturn = wasm_v128_load(turn + k);
  v128_t changed = wasm_f32x4_ne(vlr, vturn);
  v128_t bodyless = wasm_i32x4_splat(-1);
  if (MIXED) {
    const v128_t vkind = wasm_u32x4_extend_low_u16x8(wasm_u16x8_extend_low_u8x16(wasm_v128_load32_zero(kind + k)));
    bodyless = wasm_i32x4_eq(vkind, wasm_i32x4_splat(0));
    changed = wasm_v128_and(changed, bodyless);
  }
  const int turned = wasm_v128_any_true(changed);
  if (turned) {
    /* Past SINCOS_F_MAX: musl's, one entry at a time. */
    const v128_t far = wasm_f32x4_gt(wasm_f32x4_abs(vlr), wasm_f32x4_splat(SINCOS_F_MAX));
    if (wasm_v128_any_true(wasm_v128_and(changed, far))) return 0;
    v128_t ns, nc;
    sincos4f(vlr, &ns, &nc);
    vlc = wasm_v128_bitselect(nc, vlc, changed);
    vls = wasm_v128_bitselect(ns, vls, changed);
  }
  const v128_t vx = wasm_f32x4_sub(wasm_f32x4_add(px, wasm_f32x4_mul(pc, lx)), wasm_f32x4_mul(ps, ly));
  const v128_t vy = wasm_f32x4_add(wasm_f32x4_add(py, wasm_f32x4_mul(ps, lx)), wasm_f32x4_mul(pc, ly));
  const v128_t vrc = wasm_f32x4_sub(wasm_f32x4_mul(pc, vlc), wasm_f32x4_mul(ps, vls));
  const v128_t vrs = wasm_f32x4_add(wasm_f32x4_mul(ps, vlc), wasm_f32x4_mul(pc, vls));
  v128_t vr = wasm_f32x4_add(pr, vlr);
  vr = wasm_v128_bitselect(wasm_f32x4_sub(vr, wasm_f32x4_splat(TWO_PI_F)), vr, wasm_f32x4_gt(vr, wasm_f32x4_splat(PI_F)));
  vr = wasm_v128_bitselect(wasm_f32x4_add(vr, wasm_f32x4_splat(TWO_PI_F)), vr, wasm_f32x4_le(vr, wasm_f32x4_splat(-PI_F)));
  const v128_t vz = wasm_f32x4_add(pz, lz);
  /* E-698: the lanes whose bits changed, a bit a lane: x or y (moved), rotC, rotS (without a body) or z (turned). */
  const uint32_t mm = (uint32_t)wasm_i32x4_bitmask(
      wasm_v128_and(wasm_v128_or(wasm_i32x4_ne(vx, ox), wasm_i32x4_ne(vy, oy)), bodyless));
  const uint32_t tm = (uint32_t)wasm_i32x4_bitmask(wasm_v128_or(
      wasm_v128_and(wasm_v128_or(wasm_i32x4_ne(vrc, orc), wasm_i32x4_ne(vrs, ors)), bodyless), wasm_i32x4_ne(vz, oz)));
  if (turned) {
    wasm_v128_store(turn + k, wasm_v128_bitselect(vlr, vturn, changed));
    wasm_v128_store(cosT + k, vlc);
    wasm_v128_store(sinT + k, vls);
  }
  if (cseq && kinds == 0) {
    wasm_v128_store(x + c0, vx);
    wasm_v128_store(y + c0, vy);
    wasm_v128_store(rotC + c0, vrc);
    wasm_v128_store(rotS + c0, vrs);
    wasm_v128_store(rotation + c0, vr);
    wasm_v128_store(z + c0, vz);
  } else {
    STORE_LANE(0, c0)
    STORE_LANE(1, c1)
    STORE_LANE(2, c2)
    STORE_LANE(3, c3)
  }
  if ((mm | tm) != 0) mark_lanes(markMoved, markTurned, c0, c1, c2, c3, cseq, mm, tm);
  return 1;
}

/* Entry k alone, as the group does it: 1 when it goes back to the caller (an orphan, the large reduction), else 0
   (posed, or left alone). */
INLINE int one(const uint32_t *t, int32_t k, const int WIDE, const int MIXED) {
  COLUMNS
  const uint32_t c = (uint32_t)list[k];
  /* A child spawning (0) or despawning (2) is left alone, as is one already queued. */
  if (active[c] != 1 || queued[c] != 0) return 0;
  const uint32_t p = PAR(c);
  /* Unlinked since the list was built: the next frame rebuilds it. */
  if (p == none) return 0;
  /* Its parent despawned, or is an orphan queued in this walk: the caller queues it. */
  if (life[p] != parentLife[c] || queued[p] != 0) return 1;
  /* Not active in the same life: still spawning, or its despawn is under way. */
  if (active[p] != 1) return 0;
  const float zc = z[p] + localZ[c];
  /* E-698: a height whose bits changed (non-zero) marks the child turned. */
  const uint32_t zChanged = bits_of(zc) ^ bits_of(z[c]);
  if (MIXED && kind[k] != 0) {
    z[c] = zc;
    if (zChanged != 0) markTurned[c] = 1;
    return 0;
  }
  /* Every load, then every store. */
  const float lr = localRot[c];
  const float pc = rotC[p];
  const float ps = rotS[p];
  const float lx = localX[c];
  const float ly = localY[c];
  const float px = x[p];
  const float py = y[p];
  /* E-698: the pose the new one replaces. */
  const uint32_t ox = bits_of(x[c]);
  const uint32_t oy = bits_of(y[c]);
  const uint32_t orc = bits_of(rotC[c]);
  const uint32_t ors = bits_of(rotS[c]);
  float r = rotation[p] + lr;
  float lc = cosT[k];
  float ls = sinT[k];
  if (lr != turn[k]) {
    if (__builtin_fabsf(lr) > SINCOS_F_MAX) {
      double s, co;
      if (!weed_sincos((double)lr, &s, &co)) return 1;
      lc = (float)co;
      ls = (float)s;
    } else {
      v128_t ns, nc;
      sincos4f(wasm_f32x4_splat(lr), &ns, &nc);
      lc = wasm_f32x4_extract_lane(nc, 0);
      ls = wasm_f32x4_extract_lane(ns, 0);
    }
    turn[k] = lr;
    cosT[k] = lc;
    sinT[k] = ls;
  }
  if (r > PI_F) r -= TWO_PI_F;
  if (r <= -PI_F) r += TWO_PI_F;
  const float nx = px + pc * lx - ps * ly;
  const float ny = py + ps * lx + pc * ly;
  const float nrc = pc * lc - ps * ls;
  const float nrs = ps * lc + pc * ls;
  x[c] = nx;
  y[c] = ny;
  rotC[c] = nrc;
  rotS[c] = nrs;
  rotation[c] = r;
  z[c] = zc;
  if (((bits_of(nx) ^ ox) | (bits_of(ny) ^ oy)) != 0) markMoved[c] = 1;
  if (((bits_of(nrc) ^ orc) | (bits_of(nrs) ^ ors) | zChanged) != 0) markTurned[c] = 1;
  return 0;
}

/* The walk over list[from..n): n when it reached the end, else the entry the caller takes over at. */
INLINE int32_t walk(const uint32_t *t, int32_t from, int32_t n, const int WIDE, const int MIXED) {
  int32_t k = from;
  while (k < n) {
    if (k + 4 <= n && group(t, k, WIDE, MIXED)) {
      k += 4;
      continue;
    }
    /* A group that is not plain, or the tail: one entry at a time. */
    const int32_t end = k + 4 <= n ? k + 4 : n;
    for (; k < end; k++) {
      if (one(t, k, WIDE, MIXED)) return k;
    }
  }
  return n;
}

/* WIDE: 32-bit entity ids (the u32 parent column); MIXED: entries with a body (their kind) are in the list. */
__attribute__((export_name("compose_children"))) int32_t compose_children(const uint32_t *t, int32_t from, int32_t n) {
  return walk(t, from, n, 0, 0);
}
__attribute__((export_name("compose_children_mixed"))) int32_t compose_children_mixed(const uint32_t *t, int32_t from,
                                                                                     int32_t n) {
  return walk(t, from, n, 0, 1);
}
__attribute__((export_name("compose_children_u32"))) int32_t compose_children_u32(const uint32_t *t, int32_t from,
                                                                                 int32_t n) {
  return walk(t, from, n, 1, 0);
}
__attribute__((export_name("compose_children_mixed_u32"))) int32_t compose_children_mixed_u32(const uint32_t *t,
                                                                                             int32_t from, int32_t n) {
  return walk(t, from, n, 1, 1);
}
