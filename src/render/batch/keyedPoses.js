/**
 * E-201, DX-ONEPATH: a split InstancedSpriteBatch's poses, a part the batch owns (F2). The keyed programs fetch each
 * instance's pose by its queue row from the queue's own pose columns (x, y, rotC, rotS and, DX-WORLD3D 1b, the lift: z
 * times the camera's heightScaleY), POSE_BLOCKS blocks of `block` floats on the GPU: their bits in an RGBA32UI texture
 * through the statics helper on WebGL, on WebGPU (E-567) a storage buffer the helper writes. Its input is the queue's
 * pose columns; its state the poses the GPU holds (the render-queue memory's pixiKeyPoses, held as the GPU has them), the
 * pose diff's records and their copy, the lift range (N-536), the blocks that move (E-684), the rows whose turns the GPU
 * holds as (1, +0) (E-688) and how far each block's held poses lag the CPU copy (E-689). A follower that reads its
 * owner's poses (keyShare.poses) shares its owner's KeyedPoses.
 */

import { Buffer, BufferUsage } from '../../vendor/pixi.min.js';
import { POSE_BLOCKS } from '../gpuQueueLayout.js';
import {
  GPU_KEYED_EXTRA_POSES_WORD, GPU_KEYED_POSE_RECORD_WORDS, keyedPoseDiffWasm, keyedPoseTakeWasm, poseBlockWasm, poseZAnyWasm,
} from '../gpuPackClient.js';
import { FLAT_POSE_LIFT, POSE_ROW_FLOATS, POSE_TEX_TEXELS } from '../spriteIndexed.js';
import { PIXI_KEYED_POSE } from '../../util/wasmMemoryMap.js';
import { KEYED_SCATTER_COST } from './keyedScatter.js';

/** E-684: the whole quads of a moving pose block compared with the held ones to tell whether it still moves. */
const POSE_SAMPLE_QUADS = 64;
/** E-688: the turn blocks (rotC 4, rotS 8), which an upright frame onto upright rows leaves uncompared. */
const TURN_BLOCKS = 12;
const POSE_FLAT = PIXI_KEYED_POSE.FLAT;
const POSE_UPRIGHT = PIXI_KEYED_POSE.UPRIGHT;

