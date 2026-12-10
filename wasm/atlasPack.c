/* The atlas packer (E-604): MaxRects, best short side fit. Every rectangle lands where the JavaScript packer put it
   (tests/reference/maxRectsPacker.mjs).

   The free space is every largest free rectangle, none inside another; they overlap. Each knows when it was made (`born`):
   of two that fit as well the older is taken, and the cut ones' parts are made in their order. They are kept apart by size:

   - The small ones, both sides under 64 px, are nearly all of a large atlas's (6 000 of 6 300 with 56 000 frames placed).
     Each is a node in two lists: its exact size's, oldest first, so a frame finds its place by two bit searches a px of
     leftover; and its place's, a list a square of 64 px, so a placed frame meets only its neighbours.
   - The large ones are columns read whole, eight a step. New ones go at the end; a cut one leaves a hole, outside every
     query, until compact() closes them.

   Their sides and corners are int16 less BIAS, so a bin of up to 32 768 px a side fits. */
#include <stdint.h>
#include <wasm_simd128.h>

#define BIAS 16384
/* The longest side of a bin. */
#define MOST_SIDE 32768
#define STEP 8u
/* A small rectangle's sides are under it, and a place's square is this wide: 1 << SMALL_SHIFT. */
#define SMALL 64
#define SMALL_SHIFT 6
/* The leftover of a frame that does not fit, past any other. */
#define NO_FIT 0x10000u
/* The bytes of a hole: its left and top past every query, its right, bottom, width and height before. */
#define HOLE_START 0x7f
#define HOLE_END 0x80
/* A reference to a free rectangle: a node, or with this bit a place in the columns. */
#define LARGE 0x80000000u

/* A small free rectangle. Node 0 is none. */
typedef struct {
  uint16_t x, y, width, height;
  uint32_t born;
  uint32_t older, newer; /* of its size; `newer` also links the free nodes */
  uint32_t before, after; /* in its square */
  uint32_t unused;
} Node;

typedef struct { uint32_t oldest, newest; } Sizes;
typedef struct { int32_t x, y, width, height; } Rect;

/* The client's record (src/core/atlas/maxRectsPacker.js writes it): byte offsets, and room for `capacity` (a multiple of 8)
   small free rectangles and as many large ones. */
typedef struct {
  uint32_t capacity;
  int32_t padding;
  uint32_t columns, rows; /* squares */
  uint32_t nodes;         /* Node[capacity + 1] */
  uint32_t sizes;         /* Sizes[SMALL * SMALL], by width then height */
  uint32_t heightsOf;     /* uint64[SMALL]: the heights there are of a width */
  uint32_t widthsOf;      /* uint64[SMALL]: the widths there are of a height */
  uint32_t squares;       /* uint32[columns * rows]: the first node of each */
  uint32_t left, top, right, bottom, width, height; /* int16[capacity]: the large ones */
  uint32_t bornLarge;     /* uint32[capacity] */
  uint32_t cut, touching; /* uint32[2 * capacity]: one placement's */
  uint32_t parts;         /* Rect[capacity] */
  /* Written here. */
  uint32_t small, large;  /* how many there are */
  uint32_t end;           /* the columns' entries, holes included */
  uint32_t freeNode, nextNode;
  uint32_t born;
  uint32_t refusedWidth, refusedHeight; /* the smallest frame that found no room */
} Packer;

#define AT(type, name) type *const name = (type *)(uintptr_t)p->name
#define LARGE_CORNERS(type) AT(type, left); AT(type, top); AT(type, right); AT(type, bottom)
#define LARGE_SIDES(type) AT(type, width); AT(type, height)
#define INLINE static inline __attribute__((always_inline))
/* No struct goes to one of these: it would pass through a stack, and a kernel has none. */
#define NOINLINE static __attribute__((noinline))

