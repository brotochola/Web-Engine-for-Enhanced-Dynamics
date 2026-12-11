/* Publish filtered neighbors. Same predicate as SpatialWorker._publishFilteredNeighbors, with the
   same arithmetic: the float32 inputs widened to double and every operation in double, so both
   paths publish the same set (E-76 W8a; in float32 they disagreed within ~3e-7 of the range edge).
   Scalar: on Predator's rows the loads dominate and an f32x4 form was no faster.
   Pointers are byte offsets into the imported shared memory. Entity ids are 16-bit, or 32-bit through
   publish_batch_u32 for a scene past 65 535 entities (W8b): the lists, the candidate rows and the neighbor
   rows hold ids of that width.

   E-199: publish_batch_agg (and _u32) publish the same rows and, for the entities of the types that ask
   (a class byte per entity, 0 for none), write what a steering rule would otherwise read neighbour by
   neighbour: the separation (the offsets from the neighbours, each over its d²), the cohesion group's
   centroid and average velocity, and the K nearest of a type. Each aggregate is over the row it publishes,
   with the d² the publish already has. The layout of the table and of a type's config is
   src/util/neighborAggregatesSpec.js's (AGG_*); tests/reference/neighborAggregates.mjs is the same
   in JS, and tests/node/neighborAggregatesWasm.test.js holds the two together: the sums to within a float32's rounding or
   two (E-613), the rest to the bit. The plain publish_batch is left as it was: a scene with no aggregates runs it. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

/* The table's u32 words (aggByte): where each region is, and the nearest columns' slots per entity. */
#define AGG_CLASS 0u
#define AGG_CONFIGS 1u
#define AGG_SEP_X 2u
#define AGG_SEP_Y 3u
#define AGG_SEP_N 4u
#define AGG_COH_X 5u
#define AGG_COH_Y 6u
#define AGG_COH_N 7u
#define AGG_VEL_X 8u
#define AGG_VEL_Y 9u
#define AGG_NEAR_ID 10u
#define AGG_NEAR_D2 11u
#define AGG_NEAR_N 12u
#define AGG_NEAR_SLOTS 13u
/* A type's config: four doubles, then eight u32. */
#define AGG_CONFIG_BYTES 64u
#define AGG_F_SEPARATION 1u
#define AGG_F_COHESION 2u
#define AGG_F_VELOCITY 4u
#define AGG_F_NEAREST 8u
/* A neighbour this close (d² at most 1) has no direction to push from: separation leaves it out. */
#define SEPARATION_MIN_D2 1.0f

INLINE void publish_row(uint32_t entityA, uint32_t maxNeighbors, const float *pos, const float *range,
                        const uint16_t *cand16, const uint32_t *cand32, uint16_t *neighbor16, uint32_t *neighbor32,
                        int wide) {
  uint32_t stride = 1u + maxNeighbors;
  double myX = pos[entityA * 4u];
  double myY = pos[entityA * 4u + 1u];
  double myRange = range[entityA];
  uint32_t base = entityA * stride;
  uint32_t candCount = wide ? cand32[base] : cand16[base];
  uint32_t published = 0;
  for (uint32_t i = 0; i < candCount && published < maxNeighbors; i++) {
    uint32_t b = wide ? cand32[base + 1u + i] : cand16[base + 1u + i];
    double dx = (double)pos[b * 4u] - myX;
    double dy = (double)pos[b * 4u + 1u] - myY;
    double er = myRange + (double)pos[b * 4u + 2u];
    if (dx * dx + dy * dy < er * er) {
      if (wide) neighbor32[base + 1u + published] = b;
      else neighbor16[base + 1u + published] = (uint16_t)b;
      published++;
    }
  }
  if (wide) neighbor32[base] = published;
  else neighbor16[base] = (uint16_t)published;
}

INLINE void publish(uint32_t batchCount, uint32_t maxNeighbors, uint32_t posByte, uint32_t rangeByte, uint32_t candByte,
                    uint32_t neighborByte, uint32_t listByte, int wide) {
  const float *pos = (const float *)(uintptr_t)posByte;
  const float *range = (const float *)(uintptr_t)rangeByte;
  const uint16_t *cand16 = (const uint16_t *)(uintptr_t)candByte;
  const uint32_t *cand32 = (const uint32_t *)(uintptr_t)candByte;
  uint16_t *neighbor16 = (uint16_t *)(uintptr_t)neighborByte;
  uint32_t *neighbor32 = (uint32_t *)(uintptr_t)neighborByte;
  const uint16_t *list16 = (const uint16_t *)(uintptr_t)listByte;
  const uint32_t *list32 = (const uint32_t *)(uintptr_t)listByte;

  for (uint32_t n = 0; n < batchCount; n++) {
    uint32_t entityA = wide ? list32[n] : list16[n];
    publish_row(entityA, maxNeighbors, pos, range, cand16, cand32, neighbor16, neighbor32, wide);
  }
}