export class KeyedPoses {
  /**
   * @param {object} o
   * @param {number} o.block the floats of a pose block (spriteIndexed.js poseBlockFloats of the capacity; 0: a plain batch)
   * @param {number} o.heightScaleY DX-WORLD3D 1b: the camera's heightScaleY, by which a row is drawn raised
   * @param {Float32Array} o.rows the poses' CPU copy, POSE_BLOCKS blocks (in the batch's arena where it has room)
   * @param {object|null} o.keyed the batch's keyed regions (null: not keyed); with `posesByte`, `posesBlock`,
   *   `poseRecordsByte` and `poseRecordCap` its poses go up as they change (commit), else every row's every frame
   * @param {number} o.extraByte the keyed pack's further results' byte (0: none)
   * @param {ArrayBufferLike} o.buffer the render-queue memory the regions are in
   * @param {object|null} o.statics the statics helper (make, upload, scatterPoses; on WebGPU writeBlocks, writeRange)
   * @param {boolean} o.useWebGpu
   * @param {object|null} o.gpuPack gpuPack.wasm's client (the pose kernels)
   * @param {object|null} o.arena the batch's arena (sharedCopy.createPrivateArena), for the records' copy
   * @param {import('./arenaCopy.js').ArenaCopy} o.copy the batch's copies into it
   * @param {object} o.counts the batch's keyedCounts, which the frames' pose counts go into
   */
  constructor({ block, heightScaleY, rows, keyed, extraByte, buffer, statics, useWebGpu, gpuPack, arena, copy, counts }) {
    this.block = block;
    this._texRows = block / POSE_ROW_FLOATS;
    // DX-WORLD3D 1b: a row's lift is its z times this, as an f32 (the pose diff multiplies two f32s; Math.fround of their
    // double product is the same word: 48 bits of product round once). N-532: under a flat camera FLAT_POSE_LIFT.
    this.lift = Math.fround(Number(heightScaleY) || FLAT_POSE_LIFT);
    this._statics = statics;
    this._gpu = useWebGpu;
    this._gpuPack = gpuPack;
    this._arena = copy;
    this._counts = counts;
    // The CPU copy, a fixed view per block (in the arena: copyIn runs as memory.copy).
    this._rows = rows;
    this._rowsU32 = new Uint32Array(rows.buffer, rows.byteOffset, rows.length);
    this._rowBlocks = Array.from({ length: POSE_BLOCKS }, (_, b) => rows.subarray(b * block, (b + 1) * block));
    /** The pose texture (WebGL) or storage buffer (WebGPU) the programs read (uPoses); made with the batch's first program. */
    this.source = null;
    /** The queue frame whose poses the GPU holds (0: none yet; a follower that reads them checks it). */
    this.frame = 0;
    // DX-ONEPATH: the poses sent as they change (commit): the poses the GPU holds, POSE_BLOCKS blocks as it has them
    // (the render-queue memory's pixiKeyPoses, zeros as the GPU's start), the pose diff's records there and their copy
    // here, and its results. Off (every row's pose up every frame, upload) without the regions or a helper that scatters
    // them (and, on WebGPU, writes a range).
    const k = keyed;
    const on = k !== null && (k.posesByte | 0) > 0 && (k.posesBlock | 0) === block
      && (k.poseRecordsByte | 0) > 0 && (k.poseRecordCap | 0) > 0 && extraByte > 0
      && typeof statics.scatterPoses === 'function' && (!useWebGpu || typeof statics.writeRange === 'function');
    const recordWords = on ? (k.poseRecordCap | 0) * GPU_KEYED_POSE_RECORD_WORDS : 0;
    this._diff = {
      on,
      heldByte: on ? k.posesByte | 0 : 0,
      block: on ? block : 0,
      recordsByte: on ? k.poseRecordsByte | 0 : 0,
      recordCap: on ? k.poseRecordCap | 0 : 0,
      outByte: on ? extraByte + GPU_KEYED_EXTRA_POSES_WORD * 4 : 0,
      // DX-WORLD3D 1b: the factor of the lift block (z times it).
      lift: this.lift,
      changed: 0,
      quadMin: 4294967295,
      quadMax: 0,
      written: 0,
      // E-684: the blocks the last diff or take changed (a bit a block).
      blocks: 0,
    };
    // DX-ONEPATH: the last pose diff found most quads changed (a pan's rows shift): a frame whose stream changed then takes
    // the queue's poses as they are (keyed_pose_take) instead of comparing them.
    this._shifted = false;
    // E-684: the pose blocks (a bit each: x 1, y 2, rotC 4, rotS 8) that moved in most quads the frame before, so
    // the frame's poses go a block at a time, each taken as it is while it still moves (0: the four compared at once).
    this._moving = 0;
    // N-536: the rows below which the held lifts (and the GPU's) may not be zeros; 0: all zeros (as they start), so a frame
    // whose rows have no z compares and sends four pose blocks, not five.
    this._liftEnd = 0;
    // E-688: the rows [0, _uprightEnd) whose turns the GPU holds (and the held poses) as rotC 1 and rotS +0; 0 as they
    // start (zeros). A frame pre-render says is upright (the keyed header's POSE word) over rows within it compares
    // neither turn block.
    this._uprightEnd = 0;
    // E-689: per pose block (x, y, rotC, rotS), the floats [0, _stale[b]) where the held block lags: a moving block taken
    // (_takeBlock) goes from the queue straight into the CPU copy, which then holds what the GPU holds there, and the held
    // block is brought up (_refresh) only when something reads it: a compare, the four at once, a sample.
    this._stale = new Uint32Array(POSE_BLOCKS - 1);
    this._held = on ? new Float32Array(buffer, k.posesByte, block * POSE_BLOCKS) : new Float32Array(0);
    this._held.fill(0);
    this._sharedRecords = on ? new Uint32Array(buffer, k.poseRecordsByte, recordWords) : new Uint32Array(0);
    const recordCopy = (recordWords > 0 && arena && arena.f32(recordWords)) || new Float32Array(recordWords);
    this._records = new Uint32Array(recordCopy.buffer, recordCopy.byteOffset, recordWords);
  }