INLINE uint32_t least_lane(v128_t v) {
  v = wasm_u16x8_min(v, wasm_i64x2_shuffle(v, v, 1, 0));
  v = wasm_u16x8_min(v, wasm_i32x4_shuffle(v, v, 1, 0, 3, 2));
  v = wasm_u16x8_min(v, wasm_i16x8_shuffle(v, v, 1, 0, 3, 2, 5, 4, 7, 6));
  return wasm_u16x8_extract_lane(v, 0);
}

/* The free rectangle a frame fits best in: the smallest leftover on its tighter side, then on the other, then the oldest. */
typedef struct { uint32_t tight, other, born, ref; } Fit;

INLINE void better_fit(Fit *best, uint32_t a, uint32_t b, uint32_t born, uint32_t ref) {
  const uint32_t tight = a < b ? a : b;
  const uint32_t other = a < b ? b : a;
  if (tight != best->tight ? tight > best->tight : other != best->other ? other > best->other : born > best->born) return;
  *best = (Fit){tight, other, born, ref};
}

/* Among the small ones. A leftover of k is in the rectangles of width w + k or of height h + k: the first k that has one
   has the best, the nearest other side in each. */
INLINE void best_small(const Packer *p, uint32_t w, uint32_t h, Fit *best) {
  AT(const Node, nodes);
  AT(const Sizes, sizes);
  AT(const uint64_t, heightsOf);
  AT(const uint64_t, widthsOf);
  if (w >= SMALL || h >= SMALL) return;
  const uint32_t most = SMALL - (w < h ? w : h);
  for (uint32_t k = 0; k < most && k <= best->tight; k++) {
    const uint64_t heights = w + k < SMALL ? heightsOf[w + k] >> h : 0;
    const uint64_t widths = h + k < SMALL ? widthsOf[h + k] >> w : 0;
    if (heights != 0) {
      const uint32_t d = (uint32_t)__builtin_ctzll(heights);
      const uint32_t node = sizes[(w + k) * SMALL + h + d].oldest;
      better_fit(best, k, d, nodes[node].born, node);
    }
    if (widths != 0) {
      const uint32_t d = (uint32_t)__builtin_ctzll(widths);
      const uint32_t node = sizes[(w + d) * SMALL + h + k].oldest;
      better_fit(best, d, k, nodes[node].born, node);
    }
  }
}

/* The leftover on the tighter side of eight large ones, 0xffff where the frame does not fit. */
INLINE v128_t leftover8(const int16_t *width, const int16_t *height, v128_t w, v128_t h) {
  const v128_t a = wasm_v128_load(width);
  const v128_t b = wasm_v128_load(height);
  const v128_t misses = wasm_v128_or(wasm_i16x8_gt(w, a), wasm_i16x8_gt(h, b));
  return wasm_v128_or(wasm_u16x8_min(wasm_i16x8_sub(a, w), wasm_i16x8_sub(b, h)), misses);
}

INLINE void best_large(const Packer *p, uint32_t w, uint32_t h, Fit *best) {
  LARGE_SIDES(const int16_t);
  AT(const uint32_t, bornLarge);
  const uint32_t end = p->end;
  const v128_t w8 = wasm_i16x8_splat((int16_t)((int32_t)w - BIAS));
  const v128_t h8 = wasm_i16x8_splat((int16_t)((int32_t)h - BIAS));
  v128_t least = wasm_i16x8_splat(-1);
  for (uint32_t i = 0; i < end; i += STEP) least = wasm_u16x8_min(least, leftover8(width + i, height + i, w8, h8));
  const uint32_t tight = least_lane(least);
  if (tight == 0xffffu || tight > best->tight) return;
  const v128_t tight8 = wasm_i16x8_splat((int16_t)tight);
  for (uint32_t i = 0; i < end; i += STEP) {
    uint32_t lanes = wasm_i16x8_bitmask(wasm_i16x8_eq(leftover8(width + i, height + i, w8, h8), tight8));
    for (; lanes != 0u; lanes &= lanes - 1u) {
      const uint32_t k = i + (uint32_t)__builtin_ctz(lanes);
      better_fit(best, (uint32_t)(width[k] + BIAS) - w, (uint32_t)(height[k] + BIAS) - h, bornLarge[k], k | LARGE);
    }
  }
}

