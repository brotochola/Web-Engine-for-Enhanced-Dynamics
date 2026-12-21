/* Candidate gather for a batch of entities (E-76 W5, a candidate kernel): the cell walk of
   SpatialWorker.findNeighborsForOwnedEntities in the same cell order (the worker's circle patterns, copied into the
   memory by JS), its per-entity setup in double as JS has it (the home cell, the search range, its radius in cells), so
   the same cells are walked and counted. The per-candidate range test is float32 (WS-10c, the owner's call: speed
   over the last bit): the search range rounded to float once per entity, dx and dy from the float32 positions, the
   effective range (that search range plus the candidate's half extent), dx * dx + dy * dy < er * er, all in float, one
   candidate at a time in a small cell and four at a time in a crowded one (dense_cell), the same verdict on every
   visit of a pair. It disagrees with JS's double test only within 2^-20 (relative, on the squared range) of the
   range's edge: such a pair may be kept or left out (tests/node/spatialGatherRangeBand.test.js has the bound; the
   double gather it replaced is wasm/test/spatialGatherDouble.c). Chrome replay of a frame
   (tests/bench/spatialGatherReplayKernel.mjs, this PC and the ASUS): every list rebuilt +36.8 / +43.3 %, Boids'
   regime +24.1 / +31.2 %, Predator's frame +37.6 / +34.6 %.
   Pointers are byte offsets into the imported shared memory. Returns the number of non-empty cells
   visited (cellsCheckedThisFrame). Entity ids are 16-bit, or 32-bit through the _u32 exports for a scene past
   65 535 entities (W8b): the lists, the candidate rows and the grid cells' ids hold ids of that width. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

/* JS `(v | 0)` then clamped to [0, max]: truncation toward zero, and 0 for NaN or a negative v.
   (JS wraps a v past 2^31; positions and radii here are far below it.) */
static inline int32_t clamp_index(double v, int32_t max) {
  if (!(v >= 0.0)) return 0;
  if (v >= (double)max) return max;
  return (int32_t)v;
}

/* JS `(v | 0)` for the non-negative values a search radius in cells takes; NaN gives 0. */
static inline int32_t trunc_cells(double v) {
  if (!(v >= 0.0)) return 0;
  if (v >= 2147483647.0) return 2147483647;
  return (int32_t)v;
}

/* Reorders a rebuild list by home cell, stably, so the entities that walk the same cells run one
   after another and find those cells' ids and positions still in cache. What the gather and the
   publish store for an entity does not depend on the order. Two LSD radix passes on the 16-bit cell
   index (the cell gather_batch computes); a grid of more than 65 536 cells keeps its order.
   scratch: u32 histogram[256], then u16 keys and keys2 of batchCount each, then list2 of batchCount ids.
   Returns 1 when it reordered. */
INLINE uint32_t order_by_cell(uint32_t batchCount, uint32_t listByte, uint32_t posByte, double invCellSize,
                              int32_t gridWidth, int32_t gridHeight, uint32_t scratchByte, int wide) {
  if (batchCount < 2 || (uint64_t)(uint32_t)gridWidth * (uint64_t)(uint32_t)gridHeight > 65536u) return 0;
  uint16_t *list16 = (uint16_t *)(uintptr_t)listByte;
  uint32_t *list32 = (uint32_t *)(uintptr_t)listByte;
  const float *pos = (const float *)(uintptr_t)posByte;
  uint32_t *hist = (uint32_t *)(uintptr_t)scratchByte;
  uint16_t *keys = (uint16_t *)(uintptr_t)(scratchByte + 1024u);
  uint16_t *keys2 = keys + batchCount;
  uint16_t *list2_16 = keys2 + batchCount;
  uint32_t *list2_32 = (uint32_t *)(void *)(keys2 + batchCount);
  const int32_t maxRow = gridHeight - 1;
  const int32_t maxCol = gridWidth - 1;
  for (uint32_t n = 0; n < batchCount; n++) {
    const uint32_t e = wide ? list32[n] : list16[n];
    const int32_t row = clamp_index((double)pos[e * 4u + 1u] * invCellSize, maxRow);
    const int32_t col = clamp_index((double)pos[e * 4u] * invCellSize, maxCol);
    keys[n] = (uint16_t)(row * gridWidth + col);
  }
  for (uint32_t b = 0; b < 256u; b++) hist[b] = 0;
  for (uint32_t n = 0; n < batchCount; n++) hist[keys[n] & 255u]++;
  uint32_t sum = 0;
  for (uint32_t b = 0; b < 256u; b++) {
    const uint32_t c = hist[b];
    hist[b] = sum;
    sum += c;
  }
  for (uint32_t n = 0; n < batchCount; n++) {
    const uint32_t d = hist[keys[n] & 255u]++;
    if (wide) list2_32[d] = list32[n];
    else list2_16[d] = list16[n];
    keys2[d] = keys[n];
  }
  for (uint32_t b = 0; b < 256u; b++) hist[b] = 0;
  for (uint32_t n = 0; n < batchCount; n++) hist[keys2[n] >> 8]++;
  sum = 0;
  for (uint32_t b = 0; b < 256u; b++) {
    const uint32_t c = hist[b];
    hist[b] = sum;
    sum += c;
  }
  for (uint32_t n = 0; n < batchCount; n++) {
    const uint32_t d = hist[keys2[n] >> 8]++;
    if (wide) list32[d] = list2_32[n];
    else list16[d] = list2_16[n];
  }
  return 1;
}

