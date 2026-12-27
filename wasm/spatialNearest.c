/* E-724: the nearest of a type (`nearest` in static neighborAggregates) for the entities whose neighbour list cannot tell it: cut
   at maxNeighbors, or ended at the separation's radius (`list: false`). src/workers/nearestSearch.js calls it after the publish.

   nearest_mark says where somebody of the type is: a byte a cell of the grid, stamped with this search's number. nearest_batch
   then walks the cells round each entity that looks, ring by ring, through the marked ones alone, and ends at the ring that can
   hold nobody nearer than the last of its row. An entity with no marked cell in reach ends at once: in a war, most of an army.

   At the front a look went through 1 600 ids to meet 110 enemies, and its neighbours in the crowd went through the same ones. So
   the first to come to a cell copies those of the type in it, their places beside their ids, and the others read the copy.

   Pointers are byte offsets into the imported shared memory; ids are 16-bit, or 32-bit through nearest_batch_u32. Whoever is in
   several cells is met several times and named once. The distances are doubles, as the neighbour list's test, and stored as
   float32. tests/node/nearestSearch.test.js holds the rows to looking at everybody. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

/* Over a float32's rounding: whoever is within a range is within its square times this. */
#define ROUNDING (1.0 + 1e-6)

/* On a marked cell's stamp (1 to 127): those of the type in it are copied. */
#define COPIED 0x80u

/* Four of a cell's copy. After its last one, places at infinity. */
typedef struct {
  float x[4];
  float y[4];
  float half[4];
  uint32_t id[4];
} Four;

/* Where a cell's copy is. */
typedef struct {
  uint32_t first;
  uint32_t fours;
} Copy;

/* JS `(v | 0)` then clamped to [0, max]: truncation toward zero, and 0 for NaN or a negative v. */
static inline int32_t clamp_index(double v, int32_t max) {
  if (!(v >= 0.0)) return 0;
  if (v >= (double)max) return max;
  return (int32_t)v;
}

/* Four coordinates to their rows or columns, as clamp_index of each: in doubles, as the grid's cells are. */
INLINE v128_t cells_of(v128_t v, v128_t inverse, v128_t max) {
  const v128_t low = wasm_i32x4_trunc_sat_f64x2_zero(wasm_f64x2_mul(wasm_f64x2_promote_low_f32x4(v), inverse));
  const v128_t high = wasm_i32x4_trunc_sat_f64x2_zero(
      wasm_f64x2_mul(wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(v, v, 2, 3, 2, 3)), inverse));
  const v128_t cell = wasm_i32x4_shuffle(low, high, 0, 1, 4, 5);
  return wasm_i32x4_max(wasm_i32x4_min(cell, max), wasm_i32x4_const_splat(0));
}

/* Stamps the cell of each entity in [first, end), the living and the dead; with stamp 1, on a map wiped of the 127 before it.
   Returns the longest half extent among them (px). */
__attribute__((export_name("nearest_mark")))
float nearest_mark(uint32_t first, uint32_t end, uint32_t posByte, double invCellSize, int32_t gridWidth, int32_t gridHeight,
                   uint32_t seenByte, uint32_t stamp) {
  const float *pos = (const float *)(uintptr_t)posByte;
  uint8_t *seen = (uint8_t *)(uintptr_t)seenByte;
  if (stamp == 1u) {
    for (int32_t cell = 0; cell < gridWidth * gridHeight; cell++) seen[cell] = 0;
  }
  const v128_t inverse = wasm_f64x2_splat(invCellSize);
  const v128_t maxColumn = wasm_i32x4_splat(gridWidth - 1);
  const v128_t maxRow = wasm_i32x4_splat(gridHeight - 1);
  const v128_t width = wasm_i32x4_splat(gridWidth);
  v128_t longest = wasm_f32x4_const_splat(0.0f);
  uint32_t e = first;
  for (; e + 4u <= end; e += 4u) {
    const v128_t p0 = wasm_v128_load(pos + e * 4u);
    const v128_t p1 = wasm_v128_load(pos + e * 4u + 4u);
    const v128_t p2 = wasm_v128_load(pos + e * 4u + 8u);
    const v128_t p3 = wasm_v128_load(pos + e * 4u + 12u);
    const v128_t xy01 = wasm_i32x4_shuffle(p0, p1, 0, 4, 1, 5);
    const v128_t xy23 = wasm_i32x4_shuffle(p2, p3, 0, 4, 1, 5);
    const v128_t half = wasm_i32x4_shuffle(wasm_i32x4_shuffle(p0, p1, 2, 6, 3, 7), wasm_i32x4_shuffle(p2, p3, 2, 6, 3, 7), 0, 1, 4, 5);
    const v128_t column = cells_of(wasm_i32x4_shuffle(xy01, xy23, 0, 1, 4, 5), inverse, maxColumn);
    const v128_t row = cells_of(wasm_i32x4_shuffle(xy01, xy23, 2, 3, 6, 7), inverse, maxRow);
    const v128_t at = wasm_i32x4_add(wasm_i32x4_mul(row, width), column);
    seen[wasm_i32x4_extract_lane(at, 0)] = (uint8_t)stamp;
    seen[wasm_i32x4_extract_lane(at, 1)] = (uint8_t)stamp;
    seen[wasm_i32x4_extract_lane(at, 2)] = (uint8_t)stamp;
    seen[wasm_i32x4_extract_lane(at, 3)] = (uint8_t)stamp;
    longest = wasm_f32x4_pmax(longest, half);
  }
  longest = wasm_f32x4_pmax(longest, wasm_i32x4_shuffle(longest, longest, 2, 3, 2, 3));
  longest = wasm_f32x4_pmax(longest, wasm_i32x4_shuffle(longest, longest, 1, 1, 1, 1));
  float most = wasm_f32x4_extract_lane(longest, 0);
  for (; e < end; e++) {
    const int32_t column = clamp_index((double)pos[e * 4u] * invCellSize, gridWidth - 1);
    const int32_t row = clamp_index((double)pos[e * 4u + 1u] * invCellSize, gridHeight - 1);
    seen[row * gridWidth + column] = (uint8_t)stamp;
    if (pos[e * 4u + 2u] > most) most = pos[e * 4u + 2u];
  }
  return most;
}

