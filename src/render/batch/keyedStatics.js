/**
 * E-162, E-177, DX-ONEPATH: a split InstancedSpriteBatch's keyed pack and its statics, a part the batch owns (F2). Its
 * input is the queue's keys, marks and statics columns, which the keyed pack (gpuPack.wasm, `pack` its context and
 * results) compares with the words the statics hold (E-492: the held words, a key's each); its state the statics on the
 * GPU (a texture on WebGL, a storage buffer on WebGPU: `source`), the updates the pack lists and their copies, and the
 * statics' CPU copy (E-395) for the renders' columns. Each frame's sends go up scattered or as one dense rewrite,
 * whichever costs less (KEYED_SCATTER_COST). A follower (keyShare) has its own pack context and draws from its owner's
 * statics: its sends go through its owner's commit.
 */

import { Buffer, BufferUsage } from '../../vendor/pixi.min.js';
import { GPU_INDEXED_STATIC_FLOATS, GPU_INDEXED_TEX_WORD } from '../gpuQueueLayout.js';
import {
  GPU_KEYED_HELD_WORDS, GPU_KEYED_KEY_WORD, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS, GPU_KEYED_TINT_WORDS, keyedExtraWords,
  keyedHeldMergeWasm, resetKeyedHeld,
} from '../gpuPackClient.js';
import { STATICS_TEXELS_PER_ROW, STATICS_TEX_ROW, staticsTextureHeight } from '../spriteIndexed.js';
import { ANIM_PIECE, ANIM_RECORD } from '../animRecord.js';
import { KEYED_SCATTER_COST } from './keyedScatter.js';

/**
 * DX-ONEPATH: the fewest records a keyed frame lists before its statics must go up densely, whatever span the dense frame
 * before it had (a churn of tens of thousands of statics a frame lists an eighth of its span; a frame of a few changes
 * after a small dense one lists them all).
 */
const KEYED_RECORDS_FLOOR = 4096;

// E-387: the G-buffer columns a keyed pack has not been handed (setGbufColumns): none.
const NO_GBUF_U8 = new Uint8Array(0);
const NO_GBUF_I16 = new Int16Array(0);
const NO_GBUF_U32 = new Uint32Array(0);