  /** E-201 (WebGL): the pose texture the programs read, made once (the programs made again keep it). */
  makeTexture(name) {
    if (this.source === null) {
      this.source = this._statics.make(this._rowsU32, POSE_TEX_TEXELS, this._texRows * POSE_BLOCKS, `${name}-poses`);
    }
  }

  /**
   * E-567 (WebGPU): the pose buffer the programs read, made once (the programs made again keep it). Written by the statics
   * helper alone (upload): Pixi's GC must not make it again from this copy (it holds the last poses, but nothing asks).
   */
  makeBuffer(name) {
    if (this.source === null) {
      this.source = new Buffer({ data: this._rows, usage: BufferUsage.STORAGE | BufferUsage.COPY_DST, label: `${name}-poses` });
      this.source.autoGarbageCollect = false;
    }
  }

  /** The pose texture or buffer let go of (the batch's destroy; a follower that reads its owner's poses calls none). */
  destroy() {
    if (this.source !== null) this.source.destroy();
  }

  /**
   * E-201: the queue's pose columns for its first `rows` rows into the pose texture: each column copied whole into its
   * block, DX-WORLD3D 1b each row's lift (z times `lift`, as keyed_pose_diff writes it) into the fifth, then the texture
   * rows those rows reach, block by block. E-567: on WebGPU those rows of each block into the pose buffer (the helper's
   * writeBlocks: POSE_BLOCKS ranges of one buffer, which Pixi's Buffer.update cannot send). `frame`: the queue frame.
   */
  upload(q, rows, frame) {
    this.frame = frame;
    const n = rows < this.block ? rows : this.block;
    if (n <= 0) return;
    const blocks = this._rowBlocks;
    const copy = this._arena;
    copy.copyIn(blocks[0], q.x, n);
    copy.copyIn(blocks[1], q.y, n);
    copy.copyIn(blocks[2], q.rotC, n);
    copy.copyIn(blocks[3], q.rotS, n);
    const lifts = blocks[4];
    const z = q.z;
    const k = this.lift;
    for (let i = 0; i < n; i++) lifts[i] = Math.fround(z[i] * k);
    if (this._gpu) {
      this._statics.writeBlocks(this.source, this._rows, this.block, n);
      return;
    }
    const texRows = Math.ceil(n / POSE_ROW_FLOATS);
    const tr = this._texRows;
    for (let b = 0; b < POSE_BLOCKS; b++) {
      this._statics.upload(this.source, this._rowsU32, POSE_TEX_TEXELS, tr * POSE_BLOCKS, b * tr, texRows);
    }
  }