/* Bit k: whether the k-th id from `at` is of the type, in [lo, lo + span). Eight 16-bit ids, or four 32-bit ones. */
INLINE uint32_t of_type(const uint16_t *grid16, const uint32_t *grid32, uint32_t at, v128_t lo, v128_t span, const int wide) {
  if (wide) return wasm_i32x4_bitmask(wasm_u32x4_lt(wasm_i32x4_sub(wasm_v128_load(grid32 + at), lo), span));
  return wasm_i16x8_bitmask(wasm_u16x8_lt(wasm_i16x8_sub(wasm_v128_load(grid16 + at), lo), span));
}

/* Copies those of the type in one cell to `out`. Returns how many fours. */
INLINE uint32_t copy_cell(const uint16_t *grid16, const uint32_t *grid32, uint32_t at, uint32_t living, v128_t los, v128_t spans,
                          const float *pos, Four *out, const int wide) {
  const uint32_t step = wide ? 4u : 8u;
  uint32_t n = 0;
  for (uint32_t j = 0; j < living; j += step) {
    uint32_t bits = of_type(grid16, grid32, at + j, los, spans, wide);
    /* What follows a cell's last id is not its. */
    if (living - j < step) bits &= (1u << (living - j)) - 1u;
    for (; bits != 0; bits &= bits - 1u) {
      const uint32_t q = at + j + (uint32_t)__builtin_ctz(bits);
      const uint32_t id = wide ? grid32[q] : grid16[q];
      Four *four = out + (n >> 2);
      const uint32_t lane = n++ & 3u;
      if (lane == 0) wasm_v128_store(four->x, wasm_f32x4_const_splat(__builtin_inff()));
      four->x[lane] = pos[id * 4u];
      four->y[lane] = pos[id * 4u + 1u];
      four->half[lane] = pos[id * 4u + 2u];
      four->id[lane] = id;
    }
  }
  return (n + 3u) >> 2;
}

