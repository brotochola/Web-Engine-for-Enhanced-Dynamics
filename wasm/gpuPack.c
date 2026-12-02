/* The instanced-row pack (E-76 W9): packInstancedRows (src/render/gpuQueueLayout.js) on its two fast
   paths, world space, no pixel snap, no type filter: sprite rows (15 floats) and caster rows (22), and
   sprite rows split into a pose stream and a static stream (E-82b, packSplitRows). Its slow path too (close-out
   group B): pack_sprites_general and pack_casters_general take a type filter, screen space (with the camera's turn)
   and pixel snap, from a block of doubles the client writes.
   E-444: pre-render's split and indexed packs with the instances' G-buffer words (the _gbuf exports, gbuf_cols).
   The render-queue columns and the destination are byte offsets into the imported shared memory, the
   columns through a table written once per queue (src/render/gpuPackClient.js). Arithmetic as JS
   does it: alpha clamped and rounded in double, depth and the tile-offset scale in double, each
   stored as float. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

/* Column table: byte offsets of the queue columns, one u32 each, in this order. */
enum {
  COL_X, COL_Y, COL_SCALE_X, COL_SCALE_Y, COL_ROT_C, COL_ROT_S, COL_ALPHA, COL_TINT, COL_TEXTURE,
  COL_ANCHOR_X, COL_ANCHOR_Y, COL_TILE_MUL_X, COL_TILE_MUL_Y, COL_TILE_OFF_U, COL_TILE_OFF_V,
  COL_SHADOW_H, COL_SHADOW_OFF_X, COL_SHADOW_OFF_Y,
  /* DX-GPUANIM phase 4: the keyed queue's animation records (src/render/animRecord.js): a row whose ANIM word is non-zero
     sends it as its statics' word 6 and its ANIM_START as word 4, and the GPU picks its frame. */
  COL_ANIM_START, COL_ANIM_WORD,
  /* DX-GPUANIM phase 6: the instances of a row the GPU expands (renderQueueLayout's pieces, u8: a piece root's layers, 0
     for a plain row), which the by-row keyed pack reads only in a frame whose emit wrote it (its `pieces` argument). */
  COL_PIECES,
  COL_COUNT
};

#define U8(t, c) ((const uint8_t *)(uintptr_t)(t)[c])
#define F32(t, c) ((const float *)(uintptr_t)(t)[c])
#define U16(t, c) ((const uint16_t *)(uintptr_t)(t)[c])
#define U32(t, c) ((const uint32_t *)(uintptr_t)(t)[c])
/* N-271: the tile offsets, u32 columns, reach the GPU as value / 65536: exact for a face's 24-bit codes (faceMap.js), and
   a tiled sprite's 0..65535 read as UV 0..1 within 1/65536. */
#define TILE_OFF_SCALE (1.0 / 65536.0)

INLINE uint32_t packed_tint(double a, uint32_t tint) {
  if (!(a >= 0)) a = 0; /* NaN too: JS clamps nothing, then `| 0` makes it 0 */
  else if (a > 1) a = 1;
  const int32_t a8 = (int32_t)(a * 255.0 + 0.5);
  return ((uint32_t)(a8 & 255) << 24) | (tint & 0xffffff);
}

/* One row's first 15 floats. */
INLINE void sprite_row(const uint32_t *t, uint32_t i, float *d, double depth) {
  d[0] = F32(t, COL_X)[i];
  d[1] = F32(t, COL_Y)[i];
  d[2] = F32(t, COL_SCALE_X)[i];
  d[3] = F32(t, COL_SCALE_Y)[i];
  d[4] = F32(t, COL_ANCHOR_X)[i];
  d[5] = F32(t, COL_ANCHOR_Y)[i];
  d[6] = F32(t, COL_ROT_C)[i];
  d[7] = F32(t, COL_ROT_S)[i];
  d[8] = (float)depth;
  ((uint32_t *)d)[9] = packed_tint((double)F32(t, COL_ALPHA)[i], ((const uint32_t *)(uintptr_t)t[COL_TINT])[i]);
  d[10] = (float)U16(t, COL_TEXTURE)[i];
  d[11] = F32(t, COL_TILE_MUL_X)[i];
  d[12] = F32(t, COL_TILE_MUL_Y)[i];
  d[13] = (float)((double)U32(t, COL_TILE_OFF_U)[i] * TILE_OFF_SCALE);
  d[14] = (float)((double)U32(t, COL_TILE_OFF_V)[i] * TILE_OFF_SCALE);
}

/* E-394: the columns of E-372's sun frames' region a framed caster pack reads (sun_cols, defined with the region below),
   and a full caster row's sun frame and entity (full_row_sun_frame). */
typedef struct {
  const uint8_t *rowType;
  const int32_t *rowEntity;
  uint32_t entities;
  const uint8_t *active, *mode, *direction, *animation, *casts, *orient, *kind, *sheet;
  const uint16_t *frame;
  const uint32_t *sheets;
  uint32_t *list;
  uint32_t listCap;
} SunCols;
INLINE void sun_cols(const uint32_t *S, SunCols *c);
INLINE void full_row_sun_frame(float *d, uint32_t i, uint32_t k, const SunCols *c, uint32_t *listed);
INLINE void sun_cols_listed(uint32_t *S, uint32_t listed);

/* Writes min(count, cap) rows, row k from queue row indices[k] (or k when indices is 0), at dst.
   The rows whose type is 1 are counted into *particles when type is not 0. caster: 22-float rows. E-394: framed (a
   constant, so each form is a copy) writes each caster row's sun frame and entity from the region's block at S. */
INLINE uint32_t pack(const uint32_t *t, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                     float *dst, uint32_t typeByte, uint32_t *particles, int caster, uint32_t *S, const int framed) {
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  const uint32_t *idx = (const uint32_t *)(uintptr_t)indices;
  const uint32_t n = count < cap ? count : cap;
  const uint32_t stride = caster ? 22 : 15;
  SunCols sc;
  uint32_t listed = 0;
  if (framed) sun_cols(S, &sc);
  uint32_t p = 0;
  for (uint32_t k = 0; k < n; k++) {
    const uint32_t i = indices ? idx[k] : k;
    if (type) p += type[i] == 1;
    float *d = dst + k * stride;
    sprite_row(t, i, d, 1.0 - (double)(k + 1) * invDepthDenom);
    if (caster) {
      d[15] = F32(t, COL_SHADOW_H)[i];
      d[16] = F32(t, COL_SHADOW_OFF_X)[i];
      d[17] = F32(t, COL_SHADOW_OFF_Y)[i];
      d[18] = 0;
      d[19] = 0;
      d[20] = 0;
      d[21] = 0;
    }
    if (framed) full_row_sun_frame(d, i, k, &sc, &listed);
  }
  if (framed) sun_cols_listed(S, listed);
  *particles = p;
  return n;
}

/* W9b. The same rows through the inverse of the index list: inv[queue row] = output slot, then the
   queue read in order and each listed row written to its slot. The reads go in order instead of
   jumping across the queue; the writes jump instead. The output is the gather's when every listed row
   is listed once and below rowCount; otherwise nothing is written and 0xffffffff comes back, and the
   caller gathers. inv holds rowCount u32. */
INLINE uint32_t pack_scatter(const uint32_t *t, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                             float *dst, uint32_t typeByte, uint32_t *particles, uint32_t invByte, uint32_t rowCount,
                             int caster, uint32_t *S, const int framed) {
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  const uint32_t *idx = (const uint32_t *)(uintptr_t)indices;
  uint32_t *inv = (uint32_t *)(uintptr_t)invByte;
  const uint32_t n = count < cap ? count : cap;
  const uint32_t stride = caster ? 22 : 15;
  for (uint32_t i = 0; i < rowCount; i++) inv[i] = 0xffffffffu;
  for (uint32_t k = 0; k < n; k++) {
    const uint32_t r = idx[k];
    if (r >= rowCount || inv[r] != 0xffffffffu) return 0xffffffffu;
    inv[r] = k;
  }
  SunCols sc;
  uint32_t listed = 0;
  if (framed) sun_cols(S, &sc);
  uint32_t p = 0;
  for (uint32_t i = 0; i < rowCount; i++) {
    const uint32_t k = inv[i];
    if (k == 0xffffffffu) continue;
    if (type) p += type[i] == 1;
    float *d = dst + k * stride;
    sprite_row(t, i, d, 1.0 - (double)(k + 1) * invDepthDenom);
    if (caster) {
      d[15] = F32(t, COL_SHADOW_H)[i];
      d[16] = F32(t, COL_SHADOW_OFF_X)[i];
      d[17] = F32(t, COL_SHADOW_OFF_Y)[i];
      d[18] = 0;
      d[19] = 0;
      d[20] = 0;
      d[21] = 0;
    }
    if (framed) full_row_sun_frame(d, i, k, &sc, &listed);
  }
  if (framed) sun_cols_listed(S, listed);
  *particles = p;
  return n;
}

/* E-82b. A plain sprite's row in two streams: the pose (x, y, rotC, rotS), written every frame, and the
   statics (scale, anchor, depth, packed tint, texture, tile terms, in E-82's static order:
   instancedSpriteBatch.js POSE_STATIC_FLOATS), written only when they changed. The values are
   sprite_row's. */
#define POSE_FLOATS 4
#define STATIC_FLOATS 11

/* The G-buffer words (E-387's keyed pack, E-444's split and indexed packs): with withGbuf (a constant, so each form is a
   copy), each drawn instance's words at its draw slot, as gbufWord.js writeGbufWords makes them: GBUF_FLOATS floats, the
   word and the zIndex band. The word is the entity's id in the G-buffer ((e % 65535) + 1), its SpriteRenderer.gbufFlags'
   6 bits << 16 and its ShadowCaster.selfShadow's 2 bits << 22 (none at or past the selfShadow column's length): an
   integer under 2^24, so an exact float. A row that is no entity has the word 0: for the keyed pack, which reads the
   entity from the key column, KEY_NONE or a key at or past the entity count (a decoration's, a LiquidFun particle's, one
   past keyBase); for pre-render's packs, gbuf_cols'. The band, with withBands (the painter orders zIndex first), counts
   the zIndex changes along the draw order up to GBUF_MAX_BANDS - 1, a row that is no entity at zIndex 0; 0 without. The
   block at G, GB_WORDS u32: the words' destination, the gbufFlags column, the selfShadow column (0: none) and its length,
   the zIndex column (0: no bands), the entity count; E-444: then the collector's row types (u8) and entities (i32) by
   queue row, which pre-render's split and indexed packs read the entities from instead of the key column (gbuf_cols).
   The keyed pack does not read those two. N-273: then DecorationComponent.owner (u32, an entity + 1; 0: none) and its
   length, for the collector's decoration rows (gbuf_row_word). */
enum { GB_DST, GB_FLAGS, GB_SELF, GB_SELF_N, GB_ZINDEX, GB_ENTITIES, GB_ROW_TYPE, GB_ROW_ENTITY, GB_DECO_OWNER, GB_DECO_N,
       GB_OWNER_Y, GB_WORDS };
#define GBUF_FLOATS 3
/* N-275: the words' third float for a row on its own foot (gbufWord.js GBUF_FOOT_NONE). */
#define GBUF_FOOT_NONE (-0x1p100f)
#define GBUF_MAX_BANDS 8

/* E-444: the columns of pre-render's G-buffer words, from the block at G. Pre-render's frame (writeGbufWords with the
   collector's columns): queue row i is an entity's sprite when its row type is 0, its entity the collector's; a row of
   another type, or whose entity is at or past the entity count (none, in a frame whose queue rows are the collector's),
   has the word 0 and zIndex 0. */
typedef struct {
  float *dst;
  const uint8_t *flags, *self, *rowType;
  const int32_t *rowEntity;
  const int16_t *z;
  const uint32_t *decoOwner;
  const float *ownerY;
  uint32_t selfN, entities, decoN;
} GbufCols;

INLINE void gbuf_cols(const uint32_t *G, GbufCols *c, const int withBands) {
  c->dst = (float *)(uintptr_t)G[GB_DST];
  c->flags = (const uint8_t *)(uintptr_t)G[GB_FLAGS];
  c->self = (const uint8_t *)(uintptr_t)G[GB_SELF];
  c->selfN = c->self ? G[GB_SELF_N] : 0;
  c->z = withBands ? (const int16_t *)(uintptr_t)G[GB_ZINDEX] : 0;
  c->entities = G[GB_ENTITIES];
  c->rowType = (const uint8_t *)(uintptr_t)G[GB_ROW_TYPE];
  c->rowEntity = (const int32_t *)(uintptr_t)G[GB_ROW_ENTITY];
  c->decoOwner = (const uint32_t *)(uintptr_t)G[GB_DECO_OWNER];
  c->decoN = c->decoOwner ? G[GB_DECO_N] : 0;
  c->ownerY = (const float *)(uintptr_t)G[GB_OWNER_Y];
}

/* N-275: queue row i's foot, the words' third float: an owned decoration row's owner's Transform y (the block's GB_OWNER_Y,
   0: none), GBUF_FOOT_NONE for any other row. */
INLINE float gbuf_row_foot(const GbufCols *c, uint32_t i) {
  if (c->rowType[i] != 2 || !c->ownerY) return GBUF_FOOT_NONE;
  const uint32_t d = (uint32_t)c->rowEntity[i];
  const uint32_t owner = d < c->decoN ? c->decoOwner[d] : 0u;
  return owner != 0u && owner <= c->entities ? c->ownerY[owner - 1u] : GBUF_FOOT_NONE;
}

/* Queue row i's word; with withBands its entity's zIndex in *z (left as it is for a row that is no entity). */
INLINE uint32_t gbuf_row_word(const GbufCols *c, uint32_t i, int32_t *z, const int withBands) {
  if (c->rowType[i] != 0) {
    /* N-273: a decoration with an owner (a house's wall) carries the owner's id, its other bits 0, zIndex as none. */
    if (c->rowType[i] != 2) return 0;
    const uint32_t d = (uint32_t)c->rowEntity[i];
    const uint32_t owner = d < c->decoN ? c->decoOwner[d] : 0u;
    return owner != 0u && owner <= c->entities ? (owner - 1u) % 65535u + 1u : 0u;
  }
  const uint32_t e = (uint32_t)c->rowEntity[i];
  if (e >= c->entities) return 0;
  if (withBands) *z = c->z[e];
  return e % 65535u + 1u + ((uint32_t)(c->flags[e] & 63u) << 16) + (e < c->selfN ? (uint32_t)(c->self[e] & 3u) << 22 : 0u);
}

/* The band along the draw order: a zIndex unlike the one before moves it on, up to GBUF_MAX_BANDS - 1. */
INLINE void gbuf_band(int32_t z, int32_t *lastZ, uint32_t *band) {
  if (z != *lastZ) {
    if (*lastZ != -32769 && *band < GBUF_MAX_BANDS - 1) (*band)++;
    *lastZ = z;
  }
}

/* A scatter visits the rows in the queue's order, not the draw order: it leaves each slot's zIndex in its band float
   (an int16, an exact float), and this pass over the slots in draw order makes the bands of them. */
INLINE void gbuf_bands_from_z(float *dst, uint32_t n) {
  uint32_t band = 0;
  int32_t lastZ = -32769;
  for (uint32_t k = 0; k < n; k++) {
    gbuf_band((int32_t)dst[k * GBUF_FLOATS + 1], &lastZ, &band);
    dst[k * GBUF_FLOATS + 1] = (float)(int32_t)band;
  }
}

INLINE void sprite_pose(const uint32_t *t, uint32_t i, float *d) {
  d[0] = F32(t, COL_X)[i];
  d[1] = F32(t, COL_Y)[i];
  d[2] = F32(t, COL_ROT_C)[i];
  d[3] = F32(t, COL_ROT_S)[i];
}

INLINE void sprite_static(const uint32_t *t, uint32_t i, float *d, double depth) {
  d[0] = F32(t, COL_SCALE_X)[i];
  d[1] = F32(t, COL_SCALE_Y)[i];
  d[2] = F32(t, COL_ANCHOR_X)[i];
  d[3] = F32(t, COL_ANCHOR_Y)[i];
  d[4] = (float)depth;
  ((uint32_t *)d)[5] = packed_tint((double)F32(t, COL_ALPHA)[i], ((const uint32_t *)(uintptr_t)t[COL_TINT])[i]);
  d[6] = (float)U16(t, COL_TEXTURE)[i];
  d[7] = F32(t, COL_TILE_MUL_X)[i];
  d[8] = F32(t, COL_TILE_MUL_Y)[i];
  d[9] = (float)((double)U32(t, COL_TILE_OFF_U)[i] * TILE_OFF_SCALE);
  d[10] = (float)((double)U32(t, COL_TILE_OFF_V)[i] * TILE_OFF_SCALE);
}

/* pack() for the two streams; statics 0 writes the pose alone. E-444: withGbuf and withBands (constants, so each form is
   a copy) also write each slot's G-buffer words from the block at G (gbuf_cols), the bands along the draw order. */