INLINE uint32_t *square_of(const Packer *p, const Node *n) {
  return (uint32_t *)(uintptr_t)p->squares + (n->y >> SMALL_SHIFT) * p->columns + (n->x >> SMALL_SHIFT);
}

INLINE void add_small(Packer *p, int32_t x, int32_t y, int32_t w, int32_t h) {
  AT(Node, nodes);
  AT(Sizes, sizes);
  uint32_t id = p->freeNode;
  if (id != 0u) p->freeNode = nodes[id].newer;
  else id = p->nextNode++;
  Node *const n = nodes + id;
  Sizes *const s = sizes + w * SMALL + h;
  n->x = (uint16_t)x;
  n->y = (uint16_t)y;
  n->width = (uint16_t)w;
  n->height = (uint16_t)h;
  n->born = p->born;
  n->older = s->newest;
  n->newer = 0;
  if (s->newest != 0u) nodes[s->newest].newer = id;
  else {
    s->oldest = id;
    ((uint64_t *)(uintptr_t)p->heightsOf)[w] |= 1ull << h;
    ((uint64_t *)(uintptr_t)p->widthsOf)[h] |= 1ull << w;
  }
  s->newest = id;
  uint32_t *const square = square_of(p, n);
  n->before = 0;
  n->after = *square;
  if (n->after != 0u) nodes[n->after].before = id;
  *square = id;
  p->small++;
}

NOINLINE void drop_small(Packer *p, uint32_t id) {
  AT(Node, nodes);
  AT(Sizes, sizes);
  Node *const n = nodes + id;
  Sizes *const s = sizes + n->width * SMALL + n->height;
  if (n->older != 0u) nodes[n->older].newer = n->newer;
  else s->oldest = n->newer;
  if (n->newer != 0u) nodes[n->newer].older = n->older;
  else s->newest = n->older;
  if (s->oldest == 0u) {
    ((uint64_t *)(uintptr_t)p->heightsOf)[n->width] &= ~(1ull << n->height);
    ((uint64_t *)(uintptr_t)p->widthsOf)[n->height] &= ~(1ull << n->width);
  }
  if (n->before != 0u) nodes[n->before].after = n->after;
  else *square_of(p, n) = n->after;
  if (n->after != 0u) nodes[n->after].before = n->before;
  n->newer = p->freeNode;
  p->freeNode = id;
  p->small--;
}

INLINE void add_large(Packer *p, int32_t x, int32_t y, int32_t w, int32_t h) {
  LARGE_CORNERS(int16_t);
  LARGE_SIDES(int16_t);
  const uint32_t at = p->end++;
  left[at] = (int16_t)(x - BIAS);
  top[at] = (int16_t)(y - BIAS);
  right[at] = (int16_t)(x + w - BIAS);
  bottom[at] = (int16_t)(y + h - BIAS);
  width[at] = (int16_t)(w - BIAS);
  height[at] = (int16_t)(h - BIAS);
  ((uint32_t *)(uintptr_t)p->bornLarge)[at] = p->born;
  p->large++;
}

NOINLINE void add_free(Packer *p, int32_t x, int32_t y, int32_t w, int32_t h) {
  if (w < SMALL && h < SMALL) add_small(p, x, y, w, h);
  else add_large(p, x, y, w, h);
  p->born++;
}

/* Holes from place `from` of the columns on, `count` of them. */
INLINE void make_holes(Packer *p, uint32_t from, uint32_t count) {
  LARGE_CORNERS(int16_t);
  LARGE_SIDES(int16_t);
  __builtin_memset(left + from, HOLE_START, count * 2u);
  __builtin_memset(top + from, HOLE_START, count * 2u);
  __builtin_memset(right + from, HOLE_END, count * 2u);
  __builtin_memset(bottom + from, HOLE_END, count * 2u);
  __builtin_memset(width + from, HOLE_END, count * 2u);
  __builtin_memset(height + from, HOLE_END, count * 2u);
}

