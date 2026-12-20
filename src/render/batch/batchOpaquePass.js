/**
 * E-448 (opaquePass.js): a split InstancedSpriteBatch's opaque pass over its keyed frames, a part the batch owns (F2):
 * the instances whose frames are binary drawn first, nearest first, unblended, writing depth (`host`, which the caller
 * puts right before the batch's own mesh), and the batch's own mesh testing the depth on the frames it draws. Its input
 * is the frame's stream (each draw slot's queue row and key), the queue's alpha and texture columns and the frames'
 * texels (setFrameTexels); its state the rows the kernel builds from them (E-479: opaque_keyed_rows, E-569 on WebGPU
 * opaque_keyed_slots), their copy and the ring slots that hold it (E-676), the rows' cover (E-690: worked out a slice a
 * frame) and whether the pass pays at the view (setView, opaquePass.js opaquePassPays), and the frames it skips building
 * them.
 */

import { Container, Geometry, Mesh, Shader, GpuProgram, GlProgram, Buffer, BufferUsage, State } from '../../vendor/pixi.min.js';
import { instancedSpriteOpaqueGpuProgram } from '../webgpu/instancedSpriteWgsl.js';
import { glProgramFrom } from '../webgl/glProgram.js';
import { OPAQUE_COVER_SLICES, opaqueKeyedCoverWasm, opaqueKeyedRowsWasm, opaqueKeyedSlotsWasm } from '../gpuPackClient.js';
import {
  OPAQUE_FRAGMENTS_KEPT, OPAQUE_FRAME_MASK, OPAQUE_INNER_DEPTH_PAST, OPAQUE_INNER_GL_MAX_ROWS, OPAQUE_KEYED_ROW_FLOATS,
  OPAQUE_RECT_TEXELS, OPAQUE_RECT_FLOATS, OPAQUE_SLOT_FLOATS, opaqueFragment, opaqueFragmentWgsl, opaqueInnerGlsl,
  opaqueInnerWgsl, opaqueKeyedDepthWgsl, opaquePassPays, opaqueRowVertex, opaqueSlotsVertexWgsl,
} from '../opaquePass.js';
import { placeOpaqueRows } from '../decorationStreamMerge.js';

/** E-448: frames a batch skips building its opaque rows after a frame where the pass did not pay (a quarter second). */
const OPAQUE_RECHECK_FRAMES = 15;
/**
 * E-690: the slices the rows' cover is worked out in, one a frame. Until E-690 the whole cover was, one frame in
 * OPAQUE_RECHECK_FRAMES + 1 (2.6 ms of Pixi's frame at bunnyMark 595 000): as many slices keep each slot's cover worked out
 * again within those frames.
 */
const COVER_SLICES = Math.min(OPAQUE_RECHECK_FRAMES + 1, OPAQUE_COVER_SLICES);