/* Returns how many fours are copied by now: the next batch that wants the same type goes on from there (`used`). */
INLINE uint32_t nearest(uint32_t due, uint32_t listByte, uint32_t posByte, uint32_t rangeByte, uint32_t gridByte, uint32_t cellByteSize,
                        uint32_t cellIdStride, uint32_t cellHeaderIds, int32_t gridWidth, int32_t gridHeight, double cellSize,
                        double invCellSize, uint32_t lo, uint32_t span, double mostHalf, uint32_t seenByte, uint32_t stamp,
                        uint32_t count, uint32_t slots, uint32_t indexByte, uint32_t distanceByte, uint32_t countByte,
                        uint32_t copyByte, uint32_t fourByte, uint32_t mostFours, uint32_t used, const int wide) {
  const uint16_t *list16 = (const uint16_t *)(uintptr_t)listByte;
  const uint32_t *list32 = (const uint32_t *)(uintptr_t)listByte;
  const float *pos = (const float *)(uintptr_t)posByte;
  const float *range = (const float *)(uintptr_t)rangeByte;
  const uint8_t *cells = (const uint8_t *)(uintptr_t)gridByte;
  const uint16_t *grid16 = (const uint16_t *)(uintptr_t)gridByte;
  const uint32_t *grid32 = (const uint32_t *)(uintptr_t)gridByte;
  uint8_t *seen = (uint8_t *)(uintptr_t)seenByte;
  Copy *copies = (Copy *)(uintptr_t)copyByte;
  Four *fours = (Four *)(uintptr_t)fourByte;
  uint16_t *countOf = (uint16_t *)(uintptr_t)countByte;
  /* 16-bit ids end before 65 535, so a span cut there still holds them all. */
  const v128_t los = wide ? wasm_u32x4_splat(lo) : wasm_u16x8_splat((uint16_t)lo);
  const v128_t spans = wide ? wasm_u32x4_splat(span) : wasm_u16x8_splat((uint16_t)(span > 65535u ? 65535u : span));
  /* Rings past the world's sides hold nobody. */
  const int32_t mostRings = gridWidth > gridHeight ? gridWidth : gridHeight;
  const v128_t stamps = wasm_u8x16_splat((uint8_t)stamp);
  const v128_t notCopied = wasm_u8x16_const_splat(0x7f);

  for (uint32_t k = 0; k < due; k++) {
    const uint32_t e = wide ? list32[k] : list16[k];
    const double myX = pos[e * 4u];
    const double myY = pos[e * 4u + 1u];
    const double myRange = range[e];
    const double reach = myRange + mostHalf;
    const int32_t c = clamp_index(myX * invCellSize, gridWidth - 1);
    const int32_t r = clamp_index(myY * invCellSize, gridHeight - 1);
    const int32_t rings = clamp_index(reach * invCellSize, mostRings - 1) + 1;

    /* Whether anybody is in reach, 16 cells a step. The map has a line to spare after its last cell. */
    const int32_t firstColumn = c - rings < 0 ? 0 : c - rings;
    const int32_t lastColumn = c + rings >= gridWidth ? gridWidth - 1 : c + rings;
    const int32_t lastRow = r + rings >= gridHeight ? gridHeight - 1 : r + rings;
    uint32_t near = 0;
    for (int32_t row = r - rings < 0 ? 0 : r - rings; row <= lastRow && near == 0; row++) {
      for (int32_t column = firstColumn; column <= lastColumn; column += 16) {
        const uint32_t marked = wasm_i8x16_bitmask(
            wasm_i8x16_eq(wasm_v128_and(wasm_v128_load(seen + row * gridWidth + column), notCopied), stamps));
        near |= lastColumn - column < 15 ? marked & ((2u << (lastColumn - column)) - 1u) : marked;
      }
    }
    if (near == 0) {
      countOf[e] = 0;
      continue;
    }

    int32_t *ids = (int32_t *)(uintptr_t)indexByte + e * slots;
    float *distances = (float *)(uintptr_t)distanceByte + e * slots;
    /* Nobody at `limit` or farther can enter the row: the range until it is full, then its last. */
    double limit = reach * reach * ROUNDING;
    /* The same for four at a time, in float32: a little farther, and whoever passes is measured again in doubles. */
    v128_t limits = wasm_f32x4_splat((float)(limit * ROUNDING));
    const v128_t myXs = wasm_f32x4_splat(pos[e * 4u]);
    const v128_t myYs = wasm_f32x4_splat(pos[e * 4u + 1u]);
    uint32_t n = 0;
    /* To the nearest side of its own cell: a cell of ring q is at least that and q - 1 cells away. */
    double side = myX - (double)c * cellSize;
    double other = (double)(c + 1) * cellSize - myX;
    if (other < side) side = other;
    other = myY - (double)r * cellSize;
    if (other < side) side = other;
    other = (double)(r + 1) * cellSize - myY;
    if (other < side) side = other;
    for (int32_t ring = 0; ring <= rings; ring++) {
      const double off = (double)(ring - 1) * cellSize + side;
      if (ring > 0 && off > 0.0 && off * off >= limit) break;
      const int32_t top = r - ring;
      const int32_t bottom = r + ring;
      for (int32_t row = top < 0 ? 0 : top; row <= bottom && row < gridHeight; row++) {
        const double dRow = row < r ? myY - (double)(row + 1) * cellSize : row > r ? (double)row * cellSize - myY : 0.0;
        const double dRowSq = dRow * dRow;
        if (dRowSq >= limit) continue;
        /* The whole of the ring's first and last rows, and the two ends of the others. */
        const int whole = row == top || row == bottom;
        int32_t column = c - ring;
        if (column < 0) column = whole ? 0 : c + ring;
        for (; column <= c + ring && column < gridWidth; column += whole ? 1 : 2 * ring) {
          const uint32_t cell = (uint32_t)(row * gridWidth + column);
          if ((seen[cell] & 0x7fu) != stamp) continue;
          const double dColumn = column < c ? myX - (double)(column + 1) * cellSize : column > c ? (double)column * cellSize - myX : 0.0;
          if (dColumn * dColumn + dRowSq >= limit) continue;
          if (seen[cell] == stamp) {
            const uint32_t living = cells[cell * cellByteSize];
            if (used + ((living + 3u) >> 2) > mostFours) {
              /* No room (whoever is in several cells is copied in each): from the start again. */
              for (int32_t at = 0; at < gridWidth * gridHeight; at++) seen[at] &= 0x7fu;
              used = 0;
            }
            copies[cell].first = used;
            copies[cell].fours =
                copy_cell(grid16, grid32, cell * cellIdStride + cellHeaderIds, living, los, spans, pos, fours + used, wide);
            used += copies[cell].fours;
            seen[cell] = (uint8_t)(stamp | COPIED);
          }
          const Four *four = fours + copies[cell].first;
          for (const Four *last = four + copies[cell].fours; four < last; four++) {
            const v128_t dxs = wasm_f32x4_sub(wasm_v128_load(four->x), myXs);
            const v128_t dys = wasm_f32x4_sub(wasm_v128_load(four->y), myYs);
            uint32_t bits = wasm_i32x4_bitmask(
                wasm_f32x4_lt(wasm_f32x4_add(wasm_f32x4_mul(dxs, dxs), wasm_f32x4_mul(dys, dys)), limits));
            for (; bits != 0; bits &= bits - 1u) {
              const uint32_t lane = (uint32_t)__builtin_ctz(bits);
              const uint32_t id = four->id[lane];
              const double dx = (double)four->x[lane] - myX;
              const double dy = (double)four->y[lane] - myY;
              const double d2 = dx * dx + dy * dy;
              const float dSq = (float)d2;
              /* Not `>=`: a place that is no number is nowhere near. */
              if (!((double)dSq < limit)) continue;
              /* The neighbour list's own test: the range reaches its edge. */
              const double effective = myRange + (double)four->half[lane];
              if (!(d2 < effective * effective) || id == e) continue;
              /* Named already, from another of its cells? (A row holds 16 at most, and the memory goes on past the last one.) */
              uint32_t same = 0;
              for (uint32_t j = 0; j < n; j += 4u)
                same |= wasm_i32x4_bitmask(wasm_i32x4_eq(wasm_v128_load(ids + j), wasm_i32x4_splat((int32_t)id))) << j;
              if (same & ((1u << n) - 1u)) continue;
              uint32_t slot = n < count ? n++ : count - 1u;
              while (slot > 0 && dSq < distances[slot - 1u]) {
                distances[slot] = distances[slot - 1u];
                ids[slot] = ids[slot - 1u];
                slot--;
              }
              distances[slot] = dSq;
              ids[slot] = (int32_t)id;
              if (n == count) {
                limit = distances[count - 1u];
                limits = wasm_f32x4_splat((float)(limit * ROUNDING));
              }
            }
          }
        }
      }
    }
    countOf[e] = (uint16_t)n;
  }
  return used;
}

