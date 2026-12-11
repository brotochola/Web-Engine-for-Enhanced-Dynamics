/* E-610: the compound-solid raster's edges four at a time, for collect_solid_f32x4 (solidSegments.c, which defines what this
   uses before it includes it). Each edge is placed, faced, ranged and given its bins in float, from the light, with the
   bound of what float may have moved (below); the bins of the four then go through stamp_quad_f32x4's filter side by
   side, one of each edge a step, and only the (edge, bin) pairs that pass are placed in double and take the JS's raySegT.
   An edge any of those answers is not sure of (its bounds reach over the test, or its end is too near a bin's edge) is
   left to the caller, which does it alone in double, so the bins stamped and their bits are the same. Bins take a
   minimum and one call has one owner, so the order in which the edges stamp does not show.

   The bounds, with F = |p0 - light|_1, E = |edge|_1 and S = |origin - light|_1 plus a hundred-millionth of the world
   coordinates (what the JS's own doubles round): an end is within 8 ulp of S + F, 4.8e-7 (S + F), each way, and an edge
   within 6 ulp, 3.5e-7 E. FOUR_EPS is about twice both. */

#define FOUR_EPS 1e-6f
/* An edge whose span is longer goes alone: stamp_span takes its bins four at a time. */
#define FOUR_SPAN 4
/* atan(r) * 256 / pi on [0, 1], within 9.4e-4 (minimax, in float); 1.2e-3 with the rounding of r. */
#define ATAN4_0 81.4764404f
#define ATAN4_1 -26.9156551f
#define ATAN4_2 14.6807003f
#define ATAN4_3 -6.93916368f
#define ATAN4_4 1.69861269f
#define ATAN4_SLACK 1.2e-3f

#define F4(x) wasm_f32x4_splat(x)
#define ADD wasm_f32x4_add
#define SUB wasm_f32x4_sub
#define MUL wasm_f32x4_mul
#define ABS wasm_f32x4_abs
#define AND wasm_v128_and

typedef struct {
  const float *seg;
  const int32_t *chain;
  float *dist;
  int32_t *own;
  const double *cosC, *sinC;
  const float *cosF, *sinF;
  double originX, originY, rotC, rotS, lightX, lightY;
  int32_t owner;
  /* floats: origin - light, the rotation, S, a hundred-millionth of the world, the squared radius less its bound, the radius and its rounding */
  v128_t ox, oy, rc, rs, far, world, range, past;
} four_t;

/* The floats of k. 0 when the rotation is not one (the bounds above hold for a length within 1 %). */
INLINE int four_begin(four_t *k, double radiusSq) {
  const double turn = k->rotC * k->rotC + k->rotS * k->rotS;
  if (!(turn > 0.98 && turn < 1.02)) return 0;
  const double dx = k->originX - k->lightX;
  const double dy = k->originY - k->lightY;
  const double world = 1e-8 * (__builtin_fabs(k->originX) + __builtin_fabs(k->originY) + __builtin_fabs(k->lightX)
                               + __builtin_fabs(k->lightY));
  const double far = __builtin_fabs(dx) + __builtin_fabs(dy) + world;
  const double radius = __builtin_sqrt(radiusSq);
  k->ox = F4((float)dx);
  k->oy = F4((float)dy);
  k->rc = F4((float)k->rotC);
  k->rs = F4((float)k->rotS);
  k->far = F4((float)far);
  k->world = F4((float)world);
  /* p0 - light squared moves by 2 F 4.8e-7 (S + F) and its own rounding, with F at most sqrt(2) radius. */
  k->range = F4((float)(radiusSq - 6e-6 * radius * (far + 2.0 * radius)));
  k->past = F4((float)(radius * (1.0 + 1e-6)));
  return 1;
}

INLINE v128_t four_floats(const float *at, v128_t b) {
  v128_t v = wasm_v128_load32_zero(at + wasm_i32x4_extract_lane(b, 0));
  v = wasm_v128_load32_lane(at + wasm_i32x4_extract_lane(b, 1), v, 1);
  v = wasm_v128_load32_lane(at + wasm_i32x4_extract_lane(b, 2), v, 2);
  return wasm_v128_load32_lane(at + wasm_i32x4_extract_lane(b, 3), v, 3);
}