/* Closes the holes, in order. */
NOINLINE void compact(Packer *p) {
  LARGE_CORNERS(int16_t);
  LARGE_SIDES(int16_t);
  AT(uint32_t, bornLarge);
  const uint32_t end = p->end;
  uint32_t n = 0;
  for (uint32_t i = 0; i < end; i++) {
    if (width[i] < -BIAS) continue;
    left[n] = left[i];
    top[n] = top[i];
    right[n] = right[i];
    bottom[n] = bottom[i];
    width[n] = width[i];
    height[n] = height[i];
    bornLarge[n] = bornLarge[i];
    n++;
  }
  make_holes(p, n, end - n);
  p->end = n;
}

INLINE Rect rect_of(const Packer *p, uint32_t ref) {
  if (ref & LARGE) {
    AT(const int16_t, left);
    AT(const int16_t, top);
    LARGE_SIDES(const int16_t);
    const uint32_t k = ref & ~LARGE;
    return (Rect){left[k] + BIAS, top[k] + BIAS, width[k] + BIAS, height[k] + BIAS};
  }
  const Node *const n = (const Node *)(uintptr_t)p->nodes + ref;
  return (Rect){n->x, n->y, n->width, n->height};
}

INLINE uint32_t born_of(const Packer *p, uint32_t ref) {
  return ref & LARGE ? ((const uint32_t *)(uintptr_t)p->bornLarge)[ref & ~LARGE] : ((const Node *)(uintptr_t)p->nodes)[ref].born;
}

INLINE uint32_t holds(Rect o, Rect r) {
  return r.x >= o.x && r.y >= o.y && r.x + r.width <= o.x + o.width && r.y + r.height <= o.y + o.height;
}

/* Writes a part of a cut rectangle, unless it is narrower than the padding (no frame ever fits in it, nor in what is inside
   it) or an untouched free rectangle holds it. */
NOINLINE uint32_t add_part(const Packer *p, uint32_t n, uint32_t touched, int32_t x, int32_t y, int32_t w, int32_t h) {
  if (w < p->padding * 2 || h < p->padding * 2) return n;
  AT(const uint32_t, touching);
  const Rect r = {x, y, w, h};
  for (uint32_t k = 0; k < touched; k++) if (holds(rect_of(p, touching[k]), r)) return n;
  ((Rect *)(uintptr_t)p->parts)[n] = r;
  return n + 1u;
}

/* The free rectangles that the px from (x0, y0) to (x1, y1) overlap give way to their parts outside them, oldest first. No
   free rectangle is inside another, so after a placement only those parts can be; a part ends at the placed one's border,
   so what holds it touches that border too. 0: there is no room for the parts, and nothing changed. */