export class KeyedStatics {
  /**
   * @param {object} o
   * @param {object|null} o.keyed the batch's keyed regions (null: not keyed; a follower's are its owner's but its key base)
   * @param {KeyedStatics|null} o.owner a follower's owner's (null: the statics are this batch's own)
   * @param {Float32Array} o.rows the statics' copy a dense rewrite passes through (empty for a follower)
   * @param {number} o.capacity the batch's instances
   * @param {number} o.queueRows N-704: the queue rows it packs (a row's statics sent once, whatever its layers)
   * @param {Float32Array} o.gbufOut E-387: where the pack writes the instances' G-buffer words (empty: none)
   * @param {ArrayBufferLike} o.buffer the render-queue memory the regions are in
   * @param {object|null} o.helper the statics helper (make, upload, scatter; on WebGPU writeRange, maxStorageBytes)
   * @param {boolean} o.useWebGpu
   * @param {object|null} o.gpuPack gpuPack.wasm's client
   * @param {object|null} o.arena the batch's arena (sharedCopy.createPrivateArena), for the updates' copies
   * @param {import('./arenaCopy.js').ArenaCopy} o.copy the batch's copies into it
   * @param {object} o.counts the batch's keyedCounts, which the statics' sends are counted in
   */
  constructor({ keyed, owner, rows, capacity, queueRows, gbufOut, buffer, helper, useWebGpu, gpuPack, arena, copy, counts }) {
    const k = keyed;
    const own = owner === null;
    this._owner = owner;
    this._capacity = capacity;
    this._helper = helper;
    this._gpu = useWebGpu;
    this._gpuPack = gpuPack;
    this._arena = copy;
    this._counts = counts;
    // E-177: the keyed pack's regions and results (gpuPackClient.packKeyedRowsByRowWasm's `keyed`).
    this.pack = {
      keyBase: k ? k.keyBase | 0 : 0,
      // DX-GPUANIM phase 4: the keys whose rows may carry an animation record (the entities'; 0: none).
      recordKeys: k ? k.recordKeys | 0 : 0,
      updatesByte: k ? k.updatesByte | 0 : 0,
      updates: 0,
      // E-189: the texture updates' byte (0: none, the texture-only rows go up whole) and the last pack's count.
      texUpdatesByte: k && k.texUpdatesByte > 0 ? k.texUpdatesByte | 0 : 0,
      texUpdates: 0,
      // N-521: the tint updates' byte (0: none, a row whose tint alone changed goes up whole) and the last pack's count.
      tintUpdatesByte: k && k.tintUpdatesByte > 0 ? k.tintUpdatesByte | 0 : 0,
      tintUpdates: 0,
      // E-492: the words the statics hold, a key's each (keyRows keys; byte 0: none, no keyed frame), which the pack
      // compares each row with: one already there goes up no more.
      heldByte: k && k.heldByte > 0 ? k.heldByte | 0 : 0,
      heldKeys: k && k.heldByte > 0 ? k.keyRows | 0 : 0,
      // E-361: their texture words apart, a key's each (byte 0: in the held words).
      heldTexByte: k && k.heldByte > 0 && k.heldTexByte > 0 ? k.heldTexByte | 0 : 0,
      // E-193: the pack's marks, a bit a queue row of markRows (byte 0: none, no keyed frame), its scratch.
      marksByte: k && k.marksByte > 0 ? k.marksByte | 0 : 0,
      markRows: k && k.marksByte > 0 ? k.markRows | 0 : 0,
      // E-387: the G-buffer words' destination, the columns they come from (setGbufColumns; empty: none) and whether
      // the last pack wrote them.
      gbufOut,
      gbufFlags: NO_GBUF_U8,
      gbufSelf: NO_GBUF_U8,
      gbufZ: NO_GBUF_I16,
      // N-505: the owners of the keyed rows past the entities (gpuPack.c gbuf_owner_word). DX-GPUDECO: no queue row is a
      // decoration's any more (every decoration is drawn from its copy, its words merged with it), so none.
      gbufOwner: NO_GBUF_U32,
      gbufWritten: false,
      // E-455: whether any slot's words differ from what its place held.
      gbufChanged: true,
      // E-569: the index list the last pack read its rows by (0: none, slot k row k), for the opaque rows after it.
      indexByte: 0,
      // DX-GPUANIM phase 6: whether the frame's pieces column is written (pre-render's ROOTS for its buffer), so the by-row
      // pack expands piece roots, and whether the last pack left a root out (its instances past the capacity).
      pieces: false,
      piecesDropped: false,
      // DX-ONEPATH: where the pack says whether its instance stream changed and which keys it sent (0: it says nothing),
      // and what it said last.
      extraByte: k && k.extraByte > 0 ? k.extraByte | 0 : 0,
      streamChanged: true,
      keyMin: 4294967295,
      keyMax: 0,
      // DX-ONEPATH: the records the pack may list before the frame's statics must go up densely (4294967295: no limit),
      // and how many sends it left out of them.
      recordLimit: 4294967295,
      over: 0,
    };
    const pack = this.pack;
    // E-492: the statics start at zeros (made from them: make), and so do the words the pack takes them to hold. A
    // follower's are its owner's, as they are.
    if (k && own) resetKeyedHeld(buffer, pack);
    // DX-ONEPATH: and the keyed results with them (no texture row's held words stale).
    if (pack.extraByte > 0 && own) new Uint32Array(buffer, pack.extraByte, keyedExtraWords(pack.heldKeys)).fill(0);
    // DX-ONEPATH: the held words as floats, which a dense rewrite of the statics copies out (commit); it runs where the
    // pack says which keys it sent and the helper can send a range of the statics (a follower's: its owner's).
    const heldWords = k && own && pack.heldByte > 0 ? pack.heldKeys * GPU_KEYED_HELD_WORDS : 0;
    this._heldWords = heldWords > 0 ? new Float32Array(buffer, pack.heldByte, heldWords) : new Float32Array(0);
    // E-203: the same words as u32, and the texture words kept apart (words 6 and 4 a key; empty: in the held words),
    // which a world decoration's statics written by the renderer go into (writeDecorations).
    this._heldU32 = new Uint32Array(this._heldWords.buffer, this._heldWords.byteOffset, this._heldWords.length);
    this._heldTexU32 = heldWords > 0 && pack.heldTexByte > 0
      ? new Uint32Array(buffer, pack.heldTexByte, pack.heldKeys * 2)
      : new Uint32Array(0);
    this._dense = heldWords > 0 && pack.extraByte > 0
      && (useWebGpu ? typeof helper.writeRange === 'function' : typeof helper.upload === 'function');
    /** DX-ONEPATH: the records a frame of statics may list, from the last frame that went dense (4294967295: none). */
    this.recordHint = 4294967295;
    // DX-ONEPATH: a keyed batch's statics (made from its zeros, then scattered into) pass through this copy when a frame
    // rewrites a range of them densely (commit): in the arena too.
    this._rows = rows;
    this._rowsU32 = new Uint32Array(rows.buffer, rows.byteOffset, rows.length);
    /** E-162: the statics on the GPU (made by make; a follower's are its owner's), and on WebGL the texture's height. */
    this.source = own ? null : owner.source;
    this.height = own ? 0 : owner.height;
    // DX-ONEPATH step 2: room for the updates of the most rows any batch that shares these statics packs (`updateRows`:
    // a custom layer may hold more rows than the entities' queue); a follower's go through its owner's. N-704: rows, not
    // instances: the pack sends a piece root's statics once for all its layers.
    const updateRows = k && own ? Math.max(queueRows | 0, k.updateRows | 0) : 0;
    const updateWords = updateRows * GPU_KEYED_ROW_WORDS;
    this._sharedUpdates = updateWords > 0 ? new Uint32Array(buffer, k.updatesByte, updateWords) : new Uint32Array(0);
    const updateCopy = (updateWords > 0 && arena && arena.f32(updateWords)) || new Float32Array(updateWords);
    this._updates = new Uint32Array(updateCopy.buffer, updateCopy.byteOffset, updateWords);
    this._updatesF = new Float32Array(updateCopy.buffer, updateCopy.byteOffset, updateWords);
    // E-189: the texture updates, in the render-queue memory and their copy (WebGL takes no shared view).
    const texWords = pack.texUpdatesByte > 0 ? updateRows * GPU_KEYED_TEX_WORDS : 0;
    this._sharedTexUpdates = texWords > 0 ? new Uint32Array(buffer, pack.texUpdatesByte, texWords) : new Uint32Array(0);
    const texCopy = (texWords > 0 && arena && arena.f32(texWords)) || new Float32Array(texWords);
    this._texUpdates = new Uint32Array(texCopy.buffer, texCopy.byteOffset, texWords);
    this._texUpdatesF = new Float32Array(texCopy.buffer, texCopy.byteOffset, texWords);
    // N-521: the tint updates, likewise.
    const tintWords = pack.tintUpdatesByte > 0 ? updateRows * GPU_KEYED_TINT_WORDS : 0;
    this._sharedTintUpdates = tintWords > 0 ? new Uint32Array(buffer, pack.tintUpdatesByte, tintWords) : new Uint32Array(0);
    const tintCopy = (tintWords > 0 && arena && arena.f32(tintWords)) || new Float32Array(tintWords);
    this._tintUpdates = new Uint32Array(tintCopy.buffer, tintCopy.byteOffset, tintWords);
    // E-395: the keyed slots' texture and scale (three floats a slot), copied from the keyed updates (the renders' columns
    // over keyed rows pick their rows by them). N-417: a keyed batch keeps it from its first frame (made with the
    // statics), so it sees every update the statics took: begun when something asked, it waited for updates that never
    // came for a slot that did not change again (a split frame read every row's statics from the queue, not from
    // updates). And it read the updates through their float views (above), which were set to empty arrays after them:
    // every value it copied was NaN, so the renders' columns over keyed rows found no render (texture 0).
    this.mirror = new Float32Array(0);
    // E-549: the textures that can cast columns from a keyed row (keyedColumnTextures, set with the atlas's table: a flag a
    // textureId) and how many (-1: not set, every update copied; 0: none, nothing copied, nothing reads the copy), and a
    // flag a slot whose copy holds such a texture: the copy took every keyed update, 25 000 a frame in Predator light3d by
    // night (0.5 ms of Pixi's), for the renders' columns, which found no render row there.
    this._columnTex = new Uint8Array(0);
    this.columnTexCount = -1;
    this._columnSlot = new Uint8Array(0);
  }

