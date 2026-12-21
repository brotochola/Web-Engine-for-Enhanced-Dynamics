/* WS-10's combination (the owner, 2026-12-21), a test module: the shipped gather (wasm/spatialGather.c, included) with
   its range test in float32 (WS-10's `f32` won Boids' small cells) and four ids at a time in a crowded cell (WS-10's
   `reject4` won the dense ones), each path without a branch on a candidate's verdict.
   - A cell of fewer than DENSE_IDS ids: one id at a time; every visit marked (the mark-first order, as gather_batch_f32:
     in Boids' small cells an entity listed in several cells is met again, and its mark skips it), the id written at the
     row's count and the count moved by its verdict (in range, not the query, not marked yet). While the whole cell
     fits the row; a cell that may reach maxNeighbors takes the loop with the truncation.
   - A cell of DENSE_IDS ids or more, in a function apart (noinline, as the bullet tick's crowded_cell, E-611; inlined,
     the small cells' loop lost speed): four ids a step, their range tests in f32x4 (the range first, as E-329: most
     candidates of a crowded cell are out of range); a step with none in range goes on at once; else, while four more
     fit the row, the four lanes are taken without a branch (each lane's mark read and written back, or stamped when
     taken). The ids past the last block of four, and a step near maxNeighbors, take the scalar test and the truncation.
   Rows, their order, the truncation flags and the cells checked are those of the scalar float32 gather
   (gather_batch_f32): the same float32 verdict on every visit of a pair, in the walk's order. The per-entity setup stays
   in double, as shipped (the home cell, the search range, its radius in cells), so every variant walks and counts the
   same cells. Float32 and the shipped double test disagree only within 2^-20 (relative, on the squared range) of the
   range's edge (tests/node/spatialGatherCombo.test.js has the bound).
   Chrome replay (spatialGatherReplayKernel.mjs, this PC, Chrome 159): every list rebuilt +35.0 %, Boids' regime +22.8 %,
   Predator's frame +35.6 % against gather_batch; a form with reject4's edge band in double in the crowded cells was
   slower (+30.3 %, +23.5 %, +32.1 %).
     gather_batch_combo, gather_batch_combo_u32 */
#include <wasm_simd128.h>

#include "../spatialGather.c"

/* A cell of this many ids or more goes four at a time (the Chrome replay: 8 against 4, Boids +24 % against +14 %, the
   dense frames alike). */
#define DENSE_IDS 8u

/* The range test in float32, the scalar form of a lane's. */
INLINE int combo_in_range_f32(const float *pos, uint32_t b, float ax, float ay, float sr) {
  const float dx = pos[b * 4u] - ax;
  const float dy = pos[b * 4u + 1u] - ay;
  const float er = sr + pos[b * 4u + 2u];
  return dx * dx + dy * dy < er * er;
}

/* A candidate in range: its mark, then its place in the row (0) or the row's truncation (1). */
INLINE int combo_take(uint32_t *marker, uint32_t stampedA, uint32_t maxNeighbors, uint32_t b, void *row,
                      uint32_t *candCount, const int wide) {
  if (marker[b] == stampedA) return 0;
  marker[b] = stampedA;
  if (*candCount < maxNeighbors) {
    if (wide) ((uint32_t *)row)[(*candCount)++] = b;
    else ((uint16_t *)row)[(*candCount)++] = (uint16_t)b;
    return 0;
  }
  return 1;
}

/* A cell of `count` ids (four or more) from `ids`, for entity a: the row's count after it, bit 31 set when the row
   truncated. */