__attribute__((export_name("order_batch_by_cell")))
uint32_t order_batch_by_cell(uint32_t batchCount, uint32_t listByte, uint32_t posByte, double invCellSize,
                             int32_t gridWidth, int32_t gridHeight, uint32_t scratchByte) {
  return order_by_cell(batchCount, listByte, posByte, invCellSize, gridWidth, gridHeight, scratchByte, 0);
}

__attribute__((export_name("order_batch_by_cell_u32")))
uint32_t order_batch_by_cell_u32(uint32_t batchCount, uint32_t listByte, uint32_t posByte, double invCellSize,
                                 int32_t gridWidth, int32_t gridHeight, uint32_t scratchByte) {
  return order_by_cell(batchCount, listByte, posByte, invCellSize, gridWidth, gridHeight, scratchByte, 1);
}

/* A cell of this many ids or more goes four ids at a time (WS-10c, the Chrome replay: 8 against 4, Boids' small cells
   +24 % against +14 %, the dense frames alike). */
#define DENSE_IDS 8u

/* The range test in float32 (WS-10c): a lane's, one candidate at a time. */
INLINE int in_range_f32(const float *pos, uint32_t b, float ax, float ay, float sr) {
  const float dx = pos[b * 4u] - ax;
  const float dy = pos[b * 4u + 1u] - ay;
  const float er = sr + pos[b * 4u + 2u];
  return dx * dx + dy * dy < er * er;
}

/* A candidate in range: its mark, then its place in the row (0) or the row's truncation (1). */
INLINE int take(uint32_t *marker, uint32_t stampedA, uint32_t maxNeighbors, uint32_t b, void *row, uint32_t *candCount,
                const int wide) {
  if (marker[b] == stampedA) return 0;
  marker[b] = stampedA;
  if (*candCount < maxNeighbors) {
    if (wide) ((uint32_t *)row)[(*candCount)++] = b;
    else ((uint16_t *)row)[(*candCount)++] = (uint16_t)b;
    return 0;
  }
  return 1;
}

/* A crowded cell: `count` ids (four or more) from `ids`, for entity a. Returns the row's count after it, bit 31 set
   when the row truncated. Four ids a step: each one's x, y and half extent from one v128 load of its pose row, a 4 x 4
   transpose, the range test in f32x4 (the range first, as E-329: most candidates of a crowded cell are out of range).
   A step with none in range goes on at once; else, while four more fit the row, the four lanes are taken without a
   branch on their verdicts (a branch per lane cost a third of the kernel's time): each lane's mark read and written
   back, or stamped when it is taken (in range, not the query, not marked yet), its id written at the row's count and
   the count moved by the verdict, in lane order, so a lane sees the marks before it. A step near maxNeighbors, and the
   ids past the last block of four, take the scalar test and the truncation. */
INLINE uint32_t dense_cell(const float *pos, uint32_t *marker, uint32_t a, uint32_t stampedA, uint32_t maxNeighbors,
                           float ax, float ay, float sr, const void *ids, uint32_t count, void *row, uint32_t candCount,
                           const int wide) {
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
    const uint32_t kept = (uint32_t)wasm_i32x4_bitmask(wasm_f32x4_lt(d2, wasm_f32x4_mul(er, er)));
    if (kept == 0) continue; /* the common case: all four out of range */
    if (candCount + 4u <= maxNeighbors) {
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
    if (kept & 1u && b0 != a && take(marker, stampedA, maxNeighbors, b0, row, &candCount, wide)) return candCount | 0x80000000u;
    if (kept & 2u && b1 != a && take(marker, stampedA, maxNeighbors, b1, row, &candCount, wide)) return candCount | 0x80000000u;
    if (kept & 4u && b2 != a && take(marker, stampedA, maxNeighbors, b2, row, &candCount, wide)) return candCount | 0x80000000u;
    if (kept & 8u && b3 != a && take(marker, stampedA, maxNeighbors, b3, row, &candCount, wide)) return candCount | 0x80000000u;
  }
  for (; j < count; j++) {
    const uint32_t b = ID(j);
    if (b == a) continue;
    if (!in_range_f32(pos, b, ax, ay, sr)) continue;
    if (take(marker, stampedA, maxNeighbors, b, row, &candCount, wide)) return candCount | 0x80000000u;
  }
#undef ID
  return candCount;
}