  /**
   * E-162: where the statics go, made once (the programs made again, setDepthFaces, keep it and what it holds). WebGL: a
   * texture made at its full height; WebGPU: a read-only storage buffer over the same copy. DX-ONEPATH step 2: a
   * follower's are its owner's. E-562: a keyed batch's own (`keyed`) keeps the statics' CPU copy (mirror), a slot a
   * statics row on either backend (a WebGPU batch kept none, so in an atlas with maps its shadow maps took pre-render's
   * full caster rows: 88 bytes a caster up each frame against a keyed row's 28, a lamp's 44).
   */
  make(name, keyed) {
    if (this._gpu) {
      const bytes = this._rows.byteLength;
      const max = this._helper.maxStorageBytes || 0;
      if (bytes > max) {
        throw new Error(
          `WeedJS: keyed sprite frames need a storage buffer of ${bytes} bytes for ${this._capacity} sprites, and this ` +
            `GPU binds ${max}: lower renderer.maxVisibleRenderables.`
        );
      }
      if (this.source === null) {
        this.source = new Buffer({
          data: this._rows,
          usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
          label: `${name}-statics`,
        });
        // E-187: a keyed batch's statics live on the GPU alone (its scatter's compute pass writes them; this copy stays at
        // zeros): Pixi must never make the buffer again from it, as its resource GC would after a minute undrawn.
        if (keyed) this.source.autoGarbageCollect = false;
      }
    } else {
      const width = STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW;
      const height = this._owner !== null ? this._owner.height : staticsTextureHeight(this._rows.length / GPU_INDEXED_STATIC_FLOATS);
      const max = this._helper.maxSize | 0;
      if (width > max || height > max) {
        throw new Error(
          `WeedJS: keyed sprite frames need a ${width} x ${height} texture for ${this._capacity} sprites, and this GPU ` +
            `allows ${max} texels a side: lower renderer.maxVisibleRenderables.`
        );
      }
      this.height = height;
      if (this.source === null) this.source = this._helper.make(this._rowsU32, width, height, `${name}-statics`);
    }
    const mirrorSlots = !keyed || this.source === null || this._owner !== null ? 0 : this.keyCount();
    if (mirrorSlots > 0) {
      this.mirror = new Float32Array(mirrorSlots * 3);
      this._columnSlot = new Uint8Array(mirrorSlots);
    }
  }