INLINE uint32_t combo_dense_cell(const float *pos, uint32_t *marker, uint32_t a, uint32_t stampedA,
                                 uint32_t maxNeighbors, float ax, float ay, float sr, const void *ids, uint32_t count,
                                 void *row, uint32_t candCount, const int wide) {
  const v128_t ax4 = wasm_f32x4_splat(ax);
  const v128_t ay4 = wasm_f32x4_splat(ay);
  const v128_t sr4 = wasm_f32x4_splat(sr);
#define ID(k) (wide ? ((const uint32_t *)ids)[k] : (uint32_t)((const uint16_t *)ids)[k])
  uint32_t j = 0;
  for (; j + 4 <= count; j += 4) {
    const uint32_t b0 = ID(j), b1 = ID(j + 1), b2 = ID(j + 2), b3 = ID(j + 3);
    const v128_t r0 = wasm_v128_load(pos + b0 * 4u);
    const v128_t r1 = wasm_v128_load(pos + b1 * 4u);
    const v128_t r2 = wasm_v128_load(pos + b2 * 4u);
    const v128_t r3 = wasm_v128_load(pos + b3 * 4u);
    const v128_t t0 = wasm_i32x4_shuffle(r0, r1, 0, 4, 1, 5); /* x0 x1 y0 y1 */
    const v128_t t1 = wasm_i32x4_shuffle(r2, r3, 0, 4, 1, 5); /* x2 x3 y2 y3 */
    const v128_t t2 = wasm_i32x4_shuffle(r0, r1, 2, 6, 3, 7); /* h0 h1 . . */
    const v128_t t3 = wasm_i32x4_shuffle(r2, r3, 2, 6, 3, 7); /* h2 h3 . . */
    const v128_t dx = wasm_f32x4_sub(wasm_i32x4_shuffle(t0, t1, 0, 1, 4, 5), ax4);
    const v128_t dy = wasm_f32x4_sub(wasm_i32x4_shuffle(t0, t1, 2, 3, 6, 7), ay4);
    const v128_t er = wasm_f32x4_add(sr4, wasm_i32x4_shuffle(t2, t3, 0, 1, 4, 5));
    const v128_t d2 = wasm_f32x4_add(wasm_f32x4_mul(dx, dx), wasm_f32x4_mul(dy, dy));
    const v128_t e2 = wasm_f32x4_mul(er, er);
    const uint32_t kept = (uint32_t)wasm_i32x4_bitmask(wasm_f32x4_lt(d2, e2));
    if (kept == 0) continue; /* the common case: all four out of range */
    if (candCount + 4u <= maxNeighbors) {
      /* Room for all four: each lane taken when in range, not the query and not marked yet; its id written at the
         count either way, its mark written back or stamped. In lane order, so a lane sees the marks before it. */
#define LANE(bit, b) { \
        const uint32_t m = marker[b]; \
        const uint32_t t = ((kept >> (bit)) & 1u) & (uint32_t)((b) != a) & (uint32_t)(m != stampedA); \
        marker[b] = t ? stampedA : m; \
        if (wide) ((uint32_t *)row)[candCount] = (b); \
        else ((uint16_t *)row)[candCount] = (uint16_t)(b); \
        candCount += t; }
      LANE(0, b0) LANE(1, b1) LANE(2, b2) LANE(3, b3)
#undef LANE
      continue;
    }
    /* Near maxNeighbors: lane by lane, with the truncation. The query itself is no candidate. */
    if (kept & 1u && b0 != a && combo_take(marker, stampedA, maxNeighbors, b0, row, &candCount, wide)) return candCount | 0x80000000u;
    if (kept & 2u && b1 != a && combo_take(marker, stampedA, maxNeighbors, b1, row, &candCount, wide)) return candCount | 0x80000000u;
    if (kept & 4u && b2 != a && combo_take(marker, stampedA, maxNeighbors, b2, row, &candCount, wide)) return candCount | 0x80000000u;
    if (kept & 8u && b3 != a && combo_take(marker, stampedA, maxNeighbors, b3, row, &candCount, wide)) return candCount | 0x80000000u;
  }
  for (; j < count; j++) {
    const uint32_t b = ID(j);
    if (b == a) continue;
    if (!combo_in_range_f32(pos, b, ax, ay, sr)) continue;
    if (combo_take(marker, stampedA, maxNeighbors, b, row, &candCount, wide)) return candCount | 0x80000000u;
  }