  /**
   * DX-ONEPATH: a by-row keyed frame's poses: the queue's pose columns for its first `rows` rows against what the pose
   * texture or buffer holds (keyedPoseDiffWasm: the quads of four rows that changed, taken into the held poses and listed
   * as records). None: nothing goes up (a still frame). Few for what a dense upload would send (KEYED_SCATTER_COST: on WebGL
   * the texture rows they span, a texture row POSE_TEX_TEXELS quads of each block; on WebGPU the quads themselves): the
   * records scattered (the helper's scatterPoses). Else that span of each block from the held poses, one upload a block,
   * E-684: of the blocks that changed. A frame whose stream changed (`shifted`) after a diff that found most quads changed
   * (a pan: the queue's rows hold other sprites) takes the poses as they are, no compare (keyedPoseTakeWasm), and sends
   * them densely. E-684: after a frame on the floor that changed most quads, the blocks it changed move, and the next
   * frames go a block at a time (_commitBlocks). Without the pose regions, every row's pose goes up (upload). `frame`:
   * the queue frame, whose poses the GPU holds after this. `poseWord` (E-687, E-688): the keyed header's POSE word for
   * the queue's buffer (PIXI_KEYED_POSE: no row has a z, no row is turned; 0 says nothing). Returns whether the GPU's
   * poses were already these.
   */
  commit(q, rows, shifted, frame, poseWord = 0) {
    this.frame = frame;
    const kp = this._diff;
    if (!kp.on) {
      this.upload(q, rows, frame);
      return false;
    }
    const n = rows < this.block ? rows : this.block;
    if (n <= 0) return true;
    const quads = (n + 3) >>> 2;
    const gl = !this._gpu;
    const upright = (poseWord & POSE_UPRIGHT) !== 0;
    // N-536: rows that all stand on the floor, onto lifts the GPU holds as zeros: the lift block is neither compared nor
    // sent. Else the lifts as always, and where they may not be zeros now. E-687: pre-render's word says none has a z,
    // which pose_z_any would find (no scan).
    const anyZ = (poseWord & POSE_FLAT) === 0 && poseZAnyWasm(this._gpuPack, q, n);
    const flat = !anyZ && this._liftEnd === 0;
    if (!flat) this._liftEnd = anyZ ? Math.max(this._liftEnd, n) : n >= this._liftEnd ? 0 : this._liftEnd;
    // E-684: blocks that moved in most quads the frame before (a pan's too: its rows' rotC and rotS may stay, bunnyMark's
    // do): those a sample says still move go a block at a time; none still moves, the four are compared at once (so a few
    // changed quads are scattered).
    if (flat && this._moving !== 0) {
      // E-688: turns the GPU holds upright onto an upright frame: neither turn block moves (nothing to sample).
      const turnsHeld = upright && this._uprightEnd >= n;
      const still = this._stillMoving(q, n, turnsHeld);
      if (still !== 0) return this._commitBlocks(q, rows, n, quads, gl, still, upright, turnsHeld);
    }
    this._moving = 0;
    // E-689: the four at once read and write every held block.
    this._refreshHeld();
    const blocks = flat ? POSE_BLOCKS - 1 : POSE_BLOCKS;
    // E-688: the four blocks of rows [0, n) are the queue's after the take or the diff below (the GPU's once sent).
    this._uprightEnd = upright ? Math.max(this._uprightEnd, n) : 0;
    if (shifted && this._shifted) {
      if (!keyedPoseTakeWasm(this._gpuPack, q, n, kp, flat)) {
        kp.on = false;
        this.upload(q, rows, frame);
        return false;
      }
      this._counts.posesTaken++;
    } else {
      // Past this many changed quads a dense upload costs less wherever they are (it spans at most every quad's texture
      // rows): the records stop there.
      const most = gl ? Math.ceil(quads / POSE_TEX_TEXELS) * POSE_TEX_TEXELS : quads;
      if (!keyedPoseDiffWasm(this._gpuPack, q, n, kp, Math.ceil(most / KEYED_SCATTER_COST), flat)) {
        // Never after a pack that read the same columns; the held poses then go unused, and every row's pose goes up.
        kp.on = false;
        this.upload(q, rows, frame);
        return false;
      }
      this._shifted = kp.changed * 2 >= quads;
    }
    const changed = kp.changed;
    // E-684: most quads changed on the floor: the blocks that changed move, from the next frame on.
    if (flat && changed * 2 >= quads) this._moving = kp.blocks;
    if (changed === 0) {
      this._counts.posesKept++;
      return true;
    }
    // The texture rows of each block the changed quads span (a texture row holds POSE_TEX_TEXELS quads of a block).
    const y0 = Math.floor(kp.quadMin / POSE_TEX_TEXELS);
    const texRows = Math.floor(kp.quadMax / POSE_TEX_TEXELS) - y0 + 1;
    const span = gl ? texRows * POSE_TEX_TEXELS : kp.quadMax - kp.quadMin + 1;
    if (changed === kp.written && changed * KEYED_SCATTER_COST < span) {
      this._arena.copyIn(this._records, this._sharedRecords, kp.written * GPU_KEYED_POSE_RECORD_WORDS);
      this._statics.scatterPoses(this.source, this._records, kp.written, this.block);
      this._counts.posesScattered++;
      return false;
    }
    for (let b = 0; b < blocks; b++) {
      if ((kp.blocks & (1 << b)) !== 0) this._sendSpan(b, kp.quadMin, kp.quadMax, gl);
    }
    this._counts.posesDense++;
    return false;
  }