__attribute__((export_name("publish_batch")))
void publish_batch(uint32_t batchCount, uint32_t maxNeighbors, uint32_t posByte, uint32_t rangeByte, uint32_t candByte,
                   uint32_t neighborByte, uint32_t listByte) {
  publish(batchCount, maxNeighbors, posByte, rangeByte, candByte, neighborByte, listByte, 0);
}

__attribute__((export_name("publish_batch_u32")))
void publish_batch_u32(uint32_t batchCount, uint32_t maxNeighbors, uint32_t posByte, uint32_t rangeByte, uint32_t candByte,
                       uint32_t neighborByte, uint32_t listByte) {
  publish(batchCount, maxNeighbors, posByte, rangeByte, candByte, neighborByte, listByte, 1);
}

/* "Any type" as a type's span: every id is one. */
#define ANY_SPAN 0xffffffffu

/* The lanes of `mask` whose id, in the candidate row from entry `at`, is of a type: in [lo, lo + span). */
INLINE v128_t of_type(v128_t mask, const uint16_t *cand16, const uint32_t *cand32, uint32_t at, uint32_t lo,
                      uint32_t span, const int wide) {
  if (span == ANY_SPAN) return mask;
  const v128_t ids = wide ? wasm_v128_load(cand32 + at) : wasm_u32x4_load16x4(cand16 + at);
  return wasm_v128_and(mask, wasm_u32x4_lt(wasm_i32x4_sub(ids, wasm_u32x4_splat(lo)), wasm_u32x4_splat(span)));
}

/* The sum of the four lanes. */
INLINE double lane_sum(v128_t v) {
  v128_t pairs = wasm_f32x4_add(v, wasm_i32x4_shuffle(v, v, 2, 3, 2, 3));
  return (double)wasm_f32x4_extract_lane(pairs, 0) + (double)wasm_f32x4_extract_lane(pairs, 1);
}

INLINE uint32_t lane_count(v128_t v) {
  v128_t pairs = wasm_i32x4_add(v, wasm_i32x4_shuffle(v, v, 2, 3, 2, 3));
  return wasm_u32x4_extract_lane(pairs, 0) + wasm_u32x4_extract_lane(pairs, 1);
}

/* The slack of a float32 test against the double one: its error is under 9 roundings (5.4e-7) of the value. A d² that
   falls between the two limits is tested again in double. */
#define LESS_SLACK (1.0f - 1e-6f)
#define MORE_SLACK (1.0f + 1e-6f)

/* Four columns, each lane's value from v at that lane's id. */
#define LOAD_LANES(v, b0, b1, b2, b3)                                                                                  \
  wasm_v128_load32_lane((v) + (b3),                                                                                    \
                        wasm_v128_load32_lane((v) + (b2),                                                              \
                                              wasm_v128_load32_lane((v) + (b1), wasm_v128_load32_zero((v) + (b0)), 1), \
                                              2),                                                                      \
                        3)

/* One row with its aggregates, four candidates a step (E-613). sep, coh, vel and near are constants at each call
   (publish_agg's switch), so each mix of aggregates is its own copy of the loop, without a branch on what the type asked
   for. The output columns come from the table (AGG_*), by entity; the nearest ones nearSlots per entity.
   The row and the nearest are what doubles say: the range's test runs in float32, and a step with a candidate too near
   its limit to tell runs it again in double. The separation's and the cohesion's limits and their sums are float32's: a
   neighbour within a rounding of a limit may fall on the other side of it, and the sums' last bits are not those of a sum
   in row order. */