  /** The statics on the GPU let go of (the batch's destroy): its own; a follower's are its owner's, which stay. */
  destroy() {
    if (this._owner === null && this.source !== null) this.source.destroy();
  }

  /** The keys the statics hold a row of (the texture's rows on WebGL, the storage buffer's on WebGPU). */
  keyCount() {
    return this.height > 0 ? this.height * STATICS_TEX_ROW : (this._rows.length / GPU_INDEXED_STATIC_FLOATS) | 0;
  }

  /**
   * DX-ONEPATH: the records this frame's pack may list: past what the last dense frame would have needed its statics go
   * dense anyway, so the pack lists no more (none kept back where the statics' CPU copy reads every update, or where the
   * statics never go dense).
   * @returns {number}
   */
  recordLimit() {
    return this._dense && !(this.mirror.length > 0 && this.columnTexCount !== 0) ? this.recordHint : 4294967295;
  }

  /**
   * DX-ONEPATH: a keyed frame's `n` updates and `nt` texture updates (the pack's, in the render-queue memory; the keys
   * they span in the pack's keyMin and keyMax; k.over more it sent into the held words alone, past the records it may
   * list) into the statics. Scattered (a draw or a dispatch of a record each) unless they are many for the texture rows
   * they span (KEYED_SCATTER_COST), or some were not listed: then those rows go up whole from the held words, which hold
   * the statics as they will be (their texture words put back first where they went stale, keyedHeldMergeWasm), in one
   * upload: texSubImage2D on WebGL (whole texture rows), writeBuffer on WebGPU (the keys sent). The statics' CPU copy
   * (E-395) takes the updates either way (the pack lists them all where it reads them). A dense frame sets the next one's
   * records' limit: what its span needed (recordHint).
   * DX-ONEPATH step 2: `k`, the pack results (this batch's `pack`, or a follower's: its sends are in the same regions, the
   * keys in the same held words, and leave this batch's own limit as it is); `sendAll`, sends from a pack that keeps no
   * held words (keyShare.sendAll), which go up scattered.
   */
  commit(n, nt, k, sendAll) {
    const own = k === this.pack;
    // N-521: the tint updates (a key and its tint word each), which a pack that keeps no held words never writes. They
    // never send the statics dense: one costs less than the row a dense upload would send for it (8 bytes up and a word
    // written against 48 bytes copied twice), and a frame dense for its other records leaves them (the held words hold
    // them).
    const nw = sendAll ? 0 : k.tintUpdates | 0;
    let dense = false;
    if (own) this.recordHint = 4294967295;
    if (this._dense && !sendAll && k.keyMin <= k.keyMax) {
      // The texture rows the sent keys span (a WebGL upload's), and on WebGPU the keys themselves.
      const r0 = k.keyMin & ~(STATICS_TEX_ROW - 1);
      const r1 = Math.min((k.keyMax | (STATICS_TEX_ROW - 1)) + 1, k.heldKeys);
      const k0 = this._gpu ? k.keyMin : r0;
      const k1 = this._gpu ? k.keyMax + 1 : r1;
      dense = k1 > k0 && (k.over > 0 || (n + nt) * KEYED_SCATTER_COST >= k1 - k0);
      if (dense) {
        keyedHeldMergeWasm(this._gpuPack, k, r0, r1);
        const words = GPU_INDEXED_STATIC_FLOATS;
        this._arena.copyInAt(this._rows, k0 * words, this._heldWords, k0 * words, (k1 - k0) * words);
        if (this._gpu) {
          this._helper.writeRange(this.source, this._rows, k0 * words * 4, (k1 - k0) * words * 4);
        } else {
          this._helper.upload(this.source, this._rowsU32, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW,
            this.height, k0 / STATICS_TEX_ROW, (k1 - k0) / STATICS_TEX_ROW);
        }
        // The next frame's records stop where this span would go dense, no lower than KEYED_RECORDS_FLOOR: a small dense
        // frame leaves the next one free to scatter what it may.
        if (own) this.recordHint = Math.max(Math.ceil((k1 - k0) / KEYED_SCATTER_COST), KEYED_RECORDS_FLOOR);
        this._counts.staticsDense++;
      }
    }
    // E-549: nothing reads the CPU copy in an atlas without a texture that casts columns (_mirrorUpdates).
    const mirror = this.mirror.length > 0 && this.columnTexCount !== 0;
    if (dense && !mirror) return;
    if (n > 0) this._arena.copyIn(this._updates, this._sharedUpdates, n * GPU_KEYED_ROW_WORDS);
    if (nt > 0) this._arena.copyIn(this._texUpdates, this._sharedTexUpdates, nt * GPU_KEYED_TEX_WORDS);
    if (mirror) this._mirrorUpdates(n, nt);
    if (dense) return;
    if (nw > 0) this._arena.copyIn(this._tintUpdates, this._sharedTintUpdates, nw * GPU_KEYED_TINT_WORDS);
    this._helper.scatter(
      this.source, this._updates, n, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, this.height,
      this._texUpdates, nt, this._tintUpdates, nw,
    );
    this._counts.staticsScattered++;
  }

