/* A float32 screen before the collect's cull (E-618): of four sprites of the list, the ones that may be in the view. It only
   leaves out sprites clearly off it, so the walks, which test what is left exactly, queue the same rows with it or without.
   Its includer defines INLINE and cols_t, and includes idRuns.h. */

/* The view in world px: its middle, half its size (with the cull's margin), the camera's turn, and the world px a px of z
   lifts a sprite. */
typedef struct { v128_t midX, midY, halfW, halfH, rotC, rotS, lift; } screen_view_t;

/* Where shadows land (shadow_lands' terms) in world px: the sun's shift a px of height on the view's axes, the px of height a
   drawn px of a caster stands, what a lamp past the view throws one a px of height and at most, and half the size of the view
   a shadow counts in. */
typedef struct { v128_t sunX, sunY, top, lampK, lampReach, halfW, halfH; } screen_land_t;

/* The slacks. A pose and the view's middle are subtracted in float32, so what is rounded is the middle, by a share of it, and
   then the distance between them, by a share of the distance. VIEW_SLACK of the view's place and size, added to its size,
   covers the first and, up to ten times that size, the turn's products. The second, and those products farther out, are
   covered by SHARE_SLACK, added to the reach's square and to the lift. The first is near twice the most it covers, the second
   over ten times. */
#define VIEW_SLACK 0x1p-18
#define SHARE_SLACK 0x1p-16

/* `col` of four entities: loaded whole when their ids follow each other. */
INLINE v128_t four_of(const float *col, const uint32_t *ids, int run) {
  if (run) return wasm_v128_load(col + ids[0]);
  v128_t v = wasm_v128_load32_zero(col + ids[0]);
  v = wasm_v128_load32_lane(col + ids[1], v, 1);
  v = wasm_v128_load32_lane(col + ids[2], v, 2);
  return wasm_v128_load32_lane(col + ids[3], v, 3);
}

/* A bit for each of the four that casts a shadow which may be in the view: (u, v) their places from the view's middle, z their
   heights, `tall` their pictures' and reach2 the square of their reach, as may_be_seen has them. One that casts a frame of its
   own may (the walk reads its size). */
INLINE uint32_t may_shade_view(const cols_t *k, const uint32_t *ids, const screen_land_t *l, int run, v128_t u, v128_t v,
                               v128_t z, v128_t tall, v128_t reach2) {
  const uint8_t *c = k->casts;
  const uint32_t *f = k->castTexture;
  const uint32_t casts = (c[ids[0]] != 0) | (c[ids[1]] != 0) << 1 | (c[ids[2]] != 0) << 2 | (c[ids[3]] != 0) << 3;
  if (casts == 0) return 0;
  const uint32_t own = (f[ids[0]] != 0) | (f[ids[1]] != 0) << 1 | (f[ids[2]] != 0) << 2 | (f[ids[3]] != 0) << 3;
  const v128_t top = wasm_f32x4_add(z, wasm_f32x4_mul(wasm_f32x4_mul(tall, four_of(k->castHeight, ids, run)), l->top));
  /* Where the foot lands and where the top does, from the caster's place. */
  const v128_t fu = wasm_f32x4_mul(z, l->sunX);
  const v128_t fv = wasm_f32x4_mul(z, l->sunY);
  const v128_t tu = wasm_f32x4_mul(top, l->sunX);
  const v128_t tv = wasm_f32x4_mul(top, l->sunY);
  const v128_t slack = wasm_f32x4_splat((float)SHARE_SLACK);
  const v128_t zero = wasm_f32x4_splat(0.0f);
  const v128_t wide = wasm_f32x4_add(l->halfW, wasm_f32x4_mul(slack, wasm_f32x4_add(wasm_f32x4_abs(fu), wasm_f32x4_abs(tu))));
  const v128_t high = wasm_f32x4_add(l->halfH, wasm_f32x4_mul(slack, wasm_f32x4_add(wasm_f32x4_abs(fv), wasm_f32x4_abs(tv))));
  const v128_t pastU = wasm_f32x4_sub(wasm_f32x4_pmax(wasm_f32x4_add(u, wasm_f32x4_pmin(fu, tu)),
                                                      wasm_f32x4_neg(wasm_f32x4_add(u, wasm_f32x4_pmax(fu, tu)))), wide);
  const v128_t pastV = wasm_f32x4_sub(wasm_f32x4_pmax(wasm_f32x4_add(v, wasm_f32x4_pmin(fv, tv)),
                                                      wasm_f32x4_neg(wasm_f32x4_add(v, wasm_f32x4_pmax(fv, tv)))), high);
  const v128_t lit = wasm_f32x4_pmax(zero, wasm_f32x4_pmax(pastU, pastV));
  const v128_t up = wasm_f32x4_pmax(wasm_f32x4_abs(z), wasm_f32x4_abs(top));
  const v128_t lamp = wasm_f32x4_pmin(wasm_f32x4_mul(up, l->lampK), l->lampReach);
  const v128_t past = wasm_f32x4_pmax(wasm_f32x4_sub(wasm_f32x4_abs(u), l->halfW), wasm_f32x4_sub(wasm_f32x4_abs(v), l->halfH));
  const v128_t dark = wasm_f32x4_pmax(zero, wasm_f32x4_sub(past, lamp));
  const v128_t out = wasm_v128_and(wasm_f32x4_gt(wasm_f32x4_mul(lit, lit), reach2), wasm_f32x4_gt(wasm_f32x4_mul(dark, dark), reach2));
  return casts & (own | (wasm_i32x4_bitmask(out) ^ 15u));
}