/* pseudo_bin of four directions, each within `err` on each axis; *sure keeps the lanes whose bin no such error moves. */
INLINE v128_t four_bins(v128_t dx, v128_t dy, v128_t err, v128_t *sure) {
  const v128_t ax = ABS(dx);
  const v128_t ay = ABS(dy);
  const v128_t inv = wasm_f32x4_div(F4(1.0f), wasm_f32x4_pmax(ax, ay));
  const v128_t r = MUL(wasm_f32x4_pmin(ax, ay), inv);
  const v128_t r2 = MUL(r, r);
  v128_t g = ADD(MUL(F4(ATAN4_4), r2), F4(ATAN4_3));
  g = ADD(MUL(g, r2), F4(ATAN4_2));
  g = ADD(MUL(g, r2), F4(ATAN4_1));
  g = ADD(MUL(g, r2), F4(ATAN4_0));
  g = MUL(g, r);
  /* The nearest integer, in the low bits of the sum, and how far g is from it: under it, the bin is the one before. */
  const v128_t round = F4(12582912.0f);
  const v128_t sum = ADD(g, round);
  const v128_t past = SUB(g, SUB(sum, round));
  *sure = AND(*sure, wasm_f32x4_gt(ABS(past), ADD(MUL(F4(90.0f), MUL(err, inv)), F4(ATAN4_SLACK))));
  const v128_t j = AND(wasm_i32x4_add(sum, wasm_f32x4_lt(past, F4(0.0f))), wasm_i32x4_splat(127));
  /* Quadrant q from dy's sign and whether the signs differ; the octant counts down where that is whether |dx| >= |dy|. */
  const v128_t differ = wasm_i32x4_shr(wasm_v128_xor(dx, dy), 31);
  const v128_t q = wasm_v128_or(AND(wasm_f32x4_gt(dy, F4(0.0f)), wasm_i32x4_splat(256)), AND(differ, wasm_i32x4_splat(128)));
  const v128_t down = wasm_v128_andnot(wasm_i32x4_splat(127), wasm_v128_xor(wasm_f32x4_ge(ax, ay), differ));
  return wasm_v128_or(q, wasm_v128_xor(j, down));
}

/* Edge o of k->seg through the JS's raySegT at bin b, its ends placed as collect_solid_f32x4 places them. */
INLINE int four_stamp(const four_t *k, int32_t o, int32_t b) {
  const v128_t origin = wasm_f64x2_make(k->originX, k->originY);
  const v128_t ux = wasm_f64x2_make(k->rotC, k->rotS);
  const v128_t uy = wasm_f64x2_make(-k->rotS, k->rotC);
  const float *s = k->seg + o;
#define PLACE(LX, LY) wasm_f64x2_add(wasm_f64x2_add(origin, wasm_f64x2_mul(ux, wasm_f64x2_splat((double)(LX)))), \
                                     wasm_f64x2_mul(uy, wasm_f64x2_splat((double)(LY))))
  const v128_t p0 = PLACE(s[0], s[1]);
  const v128_t p1 = PLACE(s[2], s[3]);
#undef PLACE
  return stamp_js(k->dist, k->own, b, k->cosC, k->sinC, k->lightX, k->lightY, wasm_f64x2_extract_lane(p0, 0),
                  wasm_f64x2_extract_lane(p0, 1), wasm_f64x2_extract_lane(p1, 0), wasm_f64x2_extract_lane(p1, 1), k->owner);
}

/* Edges chain[q] .. chain[q + 3]. *hit counts the ones in range, of which the ones that face away only until there is
   one (the JS's hit, read as hit > 0). Returns the lanes left to the caller. */