  /**
   * DX-ONEPATH step 1(c): a keyed frame pre-render packed (InstancedSpriteBatch.commitKeyed): its `updates` updates and
   * `texUpdates` texture updates, from its GPU queue buffer `src` (spriteIxUpdates, spriteIxTexUpdates), copied and
   * scattered into the statics (pre-render keeps no copy of them for a dense rewrite), the statics' CPU copy too.
   */
  scatterFrame(src, updates, texUpdates) {
    if (updates > 0) this._arena.copyIn(this._updates, src.spriteIxUpdates, updates * GPU_KEYED_ROW_WORDS);
    if (texUpdates > 0) this._arena.copyIn(this._texUpdates, src.spriteIxTexUpdates, texUpdates * GPU_KEYED_TEX_WORDS);
    // E-549: the statics' CPU copy where a texture can cast columns (commit's rule).
    if (this.mirror.length > 0 && this.columnTexCount !== 0) this._mirrorUpdates(updates, texUpdates);
    if (updates > 0 || texUpdates > 0) {
      this._helper.scatter(
        this.source, this._updates, updates, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, this.height,
        this._texUpdates, texUpdates,
      );
      this._counts.staticsScattered++;
    }
  }

  /**
   * E-203: the statics of the world decorations whose slots were marked (`count` updates of GPU_KEYED_ROW_WORDS in
   * `records`, decorationStatics.js), written by the renderer rather than packed from a queue: the held words take them
   * (the pack and a dense rewrite of the statics read them there), the CPU copy too where one is kept, and they are
   * scattered into the statics as the pack's updates are, as many at a time as the updates' copy holds.
   * @param {Uint32Array} records
   * @param {number} count
   */
  writeDecorations(records, count) {
    if (this._heldWords.length > 0) this._holdRows(records, count);
    const chunk = (this._updates.length / GPU_KEYED_ROW_WORDS) | 0;
    if (chunk === 0) return;
    this._counts.staticsScattered++;
    const mirror = this.mirror.length > 0 && this.columnTexCount !== 0;
    for (let r0 = 0; r0 < count; r0 += chunk) {
      const n = Math.min(chunk, count - r0);
      this._updates.set(records.subarray(r0 * GPU_KEYED_ROW_WORDS, (r0 + n) * GPU_KEYED_ROW_WORDS));
      if (mirror) this._mirrorUpdates(n, 0);
      this._helper.scatter(
        this.source, this._updates, n, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, this.height,
        this._texUpdates, 0, this._tintUpdates, 0,
      );
    }
  }