/* A bit for each of the four that may be in the view, or, where shadows are cast (`casting`), whose shadow may. A NaN anywhere,
   or a sprite without bounds (its reach is its collider's), may be. */
INLINE uint32_t may_be_seen(const cols_t *k, const uint32_t *ids, const screen_view_t *s, const screen_land_t *l, int run,
                            int turned, int casting) {
  const v128_t zero = wasm_f32x4_splat(0.0f);
  const v128_t one = wasm_f32x4_splat(1.0f);
  const v128_t dx = wasm_f32x4_sub(four_of(k->x, ids, run), s->midX);
  const v128_t dy = wasm_f32x4_sub(four_of(k->y, ids, run), s->midY);
  const v128_t u = turned ? wasm_f32x4_sub(wasm_f32x4_mul(s->rotC, dx), wasm_f32x4_mul(s->rotS, dy)) : dx;
  const v128_t v = turned ? wasm_f32x4_add(wasm_f32x4_mul(s->rotS, dx), wasm_f32x4_mul(s->rotC, dy)) : dy;
  const v128_t past = wasm_f32x4_pmax(wasm_f32x4_sub(wasm_f32x4_abs(u), s->halfW), wasm_f32x4_sub(wasm_f32x4_abs(v), s->halfH));
  if (!wasm_v128_any_true(wasm_f32x4_gt(past, zero))) return 15u;
  /* A sprite is drawn from its floor point to its lifted one, in the turned camera's test half of that each way round the
     middle: it is in the view only if its floor point is as near as its reach and all of its lift. */
  const v128_t z = four_of(k->z, ids, run);
  const v128_t lifted = wasm_f32x4_mul(wasm_f32x4_abs(z), s->lift);
  const v128_t off = wasm_f32x4_pmax(zero, wasm_f32x4_sub(past, lifted));
  /* half_extent2. */
  const v128_t w = wasm_f32x4_pmax(zero, four_of(k->halfW, ids, run));
  const v128_t h = wasm_f32x4_pmax(zero, four_of(k->halfH, ids, run));
  const v128_t ax = four_of(k->anchorX, ids, run);
  const v128_t ay = four_of(k->anchorY, ids, run);
  const v128_t rx = wasm_f32x4_mul(w, wasm_f32x4_pmax(ax, wasm_f32x4_sub(one, ax)));
  const v128_t ry = wasm_f32x4_mul(h, wasm_f32x4_pmax(ay, wasm_f32x4_sub(one, ay)));
  const v128_t reach2 = wasm_f32x4_mul(wasm_f32x4_add(wasm_f32x4_mul(rx, rx), wasm_f32x4_mul(ry, ry)),
                                       wasm_f32x4_splat((float)(4.0 * (1.0 + SHARE_SLACK))));
  const v128_t out = wasm_v128_and(wasm_f32x4_gt(wasm_f32x4_mul(off, off), reach2), wasm_f32x4_gt(reach2, zero));
  const uint32_t seen = wasm_i32x4_bitmask(out) ^ 15u;
  if (!casting || seen == 15u) return seen;
  return seen | may_shade_view(k, ids, l, run, u, v, z, wasm_f32x4_add(h, h), reach2);
}

/* The ids of the list's first `count` sprites that may be in the view, written to `kept` in their order; returns how many.
   `l` is read only where shadows are cast (`casting`). */
INLINE uint32_t screen_list(const cols_t *k, uint32_t count, uint32_t *kept, const screen_view_t *s, const screen_land_t *l,
                            int turned, int casting) {
  uint32_t n = 0;
  uint32_t idx = 0;
  for (; count - idx >= RUN; idx += RUN) {
    const uint32_t *ids = k->list32 + idx;
    const int run = wasm_i32x4_all_true(wasm_i32x4_eq(wasm_v128_load(ids), run_of(ids[0])));
    const uint32_t seen = run ? may_be_seen(k, ids, s, l, 1, turned, casting) : may_be_seen(k, ids, s, l, 0, turned, casting);
    /* No branch: where the sprites lie in no order it would be guessed wrong half the time. */
    kept[n] = ids[0];
    n += seen & 1u;
    kept[n] = ids[1];
    n += seen >> 1 & 1u;
    kept[n] = ids[2];
    n += seen >> 2 & 1u;
    kept[n] = ids[3];
    n += seen >> 3;
  }
  for (; idx < count; idx++) kept[n++] = k->list32[idx];
  return n;
}