  /**
   * E-684: a frame on the floor while some pose blocks move (_moving): each of the four alone, one in `still` (a sample of
   * its quads says it still moves: _stillMoving) taken as it is (no compare: keyedPoseTakeWasm's for one block), every
   * other compared (keyedPoseDiffWasm's for one block, no records); each that changed sends the texture rows (on WebGPU
   * the quads) its changes span from the held poses. bunnyMark's sprites move and never turn: x and y are taken, rotC and
   * rotS compared and never sent, where the four compared at once (2.3 ms of Pixi's 13.6 at 595 000) sent all four. The
   * blocks that changed most quads move on; none: the next frame compares the four at once again. E-688: `turnsHeld`, the
   * turns the GPU holds are the frame's (pre-render says it is `upright`, onto rows the GPU holds upright): the turn
   * blocks are left (a compare would find nothing). E-689: a block taken goes from the queue into the CPU copy and up
   * (_takeBlock), not through the held block; one compared has its held block brought up first (_refresh).
   * @returns {boolean} whether the GPU's poses were already these
   */
  _commitBlocks(q, rows, n, quads, gl, still, upright, turnsHeld) {
    const kp = this._diff;
    let moving = 0;
    let sent = 0;
    // E-688: rows [0, n) of the turn blocks are the queue's after this (taken or compared), or were already.
    if (!turnsHeld) this._uprightEnd = upright ? Math.max(this._uprightEnd, n) : 0;
    const blocks = turnsHeld ? ~TURN_BLOCKS : -1;
    for (let b = 0; b < POSE_BLOCKS - 1; b++) {
      const bit = 1 << b;
      if ((blocks & bit) === 0) continue;
      if ((still & bit) !== 0) {
        // Every quad changed (as pose_block_take reports): the block moves on.
        this._takeBlock(q, b, n, quads, gl);
        moving |= bit;
        sent++;
        continue;
      }
      this._refresh(b);
      if (!poseBlockWasm(this._gpuPack, q, b, n, kp, false)) {
        // Never after a pack that read the same columns; as keyedPoseDiffWasm's decline, every row's pose goes up.
        kp.on = false;
        this._moving = 0;
        this.upload(q, rows, this.frame);
        return false;
      }
      if (kp.changed === 0) continue;
      if (kp.changed * 2 >= quads) moving |= bit;
      this._sendSpan(b, kp.quadMin, kp.quadMax, gl);
      sent++;
    }
    this._moving = moving;
    if (moving === 0) this._shifted = false;
    if (sent === 0) {
      this._counts.posesKept++;
      return true;
    }
    this._counts.posesBlocks++;
    return false;
  }

  /**
   * E-684: the moving pose blocks (_moving) that still move (_blockMoves), a bit a block; E-688: with `turnsHeld`, never
   * a turn block.
   * @returns {number}
   */
  _stillMoving(q, n, turnsHeld) {
    const moving = turnsHeld ? this._moving & ~TURN_BLOCKS : this._moving;
    let still = 0;
    for (let b = 0; b < POSE_BLOCKS - 1; b++) {
      if ((moving & (1 << b)) !== 0 && this._blockMoves(q, b, n)) still |= 1 << b;
    }
    return still;
  }

  /**
   * E-684: whether pose block `b` still moves: of POSE_SAMPLE_QUADS whole quads spread over the rows [0, n), half or more
   * differ from what the GPU holds (the held block; E-689: the CPU copy below _stale[b]). Values, not bits: only the
   * choice to take or to compare rests on it, never what is sent. The samples start at the frame's phase.
   * @returns {boolean}
   */
  _blockMoves(q, b, n) {
    const whole = n >>> 2;
    if (whole === 0) return false;
    const col = b === 0 ? q.x : b === 1 ? q.y : b === 2 ? q.rotC : q.rotS;
    const held = this._held;
    const copy = this._rows;
    const at = b * this.block;
    const stale = at + this._stale[b];
    const step = whole > POSE_SAMPLE_QUADS ? Math.floor(whole / POSE_SAMPLE_QUADS) : 1;
    let seen = 0;
    let moved = 0;
    for (let g = this.frame % step; g < whole; g += step) {
      const r = g << 2;
      const h = at + r;
      seen++;
      for (let j = 0; j < 4; j++) {
        if (col[r + j] !== (h + j < stale ? copy[h + j] : held[h + j])) {
          moved++;
          break;
        }
      }
    }
    return moved * 2 >= seen;
  }

