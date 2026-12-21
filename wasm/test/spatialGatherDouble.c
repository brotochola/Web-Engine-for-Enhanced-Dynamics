/* The neighbour gather as it shipped until WS-10c (2026-12-21), a test module: its per-candidate range test in double,
   as JS does it (the float32 inputs widened, every operation in double), the range test before the dedup mark (E-329).
   The reference the shipped float32 gather (wasm/spatialGather.c) is held to: the same rows except a pair within 2^-20
   (relative, on the squared range) of its range's edge (tests/node/spatialGatherRangeBand.test.js,
   tests/bench/spatialGatherTolerance.mjs), and the "before" side of the gather's benches. Same arguments and memory
   contract as gather_batch; this module also exports the shipped gather_batch and order_batch_by_cell (included).
     gather_batch_double, gather_batch_double_u32 */
#include "../spatialGather.c"

INLINE uint32_t gather_double(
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
    uint32_t markerByte,        /* i32 per entity: this worker's dedup stamps (only Bs in range are stamped) */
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
      for (uint32_t j = 0; j < count; j++) {
        const uint32_t entityB = wide ? grid32[at + j] : grid16[at + j];
        if (entityA == entityB) continue;
        /* E-329: the range test first, the dedup mark only for a B in range. A B out of range fails the same test in
           every cell it is listed in (the same doubles), so leaving it unmarked keeps it out of the row as the mark
           did, and the rows, their order and the truncation stay the same; about 3 visits in 4 are such rejects. */
        const double dx = (double)pos[entityB * 4u] - myX;
        const double dy = (double)pos[entityB * 4u + 1u] - myY;
        const double effectiveRange = searchRange + (double)pos[entityB * 4u + 2u];
        if (!(dx * dx + dy * dy < effectiveRange * effectiveRange)) continue;
        if (marker[entityB] == stampedA) continue;
        marker[entityB] = stampedA;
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

__attribute__((export_name("gather_batch_double")))
uint32_t gather_batch_double(GATHER_ARGS) {
  return gather_double(GATHER_PASS, 0);
}

__attribute__((export_name("gather_batch_double_u32")))
uint32_t gather_batch_double_u32(GATHER_ARGS) {
  return gather_double(GATHER_PASS, 1);
}