export class BatchOpaquePass {
  /**
   * @param {import('../instancedSpriteBatch.js').InstancedSpriteBatch} batch the batch that owns it (its mesh, states,
   *   programs, streams and arena)
   * @param {boolean} wanted whether the batch takes the pass (InstancedSpriteBatch's rule: a split batch with normal
   *   premultiplied blending, without pixel depth or G-buffer words, given the pass's helper)
   * @param {object|null} helper the batch's `opaquePass` option: on WebGL the record texture helper (`make`, `upload`),
   *   on WebGPU `{ maxStorageBytes, depthPast }`
   * @param {boolean} useWebGpu
   * @param {Float32Array} sharedRows E-479: where the kernel writes a keyed frame's opaque rows in the render-queue
   *   memory (N-719: past the row stream and the slots, where a batch with G-buffer words has them; empty: not keyed)
   * @param {Float32Array} sharedTables the room for the frames' tables the kernel builds (N-719: the render-queue memory's
   *   pixiOpaqueTables, sized by the atlas; empty: none, the kernel declines every frame)
   */
  constructor(batch, wanted, helper, useWebGpu, sharedRows, sharedTables) {
    this._batch = batch;
    this._arena = batch._arena;
    this._gpuPack = batch._gpuPack;
    this._gpu = useWebGpu;
    /** Whether the batch takes the pass (on once made; enablePixelDepth turns both off). */
    this.wanted = wanted;
    /** Whether the pass is made, over the batch's keyed frames. */
    this.on = false;
    // E-578: on WebGPU, the inner draw's depth past its row's (opaquePass.js opaqueInnerWgsl), the helper's for its canvas's
    // depth format (OPAQUE_INNER_DEPTH16_PAST over depth16unorm).
    this._depthPast = useWebGpu && helper !== null && helper.depthPast > 0 ? +helper.depthPast : OPAQUE_INNER_DEPTH_PAST;
    /** The pass's host and mesh (null until made). */
    this.host = null;
    this.mesh = null;
    // The record texture helper (WebGL), the frames' rectangles' texture is made with.
    this._textures = null;
    this._sharedRows = sharedRows;
    this._sharedTables = sharedTables;
    // N-719: whether a warning said the frames' tables have no room for the atlas's frames (once).
    this._tablesWarned = false;
    // Its rows: on WebGL a by-row frame's (OPAQUE_KEYED_ROW_FLOATS: the row, the key, the draw slot); E-569, on WebGPU a
    // keyed frame's, the draw slots alone (OPAQUE_SLOT_FLOATS); a buffer of them and a geometry a ring slot, and their
    // program.
    this._rows = new Float32Array(0);
    this._buffers = null;
    // E-676: the version of the rows in that copy (it moves when they change) and the one each ring slot's buffer took
    // with the rows it took (-1: none yet): a still frame whose rows the slot holds sends nothing.
    this._rowsVersion = 0;
    this._ringVersion = new Int32Array([-1, -1]);
    this._ringRows = new Int32Array(2);
    // E-676: the batch's own packs so far (its keyed upload counts them), and what the kernel last built the rows from:
    // the pack (they are taken again only by the next pack), its draw slots (-1: rows not to be taken again: a merged
    // frame's, a refused pass's, pre-render's), the frames' texels' version, and the rows it returned.
    this.packs = 0;
    this._builtPack = -1;
    this._builtSlots = -1;
    this._builtTexels = -1;
    this._builtRows = 0;
    this._geometries = null;
    this.rowShader = null;
    // E-576 (opaquePass.js opaqueInnerWgsl; E-577 on WebGL, opaqueInnerGlsl): the inner draw, the opaque pass without a
    // discard over each frame's solid rectangle: its program (null where the sprite source cannot take it), the frames'
    // rectangles a textureId (setFrameTexels) and WebGPU's storage buffer they go up in, whether some frame has one (the
    // pass draws the inner program then, and its cover counts only the frames it draws), and the frames' solid texels.
    this.innerRowShader = null;
    this._rects = new Float32Array(OPAQUE_RECT_FLOATS);
    this._rectBuffer = null;
    // E-577: on WebGL the rectangles' record texture (OPAQUE_RECT_TEXELS texels a row), its rows and its label.
    this._rectSource = null;
    this._rectRows = 0;
    this._rectLabel = '';
    this._inner = false;
    this._solid = new Float32Array(0);
    this._texels = new Uint8Array(0);
    // Each frame's solid texels (setFrameTexels; empty: unknown, the pass always drawn), the rows' cover (world px: their
    // frames' solid texels at their scale), the view's zoom and the target's pixels (setView), by which each frame
    // decides whether the pass pays (opaquePass.js opaquePassPays).
    this._area = new Float32Array(0);
    this._cover = new Float64Array(1);
    this._zoom = 1;
    this._screen = 0;
    // N-472: the fragments a covered pixel still shades with the pass, the GPU's (setKept).
    this._kept = OPAQUE_FRAGMENTS_KEPT;
    this._texelsVersion = 1;
    this._allowed = true;
    // The frames left to skip the rows' build after a frame where the pass did not pay, and the view and the frames' texels
    // that frame had (_skipBuild).
    this._skipFrames = 0;
    this._skipZoom = NaN;
    this._skipScreen = NaN;
    this._skipTexels = -1;
    // E-479: the pass's cover, worked out whole when the frames' texels or the rows drawn (by more than an eighth) change:
    // the rows and the frames' texels it was worked out whole for. E-690: else a slice a frame (gpuPack.c opaque_walk):
    // each slice's cover (they add up to _cover), the slice the next frame works out, the slices not worked out since the
    // rows last may have moved (a frame that was not a kept pack right after the one before), and the pack the slices
    // last saw (-1: a frame not of the batch's own pack).
    this._coverRows = -1;
    this._coverTexels = -1;
    this._coverParts = new Float64Array(COVER_SLICES);
    this._coverNext = 0;
    this._coverStale = 0;
    this._coverPack = -1;
    // The depth-testing twin of the batch's own state (_makeMeshes), which its mesh takes on the frames the pass draws.
    this._depthState = null;
  }