  /**
   * writeDecorations' rows into the held words. The loop alone, as _mirrorRows': a load's calls are thousands of rows long, and
   * V8 left the code it made of the loop there at the first line after it, in the frames that followed (N-738).
   */
  _holdRows(records, count) {
    const held = this._heldU32;
    const tex = this._heldTexU32;
    const heldKeys = this._heldWords.length / GPU_KEYED_HELD_WORDS;
    for (let r = 0; r < count; r++) {
      const at = r * GPU_KEYED_ROW_WORDS;
      const s = records[at + GPU_KEYED_KEY_WORD];
      if (s >= heldKeys) continue;
      for (let w = 0; w < GPU_KEYED_HELD_WORDS; w++) held[s * GPU_KEYED_HELD_WORDS + w] = records[at + w];
      if (tex.length > 0) {
        tex[2 * s] = records[at + GPU_INDEXED_TEX_WORD];
        tex[2 * s + 1] = records[at + 4];
      }
    }
  }

  /**
   * DX-GPUDECO: `count` decorations' tint words (GPU_KEYED_TINT_WORDS a pair in `tints`: the key, then the word as
   * decorationStatics.js decorationTintWord makes it), written by the renderer from their tint marks: a word the held
   * words hold already is dropped, the others go into them and are scattered as the pack's tint updates are (N-521),
   * as many at a time as the updates' copy holds. Returns false when there is no tint updates' copy (the caller writes
   * those slots' rows whole).
   * @param {Uint32Array} tints
   * @param {number} count
   * @returns {boolean}
   */
  writeTints(tints, count) {
    const out = this._tintUpdates;
    const chunk = (out.length / GPU_KEYED_TINT_WORDS) | 0;
    if (chunk === 0) return false;
    const heldKeys = this._heldWords.length / GPU_KEYED_HELD_WORDS;
    const held = this._heldU32;
    let m = 0;
    for (let r = 0; r < count; r++) {
      const s = tints[r * GPU_KEYED_TINT_WORDS];
      const word = tints[r * GPU_KEYED_TINT_WORDS + 1];
      if (s < heldKeys) {
        const at = s * GPU_KEYED_HELD_WORDS + 5;
        if (held[at] === word) continue;
        held[at] = word;
      }
      out[m * GPU_KEYED_TINT_WORDS] = s;
      out[m * GPU_KEYED_TINT_WORDS + 1] = word;
      if (++m === chunk) {
        this._scatterTints(m);
        m = 0;
      }
    }
    if (m > 0) this._scatterTints(m);
    return true;
  }

  /** The first `m` tint updates of the updates' copy into the statics (writeTints). */
  _scatterTints(m) {
    this._helper.scatter(
      this.source, this._updates, 0, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, this.height,
      this._texUpdates, 0, this._tintUpdates, m,
    );
    this._counts.staticsScattered++;
  }