  /**
   * E-689: moving pose block `b` taken as it is for the rows [0, n): the queue's column straight into the CPU copy, the
   * floats past it that the span sends ([n, end): a texture row's on WebGL, the last quad's on WebGPU) from the held block
   * where it is not behind (below _stale[b] the copy holds the GPU's already), and the span [0, end) up, as _sendSpan sends
   * quads [0, quads). The held block is left behind up to the larger of n and where it was. pose_block_take copied the
   * column into the held block and _sendSpan the span from there into the copy: the column twice (bunnyMark 595 000, x and
   * y: 13.7 % of Pixi's self time), now once.
   */
  _takeBlock(q, b, n, quads, gl) {
    const col = b === 0 ? q.x : b === 1 ? q.y : b === 2 ? q.rotC : q.rotS;
    const block = this.block;
    const at = b * block;
    const texRows = Math.ceil(quads / POSE_TEX_TEXELS);
    const end = gl ? texRows * POSE_ROW_FLOATS : quads * 4;
    const behind = this._stale[b];
    const from = n > behind ? n : behind;
    this._arena.copyInAt(this._rows, at, col, 0, n);
    if (end > from) this._arena.copyInAt(this._rows, at + from, this._held, at + from, end - from);
    this._stale[b] = from;
    if (gl) {
      const tr = this._texRows;
      this._statics.upload(this.source, this._rowsU32, POSE_TEX_TEXELS, tr * POSE_BLOCKS, b * tr, texRows);
    } else {
      this._statics.writeRange(this.source, this._rows, at * 4, end * 4);
    }
    // What pose_block_take reports: every quad changed.
    const kp = this._diff;
    kp.changed = quads;
    kp.quadMin = 0;
    kp.quadMax = quads - 1;
    kp.written = 0;
    kp.blocks = 1 << b;
  }

  /** E-689: pose block `b`'s held floats brought up to what the GPU holds (the CPU copy's, below _stale[b]). */
  _refresh(b) {
    const behind = this._stale[b];
    if (behind === 0) return;
    const at = b * this.block;
    this._held.set(this._rows.subarray(at, at + behind), at);
    this._stale[b] = 0;
  }

  /** E-689: every held pose block brought up (_refresh). */
  _refreshHeld() {
    for (let b = 0; b < POSE_BLOCKS - 1; b++) this._refresh(b);
  }

  /**
   * DX-ONEPATH: pose block `b`'s quads [quadMin, quadMax] from the held poses to the GPU: on WebGL the texture rows they
   * span (a texture row holds POSE_TEX_TEXELS quads of a block), on WebGPU the quads themselves.
   */
  _sendSpan(b, quadMin, quadMax, gl) {
    const block = this.block;
    const y0 = Math.floor(quadMin / POSE_TEX_TEXELS);
    const texRows = Math.floor(quadMax / POSE_TEX_TEXELS) - y0 + 1;
    const from = gl ? y0 * POSE_ROW_FLOATS : quadMin * 4;
    const floats = gl ? texRows * POSE_ROW_FLOATS : (quadMax - quadMin + 1) * 4;
    this._arena.copyInAt(this._rows, b * block + from, this._held, b * block + from, floats);
    if (gl) {
      const tr = this._texRows;
      this._statics.upload(this.source, this._rowsU32, POSE_TEX_TEXELS, tr * POSE_BLOCKS, b * tr + y0, texRows);
    } else {
      this._statics.writeRange(this.source, this._rows, (b * block + from) * 4, floats * 4);
    }
  }
}