  /**
   * E-448: the opaque pass on WebGL (opaquePass.js), over a by-row keyed frame: its rows (the row, the key, the draw slot)
   * and a buffer of them a ring slot, each with a geometry, and its program, which reads each row's pose from the queue's
   * columns (uPoses) and its statics by key (uStatics) as the batch's by-row program does, at the draw slot each carries
   * (opaqueRowVertex and opaqueFragment over the by-row and colour programs' sources), unblended with the depth tested
   * and written; and the depth-testing twin of the batch's own state.
   */
  makeGl(name, textures, arena) {
    const b = this._batch;
    this._textures = textures;
    this._makeRows(name, OPAQUE_KEYED_ROW_FLOATS, '-opaque-rows', arena);
    const rr = b._rowShader.resources;
    this.rowShader = new Shader({
      glProgram: glProgramFrom(GlProgram, opaqueRowVertex(b._colorRowVertex, true), opaqueFragment(b._colorFragment),
        `${name}-opaque-rows`),
      resources: {
        uTexture: rr.uTexture, uSampler: rr.uSampler, uTexLut: rr.uTexLut, uniforms: rr.uniforms, uStatics: rr.uStatics, ...b._animRes, uPoses: rr.uPoses,
      },
    });
    this._makeInnerGl(name, textures);
    this._makeMeshes(name);
  }

  /**
   * E-577: the inner draw on WebGL (opaquePass.js opaqueInnerGlsl): the by-row program over the opaque one's vertex shader
   * and the batch's blending fragment shader, its resources and the frames' rectangles' record texture (setFrameTexels
   * fills it); none on the pixel grid, or with more rows than its depth step leaves room for.
   */
  _makeInnerGl(name, textures) {
    const b = this._batch;
    const color = b._colorFragment;
    const rows = b.capacity <= OPAQUE_INNER_GL_MAX_ROWS
      ? opaqueInnerGlsl(opaqueRowVertex(b._colorRowVertex, true), color)
      : null;
    if (rows === null) return;
    this._rectLabel = `${name}-opaque-rects`;
    this._rectRows = 1;
    this._rectSource = textures.make(new Uint32Array(OPAQUE_RECT_TEXELS * 4), OPAQUE_RECT_TEXELS, 1, this._rectLabel);
    const rr = b._rowShader.resources;
    this.innerRowShader = new Shader({
      glProgram: glProgramFrom(GlProgram, rows, color, `${name}-opaque-rows-inner`),
      resources: {
        uTexture: rr.uTexture, uSampler: rr.uSampler, uTexLut: rr.uTexLut, uniforms: rr.uniforms, uStatics: rr.uStatics, ...b._animRes, uPoses: rr.uPoses,
        uOpRects: this._rectSource,
      },
    });
  }

  /**
   * E-577: the frames' rectangles into WebGL's record texture, OPAQUE_RECT_TEXELS a row (a texel each: the floats' bits),
   * a new texture where they need more rows than it has.
   * @param {Float32Array} rects
   */
  _uploadRectsGl(rects) {
    const width = OPAQUE_RECT_TEXELS;
    const rows = Math.max(1, Math.ceil(rects.length / (OPAQUE_RECT_FLOATS * width)));
    const bits = new Uint32Array(rows * width * 4);
    bits.set(new Uint32Array(rects.buffer, rects.byteOffset, rects.length));
    const textures = this._textures;
    if (rows !== this._rectRows || typeof textures.upload !== 'function') {
      const old = this._rectSource;
      this._rectRows = rows;
      this._rectSource = textures.make(bits, width, rows, this._rectLabel);
      this.innerRowShader.resources.uOpRects = this._rectSource;
      // The old texture let go of once the program holds the new one (N-475: one destroyed while bound empties the slot).
      if (old !== null) old.destroy();
    } else {
      textures.upload(this._rectSource, bits, width, rows, 0, rows);
    }
  }