INLINE uint32_t pack_split(const uint32_t *t, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                           float *pose, float *stat, uint32_t typeByte, uint32_t *particles, int statics,
                           const uint32_t *G, const int withGbuf, const int withBands) {
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  const uint32_t *idx = (const uint32_t *)(uintptr_t)indices;
  const uint32_t n = count < cap ? count : cap;
  GbufCols gc;
  if (withGbuf) gbuf_cols(G, &gc, withBands);
  uint32_t band = 0;
  int32_t lastZ = -32769;
  uint32_t p = 0;
  for (uint32_t k = 0; k < n; k++) {
    const uint32_t i = indices ? idx[k] : k;
    if (type) p += type[i] == 1;
    sprite_pose(t, i, pose + k * POSE_FLOATS);
    if (statics) sprite_static(t, i, stat + k * STATIC_FLOATS, 1.0 - (double)(k + 1) * invDepthDenom);
    if (withGbuf) {
      int32_t z = 0;
      const uint32_t word = gbuf_row_word(&gc, i, &z, withBands);
      if (withBands) gbuf_band(z, &lastZ, &band);
      gc.dst[k * GBUF_FLOATS] = (float)(int32_t)word;
      gc.dst[k * GBUF_FLOATS + 1] = (float)(int32_t)band;
      gc.dst[k * GBUF_FLOATS + 2] = gbuf_row_foot(&gc, i);
    }
  }
  *particles = p;
  return n;
}

/* pack_scatter() for the two streams, with both always: a listed frame's order may have moved, so its
   statics are never known to be current. E-444: withGbuf and withBands as pack_split's, the bands made after the
   scatter (gbuf_bands_from_z). */
INLINE uint32_t pack_split_scatter(const uint32_t *t, uint32_t indices, uint32_t count, uint32_t cap,
                                   double invDepthDenom, float *pose, float *stat, uint32_t typeByte,
                                   uint32_t *particles, uint32_t invByte, uint32_t rowCount, const uint32_t *G,
                                   const int withGbuf, const int withBands) {
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  const uint32_t *idx = (const uint32_t *)(uintptr_t)indices;
  uint32_t *inv = (uint32_t *)(uintptr_t)invByte;
  const uint32_t n = count < cap ? count : cap;
  for (uint32_t i = 0; i < rowCount; i++) inv[i] = 0xffffffffu;
  for (uint32_t k = 0; k < n; k++) {
    const uint32_t r = idx[k];
    if (r >= rowCount || inv[r] != 0xffffffffu) return 0xffffffffu;
    inv[r] = k;
  }
  GbufCols gc;
  if (withGbuf) gbuf_cols(G, &gc, withBands);
  uint32_t p = 0;
  for (uint32_t i = 0; i < rowCount; i++) {
    const uint32_t k = inv[i];
    if (k == 0xffffffffu) continue;
    if (type) p += type[i] == 1;
    sprite_pose(t, i, pose + k * POSE_FLOATS);
    sprite_static(t, i, stat + k * STATIC_FLOATS, 1.0 - (double)(k + 1) * invDepthDenom);
    if (withGbuf) {
      int32_t z = 0;
      gc.dst[k * GBUF_FLOATS] = (float)(int32_t)gbuf_row_word(&gc, i, &z, withBands);
      gc.dst[k * GBUF_FLOATS + 1] = (float)z;
      gc.dst[k * GBUF_FLOATS + 2] = gbuf_row_foot(&gc, i);
    }
  }
  if (withBands) gbuf_bands_from_z(gc.dst, n);
  *particles = p;
  return n;
}

/* E-162: a painter-sorted frame whose order moved while its statics held. Each drawn row's pose goes to its draw
   slot, and its slot pair: the row, as a float (exact under 2^24), and the depth the split pack writes at that slot,
   the one static that follows the order. With statics set, every queue row's statics go to its row (the queue's
   order, not the draw order; drawn or not, so a row a later frame draws holds its own), INDEXED_STATIC_FLOATS a row:
   the 11 of sprite_static, their depth term 0, and a zero, so a row is three RGBA texels of the texture the vertex
   shader fetches them from. The draw slots' statics are statics[slots[2k]]. Refuses, as the scatter does, indices
   that are not distinct rows below rowCount. */
#define INDEXED_STATIC_FLOATS 12
/* E-186: a slot is its statics row alone. Every batch that reads the slot stream draws without a depth test, so the
   slot's depth was never read; invDepthDenom stays in the exports' signatures and goes unused. */
#define SLOT_FLOATS 1

/* E-444: withGbuf and withBands as pack_split_scatter's. */
INLINE uint32_t pack_indexed_scatter(const uint32_t *t, uint32_t indices, uint32_t count, uint32_t cap,
                                     double invDepthDenom, float *pose, float *slots, float *stat, uint32_t typeByte,
                                     uint32_t *particles, uint32_t invByte, uint32_t rowCount, int statics,
                                     const uint32_t *G, const int withGbuf, const int withBands) {
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  const uint32_t *idx = (const uint32_t *)(uintptr_t)indices;
  uint32_t *inv = (uint32_t *)(uintptr_t)invByte;
  const uint32_t n = count < cap ? count : cap;
  for (uint32_t i = 0; i < rowCount; i++) inv[i] = 0xffffffffu;
  for (uint32_t k = 0; k < n; k++) {
    const uint32_t r = idx[k];
    if (r >= rowCount || inv[r] != 0xffffffffu) return 0xffffffffu;
    inv[r] = k;
  }
  GbufCols gc;
  if (withGbuf) gbuf_cols(G, &gc, withBands);
  uint32_t p = 0;
  for (uint32_t i = 0; i < rowCount; i++) {
    if (statics) {
      float *d = stat + i * INDEXED_STATIC_FLOATS;
      sprite_static(t, i, d, 0.0);
      d[11] = 0;
    }
    const uint32_t k = inv[i];
    if (k == 0xffffffffu) continue;
    if (type) p += type[i] == 1;
    sprite_pose(t, i, pose + k * POSE_FLOATS);
    slots[k * SLOT_FLOATS] = (float)i;
    if (withGbuf) {
      int32_t z = 0;
      gc.dst[k * GBUF_FLOATS] = (float)(int32_t)gbuf_row_word(&gc, i, &z, withBands);
      gc.dst[k * GBUF_FLOATS + 1] = (float)z;
      gc.dst[k * GBUF_FLOATS + 2] = gbuf_row_foot(&gc, i);
    }
  }
  if (withBands) gbuf_bands_from_z(gc.dst, n);
  (void)invDepthDenom;
  *particles = p;
  return n;
}

/* E-177: a split frame whose statics stay with their key, so only the ones that changed go to the GPU. Each drawn row's
   pose goes to its draw slot, and its slot pair: its key's row of the statics texture, as a float, and the depth the
   split pack writes at that slot. The key is the queue's key column: a sprite row's entity, with KEY_CHANGED when the emit
   found its statics changed since the emit before (preRenderEmit.c), so the renderer's copy needs them; the pass reads
   nothing per key. A row without one (KEY_NONE, or a key at or past keyBase) takes keyBase + its draw slot and always
   sends its statics.
   What goes up is the indexed frame's statics (INDEXED_STATIC_FLOATS: sprite_static's, the depth term 0, a zero), as an
   update of KEYED_ROW_WORDS u32 (the statics, then the key). results[0] is 0 (the split packs' particle count; N-414:
   the keyed pack's went with E-191's shadow terms), results[1] the update count. E-189: a key with KEY_TEX_ONLY too changed its texture alone (an animation's frame): with texUpdates it
   goes up as a texture update of KEYED_TEX_WORDS (its row, then the texture as the float bits the statics hold), the
   count at results[2]; without, as an update like any other.
   E-492: `held` (KEYED_HELD_WORDS u32 a key, for every key a frame can write: keyBase + its rows) holds the words the
   renderer's statics hold, as the updates the renderer took left them: rows first, then texture words, in their order
   (staticsScatterGl.js and staticsScatterGpu.js land them so). A row that would go up is compared with its key's words
   there: none differs, and nothing goes up (a mark the renderer already took: pre-render marks a change until the
   renderer draws past its frame, so most go up in two frames; a keyless slot whose row holds what it held); only the
   texture word, and with texUpdates it goes up as a texture update; else as an update. A texture-only row goes up only
   when its word differs. The caller zeroes `held` with the statics (both start at zeros).
   E-361: with `heldTex` (DX-GPUANIM phase 4: two u32 a key, the same keys; 0: none), the texture word the statics hold
   is there and not in the held words' INDEXED_TEX_WORD, which then go stale: every compare of a texture word reads it,
   and every texture word the pack sends lands there; word 4 likewise, beside it.
   DX-GPUANIM phase 4: a texture update is KEYED_TEX_WORDS (its row, then words 4 and 6): a record row's record (its
   clock's start and loop, the record word), a texture row's depth term (0) and texture. A row's record sends as its
   texture did: alone when its words 4 and 6 alone differ. A texture-only mark (an animation's frame: 3 300 to 3 700 a frame in Predator crowd
   2.5 light3d) then reads one word of a dense array instead of a held row 48 bytes a key apart, a miss each where the
   frame finds them out of the caches (about 100 ns a mark). The updates are the same. */
#define KEYED_ROW_WORDS 16
#define KEYED_TEX_WORDS 3
#define KEYED_HELD_WORDS 12
#define KEY_NONE 0xffffffffu
#define KEY_CHANGED 0x80000000u
#define KEY_TEX_ONLY 0x40000000u
#define KEY_FLAGS (KEY_CHANGED | KEY_TEX_ONLY)
/* E-514: the word of an indexed statics row that holds its texture (sprite_static's d[6]); E-492: a keyed update's too. */
#define INDEXED_TEX_WORD 6
/* DX-GPUANIM phase 4: the word of a statics row that holds a record's start (the indexed rows' depth term, 0). */
#define INDEXED_START_WORD 4
#define RECORD_WORDS ((1u << INDEXED_TEX_WORD) | (1u << INDEXED_START_WORD))

/* E-514: which of a statics row's 12 words (s0, s1, s2) differ from the row at b, a bit a word. */
INLINE uint32_t statics_diff(const v128_t s0, const v128_t s1, const v128_t s2, const uint32_t *b) {
  const uint32_t m0 = (uint32_t)wasm_i32x4_bitmask(wasm_i32x4_ne(s0, wasm_v128_load(b)));
  const uint32_t m1 = (uint32_t)wasm_i32x4_bitmask(wasm_i32x4_ne(s1, wasm_v128_load(b + 4)));
  const uint32_t m2 = (uint32_t)wasm_i32x4_bitmask(wasm_i32x4_ne(s2, wasm_v128_load(b + 8)));
  return m0 | (m1 << 4) | (m2 << 8);
}

/* E-387: with withGbuf, each drawn instance's G-buffer words from the key column and the block at G (GB_*, defined with
   the split pack above, whose E-444 forms write the same words from the collector's columns). E-455: results[3] says
   whether any slot's words differ from what its place held (the frame before's words, where that frame wrote them
   there too), so the renderer leaves its copy, and the buffers that hold it, as they are when none does. */

/* E-193: the columns a keyed pack's sends read and the lists they write (keyed_send, keyed_send_marked), with their
   counts: a local of pack_keyed, so its fields stay in registers. */
typedef struct {
  const float *SX, *SY, *AX, *AY, *A, *TMX, *TMY;
  const uint32_t *TINT, *TOU, *TOV;
  const uint16_t *TEX;
  /* DX-GPUANIM phase 4: the record columns (0: a queue without them), and the keys that may carry one (the entities':
     the emit writes a record on a marked sprite row alone, so any other row's slot may hold a stale one). */
  const uint32_t *AS, *AW;
  uint32_t recordKeys;
  const uint8_t *GF, *GS;
  uint32_t selfN, entities;
  uint32_t *updates, *texUpdates, *held;
  /* E-361: where a key's held texture word is, key s at heldTex[s * texStride]: the dense array (stride 2), or the held
     words' INDEXED_TEX_WORD (stride KEYED_HELD_WORDS) without one. DX-GPUANIM phase 4: its word 4 at heldW4[s * texStride]
     (the dense array's second word, or the held words' INDEXED_START_WORD). */
  uint32_t *heldTex, *heldW4;
  uint32_t texStride;
  uint32_t u, tu;
  /* DX-ONEPATH: the least and the greatest key sent this frame (an update or a texture update; kmin > kmax: none), the
     range a dense rewrite of the statics would cover (keyed_held_merge). */
  uint32_t kmin, kmax;
  /* DX-ONEPATH: the records (updates and texture updates) the frame may list (past them a send goes into the held words
     alone, and the frame's statics go up densely), the sends past them, and the texture rows (STATICS_ROW_KEYS keys
     each) whose held words' texture words are stale (a bit each; 0: none kept), which keyed_held_merge puts back. */
  uint32_t limit, over;
  uint32_t *stale;
} KeyedSends;

/* DX-ONEPATH: the keys of a texture row of the statics (spriteIndexed.js STATICS_TEX_ROW), and its log2. */
#define STATICS_ROW_KEYS 1024u
#define STATICS_ROW_SHIFT 10u

/* DX-ONEPATH: key s's texture row's held words now hold a texture word older than its held texture words'. */
INLINE void mark_stale(KeyedSends *c, uint32_t s) {
  if (c->stale) {
    const uint32_t r = s >> STATICS_ROW_SHIFT;
    c->stale[r >> 5] |= 1u << (r & 31u);
  }
}

/* Queue row i's statics for key s (`raw` its key word), sent as E-492 says: nothing where the held words have them all,
   a texture update where its texture word alone differs (with room for them), else an update, which the held words
   take. sprite_static's words in the indexed order: scale, anchor; the depth term 0, the packed tint, the texture, the
   tile multiplier's x; its y, the tile offsets, and (E-455 step 3) with the words the slot's G-buffer word, in every
   form that has them, so the texture holds each slot's current word whatever form drew it last; else a zero. */
/* DX-GPUANIM phase 4: row i's words 4 and 6, its record's where it has one (out[0], out[1]), else 0 and its texture's
   float bits. */
INLINE void record_words(const KeyedSends *c, uint32_t i, uint32_t s, uint32_t *out) {
  const uint32_t aw = c->AW && s < c->recordKeys ? c->AW[i] : 0u;
  if (aw) {
    out[0] = c->AS[i];
    out[1] = aw;
    return;
  }
  const float texF = (float)c->TEX[i];
  out[0] = 0u;
  __builtin_memcpy(out + 1, &texF, 4);
}

/* DX-ONEPATH step 1(c): with sendAll (a constant: the _all exports), the row goes as an update with no compare and the
   held words are neither read nor written: the worker that packs is not the one whose GPU takes the frame (pre-render,
   preRender.packGpuSprites 'preRender'), and every row marked since the frame that GPU last drew goes again. */
INLINE void keyed_send(KeyedSends *c, uint32_t i, uint32_t raw, uint32_t s, const int withGbuf, const int sendAll) {
  float slotWord = 0.0f;
  if (withGbuf) {
    const uint32_t e = raw & ~KEY_FLAGS;
    if (raw != KEY_NONE && e < c->entities) {
      slotWord = (float)(e % 65535u + 1u + ((uint32_t)(c->GF[e] & 63u) << 16)
                         + (e < c->selfN ? (uint32_t)(c->GS[e] & 3u) << 22 : 0u));
    }
  }
  uint32_t rec[2];
  record_words(c, i, s, rec);
  const v128_t s0 = wasm_f32x4_make(c->SX[i], c->SY[i], c->AX[i], c->AY[i]);
  const v128_t s1 = wasm_i32x4_make((int32_t)rec[0], (int32_t)packed_tint((double)c->A[i], c->TINT[i]), (int32_t)rec[1],
                                    (int32_t)wasm_i32x4_extract_lane(wasm_f32x4_splat(c->TMX[i]), 0));
  const v128_t s2 = wasm_f32x4_make(c->TMY[i], (float)((double)c->TOU[i] * TILE_OFF_SCALE),
                                    (float)((double)c->TOV[i] * TILE_OFF_SCALE), slotWord);
  if (sendAll) {
    uint32_t *up = c->updates + c->u * KEYED_ROW_WORDS;
    wasm_v128_store(up, s0);
    wasm_v128_store(up + 4, s1);
    wasm_v128_store(up + 8, s2);
    wasm_v128_store(up + 12, wasm_i32x4_make((int32_t)s, 0, 0, 0));
    c->u++;
    return;
  }
  /* E-492: what the statics hold for this key decides what goes up. E-361: its texture word from heldTex; DX-GPUANIM
     phase 4: its word 4 from heldW4. */
  uint32_t *h = c->held + s * KEYED_HELD_WORDS;
  uint32_t *ht = c->heldTex + s * c->texStride;
  uint32_t *h4 = c->heldW4 + s * c->texStride;
  const uint32_t diff = (statics_diff(s0, s1, s2, h) & ~RECORD_WORDS)
                        | ((uint32_t)(*ht != rec[1]) << INDEXED_TEX_WORD) | ((uint32_t)(*h4 != rec[0]) << INDEXED_START_WORD);
  if (!diff) return;
  c->kmin = s < c->kmin ? s : c->kmin;
  c->kmax = s > c->kmax ? s : c->kmax;
  const int listed = c->u + c->tu < c->limit;
  c->over += (uint32_t)!listed;
  if (c->texUpdates && (diff & ~RECORD_WORDS) == 0) {
    if (listed) {
      uint32_t *tx = c->texUpdates + c->tu * KEYED_TEX_WORDS;
      tx[0] = s;
      tx[1] = rec[0];
      tx[2] = rec[1];
      c->tu++;
    } else {
      /* DX-ONEPATH: past the records the held texture words take it now (a listed one's take it after the rows). */
      *ht = rec[1];
      *h4 = rec[0];
      mark_stale(c, s);
    }
    return;
  }
  if (listed) {
    uint32_t *up = c->updates + c->u * KEYED_ROW_WORDS;
    wasm_v128_store(up, s0);
    wasm_v128_store(up + 4, s1);
    wasm_v128_store(up + 8, s2);
    wasm_v128_store(up + 12, wasm_i32x4_make((int32_t)s, 0, 0, 0));
    c->u++;
  }
  wasm_v128_store(h, s0);
  wasm_v128_store(h + 4, s1);
  wasm_v128_store(h + 8, s2);
  *ht = rec[1];
  *h4 = rec[0];
}