INLINE void publish_row_agg(uint32_t entityA, uint32_t maxNeighbors, const float *pos, const float *range,
                            const uint16_t *cand16, const uint32_t *cand32, uint16_t *neighbor16, uint32_t *neighbor32,
                            const uint8_t *cfg, const uint32_t *table, const float *vx, const float *vy,
                            const int sep, const int coh, const int vel, const int near, const int wide) {
  const uint32_t base = entityA * (1u + maxNeighbors);
  uint32_t candCount = wide ? cand32[base] : cand16[base];
  if (candCount > maxNeighbors) candCount = maxNeighbors;
  uint32_t published = 0;

  const double *cfgD = (const double *)cfg;
  const uint32_t *cfgU = (const uint32_t *)(cfg + 32u);
  const uint32_t nearK = cfgU[7];
  const uint32_t nearSlots = table[AGG_NEAR_SLOTS];

  const v128_t myX = wasm_v128_load32_splat(pos + entityA * 4u);
  const v128_t myY = wasm_v128_load32_splat(pos + entityA * 4u + 1u);
  const v128_t myRange = wasm_v128_load32_splat(range + entityA);
  const v128_t one = wasm_f32x4_const_splat(1.0f);
  const v128_t separationMinD2 = wasm_f32x4_const_splat(SEPARATION_MIN_D2);
  const v128_t less = wasm_f32x4_const_splat(LESS_SLACK);
  const v128_t more = wasm_f32x4_const_splat(MORE_SLACK);
  const v128_t sepR2 = wasm_f32x4_splat((float)cfgD[0]);
  const v128_t sepFloor2 = wasm_f32x4_splat((float)cfgD[1]);
  const v128_t sepFalloff = wasm_f32x4_splat((float)cfgD[2]);
  const v128_t cohMin2 = wasm_f32x4_splat((float)cfgD[3]);

  v128_t sx = wasm_f32x4_const_splat(0.0f);
  v128_t sy = sx;
  v128_t cx = sx;
  v128_t cy = sx;
  v128_t vxs = sx;
  v128_t vys = sx;
  v128_t sn = sx;
  v128_t cn = sx;
  uint32_t nn = 0;
  int32_t *nearId = (int32_t *)(uintptr_t)table[AGG_NEAR_ID] + entityA * nearSlots;
  float *nearD2 = (float *)(uintptr_t)table[AGG_NEAR_D2] + entityA * nearSlots;

  for (uint32_t i = 0; i < candCount; i += 4u) {
    const uint32_t at = base + 1u + i;
    const uint32_t left = candCount - i;
    const uint32_t b0 = wide ? cand32[at] : cand16[at];
    uint32_t b1 = entityA;
    uint32_t b2 = entityA;
    uint32_t b3 = entityA;
    v128_t live = wasm_i32x4_const_splat(-1);
    if (__builtin_expect(left >= 4u, 1)) {
      b1 = wide ? cand32[at + 1u] : cand16[at + 1u];
      b2 = wide ? cand32[at + 2u] : cand16[at + 2u];
      b3 = wide ? cand32[at + 3u] : cand16[at + 3u];
    } else {
      /* Past the list's end a lane holds the entity itself, and `live` leaves it out. */
      if (left > 1u) b1 = wide ? cand32[at + 1u] : cand16[at + 1u];
      if (left > 2u) b2 = wide ? cand32[at + 2u] : cand16[at + 2u];
      live = wasm_i32x4_lt(wasm_i32x4_const(0, 1, 2, 3), wasm_i32x4_splat((int32_t)left));
    }

    /* Four [x, y, halfExtent, pad] as columns. */
    const v128_t p0 = wasm_v128_load(pos + b0 * 4u);
    const v128_t p1 = wasm_v128_load(pos + b1 * 4u);
    const v128_t p2 = wasm_v128_load(pos + b2 * 4u);
    const v128_t p3 = wasm_v128_load(pos + b3 * 4u);
    const v128_t xy01 = wasm_i32x4_shuffle(p0, p1, 0, 4, 1, 5);
    const v128_t xy23 = wasm_i32x4_shuffle(p2, p3, 0, 4, 1, 5);
    const v128_t h01 = wasm_i32x4_shuffle(p0, p1, 2, 6, 3, 7);
    const v128_t h23 = wasm_i32x4_shuffle(p2, p3, 2, 6, 3, 7);
    const v128_t x = wasm_i32x4_shuffle(xy01, xy23, 0, 1, 4, 5);
    const v128_t y = wasm_i32x4_shuffle(xy01, xy23, 2, 3, 6, 7);
    const v128_t half = wasm_i32x4_shuffle(h01, h23, 0, 1, 4, 5);

    const v128_t dx = wasm_f32x4_sub(x, myX);
    const v128_t dy = wasm_f32x4_sub(y, myY);
    const v128_t d2 = wasm_f32x4_add(wasm_f32x4_mul(dx, dx), wasm_f32x4_mul(dy, dy));
    const v128_t er = wasm_f32x4_add(myRange, half);
    const v128_t er2 = wasm_f32x4_mul(er, er);

    /* The range's test at both ends of its slack: where the two disagree, float32 cannot tell. */
    v128_t in = wasm_f32x4_lt(d2, wasm_f32x4_mul(er2, less));
    const v128_t maybeIn = wasm_f32x4_lt(d2, wasm_f32x4_mul(er2, more));
    if (__builtin_expect(wasm_v128_any_true(wasm_v128_andnot(maybeIn, in)), 0)) {
      const v128_t myXd = wasm_f64x2_promote_low_f32x4(myX);
      const v128_t myYd = wasm_f64x2_promote_low_f32x4(myY);
      const v128_t myRangeD = wasm_f64x2_promote_low_f32x4(myRange);
      const v128_t dxl = wasm_f64x2_sub(wasm_f64x2_promote_low_f32x4(x), myXd);
      const v128_t dyl = wasm_f64x2_sub(wasm_f64x2_promote_low_f32x4(y), myYd);
      const v128_t erl = wasm_f64x2_add(myRangeD, wasm_f64x2_promote_low_f32x4(half));
      const v128_t dxh = wasm_f64x2_sub(wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(x, x, 2, 3, 2, 3)), myXd);
      const v128_t dyh = wasm_f64x2_sub(wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(y, y, 2, 3, 2, 3)), myYd);
      const v128_t erh = wasm_f64x2_add(myRangeD, wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(half, half, 2, 3, 2, 3)));
      const v128_t d2l = wasm_f64x2_add(wasm_f64x2_mul(dxl, dxl), wasm_f64x2_mul(dyl, dyl));
      const v128_t d2h = wasm_f64x2_add(wasm_f64x2_mul(dxh, dxh), wasm_f64x2_mul(dyh, dyh));
      in = wasm_i32x4_shuffle(wasm_f64x2_lt(d2l, wasm_f64x2_mul(erl, erl)), wasm_f64x2_lt(d2h, wasm_f64x2_mul(erh, erh)), 0, 2, 4, 6);
    }
    in = wasm_v128_and(in, live);

    /* Each id is written at the row's end, and the end moves past it only when it is in range. The last, short step
       writes no id that is out: past a full row is the next entity's count. */
    const uint32_t bits = wasm_i32x4_bitmask(in);
    if (__builtin_expect(left < 4u, 0)) {
      for (uint32_t m = bits; m != 0; m &= m - 1u) {
        const uint32_t k = at + (uint32_t)__builtin_ctz(m);
        if (wide) neighbor32[base + 1u + published] = cand32[k];
        else neighbor16[base + 1u + published] = cand16[k];
        published++;
      }
    } else if (wide) {
      neighbor32[base + 1u + published] = b0;
      published += bits & 1u;
      neighbor32[base + 1u + published] = b1;
      published += (bits >> 1) & 1u;
      neighbor32[base + 1u + published] = b2;
      published += (bits >> 2) & 1u;
      neighbor32[base + 1u + published] = b3;
      published += bits >> 3;
    } else {
      neighbor16[base + 1u + published] = (uint16_t)b0;
      published += bits & 1u;
      neighbor16[base + 1u + published] = (uint16_t)b1;
      published += (bits >> 1) & 1u;
      neighbor16[base + 1u + published] = (uint16_t)b2;
      published += (bits >> 2) & 1u;
      neighbor16[base + 1u + published] = (uint16_t)b3;
      published += bits >> 3;
    }

    if (sep) {
      const v128_t push = of_type(wasm_v128_and(in, wasm_v128_and(wasm_f32x4_gt(d2, separationMinD2), wasm_f32x4_lt(d2, sepR2))), cand16, cand32, at, cfgU[1], cfgU[2], wide);
      /* A type among many is seldom in the four: then there is nothing to divide. */
      if (cfgU[2] == ANY_SPAN || wasm_v128_any_true(push)) {
        /* The push away from each: its offset over d² (floored), times the falloff (1 without one). */
        const v128_t w = wasm_f32x4_sub(one, wasm_f32x4_mul(d2, sepFalloff));
        const v128_t q = wasm_v128_and(push, wasm_f32x4_div(w, wasm_f32x4_pmax(d2, sepFloor2)));
        sx = wasm_f32x4_sub(sx, wasm_f32x4_mul(dx, q));
        sy = wasm_f32x4_sub(sy, wasm_f32x4_mul(dy, q));
        sn = wasm_i32x4_sub(sn, push);
      }
    }
    if (coh) {
      const v128_t group = of_type(wasm_v128_and(in, wasm_f32x4_ge(d2, cohMin2)), cand16, cand32, at, cfgU[3], cfgU[4], wide);
      cx = wasm_f32x4_add(cx, wasm_v128_and(group, dx));
      cy = wasm_f32x4_add(cy, wasm_v128_and(group, dy));
      cn = wasm_i32x4_sub(cn, group);
      if (vel && wasm_v128_any_true(group)) {
        vxs = wasm_f32x4_add(vxs, wasm_v128_and(group, LOAD_LANES(vx, b0, b1, b2, b3)));
        vys = wasm_f32x4_add(vys, wasm_v128_and(group, LOAD_LANES(vy, b0, b1, b2, b3)));
      }
    }
    if (near) {
      /* Full slots take no one past the last of them: those lanes go at once. */
      v128_t nearer = of_type(in, cand16, cand32, at, cfgU[5], cfgU[6], wide);
      if (nn == nearK) nearer = wasm_v128_and(nearer, wasm_f32x4_le(d2, wasm_f32x4_mul(wasm_v128_load32_splat(nearD2 + nearK - 1u), more)));
      for (uint32_t m = wasm_i32x4_bitmask(nearer); m != 0; m &= m - 1u) {
        const uint32_t k = at + (uint32_t)__builtin_ctz(m);
        const uint32_t b = wide ? cand32[k] : cand16[k];
        const double bdx = (double)pos[b * 4u] - (double)pos[entityA * 4u];
        const double bdy = (double)pos[b * 4u + 1u] - (double)pos[entityA * 4u + 1u];
        /* Insertion into the entity's K slots, ascending by d² as stored (float32); a tie keeps the row's order. */
        const float d2s = (float)(bdx * bdx + bdy * bdy);
        uint32_t slot;
        if (nn < nearK) {
          slot = nn++;
        } else if (d2s < nearD2[nearK - 1u]) {
          slot = nearK - 1u;
        } else {
          continue;
        }
        while (slot > 0 && d2s < nearD2[slot - 1u]) {
          nearD2[slot] = nearD2[slot - 1u];
          nearId[slot] = nearId[slot - 1u];
          slot--;
        }
        nearD2[slot] = d2s;
        nearId[slot] = (int32_t)b;
      }
    }
  }
  if (wide) neighbor32[base] = published;
  else neighbor16[base] = (uint16_t)published;

  if (sep) {
    ((float *)(uintptr_t)table[AGG_SEP_X])[entityA] = (float)lane_sum(sx);
    ((float *)(uintptr_t)table[AGG_SEP_Y])[entityA] = (float)lane_sum(sy);
    ((uint16_t *)(uintptr_t)table[AGG_SEP_N])[entityA] = (uint16_t)lane_count(sn);
  }
  if (coh) {
    /* The centroid summed as offsets from the entity: small numbers, so float32 keeps their digits. */
    const uint32_t count = lane_count(cn);
    const double per = count ? 1.0 / (double)count : 0.0;
    ((float *)(uintptr_t)table[AGG_COH_X])[entityA] = count ? (float)((double)pos[entityA * 4u] + lane_sum(cx) * per) : 0.0f;
    ((float *)(uintptr_t)table[AGG_COH_Y])[entityA] = count ? (float)((double)pos[entityA * 4u + 1u] + lane_sum(cy) * per) : 0.0f;
    ((uint16_t *)(uintptr_t)table[AGG_COH_N])[entityA] = (uint16_t)count;
    if (vel) {
      ((float *)(uintptr_t)table[AGG_VEL_X])[entityA] = (float)(lane_sum(vxs) * per);
      ((float *)(uintptr_t)table[AGG_VEL_Y])[entityA] = (float)(lane_sum(vys) * per);
    }
  }
  if (near) ((uint16_t *)(uintptr_t)table[AGG_NEAR_N])[entityA] = (uint16_t)nn;
}