/* The crowded cells in functions apart (as the bullet tick's crowded_cell, E-611): inlined, the small cells' loop lost
   speed. */
#define DENSE_ARGS const float *pos, uint32_t *marker, uint32_t a, uint32_t stampedA, uint32_t maxNeighbors, float ax, \
    float ay, float sr
#define DENSE_PASS pos, marker, a, stampedA, maxNeighbors, ax, ay, sr
static __attribute__((noinline)) uint32_t dense_cell16(DENSE_ARGS, const uint16_t *ids, uint32_t count, uint16_t *row,
                                                        uint32_t candCount) {
  return dense_cell(DENSE_PASS, ids, count, row, candCount, 0);
}
static __attribute__((noinline)) uint32_t dense_cell32(DENSE_ARGS, const uint32_t *ids, uint32_t count, uint32_t *row,
                                                        uint32_t candCount) {
  return dense_cell(DENSE_PASS, ids, count, row, candCount, 1);
}

INLINE uint32_t gather(
    uint32_t batchCount,
    uint32_t listByte,          /* entity ids to rebuild */
    uint32_t posByte,           /* f32 [x, y, halfExtent, pad] per entity */
    uint32_t rangeByte,         /* f32 visual range per entity */
    uint32_t candByte,          /* rows of 1 + maxNeighbors ids: count, then candidates */
    uint32_t maxNeighbors,
    uint32_t gridByte,          /* the grid cells: u8 count at each cell's first byte, ids after */
    uint32_t cellByteSize,
    uint32_t cellIdStride,      /* id slots per cell */
    uint32_t cellHeaderIds,     /* id slots before a cell's first id */
    int32_t gridWidth,
    int32_t gridHeight,
    double invCellSize,
    double skinFrac,
    int32_t maxCellRadius,
    uint32_t patternByte,       /* i32 [dr, dc] pairs, every radius in turn */
    uint32_t patternIndexByte,  /* i32 [first pair, pair count] per radius 0..maxCellRadius */
    uint32_t markerByte,        /* i32 per entity: this worker's dedup stamps */
    uint32_t stampFrame,
    uint32_t truncatedByte,     /* u8 per entity: 1 when the row hit maxNeighbors */
    int wide) {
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
  /* packSpatialPairStamp: 12 frame bits over 20 id bits (entityIdWidth.js SPATIAL_STAMP_*), every id to 2^20 - 1. */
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
        const uint32_t r = wide ? dense_cell32(pos, marker, entityA, stampedA, maxNeighbors, ax, ay, sr, grid32 + at,
                                               count, cand32 + candBase + 1u, candCount)
                                : dense_cell16(pos, marker, entityA, stampedA, maxNeighbors, ax, ay, sr, grid16 + at,
                                               count, cand16 + candBase + 1u, candCount);
        candCount = r & 0x7fffffffu;
        if (r >> 31) {
          truncated = 1;
          break;
        }
        continue;
      }
      if (candCount + count <= maxNeighbors) {
        /* A small cell that fits the row: every visit marked (in Boids' small cells an entity listed in several cells
           is met again, and its mark skips it), each id written at the row's count and the count moved by its verdict
           (in range, not the query, not marked yet), without a branch on it. */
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
      /* A small cell that may reach maxNeighbors: marked first, then the test, then the row or its truncation. */
      for (uint32_t j = 0; j < count; j++) {
        const uint32_t entityB = wide ? grid32[at + j] : grid16[at + j];
        if (entityA == entityB) continue;
        if (marker[entityB] == stampedA) continue;
        marker[entityB] = stampedA;
        if (!in_range_f32(pos, entityB, ax, ay, sr)) continue;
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

#define GATHER_ARGS uint32_t batchCount, uint32_t listByte, uint32_t posByte, uint32_t rangeByte, uint32_t candByte, \
    uint32_t maxNeighbors, uint32_t gridByte, uint32_t cellByteSize, uint32_t cellIdStride, uint32_t cellHeaderIds, \
    int32_t gridWidth, int32_t gridHeight, double invCellSize, double skinFrac, int32_t maxCellRadius, \
    uint32_t patternByte, uint32_t patternIndexByte, uint32_t markerByte, uint32_t stampFrame, uint32_t truncatedByte
#define GATHER_PASS batchCount, listByte, posByte, rangeByte, candByte, maxNeighbors, gridByte, cellByteSize, \
    cellIdStride, cellHeaderIds, gridWidth, gridHeight, invCellSize, skinFrac, maxCellRadius, patternByte, \
    patternIndexByte, markerByte, stampFrame, truncatedByte

__attribute__((export_name("gather_batch")))
uint32_t gather_batch(GATHER_ARGS) {
  return gather(GATHER_PASS, 0);
}

__attribute__((export_name("gather_batch_u32")))
uint32_t gather_batch_u32(GATHER_ARGS) {
  return gather(GATHER_PASS, 1);
}