  /**
   * E-569: the opaque pass on WebGPU, over a keyed frame: rows of a draw slot each and their program (opaqueSlotsVertexWgsl
   * over the keyed one's source), which reads the slot's key and queue row from the slot and row streams (bound as
   * storage: nothing copied), the pose at that row from the queue's pose columns (E-567: the keyed program's uPoses) and
   * its statics by that key. Each frame binds the streams of the ring slot it drew from (_bindStreams).
   */
  makeGpu(name, arena) {
    const b = this._batch;
    this._makeRows(name, OPAQUE_SLOT_FLOATS, '-opaque-slots', arena);
    const ir = b._rowShader.resources;
    const vertex = opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(b._colorWgsl, true), { poseBlock: b.poses.block });
    const resources = {
      uTexture: ir.uTexture, uSampler: ir.uSampler, uTexLut: ir.uTexLut, uniforms: ir.uniforms, uStatics: ir.uStatics, ...b._animRes,
      uOpPoses: b.ring.rows[0], uOpSlots: b.ring.slots[0], uPoses: b.poses.source,
    };
    const label = `${name}-opaque-rows`;
    this.rowShader = new Shader({
      gpuProgram: instancedSpriteOpaqueGpuProgram(GpuProgram, opaqueFragmentWgsl(vertex), label),
      resources,
    });
    // E-576: the inner draw's program over the same source, the frames' solid rectangles beside (setFrameTexels fills them).
    const inner = opaqueInnerWgsl(vertex, { depthPast: this._depthPast });
    if (inner !== null) {
      this._rectBuffer = new Buffer({ data: this._rects, usage: BufferUsage.STORAGE | BufferUsage.COPY_DST, label: `${name}-opaque-rects` });
      this.innerRowShader = new Shader({
        gpuProgram: instancedSpriteOpaqueGpuProgram(GpuProgram, inner, `${label}-inner`, { inner: true }),
        resources: { ...resources, uOpRects: this._rectBuffer },
      });
    }
    this._makeMeshes(name);
  }

  /**
   * E-448: the keyed frames' opaque rows, `floats` a row (on WebGL the row, the key, the draw slot; E-569, on WebGPU the
   * draw slot), a buffer of them a ring slot (`label` after the batch's name), each with a geometry of the attributes its
   * program reads. In the batch's arena where it has room (E-676: the copy out of the kernel's rows is a memory.copy, and
   * a frame whose rows it holds already is told by a compare).
   */
  _makeRows(name, floats, label, arena) {
    const b = this._batch;
    const rowFloats = b.capacity * floats;
    this._rows = (arena && arena.f32(rowFloats)) || new Float32Array(rowFloats);
    const keyedBuffer = (suffix) => new Buffer({ data: this._rows, usage: b._vertexUsage, label: `${name}${label}${suffix}` });
    this._buffers = [keyedBuffer(''), keyedBuffer('-ring')];
    const ks = floats * 4;
    this._geometries = this._buffers.map((buf) => {
      const attributes = floats === OPAQUE_KEYED_ROW_FLOATS
        ? {
            aQuad: { buffer: b.ring.quad, format: 'float32x2' },
            // DX-GPUANIM phase 6: the row word as the by-row stream holds it (gpuPack.c opaque_keyed_rows copies it).
            aInstRow: { buffer: buf, format: 'uint32', stride: ks, offset: 0, instance: true },
            aInstSlot: { buffer: buf, format: 'float32', stride: ks, offset: 4, instance: true },
            aInstPainter: { buffer: buf, format: 'float32', stride: ks, offset: 8, instance: true },
          }
        : {
            aQuad: { buffer: b.ring.quad, format: 'float32x2' },
            aInstPainter: { buffer: buf, format: 'float32', stride: ks, offset: 0, instance: true },
          };
      const geometry = new Geometry({ attributes, indexBuffer: b.ring.index });
      geometry.instanceCount = 0;
      return geometry;
    });
  }

  /** E-448: the opaque mesh (unblended, the depth tested and written) in its host, and the depth-testing twin of the batch's own state. */
  _makeMeshes(name) {
    const opaque = new State();
    opaque.blend = false;
    opaque.depthTest = true;
    opaque.depthMask = true;
    opaque.culling = false;
    this.mesh = new Mesh({ geometry: this._geometries[0], shader: this.rowShader, state: opaque, label: `${name}-opaque` });
    this.mesh.cullable = false;
    this.host = new Container();
    this.host.label = `${name}-opaque-pass`;
    this.host.addChild(this.mesh);
    this.host.visible = false;
    const tested = new State();
    tested.blend = true;
    tested.blendMode = this._batch._blendState.blendMode;
    tested.depthTest = true;
    tested.depthMask = false;
    tested.culling = false;
    this._depthState = tested;
    this.on = true;
  }

  /**
   * The batch's destroy: the host with its mesh (off the stage), the two programs' shaders, each ring slot's geometry with
   * its buffers (the rows', the quad's and the index's), the rectangles' buffer (WebGPU) or texture (WebGL). Nothing
   * before the pass was made.
   */
  destroy() {
    if (this.host !== null) this.host.destroy({ children: true });
    if (this.rowShader !== null) this.rowShader.destroy();
    if (this.innerRowShader !== null) this.innerRowShader.destroy();
    if (this._geometries !== null) for (let r = 0; r < this._geometries.length; r++) this._geometries[r].destroy(true);
    if (this._rectBuffer !== null) this._rectBuffer.destroy();
    if (this._rectSource !== null) this._rectSource.destroy();
  }

  /**
   * N-703: the pass given up for good while the batch draws on (enablePixelDepth: pixel depth instead): what destroy lets
   * go of, and the fields that reached it back to none, so the batch's readers find a pass never made.
   */
  release() {
    this.destroy();
    this.wanted = false;
    this.on = false;
    this._inner = false;
    this.host = null;
    this.mesh = null;
    this.rowShader = null;
    this.innerRowShader = null;
    this._geometries = null;
    this._buffers = null;
    this._rows = new Float32Array(0);
    this._rectBuffer = null;
    this._rectSource = null;
    this._depthState = null;
  }

  /**
   * E-448: what each textureId's frame's texels hold (textureLutTexels of the LUT the batch draws with), which the opaque
   * pass reads to choose its rows; an empty table (or none) keeps every row out. With `solid` (textureLutSolid), each
   * frame's solid texels, by which a frame's rows say whether the pass pays (setView). E-576: with `rects`
   * (textureLutSolidRects), each frame's largest solid rectangle: where some frame has one, the pass draws its inner
   * programs over them (opaquePass.js opaqueInnerWgsl, E-577 on WebGL opaqueInnerGlsl), and the cover counts the solid
   * texels of the frames it draws (a rectangle past its insets), as the pass's cost was measured by them (opaquePassPays);
   * counted by the rectangles' areas, a third smaller in bunnyMark's frame, keyedPackStressScene (20 000 at scale 1) refused
   * the pass and drew 3.30 ms a frame on the GTX 1650 instead of 1.89 with it.
   * @param {Uint8Array|null} texels
   * @param {Float32Array|null} [solid]
   * @param {{ rects: Float32Array, area: Float32Array }|null} [rects]
   */
  setFrameTexels(texels, solid = null, rects = null) {
    this._texels = texels instanceof Uint8Array ? texels : new Uint8Array(0);
    this._solid = solid instanceof Float32Array ? solid : new Float32Array(0);
    // E-576: with the inner draw's programs and some frame's solid rectangle, the pass draws them, over the rectangles.
    const area = rects !== null && rects.area instanceof Float32Array ? rects.area : null;
    this._inner = this.innerRowShader !== null && area !== null && rects.rects instanceof Float32Array && area.some((a) => a > 0);
    this._area = this._solid;
    if (this._inner) {
      this._rects = rects.rects;
      if (this._rectBuffer !== null) this._rectBuffer.data = this._rects;
      else this._uploadRectsGl(this._rects);
      if (this._solid.length > 0) {
        const solid = this._solid;
        const cover = new Float32Array(solid.length);
        for (let i = 0; i < cover.length; i++) cover[i] = i < area.length && area[i] > 0 ? solid[i] : 0;
        this._area = cover;
      }
    }
    this._texelsVersion++;
    // N-719: the kernel takes a frame only where its tables hold every frame (opaqueKeyedRowsWasm's check): a pass that
    // could draw and has no room for them is an engine bug (the layout sizes them by the atlas), said once.
    const need = this._area.length + ((this._texels.length + 3) >> 2);
    if (this.wanted && need > this._sharedTables.length && !this._tablesWarned) {
      this._tablesWarned = true;
      console.warn(`[WeedJS] the opaque pass's frame tables hold ${this._sharedTables.length} floats, the atlas's frames need `
        + `${need}: the pass draws nothing (an engine bug, report it)`);
    }
  }

  /**
   * E-448: the view the next frames are drawn at: the world's px to the target's (the camera's zoom times the resolution)
   * and the target's pixels. The opaque pass draws a frame when its rows cover enough of it (opaquePass.js
   * opaquePassPays); without a view (0 pixels), whenever its rows' frames average OPAQUE_ROW_PIXELS.
   * @param {number} zoom
   * @param {number} pixels
   */
  setView(zoom, pixels) {
    this._zoom = zoom > 0 ? +zoom : 1;
    this._screen = pixels > 0 ? +pixels : 0;
  }

  /**
   * N-472: the fragments a pixel the pass covers still shades on this GPU (opaquePass.js opaqueFragmentsKept), by which
   * the pass says whether it pays.
   * @param {number} kept
   */
  setKept(kept) {
    this._kept = kept > 0 ? +kept : OPAQUE_FRAGMENTS_KEPT;
  }

  /** E-448: whether the opaque pass over `rows` rows whose cover _cover holds pays at the view (always, areas unknown). */
  _pays(rows) {
    if (this._area.length === 0) return true;
    const z = this._zoom;
    return opaquePassPays(this._cover[0] * z * z, this._screen, rows, this._kept);
  }

  /**
   * E-448: whether the opaque pass may draw from the next upload on (the caller's: a frame whose target has no depth
   * buffer, or whose painter draws other things between the batch's instances, must not).
   * @param {boolean} on
   */
  setAllowed(on) {
    this._allowed = !!on;
  }

  /** E-448: this frame draws no opaque pass (the batch's own mesh blends every instance, untested, as without it). */
  drop() {
    if (this.host === null) return;
    this.host.visible = false;
    const b = this._batch;
    if (b.mesh.state !== b._blendState) b.mesh.state = b._blendState;
  }

  /**
   * Whether this frame leaves the opaque pass's rows unbuilt (and the pass undrawn). While the pass does not pay at this
   * view its rows, every drawn one's, are not built every frame: the cover moves slowly, so whether the pass pays is looked
   * at again after OPAQUE_RECHECK_FRAMES frames (E-690: with the next slice of the cover), or at once when the zoom, the
   * target or the frames' texels change. Built every frame they cost Pixi 1.29 -> 1.71 ms a frame in Predator (by queue
   * row) and 0.52 -> 1.21 in boids (the split's statics move every frame there).
   * @returns {boolean}
   */
  _skipBuild() {
    if (this._skipFrames <= 0 || this._skipZoom !== this._zoom || this._skipScreen !== this._screen
      || this._skipTexels !== this._texelsVersion) return false;
    this._skipFrames--;
    this.drop();
    return true;
  }

  /** The opaque pass does not pay (or has no rows): not drawn, nor its rows built, for OPAQUE_RECHECK_FRAMES frames. */
  _refuse() {
    this._skipFrames = OPAQUE_RECHECK_FRAMES;
    this._skipZoom = this._zoom;
    this._skipScreen = this._screen;
    this._skipTexels = this._texelsVersion;
    this.drop();
  }

  /**
   * E-448: the opaque pass over a keyed frame's `n` draw slots, just packed (`rows`: each one's queue row, `slots`: its
   * key; `q`: the queue, whose alpha and texture columns choose the rows), built by the kernel (E-479) and uploaded every
   * frame (the painter's order moves), at the painter's depth step of `ctx`. E-569: on WebGPU the rows are the draw slots
   * alone, whose program reads that ring slot's slot and row streams; DX-GPUANIM phase 6: the slots name their queue rows
   * in the row stream, whose slots are instances (a piece root's are left out). DX-ONEPATH step 1(c): `rows` and `slots`
   * the frame's (the batch's pack's, or pre-render's keyed frames' own). E-676: `kept`, the caller's word that the
   * frame's stream and the statics of its rows are the last frame's (its pack sent nothing): then, at the same frames'
   * texels and with no whole cover to work out, the kernel's rows are the ones it built last, and it does not run (E-690:
   * the cover's slice alone does, where one is to be worked out).
   * @param {number} n
   * @param {object} q
   * @param {object} ctx
   * @param {Float32Array} rows
   * @param {Float32Array} slots
   * @param {boolean} kept
   */
  commit(n, q, ctx, rows, slots, kept) {
    const b = this._batch;
    if (n <= 0 || !this._allowed || b.mesh.blendMode !== 'normal' || this.rowShader === null) {
      this.drop();
      return;
    }
    if (this._skipBuild()) return;
    // The cover moves slowly: worked out whole when the frames' texels change or the rows drawn by more than an eighth;
    // E-690: else a slice a frame, while some slice has not been since the rows last may have moved.
    const whole = this._coverTexels !== this._texelsVersion || Math.abs(n - this._coverRows) * 8 > this._coverRows;
    const gpu = this._gpu;
    const merged = b._dataMerged;
    const own = rows === b._sharedPose;
    // E-690: a kept pack right after the one the slices last saw: what they were worked out from is still this frame's.
    if (!(kept && own && !merged && this._coverPack === this.packs - 1)) this._coverStale = COVER_SLICES;
    this._coverPack = own && !merged ? this.packs : -1;
    const first = whole ? 0 : this._coverNext;
    const count = whole ? COVER_SLICES : this._coverStale > 0 ? 1 : 0;
    if (kept && !whole && n === this._builtSlots && this._builtPack === this.packs - 1
      && this._builtTexels === this._texelsVersion && !merged && own) {
      this._builtPack = this.packs;
      if (count > 0) {
        opaqueKeyedCoverWasm(this._gpuPack, q, rows, n, this._texels, this._area, OPAQUE_FRAME_MASK, this._sharedTables,
          this._coverParts, first, count);
        this._coverTook(n, whole, first, count);
      }
      const built = this._builtRows;
      this._show(built, gpu ? OPAQUE_SLOT_FLOATS : OPAQUE_KEYED_ROW_FLOATS, ctx, gpu, this._pays(built));
      return;
    }
    const parts = count > 0 ? this._coverParts : null;
    const m = gpu
      ? opaqueKeyedSlotsWasm(this._gpuPack, q, rows, n, this._texels, this._area, OPAQUE_FRAME_MASK,
        this._sharedTables, this._sharedRows, parts, first, count)
      : opaqueKeyedRowsWasm(this._gpuPack, q, rows, slots, n, this._texels, this._area,
        OPAQUE_FRAME_MASK, this._sharedTables, this._sharedRows, parts, first, count);
    if (count > 0) this._coverTook(n, whole, first, count);
    const floats = gpu ? OPAQUE_SLOT_FLOATS : OPAQUE_KEYED_ROW_FLOATS;
    const pays = m > 0 && this._pays(m);
    if (pays) {
      // E-203: the kernel numbered the pack's rows; the merged stream has decorations among them (placed in the copy).
      if (merged) {
        this._arena.copyIn(this._rows, this._sharedRows, m * floats);
        placeOpaqueRows(this._rows, m, floats, floats - 1, b._decoPlaces);
        this._rowsVersion++;
      } else if (this._arena.copyChanged(this._rows, this._sharedRows, m * floats)) {
        // E-676: in the arena, copied only from the first 16 bytes that differ (none: the version kept).
        this._rowsVersion++;
      }
    }
    // Rows the copy holds as the kernel built them from the pack's stream (not a merged frame's, nor a refused pass's,
    // which it did not take, nor pre-render's frame's, from its own stream).
    this._builtSlots = pays && !merged && own ? n : -1;
    this._builtPack = this.packs;
    this._builtTexels = this._texelsVersion;
    this._builtRows = m;
    this._show(m, floats, ctx, gpu, pays);
  }

  /**
   * E-690: the cover's slices [first, first + count) just worked out into _coverParts (every one: `whole`, at `n` rows
   * and the frames' texels now): the slice the next frame works out, the slices left stale, and the cover, their sum.
   */
  _coverTook(n, whole, first, count) {
    if (whole) {
      this._coverRows = n;
      this._coverTexels = this._texelsVersion;
      this._coverStale = 0;
    } else {
      this._coverStale -= count;
    }
    this._coverNext = (first + count) % COVER_SLICES;
    const parts = this._coverParts;
    let cover = 0;
    for (let s = 0; s < COVER_SLICES; s++) cover += parts[s];
    this._cover[0] = cover;
  }

  /**
   * E-448: the opaque pass over `m` rows (`floats` each) its copy holds: refused where it does not pay (`pays`); else
   * drawn at the painter's depth step of `ctx`, from the ring slot this frame draws, which takes them first if it does not
   * hold them.
   */
  _show(m, floats, ctx, gpu, pays) {
    if (!pays) {
      this._refuse();
      return;
    }
    this._skipFrames = 0;
    const b = this._batch;
    const group = b._resources.uniforms;
    const step = 1 / (ctx.depthDenom > 0 ? ctx.depthDenom : b.capacity + 1);
    if (group.uniforms.uOpDepth !== step) {
      group.uniforms.uOpDepth = step;
      group.update();
    }
    // E-676: the ring slot drawn from sends its rows only when it does not hold them (a still camera's frames).
    const ring = b.ring.last;
    if (this._ringVersion[ring] !== this._rowsVersion || this._ringRows[ring] < m) {
      this._buffers[ring].update(m * floats * 4);
      this._ringVersion[ring] = this._rowsVersion;
      this._ringRows[ring] = m;
    }
    const geometry = this._geometries[ring];
    geometry.instanceCount = m;
    const shader = this._inner ? this.innerRowShader : this.rowShader;
    if (gpu) this._bindStreams(shader, ring);
    this._showMesh(shader, geometry);
  }

  /**
   * E-569 (WebGPU): the streams the opaque program `shader` reads as storage, ring slot `ring`'s, which this frame drew
   * from: the pose and slot streams.
   */
  _bindStreams(shader, ring) {
    const resources = shader.resources;
    const b = this._batch;
    resources.uOpPoses = b.ring.rows[ring];
    resources.uOpSlots = b.ring.slots[ring];
  }

  /** E-448: the opaque mesh draws `geometry` with `shader`, and the batch's own mesh tests the depth. */
  _showMesh(shader, geometry) {
    const mesh = this.mesh;
    if (mesh.shader !== shader) mesh.shader = shader;
    if (mesh.geometry !== geometry) mesh.geometry = geometry;
    this.host.visible = true;
    const own = this._batch.mesh;
    if (own.state !== this._depthState) own.state = this._depthState;
  }

  /**
   * E-569: what the frames with the opaque pass draw besides: the opaque mesh in each of its programs (keyed, inner) under
   * its own state, and the batch's own variants (drawVariants) under the state that tests the depth; none without the
   * pass. For building the render pipelines ahead; a state that blends takes the mesh's blend mode first (the caller's).
   * @returns {{ shader: Shader, geometry: Geometry, state: State }[]}
   */
  variants() {
    if (!this.on || this.mesh === null) return [];
    const opaque = this.mesh.state;
    const out = [{ shader: this.rowShader, geometry: this._geometries[0], state: opaque }];
    // E-576: the inner draw's, which the pass draws instead where frames have solid rectangles.
    if (this.innerRowShader !== null) {
      out.push({ shader: this.innerRowShader, geometry: this._geometries[0], state: opaque });
    }
    const own = this._batch.drawVariants();
    for (let i = 0; i < own.length; i++) out.push({ shader: own[i].shader, geometry: own[i].geometry, state: this._depthState });
    return out;
  }
}