/* A marked row (KEY_CHANGED, its key s below keyBase): E-189's texture alone where its key says so and there is room for
   texture updates (E-492: only a texture the statics do not hold; the held words take it after the frame's rows, as the
   renderer does; E-361: the held texture word, heldTex), else keyed_send. */
INLINE void keyed_send_marked(KeyedSends *c, uint32_t i, uint32_t raw, uint32_t s, const int withGbuf, const int sendAll) {
  if (c->texUpdates && (raw & KEY_TEX_ONLY)) {
    /* DX-GPUANIM phase 4: a record's words, or the texture's (word 4 then 0). */
    uint32_t rec[2];
    record_words(c, i, s, rec);
    if (sendAll) {
      uint32_t *tx = c->texUpdates + c->tu * KEYED_TEX_WORDS;
      tx[0] = s;
      tx[1] = rec[0];
      tx[2] = rec[1];
      c->tu++;
      return;
    }
    if (c->heldTex[s * c->texStride] != rec[1] || c->heldW4[s * c->texStride] != rec[0]) {
      c->kmin = s < c->kmin ? s : c->kmin;
      c->kmax = s > c->kmax ? s : c->kmax;
      if (c->u + c->tu < c->limit) {
        uint32_t *tx = c->texUpdates + c->tu * KEYED_TEX_WORDS;
        tx[0] = s;
        tx[1] = rec[0];
        tx[2] = rec[1];
        c->tu++;
      } else {
        c->heldTex[s * c->texStride] = rec[1];
        c->heldW4[s * c->texStride] = rec[0];
        mark_stale(c, s);
        c->over++;
      }
    }
    return;
  }
  keyed_send(c, i, raw, s, withGbuf, sendAll);
}

/* E-201: byRow (a constant, so each form is a copy) writes each drawn instance's queue row at rows (a u32: DX-GPUANIM
   phase 6, row | layer << 24, the layer 0 but for a piece root's instances) instead of its pose: the shader fetches the
   pose from the queue's own pose columns by that row.
   DX-GPUANIM phase 6: `pieces` (a constant, with byRow; the queue's pieces column written this frame) expands each row
   whose pieces byte is L > 0 (a piece root, preRenderEmit.c adobe_root) into L instances: the row with layers 0 to L - 1,
   each with the row's key and G-buffer words; the GPU draws each layer of the root's clip (spriteIndexed.js). The
   instances stop at cap (the rows' capacity: the slot stream, the G-buffer words and the painter's depth are sized by
   it): a row whose instances do not fit is not drawn and bit 31 of the return says one was left out; its key goes as
   any other's. A keyless row's key stays keyBase + its row ordinal (k), below keyBase + cap. Returns the instances.
   E-193: the marked rows' statics are read in the queue's order, not the painter's. The draw-order loop reads each row's
   key (and its pose, without byRow) and sets a marked row's bit in `marks` (a bit a queue row for the first markRows
   rows, zeroed here); a second loop walks the bits in the queue's order, so the statics columns and the held words (the
   keys ascend with the queue's rows) are read as streams instead of a few lines a row. In Predator light3d at crowd 2.5
   a quarter of the 41 000 drawn rows are marked (a CPU particle always is), and their gather in the painter's order was
   most of the pack's time. A row without a key takes its draw slot's key, so it goes up in the first loop; so does a
   marked row past markRows (none where markRows covers the queue). The updates then come in another order than the
   draw order: the rows without a key first, then the marked rows by queue row, a row listed twice once. The same
   texture: a key has one row of statics a frame. E-361: `heldTex`, the held texture words (0: in the held words).
   DX-ONEPATH: with `extra` (0: none), extra[0] says whether the instance stream changed: in the byRow forms, whether a row
   word or a slot this pack wrote differs from what its place held (the pack before's, which the renderer uploaded: it
   compares the old word as it writes the new one, the line in its cache either way); always 1 in the pose forms, whose
   poses move. extra[1] and extra[2] are the least and the greatest key sent as an update or a texture update
   (0xffffffff and 0: none), the range a dense rewrite of the statics covers. extra[4] (in) is the records the frame may
   list, updates and texture updates together: past them a send goes into the held words alone (a texture word into the
   held texture words at once), extra[3] counts those, and the caller rewrites the frame's statics densely (which it does
   past a share anyway: the records it would not use are not written). From extra[EXTRA_STALE] on, a bit a texture row
   of the statics (STATICS_ROW_KEYS keys) whose held words' texture words are older than the held texture words (E-361:
   a texture update lands in those alone), for keyed_held_merge. */
#define EXTRA_STALE 16
INLINE uint32_t pack_keyed(const uint32_t *t, const uint32_t *key, uint32_t indices, uint32_t count, uint32_t cap,
                           double invDepthDenom, float *pose, float *slots, uint32_t keyBase, uint32_t *updates,
                           uint32_t *results, uint32_t *texUpdates, uint32_t *held, uint32_t *heldTex, uint32_t *marks,
                           uint32_t markRows, uint32_t *rows, const int byRow, const uint32_t *G, const int withGbuf,
                           const int withBands, const int gbufStatics, uint32_t recordKeys, const int pieces,
                           uint32_t *extra, const int sendAll) {
  float *GW = withGbuf ? (float *)(uintptr_t)G[GB_DST] : 0;
  const uint8_t *GF = withGbuf ? (const uint8_t *)(uintptr_t)G[GB_FLAGS] : 0;
  const uint8_t *GS = withGbuf ? (const uint8_t *)(uintptr_t)G[GB_SELF] : 0;
  const uint32_t selfN = GS ? G[GB_SELF_N] : 0;
  const int16_t *GZ = withBands ? (const int16_t *)(uintptr_t)G[GB_ZINDEX] : 0;
  const uint32_t entities = withGbuf ? G[GB_ENTITIES] : 0;
  uint32_t band = 0;
  int32_t lastZ = -32769;
  uint32_t gbufChanged = 0;
  const uint32_t *idx = (const uint32_t *)(uintptr_t)indices;
  KeyedSends c;
  c.SX = F32(t, COL_SCALE_X);
  c.SY = F32(t, COL_SCALE_Y);
  c.AX = F32(t, COL_ANCHOR_X);
  c.AY = F32(t, COL_ANCHOR_Y);
  c.A = F32(t, COL_ALPHA);
  c.TMX = F32(t, COL_TILE_MUL_X);
  c.TMY = F32(t, COL_TILE_MUL_Y);
  c.TINT = U32(t, COL_TINT);
  c.TOU = U32(t, COL_TILE_OFF_U);
  c.TOV = U32(t, COL_TILE_OFF_V);
  c.TEX = U16(t, COL_TEXTURE);
  c.AS = t[COL_ANIM_START] ? U32(t, COL_ANIM_START) : 0;
  c.AW = t[COL_ANIM_WORD] && t[COL_ANIM_START] ? U32(t, COL_ANIM_WORD) : 0;
  c.recordKeys = recordKeys;
  c.GF = GF;
  c.GS = GS;
  c.selfN = selfN;
  c.entities = entities;
  c.updates = updates;
  c.texUpdates = texUpdates;
  c.held = held;
  c.heldTex = sendAll ? 0 : heldTex ? heldTex : held + INDEXED_TEX_WORD;
  c.heldW4 = sendAll ? 0 : heldTex ? heldTex + 1 : held + INDEXED_START_WORD;
  c.texStride = heldTex ? 2u : KEYED_HELD_WORDS;
  c.u = 0;
  c.tu = 0;
  c.kmin = 0xffffffffu;
  c.kmax = 0;
  c.limit = extra ? extra[4] : 0xffffffffu;
  c.over = 0;
  c.stale = extra && heldTex ? extra + EXTRA_STALE : 0;
  const uint32_t words = (markRows + 31u) >> 5;
  __builtin_memset(marks, 0, words * 4u);
  const uint32_t n = count < cap ? count : cap;
  uint32_t out = n;
  /* DX-ONEPATH: the slots as the words they hold (read and written through this one type), and the bits of the row words
     and slots that differ from the ones their places held. */
  uint32_t *const slotBits = (uint32_t *)slots;
  uint32_t streamDiff = byRow ? 0u : 1u;
  if (pieces) {
    /* DX-GPUANIM phase 6: the loop below's, a row L instances (L = its pieces byte, 1 where it is 0). */
    const uint8_t *P = U8(t, COL_PIECES);
    uint32_t m = 0;
    uint32_t dropped = 0;
    for (uint32_t k = 0; k < n; k++) {
      const uint32_t i = indices ? idx[k] : k;
      const uint32_t raw = key[i];
      uint32_t s = raw & ~KEY_FLAGS;
      if (s >= keyBase) {
        s = keyBase + k;
        keyed_send(&c, i, raw, s, withGbuf, sendAll);
      } else if (raw & KEY_CHANGED) {
        if (i < markRows) marks[i >> 5] |= 1u << (i & 31u);
        else keyed_send_marked(&c, i, raw, s, withGbuf, sendAll);
      }
      const uint32_t layers = P[i];
      const uint32_t width = layers ? layers : 1u;
      if (m + width > cap) {
        dropped = 1;
        continue;
      }
      float fw = 0.0f;
      float fb = 0.0f;
      if (withGbuf && !gbufStatics) {
        const uint32_t e = raw & ~KEY_FLAGS;
        uint32_t word = 0;
        int32_t z = 0;
        if (raw != KEY_NONE && e < entities) {
          word = e % 65535u + 1u + ((uint32_t)(GF[e] & 63u) << 16) + (e < selfN ? (uint32_t)(GS[e] & 3u) << 22 : 0u);
          if (withBands) z = GZ[e];
        }
        if (withBands && z != lastZ) {
          if (lastZ != -32769 && band < GBUF_MAX_BANDS - 1) band++;
          lastZ = z;
        }
        fw = (float)word;
        fb = (float)band;
      }
      const float fs = (float)s;
      uint32_t fsBits;
      __builtin_memcpy(&fsBits, &fs, 4);
      for (uint32_t j = 0; j < width; j++) {
        const uint32_t word = i | (j << 24);
        streamDiff |= (rows[m + j] ^ word) | (slotBits[(m + j) * SLOT_FLOATS] ^ fsBits);
        rows[m + j] = word;
        slotBits[(m + j) * SLOT_FLOATS] = fsBits;
        if (withGbuf && !gbufStatics) {
          float *gw = GW + (m + j) * GBUF_FLOATS;
          gbufChanged |= (uint32_t)(gw[0] != fw) | (uint32_t)(gw[1] != fb);
          gw[0] = fw;
          gw[1] = fb;
          gw[2] = GBUF_FOOT_NONE;
        }
      }
      m += width;
    }
    out = m | (dropped << 31);
  }
  /* A row an instance (none in the pieces form: a constant, so this loop is not in its copy). */
  const uint32_t plainRows = pieces ? 0u : n;
  for (uint32_t k = 0; k < plainRows; k++) {
    const uint32_t i = indices ? idx[k] : k;
    if (byRow) {
      streamDiff |= rows[k] ^ i;
      rows[k] = i;
    } else {
      sprite_pose(t, i, pose + k * POSE_FLOATS);
    }
    const uint32_t raw = key[i];
    uint32_t s = raw & ~KEY_FLAGS;
    if (s >= keyBase) {
      s = keyBase + k;
      keyed_send(&c, i, raw, s, withGbuf, sendAll);
    } else if (raw & KEY_CHANGED) {
      if (i < markRows) marks[i >> 5] |= 1u << (i & 31u);
      else keyed_send_marked(&c, i, raw, s, withGbuf, sendAll);
    }
    const float fs = (float)s;
    uint32_t fsBits;
    __builtin_memcpy(&fsBits, &fs, 4);
    if (byRow) streamDiff |= slotBits[k * SLOT_FLOATS] ^ fsBits;
    slotBits[k * SLOT_FLOATS] = fsBits;
    if (withGbuf && !gbufStatics) {
      const uint32_t e = raw & ~KEY_FLAGS;
      uint32_t word = 0;
      int32_t z = 0;
      if (raw != KEY_NONE && e < entities) {
        word = e % 65535u + 1u + ((uint32_t)(GF[e] & 63u) << 16) + (e < selfN ? (uint32_t)(GS[e] & 3u) << 22 : 0u);
        if (withBands) z = GZ[e];
      }
      if (withBands && z != lastZ) {
        if (lastZ != -32769 && band < GBUF_MAX_BANDS - 1) band++;
        lastZ = z;
      }
      float *gw = GW + k * GBUF_FLOATS;
      const float fw = (float)word;
      const float fb = (float)band;
      /* The word and the band; the foot is always GBUF_FOOT_NONE here, and the renderer takes the answer only after a
         frame drawn keyed with the words (which wrote the same foot). */
      gbufChanged |= (uint32_t)(gw[0] != fw) | (uint32_t)(gw[1] != fb);
      gw[0] = fw;
      gw[1] = fb;
      gw[2] = GBUF_FOOT_NONE;
    }
  }
  /* E-193: the marked rows, in the queue's order. */
  for (uint32_t w = 0; w < words; w++) {
    uint32_t bits = marks[w];
    while (bits) {
      const uint32_t i = (w << 5) | (uint32_t)__builtin_ctz(bits);
      bits &= bits - 1u;
      const uint32_t raw = key[i];
      keyed_send_marked(&c, i, raw, raw & ~KEY_FLAGS, withGbuf, sendAll);
    }
  }
  /* E-492: the renderer lands the texture words after the rows (staticsScatterGl.js's second draw, staticsScatterGpu.js's
     second dispatch), and so do the held words (E-361: the held texture words). A key's rows in a frame carry the same
     statics (it has one row of them), so a later row of a key whose texture word went up sends that word again at most. */
  const uint32_t tu = c.tu;
  uint32_t *const ht = c.heldTex;
  uint32_t *const h4 = c.heldW4;
  const uint32_t stride = c.texStride;
  for (uint32_t j = 0; !sendAll && j < tu; j++) {
    const uint32_t *tx = texUpdates + j * KEYED_TEX_WORDS;
    h4[tx[0] * stride] = tx[1];
    ht[tx[0] * stride] = tx[2];
    mark_stale(&c, tx[0]);
  }
  results[0] = 0;
  results[1] = c.u;
  results[2] = tu;
  if (withGbuf) results[3] = gbufChanged;
  if (extra) {
    extra[0] = streamDiff != 0;
    extra[1] = c.kmin;
    extra[2] = c.kmax;
    extra[3] = c.over;
  }
  return out;
}

/* The keyed pack without the G-buffer words. E-387's forms with the words are other exports (pack_keyed_gbuf_forms), so
   this one's code stays its own copy (with the words' forms in the same export, the plain pack ran 7.8 % slower). */
INLINE uint32_t pack_keyed_forms(const uint32_t *t, const uint32_t *key, uint32_t indices, uint32_t count, uint32_t cap,
                                 double invDepthDenom, float *pose, float *slots, uint32_t keyBase, uint32_t *updates,
                                 uint32_t *results, uint32_t *texUpdates, uint32_t *held, uint32_t *heldTex,
                                 uint32_t *marks, uint32_t markRows, uint32_t *rows, const int byRow, uint32_t recordKeys,
                                 const int pieces, uint32_t *extra, const int sendAll) {
  return pack_keyed(t, key, indices, count, cap, invDepthDenom, pose, slots, keyBase, updates, results, texUpdates, held,
                    heldTex, marks, markRows, rows, byRow, 0, 0, 0, 0, recordKeys, pieces, extra, sendAll);
}

/* E-387: the keyed pack's forms with the G-buffer words (the block at G), each a copy of its own: with the words' bands
   (a zIndex column in the block) or without. E-455 step 3: gbufStatics (without bands) writes a slot's word into its
   statics update instead of each drawn instance's words; with bands it is ignored. */
INLINE uint32_t pack_keyed_gbuf_forms(const uint32_t *t, const uint32_t *key, uint32_t indices, uint32_t count,
                                      uint32_t cap, double invDepthDenom, float *pose, float *slots, uint32_t keyBase,
                                      uint32_t *updates, uint32_t *results, uint32_t *texUpdates, uint32_t *held,
                                      uint32_t *heldTex, uint32_t *marks, uint32_t markRows, uint32_t *rows,
                                      const int byRow, const uint32_t *G, const int gbufStatics, uint32_t recordKeys,
                                      const int pieces, uint32_t *extra, const int sendAll) {
  if (G[GB_ZINDEX]) {
    return pack_keyed(t, key, indices, count, cap, invDepthDenom, pose, slots, keyBase, updates, results, texUpdates,
                      held, heldTex, marks, markRows, rows, byRow, G, 1, 1, 0, recordKeys, pieces, extra, sendAll);
  }
  return pack_keyed(t, key, indices, count, cap, invDepthDenom, pose, slots, keyBase, updates, results, texUpdates, held,
                    heldTex, marks, markRows, rows, byRow, G, 1, 0, gbufStatics, recordKeys, pieces, extra, sendAll);
}

__attribute__((export_name("pack_sprites")))
uint32_t pack_sprites(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                      uint32_t dst, uint32_t typeByte, uint32_t particlesOut) {
  return pack((const uint32_t *)(uintptr_t)table, indices, count, cap, invDepthDenom,
              (float *)(uintptr_t)dst, typeByte, (uint32_t *)(uintptr_t)particlesOut, 0, 0, 0);
}