  /**
   * E-549: the textures that can cast columns from a keyed row (keyedColumnTextures), after the atlas's table is built:
   * the copy then keeps only the slots that hold one or held one (a slot's texture, scale and all), none in an atlas
   * without one. Set as the atlas loads, which may come after the first keyed frames. E-492: each slot's flag is then
   * taken from the texture its copy holds (every update before went in): the keyed pack sends a slot's statics again
   * only when they change, so no update that the frames before would have repeated comes to flag it, and the slot's next
   * change, to a frame that casts none, would be left out of the copy.
   * @param {Uint8Array} flags a flag a textureId
   * @param {number} count how many are set
   */
  setColumnTextures(flags, count) {
    this._columnTex = flags;
    this.columnTexCount = count | 0;
    const M = this.mirror;
    const S = this._columnSlot;
    const n = S.length < M.length / 3 ? S.length : (M.length / 3) | 0;
    const ids = flags.length;
    for (let s = 0; s < n; s++) {
      const t = M[s * 3] | 0;
      S[s] = t >= 0 && t < ids ? flags[t] : 0;
    }
  }

  /** E-395: this frame's keyed updates into the statics' CPU copy: an update's scale (words 0, 1) and texture (word 6). */
  _mirrorUpdates(n, nt) {
    // E-549: nothing reads the copy in an atlas without a texture that casts columns.
    const count = this.columnTexCount;
    if (count === 0) return;
    // Before the atlas's table: every update.
    const all = count < 0 || this._columnSlot.length < ((this.mirror.length / 3) | 0);
    if (n > 0) this._mirrorRows(n, all);
    if (nt > 0) this._mirrorTextures(nt, all);
  }

  /** The rows' updates of _mirrorUpdates. Its loop alone, as the textures': V8 left the code of one at the other (N-738). */
  _mirrorRows(n, all) {
    const M = this.mirror;
    const U = this._updates;
    const UF = this._updatesF;
    const max = (M.length / 3) | 0;
    const C = this._columnTex;
    const ids = C.length;
    const S = this._columnSlot;
    for (let k = 0; k < n; k++) {
      const at = k * GPU_KEYED_ROW_WORDS;
      const s = U[at + GPU_KEYED_KEY_WORD];
      if (s >= max) continue;
      // DX-GPUANIM phase 4: an animation record: the keyed caster rows carry its frame (gpuPack.c casters_keyed_scan), so
      // the copy keeps its scale and no texture (-1), and the slot stays a candidate for columns. DX-GPUANIM phase 6: a
      // piece root's record (word 4's ANIM_PIECE) is none: its frames are its layers', which no caster row carries.
      if ((U[at + 6] & ANIM_RECORD) !== 0) {
        if (!all) S[s] = (U[at + 4] & ANIM_PIECE) !== 0 ? 0 : 1;
        M[s * 3] = -1;
        M[s * 3 + 1] = UF[at];
        M[s * 3 + 2] = UF[at + 1];
        continue;
      }
      const tex = UF[at + 6];
      if (!all) {
        const t = tex | 0;
        const c = t >= 0 && t < ids ? C[t] : 0;
        if (c === 0 && S[s] === 0) continue;
        S[s] = c;
      }
      M[s * 3] = tex;
      M[s * 3 + 1] = UF[at];
      M[s * 3 + 2] = UF[at + 1];
    }
  }

  /** The texture updates of _mirrorUpdates. */
  _mirrorTextures(nt, all) {
    const M = this.mirror;
    const T = this._texUpdates;
    const TF = this._texUpdatesF;
    const max = (M.length / 3) | 0;
    const C = this._columnTex;
    const ids = C.length;
    const S = this._columnSlot;
    for (let k = 0; k < nt; k++) {
      const s = T[k * GPU_KEYED_TEX_WORDS];
      if (s >= max) continue;
      if ((T[k * GPU_KEYED_TEX_WORDS + 2] & ANIM_RECORD) !== 0) {
        if (!all) S[s] = (T[k * GPU_KEYED_TEX_WORDS + 1] & ANIM_PIECE) !== 0 ? 0 : 1;
        M[s * 3] = -1;
        continue;
      }
      const tex = TF[k * GPU_KEYED_TEX_WORDS + 2];
      if (!all) {
        const t = tex | 0;
        const c = t >= 0 && t < ids ? C[t] : 0;
        if (c === 0 && S[s] === 0) continue;
        S[s] = c;
      }
      M[s * 3] = tex;
    }
  }
}