INLINE uint32_t four_edges(const four_t *k, int32_t q, int32_t *hit, int *stamped) {
  const int32_t *chain = k->chain + q;
  const v128_t s0 = wasm_v128_load(k->seg + chain[0] * 4);
  const v128_t s1 = wasm_v128_load(k->seg + chain[1] * 4);
  const v128_t s2 = wasm_v128_load(k->seg + chain[2] * 4);
  const v128_t s3 = wasm_v128_load(k->seg + chain[3] * 4);
  const v128_t a0 = wasm_i32x4_shuffle(s0, s1, 0, 4, 1, 5);
  const v128_t a1 = wasm_i32x4_shuffle(s2, s3, 0, 4, 1, 5);
  const v128_t b0 = wasm_i32x4_shuffle(s0, s1, 2, 6, 3, 7);
  const v128_t b1 = wasm_i32x4_shuffle(s2, s3, 2, 6, 3, 7);
  const v128_t lx = wasm_i64x2_shuffle(a0, a1, 0, 2);
  const v128_t ly = wasm_i64x2_shuffle(a0, a1, 1, 3);
  const v128_t dlx = SUB(wasm_i64x2_shuffle(b0, b1, 0, 2), lx);
  const v128_t dly = SUB(wasm_i64x2_shuffle(b0, b1, 1, 3), ly);
  /* f = p0 - light, e = p1 - p0, b = p1 - light. */
  const v128_t fx = SUB(ADD(k->ox, MUL(k->rc, lx)), MUL(k->rs, ly));
  const v128_t fy = ADD(ADD(k->oy, MUL(k->rs, lx)), MUL(k->rc, ly));
  const v128_t ex = SUB(MUL(k->rc, dlx), MUL(k->rs, dly));
  const v128_t ey = ADD(MUL(k->rs, dlx), MUL(k->rc, dly));
  const v128_t F = ADD(ABS(fx), ABS(fy));
  const v128_t E = ADD(ABS(ex), ABS(ey));
  const v128_t eps = F4(FOUR_EPS);
  const v128_t mf = MUL(eps, ADD(F, k->far));
  const v128_t me = MUL(eps, ADD(E, k->world));
  /* The JS's facing test is f x e >= 0; nF is the numerator of raySegT's t. */
  const v128_t nF = SUB(MUL(fy, ex), MUL(fx, ey));
  const v128_t mn = ADD(MUL(F, me), MUL(mf, E));
  const v128_t back = wasm_f32x4_lt(nF, wasm_f32x4_neg(mn));
  if (*hit > 0 && wasm_i32x4_all_true(back)) return 0;

  const v128_t bx = ADD(fx, ex);
  const v128_t by = ADD(fy, ey);
  /* The span is over 1e-4 rad where its sine, nF / (|f| |b|), is over 2e-4 (so the edge faces the light too). */
  const v128_t near = MUL(F4(4e-6f), k->far);
  const v128_t span = MUL(F4(2e-4f), MUL(ADD(F, near), ADD(ADD(ABS(bx), ABS(by)), near)));
  v128_t sure = wasm_f32x4_gt(SUB(nF, mn), span);
  const v128_t f2 = ADD(MUL(fx, fx), MUL(fy, fy));
  const v128_t nearest = wasm_f32x4_pmin(f2, ADD(MUL(bx, bx), MUL(by, by)));
  const v128_t in = wasm_f32x4_le(nearest, k->range);
  sure = AND(sure, in);
  /* No point of the edge is nearer than p0 less its length. */
  const v128_t reach = ADD(ADD(k->past, E), ADD(mf, me));
  v128_t faced = back;
  if (*hit == 0) {
    faced = AND(back, in);
    *hit = wasm_v128_any_true(faced);
  }
  const v128_t drop = wasm_v128_or(faced, wasm_f32x4_gt(f2, MUL(reach, reach)));
  const v128_t bin0 = four_bins(fx, fy, mf, &sure);
  v128_t at = four_bins(bx, by, ADD(mf, me), &sure);
  v128_t left = AND(wasm_i32x4_sub(bin0, at), wasm_i32x4_splat(BIN_MASK));
  sure = AND(sure, wasm_i32x4_lt(left, wasm_i32x4_splat(FOUR_SPAN)));
  *hit += __builtin_popcount(wasm_i32x4_bitmask(sure));

  /* stamp_quad_f32x4's tests and margins, a lane an edge. */
  const v128_t k4 = F4(1e-4f);
  const v128_t me4 = MUL(k4, me);
  const v128_t mu = ADD(MUL(F4(1.5f), mf), me4);
  const v128_t m2 = wasm_f32x4_neg(ADD(mn, me4));
  const v128_t m3 = wasm_f32x4_neg(mu);
  const v128_t m4 = wasm_f32x4_neg(ADD(mu, me));
  v128_t live = sure;
  while (wasm_v128_any_true(live)) {
    const v128_t c = four_floats(k->cosF, at);
    const v128_t s = four_floats(k->sinF, at);
    const v128_t d = four_floats(k->dist, at);
    const v128_t nd = SUB(MUL(s, ex), MUL(c, ey));
    const v128_t un = SUB(MUL(fy, c), MUL(fx, s));
    const v128_t nd4 = MUL(k4, nd);
    v128_t m = AND(live, wasm_f32x4_gt(nd, wasm_f32x4_neg(me)));
    m = AND(m, wasm_f32x4_gt(SUB(nF, nd4), m2));
    m = AND(m, wasm_f32x4_ge(ADD(un, nd4), m3));
    m = AND(m, wasm_f32x4_ge(SUB(ADD(nd, nd4), un), m4));
    m = AND(m, wasm_f32x4_gt(SUB(MUL(d, nd), nF), wasm_f32x4_neg(ADD(mn, MUL(d, me)))));
    const uint32_t lanes = wasm_i32x4_bitmask(m);
    if (lanes & 1u) *stamped |= four_stamp(k, chain[0] * 4, wasm_i32x4_extract_lane(at, 0));
    if (lanes & 2u) *stamped |= four_stamp(k, chain[1] * 4, wasm_i32x4_extract_lane(at, 1));
    if (lanes & 4u) *stamped |= four_stamp(k, chain[2] * 4, wasm_i32x4_extract_lane(at, 2));
    if (lanes & 8u) *stamped |= four_stamp(k, chain[3] * 4, wasm_i32x4_extract_lane(at, 3));
    at = AND(wasm_i32x4_add(at, wasm_i32x4_splat(1)), wasm_i32x4_splat(BIN_MASK));
    left = wasm_i32x4_sub(left, wasm_i32x4_splat(1));
    live = AND(live, wasm_i32x4_ge(left, wasm_i32x4_splat(0)));
  }
  return (uint32_t)wasm_i32x4_bitmask(wasm_v128_or(sure, drop)) ^ 15u;
}

#undef F4
#undef ADD
#undef SUB
#undef MUL
#undef ABS
#undef AND