__attribute__((export_name("pack_casters")))
uint32_t pack_casters(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                      uint32_t dst, uint32_t typeByte, uint32_t particlesOut) {
  return pack((const uint32_t *)(uintptr_t)table, indices, count, cap, invDepthDenom,
              (float *)(uintptr_t)dst, typeByte, (uint32_t *)(uintptr_t)particlesOut, 1, 0, 0);
}

__attribute__((export_name("pack_sprites_scatter")))
uint32_t pack_sprites_scatter(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                              uint32_t dst, uint32_t typeByte, uint32_t particlesOut, uint32_t invByte, uint32_t rowCount) {
  return pack_scatter((const uint32_t *)(uintptr_t)table, indices, count, cap, invDepthDenom,
                      (float *)(uintptr_t)dst, typeByte, (uint32_t *)(uintptr_t)particlesOut, invByte, rowCount, 0, 0, 0);
}

__attribute__((export_name("pack_casters_scatter")))
uint32_t pack_casters_scatter(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                              uint32_t dst, uint32_t typeByte, uint32_t particlesOut, uint32_t invByte, uint32_t rowCount) {
  return pack_scatter((const uint32_t *)(uintptr_t)table, indices, count, cap, invDepthDenom,
                      (float *)(uintptr_t)dst, typeByte, (uint32_t *)(uintptr_t)particlesOut, invByte, rowCount, 1, 0, 0);
}

/* E-82b: the pose stream at dstPose, and the statics at dstStatic unless it is 0. */
__attribute__((export_name("pack_sprites_split")))
uint32_t pack_sprites_split(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                            uint32_t dstPose, uint32_t dstStatic, uint32_t typeByte, uint32_t particlesOut) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  float *pose = (float *)(uintptr_t)dstPose;
  float *stat = (float *)(uintptr_t)dstStatic;
  uint32_t *particles = (uint32_t *)(uintptr_t)particlesOut;
  if (dstStatic) return pack_split(t, indices, count, cap, invDepthDenom, pose, stat, typeByte, particles, 1, 0, 0, 0);
  return pack_split(t, indices, count, cap, invDepthDenom, pose, stat, typeByte, particles, 0, 0, 0, 0);
}

/* E-444: pack_sprites_split with each drawn instance's G-buffer words too, the block at gbufByte (GB_WORDS u32), its
   forms each a copy: with the statics or without, with the bands (a zIndex column in the block) or without. Exports of
   their own, so the plain pack keeps the code it had (E-387: the keyed pack ran 7.8 % slower with its words' forms in
   the same export). */
__attribute__((export_name("pack_sprites_split_gbuf")))
uint32_t pack_sprites_split_gbuf(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                                 uint32_t dstPose, uint32_t dstStatic, uint32_t typeByte, uint32_t particlesOut,
                                 uint32_t gbufByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  float *pose = (float *)(uintptr_t)dstPose;
  float *stat = (float *)(uintptr_t)dstStatic;
  uint32_t *particles = (uint32_t *)(uintptr_t)particlesOut;
  const uint32_t *G = (const uint32_t *)(uintptr_t)gbufByte;
  if (dstStatic) {
    if (G[GB_ZINDEX]) return pack_split(t, indices, count, cap, invDepthDenom, pose, stat, typeByte, particles, 1, G, 1, 1);
    return pack_split(t, indices, count, cap, invDepthDenom, pose, stat, typeByte, particles, 1, G, 1, 0);
  }
  if (G[GB_ZINDEX]) return pack_split(t, indices, count, cap, invDepthDenom, pose, stat, typeByte, particles, 0, G, 1, 1);
  return pack_split(t, indices, count, cap, invDepthDenom, pose, stat, typeByte, particles, 0, G, 1, 0);
}

__attribute__((export_name("pack_sprites_split_scatter")))
uint32_t pack_sprites_split_scatter(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap,
                                    double invDepthDenom, uint32_t dstPose, uint32_t dstStatic, uint32_t typeByte,
                                    uint32_t particlesOut, uint32_t invByte, uint32_t rowCount) {
  return pack_split_scatter((const uint32_t *)(uintptr_t)table, indices, count, cap, invDepthDenom,
                            (float *)(uintptr_t)dstPose, (float *)(uintptr_t)dstStatic, typeByte,
                            (uint32_t *)(uintptr_t)particlesOut, invByte, rowCount, 0, 0, 0);
}

/* E-444: pack_sprites_split_scatter with each drawn instance's G-buffer words too, the block at gbufByte; with the bands
   or without. */
__attribute__((export_name("pack_sprites_split_scatter_gbuf")))
uint32_t pack_sprites_split_scatter_gbuf(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap,
                                         double invDepthDenom, uint32_t dstPose, uint32_t dstStatic, uint32_t typeByte,
                                         uint32_t particlesOut, uint32_t invByte, uint32_t rowCount, uint32_t gbufByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  float *pose = (float *)(uintptr_t)dstPose;
  float *stat = (float *)(uintptr_t)dstStatic;
  uint32_t *particles = (uint32_t *)(uintptr_t)particlesOut;
  const uint32_t *G = (const uint32_t *)(uintptr_t)gbufByte;
  if (G[GB_ZINDEX]) {
    return pack_split_scatter(t, indices, count, cap, invDepthDenom, pose, stat, typeByte, particles, invByte, rowCount,
                              G, 1, 1);
  }
  return pack_split_scatter(t, indices, count, cap, invDepthDenom, pose, stat, typeByte, particles, invByte, rowCount, G,
                            1, 0);
}

/* E-162: the pose and slot streams at dstPose and dstSlots, and every row's statics in row order at dstStatic unless it
   is 0. */
__attribute__((export_name("pack_sprites_indexed_scatter")))
uint32_t pack_sprites_indexed_scatter(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap,
                                      double invDepthDenom, uint32_t dstPose, uint32_t dstSlots, uint32_t dstStatic,
                                      uint32_t typeByte, uint32_t particlesOut, uint32_t invByte, uint32_t rowCount) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  float *pose = (float *)(uintptr_t)dstPose;
  float *slots = (float *)(uintptr_t)dstSlots;
  float *stat = (float *)(uintptr_t)dstStatic;
  uint32_t *particles = (uint32_t *)(uintptr_t)particlesOut;
  if (dstStatic)
    return pack_indexed_scatter(t, indices, count, cap, invDepthDenom, pose, slots, stat, typeByte, particles, invByte,
                                rowCount, 1, 0, 0, 0);
  return pack_indexed_scatter(t, indices, count, cap, invDepthDenom, pose, slots, stat, typeByte, particles, invByte,
                              rowCount, 0, 0, 0, 0);
}

/* E-444: pack_sprites_indexed_scatter with each drawn instance's G-buffer words too, the block at gbufByte; with the
   statics or without, with the bands or without. */
__attribute__((export_name("pack_sprites_indexed_scatter_gbuf")))
uint32_t pack_sprites_indexed_scatter_gbuf(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap,
                                           double invDepthDenom, uint32_t dstPose, uint32_t dstSlots, uint32_t dstStatic,
                                           uint32_t typeByte, uint32_t particlesOut, uint32_t invByte, uint32_t rowCount,
                                           uint32_t gbufByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  float *pose = (float *)(uintptr_t)dstPose;
  float *slots = (float *)(uintptr_t)dstSlots;
  float *stat = (float *)(uintptr_t)dstStatic;
  uint32_t *particles = (uint32_t *)(uintptr_t)particlesOut;
  const uint32_t *G = (const uint32_t *)(uintptr_t)gbufByte;
  if (dstStatic) {
    if (G[GB_ZINDEX]) {
      return pack_indexed_scatter(t, indices, count, cap, invDepthDenom, pose, slots, stat, typeByte, particles, invByte,
                                  rowCount, 1, G, 1, 1);
    }
    return pack_indexed_scatter(t, indices, count, cap, invDepthDenom, pose, slots, stat, typeByte, particles, invByte,
                                rowCount, 1, G, 1, 0);
  }
  if (G[GB_ZINDEX]) {
    return pack_indexed_scatter(t, indices, count, cap, invDepthDenom, pose, slots, stat, typeByte, particles, invByte,
                                rowCount, 0, G, 1, 1);
  }
  return pack_indexed_scatter(t, indices, count, cap, invDepthDenom, pose, slots, stat, typeByte, particles, invByte,
                              rowCount, 0, G, 1, 0);
}

/* E-514: an indexed frame's statics at dstStatic, every row as pack_indexed_scatter writes them, and the rows that differ
   from what the renderer's copy may hold, as keyed updates, so it sends those alone instead of every row. The copy holds
   one of two bases: this buffer's own statics before this call (selfBase: its first selfRows rows), or the other buffer's
   (otherStatic, 0 for none: its first otherRows rows). A row differs when a word differs from a base that has it, and
   always from a base whose rows end before it. A row whose texture word alone differs from every base (an animation's
   frame) is a texture update (KEYED_TEX_WORDS: its row, the word); any other that differs an update (KEYED_ROW_WORDS:
   its words, then its row). Past maxUpdates of either kind the lists stop and results[2] is 1 (the renderer then takes
   every row); the statics are written all the same. results[0] counts the updates, results[1] the texture updates. */
__attribute__((export_name("diff_indexed_statics")))
uint32_t diff_indexed_statics(uint32_t table, uint32_t rowCount, uint32_t dstStatic, uint32_t selfBase, uint32_t selfRows,
                              uint32_t otherStatic, uint32_t otherRows, uint32_t updatesByte, uint32_t texUpdatesByte,
                              uint32_t maxUpdates, uint32_t resultsByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  uint32_t *stat = (uint32_t *)(uintptr_t)dstStatic;
  const uint32_t *other = (const uint32_t *)(uintptr_t)otherStatic;
  uint32_t *updates = (uint32_t *)(uintptr_t)updatesByte;
  uint32_t *tex = (uint32_t *)(uintptr_t)texUpdatesByte;
  uint32_t *results = (uint32_t *)(uintptr_t)resultsByte;
  float s[INDEXED_STATIC_FLOATS] __attribute__((aligned(16)));
  uint32_t u = 0;
  uint32_t tu = 0;
  uint32_t over = 0;
  for (uint32_t i = 0; i < rowCount; i++) {
    sprite_static(t, i, s, 0.0);
    s[11] = 0;
    const v128_t s0 = wasm_v128_load(s);
    const v128_t s1 = wasm_v128_load(s + 4);
    const v128_t s2 = wasm_v128_load(s + 8);
    uint32_t *d = stat + i * INDEXED_STATIC_FLOATS;
    if (!over) {
      uint32_t mask = 0;
      if (selfBase) mask = i < selfRows ? statics_diff(s0, s1, s2, d) : 0xfffu;
      if (other) mask |= i < otherRows ? statics_diff(s0, s1, s2, other + i * INDEXED_STATIC_FLOATS) : 0xfffu;
      if (mask == (1u << INDEXED_TEX_WORD)) {
        if (tu < maxUpdates) {
          uint32_t *tx = tex + tu * KEYED_TEX_WORDS;
          tx[0] = i;
          __builtin_memcpy(tx + 1, s + INDEXED_START_WORD, 4);
          __builtin_memcpy(tx + 2, s + INDEXED_TEX_WORD, 4);
          tu++;
        } else {
          over = 1;
        }
      } else if (mask) {
        if (u < maxUpdates) {
          uint32_t *up = updates + u * KEYED_ROW_WORDS;
          wasm_v128_store(up, s0);
          wasm_v128_store(up + 4, s1);
          wasm_v128_store(up + 8, s2);
          wasm_v128_store(up + 12, wasm_i32x4_make((int32_t)i, 0, 0, 0));
          u++;
        } else {
          over = 1;
        }
      }
    }
    wasm_v128_store(d, s0);
    wasm_v128_store(d + 4, s1);
    wasm_v128_store(d + 8, s2);
  }
  results[0] = u;
  results[1] = tu;
  results[2] = over;
  return u;
}

/* E-177: the pose and slot streams at dstPose and dstSlots, the updates at updatesByte (room for cap), the results at
   resultsByte; the queue's key column at keyByte. E-189: the texture updates at texUpdatesByte (room for cap; 0: none).
   E-492: the words the renderer's statics hold at heldByte (KEYED_HELD_WORDS u32 a key, keyBase + cap keys). E-193: at
   marksByte, room for a bit a queue row of the first markRows (scratch: the marked rows, packed in the queue's order).
   E-361: the held texture words at heldTexByte (a u32 a key, the same keys; 0: the held words keep them), last in each
   keyed export but DX-ONEPATH's: the instance stream's change and the sent keys' range at extraByte (pack_keyed's
   `extra`, three u32; 0: none), the last argument of each. */