#define AGG_ROW(S, C, V, N)                                                                                            \
  publish_row_agg(entityA, maxNeighbors, pos, range, cand16, cand32, neighbor16, neighbor32, cfg, table, vx, vy, S, C, \
                  V, N, wide)

INLINE void publish_agg(uint32_t batchCount, uint32_t maxNeighbors, uint32_t posByte, uint32_t rangeByte,
                        uint32_t candByte, uint32_t neighborByte, uint32_t listByte, uint32_t aggByte, uint32_t vxByte,
                        uint32_t vyByte, int wide) {
  const float *pos = (const float *)(uintptr_t)posByte;
  const float *range = (const float *)(uintptr_t)rangeByte;
  const uint16_t *cand16 = (const uint16_t *)(uintptr_t)candByte;
  const uint32_t *cand32 = (const uint32_t *)(uintptr_t)candByte;
  uint16_t *neighbor16 = (uint16_t *)(uintptr_t)neighborByte;
  uint32_t *neighbor32 = (uint32_t *)(uintptr_t)neighborByte;
  const uint16_t *list16 = (const uint16_t *)(uintptr_t)listByte;
  const uint32_t *list32 = (const uint32_t *)(uintptr_t)listByte;
  const uint32_t *table = (const uint32_t *)(uintptr_t)aggByte;
  const uint8_t *classOf = (const uint8_t *)(uintptr_t)table[AGG_CLASS];
  const uint8_t *configs = (const uint8_t *)(uintptr_t)table[AGG_CONFIGS];
  const float *vx = (const float *)(uintptr_t)vxByte;
  const float *vy = (const float *)(uintptr_t)vyByte;
  /* Without the velocity columns in this memory (not bound yet, or not in it) the velocity is not averaged. */
  const uint32_t flagMask = vxByte && vyByte ? 0xffffffffu : ~AGG_F_VELOCITY;

  for (uint32_t n = 0; n < batchCount; n++) {
    uint32_t entityA = wide ? list32[n] : list16[n];
    uint32_t c = classOf[entityA];
    if (c == 0) {
      publish_row(entityA, maxNeighbors, pos, range, cand16, cand32, neighbor16, neighbor32, wide);
      continue;
    }
    const uint8_t *cfg = configs + c * AGG_CONFIG_BYTES;
    uint32_t flags = ((const uint32_t *)(cfg + 32u))[0] & flagMask;
    switch (flags) {
      case AGG_F_SEPARATION: AGG_ROW(1, 0, 0, 0); break;
      case AGG_F_COHESION: AGG_ROW(0, 1, 0, 0); break;
      case AGG_F_COHESION | AGG_F_VELOCITY: AGG_ROW(0, 1, 1, 0); break;
      case AGG_F_NEAREST: AGG_ROW(0, 0, 0, 1); break;
      case AGG_F_SEPARATION | AGG_F_COHESION: AGG_ROW(1, 1, 0, 0); break;
      case AGG_F_SEPARATION | AGG_F_COHESION | AGG_F_VELOCITY: AGG_ROW(1, 1, 1, 0); break;
      case AGG_F_SEPARATION | AGG_F_NEAREST: AGG_ROW(1, 0, 0, 1); break;
      case AGG_F_COHESION | AGG_F_NEAREST: AGG_ROW(0, 1, 0, 1); break;
      case AGG_F_COHESION | AGG_F_VELOCITY | AGG_F_NEAREST: AGG_ROW(0, 1, 1, 1); break;
      case AGG_F_SEPARATION | AGG_F_COHESION | AGG_F_NEAREST: AGG_ROW(1, 1, 0, 1); break;
      case AGG_F_SEPARATION | AGG_F_COHESION | AGG_F_VELOCITY | AGG_F_NEAREST: AGG_ROW(1, 1, 1, 1); break;
      default: publish_row(entityA, maxNeighbors, pos, range, cand16, cand32, neighbor16, neighbor32, wide); break;
    }
  }
}

__attribute__((export_name("publish_batch_agg")))
void publish_batch_agg(uint32_t batchCount, uint32_t maxNeighbors, uint32_t posByte, uint32_t rangeByte,
                       uint32_t candByte, uint32_t neighborByte, uint32_t listByte, uint32_t aggByte, uint32_t vxByte,
                       uint32_t vyByte) {
  publish_agg(batchCount, maxNeighbors, posByte, rangeByte, candByte, neighborByte, listByte, aggByte, vxByte, vyByte, 0);
}

__attribute__((export_name("publish_batch_agg_u32")))
void publish_batch_agg_u32(uint32_t batchCount, uint32_t maxNeighbors, uint32_t posByte, uint32_t rangeByte,
                           uint32_t candByte, uint32_t neighborByte, uint32_t listByte, uint32_t aggByte,
                           uint32_t vxByte, uint32_t vyByte) {
  publish_agg(batchCount, maxNeighbors, posByte, rangeByte, candByte, neighborByte, listByte, aggByte, vxByte, vyByte, 1);
}
