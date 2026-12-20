/* The GPU's rows from the render queue (E-76 W9's kernel): the keyed sprite pack by queue row (E-177 on) and its
   G-buffer words, the held poses (DX-ONEPATH), the opaque pass's rows (E-479, E-569), the keyed caster rows with their
   sun frames and ways (E-191, E-372, DX-ONEPATH item 4) and the lamps' frames of the stamp rows (E-393). DX-ONEPATH 4b
   took out the full rows' packs (15-float sprite rows and 22-float caster rows, gathered, scattered, framed or on the
   general path): every row the GPU draws is keyed.
   The render-queue columns and the destination are byte offsets into the imported shared memory, the
   columns through a table written once per queue (src/render/gpuPackClient.js). Arithmetic as JS
   does it: alpha clamped and rounded in double, the tile-offset scale in double, each stored as float. */
#include <stdint.h>
#include <wasm_simd128.h>

#include "anyBits.h"
#include "fdlibmAtan2.h"
#include "fdlibmSincos.h"

#define INLINE static inline __attribute__((always_inline))

/* Column table: byte offsets of the queue columns, one u32 each, in this order. */
/* The column table: GPU_PACK_COLUMNS in src/wasm/kernelTables.js, each slot's meaning written there. */
#include "gen/gpuPackTable.h"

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

/* The G-buffer words (E-387's keyed pack): with withGbuf (a constant, so each form is a
   copy), each drawn instance's words at its draw slot, as gbufWord.js writeGbufWords makes them: GBUF_FLOATS floats, the
   word and the zIndex band. The word is the low part of the entity's id ((e % 65535) + 1), its SpriteRenderer.gbufFlags'
   6 bits << 16 and its ShadowCaster.selfShadow's 2 bits << 22 (none at or past the selfShadow column's length): an
   integer under 2^24, so an exact float. A row that is no entity has the word 0: for the keyed pack, which reads the
   entity from the key column, KEY_NONE or a key at or past the entity count (a decoration's with no owner, a LiquidFun
   particle's, one past keyBase). The band, with withBands (the painter orders zIndex first), counts
   the zIndex changes along the draw order up to GBUF_MAX_BANDS - 1, a row that is no entity at zIndex 0; 0 without. The
   block at G, GB_WORDS u32: the words' destination, the gbufFlags column, the selfShadow column (0: none) and its length,
   the zIndex column (0: no bands), the entity count, and (N-505) DecorationComponent.owner (u32, an entity + 1; 0: none)
   and its length (0: none). A key from the entity count up to it is a decoration's (E-188: its pool slot past the
   entities); an owned one (N-273: a house's wall, a tree's crown) carries its owner's id, its other bits 0, zIndex as
   none. Its foot is the painter's (N-450's depth foot code, which its row carries: faceMap.js FOOT_SORT_GLSL). N-185: the
   band's float adds the id's high part (e / 65535) times 256, and a statics word (E-455 step 3) is a u32, the word | the
   high part << 24 (gbufWord.js GBUF_ID_HIGH_SCALE, GBUF_STATICS_HIGH_SHIFT). N-719 item 2: pre-render's forms (the _all
   exports, byRoot) write a drawn piece root's words once, the roots in draw order (GB_DST holds a root's words for each
   root drawn, at most a row's for each row scanned): its layers carry the same, and Pixi gives each of its instances
   them (sharedCopy.js expand12, gbufWord.js expandGbufWordsByRoot). A row an instance (no pieces) is a root. */
enum { GB_DST, GB_FLAGS, GB_SELF, GB_SELF_N, GB_ZINDEX, GB_ENTITIES, GB_DECO_OWNER, GB_DECO_N, GB_WORDS };
#define GBUF_FLOATS 3
/* N-275: the words' third float for a row on its own foot (gbufWord.js GBUF_FOOT_NONE). */
#define GBUF_FOOT_NONE (-0x1p100f)
#define GBUF_MAX_BANDS 8

/* N-505: key e's word where it is no entity's: its owner's id when it is an owned decoration's, else 0; N-185: the word
   | its id's high part << 24 (the word is under 2^16). Called only past
   the entities' branch, so the entities' rows pay nothing for it; not inlined, so the keyed pack's many forms share it. */
static __attribute__((noinline)) uint32_t gbuf_owner_word(const uint32_t *owner, uint32_t decoN, uint32_t e, uint32_t entities) {
  const uint32_t d = e - entities;
  const uint32_t o = d < decoN ? owner[d] : 0u;
  return o != 0u && o <= entities ? ((o - 1u) % 65535u + 1u) | ((o - 1u) / 65535u) << 24 : 0u;
}

/* E-186: a slot is its statics row alone. Every batch that reads the slot stream draws without a depth test, so the
   slot's depth was never read; invDepthDenom stays in the exports' signatures and goes unused. */
#define SLOT_FLOATS 1

/* E-177: a split frame whose statics stay with their key, so only the ones that changed go to the GPU. Each drawn row's
   queue row goes to its draw slot (E-201), and its slot: its key's row of the statics texture, as a float. The key is the queue's key column: a sprite row's entity, with KEY_CHANGED when the emit
   found its statics changed since the emit before (preRenderEmit.c), so the renderer's copy needs them; the pass reads
   nothing per key. A row without one (KEY_NONE, or a key at or past keyBase) takes keyBase + its draw slot and always
   sends its statics.
   What goes up is the indexed frame's statics (12 floats: the 11 statics of a sprite row, their depth term 0, and a zero), as an
   update of KEYED_ROW_WORDS u32 (the statics, then the key), their count at results[0]. E-189: a key with KEY_TEX_ONLY too changed its texture alone (an animation's frame): with texUpdates it
   goes up as a texture update of KEYED_TEX_WORDS (its row, then the texture as the float bits the statics hold), the
   count at results[1]; without, as an update like any other.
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
/* E-514: the word of an indexed statics row that holds its texture (a sprite row's static d[6]); E-492: a keyed update's too. */
#define INDEXED_TEX_WORD 6
/* DX-GPUANIM phase 4: the word of a statics row that holds a record's start (the indexed rows' depth term, 0). */
#define INDEXED_START_WORD 4
#define RECORD_WORDS ((1u << INDEXED_TEX_WORD) | (1u << INDEXED_START_WORD))
/* N-521: the word of a statics row that holds its packed tint (alpha << 24 | tint), and a tint update's u32: the key, then
   that word. A row whose tint word alone differs from its held words (a flash, a fade, keyedPackStressScene's churn) goes
   up as one (8 bytes against an update's 64), and its held words take that word alone. */
#define INDEXED_TINT_WORD 5
#define KEYED_TINT_WORDS 2

/* E-514: which of a statics row's 12 words (s0, s1, s2) differ from the row at b, a bit a word. */
INLINE uint32_t statics_diff(const v128_t s0, const v128_t s1, const v128_t s2, const uint32_t *b) {
  const uint32_t m0 = (uint32_t)wasm_i32x4_bitmask(wasm_i32x4_ne(s0, wasm_v128_load(b)));
  const uint32_t m1 = (uint32_t)wasm_i32x4_bitmask(wasm_i32x4_ne(s1, wasm_v128_load(b + 4)));
  const uint32_t m2 = (uint32_t)wasm_i32x4_bitmask(wasm_i32x4_ne(s2, wasm_v128_load(b + 8)));
  return m0 | (m1 << 4) | (m2 << 8);
}

/* E-387: with withGbuf, each drawn instance's G-buffer words from the key column and the block at G (GB_*, defined above). E-455: results[2] says
   whether any slot's words differ from what its place held (the frame before's words, where that frame wrote them
   there too), so the renderer leaves its copy, and the buffers that hold it, as they are when none does. */

/* E-193: the columns a keyed pack's sends read and the lists they write (keyed_send, keyed_send_marked), with their
   counts: a local of pack_keyed, so its fields stay in registers. */