NOINLINE uint32_t place(Packer *p, int32_t x0, int32_t y0, int32_t x1, int32_t y1) {
  LARGE_CORNERS(const int16_t);
  AT(const Node, nodes);
  AT(const uint32_t, squares);
  AT(uint32_t, cut);
  AT(uint32_t, touching);
  uint32_t cuts = 0;
  uint32_t touched = 0;

#define MEET(ref, fx, fy, fr, fb) \
  if (x0 < (fr) && x1 > (fx) && y0 < (fb) && y1 > (fy)) cut[cuts++] = (ref); \
  else if (x0 <= (fr) && x1 >= (fx) && y0 <= (fb) && y1 >= (fy)) touching[touched++] = (ref)

  const uint32_t fromColumn = (uint32_t)(x0 < SMALL ? 0 : x0 - SMALL + 1) >> SMALL_SHIFT;
  const uint32_t fromRow = (uint32_t)(y0 < SMALL ? 0 : y0 - SMALL + 1) >> SMALL_SHIFT;
  for (uint32_t row = fromRow; row < p->rows && row <= (uint32_t)y1 >> SMALL_SHIFT; row++) {
    for (uint32_t c = fromColumn; c < p->columns && c <= (uint32_t)x1 >> SMALL_SHIFT; c++) {
      for (uint32_t id = squares[row * p->columns + c]; id != 0u; id = nodes[id].after) {
        const Node *const n = nodes + id;
        MEET(id, n->x, n->y, n->x + n->width, n->y + n->height);
      }
    }
  }
  const v128_t l = wasm_i16x8_splat((int16_t)(x0 - BIAS));
  const v128_t t = wasm_i16x8_splat((int16_t)(y0 - BIAS));
  const v128_t r = wasm_i16x8_splat((int16_t)(x1 - BIAS));
  const v128_t b = wasm_i16x8_splat((int16_t)(y1 - BIAS));
  for (uint32_t i = 0; i < p->end; i += STEP) {
    const v128_t apart = wasm_v128_or(
      wasm_v128_or(wasm_i16x8_gt(l, wasm_v128_load(right + i)), wasm_i16x8_gt(wasm_v128_load(left + i), r)),
      wasm_v128_or(wasm_i16x8_gt(t, wasm_v128_load(bottom + i)), wasm_i16x8_gt(wasm_v128_load(top + i), b)));
    uint32_t lanes = ~wasm_i16x8_bitmask(apart) & 0xffu;
    for (; lanes != 0u; lanes &= lanes - 1u) {
      const uint32_t k = i + (uint32_t)__builtin_ctz(lanes);
      MEET(k | LARGE, left[k] + BIAS, top[k] + BIAS, right[k] + BIAS, bottom[k] + BIAS);
    }
  }
#undef MEET
  if (p->small + 4u * cuts > p->capacity || p->end + 4u * cuts > p->capacity) return 0;

  /* Oldest first: a few, so by insertion. */
  for (uint32_t i = 1; i < cuts; i++) {
    const uint32_t ref = cut[i];
    const uint32_t born = born_of(p, ref);
    uint32_t j = i;
    for (; j > 0u && born_of(p, cut[j - 1u]) > born; j--) cut[j] = cut[j - 1u];
    cut[j] = ref;
  }
  uint32_t n = 0;
  for (uint32_t c = 0; c < cuts; c++) {
    const uint32_t ref = cut[c];
    const Rect f = rect_of(p, ref);
    const int32_t fr = f.x + f.width;
    const int32_t fb = f.y + f.height;
    if (ref & LARGE) {
      make_holes(p, ref & ~LARGE, 1);
      p->large--;
    } else drop_small(p, ref);
    if (y0 > f.y) n = add_part(p, n, touched, f.x, f.y, f.width, y0 - f.y);
    if (y1 < fb) n = add_part(p, n, touched, f.x, y1, f.width, fb - y1);
    if (x0 > f.x) n = add_part(p, n, touched, f.x, f.y, x0 - f.x, f.height);
    if (x1 < fr) n = add_part(p, n, touched, x1, f.y, fr - x1, f.height);
  }
  /* Of two parts, the one inside the other goes; of two equal, the older. */
  AT(const Rect, parts);
  for (uint32_t i = 0; i < n; i++) {
    const Rect a = parts[i];
    uint32_t inside = 0;
    for (uint32_t j = 0; j < n && !inside; j++) {
      inside = j != i && holds(parts[j], a) && (j > i || a.width != parts[j].width || a.height != parts[j].height);
    }
    if (!inside) add_free(p, a.x, a.y, a.width, a.height);
  }
  /* A hole costs as much to read as a rectangle. */
  if (p->end - p->large > (p->large >> 2) + 16u) compact(p);
  return 1;
}