#define NEAREST_ARGS uint32_t due, uint32_t listByte, uint32_t posByte, uint32_t rangeByte, uint32_t gridByte, \
    uint32_t cellByteSize, uint32_t cellIdStride, uint32_t cellHeaderIds, int32_t gridWidth, int32_t gridHeight, double cellSize, \
    double invCellSize, uint32_t lo, uint32_t span, double mostHalf, uint32_t seenByte, uint32_t stamp, \
    uint32_t count, uint32_t slots, uint32_t indexByte, uint32_t distanceByte, uint32_t countByte, \
    uint32_t copyByte, uint32_t fourByte, uint32_t mostFours, uint32_t used
#define NEAREST_PASS due, listByte, posByte, rangeByte, gridByte, cellByteSize, cellIdStride, cellHeaderIds, gridWidth, \
    gridHeight, cellSize, invCellSize, lo, span, mostHalf, seenByte, stamp, count, slots, indexByte, distanceByte, countByte, \
    copyByte, fourByte, mostFours, used

/* The `count` nearest within the range of each entity in the list, nearest first, into its row. */
__attribute__((export_name("nearest_batch")))
uint32_t nearest_batch(NEAREST_ARGS) { return nearest(NEAREST_PASS, 0); }

__attribute__((export_name("nearest_batch_u32")))
uint32_t nearest_batch_u32(NEAREST_ARGS) { return nearest(NEAREST_PASS, 1); }