typedef struct {
  const float *SX, *SY, *AX, *AY, *A, *TMX, *TMY;
  const uint32_t *TINT, *TOU, *TOV;
  const uint32_t *TEX;
  /* DX-GPUANIM phase 4: the record columns (0: a queue without them), and the keys that may carry one (the entities':
     the emit writes a record on a marked sprite row alone, so any other row's slot may hold a stale one). */
  const uint32_t *AS, *AW;
  uint32_t recordKeys;
  const uint8_t *GF, *GS;
  uint32_t selfN, entities;
  /* N-505: DecorationComponent.owner and its length (0: none), gbuf_owner_word's. */
  const uint32_t *decoOwner;
  uint32_t decoN;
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
  /* N-521: the tint updates (KEYED_TINT_WORDS each; 0: none) and their count. */
  uint32_t *tintUpdates;
  uint32_t wu;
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
   take. A sprite row's statics in the indexed order: scale, anchor; the depth term 0, the packed tint, the texture, the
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
  uint32_t slotWord = 0u;
  if (withGbuf) {
    const uint32_t e = raw & ~KEY_FLAGS;
    if (raw != KEY_NONE && e < c->entities) {
      slotWord = (e % 65535u + 1u + ((uint32_t)(c->GF[e] & 63u) << 16)
                  + (e < c->selfN ? (uint32_t)(c->GS[e] & 3u) << 22 : 0u)) | (e / 65535u) << 24;
    } else if (c->decoN) {
      slotWord = gbuf_owner_word(c->decoOwner, c->decoN, e, c->entities);
    }
  }
  uint32_t rec[2];
  record_words(c, i, s, rec);
  const v128_t s0 = wasm_f32x4_make(c->SX[i], c->SY[i], c->AX[i], c->AY[i]);
  const v128_t s1 = wasm_i32x4_make((int32_t)rec[0], (int32_t)packed_tint((double)c->A[i], c->TINT[i]), (int32_t)rec[1],
                                    (int32_t)wasm_i32x4_extract_lane(wasm_f32x4_splat(c->TMX[i]), 0));
  const v128_t s2 = wasm_i32x4_replace_lane(wasm_f32x4_make(c->TMY[i], (float)((double)c->TOU[i] * TILE_OFF_SCALE),
                                                             (float)((double)c->TOV[i] * TILE_OFF_SCALE), 0.0f),
                                            3, (int32_t)slotWord);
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
  /* N-521: a tint word alone goes up as a tint update, always listed (it is never a send past the records). */
  if (c->tintUpdates && diff == (1u << INDEXED_TINT_WORD)) {
    const uint32_t tint = (uint32_t)wasm_i32x4_extract_lane(s1, 1);
    uint32_t *tw = c->tintUpdates + c->wu * KEYED_TINT_WORDS;
    tw[0] = s;
    tw[1] = tint;
    c->wu++;
    h[INDEXED_TINT_WORD] = tint;
    return;
  }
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

/* E-201: each drawn instance's queue row goes at rows (a u32: DX-GPUANIM phase 6, row | layer << 24, the layer 0 but for
   a piece root's instances): the shader fetches the pose from the queue's own pose columns by that row.
   DX-GPUANIM phase 6: `pieces` (a constant; the queue's pieces column written this frame) expands each row
   whose pieces byte is L > 0 (a piece root, preRenderEmit.c adobe_root) into L instances: the row with layers 0 to L - 1,
   each with the row's key and G-buffer words; the GPU draws each layer of the root's clip (spriteIndexed.js). The
   instances stop at cap (the rows' capacity: the slot stream, the G-buffer words and the painter's depth are sized by
   it): a row whose instances do not fit is not drawn and bit 31 of the return says one was left out; its key goes as
   any other's. A keyless row's key stays keyBase + its row ordinal (k), below keyBase + cap. Returns the instances.
   E-193: the marked rows' statics are read in the queue's order, not the painter's. The draw-order loop reads each row's
   key and sets a marked row's bit in `marks` (a bit a queue row for the first markRows
   rows, zeroed here); a second loop walks the bits in the queue's order, so the statics columns and the held words (the
   keys ascend with the queue's rows) are read as streams instead of a few lines a row. In Predator light3d at crowd 2.5
   a quarter of the 41 000 drawn rows are marked, and their gather in the painter's order was
   most of the pack's time. A row without a key takes its draw slot's key, so it goes up in the first loop; so does a
   marked row past markRows (none where markRows covers the queue). The updates then come in another order than the
   draw order: the rows without a key first, then the marked rows by queue row, a row listed twice once. The same
   texture: a key has one row of statics a frame. E-361: `heldTex`, the held texture words (0: in the held words).
   DX-ONEPATH: with `extra` (0: none), extra[0] says whether the instance stream changed: whether a row word or a slot
   this pack wrote differs from what its place held (the pack before's, which the renderer uploaded: it compares the old
   word as it writes the new one, the line in its cache either way; E-686: the plain blocks past the first that differs
   are not compared, the answer known). extra[1] and extra[2] are the least and the greatest key sent as an update or a texture update
   (0xffffffff and 0: none), the range a dense rewrite of the statics covers. extra[4] (in) is the records the frame may
   list, updates and texture updates together: past them a send goes into the held words alone (a texture word into the
   held texture words at once), extra[3] counts those, and the caller rewrites the frame's statics densely (which it does
   past a share anyway: the records it would not use are not written). From extra[EXTRA_STALE] on, a bit a texture row
   of the statics (STATICS_ROW_KEYS keys) whose held words' texture words are older than the held texture words (E-361:
   a texture update lands in those alone), for keyed_held_merge.
   N-521: extra[EXTRA_TINT_AT] (in) is where the tint updates go (KEYED_TINT_WORDS each, room for as many as updates; 0:
   none, and a row whose tint word alone changed goes up as an update), extra[EXTRA_TINT_COUNT] (out) how many went there.
   They are not among the records the frame may list (extra[4]): each is listed, and its held words take its tint word.
   A frame whose statics go up densely for its other records leaves them unread (the held words hold them). */
#define EXTRA_TINT_AT 5
#define EXTRA_TINT_COUNT 6
#define EXTRA_STALE 16

/* E-683: pack_keyed's plain rows from row k four at a time while none of a block's four rows is keyless (its key at
   or past keyBase) or marked (KEY_CHANGED), as its loop writes them: each one's row word and its slot (its key as a
   float), the bits that differ from the ones their places held ORed into *diff. Such a row's block, and the last rows
   (fewer than four), are the loop's, a row at a time: returns where it stopped. bunnyMark's frame is every row here; the
   loop took 32 instructions a row. Two loops, with the index list and without (never a branch between them in a loop).
   E-PACKSTILL: while nothing differs yet (*diff 0), a block whose words its places hold already is not written: a still
   frame's stream (bunnyMark's, every frame of a still camera) leaves those lines clean. From the first block that
   differs on, every block is written, in a loop of its own (a moving stream's blocks differ here and there: a test a
   block there cost the pack 75-100 %). E-686: that loop runs only with *diff set (by that block, or by a row before
   this call), so it reads nothing its places held: it stores, as a frame whose stream moves needs (the old words were
   read only to say what *diff says already). The memory and *diff end as a loop that compares every block leaves them. */
_Static_assert(SLOT_FLOATS == 1, "plain_quads writes a slot a row");
INLINE uint32_t plain_quads(uint32_t k, uint32_t n, const uint32_t *idx, const uint32_t *key, uint32_t keyBase,
                            uint32_t *rows, uint32_t *slotBits, uint32_t *diff) {
  const v128_t base = wasm_i32x4_splat((int32_t)keyBase);
  const v128_t strip = wasm_i32x4_splat((int32_t)~KEY_FLAGS);
  const v128_t mark = wasm_i32x4_splat((int32_t)KEY_CHANGED);
  if (idx) {
    if (*diff == 0u) {
      for (; k + 4u <= n; k += 4u) {
        const v128_t at = wasm_v128_load(idx + k);
        v128_t raw = wasm_v128_load32_zero(key + wasm_u32x4_extract_lane(at, 0));
        raw = wasm_v128_load32_lane(key + wasm_u32x4_extract_lane(at, 1), raw, 1);
        raw = wasm_v128_load32_lane(key + wasm_u32x4_extract_lane(at, 2), raw, 2);
        raw = wasm_v128_load32_lane(key + wasm_u32x4_extract_lane(at, 3), raw, 3);
        const v128_t s = wasm_v128_and(raw, strip);
        if (wasm_v128_any_true(wasm_v128_or(wasm_u32x4_ge(s, base), wasm_v128_and(raw, mark)))) break;
        const v128_t fs = wasm_f32x4_convert_u32x4(s);
        if (!wasm_v128_any_true(wasm_v128_or(wasm_v128_xor(wasm_v128_load(rows + k), at),
                                             wasm_v128_xor(wasm_v128_load(slotBits + k), fs)))) continue;
        wasm_v128_store(rows + k, at);
        wasm_v128_store(slotBits + k, fs);
        *diff = 1u;
        k += 4u;
        break;
      }
      /* Every block held already, or one that is not plain: the caller goes on from k. */
      if (*diff == 0u) return k;
    }
    /* *diff is set: every block is stored, none compared. */
    for (; k + 4u <= n; k += 4u) {
      const v128_t at = wasm_v128_load(idx + k);
      v128_t raw = wasm_v128_load32_zero(key + wasm_u32x4_extract_lane(at, 0));
      raw = wasm_v128_load32_lane(key + wasm_u32x4_extract_lane(at, 1), raw, 1);
      raw = wasm_v128_load32_lane(key + wasm_u32x4_extract_lane(at, 2), raw, 2);
      raw = wasm_v128_load32_lane(key + wasm_u32x4_extract_lane(at, 3), raw, 3);
      const v128_t s = wasm_v128_and(raw, strip);
      if (wasm_v128_any_true(wasm_v128_or(wasm_u32x4_ge(s, base), wasm_v128_and(raw, mark)))) break;
      wasm_v128_store(rows + k, at);
      wasm_v128_store(slotBits + k, wasm_f32x4_convert_u32x4(s));
    }
  } else {
    const v128_t four = wasm_i32x4_splat(4);
    v128_t at = wasm_i32x4_make((int32_t)k, (int32_t)k + 1, (int32_t)k + 2, (int32_t)k + 3);
    if (*diff == 0u) {
      for (; k + 4u <= n; k += 4u, at = wasm_i32x4_add(at, four)) {
        const v128_t raw = wasm_v128_load(key + k);
        const v128_t s = wasm_v128_and(raw, strip);
        if (wasm_v128_any_true(wasm_v128_or(wasm_u32x4_ge(s, base), wasm_v128_and(raw, mark)))) break;
        const v128_t fs = wasm_f32x4_convert_u32x4(s);
        if (!wasm_v128_any_true(wasm_v128_or(wasm_v128_xor(wasm_v128_load(rows + k), at),
                                             wasm_v128_xor(wasm_v128_load(slotBits + k), fs)))) continue;
        wasm_v128_store(rows + k, at);
        wasm_v128_store(slotBits + k, fs);
        *diff = 1u;
        k += 4u;
        at = wasm_i32x4_add(at, four);
        break;
      }
      if (*diff == 0u) return k;
    }
    for (; k + 4u <= n; k += 4u, at = wasm_i32x4_add(at, four)) {
      const v128_t raw = wasm_v128_load(key + k);
      const v128_t s = wasm_v128_and(raw, strip);
      if (wasm_v128_any_true(wasm_v128_or(wasm_u32x4_ge(s, base), wasm_v128_and(raw, mark)))) break;
      wasm_v128_store(rows + k, at);
      wasm_v128_store(slotBits + k, wasm_f32x4_convert_u32x4(s));
    }
  }
  return k;
}

INLINE uint32_t pack_keyed(const uint32_t *t, const uint32_t *key, uint32_t indices, uint32_t count, uint32_t cap,
                           double invDepthDenom, float *slots, uint32_t keyBase, uint32_t *updates,
                           uint32_t *results, uint32_t *texUpdates, uint32_t *held, uint32_t *heldTex, uint32_t *marks,
                           uint32_t markRows, uint32_t *rows, const uint32_t *G, const int withGbuf,
                           const int withBands, const int gbufStatics, uint32_t recordKeys, const int pieces,
                           uint32_t *extra, const int sendAll, const int byRoot) {
  float *GW = withGbuf ? (float *)(uintptr_t)G[GB_DST] : 0;
  const uint8_t *GF = withGbuf ? (const uint8_t *)(uintptr_t)G[GB_FLAGS] : 0;
  const uint8_t *GS = withGbuf ? (const uint8_t *)(uintptr_t)G[GB_SELF] : 0;
  const uint32_t selfN = GS ? G[GB_SELF_N] : 0;
  const int16_t *GZ = withBands ? (const int16_t *)(uintptr_t)G[GB_ZINDEX] : 0;
  const uint32_t entities = withGbuf ? G[GB_ENTITIES] : 0;
  const uint32_t *GO = withGbuf ? (const uint32_t *)(uintptr_t)G[GB_DECO_OWNER] : 0;
  const uint32_t decoN = GO ? G[GB_DECO_N] : 0;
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
  c.TOU = U32(t, COL_TILE_OFFSET_U);
  c.TOV = U32(t, COL_TILE_OFFSET_V);
  c.TEX = U32(t, COL_TEXTURE_ID);
  c.AS = t[COL_ANIM_START] ? U32(t, COL_ANIM_START) : 0;
  c.AW = t[COL_ANIM_WORD] && t[COL_ANIM_START] ? U32(t, COL_ANIM_WORD) : 0;
  c.recordKeys = recordKeys;
  c.GF = GF;
  c.GS = GS;
  c.selfN = selfN;
  c.entities = entities;
  c.decoOwner = GO;
  c.decoN = decoN;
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
  c.tintUpdates = extra && !sendAll && extra[EXTRA_TINT_AT] ? (uint32_t *)(uintptr_t)extra[EXTRA_TINT_AT] : 0;
  c.wu = 0;
  const uint32_t words = (markRows + 31u) >> 5;
  __builtin_memset(marks, 0, words * 4u);
  const uint32_t n = count < cap ? count : cap;
  uint32_t out = n;
  /* DX-ONEPATH: the slots as the words they hold (read and written through this one type), and the bits of the row words
     and slots that differ from the ones their places held. */
  uint32_t *const slotBits = (uint32_t *)slots;
  uint32_t streamDiff = 0;
  if (pieces) {
    /* DX-GPUANIM phase 6: the loop below's, a row L instances (L = its pieces byte, 1 where it is 0). */
    const uint8_t *P = U8(t, COL_PIECES);
    uint32_t m = 0;
    /* N-719 item 2: the drawn roots, whose words byRoot writes one after the other. */
    uint32_t g = 0;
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
        uint32_t high = 0;
        int32_t z = 0;
        if (raw != KEY_NONE && e < entities) {
          word = e % 65535u + 1u + ((uint32_t)(GF[e] & 63u) << 16) + (e < selfN ? (uint32_t)(GS[e] & 3u) << 22 : 0u);
          high = e / 65535u;
          if (withBands) z = GZ[e];
        } else if (decoN) {
          word = gbuf_owner_word(GO, decoN, e, entities);
          high = word >> 24;
          word &= 0xffffffu;
        }
        if (withBands && z != lastZ) {
          if (lastZ != -32769 && band < GBUF_MAX_BANDS - 1) band++;
          lastZ = z;
        }
        fw = (float)word;
        fb = (float)(band + (high << 8));
        if (byRoot) {
          float *gw = GW + (g++) * GBUF_FLOATS;
          gbufChanged |= (uint32_t)(gw[0] != fw) | (uint32_t)(gw[1] != fb);
          gw[0] = fw;
          gw[1] = fb;
          gw[2] = GBUF_FOOT_NONE;
        }
      }
      const float fs = (float)s;
      uint32_t fsBits;
      __builtin_memcpy(&fsBits, &fs, 4);
      for (uint32_t j = 0; j < width; j++) {
        const uint32_t word = i | (j << 24);
        streamDiff |= (rows[m + j] ^ word) | (slotBits[(m + j) * SLOT_FLOATS] ^ fsBits);
        rows[m + j] = word;
        slotBits[(m + j) * SLOT_FLOATS] = fsBits;
        if (withGbuf && !gbufStatics && !byRoot) {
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
  /* A row an instance (none in the pieces form: a constant, so this loop is not in its copy). E-683: without the
     G-buffer words (a constant), the blocks of four rows none keyless nor marked go as vectors (plain_quads); this loop's
     body takes the others a row at a time, then plain_quads goes on from the next block. */
  const uint32_t plainRows = pieces ? 0u : n;
  uint32_t quadsFrom = 0;
  for (uint32_t k = 0; k < plainRows; k++) {
    if (!withGbuf && k == quadsFrom) {
      k = plain_quads(k, plainRows, idx, key, keyBase, rows, slotBits, &streamDiff);
      if (k >= plainRows) break;
      quadsFrom = k + 4u;
    }
    const uint32_t i = indices ? idx[k] : k;
    streamDiff |= rows[k] ^ i;
    rows[k] = i;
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
    streamDiff |= slotBits[k * SLOT_FLOATS] ^ fsBits;
    slotBits[k * SLOT_FLOATS] = fsBits;
    if (withGbuf && !gbufStatics) {
      const uint32_t e = raw & ~KEY_FLAGS;
      uint32_t word = 0;
      uint32_t high = 0;
      int32_t z = 0;
      if (raw != KEY_NONE && e < entities) {
        word = e % 65535u + 1u + ((uint32_t)(GF[e] & 63u) << 16) + (e < selfN ? (uint32_t)(GS[e] & 3u) << 22 : 0u);
        high = e / 65535u;
        if (withBands) z = GZ[e];
      } else if (decoN) {
        word = gbuf_owner_word(GO, decoN, e, entities);
        high = word >> 24;
        word &= 0xffffffu;
      }
      if (withBands && z != lastZ) {
        if (lastZ != -32769 && band < GBUF_MAX_BANDS - 1) band++;
        lastZ = z;
      }
      float *gw = GW + k * GBUF_FLOATS;
      const float fw = (float)word;
      const float fb = (float)(band + (high << 8));
      /* The word and the band; the foot is always GBUF_FOOT_NONE here (an owned decoration's is its painter's, which its
         row carries), and the renderer takes the answer only after a frame drawn keyed with the words (which wrote the
         same foot). */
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
  results[0] = c.u;
  results[1] = tu;
  if (withGbuf) results[2] = gbufChanged;
  if (extra) {
    extra[0] = streamDiff != 0;
    extra[1] = c.kmin;
    extra[2] = c.kmax;
    extra[3] = c.over;
    extra[EXTRA_TINT_COUNT] = c.wu;
  }
  return out;
}

/* The keyed pack without the G-buffer words. E-387's forms with the words are other exports (pack_keyed_gbuf_forms), so
   this one's code stays its own copy (with the words' forms in the same export, the plain pack ran 7.8 % slower). */
INLINE uint32_t pack_keyed_forms(const uint32_t *t, const uint32_t *key, uint32_t indices, uint32_t count, uint32_t cap,
                                 double invDepthDenom, float *slots, uint32_t keyBase, uint32_t *updates,
                                 uint32_t *results, uint32_t *texUpdates, uint32_t *held, uint32_t *heldTex,
                                 uint32_t *marks, uint32_t markRows, uint32_t *rows, uint32_t recordKeys,
                                 const int pieces, uint32_t *extra, const int sendAll) {
  return pack_keyed(t, key, indices, count, cap, invDepthDenom, slots, keyBase, updates, results, texUpdates, held,
                    heldTex, marks, markRows, rows, 0, 0, 0, 0, recordKeys, pieces, extra, sendAll, 0);
}

/* E-387: the keyed pack's forms with the G-buffer words (the block at G), each a copy of its own: with the words' bands
   (a zIndex column in the block) or without. E-455 step 3: gbufStatics (without bands) writes a slot's word into its
   statics update instead of each drawn instance's words; with bands it is ignored. N-719 item 2: byRoot (pre-render's
   _all forms) writes a drawn piece root's words once, the roots in draw order. */
INLINE uint32_t pack_keyed_gbuf_forms(const uint32_t *t, const uint32_t *key, uint32_t indices, uint32_t count,
                                      uint32_t cap, double invDepthDenom, float *slots, uint32_t keyBase,
                                      uint32_t *updates, uint32_t *results, uint32_t *texUpdates, uint32_t *held,
                                      uint32_t *heldTex, uint32_t *marks, uint32_t markRows, uint32_t *rows,
                                      const uint32_t *G, const int gbufStatics, uint32_t recordKeys,
                                      const int pieces, uint32_t *extra, const int sendAll, const int byRoot) {
  if (G[GB_ZINDEX]) {
    return pack_keyed(t, key, indices, count, cap, invDepthDenom, slots, keyBase, updates, results, texUpdates,
                      held, heldTex, marks, markRows, rows, G, 1, 1, 0, recordKeys, pieces, extra, sendAll, byRoot);
  }
  return pack_keyed(t, key, indices, count, cap, invDepthDenom, slots, keyBase, updates, results, texUpdates, held,
                    heldTex, marks, markRows, rows, G, 1, 0, gbufStatics, recordKeys, pieces, extra, sendAll, byRoot);
}

/* E-177, E-201: each drawn instance's queue row at dstRows (a u32: row | layer << 24) and its slot at dstSlots, the
   updates at updatesByte (room for cap), the results at resultsByte; the queue's key column at keyByte. E-189: the
   texture updates at texUpdatesByte (room for cap; 0: none). E-492: the words the renderer's statics hold at heldByte
   (KEYED_HELD_WORDS u32 a key, keyBase + cap keys). E-193: at marksByte, room for a bit a queue row of the first
   markRows (scratch: the marked rows, packed in the queue's order). E-361: the held texture words at heldTexByte (a u32
   a key, the same keys; 0: the held words keep them). DX-ONEPATH: the instance stream's change and the sent keys' range
   at extraByte (pack_keyed's `extra`, three u32; 0: none), the last argument of each keyed export but the _all ones.
   DX-GPUANIM phase 6: with `pieces` (the queue's pieces column written this frame, and in the table), a piece root's
   row is its layers' instances (pack_keyed's pieces form, a copy of its own). */
__attribute__((export_name("pack_sprites_keyed_rows")))
uint32_t pack_sprites_keyed_rows(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap,
                                 double invDepthDenom, uint32_t dstRows, uint32_t dstSlots, uint32_t keyBase,
                                 uint32_t updatesByte, uint32_t resultsByte, uint32_t texUpdatesByte, uint32_t heldByte,
                                 uint32_t marksByte, uint32_t markRows, uint32_t heldTexByte,
                            uint32_t recordKeys, uint32_t pieces, uint32_t extraByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  if (pieces && t[COL_PIECES]) {
    return pack_keyed_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap,
                            invDepthDenom, (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte,
                            (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                            (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte, (uint32_t *)(uintptr_t)marksByte,
                            markRows, (uint32_t *)(uintptr_t)dstRows, recordKeys, 1, (uint32_t *)(uintptr_t)extraByte, 0);
  }
  return pack_keyed_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap,
                          invDepthDenom, (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte,
                          (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                          (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte, (uint32_t *)(uintptr_t)marksByte, markRows,
                          (uint32_t *)(uintptr_t)dstRows, recordKeys, 0, (uint32_t *)(uintptr_t)extraByte, 0);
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
                                 cap, invDepthDenom, (float *)(uintptr_t)dstSlots, keyBase,
                                 (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                                 (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                                 (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows,
                                 (const uint32_t *)(uintptr_t)gbufByte, 0, recordKeys, 1, (uint32_t *)(uintptr_t)extraByte, 0, 0);
  }
  return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count,
                               cap, invDepthDenom, (float *)(uintptr_t)dstSlots, keyBase,
                               (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                               (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                               (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows,
                               (const uint32_t *)(uintptr_t)gbufByte, 0, recordKeys, 0, (uint32_t *)(uintptr_t)extraByte, 0, 0);
}

/* E-455 step 3: pack_sprites_keyed_rows_gbuf with each slot's word in its statics update (the third texel's last lane)
   and no words a drawn instance, for a frame whose words have no bands (results[2] 0: nothing to copy); DX-GPUANIM
   phase 6: and `pieces`, as pack_sprites_keyed_rows takes it. */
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
                                 cap, invDepthDenom, (float *)(uintptr_t)dstSlots, keyBase,
                                 (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                                 (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                                 (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows,
                                 (const uint32_t *)(uintptr_t)gbufByte, 1, recordKeys, 1, (uint32_t *)(uintptr_t)extraByte, 0, 0);
  }
  return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count,
                               cap, invDepthDenom, (float *)(uintptr_t)dstSlots, keyBase,
                               (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                               (uint32_t *)(uintptr_t)texUpdatesByte, (uint32_t *)(uintptr_t)heldByte, (uint32_t *)(uintptr_t)heldTexByte,
                               (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows,
                               (const uint32_t *)(uintptr_t)gbufByte, 1, recordKeys, 0, (uint32_t *)(uintptr_t)extraByte, 0, 0);
}

/* DX-ONEPATH step 1(c): the keyed exports above as pre-render runs them (preRender.packGpuSprites 'preRender'): no held
   words and no results' words (extra), every marked row and every row without a key listed (keyed_send's sendAll). The
   marks count from the frame Pixi last drew keyed (the keyed header's DRAWN, read by the emit), so a frame Pixi skips, or
   a value changed and changed back across frames in flight, still ends with the GPU holding each row's statics. The
   stream's and the G-buffer words' compares (extra[0], results[2]) are against what the destination held, another queue
   buffer's frame: the renderer uploads the stream and the words every frame. Each its own copy of pack_keyed. */
__attribute__((export_name("pack_sprites_keyed_rows_all")))
uint32_t pack_sprites_keyed_rows_all(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count, uint32_t cap,
                                     double invDepthDenom, uint32_t dstRows, uint32_t dstSlots, uint32_t keyBase,
                                     uint32_t updatesByte, uint32_t resultsByte, uint32_t texUpdatesByte,
                                     uint32_t marksByte, uint32_t markRows, uint32_t recordKeys, uint32_t pieces) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  if (pieces && t[COL_PIECES]) {
    return pack_keyed_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom,
                            (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                            0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, recordKeys, 1, 0, 1);
  }
  return pack_keyed_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom,
                          (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                          0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, recordKeys, 0, 0, 1);
}

__attribute__((export_name("pack_sprites_keyed_rows_gbuf_all")))
uint32_t pack_sprites_keyed_rows_gbuf_all(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count,
                                          uint32_t cap, double invDepthDenom, uint32_t dstRows, uint32_t dstSlots,
                                          uint32_t keyBase, uint32_t updatesByte, uint32_t resultsByte,
                                          uint32_t texUpdatesByte, uint32_t marksByte, uint32_t markRows,
                                          uint32_t gbufByte, uint32_t recordKeys, uint32_t pieces) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  if (pieces && t[COL_PIECES]) {
    return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom,
                                 (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                                 (uint32_t *)(uintptr_t)texUpdatesByte, 0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows,
                                 (const uint32_t *)(uintptr_t)gbufByte, 0, recordKeys, 1, 0, 1, 1);
  }
  return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom,
                               (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                               0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, (const uint32_t *)(uintptr_t)gbufByte, 0,
                               recordKeys, 0, 0, 1, 1);
}

__attribute__((export_name("pack_sprites_keyed_rows_gbuf_statics_all")))
uint32_t pack_sprites_keyed_rows_gbuf_statics_all(uint32_t table, uint32_t keyByte, uint32_t indices, uint32_t count,
                                                  uint32_t cap, double invDepthDenom, uint32_t dstRows, uint32_t dstSlots,
                                                  uint32_t keyBase, uint32_t updatesByte, uint32_t resultsByte,
                                                  uint32_t texUpdatesByte, uint32_t marksByte, uint32_t markRows,
                                                  uint32_t gbufByte, uint32_t recordKeys, uint32_t pieces) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  if (pieces && t[COL_PIECES]) {
    return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom,
                                 (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte,
                                 (uint32_t *)(uintptr_t)texUpdatesByte, 0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows,
                                 (const uint32_t *)(uintptr_t)gbufByte, 1, recordKeys, 1, 0, 1, 1);
  }
  return pack_keyed_gbuf_forms(t, (const uint32_t *)(uintptr_t)keyByte, indices, count, cap, invDepthDenom,
                               (float *)(uintptr_t)dstSlots, keyBase, (uint32_t *)(uintptr_t)updatesByte, (uint32_t *)(uintptr_t)resultsByte, (uint32_t *)(uintptr_t)texUpdatesByte,
                               0, 0, (uint32_t *)(uintptr_t)marksByte, markRows, (uint32_t *)(uintptr_t)dstRows, (const uint32_t *)(uintptr_t)gbufByte, 1,
                               recordKeys, 0, 0, 1, 1);
}

/* DX-ONEPATH: the poses of keyed frames drawn by queue row (E-201: the GPU holds the queue's pose columns x, y, rotC and
   rotS, and DX-WORLD3D 1b the lift, as POSE_BLOCKS blocks of `block` floats, spriteIndexed.js) sent as they change, not
   every row's every frame. The lift is the row's z times `lift` (the camera's heightScaleY, as an f32: f32 times f32, as
   the JS fallback's Math.fround computes it), so the GPU raises the drawn row and keeps its floor y. `held` (POSE_BLOCKS
   blocks of `block` floats at heldByte) holds what the renderer's pose texture or buffer holds; it starts at zeros, as
   they do. The queue's rows [0, count) (the table's x, y, rotC, rotS and z columns) are compared with it by bits four rows
   at a time (a quad: one texel of each block): a quad any of whose words differs takes the queue's words into `held` and
   goes into `records` (POSE_RECORD_WORDS u32: the quad, three zeros, then the x, y, rotC, rotS and lift words of its four
   rows, one block's texel each) while fewer than `limit` went there; the renderer scatters those (staticsScatterGl.js,
   staticsScatterGpu.js) or, past a share, sends the texture rows they span from `held` (instancedSpriteBatch.js). A row
   past count in the last quad keeps its held words. Bits, not values: -0 against 0, or a NaN, is a change the GPU sees.
   out (five u32): the quads that changed, the least and the greatest of them (0xffffffff and 0: none), the records
   written, and (E-684) the blocks any of them changed, a bit a block (x 1, y 2, rotC 4, rotS 8, the lift 16): a
   dense send leaves the others, which the GPU holds already (bunnyMark's sprites never turn: half the pose bytes). */
#define POSE_BLOCKS 5
#define POSE_RECORD_WORDS (4 + 4 * POSE_BLOCKS)

INLINE void pose_quad_sent(uint32_t g, v128_t x, v128_t y, v128_t c, v128_t s, v128_t l, float *hx, float *hy, float *hc,
                           float *hs, float *hl, uint32_t *records, uint32_t *written, uint32_t limit) {
  wasm_v128_store(hx, x);
  wasm_v128_store(hy, y);
  wasm_v128_store(hc, c);
  wasm_v128_store(hs, s);
  wasm_v128_store(hl, l);
  if (*written < limit) {
    uint32_t *r = records + *written * POSE_RECORD_WORDS;
    wasm_v128_store(r, wasm_i32x4_make((int32_t)g, 0, 0, 0));
    wasm_v128_store(r + 4, x);
    wasm_v128_store(r + 8, y);
    wasm_v128_store(r + 12, c);
    wasm_v128_store(r + 16, s);
    wasm_v128_store(r + 20, l);
    (*written)++;
  }
}

/* A quad's words against the held ones: 0 where no bit differs, else the blocks that differ (E-684: a bit a block,
   worked out only for a quad that differs). */
INLINE uint32_t pose_quad_differs(v128_t x, v128_t y, v128_t c, v128_t s, v128_t l, const float *hx, const float *hy,
                                  const float *hc, const float *hs, const float *hl) {
  const v128_t dx = wasm_v128_xor(x, wasm_v128_load(hx));
  const v128_t dy = wasm_v128_xor(y, wasm_v128_load(hy));
  const v128_t dc = wasm_v128_xor(c, wasm_v128_load(hc));
  const v128_t ds = wasm_v128_xor(s, wasm_v128_load(hs));
  const v128_t dl = wasm_v128_xor(l, wasm_v128_load(hl));
  if (!wasm_v128_any_true(wasm_v128_or(wasm_v128_or(wasm_v128_or(dx, dy), wasm_v128_or(dc, ds)), dl))) return 0u;
  return (uint32_t)wasm_v128_any_true(dx) | (uint32_t)wasm_v128_any_true(dy) << 1 | (uint32_t)wasm_v128_any_true(dc) << 2
         | (uint32_t)wasm_v128_any_true(ds) << 3 | (uint32_t)wasm_v128_any_true(dl) << 4;
}

__attribute__((export_name("keyed_pose_diff")))
void keyed_pose_diff(uint32_t table, uint32_t count, uint32_t heldByte, uint32_t block, uint32_t recordsByte,
                     uint32_t limit, uint32_t outByte, float lift) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const float *X = F32(t, COL_X);
  const float *Y = F32(t, COL_Y);
  const float *C = F32(t, COL_ROT_C);
  const float *S = F32(t, COL_ROT_S);
  const float *Z = F32(t, COL_Z);
  const v128_t k = wasm_f32x4_splat(lift);
  float *hX = (float *)(uintptr_t)heldByte;
  float *hY = hX + block;
  float *hC = hX + 2u * block;
  float *hS = hX + 3u * block;
  float *hL = hX + 4u * block;
  uint32_t *records = (uint32_t *)(uintptr_t)recordsByte;
  uint32_t *out = (uint32_t *)(uintptr_t)outByte;
  const uint32_t n = count < block ? count : block;
  const uint32_t whole = n >> 2;
  uint32_t changed = 0;
  uint32_t written = 0;
  uint32_t gmin = 0xffffffffu;
  uint32_t gmax = 0;
  uint32_t blocks = 0;
  for (uint32_t g = 0; g < whole; g++) {
    const uint32_t r = g << 2;
    const v128_t x = wasm_v128_load(X + r);
    const v128_t y = wasm_v128_load(Y + r);
    const v128_t c = wasm_v128_load(C + r);
    const v128_t s = wasm_v128_load(S + r);
    const v128_t l = wasm_f32x4_mul(wasm_v128_load(Z + r), k);
    const uint32_t bits = pose_quad_differs(x, y, c, s, l, hX + r, hY + r, hC + r, hS + r, hL + r);
    if (!bits) continue;
    blocks |= bits;
    pose_quad_sent(g, x, y, c, s, l, hX + r, hY + r, hC + r, hS + r, hL + r, records, &written, limit);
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
    float ql[4] __attribute__((aligned(16)));
    for (uint32_t j = 0; j < 4u; j++) {
      const int own = j < rest;
      qx[j] = own ? X[r + j] : hX[r + j];
      qy[j] = own ? Y[r + j] : hY[r + j];
      qc[j] = own ? C[r + j] : hC[r + j];
      qs[j] = own ? S[r + j] : hS[r + j];
      ql[j] = own ? Z[r + j] * lift : hL[r + j];
    }
    const v128_t x = wasm_v128_load(qx);
    const v128_t y = wasm_v128_load(qy);
    const v128_t c = wasm_v128_load(qc);
    const v128_t s = wasm_v128_load(qs);
    const v128_t l = wasm_v128_load(ql);
    const uint32_t bits = pose_quad_differs(x, y, c, s, l, hX + r, hY + r, hC + r, hS + r, hL + r);
    if (bits) {
      blocks |= bits;
      pose_quad_sent(g, x, y, c, s, l, hX + r, hY + r, hC + r, hS + r, hL + r, records, &written, limit);
      changed++;
      gmin = g < gmin ? g : gmin;
      gmax = g;
    }
  }
  out[0] = changed;
  out[1] = gmin;
  out[2] = gmax;
  out[3] = written;
  out[4] = blocks;
}

/* N-536: whether any of the queue's rows [0, count) has a z whose bits are not all 0 (a -0 counts: its lift is a -0, which
   the GPU holds as another word). A frame with none, onto lifts the GPU holds as zeros, compares and sends four pose
   blocks, not five (keyed_pose_diff_flat, keyed_pose_take_flat). */
__attribute__((export_name("pose_z_any")))
uint32_t pose_z_any(uint32_t table, uint32_t count) {
  return any_bits((const uint32_t *)F32((const uint32_t *)(uintptr_t)table, COL_Z), count);
}

/* A quad's four pose words against the held ones (keyed_pose_diff_flat): 0 where no bit differs, else the blocks that
   differ (E-684, as pose_quad_differs). */
INLINE uint32_t pose_quad_differs_flat(v128_t x, v128_t y, v128_t c, v128_t s, const float *hx, const float *hy,
                                       const float *hc, const float *hs) {
  const v128_t dx = wasm_v128_xor(x, wasm_v128_load(hx));
  const v128_t dy = wasm_v128_xor(y, wasm_v128_load(hy));
  const v128_t dc = wasm_v128_xor(c, wasm_v128_load(hc));
  const v128_t ds = wasm_v128_xor(s, wasm_v128_load(hs));
  if (!wasm_v128_any_true(wasm_v128_or(wasm_v128_or(dx, dy), wasm_v128_or(dc, ds)))) return 0u;
  return (uint32_t)wasm_v128_any_true(dx) | (uint32_t)wasm_v128_any_true(dy) << 1 | (uint32_t)wasm_v128_any_true(dc) << 2
         | (uint32_t)wasm_v128_any_true(ds) << 3;
}

INLINE void pose_quad_sent_flat(uint32_t g, v128_t x, v128_t y, v128_t c, v128_t s, float *hx, float *hy, float *hc,
                                float *hs, uint32_t *records, uint32_t *written, uint32_t limit) {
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
    wasm_v128_store(r + 20, wasm_i32x4_splat(0));
    (*written)++;
  }
}

/* N-536: keyed_pose_diff for a frame whose rows all stand on the floor (pose_z_any 0) while the held lifts are all zeros:
   the x, y, rotC and rotS blocks alone compared and taken, the lift block neither read nor written (a record's lift words
   are zeros, which the GPU holds already). Its own copy of the loop (ENGINE_CODE_RULES: no loop-invariant branch). */
__attribute__((export_name("keyed_pose_diff_flat")))
void keyed_pose_diff_flat(uint32_t table, uint32_t count, uint32_t heldByte, uint32_t block, uint32_t recordsByte,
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
  uint32_t blocks = 0;
  for (uint32_t g = 0; g < whole; g++) {
    const uint32_t r = g << 2;
    const v128_t x = wasm_v128_load(X + r);
    const v128_t y = wasm_v128_load(Y + r);
    const v128_t c = wasm_v128_load(C + r);
    const v128_t s = wasm_v128_load(S + r);
    const uint32_t bits = pose_quad_differs_flat(x, y, c, s, hX + r, hY + r, hC + r, hS + r);
    if (!bits) continue;
    blocks |= bits;
    pose_quad_sent_flat(g, x, y, c, s, hX + r, hY + r, hC + r, hS + r, records, &written, limit);
    changed++;
    gmin = g < gmin ? g : gmin;
    gmax = g;
  }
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
    const uint32_t bits = pose_quad_differs_flat(x, y, c, s, hX + r, hY + r, hC + r, hS + r);
    if (bits) {
      blocks |= bits;
      pose_quad_sent_flat(g, x, y, c, s, hX + r, hY + r, hC + r, hS + r, records, &written, limit);
      changed++;
      gmin = g < gmin ? g : gmin;
      gmax = g;
    }
  }
  out[0] = changed;
  out[1] = gmin;
  out[2] = gmax;
  out[3] = written;
  out[4] = blocks;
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
   rotS copied into the held poses as they are (memory.copy), and their lifts (z times `lift`, DX-WORLD3D 1b), every quad
   of them reported changed (out: the quads, 0, the last quad, no records). The renderer sends the texture rows they span
   from the held poses, as a dense diff does. */
__attribute__((export_name("keyed_pose_take")))
void keyed_pose_take(uint32_t table, uint32_t count, uint32_t heldByte, uint32_t block, uint32_t outByte, float lift) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  float *held = (float *)(uintptr_t)heldByte;
  uint32_t *out = (uint32_t *)(uintptr_t)outByte;
  const uint32_t n = count < block ? count : block;
  __builtin_memcpy(held, F32(t, COL_X), n * 4u);
  __builtin_memcpy(held + block, F32(t, COL_Y), n * 4u);
  __builtin_memcpy(held + 2u * block, F32(t, COL_ROT_C), n * 4u);
  __builtin_memcpy(held + 3u * block, F32(t, COL_ROT_S), n * 4u);
  const float *Z = F32(t, COL_Z);
  float *hL = held + 4u * block;
  const v128_t k = wasm_f32x4_splat(lift);
  const uint32_t whole = n & ~3u;
  for (uint32_t i = 0; i < whole; i += 4u) wasm_v128_store(hL + i, wasm_f32x4_mul(wasm_v128_load(Z + i), k));
  for (uint32_t i = whole; i < n; i++) hL[i] = Z[i] * lift;
  const uint32_t quads = (n + 3u) >> 2;
  out[0] = quads;
  out[1] = quads ? 0u : 0xffffffffu;
  out[2] = quads ? quads - 1u : 0u;
  out[3] = 0;
  out[4] = quads ? 31u : 0u;
}

/* N-536: keyed_pose_take for a frame whose rows all stand on the floor while the held lifts are all zeros: the x, y,
   rotC and rotS blocks taken, the lift block left as it is. */
__attribute__((export_name("keyed_pose_take_flat")))
void keyed_pose_take_flat(uint32_t table, uint32_t count, uint32_t heldByte, uint32_t block, uint32_t outByte) {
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
  out[4] = quads ? 15u : 0u;
}

/* E-684: the pose blocks one at a time, while some move (the last frame changed most of their quads: bunnyMark's x
   and y every frame) and the others stand (its rotC and rotS never change). Block b (0 to 3: x, y, rotC, rotS, the
   queue's columns COL_X, COL_Y, COL_ROT_C, COL_ROT_S; never the lift: a frame with one compares all five) of the queue's
   rows [0, count) against the held block (heldByte + b * block floats): pose_block_diff compares it alone, as
   keyed_pose_diff_flat does all four (bits, a quad at a time, the quads that differ taken into it; a row past count in
   the last quad keeps its held words), with no records; pose_block_take copies it as it is (memory.copy) and reports
   every quad. out: the quads that changed, the least and the greatest (0xffffffff and 0: none), 0, and the block's bit
   where any changed. */
INLINE const float *pose_block_column(const uint32_t *t, uint32_t b) {
  return F32(t, b < 2u ? COL_X + b : COL_ROT_C + (b - 2u));
}

__attribute__((export_name("pose_block_diff")))
void pose_block_diff(uint32_t table, uint32_t b, uint32_t count, uint32_t heldByte, uint32_t block, uint32_t outByte) {
  const float *Q = pose_block_column((const uint32_t *)(uintptr_t)table, b);
  float *H = (float *)(uintptr_t)heldByte + b * block;
  uint32_t *out = (uint32_t *)(uintptr_t)outByte;
  const uint32_t n = count < block ? count : block;
  const uint32_t whole = n >> 2;
  uint32_t changed = 0;
  uint32_t gmin = 0xffffffffu;
  uint32_t gmax = 0;
  for (uint32_t g = 0; g < whole; g++) {
    const uint32_t r = g << 2;
    const v128_t q = wasm_v128_load(Q + r);
    if (!wasm_v128_any_true(wasm_v128_xor(q, wasm_v128_load(H + r)))) continue;
    wasm_v128_store(H + r, q);
    changed++;
    gmin = g < gmin ? g : gmin;
    gmax = g;
  }
  const uint32_t rest = n & 3u;
  if (rest != 0u) {
    const uint32_t r = whole << 2;
    float qw[4] __attribute__((aligned(16)));
    for (uint32_t j = 0; j < 4u; j++) qw[j] = j < rest ? Q[r + j] : H[r + j];
    const v128_t q = wasm_v128_load(qw);
    if (wasm_v128_any_true(wasm_v128_xor(q, wasm_v128_load(H + r)))) {
      wasm_v128_store(H + r, q);
      changed++;
      gmin = whole < gmin ? whole : gmin;
      gmax = whole;
    }
  }
  out[0] = changed;
  out[1] = gmin;
  out[2] = gmax;
  out[3] = 0;
  out[4] = changed ? 1u << b : 0u;
}

__attribute__((export_name("pose_block_take")))
void pose_block_take(uint32_t table, uint32_t b, uint32_t count, uint32_t heldByte, uint32_t block, uint32_t outByte) {
  const float *Q = pose_block_column((const uint32_t *)(uintptr_t)table, b);
  float *H = (float *)(uintptr_t)heldByte + b * block;
  uint32_t *out = (uint32_t *)(uintptr_t)outByte;
  const uint32_t n = count < block ? count : block;
  __builtin_memcpy(H, Q, n * 4u);
  const uint32_t quads = (n + 3u) >> 2;
  out[0] = quads;
  out[1] = quads ? 0u : 0xffffffffu;
  out[2] = quads ? quads - 1u : 0u;
  out[3] = 0;
  out[4] = quads ? 1u << b : 0u;
}

/* E-479: the opaque pass's rows of a by-row keyed frame (opaquePass.js), nearest first: of its n draw slots, from the last,
   slot k's row word (rowsByte, a u32, as pack_sprites_keyed_rows writes it) and statics key (slotsByte, a float a slot)
   with k as a float, OPAQUE_ROW_FLOATS at outByte, for the rows whose alpha packs to 255 (packed_tint: a * 255 + 0.5 is
   255 or more, which a float is from OPAQUE_ALPHA up, and NaN is not) and whose frame (its texture, under `frames`) has
   none of `mask` in texelsByte (a byte a frame). Four slots at a time: a block that is all opaque is three stores, one
   with none is skipped, and a mixed one stores every slot's row and steps over those that are not (outByte has room for
   n rows). E-690: with the cover of some of the rows' slices (opaque_walk). Returns the rows. */
#define OPAQUE_ROW_FLOATS 3
/* E-569: a keyed frame's opaque row on WebGPU, the draw slot alone (opaque_keyed_slots). */
#define OPAQUE_SLOT_FLOATS 1
/* E-203: a row word's top byte that makes it a decoration's instance (decorationGpuSway.js DECO_ROW_MARK): the GPU draws
   it from the decorations' copy. The opaque pass leaves it out: no queue row holds its alpha or texture. */
#define DECO_ROW_TOP 255u
#define OPAQUE_ALPHA 0x1.feff00p-1f
/* E-690: what a walk over a frame's slots writes: by row (the row word, the key, the slot), the slot alone, or nothing
   (the cover alone). */
#define OPAQUE_ROWS 0
#define OPAQUE_SLOTS 1
#define OPAQUE_COVER 2
/* E-690: the most slices a frame's cover is worked out in (gpuPackClient.js: the results hold a double each). */
#define OPAQUE_COVER_SLICES 16u

INLINE uint32_t opaque_frame(uint32_t tex, const uint8_t *texels, uint32_t frames, uint32_t mask) {
  return tex < frames && (texels[tex] & mask) == 0;
}

INLINE float opaque_cover(uint32_t i, uint32_t tex, const float *area, uint32_t areas, const float *SX, const float *SY) {
  return tex < areas ? __builtin_fabsf(area[tex] * SX[i] * SY[i]) : 0.0f;
}

/* A frame's slots as the opaque walk reads them: the queue's columns, the slots' row words and keys, the frames' tables. */
typedef struct {
  const float *A, *SX, *SY;
  const uint32_t *TX;
  const uint32_t *rows;
  const float *slots;
  const uint8_t *texels;
  const float *area;
  uint32_t frames, areas, mask;
} OpaqueFrame;

/* E-690: the cover of the slots of a block that `ok` takes (lane j: queue row i_j, texture t_j), the four products at once
   and summed from lane 3 in float32, as opaque_cover's one by one were: a lane left out, or past the area table, adds +0
   (each product's magnitude is +0 or more, NaN aside). Such a lane reads its area at its scale's address instead (a queue
   row's: any texture may be past the table), the lane put to +0 after. */
INLINE float opaque_block_cover(const OpaqueFrame *f, uint32_t ok, uint32_t i0, uint32_t i1, uint32_t i2, uint32_t i3,
                                uint32_t t0, uint32_t t1, uint32_t t2, uint32_t t3) {
  const uint32_t areas = f->areas;
  const uint32_t on = ok & ((uint32_t)(t0 < areas) | (uint32_t)(t1 < areas) << 1 | (uint32_t)(t2 < areas) << 2 |
                            (uint32_t)(t3 < areas) << 3);
  const float *area = f->area, *SX = f->SX, *SY = f->SY;
  if (on == 15u) {
    /* Every lane in (bunnyMark's blocks): one by one, cheaper there than the lane loads. */
    return ((__builtin_fabsf(area[t3] * SX[i3] * SY[i3]) + __builtin_fabsf(area[t2] * SX[i2] * SY[i2])) +
            __builtin_fabsf(area[t1] * SX[i1] * SY[i1])) + __builtin_fabsf(area[t0] * SX[i0] * SY[i0]);
  }
  v128_t a = wasm_v128_load32_zero(on & 1u ? area + t0 : SX + i0);
  a = wasm_v128_load32_lane(on & 2u ? area + t1 : SX + i1, a, 1);
  a = wasm_v128_load32_lane(on & 4u ? area + t2 : SX + i2, a, 2);
  a = wasm_v128_load32_lane(on & 8u ? area + t3 : SX + i3, a, 3);
  v128_t sx = wasm_v128_load32_zero(SX + i0);
  sx = wasm_v128_load32_lane(SX + i1, sx, 1);
  sx = wasm_v128_load32_lane(SX + i2, sx, 2);
  sx = wasm_v128_load32_lane(SX + i3, sx, 3);
  v128_t sy = wasm_v128_load32_zero(SY + i0);
  sy = wasm_v128_load32_lane(SY + i1, sy, 1);
  sy = wasm_v128_load32_lane(SY + i2, sy, 2);
  sy = wasm_v128_load32_lane(SY + i3, sy, 3);
  /* The lanes left out to +0. */
  const v128_t lanes = wasm_i32x4_ne(wasm_v128_and(wasm_i32x4_splat((int32_t)on), wasm_i32x4_const(1, 2, 4, 8)),
                                     wasm_i32x4_const_splat(0));
  const v128_t c = wasm_v128_and(wasm_f32x4_abs(wasm_f32x4_mul(wasm_f32x4_mul(a, sx), sy)), lanes);
  return ((wasm_f32x4_extract_lane(c, 3) + wasm_f32x4_extract_lane(c, 2)) + wasm_f32x4_extract_lane(c, 1)) +
         wasm_f32x4_extract_lane(c, 0);
}

/* The block of four slots [k - 4, k): its opaque rows as `form` writes them, from lane 3 (the nearest), and with
   `withCover` their cover added to *cover (a constant each: a copy of the block a loop). A block that is all opaque is one
   store a row float, one with none is skipped, and a mixed one stores every slot's row and steps over those that are not.
   Returns where the next rows go. */
INLINE float *opaque_block(const int form, const int withCover, const OpaqueFrame *f, uint32_t k, float *out,
                           double *cover) {
  const v128_t R = wasm_v128_load(f->rows + k - 4);
  /* E-203: a decoration's instance (DECO_ROW_MARK) is no queue row: read row 0 for it, and leave it out. */
  const v128_t deco = wasm_i32x4_eq(wasm_u32x4_shr(R, 24), wasm_i32x4_splat(255));
  const v128_t at = wasm_v128_andnot(wasm_v128_and(R, wasm_i32x4_const_splat(0x00ffffff)), deco);
  const uint32_t i0 = wasm_u32x4_extract_lane(at, 0), i1 = wasm_u32x4_extract_lane(at, 1);
  const uint32_t i2 = wasm_u32x4_extract_lane(at, 2), i3 = wasm_u32x4_extract_lane(at, 3);
  const float *A = f->A;
  v128_t alpha = wasm_v128_load32_zero(A + i0);
  alpha = wasm_v128_load32_lane(A + i1, alpha, 1);
  alpha = wasm_v128_load32_lane(A + i2, alpha, 2);
  alpha = wasm_v128_load32_lane(A + i3, alpha, 3);
  uint32_t ok = (uint32_t)wasm_i32x4_bitmask(wasm_f32x4_ge(alpha, wasm_f32x4_const_splat(OPAQUE_ALPHA))) &
                ~(uint32_t)wasm_i32x4_bitmask(deco);
  if (ok == 0) return out;
  const uint32_t *TX = f->TX;
  const uint32_t t0 = TX[i0], t1 = TX[i1], t2 = TX[i2], t3 = TX[i3];
  const uint8_t *texels = f->texels;
  const uint32_t frames = f->frames, mask = f->mask;
  ok &= opaque_frame(t0, texels, frames, mask) | opaque_frame(t1, texels, frames, mask) << 1 |
        opaque_frame(t2, texels, frames, mask) << 2 | opaque_frame(t3, texels, frames, mask) << 3;
  if (ok == 0) return out;
  if (withCover) *cover += (double)opaque_block_cover(f, ok, i0, i1, i2, i3, t0, t1, t2, t3);
  if (form == OPAQUE_COVER) return out;
  const v128_t K = wasm_f32x4_sub(wasm_f32x4_splat((float)k), wasm_f32x4_const(4.0f, 3.0f, 2.0f, 1.0f));
  if (form == OPAQUE_SLOTS) {
    if (ok == 15) {
      /* Lane 3 first. */
      wasm_v128_store(out, wasm_i32x4_shuffle(K, K, 3, 2, 1, 0));
      return out + 4 * OPAQUE_SLOT_FLOATS;
    }
    wasm_v128_store32_lane(out, K, 3);
    out += (ok >> 3) * OPAQUE_SLOT_FLOATS;
    wasm_v128_store32_lane(out, K, 2);
    out += ((ok >> 2) & 1) * OPAQUE_SLOT_FLOATS;
    wasm_v128_store32_lane(out, K, 1);
    out += ((ok >> 1) & 1) * OPAQUE_SLOT_FLOATS;
    wasm_v128_store32_lane(out, K, 0);
    return out + (ok & 1) * OPAQUE_SLOT_FLOATS;
  }
  const v128_t S = wasm_v128_load(f->slots + k - 4);
  /* (row, slot) of lanes 0, 1 and of 2, 3. */
  const v128_t lo = wasm_i32x4_shuffle(R, S, 0, 4, 1, 5);
  const v128_t hi = wasm_i32x4_shuffle(R, S, 2, 6, 3, 7);
  if (ok == 15) {
    /* Lane 3 first: R3 S3 K3 R2, S2 K2 R1 S1, K1 R0 S0 K0. */
    wasm_v128_store(out, wasm_i32x4_shuffle(hi, K, 2, 3, 7, 0));
    wasm_v128_store(out + 4, wasm_i32x4_shuffle(wasm_i32x4_shuffle(hi, K, 1, 6, 1, 6), lo, 0, 1, 6, 7));
    wasm_v128_store(out + 8, wasm_i32x4_shuffle(lo, K, 5, 0, 1, 4));
    return out + 4 * OPAQUE_ROW_FLOATS;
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
  return out + (ok & 1) * OPAQUE_ROW_FLOATS;
}

/* Slot k alone (the n % 4 under the blocks), as a lane of opaque_block. */
INLINE float *opaque_slot(const int form, const int withCover, const OpaqueFrame *f, uint32_t k, float *out,
                          double *cover) {
  const uint32_t w = f->rows[k];
  if ((w >> 24) == DECO_ROW_TOP) return out;
  const uint32_t i = w & 0x00ffffffu;
  const uint32_t tex = f->TX[i];
  if (!(f->A[i] >= OPAQUE_ALPHA) || !opaque_frame(tex, f->texels, f->frames, f->mask)) return out;
  if (withCover) *cover += (double)opaque_cover(i, tex, f->area, f->areas, f->SX, f->SY);
  if (form == OPAQUE_SLOTS) {
    out[0] = (float)k;
    return out + OPAQUE_SLOT_FLOATS;
  }
  if (form == OPAQUE_ROWS) {
    ((uint32_t *)out)[0] = w;
    out[1] = f->slots[k];
    out[2] = (float)k;
    return out + OPAQUE_ROW_FLOATS;
  }
  return out;
}

/* E-690: the n slots walked from the last, `form`'s rows into out, and the cover of the slices [first, first + count) of
   `slices` (1 to OPAQUE_COVER_SLICES; none without coverByte) worked out on the way, slice first + c's the c-th double at
   coverByte: the rows' cover, each one's frame's solid texels (areaByte, a float a frame, under `areas`) times its
   scale's, in world px. The batch works out a slice a frame (batchOpaquePass.js), not the whole cover in one. Slice s
   holds the blocks of four [s * B / slices, (s + 1) * B / slices) from the top (B = n / 4: block j the slots
   [n - 4j - 4, n - 4j)), the last one the n % 4 slots under them too; its cover a sum in double, from the top, of each
   block's float32 sum. A frame's slices so add up to the cover the kernel summed whole until E-690, bit for bit where the
   double sums are exact (under 2^53 last places of the smallest block's sum). OPAQUE_COVER walks those slices alone.
   Returns the rows written. */
INLINE uint32_t opaque_walk(const int form, const OpaqueFrame *f, uint32_t n, float *out, uint32_t coverByte,
                            uint32_t slices, uint32_t first, uint32_t count) {
  float *const start = out;
  double *const parts = (double *)(uintptr_t)coverByte;
  slices = slices < 1u ? 1u : slices > OPAQUE_COVER_SLICES ? OPAQUE_COVER_SLICES : slices;
  if (!coverByte || first >= slices) count = 0;
  else if (count > slices - first) count = slices - first;
  const uint32_t blocks = n >> 2;
  uint32_t s = form == OPAQUE_COVER ? first : 0u;
  const uint32_t end = form == OPAQUE_COVER ? first + count : slices;
  uint32_t k = n - 4u * (uint32_t)((uint64_t)s * blocks / slices);
  for (; s < end; s++) {
    const uint32_t bottom = n - 4u * (uint32_t)((uint64_t)(s + 1u) * blocks / slices);
    const int last = s + 1u == slices;
    if (s - first < count) {
      double cover = 0.0;
      for (; k > bottom; k -= 4) out = opaque_block(form, 1, f, k, out, &cover);
      if (last) while (k > 0) out = opaque_slot(form, 1, f, --k, out, &cover);
      parts[s - first] = cover;
    } else {
      for (; k > bottom; k -= 4) out = opaque_block(form, 0, f, k, out, 0);
      if (last) while (k > 0) out = opaque_slot(form, 0, f, --k, out, 0);
    }
  }
  return (uint32_t)(out - start) / (form == OPAQUE_ROWS ? OPAQUE_ROW_FLOATS : OPAQUE_SLOT_FLOATS);
}

INLINE OpaqueFrame opaque_frame_of(uint32_t table, uint32_t rowsByte, uint32_t slotsByte, uint32_t texelsByte,
                                   uint32_t frames, uint32_t areaByte, uint32_t areas, uint32_t mask) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  /* DX-GPUANIM phase 6: a slot's row word is row | layer << 24; a piece root's instances stay out (its row's texture,
     PIECE_ROOT_TEXTURE in preRenderEmit.c, is no frame), and the word goes to the opaque row as it is. */
  const OpaqueFrame f = {
    F32(t, COL_ALPHA), F32(t, COL_SCALE_X), F32(t, COL_SCALE_Y), U32(t, COL_TEXTURE_ID),
    (const uint32_t *)(uintptr_t)rowsByte, (const float *)(uintptr_t)slotsByte, (const uint8_t *)(uintptr_t)texelsByte,
    (const float *)(uintptr_t)areaByte, frames, areas, mask,
  };
  return f;
}

__attribute__((export_name("opaque_keyed_rows")))
uint32_t opaque_keyed_rows(uint32_t table, uint32_t rowsByte, uint32_t slotsByte, uint32_t n, uint32_t texelsByte,
                           uint32_t frames, uint32_t areaByte, uint32_t areas, uint32_t mask, uint32_t outByte,
                           uint32_t coverByte, uint32_t slices, uint32_t first, uint32_t count) {
  const OpaqueFrame f = opaque_frame_of(table, rowsByte, slotsByte, texelsByte, frames, areaByte, areas, mask);
  return opaque_walk(OPAQUE_ROWS, &f, n, (float *)(uintptr_t)outByte, coverByte, slices, first, count);
}

/* E-569: the opaque pass's rows of a keyed frame on WebGPU, nearest first: of its n draw slots, from the last, slot k as a
   float (OPAQUE_SLOT_FLOATS a row at outByte; the vertex shader reads the slot's row word and key from the batch's own
   streams, the pose at that row), for the rows opaque_keyed_rows takes. Slot k's queue row is in the row word of the
   frame's stream at rowsByte (pack_sprites_keyed_rows' stream: DX-GPUANIM phase 6, row | layer << 24), whose slots are
   instances (a piece root's leave out: its texture is no frame). The cover's slices as opaque_keyed_rows works them out,
   the same doubles. Returns the rows. */
__attribute__((export_name("opaque_keyed_slots")))
uint32_t opaque_keyed_slots(uint32_t table, uint32_t rowsByte, uint32_t n, uint32_t texelsByte, uint32_t frames,
                            uint32_t areaByte, uint32_t areas, uint32_t mask, uint32_t outByte, uint32_t coverByte,
                            uint32_t slices, uint32_t first, uint32_t count) {
  const OpaqueFrame f = opaque_frame_of(table, rowsByte, 0, texelsByte, frames, areaByte, areas, mask);
  return opaque_walk(OPAQUE_SLOTS, &f, n, (float *)(uintptr_t)outByte, coverByte, slices, first, count);
}

/* E-690: the cover's slices alone, of a frame whose rows the pass holds already (its stream the last frame's): the doubles
   opaque_keyed_rows and opaque_keyed_slots work out over the same row words, walking those slices' slots only. */
__attribute__((export_name("opaque_keyed_cover")))
void opaque_keyed_cover(uint32_t table, uint32_t rowsByte, uint32_t n, uint32_t texelsByte, uint32_t frames,
                        uint32_t areaByte, uint32_t areas, uint32_t mask, uint32_t coverByte, uint32_t slices,
                        uint32_t first, uint32_t count) {
  const OpaqueFrame f = opaque_frame_of(table, rowsByte, 0, texelsByte, frames, areaByte, areas, mask);
  opaque_walk(OPAQUE_COVER, &f, n, 0, coverByte, slices, first, count);
}

/* E-191: a keyed caster row (KEYED_CASTER_FLOATS): its x and y, its key as a float and the frame a light sees (the slot
   the shadow program reads the row's statics by, from the keyed frames' statics texture), its shadow terms (shadowH,
   offX, offY) and (DX-WORLD3D 1c) its height above the floor, the queue's z (Transform.z, px of height). The keyed caster scan (casters_keyed_scan) writes them. DX-ONEPATH 4b's leftovers: pack_casters_keyed,
   which wrote them for a list of queue rows, went with its last caller. B3: the frame is a u32 word in the float's bits
   (gpuQueueLayout.js KEYED_FRAME_ID): sign and magnitude, the frame id + 1 in bits 0-23, N-297's turn code from
   FRAME_TURN_SHIFT, a piece's cast code at bit 30 (PIECE_CAST_LAYER0), mirrored at bit 31. */
#define KEYED_CASTER_FLOATS 8
#define FRAME_MIRROR 0x80000000u
#define FRAME_TURN_SHIFT 24u

/* The frame word of frame v (±(id + 1), negative mirrored; 0 none). */
INLINE uint32_t frame_word(int32_t v) {
  return v < 0 ? FRAME_MIRROR | (uint32_t)-v : (uint32_t)v;
}

/* A row's float written as the word w's bits. */
INLINE void put_word(float *at, uint32_t w) {
  __builtin_memcpy(at, &w, 4);
}

/* E-372: with the sun frames' region (sunByte, gpuPackClient.js keyedSunViews), the scan writes each keyed row's sun
   frame in its fourth float as pre-render's sunFrameFor (now tests/helpers/castFrameOracle.mjs) works it out for a DirectionalSprite: the
   frame the sun sees, ±(textureId + 1), negative mirrored; 0 for the sprite's own. The region starts with the block,
   KS_WORDS u32: two words left unread (KS_TYPES, KS_ENTITIES: the collector's row types and entities, which pre-render's
   next collect overwrites; LW-6 drops them, LIGHTING_WORKER_PLAN.md: the scan takes a row's type from the queue's type
   column and a sprite row's entity from its key), the entity count (DirectionalSprite's
   active's length), DirectionalSprite's active, mode, directionIndex (u16: DX-ONEPATH decision 1) and animation,
   ShadowCaster's active, orient and sunKind (0: none), SpriteRenderer's spritesheetId (u8 each but the direction, the
   animation and the sheet: u16, DX-ONEPATH decision 2), the
   entities' frames of the cycle (u16, 0: none), the sheet
   table (SF_WORDS u32 a sheet id up to KS_SHEET_COUNT, DX-ONEPATH decision 2: a sheet id past them has no table; flags, the direction count, groups, the frames axis, a fixed card's direction, the
   bytes of a uniform table's frames for the sun's turn (frameOf) and of the frames by absolute direction (frameAt), each
   (direction, group, frame) as sunFrameFor indexes them) and the list of the casters the uniform path does not give
   (keyed row, entity) and its capacity in pairs; DX-ONEPATH 4b: then DirectionalSprite's aimX, aimY, facingFrom and
   facing (f32, f32, u8, f32), for the casters whose frame comes from their facing. Every caster's frame is the kernel's
   (DX-ONEPATH decision 1: the region holds every sheet's frames, none is left to the JS): those the uniform path does not
   give (a sheet on a contact, a table that is not uniform, no direction drawn) are listed, and sun_frames_cold gives them
   after the scan's loop (out of it: a call in the loop cost the scenes' rows 3 to 4 %). */
enum {
  KS_TYPES, KS_ENTITIES, KS_ENTITY_COUNT, KS_ACTIVE, KS_MODE, KS_DIRECTION, KS_ANIMATION, KS_CASTS, KS_ORIENT, KS_KIND,
  KS_SHEET, KS_FRAME, KS_SHEETS, KS_LIST, KS_LIST_CAP, KS_AIM_X, KS_AIM_Y, KS_FACING_FROM, KS_FACING, KS_SHEET_COUNT,
  KS_VIEW, KS_WORDS
};
/* DX-ONEPATH item 4: SF_AXES, the byte of the table's fixed-card axis codes by direction (an i32 each: the 64ths of a turn
   pre-render's computeCasterCodes gives a card along that direction's angle), written for every sheet with a table; 0:
   none (the axis from the facing). */
enum { SF_FLAGS, SF_COUNT, SF_GROUPS, SF_MAX_FRAMES, SF_FRONT, SF_FRAME_OF, SF_FRAME_AT, SF_AXES = 8, SF_WORDS = 16 };
#define SF_TABLE 1u
#define SF_UNIFORM 2u
#define SF_SOLID 4u
/* E-393: the sheet stands on a contact (sheetStandsOnContact). */
#define SF_CONTACT 16u
/* DX-ONEPATH 4b: a descriptor's words for the frames the uniform path does not give (sun_frame_cold, lamp_frame_cold):
   the byte of the table's angles (count f64), the sun's turn on the sheet's floor (t.turn, an f64 in words 10 and 11,
   written each call), the turn a uniform table's frameOf was resolved for (t.frameShift), and the byte of four f64:
   start, step, facingScaleY and floorRatio. SF_UNIFORM says the table is uniform (t.uniform; its frameOf copied). */
enum { SF_ANGLES = 9, SF_TURN = 10, SF_SHIFT = 12, SF_DOUBLES = 13 };
/* ShadowCaster's kind for a light that casts its card (shadowCaster.js CAST_KIND.SPRITE). */
#define CAST_CARD 1u
/* ShadowCaster's view (setSprite({ view }); shadowCaster.js CAST_VIEW): two bits a light kind, the sun's low, the lamps'
   CAST_VIEW_LAMP_SHIFT up. fromCamera casts the frame drawn, not the one the light sees; auto and fromLight cast the one
   the light sees (a DirectionalSprite has no frame that says otherwise). KS_VIEW, LF_VIEW and CW_VIEW: its column (0:
   none). */
#define CAST_VIEW_FROM_CAMERA 2u
#define CAST_VIEW_LAMP_SHIFT 2u
/* DX-ONEPATH 4b: keyed_sun_frame's answer for a caster whose frame the uniform path does not give (sun_frames_cold's):
   no frame is this value. */
#define SUN_FRAME_COLD ((int32_t)0x80000000)

/* ---- the JS's arithmetic for the frames the uniform path does not give (DX-ONEPATH 4b) ---------------------------- */

#define JS_PI 3.141592653589793
#define JS_TWO_PI 6.283185307179586
/* castFrameOracle.mjs CARD_TURN_STEP, (0.75 * Math.PI) / 180, folded the same. */
#define CARD_TURN_STEP ((0.75 * 3.141592653589793) / 180.0)

/* Math.round as V8 has it (CodeStubAssembler Float64Round): the ceiling, down one when it is more than half above. */
INLINE double js_round(double x) {
  double c = __builtin_ceil(x);
  if (c - 0.5 > x) c -= 1.0;
  return c;
}

/* JS's % on doubles: fmod, exact (musl's fmod on the bits of x and y; a kernel has no libm). Out of line: only an angle
   past two turns takes it. */
static __attribute__((noinline)) double js_fmod(double x, double y) {
  uint64_t uxi = weed_bits(x);
  uint64_t uyi = weed_bits(y);
  int ex = (int)(uxi >> 52 & 0x7ff);
  int ey = (int)(uyi >> 52 & 0x7ff);
  const uint64_t sx = uxi >> 63;
  uint64_t i;
  if (uyi << 1 == 0 || y != y || ex == 0x7ff) return (x * y) / (x * y);
  if (uxi << 1 <= uyi << 1) {
    if (uxi << 1 == uyi << 1) return 0 * x;
    return x;
  }
  if (!ex) {
    for (i = uxi << 12; i >> 63 == 0; ex--, i <<= 1) {}
    uxi <<= -ex + 1;
  } else {
    uxi &= -1ULL >> 12;
    uxi |= 1ULL << 52;
  }
  if (!ey) {
    for (i = uyi << 12; i >> 63 == 0; ey--, i <<= 1) {}
    uyi <<= -ey + 1;
  } else {
    uyi &= -1ULL >> 12;
    uyi |= 1ULL << 52;
  }
  for (; ex > ey; ex--) {
    i = uxi - uyi;
    if (i >> 63 == 0) {
      if (i == 0) return 0 * x;
      uxi = i;
    }
    uxi <<= 1;
  }
  i = uxi - uyi;
  if (i >> 63 == 0) {
    if (i == 0) return 0 * x;
    uxi = i;
  }
  for (; uxi >> 52 == 0; uxi <<= 1, ex--) {}
  if (ex > 0) {
    uxi -= 1ULL << 52;
    uxi |= (uint64_t)ex << 52;
  } else {
    uxi >>= -ex + 1;
  }
  uxi |= sx << 63;
  union { uint64_t i; double f; } u = { uxi };
  return u.f;
}

/* spriteDirections.js wrapAngle (pickDirectionArgs writes it out the same): an angle in [0, 2π). */
INLINE double wrap_turn(double a) {
  if (a >= 0) {
    if (!(a < JS_TWO_PI)) a = a < 2 * JS_TWO_PI ? a - JS_TWO_PI : js_fmod(a, JS_TWO_PI);
  } else if (a >= -JS_TWO_PI) {
    a += JS_TWO_PI;
    if (!(a < JS_TWO_PI)) a = 0;
  } else {
    a = js_fmod(a, JS_TWO_PI);
    if (a < 0) a += JS_TWO_PI;
  }
  return a;
}

/* castFrameOracle.mjs fastAtan2 (E-369), the same operations in the same order. */
INLINE double fast_atan2(double y, double x) {
  const double ax = x < 0 ? -x : x;
  const double ay = y < 0 ? -y : y;
  const double big = ax > ay ? ax : ay;
  if (big == 0) return 0;
  const double a = (ax > ay ? ay : ax) / big;
  const double q = a * a;
  double r = a * (0.999866 + q * (-0.3302995 + q * (0.180141 + q * (-0.085133 + q * 0.0208351))));
  if (ay > ax) r = 1.5707963267948966 - r;
  if (x < 0) r = 3.141592653589793 - r;
  return y < 0 ? -r : r;
}

/* pickDirectionArgs(t, NO_DIRECTION), no direction drawn (65535, past a table's 65 535 directions) and no margin: the
   direction nearest `facing`, a uniform table's by whole steps from its start. count for none (a NaN
   facing on a uniform table), where the JS indexed past the table. */
INLINE uint32_t pick_direction(const uint32_t *t, uint32_t flags, double facing) {
  const uint32_t count = t[SF_COUNT];
  if (flags & SF_UNIFORM) {
    const double *D = (const double *)(uintptr_t)t[SF_DOUBLES];
    const double k = js_round(wrap_turn(facing - D[0]) / D[1]);
    const double best = k >= (double)count ? k - (double)count : k;
    return best >= 0.0 && best < (double)count ? (uint32_t)best : count;
  }
  const double *angles = (const double *)(uintptr_t)t[SF_ANGLES];
  const double wf = wrap_turn(facing);
  uint32_t best = 0;
  double bestD = __builtin_inf();
  for (uint32_t k = 0; k < count; k++) {
    double d = __builtin_fabs(wf - wrap_turn(angles[k]));
    if (d > JS_PI) d = JS_TWO_PI - d;
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  }
  return best;
}

/* sunFrameDirection's facing of entity e: the angle of its aim when it faces its velocity or rotation and has one, else
   its facing; on a sheet drawn on a floor of another height (facingScaleY), that angle on it. Math.sin and Math.cos are
   fdlibm's here (fdlibmSincos.h), equal to V8's after rounding to float32: on that floor a facing within an ulp of a
   border between two directions may take the other one. */
static __attribute__((noinline)) double facing_of(const float *aimX, const float *aimY, const uint8_t *facingFrom,
                                                  const float *facing, uint32_t e, double facingScaleY) {
  const float ax = aimX[e];
  const float ay = aimY[e];
  double a = facingFrom[e] != 0 && (ax != 0.0f || ay != 0.0f) ? fd_atan2((double)ay, (double)ax) : (double)facing[e];
  if (facingScaleY != 1.0) {
    double s = 0.0, c = 0.0;
    if (!weed_sincos(a, &s, &c)) weed_sincos(js_fmod(a, JS_TWO_PI), &s, &c);
    a = fd_atan2(s / facingScaleY, c);
  }
  return a;
}

/* N-297: sunFrameTurnCode, the turn of the frame shown (direction d, the object drawn at cur) from the light's view, as
   the code its row's frame word carries (FRAME_TURN_SHIFT): steps, 32 for none, held at 31 steps a side. */
INLINE uint32_t turn_code(const double *angles, uint32_t cur, uint32_t d, double turn) {
  double a = angles[cur] + turn - angles[d];
  a -= JS_TWO_PI * js_round(a / JS_TWO_PI);
  double c = js_round(a / CARD_TURN_STEP);
  if (c > 31.0) c = 31.0;
  else if (c < -31.0) c = -31.0;
  return (uint32_t)(int32_t)(c + 32.0);
}

/* Frame f of group g in direction d of table t's frames at byte `at` (frameAt or frameOf): frame 0 past the frames axis. */
INLINE int32_t table_frame(const uint32_t *t, uint32_t at, uint32_t d, uint32_t g, uint32_t f) {
  const uint32_t groups = t[SF_GROUPS];
  const uint32_t most = t[SF_MAX_FRAMES];
  if (f >= most) f = 0;
  return ((const int32_t *)(uintptr_t)at)[(d * groups + (g < groups ? g : 0)) * most + f];
}

/* DX-ONEPATH 4b: sunFrameFor's frame for caster e of table t (not a fixed card; a sheet the region holds) where the
   uniform path does not give it, as its row's frame word with its turn code (N-297): a uniform table on a contact (the
   frame resolved for this turn, frameOf), any other table on a contact (the direction nearest the drawn one turned by the
   sun), and the rest (a table that is not uniform, no direction drawn: the facing turned by the sun, sunFrameDirection).
   0 for none. The columns from the block at S. Out of the scan's loop: the scenes' casters take the uniform path. */
static __attribute__((noinline)) uint32_t sun_frame_cold(uint32_t e, const uint32_t *t, uint32_t flags, const uint32_t *S) {
  const uint16_t *direction = (const uint16_t *)(uintptr_t)S[KS_DIRECTION];
  const uint16_t *animation = (const uint16_t *)(uintptr_t)S[KS_ANIMATION];
  const uint16_t *frame = (const uint16_t *)(uintptr_t)S[KS_FRAME];
  const uint32_t count = t[SF_COUNT];
  const uint32_t cur = direction[e];
  const double *angles = (const double *)(uintptr_t)t[SF_ANGLES];
  const double turn = *(const double *)(t + SF_TURN);
  const uint32_t f = frame ? frame[e] : 0;
  uint32_t code = 0;
  int32_t v;
  if ((flags & SF_UNIFORM) && cur < count) {
    uint32_t shown = cur + t[SF_SHIFT];
    if (shown >= count) shown -= count;
    if (shown >= count) shown = cur;
    code = turn_code(angles, cur, shown, turn);
    v = table_frame(t, t[SF_FRAME_OF], cur, animation[e], f);
  } else {
    uint32_t d;
    if ((flags & SF_CONTACT) && cur < count) {
      d = pick_direction(t, flags, angles[cur] + turn);
      if (d < count) code = turn_code(angles, cur, d, turn);
    } else {
      const double fsy = ((const double *)(uintptr_t)t[SF_DOUBLES])[2];
      d = pick_direction(t, flags,
                         facing_of((const float *)(uintptr_t)S[KS_AIM_X], (const float *)(uintptr_t)S[KS_AIM_Y],
                                   (const uint8_t *)(uintptr_t)S[KS_FACING_FROM], (const float *)(uintptr_t)S[KS_FACING],
                                   e, fsy) + turn);
    }
    if (d >= count) return 0;
    v = table_frame(t, t[SF_FRAME_AT], d, animation[e], f);
  }
  if (v == 0) return 0;
  return frame_word(v) | code << FRAME_TURN_SHIFT;
}

/* sunFrameFor for entity e, its tests in its order: an active DirectionalSprite playing a group, casting (ShadowCaster's
   active), whose sheet has a table and whose kind for the sun is a card; then a fixed card's frame at the table's front
   in frameAt (what sunFrameFor's slot path gives there), or a uniform table's at the direction drawn in frameOf, the
   frame of the cycle 0 past the frames axis; DX-ONEPATH 4b: SUN_FRAME_COLD for any other caster (sun_frame_cold's). A
   caster whose view for the sun is fromCamera casts the frame drawn (0). */
INLINE int32_t keyed_sun_frame(uint32_t e, uint32_t entities, const uint8_t *active, const uint8_t *mode,
                               const uint8_t *casts, const uint16_t *sheet, const uint32_t *sheets, uint32_t nSheets,
                               const uint8_t *kind,
                               const uint8_t *orient, const uint16_t *direction, const uint16_t *animation,
                               const uint16_t *frame, const uint8_t *view) {
  if (e >= entities || active[e] != 1 || mode[e] != 1) return 0;
  if (casts && casts[e] != 1) return 0;
  if (view && (view[e] & 3u) == CAST_VIEW_FROM_CAMERA) return 0;
  if ((uint32_t)sheet[e] >= nSheets) return 0;
  const uint32_t *t = sheets + (uint32_t)sheet[e] * SF_WORDS;
  const uint32_t flags = t[SF_FLAGS];
  if (!(flags & SF_TABLE)) return 0;
  const uint32_t k = kind ? kind[e] : 0;
  if (k != CAST_CARD && (k != 0 || (flags & SF_SOLID))) return 0;
  uint32_t d;
  uint32_t at;
  if (orient && orient[e] == 1) {
    d = t[SF_FRONT];
    at = t[SF_FRAME_AT];
  } else {
    d = direction[e];
    if ((flags & (SF_UNIFORM | SF_CONTACT)) != SF_UNIFORM || d >= t[SF_COUNT]) return SUN_FRAME_COLD;
    at = t[SF_FRAME_OF];
  }
  const uint32_t groups = t[SF_GROUPS];
  const uint32_t most = t[SF_MAX_FRAMES];
  const uint32_t g = animation[e];
  uint32_t f = frame ? frame[e] : 0;
  if (f >= most) f = 0;
  return ((const int32_t *)(uintptr_t)at)[(d * groups + (g < groups ? g : 0)) * most + f];
}

/* DX-ONEPATH 4b: after the keyed caster scan's loop (its `listed` rows in the list at S, keyed rows d), the frames of the
   casters it listed for want of the uniform path (sun_frame_cold, over their own frame where it gives one). Past the
   list's capacity the rows are walked again as the scan walked them (queue rows 0 to end, `key`, `type` and SH its
   columns, n rows written; a sprite row's type and entity as the scan takes them): the rare case's own loop. */
static __attribute__((noinline)) void sun_frames_cold(uint32_t *S, float *d, uint32_t listed, const uint32_t *key,
                                                      const uint8_t *type, const float *SH, uint32_t end, uint32_t n) {
  const uint32_t *list = (const uint32_t *)(uintptr_t)S[KS_LIST];
  const uint32_t listCap = S[KS_LIST_CAP];
  const uint32_t *sheets = (const uint32_t *)(uintptr_t)S[KS_SHEETS];
  const uint16_t *sheet = (const uint16_t *)(uintptr_t)S[KS_SHEET];
  if (listed <= listCap) {
    for (uint32_t m = 0; m < listed; m++) {
      const uint32_t row = list[2 * m];
      const uint32_t e = list[2 * m + 1];
      const uint32_t *t = sheets + (uint32_t)sheet[e] * SF_WORDS;
      const uint32_t v = sun_frame_cold(e, t, t[SF_FLAGS], S);
      if (v != 0) put_word(d + row * KEYED_CASTER_FLOATS + 3, v);
    }
    return;
  }
  const uint32_t entities = S[KS_ENTITY_COUNT];
  const uint8_t *active = (const uint8_t *)(uintptr_t)S[KS_ACTIVE];
  const uint8_t *mode = (const uint8_t *)(uintptr_t)S[KS_MODE];
  const uint16_t *direction = (const uint16_t *)(uintptr_t)S[KS_DIRECTION];
  const uint16_t *animation = (const uint16_t *)(uintptr_t)S[KS_ANIMATION];
  const uint8_t *casts = (const uint8_t *)(uintptr_t)S[KS_CASTS];
  const uint8_t *orient = (const uint8_t *)(uintptr_t)S[KS_ORIENT];
  const uint8_t *kind = (const uint8_t *)(uintptr_t)S[KS_KIND];
  const uint16_t *frame = (const uint16_t *)(uintptr_t)S[KS_FRAME];
  const uint8_t *view = (const uint8_t *)(uintptr_t)S[KS_VIEW];
  uint32_t k = 0;
  for (uint32_t i = 0; i < end && k < n; i++) {
    const uint32_t ty = type ? type[i] : 0u;
    if (ty == 3) continue;
    if (!(SH[i] > 0.0f)) continue;
    const uint32_t row = k++;
    if (ty != 0) continue;
    const uint32_t e = key[i] & ~KEY_FLAGS;
    const int32_t v = keyed_sun_frame(e, entities, active, mode, casts, sheet, sheets, S[KS_SHEET_COUNT], kind, orient,
                                      direction, animation, frame, view);
    if (v == SUN_FRAME_COLD) {
      const uint32_t *t = sheets + (uint32_t)sheet[e] * SF_WORDS;
      const uint32_t c = sun_frame_cold(e, t, t[SF_FLAGS], S);
      if (c != 0) put_word(d + row * KEYED_CASTER_FLOATS + 3, c);
    }
  }
}

/* E-192: keyed caster rows (KEYED_CASTER_FLOATS) for the casters the scan finds itself: the queue rows whose shadowH is
   above 0 and whose type is not a glow's (compactShadowCasterIndices' test), in the queue's order, until cap rows.
   0xffffffff at a caster with no key below keyBase. typeByte 0: no type column. E-372:
   framed (a constant, so each form is a copy) writes each row's sun frame from the block at S. LW-6
   (LIGHTING_WORKER_PLAN.md): only from the queue's own columns, which stay put until pre-render rewrites the slot: a
   row is a sprite's where its type is 0 (without a type column, every row), its entity its key without KEY_FLAGS (the
   emit writes a sprite row type 0 and key entity | its marks: preRenderEmit.c sprite_row, the persist walk; a piece
   root's row is type 6, a glow's 3, a LiquidFun particle's 1). xy (E-331, a constant
   too): also each row's x and y into xs and ys, and at bounds the six doubles the shadow stamp's grid build would work
   out of the rows (wasm/shadowStamp.c, grid_from_xy): minX, minY, maxX, maxY over the x and y as doubles (its
   comparisons, in its order: a NaN takes no part), 1 when an x or y is NaN (else 0), and the row count. Written only
   when the scan returns its rows. DX-GPUANIM phase 4: a row with no sun frame gets its own frame, the one the emit
   picked at the queue frame's clock (the texture column), signed as its scale's x (the frame's sign mirrors the card),
   whether its statics hold that texture or an animation record: the shadow maps and their columns read a frame.
   DX-GPUANIM phase 6: a piece root the GPU expands (its texture PIECE_ROOT_TEXTURE, its pieces byte L > 0) is one row,
   so the caps (maxSun, a lamp's casters) count characters as the CPU path's one casting piece did; its frame float is
   PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP * L (gpuQueueLayout.js), which Pixi expands into its L layers' rows
   (keyedCasterRows.js), and no shadow program draws unexpanded. Its last two floats carry
   its turn (rotC, rotS: the body's with the component's) instead of the shadow offsets, which a composite of pieces has
   no use for (they are fractions of a frame's size): its layers are cast turned as they are drawn. */
#define PIECE_ROOT_TEXTURE 0xffffffu
#define PIECE_CAST_LAYER0 0x40000000
#define PIECE_CAST_ROOT_STEP 256

/* DX-ONEPATH item 4: a keyed caster's ways by key, which a full caster row carried in its own floats (DX-CASTER's code in
   its depth, a corrected base in its tile offset, N-188's frame of its own in its texture, scale and anchor). A caster's
   record is a texel of Pixi's ways table (src/render/pixi/casterWays.js), CW_RECORD_WORDS u32: CW_SET | the set flags |
   the code (bits 0-20: kinds for the sun and the lamps, a fixed card and its axis, opacity) | the corrected base's f16's
   low 4 bits << CW_RADIUS_LOW, then its own frame's global id + 1 (CW_OWN_FRAME, 20 bits: 0, the sprite's) | the base's
   f16's high 12 bits << CW_OWN_BITS (a base is above 0: its sign bit is 0), its own frame's scale (x, y as f16) and
   anchor (x, y as f16); 0, 0, 0, 0 the default: the sheet's way, a card facing the light, opaque, the measured base, the
   sprite's frame. The scan works it out for each caster it writes from ShadowCaster's columns (and DirectionalSprite's
   for a fixed card's axis), as pre-render's computeCasterCodes and _applyShadowTextures did for the full rows. The block
   W, CW_WORDS u32: ShadowCaster's slots and the byte of each column it reads, DirectionalSprite's slots (0: none) and the
   columns of its a fixed card's axis reads, SpriteRenderer's spritesheetId (0: none), the sun frames' sheet table (0:
   none; SF_AXES; DX-ONEPATH decision 2: its descriptors at CW_SHEET_COUNT, past the others), the records held by entity (CW_RECORD_WORDS u32 each) and the frame each last moved in (u32), this
   frame's number and the frame whose ways Pixi last took (CW_SINCE: 0 for none), the update list (CW_UPDATE_WORDS u32 an update: the key, then
   the record) and its room, and how many it wrote; the latest frame any record moved in (CW_MOVED, kept from one scan to
   the next: 0 in a new region); a bit by entity, set while its held record is not the default (CW_SET_BITS, u32 words: a
   caster at its default, as most are, that was at it reads only its bit, not its held record) and how many are set
   (CW_SET_COUNT, kept like CW_MOVED); and CW_DEFAULTS, 1 to work out every record as the default (pre-render's way back
   when no caster asks for one: its held records return to the default, then the scans stop). A record that moved after
   CW_SINCE goes as an update, so a frame Pixi skips loses no change and a record that holds still sends nothing; while no
   record moved after CW_SINCE, no frame a record moved in is read. DX-LATHE: CW_ALPHA_CUT, ShadowCaster's latheAlphaCut
   column (0: none), sets CW_LATHE_ALPHA on a lathe's record. CW_VIEW, ShadowCaster's view column (0: none): a record with
   no frame of its own carries it in its third word (CW_VIEW_BITS), which a frame of its own spends on its scale; a view
   that is not auto sets the record. */
enum {
  CW_ENTITIES, CW_ACTIVE, CW_SUN_KIND, CW_LAMP_KIND, CW_ORIENT, CW_OPACITY, CW_BASE_RADIUS, CW_TEXTURE, CW_TEX_SCALE_X,
  CW_TEX_SCALE_Y, CW_TEX_ANCHOR_X, CW_TEX_ANCHOR_Y, CW_DS_COUNT, CW_DS_ACTIVE, CW_DS_FACING, CW_DS_DIRECTION, CW_SHEET,
  CW_SHEETS, CW_HELD, CW_CHANGED, CW_FRAME, CW_SINCE, CW_UPDATES, CW_UPDATE_CAP, CW_UPDATED, CW_MOVED, CW_SET_BITS,
  CW_SET_COUNT, CW_DEFAULTS, CW_SHEET_COUNT, CW_ALPHA_CUT, CW_VIEW, CW_WORDS
};
#define CW_RECORD_WORDS 4u
#define CW_UPDATE_WORDS 5u
#define CW_SET 0x80000000u
#define CW_CODE 0x1fffffu
#define CW_SCALE_X (1u << 22)
#define CW_SCALE_Y (1u << 23)
#define CW_ANCHOR_X (1u << 24)
#define CW_ANCHOR_Y (1u << 25)
#define CW_RADIUS (1u << 26)
#define CW_RADIUS_LOW 27u
/* DX-LATHE: setLathe({ alphaCut }), on a record whose kind for a light is CW_LATHE (gpuQueueLayout.js CASTER_WAY_LATHE_ALPHA). */
#define CW_LATHE_ALPHA (1u << 21)
#define CW_LATHE 7u
#define CW_OWN_BITS 20u
#define CW_OWN_FRAME ((1u << CW_OWN_BITS) - 1u)
/* ShadowCaster's view, both light kinds' (gpuQueueLayout.js CASTER_WAY_VIEW), and N-492's foot length in cell px
   (bits 4-7, CASTER_WAY_FOOT_SHIFT). */
#define CW_VIEW_BITS 255u
/* The code of a caster that asks for nothing: kinds 0, facing the light, opacity 255. */
#define CW_DEFAULT_CODE (255u << 7)

/* Math.round of a double at 0 or more (V8's: the floor, up when half or more above it). */
INLINE uint32_t js_round_pos(double x) {
  double r = __builtin_floor(x);
  if (x - r >= 0.5) r += 1.0;
  return (uint32_t)r;
}

/* computeCasterCodes' axis of a fixed card along angle f: its turn from a quarter, in 64ths of a turn. */
INLINE uint32_t way_axis(double f) {
  double q = (f - 1.5707963267948966) / 6.283185307179586;
  q -= __builtin_floor(q);
  return js_round_pos(q * 64.0) & 63u;
}

/* A float's f16 bits, its magnitude truncated (a NaN stays one; past the largest finite, the largest). */
INLINE uint32_t way_half(float v) {
  uint32_t x;
  __builtin_memcpy(&x, &v, 4);
  const uint32_t sign = (x >> 16) & 0x8000u;
  const uint32_t e8 = (x >> 23) & 0xffu;
  const uint32_t m = x & 0x7fffffu;
  if (e8 == 0xffu) return sign | (m ? 0x7e00u : 0x7c00u);
  const int32_t ex = (int32_t)e8 - 127 + 15;
  if (ex >= 31) return sign | 0x7bffu;
  if (ex <= 0) return ex < -10 ? sign : sign | ((m | 0x800000u) >> (uint32_t)(14 - ex));
  return sign | ((uint32_t)ex << 10) | (m >> 13);
}

/* The block's columns and regions, read once a scan. */
typedef struct {
  const uint8_t *active, *sunKind, *lampKind, *orient, *dsActive, *alphaCut, *view;
  const uint16_t *dsDirection, *sheet;
  const float *opacity, *radius, *scaleX, *scaleY, *anchorX, *anchorY, *dsFacing;
  const uint32_t *tex;
  const uint32_t *sheets;
  uint32_t *held, *changed, *up, *setBits;
  uint32_t entities, dsCount, frame, since, cap, n, moved, setCount, defaults, nSheets;
} CasterWays;

INLINE void caster_ways_open(const uint32_t *W, CasterWays *c) {
  c->active = (const uint8_t *)(uintptr_t)W[CW_ACTIVE];
  c->sunKind = (const uint8_t *)(uintptr_t)W[CW_SUN_KIND];
  c->lampKind = (const uint8_t *)(uintptr_t)W[CW_LAMP_KIND];
  c->orient = (const uint8_t *)(uintptr_t)W[CW_ORIENT];
  c->dsActive = (const uint8_t *)(uintptr_t)W[CW_DS_ACTIVE];
  c->alphaCut = (const uint8_t *)(uintptr_t)W[CW_ALPHA_CUT];
  c->view = (const uint8_t *)(uintptr_t)W[CW_VIEW];
  c->dsDirection = (const uint16_t *)(uintptr_t)W[CW_DS_DIRECTION];
  c->sheet = W[CW_SHEETS] ? (const uint16_t *)(uintptr_t)W[CW_SHEET] : 0;
  c->opacity = (const float *)(uintptr_t)W[CW_OPACITY];
  c->radius = (const float *)(uintptr_t)W[CW_BASE_RADIUS];
  c->scaleX = (const float *)(uintptr_t)W[CW_TEX_SCALE_X];
  c->scaleY = (const float *)(uintptr_t)W[CW_TEX_SCALE_Y];
  c->anchorX = (const float *)(uintptr_t)W[CW_TEX_ANCHOR_X];
  c->anchorY = (const float *)(uintptr_t)W[CW_TEX_ANCHOR_Y];
  c->dsFacing = (const float *)(uintptr_t)W[CW_DS_FACING];
  c->tex = (const uint32_t *)(uintptr_t)W[CW_TEXTURE];
  c->sheets = W[CW_SHEET] ? (const uint32_t *)(uintptr_t)W[CW_SHEETS] : 0;
  c->held = (uint32_t *)(uintptr_t)W[CW_HELD];
  c->changed = (uint32_t *)(uintptr_t)W[CW_CHANGED];
  c->up = (uint32_t *)(uintptr_t)W[CW_UPDATES];
  c->setBits = (uint32_t *)(uintptr_t)W[CW_SET_BITS];
  c->entities = W[CW_ENTITIES];
  c->dsCount = W[CW_DS_COUNT];
  c->frame = W[CW_FRAME];
  c->since = W[CW_SINCE];
  c->cap = W[CW_UPDATE_CAP];
  c->n = 0;
  c->moved = W[CW_MOVED];
  c->setCount = W[CW_SET_COUNT];
  c->defaults = W[CW_DEFAULTS];
  c->nSheets = c->sheets ? W[CW_SHEET_COUNT] : 0;
}

/* Entity e's record into w (CW_RECORD_WORDS): computeCasterCodes' code, the corrected base, a frame of its own. */
INLINE void caster_way(const CasterWays *c, uint32_t e, uint32_t *w) {
  w[0] = 0;
  w[1] = 0;
  w[2] = 0;
  w[3] = 0;
  if (c->defaults || c->active[e] != 1) return;
  const double o = (double)c->opacity[e];
  const uint32_t a = o >= 1.0 ? 255u : o > 0.0 ? js_round_pos(o * 255.0) : 0u;
  const uint32_t orient = c->orient[e];
  uint32_t code = (c->sunKind[e] & 7u) | ((c->lampKind[e] & 7u) << 3) | ((orient & 1u) << 6) | (a << 7);
  if (orient == 1) {
    /* The angle of the direction drawn (its sheet's table), the facing without one; a quarter turn without a
       DirectionalSprite (axis 0). */
    uint32_t axis = 0;
    if (e < c->dsCount && c->dsActive[e] == 1) {
      const double facing = (double)c->dsFacing[e];
      int fromTable = 0;
      if (c->sheets && c->sheet && (uint32_t)c->sheet[e] < c->nSheets) {
        const uint32_t *t = c->sheets + (uint32_t)c->sheet[e] * SF_WORDS;
        const uint32_t d = c->dsDirection[e];
        if ((t[SF_FLAGS] & SF_TABLE) && t[SF_AXES] && d < t[SF_COUNT]) {
          axis = (uint32_t)((const int32_t *)(uintptr_t)t[SF_AXES])[d] & 63u;
          fromTable = 1;
        }
      }
      if (!fromTable) axis = way_axis(facing);
    }
    code |= axis << 15;
  }
  uint32_t flags = 0;
  uint32_t w1 = 0;
  uint32_t w2 = 0;
  uint32_t w3 = 0;
  const uint32_t tex = c->tex[e];
  if (tex != 0) {
    const float sx = c->scaleX[e];
    const float sy = c->scaleY[e];
    const float ax = c->anchorX[e];
    const float ay = c->anchorY[e];
    w1 = tex & CW_OWN_FRAME;
    if (sx != 0.0f) {
      flags |= CW_SCALE_X;
      w2 |= way_half(sx);
    }
    if (sy != 0.0f) {
      flags |= CW_SCALE_Y;
      w2 |= way_half(sy) << 16;
    }
    if (ax == ax) {
      flags |= CW_ANCHOR_X;
      w3 |= way_half(ax);
    }
    if (ay == ay) {
      flags |= CW_ANCHOR_Y;
      w3 |= way_half(ay) << 16;
    }
  }
  /* DX-LATHE: a lathe cut by the picture's alpha (ShadowCaster.latheAlphaCut; 0 in the block: no column). */
  if (c->alphaCut && c->alphaCut[e] && ((code & 7u) == CW_LATHE || ((code >> 3) & 7u) == CW_LATHE)) flags |= CW_LATHE_ALPHA;
  const float radius = c->radius[e];
  uint32_t low = 0;
  if (radius > 0.0f) {
    flags |= CW_RADIUS;
    const uint32_t h = way_half(radius);
    w1 |= (h >> 4) << CW_OWN_BITS;
    low = (h & 15u) << CW_RADIUS_LOW;
  }
  /* A frame of its own is one picture: no view to choose, and its third word is its scale. */
  if (tex == 0 && c->view) w2 = c->view[e] & CW_VIEW_BITS;
  if (code == CW_DEFAULT_CODE && tex == 0 && flags == 0 && w2 == 0) return;
  w[0] = CW_SET | flags | code | low;
  w[1] = w1;
  w[2] = w2;
  w[3] = w3;
}

/* The record of caster s, written as a row this frame: held again when it moved (the frame it moved in kept, and the
   latest such frame in c->moved), and listed when it moved after CW_SINCE (a key with two rows in a frame twice, the same
   record). A record at its default whose held one is too (its bit clear) moved not. A list with no room left marks it
   moved in the next frame, so the next frame sends it. */
INLINE void caster_way_mark(CasterWays *c, uint32_t s) {
  if (s >= c->entities) return;
  uint32_t w[CW_RECORD_WORDS];
  caster_way(c, s, w);
  uint32_t *bits = c->setBits + (s >> 5);
  const uint32_t bit = 1u << (s & 31u);
  uint32_t moved = 0;
  if (w[0] != 0 || (*bits & bit) != 0) {
    uint32_t *h = c->held + CW_RECORD_WORDS * s;
    if ((h[0] ^ w[0]) | (h[1] ^ w[1]) | (h[2] ^ w[2]) | (h[3] ^ w[3])) {
      h[0] = w[0];
      h[1] = w[1];
      h[2] = w[2];
      h[3] = w[3];
      if (w[0] != 0 && (*bits & bit) == 0) {
        *bits |= bit;
        c->setCount++;
      } else if (w[0] == 0 && (*bits & bit) != 0) {
        *bits &= ~bit;
        c->setCount--;
      }
      moved = 1;
    }
  }
  if (moved) {
    c->changed[s] = c->frame;
    if (c->frame > c->moved) c->moved = c->frame;
  } else if (c->moved <= c->since) {
    return;
  }
  if (c->changed[s] <= c->since) return;
  const uint32_t k = c->n;
  if (k >= c->cap) {
    c->changed[s] = c->frame + 1u;
    if (c->frame + 1u > c->moved) c->moved = c->frame + 1u;
    return;
  }
  uint32_t *u = c->up + CW_UPDATE_WORDS * k;
  u[0] = s;
  u[1] = w[0];
  u[2] = w[1];
  u[3] = w[2];
  u[4] = w[3];
  c->n = k + 1;
}

/* The records of the casters the scan wrote as rows, rows 0 to end (its own loop after the scan's, which stays the loop
   without records: a call in its body cost the scan 60 % at 23 000 rows), the block's counts written after. */
static __attribute__((noinline)) void caster_ways_rows(uint32_t *W, const uint32_t *key, const uint8_t *type,
                                                       const float *SH, uint32_t end) {
  CasterWays c;
  caster_ways_open(W, &c);
  for (uint32_t i = 0; i < end; i++) {
    if (type && type[i] == 3) continue;
    if (!(SH[i] > 0.0f)) continue;
    caster_way_mark(&c, key[i] & ~KEY_FLAGS);
  }
  W[CW_UPDATED] = c.n;
  W[CW_MOVED] = c.moved;
  W[CW_SET_COUNT] = c.setCount;
}

INLINE uint32_t casters_keyed_scan(const uint32_t *t, const uint32_t *key, const uint8_t *type, uint32_t count,
                                   uint32_t cap, float *d, uint32_t keyBase, uint32_t *S, const int framed, float *xs,
                                   float *ys, double *bounds, const int xy, uint32_t *W, const int ways) {
  const float *X = F32(t, COL_X), *Y = F32(t, COL_Y);
  const float *SH = F32(t, COL_SHADOW_H), *SOX = F32(t, COL_SHADOW_OFF_X), *SOY = F32(t, COL_SHADOW_OFF_Y);
  const uint32_t *TEX = U32(t, COL_TEXTURE_ID);
  const float *SX = F32(t, COL_SCALE_X);
  const float *Z = F32(t, COL_Z);
  /* Read only at a root's row (its texture says so): a frame without roots may leave the column stale or absent. */
  const uint8_t *P = U8(t, COL_PIECES);
  const float *RC = F32(t, COL_ROT_C), *RS = F32(t, COL_ROT_S);
  const uint32_t entities = framed ? S[KS_ENTITY_COUNT] : 0;
  const uint8_t *active = framed ? (const uint8_t *)(uintptr_t)S[KS_ACTIVE] : 0;
  const uint8_t *mode = framed ? (const uint8_t *)(uintptr_t)S[KS_MODE] : 0;
  const uint16_t *direction = framed ? (const uint16_t *)(uintptr_t)S[KS_DIRECTION] : 0;
  const uint16_t *animation = framed ? (const uint16_t *)(uintptr_t)S[KS_ANIMATION] : 0;
  const uint8_t *casts = framed ? (const uint8_t *)(uintptr_t)S[KS_CASTS] : 0;
  const uint8_t *orient = framed ? (const uint8_t *)(uintptr_t)S[KS_ORIENT] : 0;
  const uint8_t *kind = framed ? (const uint8_t *)(uintptr_t)S[KS_KIND] : 0;
  const uint16_t *sheet = framed ? (const uint16_t *)(uintptr_t)S[KS_SHEET] : 0;
  const uint16_t *frame = framed ? (const uint16_t *)(uintptr_t)S[KS_FRAME] : 0;
  const uint8_t *view = framed ? (const uint8_t *)(uintptr_t)S[KS_VIEW] : 0;
  const uint32_t *sheets = framed ? (const uint32_t *)(uintptr_t)S[KS_SHEETS] : 0;
  const uint32_t nSheets = framed ? S[KS_SHEET_COUNT] : 0;
  uint32_t *list = framed ? (uint32_t *)(uintptr_t)S[KS_LIST] : 0;
  const uint32_t listCap = framed ? S[KS_LIST_CAP] : 0;
  uint32_t listed = 0;
  double minX = __builtin_inf();
  double minY = __builtin_inf();
  double maxX = -__builtin_inf();
  double maxY = -__builtin_inf();
  int32_t nan = 0;
  uint32_t n = 0;
  uint32_t i = 0;
  for (; i < count && n < cap; i++) {
    const uint32_t ty = type ? type[i] : 0u;
    if (ty == 3) continue;
    const float sh = SH[i];
    if (!(sh > 0.0f)) continue;
    const uint32_t s = key[i] & ~KEY_FLAGS;
    if (s >= keyBase) {
      if (ways) W[CW_UPDATED] = 0;
      return 0xffffffffu;
    }
    float *r = d + n * KEYED_CASTER_FLOATS;
    const float fx = X[i];
    const float fy = Y[i];
    r[0] = fx;
    r[1] = fy;
    r[2] = (float)s;
    int32_t v = 0;
    if (framed && ty == 0) {
      v = keyed_sun_frame(s, entities, active, mode, casts, sheet, sheets, nSheets, kind, orient, direction, animation,
                          frame, view);
      /* SUN_FRAME_COLD: listed, its own frame for now. */
      if (v == SUN_FRAME_COLD) {
        if (listed < listCap) {
          list[2 * listed] = n;
          list[2 * listed + 1] = s;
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
    put_word(r + 3, frame_word(v));
    r[4] = sh;
    r[5] = o5;
    r[6] = o6;
    r[7] = Z[i];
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
  if (framed && listed > 0) sun_frames_cold(S, d, listed, key, type, SH, i, n);
  if (ways) caster_ways_rows(W, key, type, SH, i);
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

/* E-372: sunByte, the sun frames' region (0: no frames, the fourth float 0 as before). DX-ONEPATH item 4: waysByte, the
   caster ways' block (0: no records, nothing held or listed). */
__attribute__((export_name("pack_casters_keyed_scan")))
uint32_t pack_casters_keyed_scan(uint32_t table, uint32_t keyByte, uint32_t typeByte, uint32_t count, uint32_t cap,
                                 uint32_t dst, uint32_t keyBase, uint32_t sunByte, uint32_t waysByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint32_t *key = (const uint32_t *)(uintptr_t)keyByte;
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  float *d = (float *)(uintptr_t)dst;
  uint32_t *S = (uint32_t *)(uintptr_t)sunByte;
  uint32_t *W = (uint32_t *)(uintptr_t)waysByte;
  if (sunByte) {
    if (waysByte) return casters_keyed_scan(t, key, type, count, cap, d, keyBase, S, 1, 0, 0, 0, 0, W, 1);
    return casters_keyed_scan(t, key, type, count, cap, d, keyBase, S, 1, 0, 0, 0, 0, 0, 0);
  }
  if (waysByte) return casters_keyed_scan(t, key, type, count, cap, d, keyBase, 0, 0, 0, 0, 0, 0, W, 1);
  return casters_keyed_scan(t, key, type, count, cap, d, keyBase, 0, 0, 0, 0, 0, 0, 0, 0);
}

/* E-331: pack_casters_keyed_scan that also hands the shadow stamp its casters' x, y and bounds (casters_keyed_scan's
   xy) at xByte, yByte and boundsByte. */
__attribute__((export_name("pack_casters_keyed_scan_xy")))
uint32_t pack_casters_keyed_scan_xy(uint32_t table, uint32_t keyByte, uint32_t typeByte, uint32_t count, uint32_t cap,
                                    uint32_t dst, uint32_t keyBase, uint32_t sunByte, uint32_t xByte, uint32_t yByte,
                                    uint32_t boundsByte, uint32_t waysByte) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint32_t *key = (const uint32_t *)(uintptr_t)keyByte;
  const uint8_t *type = (const uint8_t *)(uintptr_t)typeByte;
  float *d = (float *)(uintptr_t)dst;
  float *xs = (float *)(uintptr_t)xByte;
  float *ys = (float *)(uintptr_t)yByte;
  double *bounds = (double *)(uintptr_t)boundsByte;
  uint32_t *S = (uint32_t *)(uintptr_t)sunByte;
  uint32_t *W = (uint32_t *)(uintptr_t)waysByte;
  if (sunByte) {
    if (waysByte) return casters_keyed_scan(t, key, type, count, cap, d, keyBase, S, 1, xs, ys, bounds, 1, W, 1);
    return casters_keyed_scan(t, key, type, count, cap, d, keyBase, S, 1, xs, ys, bounds, 1, 0, 0);
  }
  if (waysByte) return casters_keyed_scan(t, key, type, count, cap, d, keyBase, 0, 0, xs, ys, bounds, 1, W, 1);
  return casters_keyed_scan(t, key, type, count, cap, d, keyBase, 0, 0, xs, ys, bounds, 1, 0, 0);
}

/* E-393: the lamps' frames of directional casters in the keyed stamp rows, as pre-render's applyKeyedLampFramesInto
   writes them (now tests/helpers/castFrameOracle.mjs), from the sun frames' region: E-372's sheet table,
   whose descriptors also say whether a sheet stands on a contact (SF_CONTACT) and, for a uniform table whose borders the
   lamps' turn reads without an arctangent (lampTurnGeometry), SF_LAMP_GEO and the byte of that geometry (SF_GEO: the cos
   and sin of half a step, then each border's in the first quarter), and the lamp block at B, LF_WORDS u32: DirectionalSprite's
   active, mode, directionIndex (u16) and animation, ShadowCaster's orient and lampKind (0: none), SpriteRenderer's
   spritesheetId (u8 each but the direction, the animation and the sheet: u16), the entities' frames of the cycle (u16, 0:
   none), the entity count (DirectionalSprite's active's length), the
   sheet table (DX-ONEPATH decision 2: its descriptors at LF_SHEET_COUNT, past the others), the light table (LAMP_LIGHT_DOUBLES a stamp light index: x, y, the light's entity, 1 for a light and 0 for
   none), the list of the rows lamp_frame_cold takes (a u32 each: the stamp row) and its capacity; and the quarter turns' table (8 f64: castFrameOracle.mjs QUARTER_C then QUARTER_S), read
   by index as the JS reads it: a select between those constants was a branch on the ray's quarter in TurboFan's code, a
   mispredicted one on every other row. Each row in the JS's order: a row of its lamp's own entity drops its shadow (its shadow
   height 0); an active DirectionalSprite playing a group whose sheet has a table takes, when its kind for the lamps is a
   card, the frame its lamp sees: a fixed card its table's front, any other the direction drawn turned by the ray from the
   lamp, told from the quarter and the borders it has passed as the JS tells it (the same doubles, the same operations); a
   row whose kind is no card frame 0. DX-ONEPATH 4b: then DirectionalSprite's aimX, aimY, facingFrom and facing; a table
   without the geometry, a caster with no direction drawn and a ray within the margin of a border take lampFrameFor's turn
   (lamp_frame_cold), listed in the loop and given after it (lamp_frames_cold: a call in the loop cost the scenes' rows 3 %;
   the list full, they are given and the loop goes on). DX-ONEPATH decision 1: every row is the kernel's: a light index
   past the call's lights is no light (the JS's missing light), an entity float that is no int32 reads as the JS's `| 0`
   reads it (js_int32), and the region holds every sheet's frames. LF_VIEW: ShadowCaster's view column (0: none); a caster
   whose view for the lamps is fromCamera casts the frame drawn (its row's frame 0: the statics'). */
enum {
  LF_ACTIVE, LF_MODE, LF_DIRECTION, LF_ANIMATION, LF_ORIENT, LF_KIND, LF_SHEET, LF_FRAME, LF_ENTITY_COUNT, LF_SHEETS,
  LF_LIGHTS, LF_LIST, LF_LIST_CAP, LF_QUARTER, LF_AIM_X, LF_AIM_Y, LF_FACING_FROM, LF_FACING, LF_SHEET_COUNT, LF_VIEW,
  LF_WORDS
};
#define SF_LAMP_GEO 32u
/* A sheet descriptor's word for its lamp geometry's byte (E-372 left it free). */
#define SF_GEO 7
#define LAMP_LIGHT_DOUBLES 4
/* The keyed stamp rows: KEYED_CASTER_FLOATS, then the light. */
#define KEYED_STAMP_FLOATS (KEYED_CASTER_FLOATS + 4)
/* castFrameOracle.mjs LAMP_TURN_MARGIN and LAMP_TURN_MIN. */
#define LAMP_TURN_MARGIN 1e-4
#define LAMP_TURN_MIN 1e-200

typedef struct {
  const uint8_t *active, *mode, *orient, *kind, *view;
  const uint16_t *direction, *frame, *animation, *sheet;
  uint32_t entities, nSheets;
  const uint32_t *sheets;
  const double *quarter;
} LampCols;

/* DX-ONEPATH 4b: lampFrameFor, the frame its lamp sees of caster e of table t (a card that is not fixed; a sheet the
   region holds) for the ray (dx, dy) on the floor: a uniform table's turn from fastAtan2 in whole steps from the
   direction drawn, any other's (or with no direction drawn) the facing turned by Math.atan2's turn (sunFrameDirection).
   0 for a direction the table lacks (a NaN ray), where the JS indexed past the table. The columns from the lamp block at
   B. Out of the rows' loop: the geometry decides the scenes' rows. */
static __attribute__((noinline)) int32_t lamp_frame_cold(uint32_t e, const uint32_t *t, uint32_t flags, const uint32_t *B,
                                                          double dx, double dy) {
  const uint16_t *direction = (const uint16_t *)(uintptr_t)B[LF_DIRECTION];
  const uint16_t *animation = (const uint16_t *)(uintptr_t)B[LF_ANIMATION];
  const uint16_t *frame = (const uint16_t *)(uintptr_t)B[LF_FRAME];
  const uint32_t count = t[SF_COUNT];
  const uint32_t cur = direction[e];
  const double *D = (const double *)(uintptr_t)t[SF_DOUBLES];
  uint32_t d;
  if ((flags & SF_UNIFORM) && cur < count) {
    const double turn = -1.5707963267948966 - fast_atan2(dy / D[3], dx);
    double m = js_fmod((double)cur + js_round(wrap_turn(turn) / D[1]), (double)count);
    if (m < 0.0) m += (double)count;
    if (!(m >= 0.0 && m < (double)count)) return 0;
    d = (uint32_t)m;
  } else {
    const double turn = -1.5707963267948966 - fd_atan2(dy / D[3], dx);
    d = pick_direction(t, flags,
                       facing_of((const float *)(uintptr_t)B[LF_AIM_X], (const float *)(uintptr_t)B[LF_AIM_Y],
                                 (const uint8_t *)(uintptr_t)B[LF_FACING_FROM], (const float *)(uintptr_t)B[LF_FACING], e,
                                 D[2]) + turn);
    if (d >= count) return 0;
  }
  return table_frame(t, t[SF_FRAME_AT], d, animation[e], frame ? frame[e] : 0);
}

/* lamp_frame_row's answers: the row decided, or left to lamp_frame_cold (listed). */
enum { LAMP_ROW_DONE, LAMP_ROW_COLD };

/* DX-ONEPATH decision 1: JS's `x | 0` of a float (a stamp row's entity): its integer part modulo 2^32, as an int32; 0 for
   a NaN or an infinity (a float of 2^55 or more is a multiple of 2^32). No call: one in the rows' loop, even on its cold
   path, cost lamp_frames 7.8 %. */
INLINE int32_t js_int32(float x) {
  return __builtin_fabsf(x) < 36028797018963968.0f ? (int32_t)(uint32_t)(uint64_t)(int64_t)x : 0;
}

/* One stamp row (r) for its light (present: a light; its entity lid at lx, ly): LAMP_ROW_COLD when lamp_frame_cold gives
   its frame. */
INLINE int lamp_frame_row(float *r, const LampCols *c, int present, double lid, double lx, double ly, double invG) {
  const int32_t e = js_int32(r[2]);
  if (present && (double)e == lid) r[4] = 0.0f;
  if (e < 0 || (uint32_t)e >= c->entities || c->active[e] != 1 || c->mode[e] != 1) return 0;
  if (c->view && ((c->view[e] >> CAST_VIEW_LAMP_SHIFT) & 3u) == CAST_VIEW_FROM_CAMERA) {
    if (!(r[3] == 0.0f)) r[3] = 0.0f;
    return 0;
  }
  if ((uint32_t)c->sheet[e] >= c->nSheets) return 0;
  const uint32_t *t = c->sheets + (uint32_t)c->sheet[e] * SF_WORDS;
  const uint32_t flags = t[SF_FLAGS];
  if (!(flags & SF_TABLE)) return 0;
  const uint32_t k = c->kind ? c->kind[e] : 0;
  const int card = k == CAST_CARD || (k == 0 && !(flags & SF_CONTACT));
  if (!card) {
    if (!(r[3] == 0.0f)) r[3] = 0.0f;
    return 0;
  }
  const int fixed = c->orient && c->orient[e] == 1;
  const uint32_t count = t[SF_COUNT];
  uint32_t d;
  if (!fixed) {
    if (!present) return 0;
    const uint32_t cur = c->direction[e];
    if (!(flags & SF_LAMP_GEO) || cur >= count) return LAMP_ROW_COLD;
    /* lampTurnFrame's turn: (-dy, -dx) turned on by half a step, its quarter from the signs, its sector from the
       borders it has passed, kept when both of the sector's borders are farther than the margin (else lampFrameFor's). */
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
      return LAMP_ROW_COLD;
    }
    d = cur + quad * quarter + j;
    if (d >= count) d -= count;
  } else {
    /* frameFacing: a fixed card's front; none past the table's directions. */
    d = t[SF_FRONT];
    if (d >= count) return 0;
  }
  const uint32_t groups = t[SF_GROUPS];
  const uint32_t most = t[SF_MAX_FRAMES];
  const uint32_t g = c->animation[e];
  uint32_t f = c->frame ? c->frame[e] : 0;
  if (f >= most) f = 0;
  const int32_t v = ((const int32_t *)(uintptr_t)t[SF_FRAME_AT])[(d * groups + (g < groups ? g : 0)) * most + f];
  if (v != 0) put_word(r + 3, frame_word(v));
  return LAMP_ROW_DONE;
}

/* DX-ONEPATH 4b: the frame of stamp row k, which lamp_frame_row left to lamp_frame_cold, as lampFrameFor gives it for its
   lamp's ray (the lamp block at B). */
INLINE void lamp_frame_cold_row(float *rows, uint32_t k, const uint16_t *lightIdx, double invG, const uint32_t *B) {
  const uint16_t *sheet = (const uint16_t *)(uintptr_t)B[LF_SHEET];
  const uint32_t *sheets = (const uint32_t *)(uintptr_t)B[LF_SHEETS];
  const double *lights = (const double *)(uintptr_t)B[LF_LIGHTS];
  float *r = rows + k * KEYED_STAMP_FLOATS;
  const double *L = lights + (uint32_t)lightIdx[k] * LAMP_LIGHT_DOUBLES;
  const uint32_t e = (uint32_t)js_int32(r[2]);
  const uint32_t *t = sheets + (uint32_t)sheet[e] * SF_WORDS;
  const int32_t v = lamp_frame_cold(e, t, t[SF_FLAGS], B, (double)r[0] - L[0], ((double)r[1] - L[1]) * invG);
  if (v != 0) put_word(r + 3, frame_word(v));
}

/* DX-ONEPATH 4b: lamp_frame_cold_row for the `listed` rows in `list`. */
static __attribute__((noinline)) void lamp_frames_cold(float *rows, const uint32_t *list, uint32_t listed,
                                                       const uint16_t *lightIdx, double invG, const uint32_t *B) {
  for (uint32_t m = 0; m < listed; m++) lamp_frame_cold_row(rows, list[m], lightIdx, invG, B);
}

/* DX-ONEPATH decision 1: lamp_frame_cold_row for row k alone, where there is no list (its capacity 0). */
static __attribute__((noinline)) void lamp_frame_cold_one(float *rows, uint32_t k, const uint16_t *lightIdx, double invG,
                                                          const uint32_t *B) {
  lamp_frame_cold_row(rows, k, lightIdx, invG, B);
}

/* E-393: stampN keyed stamp rows whose light is lightIdx[k] (u16): the lamp block at B,
   the light table's first lightCount lights (an index past them: no light). The light is read once a run of its rows
   (the stamp lists come by light). DX-ONEPATH 4b: the rows lamp_frame_row leaves to lamp_frame_cold are listed; when the
   list is full and at the end, lamp_frames_cold gives them their frames, out of the rows' loop (no call in it), and the
   rows go on from the one that found it full (lamp_frame_row again: for a row it leaves it writes the same), or past it,
   given its frame, when there is no list (its capacity 0). */
INLINE void lamp_frame_rows(float *rows, uint32_t stampN, const uint16_t *lightIdx, uint32_t lightCount, double invG,
                            uint32_t *B) {
  LampCols c;
  c.active = (const uint8_t *)(uintptr_t)B[LF_ACTIVE];
  c.mode = (const uint8_t *)(uintptr_t)B[LF_MODE];
  c.direction = (const uint16_t *)(uintptr_t)B[LF_DIRECTION];
  c.animation = (const uint16_t *)(uintptr_t)B[LF_ANIMATION];
  c.orient = (const uint8_t *)(uintptr_t)B[LF_ORIENT];
  c.kind = (const uint8_t *)(uintptr_t)B[LF_KIND];
  c.view = (const uint8_t *)(uintptr_t)B[LF_VIEW];
  c.sheet = (const uint16_t *)(uintptr_t)B[LF_SHEET];
  c.frame = (const uint16_t *)(uintptr_t)B[LF_FRAME];
  c.entities = B[LF_ENTITY_COUNT];
  c.sheets = (const uint32_t *)(uintptr_t)B[LF_SHEETS];
  c.nSheets = B[LF_SHEET_COUNT];
  c.quarter = (const double *)(uintptr_t)B[LF_QUARTER];
  const double *lights = (const double *)(uintptr_t)B[LF_LIGHTS];
  uint32_t *list = (uint32_t *)(uintptr_t)B[LF_LIST];
  const uint32_t listCap = B[LF_LIST_CAP];
  uint32_t listed = 0;
  uint32_t li = 0xffffffffu;
  int present = 0;
  double lid = 0.0, lx = 0.0, ly = 0.0;
  uint32_t k = 0;
  for (;;) {
    for (; k < stampN; k++) {
      const uint32_t i = lightIdx[k];
      if (i != li) {
        li = i;
        present = 0;
        if (i < lightCount) {
          const double *L = lights + i * LAMP_LIGHT_DOUBLES;
          lx = L[0];
          ly = L[1];
          lid = L[2];
          present = L[3] != 0.0;
        }
      }
      if (lamp_frame_row(rows + k * KEYED_STAMP_FLOATS, &c, present, lid, lx, ly, invG) == LAMP_ROW_DONE) continue;
      if (listed == listCap) break;
      list[listed++] = k;
    }
    if (listed > 0) lamp_frames_cold(rows, list, listed, lightIdx, invG, B);
    listed = 0;
    if (k == stampN) break;
    if (listCap == 0) lamp_frame_cold_one(rows, k++, lightIdx, invG, B);
  }
}

__attribute__((export_name("lamp_frames")))
void lamp_frames(uint32_t rowsByte, uint32_t stampN, uint32_t lightIdxByte, uint32_t lightCount, double invG,
                 uint32_t blockByte) {
  lamp_frame_rows((float *)(uintptr_t)rowsByte, stampN, (const uint16_t *)(uintptr_t)lightIdxByte, lightCount, invG,
                         (uint32_t *)(uintptr_t)blockByte);
}