__attribute__((export_name("pack_sprites_keyed")))
uint32_t pack_sprites_keyed(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap,
                            double invDepthDenom, uint32_t dstPose, uint32_t dstSlots, uint32_t keyBase,
                            uint32_t updatesByte, uint32_t resultsByte, uint32_t texUpdatesByte, uint32_t heldByte,
                            uint32_t marksByte, uint32_t markRows, uint32_t heldTexByte,
                            uint32_t recordKeys, uint32_t extraByte) {
  return pack_keyed_forms((const uint32_t *)(uintptr_t)table, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap,
                          invDepthDenom, (float *)(uintptr_t)dstPose, (float *)(uintptr_t)dstSlots, keyBase,
                          (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                          (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                          (uint32_t *)(uintptr_t)marksByte, markRows, 0, 0, recordKeys, 0, (uint32_t *)(uintptr_t)extraByte, 0);
}

/* E-387: pack_sprites_keyed with each drawn instance's G-buffer words too, the block at gbufByte (GB_WORDS u32). */
__attribute__((export_name("pack_sprites_keyed_gbuf")))
uint32_t pack_sprites_keyed_gbuf(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap,
                                 double invDepthDenom, uint32_t dstPose, uint32_t dstSlots, uint32_t keyBase,
                                 uint32_t updatesByte, uint32_t resultsByte, uint32_t texUpdatesByte, uint32_t heldByte,
                                 uint32_t marksByte, uint32_t markRows, uint32_t gbufByte, uint32_t heldTexByte,
                            uint32_t recordKeys, uint32_t extraByte) {
  return pack_keyed_gbuf_forms((const uint32_t *)(uintptr_t)table, (const uint32_t *)(uintptr_t)keyByte, indices, count,
                               cap, invDepthDenom, (float *)(uintptr_t)dstPose, (float *)(uintptr_t)dstSlots, keyBase,
                               (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                               (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                               (uint32_t *)(uintptr_t)marksByte, markRows, 0, 0, (const uint32_t *)(uintptr_t)gbufByte, 0, recordKeys, 0, (uint32_t *)(uintptr_t)extraByte, 0);
}

/* E-201: pack_sprites_keyed with each drawn instance's queue row at dstRows (a u32: row | layer << 24) instead of its
   pose. DX-GPUANIM phase 6: with `pieces` (the queue's pieces column written this frame, and in the table), a piece
   root's row is its layers' instances (pack_keyed's pieces form, a copy of its own). */
__attribute__((export_name("pack_sprites_keyed_rows")))
uint32_t pack_sprites_keyed_rows(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap,
                                 double invDepthDenom, uint32_t dstRows, uint32_t dstSlots, uint32_t keyBase,
                                 uint32_t updatesByte, uint32_t resultsByte, uint32_t texUpdatesByte, uint32_t heldByte,
                                 uint32_t marksByte, uint32_t markRows, uint32_t heldTexByte,
                            uint32_t recordKeys, uint32_t pieces, uint32_t extraByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  if (pieces && t[COL_PIECES]) {
    return pack_keyed_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap,
                            invDepthDenom, 0, (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte,
                            (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                            (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte, (uint32_t *)(uintptr_t)marksByte,
                            markRows, (uint32_t *)(uintptr_t)dstRows, 1, recordKeys, 1, (uint32_t *)(uintptr_t)extraByte, 0);
  }
  return pack_keyed_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap,
                          invDepthDenom, 0, (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte,
                          (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                          (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte, (uint32_t *)(uintptr_t)marksByte, markRows,
                          (uint32_t *)(uintptr_t)dstRows, 1, recordKeys, 0, (uint32_t *)(uintptr_t)extraByte, 0);
}

/* E-387: pack_sprites_keyed_rows with each drawn instance's G-buffer words too, the block at gbufByte (DX-GPUANIM phase 6:
   and `pieces`, as there). */
__attribute__((export_name("pack_sprites_keyed_rows_gbuf")))
uint32_t pack_sprites_keyed_rows_gbuf(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap,
                                      double invDepthDenom, uint32_t dstRows, uint32_t dstSlots, uint32_t keyBase,
                                      uint32_t updatesByte, uint32_t resultsByte, uint32_t texUpdatesByte,
                                      uint32_t heldByte, uint32_t marksByte, uint32_t markRows, uint32_t gbufByte, uint32_t heldTexByte,
                            uint32_t recordKeys, uint32_t pieces, uint32_t extraByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  if (pieces && t[COL_PIECES]) {
    return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count,
                                 cap, invDepthDenom, 0, (float *)(uintptr_t)dstSlots, keyBase,
                                 (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                                 (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                                 (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, 1,
                                 (const uint32_t *)(uintptr_t)gbufByte, 0, recordKeys, 1, (uint32_t *)(uintptr_t)extraByte, 0);
  }
  return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count,
                               cap, invDepthDenom, 0, (float *)(uintptr_t)dstSlots, keyBase,
                               (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                               (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                               (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, 1,
                               (const uint32_t *)(uintptr_t)gbufByte, 0, recordKeys, 0, (uint32_t *)(uintptr_t)extraByte, 0);
}

/* E-455 step 3: pack_sprites_keyed_gbuf with each slot's word in its statics update (the third texel's last lane) and
   no words a drawn instance, for a frame whose words have no bands (results[3] 0: nothing to copy). */
__attribute__((export_name("pack_sprites_keyed_gbuf_statics")))
uint32_t pack_sprites_keyed_gbuf_statics(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap,
                                         double invDepthDenom, uint32_t dstPose, uint32_t dstSlots, uint32_t keyBase,
                                         uint32_t updatesByte, uint32_t resultsByte, uint32_t texUpdatesByte,
                                         uint32_t heldByte, uint32_t marksByte, uint32_t markRows, uint32_t gbufByte, uint32_t heldTexByte,
                            uint32_t recordKeys, uint32_t extraByte) {
  return pack_keyed_gbuf_forms((const uint32_t *)(uintptr_t)table, (const uint32_t *)(uintptr_t)keyByte, indices, count,
                               cap, invDepthDenom, (float *)(uintptr_t)dstPose, (float *)(uintptr_t)dstSlots, keyBase,
                               (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                               (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                               (uint32_t *)(uintptr_t)marksByte, markRows, 0, 0, (const uint32_t *)(uintptr_t)gbufByte, 1, recordKeys, 0, (uint32_t *)(uintptr_t)extraByte, 0);
}

/* E-455 step 3: pack_sprites_keyed_rows_gbuf with each slot's word in its statics update, as
   pack_sprites_keyed_gbuf_statics (DX-GPUANIM phase 6: and `pieces`, as pack_sprites_keyed_rows takes it). */
__attribute__((export_name("pack_sprites_keyed_rows_gbuf_statics")))
uint32_t pack_sprites_keyed_rows_gbuf_statics(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count,
                                              uint32_t cap, double invDepthDenom, uint32_t dstRows, uint32_t dstSlots,
                                              uint32_t keyBase, uint32_t updatesByte, uint32_t resultsByte,
                                              uint32_t texUpdatesByte, uint32_t heldByte, uint32_t marksByte,
                                              uint32_t markRows, uint32_t gbufByte, uint32_t heldTexByte,
                            uint32_t recordKeys, uint32_t pieces, uint32_t extraByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  if (pieces && t[COL_PIECES]) {
    return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count,
                                 cap, invDepthDenom, 0, (float *)(uintptr_t)dstSlots, keyBase,
                                 (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                                 (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                                 (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, 1,
                                 (const uint32_t *)(uintptr_t)gbufByte, 1, recordKeys, 1, (uint32_t *)(uintptr_t)extraByte, 0);
  }
  return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count,
                               cap, invDepthDenom, 0, (float *)(uintptr_t)dstSlots, keyBase,
                               (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                               (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                               (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, 1,
                               (const uint32_t *)(uintptr_t)gbufByte, 1, recordKeys, 0, (uint32_t *)(uintptr_t)extraByte, 0);
}

/* DX-ONEPATH step 1(c): the keyed exports above as pre-render runs them (preRender.packGpuSprites 'preRender'): no held
   words and no results' words (extra), every marked row and every row without a key listed (keyed_send's sendAll). The
   marks count from the frame Pixi last drew keyed (the keyed header's DRAWN, read by the emit), so a frame Pixi skips, or
   a value changed and changed back across frames in flight, still ends with the GPU holding each row's statics. The
   stream's and the G-buffer words' compares (extra[0], results[3]) are against what the destination held, another queue
   buffer's frame: the renderer uploads the stream and the words every frame. Each its own copy of pack_keyed. */
__attribute__((export_name("pack_sprites_keyed_all")))
uint32_t pack_sprites_keyed_all(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap,
                                double invDepthDenom, uint32_t dstPose, uint32_t dstSlots, uint32_t keyBase,
                                uint32_t updatesByte, uint32_t resultsByte, uint32_t texUpdatesByte, uint32_t marksByte,
                                uint32_t markRows, uint32_t recordKeys) {
  return pack_keyed_forms((const uint32_t *)(uintptr_t)table, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap,
                          invDepthDenom, (float *)(uintptr_t)dstPose, (float *)(uintptr_t)dstSlots, keyBase,
                          (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte, 0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, 0, 0,
                          recordKeys, 0, 0, 1);
}

__attribute__((export_name("pack_sprites_keyed_gbuf_all")))
uint32_t pack_sprites_keyed_gbuf_all(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap,
                                     double invDepthDenom, uint32_t dstPose, uint32_t dstSlots, uint32_t keyBase,
                                     uint32_t updatesByte, uint32_t resultsByte, uint32_t texUpdatesByte,
                                     uint32_t marksByte, uint32_t markRows, uint32_t gbufByte, uint32_t recordKeys) {
  return pack_keyed_gbuf_forms((const uint32_t *)(uintptr_t)table, (const uint32_t *)(uintptr_t)keyByte, indices, count,
                               cap, invDepthDenom, (float *)(uintptr_t)dstPose, (float *)(uintptr_t)dstSlots, keyBase,
                               (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte, 0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, 0, 0,
                               (const uint32_t *)(uintptr_t)gbufByte, 0, recordKeys, 0, 0, 1);
}

__attribute__((export_name("pack_sprites_keyed_gbuf_statics_all")))
uint32_t pack_sprites_keyed_gbuf_statics_all(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count,
                                             uint32_t cap, double invDepthDenom, uint32_t dstPose, uint32_t dstSlots,
                                             uint32_t keyBase, uint32_t updatesByte, uint32_t resultsByte,
                                             uint32_t texUpdatesByte, uint32_t marksByte, uint32_t markRows,
                                             uint32_t gbufByte, uint32_t recordKeys) {
  return pack_keyed_gbuf_forms((const uint32_t *)(uintptr_t)table, (const uint32_t *)(uintptr_t)keyByte, indices, count,
                               cap, invDepthDenom, (float *)(uintptr_t)dstPose, (float *)(uintptr_t)dstSlots, keyBase,
                               (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte, 0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, 0, 0,
                               (const uint32_t *)(uintptr_t)gbufByte, 1, recordKeys, 0, 0, 1);
}

__attribute__((export_name("pack_sprites_keyed_rows_all")))
uint32_t pack_sprites_keyed_rows_all(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap,
                                     double invDepthDenom, uint32_t dstRows, uint32_t dstSlots, uint32_t keyBase,
                                     uint32_t updatesByte, uint32_t resultsByte, uint32_t texUpdatesByte,
                                     uint32_t marksByte, uint32_t markRows, uint32_t recordKeys, uint32_t pieces) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  if (pieces && t[COL_PIECES]) {
    return pack_keyed_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom, 0,
                            (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                            0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, 1, recordKeys, 1, 0, 1);
  }
  return pack_keyed_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom, 0,
                          (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                          0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, 1, recordKeys, 0, 0, 1);
}

__attribute__((export_name("pack_sprites_keyed_rows_gbuf_all")))
uint32_t pack_sprites_keyed_rows_gbuf_all(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count,
                                          uint32_t cap, double invDepthDenom, uint32_t dstRows, uint32_t dstSlots,
                                          uint32_t keyBase, uint32_t updatesByte, uint32_t resultsByte,
                                          uint32_t texUpdatesByte, uint32_t marksByte, uint32_t markRows,
                                          uint32_t gbufByte, uint32_t recordKeys, uint32_t pieces) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  if (pieces && t[COL_PIECES]) {
    return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom, 0,
                                 (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                                 (uint32_t *)(uintptr_t)texUpdatesByte, 0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, 1,
                                 (const uint32_t *)(uintptr_t)gbufByte, 0, recordKeys, 1, 0, 1);
  }
  return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom, 0,
                               (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                               0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, 1, (const uint32_t *)(uintptr_t)gbufByte, 0,
                               recordKeys, 0, 0, 1);
}

__attribute__((export_name("pack_sprites_keyed_rows_gbuf_statics_all")))
uint32_t pack_sprites_keyed_rows_gbuf_statics_all(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count,
                                                  uint32_t cap, double invDepthDenom, uint32_t dstRows, uint32_t dstSlots,
                                                  uint32_t keyBase, uint32_t updatesByte, uint32_t resultsByte,
                                                  uint32_t texUpdatesByte, uint32_t marksByte, uint32_t markRows,
                                                  uint32_t gbufByte, uint32_t recordKeys, uint32_t pieces) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  if (pieces && t[COL_PIECES]) {
    return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom, 0,
                                 (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                                 (uint32_t *)(uintptr_t)texUpdatesByte, 0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, 1,
                                 (const uint32_t *)(uintptr_t)gbufByte, 1, recordKeys, 1, 0, 1);
  }
  return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom, 0,
                               (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                               0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, 1, (const uint32_t *)(uintptr_t)gbufByte, 1,
                               recordKeys, 0, 0, 1);
}

/* DX-ONEPATH: the poses of keyed frames drawn by queue row (E-201: the GPU holds the queue's pose columns x, y, rotC and
   rotS as four blocks of `block` floats, spriteIndexed.js) sent as they change, not every row's every frame. `held` (four
   blocks of `block` floats at heldByte) holds what the renderer's pose texture or buffer holds; it starts at zeros, as
   they do. The queue's rows [0, count) (the table's x, y, rotC and rotS columns) are compared with it by bits four rows
   at a time (a quad: one texel of each block): a quad any of whose words differs takes the queue's words into `held` and
   goes into `records` (POSE_RECORD_WORDS u32: the quad, three zeros, then the x, y, rotC and rotS words of its four rows,
   one block's texel each) while fewer than `limit` went there; the renderer scatters those (staticsScatterGl.js,
   staticsScatterGpu.js) or, past a share, sends the texture rows they span from `held` (instancedSpriteBatch.js). A row
   past count in the last quad keeps its held words. Bits, not values: -0 against 0, or a NaN, is a change the GPU sees.
   out (four u32): the quads that changed, the least and the greatest of them (0xffffffff and 0: none), the records
   written. */
#define POSE_RECORD_WORDS 20

INLINE void pose_quad_sent(uint32_t g, v128_t x, v128_t y, v128_t c, v128_t s, float *hx, float *hy, float *hc, float *hs,
                           uint32_t *records, uint32_t *written, uint32_t limit) {
  wasm_v128_store(hx, x);
  wasm_v128_store(hy, y);
  wasm_v128_store(hc, c);
  wasm_v128_store(hs, s);
  if (*written < limit) {
    uint32_t *r = records + *written * POSE_RECORD_WORDS;
    wasm_v128_store(r, wasm_i32x4_make((int32_t)g, 0, 0, 0));
    wasm_v128_store(r + 4, x);
    wasm_v128_store(r + 8, y);
    wasm_v128_store(r + 12, c);
    wasm_v128_store(r + 16, s);
    (*written)++;
  }
}

/* A quad's words against the held ones: whether any bit differs. */
INLINE int pose_quad_differs(v128_t x, v128_t y, v128_t c, v128_t s, const float *hx, const float *hy, const float *hc,
                             const float *hs) {
  const v128_t dxy = wasm_v128_or(wasm_v128_xor(x, wasm_v128_load(hx)), wasm_v128_xor(y, wasm_v128_load(hy)));
  const v128_t dcs = wasm_v128_or(wasm_v128_xor(c, wasm_v128_load(hc)), wasm_v128_xor(s, wasm_v128_load(hs)));
  return wasm_v128_any_true(wasm_v128_or(dxy, dcs));
}

__attribute__((export_name("keyed_pose_diff")))
void keyed_pose_diff(uint32_t table, uint32_t count, uint32_t heldByte, uint32_t block, uint32_t recordsByte,
                     uint32_t limit, uint32_t outByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const float *X = F32(t, COL_X);
  const float *Y = F32(t, COL_Y);
  const float *C = F32(t, COL_ROT_C);
  const float *S = F32(t, COL_ROT_S);
  float *hX = (float *)(uintptr_t)heldByte;
  float *hY = hX + block;
  float *hC = hX + 2u * block;
  float *hS = hX + 3u * block;
  uint32_t *records = (uint32_t *)(uintptr_t)recordsByte;
  uint32_t *out = (uint32_t *)(uintptr_t)outByte;
  const uint32_t n = count < block ? count : block;
  const uint32_t whole = n >> 2;
  uint32_t changed = 0;
  uint32_t written = 0;
  uint32_t gmin = 0xffffffffu;
  uint32_t gmax = 0;
  for (uint32_t g = 0; g < whole; g++) {
    const uint32_t r = g << 2;
    const v128_t x = wasm_v128_load(X + r);
    const v128_t y = wasm_v128_load(Y + r);
    const v128_t c = wasm_v128_load(C + r);
    const v128_t s = wasm_v128_load(S + r);
    if (!pose_quad_differs(x, y, c, s, hX + r, hY + r, hC + r, hS + r)) continue;
    pose_quad_sent(g, x, y, c, s, hX + r, hY + r, hC + r, hS + r, records, &written, limit);
    changed++;
    gmin = g < gmin ? g : gmin;
    gmax = g;
  }
  /* The last quad: its first n % 4 rows the queue's, the rest its held words (a block is whole quads). */
  const uint32_t rest = n & 3u;
  if (rest != 0u) {
    const uint32_t g = whole;
    const uint32_t r = g << 2;
    float qx[4] __attribute__((aligned(16)));
    float qy[4] __attribute__((aligned(16)));
    float qc[4] __attribute__((aligned(16)));
    float qs[4] __attribute__((aligned(16)));
    for (uint32_t j = 0; j < 4u; j++) {
      const int own = j < rest;
      qx[j] = own ? X[r + j] : hX[r + j];
      qy[j] = own ? Y[r + j] : hY[r + j];
      qc[j] = own ? C[r + j] : hC[r + j];
      qs[j] = own ? S[r + j] : hS[r + j];
    }
    const v128_t x = wasm_v128_load(qx);
    const v128_t y = wasm_v128_load(qy);
    const v128_t c = wasm_v128_load(qc);
    const v128_t s = wasm_v128_load(qs);
    if (pose_quad_differs(x, y, c, s, hX + r, hY + r, hC + r, hS + r)) {
      pose_quad_sent(g, x, y, c, s, hX + r, hY + r, hC + r, hS + r, records, &written, limit);
      changed++;
      gmin = g < gmin ? g : gmin;
      gmax = g;
    }
  }
  out[0] = changed;
  out[1] = gmin;
  out[2] = gmax;
  out[3] = written;
}

/* DX-ONEPATH: keys [k0, k1)'s held words 4 and 6 (E-492's held words, KEYED_HELD_WORDS u32 a key at heldByte) from the
   held texture words (E-361's, two u32 a key at heldTexByte: word 6, then word 4), where the keyed pack keeps them and
   leaves the held words' own stale: after it the held words of those keys are the statics the renderer holds, word for
   word, and a dense rewrite of the range sends them instead of scattering the frame's updates (instancedSpriteBatch.js).
   heldTexByte 0: the held words keep their texture words, nothing to do. With staleByte (the keyed pack's stale rows: a
   bit a texture row of STATICS_ROW_KEYS keys, set where a texture word landed in the held texture words alone), only the
   rows of [k0, k1) whose bit is set, each whole, its bit cleared (k0 and k1 whole rows then): a churn of statics whose
   texture words move with their rows (an update writes all twelve words) merges nothing. */
__attribute__((export_name("keyed_held_merge")))
void keyed_held_merge(uint32_t heldByte, uint32_t heldTexByte, uint32_t k0, uint32_t k1, uint32_t staleByte) {
  if (heldTexByte == 0u) return;
  uint32_t *held = (uint32_t *)(uintptr_t)heldByte;
  const uint32_t *ht = (const uint32_t *)(uintptr_t)heldTexByte;
  uint32_t *stale = (uint32_t *)(uintptr_t)staleByte;
  if (!stale) {
    for (uint32_t s = k0; s < k1; s++) {
      held[s * KEYED_HELD_WORDS + INDEXED_TEX_WORD] = ht[s * 2u];
      held[s * KEYED_HELD_WORDS + INDEXED_START_WORD] = ht[s * 2u + 1u];
    }
    return;
  }
  for (uint32_t r = k0 >> STATICS_ROW_SHIFT; (r << STATICS_ROW_SHIFT) < k1; r++) {
    const uint32_t bit = 1u << (r & 31u);
    if ((stale[r >> 5] & bit) == 0u) continue;
    stale[r >> 5] &= ~bit;
    const uint32_t end = (r + 1u) << STATICS_ROW_SHIFT;
    for (uint32_t s = r << STATICS_ROW_SHIFT; s < end; s++) {
      held[s * KEYED_HELD_WORDS + INDEXED_TEX_WORD] = ht[s * 2u];
      held[s * KEYED_HELD_WORDS + INDEXED_START_WORD] = ht[s * 2u + 1u];
    }
  }
}

/* DX-ONEPATH: keyed_pose_diff's outcome without the compare, for a frame whose rows shifted (a pan: the queue's rows hold
   other sprites than the frame before's, so nearly every quad differs): the queue's rows [0, count) of x, y, rotC and
   rotS copied into the held poses as they are (memory.copy), every quad of them reported changed (out: the quads, 0, the
   last quad, no records). The renderer sends the texture rows they span from the held poses, as a dense diff does. */
__attribute__((export_name("keyed_pose_take")))
void keyed_pose_take(uint32_t table, uint32_t count, uint32_t heldByte, uint32_t block, uint32_t outByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  float *held = (float *)(uintptr_t)heldByte;
  uint32_t *out = (uint32_t *)(uintptr_t)outByte;
  const uint32_t n = count < block ? count : block;
  __builtin_memcpy(held, F32(t, COL_X), n * 4u);
  __builtin_memcpy(held + block, F32(t, COL_Y), n * 4u);
  __builtin_memcpy(held + 2u * block, F32(t, COL_ROT_C), n * 4u);
  __builtin_memcpy(held + 3u * block, F32(t, COL_ROT_S), n * 4u);
  const uint32_t quads = (n + 3u) >> 2;
  out[0] = quads;
  out[1] = quads ? 0u : 0xffffffffu;
  out[2] = quads ? quads - 1u : 0u;
  out[3] = 0;
}

/* E-479: the opaque pass's rows of a by-row keyed frame (opaquePass.js), nearest first: of its n draw slots, from the last,
   slot k's row word (rowsByte, a u32, as pack_sprites_keyed_rows writes it) and statics key (slotsByte, a float a slot)
   with k as a float, OPAQUE_ROW_FLOATS at outByte, for the rows whose alpha packs to 255 (packed_tint: a * 255 + 0.5 is
   255 or more, which a float is from OPAQUE_ALPHA up, and NaN is not) and whose frame (its texture, under `frames`) has
   none of `mask` in texelsByte (a byte a frame). Four slots at a time: a block that is all opaque is three stores, one
   with none is skipped, and a mixed one stores every slot's row and steps over those that are not (outByte has room for
   n rows). At coverByte (0: not worked out), a double: the rows' cover, each one's frame's solid texels (areaByte, a float
   a frame, under `areas`) times its scale's, in world px, in float32 sums of a block. Returns the rows. */
#define OPAQUE_ROW_FLOATS 3
#define OPAQUE_ALPHA 0x1.feff00p-1f

INLINE uint32_t opaque_frame(uint32_t tex, const uint8_t *texels, uint32_t frames, uint32_t mask) {
  return tex < frames && (texels[tex] & mask) == 0;
}

INLINE float opaque_cover(uint32_t i, uint32_t tex, const float *area, uint32_t areas, const float *SX, const float *SY) {
  return tex < areas ? __builtin_fabsf(area[tex] * SX[i] * SY[i]) : 0.0f;
}

__attribute__((export_name("opaque_keyed_rows")))
uint32_t opaque_keyed_rows(uint32_t table, uint32_t rowsByte, uint32_t slotsByte, uint32_t n, uint32_t texelsByte,
                           uint32_t frames, uint32_t areaByte, uint32_t areas, uint32_t mask, uint32_t outByte,
                           uint32_t coverByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const float *A = F32(t, COL_ALPHA), *SX = F32(t, COL_SCALE_X), *SY = F32(t, COL_SCALE_Y);
  const uint16_t *TX = U16(t, COL_TEXTURE);
  /* DX-GPUANIM phase 6: a slot's row word is row | layer << 24; a piece root's instances stay out (its row's texture,
     PIECE_ROOT_TEXTURE in preRenderEmit.c, is no frame), and the word goes to the opaque row as it is. */
  const uint32_t *rows = (const uint32_t *)(uintptr_t)rowsByte;
  const float *slots = (const float *)(uintptr_t)slotsByte;
  const uint8_t *texels = (const uint8_t *)(uintptr_t)texelsByte;
  const float *area = (const float *)(uintptr_t)areaByte;
  float *out = (float *)(uintptr_t)outByte;
  const v128_t limit = wasm_f32x4_const_splat(OPAQUE_ALPHA);
  const v128_t rowMask = wasm_i32x4_const_splat(0x00ffffff);
  double cover = 0.0;
  uint32_t k = n;
  for (; k >= 4; k -= 4) {
    const v128_t R = wasm_v128_load(rows + k - 4);
    const v128_t at = wasm_v128_and(R, rowMask);
    const uint32_t i0 = wasm_u32x4_extract_lane(at, 0), i1 = wasm_u32x4_extract_lane(at, 1);
    const uint32_t i2 = wasm_u32x4_extract_lane(at, 2), i3 = wasm_u32x4_extract_lane(at, 3);
    v128_t alpha = wasm_v128_load32_zero(A + i0);
    alpha = wasm_v128_load32_lane(A + i1, alpha, 1);
    alpha = wasm_v128_load32_lane(A + i2, alpha, 2);
    alpha = wasm_v128_load32_lane(A + i3, alpha, 3);
    uint32_t ok = (uint32_t)wasm_i32x4_bitmask(wasm_f32x4_ge(alpha, limit));
    if (ok == 0) continue;
    const uint32_t t0 = TX[i0], t1 = TX[i1], t2 = TX[i2], t3 = TX[i3];
    ok &= opaque_frame(t0, texels, frames, mask) | opaque_frame(t1, texels, frames, mask) << 1 |
          opaque_frame(t2, texels, frames, mask) << 2 | opaque_frame(t3, texels, frames, mask) << 3;
    if (ok == 0) continue;
    if (coverByte) {
      float sum = 0.0f;
      if (ok & 8) sum += opaque_cover(i3, t3, area, areas, SX, SY);
      if (ok & 4) sum += opaque_cover(i2, t2, area, areas, SX, SY);
      if (ok & 2) sum += opaque_cover(i1, t1, area, areas, SX, SY);
      if (ok & 1) sum += opaque_cover(i0, t0, area, areas, SX, SY);
      cover += (double)sum;
    }
    const v128_t S = wasm_v128_load(slots + k - 4);
    const v128_t K = wasm_f32x4_sub(wasm_f32x4_splat((float)k), wasm_f32x4_const(4.0f, 3.0f, 2.0f, 1.0f));
    /* (row, slot) of lanes 0, 1 and of 2, 3. */
    const v128_t lo = wasm_i32x4_shuffle(R, S, 0, 4, 1, 5);
    const v128_t hi = wasm_i32x4_shuffle(R, S, 2, 6, 3, 7);
    if (ok == 15) {
      /* Lane 3 first: R3 S3 K3 R2, S2 K2 R1 S1, K1 R0 S0 K0. */
      wasm_v128_store(out, wasm_i32x4_shuffle(hi, K, 2, 3, 7, 0));
      wasm_v128_store(out + 4, wasm_i32x4_shuffle(wasm_i32x4_shuffle(hi, K, 1, 6, 1, 6), lo, 0, 1, 6, 7));
      wasm_v128_store(out + 8, wasm_i32x4_shuffle(lo, K, 5, 0, 1, 4));
      out += 4 * OPAQUE_ROW_FLOATS;
      continue;
    }
    wasm_v128_store64_lane(out, hi, 1);
    wasm_v128_store32_lane(out + 2, K, 3);
    out += (ok >> 3) * OPAQUE_ROW_FLOATS;
    wasm_v128_store64_lane(out, hi, 0);
    wasm_v128_store32_lane(out + 2, K, 2);
    out += ((ok >> 2) & 1) * OPAQUE_ROW_FLOATS;
    wasm_v128_store64_lane(out, lo, 1);
    wasm_v128_store32_lane(out + 2, K, 1);
    out += ((ok >> 1) & 1) * OPAQUE_ROW_FLOATS;
    wasm_v128_store64_lane(out, lo, 0);
    wasm_v128_store32_lane(out + 2, K, 0);
    out += (ok & 1) * OPAQUE_ROW_FLOATS;
  }
  while (k > 0) {
    k--;
    const uint32_t i = rows[k] & 0x00ffffffu;
    const uint32_t tex = TX[i];
    if (!(A[i] >= OPAQUE_ALPHA) || !opaque_frame(tex, texels, frames, mask)) continue;
    ((uint32_t *)out)[0] = rows[k];
    out[1] = slots[k];
    out[2] = (float)k;
    out += OPAQUE_ROW_FLOATS;
    if (coverByte) cover += (double)opaque_cover(i, tex, area, areas, SX, SY);
  }
  if (coverByte) *(double *)(uintptr_t)coverByte = cover;
  return (uint32_t)(out - (float *)(uintptr_t)outByte) / OPAQUE_ROW_FLOATS;
}

/* E-569: the opaque pass's rows of a keyed frame drawn by its pose stream (WebGPU's keyed frames), nearest first: of its n
   draw slots, from the last, slot k as a float (OPAQUE_SLOT_FLOATS a row at outByte; the vertex shader reads the slot's
   key and pose from the batch's own streams), for the rows opaque_keyed_rows takes. Slot k's queue row is the keyed
   pack's: indices[k] (`listed` 1), or k. DX-GPUANIM phase 6: `listed` 2, the row word of a by-row frame's stream at
   indices (row | layer << 24), whose slots are instances (a piece root's leave out: its texture is no frame). Four slots
   at a time as there; without a list a block's alphas are one load. The cover as opaque_keyed_rows works it out, in the
   same order. Returns the rows. */
#define OPAQUE_SLOT_FLOATS 1

INLINE uint32_t opaque_slots(const uint32_t *t, const uint32_t *idx, uint32_t n, const uint8_t *texels, uint32_t frames,
                             const float *area, uint32_t areas, uint32_t mask, float *out, uint32_t coverByte,
                             const int listed) {
  const float *A = F32(t, COL_ALPHA), *SX = F32(t, COL_SCALE_X), *SY = F32(t, COL_SCALE_Y);
  const uint16_t *TX = U16(t, COL_TEXTURE);
  float *const start = out;
  const v128_t limit = wasm_f32x4_const_splat(OPAQUE_ALPHA);
  double cover = 0.0;
  uint32_t k = n;
  for (; k >= 4; k -= 4) {
    uint32_t i0, i1, i2, i3;
    v128_t alpha;
    if (listed) {
      v128_t at = wasm_v128_load(idx + k - 4);
      if (listed == 2) at = wasm_v128_and(at, wasm_i32x4_const_splat(0x00ffffff));
      i0 = wasm_u32x4_extract_lane(at, 0);
      i1 = wasm_u32x4_extract_lane(at, 1);
      i2 = wasm_u32x4_extract_lane(at, 2);
      i3 = wasm_u32x4_extract_lane(at, 3);
      alpha = wasm_v128_load32_zero(A + i0);
      alpha = wasm_v128_load32_lane(A + i1, alpha, 1);
      alpha = wasm_v128_load32_lane(A + i2, alpha, 2);
      alpha = wasm_v128_load32_lane(A + i3, alpha, 3);
    } else {
      i0 = k - 4;
      i1 = k - 3;
      i2 = k - 2;
      i3 = k - 1;
      alpha = wasm_v128_load(A + i0);
    }
    uint32_t ok = (uint32_t)wasm_i32x4_bitmask(wasm_f32x4_ge(alpha, limit));
    if (ok == 0) continue;
    const uint32_t t0 = TX[i0], t1 = TX[i1], t2 = TX[i2], t3 = TX[i3];
    ok &= opaque_frame(t0, texels, frames, mask) | opaque_frame(t1, texels, frames, mask) << 1 |
          opaque_frame(t2, texels, frames, mask) << 2 | opaque_frame(t3, texels, frames, mask) << 3;
    if (ok == 0) continue;
    if (coverByte) {
      float sum = 0.0f;
      if (ok & 8) sum += opaque_cover(i3, t3, area, areas, SX, SY);
      if (ok & 4) sum += opaque_cover(i2, t2, area, areas, SX, SY);
      if (ok & 2) sum += opaque_cover(i1, t1, area, areas, SX, SY);
      if (ok & 1) sum += opaque_cover(i0, t0, area, areas, SX, SY);
      cover += (double)sum;
    }
    const v128_t K = wasm_f32x4_sub(wasm_f32x4_splat((float)k), wasm_f32x4_const(4.0f, 3.0f, 2.0f, 1.0f));
    if (ok == 15) {
      /* Lane 3 first. */
      wasm_v128_store(out, wasm_i32x4_shuffle(K, K, 3, 2, 1, 0));
      out += 4 * OPAQUE_SLOT_FLOATS;
      continue;
    }
    wasm_v128_store32_lane(out, K, 3);
    out += (ok >> 3) * OPAQUE_SLOT_FLOATS;
    wasm_v128_store32_lane(out, K, 2);
    out += ((ok >> 2) & 1) * OPAQUE_SLOT_FLOATS;
    wasm_v128_store32_lane(out, K, 1);
    out += ((ok >> 1) & 1) * OPAQUE_SLOT_FLOATS;
    wasm_v128_store32_lane(out, K, 0);
    out += (ok & 1) * OPAQUE_SLOT_FLOATS;
  }
  while (k > 0) {
    k--;
    const uint32_t i = listed == 2 ? idx[k] & 0x00ffffffu : listed ? idx[k] : k;
    const uint32_t tex = TX[i];
    if (!(A[i] >= OPAQUE_ALPHA) || !opaque_frame(tex, texels, frames, mask)) continue;
    out[0] = (float)k;
    out += OPAQUE_SLOT_FLOATS;
    if (coverByte) cover += (double)opaque_cover(i, tex, area, areas, SX, SY);
  }
  if (coverByte) *(double *)(uintptr_t)coverByte = cover;
  return (uint32_t)(out - start) / OPAQUE_SLOT_FLOATS;
}

/* DX-GPUANIM phase 6: rowsByte (0: none), a by-row frame's row words (pack_sprites_keyed_rows), which name each slot's
   queue row in place of the index list. */
__attribute__((export_name("opaque_keyed_slots")))
uint32_t opaque_keyed_slots(uint32_t table, uint32_t indices, uint32_t n, uint32_t texelsByte, uint32_t frames,
                            uint32_t areaByte, uint32_t areas, uint32_t mask, uint32_t outByte, uint32_t coverByte,
                            uint32_t rowsByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint32_t *idx = (const uint32_t *)(uintptr_t)indices;
  const uint8_t *texels = (const uint8_t *)(uintptr_t)texelsByte;
  const float *area = (const float *)(uintptr_t)areaByte;
  float *out = (float *)(uintptr_t)outByte;
  if (rowsByte) {
    return opaque_slots(t, (const uint32_t *)(uintptr_t)rowsByte, n, texels, frames, area, areas, mask, out, coverByte, 2);
  }
  if (indices) return opaque_slots(t, idx, n, texels, frames, area, areas, mask, out, coverByte, 1);
  return opaque_slots(t, idx, n, texels, frames, area, areas, mask, out, coverByte, 0);
}

/* E-191: a keyed caster row (KEYED_CASTER_FLOATS) for each queue row listed at indices: its x and y, its key as a float
   and a zero (the slot pair the shadow program reads the row's statics by, from the keyed frames' statics texture), and
   its shadow terms (shadowH, offX, offY). 0xffffffff, and the rows not to be trusted, when a listed row has no key below
   keyBase: its statics are not in the texture. */
#define KEYED_CASTER_FLOATS 7

__attribute__((export_name("pack_casters_keyed")))
uint32_t pack_casters_keyed(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap, uint32_t dst,
                            uint32_t keyBase) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint32_t *key = (const uint32_t *)(uintptr_t)keyByte;
  const uint32_t *idx = (const uint32_t *)(uintptr_t)indices;
  const float *X = F32(t, COL_X), *Y = F32(t, COL_Y);
  const float *SH = F32(t, COL_SHADOW_H), *SOX = F32(t, COL_SHADOW_OFF_X), *SOY = F32(t, COL_SHADOW_OFF_Y);
  float *d = (float *)(uintptr_t)dst;
  const uint32_t n = count < cap ? count : cap;
  for (uint32_t k = 0; k < n; k++) {
    const uint32_t i = idx[k];
    const uint32_t s = key[i] & ~KEY_FLAGS;
    if (s >= keyBase) return 0xffffffffu;
    float *r = d + k * KEYED_CASTER_FLOATS;
    r[0] = X[i];
    r[1] = Y[i];
    r[2] = (float)s;
    r[3] = 0.0f;
    r[4] = SH[i];
    r[5] = SOX[i];
    r[6] = SOY[i];
  }
  return n;
}

/* E-372: with the sun frames' region (sunByte, gpuPackClient.js keyedSunViews), the scan writes each keyed row's sun
   frame in its fourth float as pre-render's sunFrameFor (preRenderWorker.js) works it out for a DirectionalSprite: the
   frame the sun sees, ±(textureId + 1), negative mirrored; 0 for the sprite's own. The region starts with the block,
   KS_WORDS u32: the collector's row types (u8) and entities (i32) by queue row, the entity count (DirectionalSprite's
   active's length), DirectionalSprite's active, mode, directionIndex and animation, ShadowCaster's active, orient and
   sunKind (0: none), SpriteRenderer's spritesheetId (u8 each), the entities' frames of the cycle (u16, 0: none), the sheet
   table (SF_WORDS u32 a sheet id: flags, the direction count, groups, the frames axis, a fixed card's direction, the
   bytes of a uniform table's frames for the sun's turn (frameOf) and of the frames by absolute direction (frameAt), each
   (direction, group, frame) as sunFrameFor indexes them), the list of the rows left to the JS (keyed row, entity) and its
   capacity in pairs, then the rows the scan listed, which it writes. A caster the descriptors do not decide (a table that
   is not uniform, or that the region does not hold; a direction past the table's: none drawn yet) keeps 0 and is listed;
   past the capacity it is only counted, and the JS writes every row's frame. */
enum {
  KS_TYPES, KS_ENTITIES, KS_ENTITY_COUNT, KS_ACTIVE, KS_MODE, KS_DIRECTION, KS_ANIMATION, KS_CASTS, KS_ORIENT, KS_KIND,
  KS_SHEET, KS_FRAME, KS_SHEETS, KS_LIST, KS_LIST_CAP, KS_LISTED, KS_WORDS
};
enum { SF_FLAGS, SF_COUNT, SF_GROUPS, SF_MAX_FRAMES, SF_FRONT, SF_FRAME_OF, SF_FRAME_AT, SF_WORDS = 8 };
#define SF_TABLE 1u
#define SF_UNIFORM 2u
#define SF_SOLID 4u
#define SF_DEFER 8u
/* ShadowCaster's kind for a light that casts its card (shadowCaster.js CAST_KIND.SPRITE). */
#define CAST_CARD 1u
/* keyed_sun_frame's answer for a caster it leaves to the JS: no frame is this value (a texture id is a u16). */
#define SUN_FRAME_JS ((int32_t)0x80000000)

/* sunFrameFor for entity e, its tests in its order: an active DirectionalSprite playing a group, casting (ShadowCaster's
   active), whose sheet has a table and whose kind for the sun is a card; then a fixed card's frame at the table's front
   in frameAt (what sunFrameFor's slot path gives there), or a uniform table's at the direction drawn in frameOf, the
   frame of the cycle 0 past the frames axis. */
INLINE int32_t keyed_sun_frame(uint32_t e, uint32_t entities, const uint8_t *active, const uint8_t *mode,
                               const uint8_t *casts, const uint8_t *sheet, const uint32_t *sheets, const uint8_t *kind,
                               const uint8_t *orient, const uint8_t *direction, const uint8_t *animation,
                               const uint16_t *frame) {
  if (e >= entities || active[e] != 1 || mode[e] != 1) return 0;
  if (casts && casts[e] != 1) return 0;
  const uint32_t *t = sheets + (uint32_t)sheet[e] * SF_WORDS;
  const uint32_t flags = t[SF_FLAGS];
  if (!(flags & SF_TABLE)) return 0;
  const uint32_t k = kind ? kind[e] : 0;
  if (k != CAST_CARD && (k != 0 || (flags & SF_SOLID))) return 0;
  if (flags & SF_DEFER) return SUN_FRAME_JS;
  uint32_t d;
  uint32_t at;
  if (orient && orient[e] == 1) {
    d = t[SF_FRONT];
    at = t[SF_FRAME_AT];
  } else {
    d = direction[e];
    if (!(flags & SF_UNIFORM) || d >= t[SF_COUNT]) return SUN_FRAME_JS;
    at = t[SF_FRAME_OF];
  }
  const uint32_t groups = t[SF_GROUPS];
  const uint32_t most = t[SF_MAX_FRAMES];
  const uint32_t g = animation[e];
  uint32_t f = frame ? frame[e] : 0;
  if (f >= most) f = 0;
  return ((const int32_t *)(uintptr_t)at)[(d * groups + (g < groups ? g : 0)) * most + f];
}

/* E-192: pack_casters_keyed over the casters it finds itself: the queue rows whose shadowH is above 0 and whose type is
   not a glow's (compactShadowCasterIndices' test), in the queue's order, until cap rows; the same rows the compaction
   and pack_casters_keyed write. 0xffffffff at a caster with no key below keyBase. typeByte 0: no type column. E-372:
   framed (a constant, so each form is a copy) writes each row's sun frame from the block at S. xy (E-331, a constant
   too): also each row's x and y into xs and ys, and at bounds the six doubles the shadow stamp's grid build would work
   out of the rows (wasm/shadowStamp.c, grid_from_xy): minX, minY, maxX, maxY over the x and y as doubles (its
   comparisons, in its order: a NaN takes no part), 1 when an x or y is NaN (else 0), and the row count. Written only
   when the scan returns its rows. DX-GPUANIM phase 4: a row with no sun frame gets its own frame, the one the emit
   picked at the queue frame's clock (the texture column), signed as its scale's x (the frame's sign mirrors the card),
   whether its statics hold that texture or an animation record: the shadow maps and their columns read a frame.
   DX-GPUANIM phase 6: a piece root the GPU expands (its texture PIECE_ROOT_TEXTURE, its pieces byte L > 0) is one row,
   so the caps (maxSun, a lamp's casters) count characters as the CPU path's one casting piece did; its frame float is
   PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP * L (gpuQueueLayout.js), which Pixi expands into its L layers' rows
   (instancedSpriteBatch.js commitKeyedCasterRows), and no shadow program draws unexpanded. Its last two floats carry
   its turn (rotC, rotS: the body's with the component's) instead of the shadow offsets, which a composite of pieces has
   no use for (they are fractions of a frame's size): its layers are cast turned as they are drawn. */
#define PIECE_ROOT_TEXTURE 0xffffu
#define PIECE_CAST_LAYER0 65537
#define PIECE_CAST_ROOT_STEP 256
INLINE uint32_t casters_keyed_scan(const uint32_t *t, const uint32_t *key, const uint8_t *type, uint32_t count,
                                   uint32_t cap, float *d, uint32_t keyBase, uint32_t *S, const int framed, float *xs,
                                   float *ys, double *bounds, const int xy) {
  const float *X = F32(t, COL_X), *Y = F32(t, COL_Y);
  const float *SH = F32(t, COL_SHADOW_H), *SOX = F32(t, COL_SHADOW_OFF_X), *SOY = F32(t, COL_SHADOW_OFF_Y);
  const uint16_t *TEX = U16(t, COL_TEXTURE);
  const float *SX = F32(t, COL_SCALE_X);
  /* Read only at a root's row (its texture says so): a frame without roots may leave the column stale or absent. */
  const uint8_t *P = U8(t, COL_PIECES);
  const float *RC = F32(t, COL_ROT_C), *RS = F32(t, COL_ROT_S);
  const uint8_t *rowType = framed ? (const uint8_t *)(uintptr_t)S[KS_TYPES] : 0;
  const int32_t *rowEntity = framed ? (const int32_t *)(uintptr_t)S[KS_ENTITIES] : 0;
  const uint32_t entities = framed ? S[KS_ENTITY_COUNT] : 0;
  const uint8_t *active = framed ? (const uint8_t *)(uintptr_t)S[KS_ACTIVE] : 0;
  const uint8_t *mode = framed ? (const uint8_t *)(uintptr_t)S[KS_MODE] : 0;
  const uint8_t *direction = framed ? (const uint8_t *)(uintptr_t)S[KS_DIRECTION] : 0;
  const uint8_t *animation = framed ? (const uint8_t *)(uintptr_t)S[KS_ANIMATION] : 0;
  const uint8_t *casts = framed ? (const uint8_t *)(uintptr_t)S[KS_CASTS] : 0;
  const uint8_t *orient = framed ? (const uint8_t *)(uintptr_t)S[KS_ORIENT] : 0;
  const uint8_t *kind = framed ? (const uint8_t *)(uintptr_t)S[KS_KIND] : 0;
  const uint8_t *sheet = framed ? (const uint8_t *)(uintptr_t)S[KS_SHEET] : 0;
  const uint16_t *frame = framed ? (const uint16_t *)(uintptr_t)S[KS_FRAME] : 0;
  const uint32_t *sheets = framed ? (const uint32_t *)(uintptr_t)S[KS_SHEETS] : 0;
  uint32_t *list = framed ? (uint32_t *)(uintptr_t)S[KS_LIST] : 0;
  const uint32_t listCap = framed ? S[KS_LIST_CAP] : 0;
  uint32_t listed = 0;
  double minX = __builtin_inf();
  double minY = __builtin_inf();
  double maxX = -__builtin_inf();
  double maxY = -__builtin_inf();
  int32_t nan = 0;
  uint32_t n = 0;
  for (uint32_t i = 0; i < count && n < cap; i++) {
    if (type && type[i] == 3) continue;
    const float sh = SH[i];
    if (!(sh > 0.0f)) continue;
    const uint32_t s = key[i] & ~KEY_FLAGS;
    if (s >= keyBase) {
      if (framed) S[KS_LISTED] = listed;
      return 0xffffffffu;
    }
    float *r = d + n * KEYED_CASTER_FLOATS;
    const float fx = X[i];
    const float fy = Y[i];
    r[0] = fx;
    r[1] = fy;
    r[2] = (float)s;
    int32_t v = 0;
    if (framed && rowType[i] == 0) {
      const uint32_t e = (uint32_t)rowEntity[i];
      v = keyed_sun_frame(e, entities, active, mode, casts, sheet, sheets, kind, orient, direction, animation, frame);
      if (v == SUN_FRAME_JS) {
        if (listed < listCap) {
          list[2 * listed] = n;
          list[2 * listed + 1] = e;
        }
        listed++;
        v = 0;
      }
    }
    float o5 = SOX[i];
    float o6 = SOY[i];
    if (v == 0) {
      const uint32_t tex = TEX[i];
      if (tex == PIECE_ROOT_TEXTURE && P && P[i] > 0) {
        v = PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP * (int32_t)P[i];
        o5 = RC[i];
        o6 = RS[i];
      } else {
        v = (int32_t)tex + 1;
        if (SX[i] < 0.0f) v = -v;
      }
    }
    r[3] = (float)v;
    r[4] = sh;
    r[5] = o5;
    r[6] = o6;
    if (xy) {
      xs[n] = fx;
      ys[n] = fy;
      const double x = fx;
      const double y = fy;
      nan |= (x != x) | (y != y);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    n++;
  }
  if (framed) S[KS_LISTED] = listed;
  if (xy) {
    bounds[0] = minX;
    bounds[1] = minY;
    bounds[2] = maxX;
    bounds[3] = maxY;
    bounds[4] = nan ? 1.0 : 0.0;
    bounds[5] = (double)n;
  }
  return n;
}

/* E-372: sunByte, the sun frames' region (0: no frames, the fourth float 0 as before). */
__attribute__((export_name("pack_casters_keyed_scan")))
uint32_t pack_casters_keyed_scan(uint32_t table, uint32_t keyByte, uint32_t typeByte, uint32_t count, uint32_t cap,
                                 uint32_t dst, uint32_t keyBase, uint32_t sunByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint32_t *key = (const uint32_t *)(uintptr_t)keyByte;
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  float *d = (float *)(uintptr_t)dst;
  if (sunByte) {
    return casters_keyed_scan(t, key, type, count, cap, d, keyBase, (uint32_t *)(uintptr_t)sunByte, 1, 0, 0, 0, 0);
  }
  return casters_keyed_scan(t, key, type, count, cap, d, keyBase, 0, 0, 0, 0, 0, 0);
}

/* E-331: pack_casters_keyed_scan that also hands the shadow stamp its casters' x, y and bounds (casters_keyed_scan's
   xy) at xByte, yByte and boundsByte. */
__attribute__((export_name("pack_casters_keyed_scan_xy")))
uint32_t pack_casters_keyed_scan_xy(uint32_t table, uint32_t keyByte, uint32_t typeByte, uint32_t count, uint32_t cap,
                                    uint32_t dst, uint32_t keyBase, uint32_t sunByte, uint32_t xByte, uint32_t yByte,
                                    uint32_t boundsByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint32_t *key = (const uint32_t *)(uintptr_t)keyByte;
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  float *d = (float *)(uintptr_t)dst;
  float *xs = (float *)(uintptr_t)xByte;
  float *ys = (float *)(uintptr_t)yByte;
  double *bounds = (double *)(uintptr_t)boundsByte;
  if (sunByte) {
    return casters_keyed_scan(t, key, type, count, cap, d, keyBase, (uint32_t *)(uintptr_t)sunByte, 1, xs, ys, bounds, 1);
  }
  return casters_keyed_scan(t, key, type, count, cap, d, keyBase, 0, 0, xs, ys, bounds, 1);
}

/* DX-GPUANIM phase 6: a piece the CPU expanded casts as the GPU path casts a root's layer, standing on its root's ground
   (preRenderEmit.c piece_casters). Its full caster row carries DX-CASTER's code (-(code + 1) in the depth float) with
   CAST_PIECE set and full opacity (its kinds the sheet's); x and y are the ground, the shadow offsets the piece's position
   less that ground (pre-render's queue gives the ground offset), the rotation its own, and the shadow programs cast every
   point of its frame from that ground (spriteIndexed.js ROW_PIECE_GLSL). gpuQueueLayout.js CAST_CODE_PIECE. */
#define CAST_PIECE (1u << 21)
#define PIECE_CAST_CODE (CAST_PIECE | (255u << 7))
#define CASTER_FLOATS 22

INLINE void piece_caster_row(float *d) {
  d[0] -= d[16];
  d[1] -= d[17];
  d[8] = -(float)(PIECE_CAST_CODE + 1u);
}

/* DX-GPUANIM phase 6: the full sun rows' pieces, after pack or pack_scatter wrote `count` caster rows at dst from the
   queue rows listed at indices (or rows 0 to count - 1). A listed type-6 row that is no GPU root's is the first caster of
   a character the emit expanded (its height above 0: the caster lists took it, the character counted once); the rows
   after it in the queue that carry its height negated (piece_casters) are the character's other pieces. Each listed piece
   stands on its ground (piece_caster_row), and its character's other pieces are packed after the `count` rows, in the
   queue's order, until `cap` rows, each standing on the ground with its height made positive. The first row then names
   them in its tile offsets (a piece repeats no texture, and the shadow programs read no tile term of a piece): the first
   row they take (as a float), and how many. Pixi expands a lamp's stamp row of it into them (lampMap.js). A piece whose
   alpha byte is 0 (a hidden layer: an Adobe asset keeps alternatives at alpha 0) casts nothing, as the GPU path skips
   such a layer: the listed one keeps its row (its character's caster for the limits) with no size, the others are not
   packed. Returns how many rows it packed after the `count`. */
__attribute__((export_name("pack_piece_casters")))
uint32_t pack_piece_casters(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, uint32_t dst, uint32_t typeByte,
                            uint32_t rowCount) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint32_t *idx = (const uint32_t *)(uintptr_t)indices;
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  const float *SH = F32(t, COL_SHADOW_H), *SOX = F32(t, COL_SHADOW_OFF_X), *SOY = F32(t, COL_SHADOW_OFF_Y);
  const uint16_t *TEX = U16(t, COL_TEXTURE);
  const float *A = F32(t, COL_ALPHA);
  float *rows = (float *)(uintptr_t)dst;
  const uint32_t n = count < cap ? count : cap;
  uint32_t out = n;
  for (uint32_t k = 0; k < n; k++) {
    const uint32_t i = idx ? idx[k] : k;
    if (type[i] != 6 || TEX[i] == PIECE_ROOT_TEXTURE) continue;
    float *d = rows + k * CASTER_FLOATS;
    piece_caster_row(d);
    if ((packed_tint((double)A[i], 0) >> 24) == 0) {
      d[2] = 0.0f;
      d[3] = 0.0f;
    }
    const uint32_t from = out;
    for (uint32_t r = i + 1; r < rowCount && out < cap && type[r] == 6 && SH[r] < 0.0f; r++) {
      if ((packed_tint((double)A[r], 0) >> 24) == 0) continue;
      float *c = rows + out * CASTER_FLOATS;
      out++;
      sprite_row(t, r, c, 0.0);
      c[15] = -SH[r];
      c[16] = SOX[r];
      c[17] = SOY[r];
      c[18] = 0.0f;
      c[19] = 0.0f;
      c[20] = 0.0f;
      c[21] = 0.0f;
      piece_caster_row(c);
    }
    d[13] = (float)from;
    d[14] = (float)(out - from);
  }
  return out - n;
}

/* E-394: the full caster rows' sun frames in the pack (pack and pack_scatter framed), from the block at S (KS_*, as the
   keyed scan reads it): each row's entity in its tint float as pre-render's applySunFramesFor writes it (-1 for a row
   that is not an entity's sprite) and, for a DirectionalSprite, the frame the sun sees (keyed_sun_frame): its texture
   (|frame| - 1) and its scale's sign flipped when the frame is mirrored the other way. A row the descriptors do not decide
   (keyed_sun_frame's SUN_FRAME_JS), or whose mirrored frame would flip a NaN scale, keeps the pack's texture and scale and
   is listed (output row, entity); past the list's capacity it is only counted, and the JS writes every row's frame. */
INLINE void sun_cols(const uint32_t *S, SunCols *c) {
  c->rowType = (const uint8_t *)(uintptr_t)S[KS_TYPES];
  c->rowEntity = (const int32_t *)(uintptr_t)S[KS_ENTITIES];
  c->entities = S[KS_ENTITY_COUNT];
  c->active = (const uint8_t *)(uintptr_t)S[KS_ACTIVE];
  c->mode = (const uint8_t *)(uintptr_t)S[KS_MODE];
  c->direction = (const uint8_t *)(uintptr_t)S[KS_DIRECTION];
  c->animation = (const uint8_t *)(uintptr_t)S[KS_ANIMATION];
  c->casts = (const uint8_t *)(uintptr_t)S[KS_CASTS];
  c->orient = (const uint8_t *)(uintptr_t)S[KS_ORIENT];
  c->kind = (const uint8_t *)(uintptr_t)S[KS_KIND];
  c->sheet = (const uint8_t *)(uintptr_t)S[KS_SHEET];
  c->frame = (const uint16_t *)(uintptr_t)S[KS_FRAME];
  c->sheets = (const uint32_t *)(uintptr_t)S[KS_SHEETS];
  c->list = (uint32_t *)(uintptr_t)S[KS_LIST];
  c->listCap = S[KS_LIST_CAP];
}

INLINE void sun_cols_listed(uint32_t *S, uint32_t listed) { S[KS_LISTED] = listed; }

/* Output row k (d), queue row i. */
INLINE void full_row_sun_frame(float *d, uint32_t i, uint32_t k, const SunCols *c, uint32_t *listed) {
  if (c->rowType[i] != 0) {
    d[9] = -1.0f;
    return;
  }
  const int32_t e = c->rowEntity[i];
  d[9] = (float)e;
  const int32_t v = keyed_sun_frame((uint32_t)e, c->entities, c->active, c->mode, c->casts, c->sheet, c->sheets, c->kind,
                                    c->orient, c->direction, c->animation, c->frame);
  if (v == 0) return;
  if (v != SUN_FRAME_JS) {
    const float sx = d[2];
    if (!(v < 0 && sx != sx)) {
      d[10] = (float)((v < 0 ? -v : v) - 1);
      if ((v < 0) != (sx < 0.0f)) d[2] = -sx;
      return;
    }
  }
  const uint32_t m = *listed;
  if (m < c->listCap) {
    c->list[2 * m] = k;
    c->list[2 * m + 1] = (uint32_t)e;
  }
  *listed = m + 1;
}

/* E-394: pack_casters with the rows' sun frames and entities from the sun frames' region at sunByte. */
__attribute__((export_name("pack_casters_framed")))
uint32_t pack_casters_framed(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                             uint32_t dst, uint32_t typeByte, uint32_t particlesOut, uint32_t sunByte) {
  return pack((const uint32_t *)(uintptr_t)table, indices, count, cap, invDepthDenom, (float *)(uintptr_t)dst, typeByte,
              (uint32_t *)(uintptr_t)particlesOut, 1, (uint32_t *)(uintptr_t)sunByte, 1);
}

/* E-394: pack_casters_scatter with the rows' sun frames and entities from the sun frames' region at sunByte. */
__attribute__((export_name("pack_casters_scatter_framed")))
uint32_t pack_casters_scatter_framed(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                                     uint32_t dst, uint32_t typeByte, uint32_t particlesOut, uint32_t invByte,
                                     uint32_t rowCount, uint32_t sunByte) {
  return pack_scatter((const uint32_t *)(uintptr_t)table, indices, count, cap, invDepthDenom, (float *)(uintptr_t)dst,
                      typeByte, (uint32_t *)(uintptr_t)particlesOut, invByte, rowCount, 1, (uint32_t *)(uintptr_t)sunByte,
                      1);
}

/* E-393: the lamps' frames of directional casters in the stamp rows, as pre-render's applyKeyedLampFramesInto (keyed rows)
   and applyLampFramesInto (full rows) write them (preRenderWorker.js), from the sun frames' region: E-372's sheet table,
   whose descriptors also say whether a sheet stands on a contact (SF_CONTACT) and, for a uniform table whose borders the
   lamps' turn reads without an arctangent (lampTurnGeometry), SF_LAMP_GEO and the byte of that geometry (SF_GEO: the cos
   and sin of half a step, then each border's in the first quarter), and the lamp block at B, LF_WORDS u32: DirectionalSprite's
   active, mode, directionIndex and animation, ShadowCaster's orient and lampKind (0: none), SpriteRenderer's spritesheetId
   (u8 each), the entities' frames of the cycle (u16, 0: none), the entity count (DirectionalSprite's active's length), the
   sheet table, the light table (LAMP_LIGHT_DOUBLES a stamp light index: x, y, the light's entity, 1 for a light and 0 for
   none), the list of the rows left to the JS (a u32 each: the stamp row) and its capacity; then the rows listed and the rows
   gone through, which it writes; and the quarter turns' table (8 f64: preRenderWorker.js QUARTER_C then QUARTER_S), read
   by index as the JS reads it: a select between those constants was a branch on the ray's quarter in TurboFan's code, a
   mispredicted one on every other row. Each row in the JS's order: a row of its lamp's own entity drops its shadow (its shadow
   height 0); an active DirectionalSprite playing a group whose sheet has a table takes, when its kind for the lamps is a
   card, the frame its lamp sees: a fixed card its table's front, any other the direction drawn turned by the ray from the
   lamp, told from the quarter and the borders it has passed as the JS tells it (the same doubles, the same operations); a
   full row whose kind is no card the camera's direction, a keyed one frame 0. A row the kernel does not decide goes in
   the list untouched but for its drop: a light index past the table, an entity float that is not an int32, a sheet whose
   frames the region does not hold, a table without the geometry, no direction drawn, a ray within the margin of a
   border (lampFrameFor's arctangent), a full row whose mirrored frame flips a NaN scale. A row that finds the list full
   ends the call: it and the rows after it stay as they were, for the JS. */
enum {
  LF_ACTIVE, LF_MODE, LF_DIRECTION, LF_ANIMATION, LF_ORIENT, LF_KIND, LF_SHEET, LF_FRAME, LF_ENTITY_COUNT, LF_SHEETS,
  LF_LIGHTS, LF_LIST, LF_LIST_CAP, LF_LISTED, LF_DONE, LF_QUARTER, LF_WORDS
};
#define SF_CONTACT 16u
#define SF_LAMP_GEO 32u
/* A sheet descriptor's word for its lamp geometry's byte (E-372 left it free). */
#define SF_GEO 7
#define LAMP_LIGHT_DOUBLES 4
/* The stamp rows: keyed (KEYED_CASTER_FLOATS and the light) and full (gpuQueueLayout.js GPU_CASTER_FLOATS). */
#define KEYED_STAMP_FLOATS (KEYED_CASTER_FLOATS + 4)
#define FULL_STAMP_FLOATS 22
/* preRenderWorker.js LAMP_TURN_MARGIN and LAMP_TURN_MIN. */
#define LAMP_TURN_MARGIN 1e-4
#define LAMP_TURN_MIN 1e-200

typedef struct {
  const uint8_t *active, *mode, *direction, *animation, *orient, *kind, *sheet;
  const uint16_t *frame;
  uint32_t entities;
  const uint32_t *sheets;
  const double *quarter;
} LampCols;

/* One stamp row (r) for its light (present: a light; its entity lid at lx, ly): 1 when it is left to the JS. */
INLINE int lamp_frame_row(float *r, const LampCols *c, int present, double lid, double lx, double ly, double invG,
                          const int keyed) {
  const float ef = r[keyed ? 2 : 9];
  /* The JS reads the entity with `| 0`: past the int32 range (NaN too) it is its own. */
  if (!(ef >= -2147483648.0f && ef < 2147483648.0f)) return 1;
  const int32_t e = (int32_t)ef;
  if (present && (double)e == lid) r[keyed ? 4 : 15] = 0.0f;
  if (e < 0 || (uint32_t)e >= c->entities || c->active[e] != 1 || c->mode[e] != 1) return 0;
  const uint32_t *t = c->sheets + (uint32_t)c->sheet[e] * SF_WORDS;
  const uint32_t flags = t[SF_FLAGS];
  if (!(flags & SF_TABLE)) return 0;
  const uint32_t k = c->kind ? c->kind[e] : 0;
  const int card = k == CAST_CARD || (k == 0 && !(flags & SF_CONTACT));
  if (keyed && !card) {
    if (!(r[3] == 0.0f)) r[3] = 0.0f;
    return 0;
  }
  const int fixed = c->orient && c->orient[e] == 1;
  const uint32_t count = t[SF_COUNT];
  uint32_t d;
  if (card && !fixed) {
    if (!present) return 0;
    if ((flags & (SF_DEFER | SF_LAMP_GEO)) != SF_LAMP_GEO) return 1;
    const uint32_t cur = c->direction[e];
    if (cur >= count) return 1;
    /* applyLampFramesInto's turn: (-dy, -dx) turned on by half a step, its quarter from the signs, its sector from the
       borders it has passed, kept when both of the sector's borders are farther than the margin. */
    const double *geo = (const double *)(uintptr_t)t[SF_GEO];
    const double dx = (double)r[0] - lx;
    const double dy = ((double)r[1] - ly) * invG;
    const double gc = geo[0];
    const double gs = geo[1];
    const double X = dx * gs - dy * gc;
    const double Y = -(dx * gc + dy * gs);
    const uint32_t below = Y < 0.0;
    const uint32_t quad = (below << 1) | ((uint32_t)(X < 0.0) ^ below);
    /* QUARTER_C and QUARTER_S: cos and sin of -quad quarter turns, exact, from the table (no branch on the quarter). */
    const double qc = c->quarter[quad];
    const double qs = c->quarter[4 + quad];
    const double u = qc * X + qs * Y;
    const double w = qc * Y - qs * X;
    const double len = __builtin_fabs(u) + __builtin_fabs(w);
    const uint32_t quarter = count >> 2;
    uint32_t j = 0;
    for (uint32_t b = 4; b <= 2 * quarter; b += 2) j += geo[b] * w - geo[b + 1] * u >= 0.0;
    const uint32_t lo = 2 + 2 * j;
    const double margin = LAMP_TURN_MARGIN * len;
    if (!(len > LAMP_TURN_MIN && geo[lo] * w - geo[lo + 1] * u > margin && geo[lo + 3] * u - geo[lo + 2] * w > margin)) {
      return 1;
    }
    d = cur + quad * quarter + j;
    if (d >= count) d -= count;
  } else {
    if (flags & SF_DEFER) return 1;
    /* frameFacing: a fixed card's front, the camera's direction for columns; none past the table's directions. */
    d = card ? t[SF_FRONT] : c->direction[e];
    if (d >= count) return 0;
  }
  const uint32_t groups = t[SF_GROUPS];
  const uint32_t most = t[SF_MAX_FRAMES];
  const uint32_t g = c->animation[e];
  uint32_t f = c->frame ? c->frame[e] : 0;
  if (f >= most) f = 0;
  const int32_t v = ((const int32_t *)(uintptr_t)t[SF_FRAME_AT])[(d * groups + (g < groups ? g : 0)) * most + f];
  if (keyed) {
    if (v != 0) r[3] = (float)v;
    return 0;
  }
  if (v == 0) return 0;
  const float sx = r[2];
  if (v < 0 && sx != sx) return 1;
  r[10] = (float)((v < 0 ? -v : v) - 1);
  if ((v < 0) != (sx < 0.0f)) r[2] = -sx;
  return 0;
}

/* E-393: stampN rows (keyed, a constant, so each form is a copy) whose light is lightIdx[k] (u16): the lamp block at B,
   the light table's first lightCount lights. The light is read once a run of its rows (the stamp lists come by light).
   Returns the rows gone through (B[LF_DONE] too). */
INLINE uint32_t lamp_frame_rows(float *rows, uint32_t stampN, const uint16_t *lightIdx, uint32_t lightCount, double invG,
                                uint32_t *B, const int keyed) {
  LampCols c;
  c.active = (const uint8_t *)(uintptr_t)B[LF_ACTIVE];
  c.mode = (const uint8_t *)(uintptr_t)B[LF_MODE];
  c.direction = (const uint8_t *)(uintptr_t)B[LF_DIRECTION];
  c.animation = (const uint8_t *)(uintptr_t)B[LF_ANIMATION];
  c.orient = (const uint8_t *)(uintptr_t)B[LF_ORIENT];
  c.kind = (const uint8_t *)(uintptr_t)B[LF_KIND];
  c.sheet = (const uint8_t *)(uintptr_t)B[LF_SHEET];
  c.frame = (const uint16_t *)(uintptr_t)B[LF_FRAME];
  c.entities = B[LF_ENTITY_COUNT];
  c.sheets = (const uint32_t *)(uintptr_t)B[LF_SHEETS];
  c.quarter = (const double *)(uintptr_t)B[LF_QUARTER];
  const double *lights = (const double *)(uintptr_t)B[LF_LIGHTS];
  uint32_t *list = (uint32_t *)(uintptr_t)B[LF_LIST];
  const uint32_t listCap = B[LF_LIST_CAP];
  const uint32_t stride = keyed ? KEYED_STAMP_FLOATS : FULL_STAMP_FLOATS;
  uint32_t listed = 0;
  uint32_t li = 0xffffffffu;
  int known = 0;
  int present = 0;
  double lid = 0.0, lx = 0.0, ly = 0.0;
  uint32_t k = 0;
  for (; k < stampN; k++) {
    const uint32_t i = lightIdx[k];
    if (i != li) {
      li = i;
      known = i < lightCount;
      if (known) {
        const double *L = lights + i * LAMP_LIGHT_DOUBLES;
        lx = L[0];
        ly = L[1];
        lid = L[2];
        present = L[3] != 0.0;
      }
    }
    if (known && !lamp_frame_row(rows + k * stride, &c, present, lid, lx, ly, invG, keyed)) continue;
    if (listed == listCap) break;
    list[listed++] = k;
  }
  B[LF_LISTED] = listed;
  B[LF_DONE] = k;
  return k;
}

__attribute__((export_name("lamp_frames")))
uint32_t lamp_frames(uint32_t rowsByte, uint32_t stampN, uint32_t lightIdxByte, uint32_t lightCount, double invG,
                     uint32_t blockByte, uint32_t keyed) {
  float *rows = (float *)(uintptr_t)rowsByte;
  const uint16_t *lightIdx = (const uint16_t *)(uintptr_t)lightIdxByte;
  uint32_t *B = (uint32_t *)(uintptr_t)blockByte;
  if (keyed) return lamp_frame_rows(rows, stampN, lightIdx, lightCount, invG, B, 1);
  return lamp_frame_rows(rows, stampN, lightIdx, lightCount, invG, B, 0);
}

/* packInstancedRows' slow path, its parameters as doubles at `params` (gpuPackClient.js GENERAL_PARAMS): flags
   (screen 1, a turned camera 2, a type filter 8, an include type 16), the camera's x and y, the screen scale, the
   turn's cos and sin, its focus x and y, half the canvas in pixels, three unused, and the include and two exclude
   types (-1 for none). A filtered row does not take a slot; the depth and the particle count follow the rows
   written. Arithmetic as the JS: float32 columns widened, every operation in double, each value stored as a
   Float32Array stores it. N-271: no pixel snap here; the sprite vertex shaders snap where they draw (pixelSnap.js). */
#define G_SCREEN 1u
#define G_TURNED 2u
#define G_FILTER 8u
#define G_INCLUDE 16u

INLINE uint32_t pack_general(const uint32_t *t, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                             float *dst, uint32_t typeByte, uint32_t *particles, const double *P, int caster) {
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  const uint32_t *idx = (const uint32_t *)(uintptr_t)indices;
  const uint32_t stride = caster ? 22 : 15;
  const uint32_t flags = (uint32_t)P[0];
  const int screen = (flags & G_SCREEN) != 0;
  const int turned = (flags & G_TURNED) != 0;
  const int filter = (flags & G_FILTER) != 0 && type;
  const int hasInclude = (flags & G_INCLUDE) != 0;
  const double camX = P[1], camY = P[2], scale = P[3], camC = P[4], camS = P[5];
  const double focusX = P[6], focusY = P[7], halfW = P[8], halfH = P[9];
  const int32_t include = (int32_t)P[13], exclude0 = (int32_t)P[14], exclude1 = (int32_t)P[15];
  const float *X = F32(t, COL_X), *Y = F32(t, COL_Y), *SX = F32(t, COL_SCALE_X), *SY = F32(t, COL_SCALE_Y);
  const float *RC = F32(t, COL_ROT_C), *RS = F32(t, COL_ROT_S);
  uint32_t out = 0;
  uint32_t p = 0;
  for (uint32_t k = 0; k < count; k++) {
    const uint32_t i = indices ? idx[k] : k;
    if (filter) {
      const int32_t ty = type[i];
      if (hasInclude && ty != include) continue;
      if ((exclude0 >= 0 && ty == exclude0) || (exclude1 >= 0 && ty == exclude1)) continue;
    }
    if (out >= cap) break;
    if (type) p += type[i] == 1;
    double x = X[i];
    double y = Y[i];
    double sx = SX[i];
    double sy = SY[i];
    double rc = RC[i];
    double rs = RS[i];
    if (screen) {
      if (turned) {
        const double dx = x - focusX;
        const double dy = y - focusY;
        x = halfW + (dx * camC - dy * camS) * scale;
        y = halfH + (dx * camS + dy * camC) * scale;
        const double nrc = rc * camC - rs * camS;
        rs = rs * camC + rc * camS;
        rc = nrc;
      } else {
        x = (x - camX) * scale;
        y = (y - camY) * scale;
      }
      sx *= scale;
      sy *= scale;
    }
    float *d = dst + out * stride;
    sprite_row(t, i, d, 1.0 - (double)(out + 1) * invDepthDenom);
    d[0] = (float)x;
    d[1] = (float)y;
    d[2] = (float)sx;
    d[3] = (float)sy;
    d[6] = (float)rc;
    d[7] = (float)rs;
    if (caster) {
      d[15] = F32(t, COL_SHADOW_H)[i];
      d[16] = F32(t, COL_SHADOW_OFF_X)[i];
      d[17] = F32(t, COL_SHADOW_OFF_Y)[i];
      d[18] = 0;
      d[19] = 0;
      d[20] = 0;
      d[21] = 0;
    }
    out++;
  }
  *particles = p;
  return out;
}

__attribute__((export_name("pack_sprites_general")))
uint32_t pack_sprites_general(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                              uint32_t dstByte, uint32_t typeByte, uint32_t particlesByte, uint32_t paramsByte) {
  return pack_general((const uint32_t *)(uintptr_t)table, indices, count, cap, invDepthDenom,
                      (float *)(uintptr_t)dstByte, typeByte, (uint32_t *)(uintptr_t)particlesByte,
                      (const double *)(uintptr_t)paramsByte, 0);
}

__attribute__((export_name("pack_casters_general")))
uint32_t pack_casters_general(uint32_t table, uint32_t indices, uint32_t count, uint32_t cap, double invDepthDenom,
                              uint32_t dstByte, uint32_t typeByte, uint32_t particlesByte, uint32_t paramsByte) {
  return pack_general((const uint32_t *)(uintptr_t)table, indices, count, cap, invDepthDenom,
                      (float *)(uintptr_t)dstByte, typeByte, (uint32_t *)(uintptr_t)particlesByte,
                      (const double *)(uintptr_t)paramsByte, 1);
}