/* place(), the holes closed first when the columns are full. */
INLINE uint32_t place_or_compact(Packer *p, int32_t x0, int32_t y0, int32_t x1, int32_t y1) {
  if (place(p, x0, y0, x1, y1)) return 1;
  compact(p);
  return place(p, x0, y0, x1, y1);
}

/* An empty bin: one free rectangle, the whole of it. */
__attribute__((export_name("atlas_open")))
void atlas_open(uint32_t packer, int32_t binWidth, int32_t binHeight) {
  Packer *const p = (Packer *)(uintptr_t)packer;
  make_holes(p, 0, p->capacity);
  __builtin_memset((void *)(uintptr_t)p->sizes, 0, SMALL * SMALL * sizeof(Sizes));
  __builtin_memset((void *)(uintptr_t)p->heightsOf, 0, SMALL * 8u);
  __builtin_memset((void *)(uintptr_t)p->widthsOf, 0, SMALL * 8u);
  __builtin_memset((void *)(uintptr_t)p->squares, 0, p->columns * p->rows * 4u);
  p->small = p->large = p->end = p->freeNode = p->born = 0;
  p->nextNode = 1;
  p->refusedWidth = p->refusedHeight = 0xffffffffu;
  add_free(p, 0, 0, binWidth, binHeight);
}

/* What lies outside the bin takes nothing from it. */
INLINE int32_t in_bin(int32_t v) { return v < 0 ? 0 : v > MOST_SIDE ? MOST_SIDE : v; }

/* Takes px out of the free space: a rectangle that is already placed. 0: it needs more room (nothing changed). */
__attribute__((export_name("atlas_place")))
uint32_t atlas_place(uint32_t packer, int32_t x0, int32_t y0, int32_t x1, int32_t y1) {
  return place_or_compact((Packer *)(uintptr_t)packer, in_bin(x0), in_bin(y0), in_bin(x1), in_bin(y1));
}

/* Places `count` frames (int32 width and height each, their padding in them) in order, writing each one's corner to `out`,
   or -1, -1 where none holds it. Returns how many it went through: less than `count` when the next one needs more room
   for its parts, or, with `stopAtMiss`, when it did not fit (its corner is -1 then; -2 when it is the room). */
__attribute__((export_name("atlas_pack")))
uint32_t atlas_pack(uint32_t packer, uint32_t sizesByte, uint32_t out, uint32_t count, uint32_t stopAtMiss) {
  Packer *const p = (Packer *)(uintptr_t)packer;
  const uint32_t *const size = (const uint32_t *)(uintptr_t)sizesByte;
  int32_t *const corner = (int32_t *)(uintptr_t)out;
  for (uint32_t k = 0; k < count; k++) {
    const uint32_t w = size[2u * k];
    const uint32_t h = size[2u * k + 1u];
    corner[2u * k] = corner[2u * k + 1u] = -1;
    Fit best = {NO_FIT, NO_FIT, 0xffffffffu, 0};
    /* The free space only shrinks: what was refused once, anything as large is too. */
    const uint32_t refused = w > MOST_SIDE || h > MOST_SIDE || (w >= p->refusedWidth && h >= p->refusedHeight);
    if (!refused) {
      best_small(p, w, h, &best);
      best_large(p, w, h, &best);
      if (best.tight == NO_FIT && (uint64_t)w * h < (uint64_t)p->refusedWidth * p->refusedHeight) {
        p->refusedWidth = w;
        p->refusedHeight = h;
      }
    }
    if (best.tight == NO_FIT) {
      if (stopAtMiss) return k;
      continue;
    }
    const Rect f = rect_of(p, best.ref);
    if (!place_or_compact(p, f.x, f.y, f.x + (int32_t)w, f.y + (int32_t)h)) {
      corner[2u * k] = corner[2u * k + 1u] = -2;
      return k;
    }
    corner[2u * k] = f.x;
    corner[2u * k + 1u] = f.y;
  }
  return count;
}