#undef ID
  return candCount;
}

#define DENSE_ARGS const float *pos, uint32_t *marker, uint32_t a, uint32_t stampedA, uint32_t maxNeighbors, float ax, \
    float ay, float sr
#define DENSE_PASS pos, marker, a, stampedA, maxNeighbors, ax, ay, sr
static __attribute__((noinline)) uint32_t dense16(DENSE_ARGS, const uint16_t *ids, uint32_t count, uint16_t *row,
                                                   uint32_t candCount) {
  return combo_dense_cell(DENSE_PASS, ids, count, row, candCount, 0);
}
static __attribute__((noinline)) uint32_t dense32(DENSE_ARGS, const uint32_t *ids, uint32_t count, uint32_t *row,
                                                   uint32_t candCount) {
  return combo_dense_cell(DENSE_PASS, ids, count, row, candCount, 1);
}

/* gather (spatialGather.c) with the float32 range test: a small cell's ids one at a time, a crowded cell's through
   combo_dense_cell. */
INLINE uint32_t gather_combo(
    uint32_t batchCount, uint32_t listByte, uint32_t posByte, uint32_t rangeByte, uint32_t candByte,
    uint32_t maxNeighbors, uint32_t gridByte, uint32_t cellByteSize, uint32_t cellIdStride, uint32_t cellHeaderIds,
    int32_t gridWidth, int32_t gridHeight, double invCellSize, double skinFrac, int32_t maxCellRadius,
    uint32_t patternByte, uint32_t patternIndexByte, uint32_t markerByte, uint32_t stampFrame, uint32_t truncatedByte,
    const int wide) {
  const uint16_t *list16 = (const uint16_t *)(uintptr_t)listByte;
  const uint32_t *list32 = (const uint32_t *)(uintptr_t)listByte;
  const float *pos = (const float *)(uintptr_t)posByte;
  const float *range = (const float *)(uintptr_t)rangeByte;
  uint16_t *cand16 = (uint16_t *)(uintptr_t)candByte;
  uint32_t *cand32 = (uint32_t *)(uintptr_t)candByte;
  const uint8_t *gridCounts = (const uint8_t *)(uintptr_t)gridByte;
  const uint16_t *grid16 = (const uint16_t *)(uintptr_t)gridByte;
  const uint32_t *grid32 = (const uint32_t *)(uintptr_t)gridByte;
  const int32_t *pattern = (const int32_t *)(uintptr_t)patternByte;
  const int32_t *patternIndex = (const int32_t *)(uintptr_t)patternIndexByte;
  uint32_t *marker = (uint32_t *)(uintptr_t)markerByte;
  uint8_t *truncatedOf = (uint8_t *)(uintptr_t)truncatedByte;
  const uint32_t stride = 1u + maxNeighbors;
  const int32_t maxRow = gridHeight - 1;
  const int32_t maxCol = gridWidth - 1;
  const uint32_t frameBits = (stampFrame & 0xfffu) << 20;
  uint32_t cellsChecked = 0;

  for (uint32_t n = 0; n < batchCount; n++) {
    const uint32_t entityA = wide ? list32[n] : list16[n];
    const double myX = pos[entityA * 4u];
    const double myY = pos[entityA * 4u + 1u];
    const double myVisualRange = range[entityA];
    const int32_t homeRow = clamp_index(myY * invCellSize, maxRow);
    const int32_t homeCol = clamp_index(myX * invCellSize, maxCol);
    const double skin = myVisualRange * skinFrac;
    const double searchRange = myVisualRange + 2.0 * skin;
    int32_t cellRadius = trunc_cells(searchRange * invCellSize) + 1;
    if (cellRadius > maxCellRadius) cellRadius = maxCellRadius;
    const uint32_t stampedA = frameBits | (entityA & 0xfffffu);
    const uint32_t candBase = entityA * stride;
    const int32_t first = patternIndex[cellRadius * 2];
    const int32_t pairs = patternIndex[cellRadius * 2 + 1];
    /* The float32 test's inputs: the positions are float already, the search range is rounded once. */
    const float ax = pos[entityA * 4u];
    const float ay = pos[entityA * 4u + 1u];
    const float sr = (float)searchRange;
    uint32_t candCount = 0;
    uint8_t truncated = 0;

    for (int32_t p = 0; p < pairs; p++) {
      const int32_t row = homeRow + pattern[(first + p) * 2];
      const int32_t col = homeCol + pattern[(first + p) * 2 + 1];
      if (row < 0 || row >= gridHeight || col < 0 || col >= gridWidth) continue;
      const uint32_t cell = (uint32_t)(row * gridWidth + col);
      const uint32_t count = gridCounts[cell * cellByteSize];
      if (count == 0) continue;
      cellsChecked++;
      const uint32_t at = cell * cellIdStride + cellHeaderIds;
      if (count >= DENSE_IDS) {
        const uint32_t r = wide ? dense32(pos, marker, entityA, stampedA, maxNeighbors, ax, ay, sr, grid32 + at, count,
                                          cand32 + candBase + 1u, candCount)
                                 : dense16(pos, marker, entityA, stampedA, maxNeighbors, ax, ay, sr, grid16 + at, count,
                                          cand16 + candBase + 1u, candCount);
        candCount = r & 0x7fffffffu;
        if (r >> 31) {
          truncated = 1;
          break;
        }
        continue;
      }
      if (candCount + count <= maxNeighbors) {
        /* The whole cell fits the row: every visit marked, each id written at the count, the count moved by its
           verdict. */
        for (uint32_t j = 0; j < count; j++) {
          const uint32_t b = wide ? grid32[at + j] : grid16[at + j];
          const float dx = pos[b * 4u] - ax;
          const float dy = pos[b * 4u + 1u] - ay;
          const float er = sr + pos[b * 4u + 2u];
          const uint32_t t =
              (uint32_t)(dx * dx + dy * dy < er * er) & (uint32_t)(b != entityA) & (uint32_t)(marker[b] != stampedA);
          marker[b] = stampedA;
          if (wide) cand32[candBase + 1u + candCount] = b;
          else cand16[candBase + 1u + candCount] = (uint16_t)b;
          candCount += t;
        }
        continue;
      }
      /* Near maxNeighbors: marked first, then the test, then the row or its truncation. */
      for (uint32_t j = 0; j < count; j++) {
        const uint32_t entityB = wide ? grid32[at + j] : grid16[at + j];
        if (entityA == entityB) continue;
        if (marker[entityB] == stampedA) continue;
        marker[entityB] = stampedA;
        if (!combo_in_range_f32(pos, entityB, ax, ay, sr)) continue;
        if (candCount < maxNeighbors) {
          if (wide) cand32[candBase + 1u + candCount] = entityB;
          else cand16[candBase + 1u + candCount] = (uint16_t)entityB;
          candCount++;
        } else {
          truncated = 1;
          break;
        }
      }
      if (truncated) break;
    }
    if (wide) cand32[candBase] = candCount;
    else cand16[candBase] = (uint16_t)candCount;
    truncatedOf[entityA] = truncated;
  }
  return cellsChecked;
}

__attribute__((export_name("gather_batch_combo")))
uint32_t gather_batch_combo(GATHER_ARGS) {
  return gather_combo(GATHER_PASS, 0);
}

__attribute__((export_name("gather_batch_combo_u32")))
uint32_t gather_batch_combo_u32(GATHER_ARGS) {
  return gather_combo(GATHER_PASS, 1);
}
