/**
 * DX-GPUDECALS: Decal.stamp on the renderer (docs/internal/GPU_DECALS_PLAN.md, design 5). Every thread writes its stamps
 * into the shared ring as before (Decal.stamp, its 11-word records); Pixi drains it each frame before the stamp passes.
 * For each record: its atlas frame (the texture id is an animation's index, its first frame, or animationCount + a
 * frame's, as the old CPU copies were keyed), its turned and scaled box in world px, the tiles the box reaches (slots
 * given them as needed, DecalPages.claimTile), and one instance a tile in that page's stamp mesh, which the page renders
 * into itself after the landings' (decalPages.js renderStamps). The fragment keeps only the slot's texels.
 *
 * A stamp's size, centre and turn are wasm/decalStamp.c's: the frame's packed (trimmed) picture, w × h px times scaleX,
 * scaleY, centred on (x, y), turned by (rotC, rotS) clockwise on screen, mirrored by a negative scale; the tiles reached
 * are those its turned box overlaps. Alpha is held at 1 at most, as the misc worker held it, and a stamp of alpha 0
 * or of no size draws nothing. The picture is the atlas's, sampled as the atlas samples (decalStamp.frag.glsl).
 *
 * Each page's instances are a Float32Array reused frame after frame and grown by doubling, so a stamp writes numbers
 * into arrays and allocates nothing; the drain's callback takes the record's doubles into a Float64Array and hands the
 * body only integers (E-108's rule for doubles across a call TurboFan may not inline).
 */

import { Decal, STAMP_OUT } from '../../core/decal.js';
import { Buffer, BufferUsage, Geometry, GlProgram, GpuProgram, Mesh, Shader, State, UniformGroup } from '../../vendor/pixi.min.js';
import { whiteAtlasSource } from '../atlasPages.js';
import { gpuProgramFromWgsl } from '../webgpu/pixiMeshWgsl.js';

/**
 * A stamp's instance, 16 floats: its centre (page texels), half width and height (page texels, signed); the turn's
 * cosine and sine, the slot's corner (page texels); the frame's atlas uv rectangle; its atlas page, the tint
 * (0xRRGGBB), alpha and mode (decalStamp.vert.glsl's aStampPlace, aStampTurn, aStampUv, aStampLook).
 */
export const DECAL_STAMP_FLOATS = 16;
const STAMP_BYTES = DECAL_STAMP_FLOATS * 4;
/** A page's instances at first (grown by doubling). */
const STAMPS_AT_FIRST = 64;
/** By stamp texture id: the frame's packed width and height (px), and its look: u0, v0, u1, v1, atlas page. */
const BOX_FLOATS = 2;
const LOOK_FLOATS = 5;
const INF = Infinity;

/** A page's stamp draw's geometry: the quad, an instance a stamp from `buffer` (DECAL_STAMP_FLOATS each). */
function stampGeometry(quad, quadIndex, buffer) {
  const instance = (offset) => ({ buffer, format: 'float32x4', stride: STAMP_BYTES, offset, instance: true });
  const geometry = new Geometry({
    attributes: {
      aPosition: { buffer: quad, format: 'float32x2', stride: 8, offset: 0 },
      aStampPlace: instance(0),
      aStampTurn: instance(16),
      aStampUv: instance(32),
      aStampLook: instance(48),
    },
    indexBuffer: quadIndex,
  });
  geometry.instanceCount = 0;
  return geometry;
}

/** One page's ring stamps this frame: its instances, their buffer, its mesh in the page's stampRoot. */
class PageStamps {
  constructor(instances, buffer, geometry, shader, mesh) {
    this.instances = instances;
    this.count = 0;
    this.buffer = buffer;
    this.geometry = geometry;
    this.shader = shader;
    this.mesh = mesh;
  }
}

/** The ring's stamps drawn into the decal pages, for one renderer worker. */
export class DecalStampPass {
  /**
   * @param {object} worker the PixiRenderer (its shaders, backend and assets)
   * @param {import('./decalPages.js').DecalPages} pages
   */
  constructor(worker, pages) {
    this.worker = worker;
    this.pages = pages;
    this.created = false;
    this._program = null;
    this._quad = null;
    this._quadIndex = null;
    this._atlasSource = null;
    /** @type {PageStamps[]} by page index */
    this._perPage = [];
    /** The pages with stamps this frame. */
    this._touched = new Int32Array(16);
    this._touchedCount = 0;
    /** The record being stamped: x, y, scaleX, scaleY, alpha, rotC, rotS (the drain's doubles, off the call). */
    this._record = new Float64Array(7);
    /** The page the last stamp's tiles went to: the next one's go there too while it has room. */
    this._hint = -1;
    // The frames by stamp texture id (setTextures, from the atlas's tables).
    this._frameCount = 0;
    this._frameBox = new Float32Array(0);
    this._frameLook = new Float32Array(0);
    // The grid (DecalPages'): a tile's side in world px, its texels, texels a world px.
    this._tileSize = NaN;
    this._tilePx = 0;
    this._resolution = NaN;
    this._tilesX = 0;
    this._tilesY = 0;
    this._onPage = (page) => this._addPage(page);
    // Stats, this frame's (drain): ring records drawn, and records that lost a tile at the cap.
    this.stampsDrawn = 0;
    this.stampsDropped = 0;
  }

  /** The program, the atlas and its frames; each page (made and to come) gets its stamp mesh. After pages.create(). */
  create() {
    const w = this.worker;
    const shaders = w._engineShaders;
    this._program = w._useWebGpu
      ? { gpuProgram: gpuProgramFromWgsl(GpuProgram, `${shaders.decalStamp}\n${shaders.decalStampFragWgsl}`, 'decal-stamps', 'mainStampFrag') }
      : { glProgram: GlProgram.from({ vertex: shaders.decalStampVert, fragment: shaders.decalStampFrag, name: 'decal-stamps' }) };
    this._quad = new Buffer({ data: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), usage: BufferUsage.VERTEX, label: 'weed-decal-stamp-quad' });
    this._quadIndex = new Buffer({ data: new Uint16Array([0, 1, 2, 0, 2, 3]), usage: BufferUsage.INDEX, label: 'weed-decal-stamp-index' });
    const pages = this.pages;
    this._tileSize = pages.tileSize;
    this._tilePx = pages.tilePx;
    this._resolution = pages.resolution;
    this._tilesX = pages.tilesX;
    this._tilesY = pages.tilesY;
    this._atlasSource = w.assets?.resolveAtlasSource ? w.assets.resolveAtlasSource() : whiteAtlasSource();
    this._buildFrameTable();
    this.created = true;
    pages.onPageCreated(this._onPage);
  }

  /**
   * The atlas was made again (spritesheets loaded): every page's stamp mesh samples it, and the frames' boxes and uv
   * come from its tables. The texture table's source is not needed: a stamp's frame is looked up here, on the CPU,
   * where its box is worked out anyway.
   * @param {object} atlasSource the atlas's pages (atlasPages.js)
   */
  setTextures(atlasSource) {
    if (atlasSource) this._atlasSource = atlasSource;
    const webgpu = !!this.worker._useWebGpu;
    const source = this._atlasSource;
    for (let p = 0; p < this._perPage.length; p++) {
      const resources = this._perPage[p].shader.resources;
      resources.uTexture = source;
      if (webgpu) resources.uSampler = source.style;
    }
    this._buildFrameTable();
  }

  /** The frames by stamp texture id: an animation's index draws its first frame, animationCount + f frame f. */
  _buildFrameTable() {
    const atlas = this.worker.assets?.atlas ?? null;
    if (atlas === null) {
      this._frameCount = 0;
      return;
    }
    const { animationCount, frameCount, rect, page, animationStart, textureFrame, size } = atlas;
    const n = animationCount + frameCount;
    if (this._frameBox.length < n * BOX_FLOATS) {
      this._frameBox = new Float32Array(n * BOX_FLOATS);
      this._frameLook = new Float32Array(n * LOOK_FLOATS);
    }
    const box = this._frameBox;
    const look = this._frameLook;
    for (let id = 0; id < n; id++) {
      let frame = id - animationCount;
      if (id < animationCount) frame = atlas.framesIn(id) > 0 ? textureFrame[animationStart[id]] : -1;
      const at = frame * 4;
      const w = frame >= 0 ? rect[at + 2] : 0;
      const h = frame >= 0 ? rect[at + 3] : 0;
      box[id * BOX_FLOATS] = w > 0 && h > 0 ? w : 0;
      box[id * BOX_FLOATS + 1] = w > 0 && h > 0 ? h : 0;
      if (!(w > 0 && h > 0)) continue;
      const u0 = rect[at] / size.w;
      const v0 = rect[at + 1] / size.h;
      look[id * LOOK_FLOATS] = u0;
      look[id * LOOK_FLOATS + 1] = v0;
      look[id * LOOK_FLOATS + 2] = u0 + w / size.w;
      look[id * LOOK_FLOATS + 3] = v0 + h / size.h;
      look[id * LOOK_FLOATS + 4] = page[frame];
    }
    this._frameCount = n;
  }

  /** A page was made: its stamp mesh, after the landings' in its stampRoot (zIndex 1; theirs 0, the erases -1). */
  _addPage(page) {
    const webgpu = !!this.worker._useWebGpu;
    const instances = new Float32Array(STAMPS_AT_FIRST * DECAL_STAMP_FLOATS);
    const buffer = new Buffer({ data: instances, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'weed-decal-stamps' });
    buffer.autoGarbageCollect = false;
    const geometry = stampGeometry(this._quad, this._quadIndex, buffer);
    const uniforms = new UniformGroup({ uPage: { value: Float32Array.from(page.uPage), type: 'vec4<f32>' } });
    const atlas = this._atlasSource;
    const shader = new Shader({
      ...this._program,
      resources: webgpu ? { uTexture: atlas, uSampler: atlas.style, uniforms } : { uTexture: atlas, uniforms },
    });
    const mesh = new Mesh({ geometry, shader, label: `weed-decal-page-${page.index}-ring-stamps` });
    mesh.blendMode = 'normal';
    mesh.zIndex = 1;
    mesh.cullable = false;
    mesh.visible = false;
    page.stampRoot.addChild(mesh);
    this._perPage[page.index] = new PageStamps(instances, buffer, geometry, shader, mesh);
  }

  /**
   * E-660: WebGPU: the stamp draw's pipeline into a page (`page`: DecalPages.buildPipelinesAhead's stand-in), built ahead
   * with the frame's others, not in the frame of the first Decal.stamp, which waited for its compile. Its geometry is a
   * page's kind, made for this and let go here.
   * @param {(geometry: Geometry, program: GpuProgram, state: State, surface: object) => void} build
   * @param {object} page
   */
  buildPipelinesAhead(build, page) {
    if (!this.created || !this._program?.gpuProgram) return;
    const buffer = new Buffer({ data: new Float32Array(DECAL_STAMP_FLOATS), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'weed-decal-stamps-ahead' });
    const geometry = stampGeometry(this._quad, this._quadIndex, buffer);
    try {
      // As _addPage's mesh draws: Pixi's 2D state, its own blend.
      const state = State.for2d();
      state.blendMode = 'normal';
      build(geometry, this._program.gpuProgram, state, page);
    } finally {
      geometry.destroy();
      buffer.destroy();
    }
  }

  /**
   * Once a frame, before the pages' flush and stamp passes: last frame's instances gone, the ring drained into this
   * frame's, each touched page marked and its instances sent.
   */
  drain() {
    if (!this.created) return;
    this._clearStamps();
    Decal.drainStampRing(this._onStamp, this);
    this._sendStamps();
  }

  /** Last frame's stamps gone: each page it touched empties and hides its stamp mesh. */
  _clearStamps() {
    const perPage = this._perPage;
    const touched = this._touched;
    for (let k = 0; k < this._touchedCount; k++) {
      const ps = perPage[touched[k]];
      ps.count = 0;
      ps.geometry.instanceCount = 0;
      ps.mesh.visible = false;
    }
    this._touchedCount = 0;
    this.stampsDrawn = 0;
    this.stampsDropped = 0;
    this._hint = -1;
  }

  /** This frame's stamps sent: each touched page's instances, its count, its mesh shown. */
  _sendStamps() {
    const perPage = this._perPage;
    for (let k = 0; k < this._touchedCount; k++) {
      const ps = perPage[this._touched[k]];
      ps.buffer.update(ps.count * STAMP_BYTES);
      ps.geometry.instanceCount = ps.count;
      ps.mesh.visible = true;
    }
  }

  /** The ring's callback: the record's doubles (STAMP_OUT) into _record, the rest handed on as integers. */
  _onStamp(tint, textureId, blendMode) {
    this._record.set(STAMP_OUT);
    this._stampRecord(tint, textureId, blendMode);
  }

  /** One record (its doubles in _record): an instance a tile its turned box reaches, in that tile's page. */
  _stampRecord(tint, textureId, blendMode) {
    const id = textureId | 0;
    if (id < 0 || id >= this._frameCount) return;
    const box = this._frameBox;
    const w = box[id * BOX_FLOATS];
    if (!(w > 0)) return;
    const h = box[id * BOX_FLOATS + 1];
    const r = this._record;
    const x = r[0];
    const y = r[1];
    let alpha = r[4];
    if (alpha > 1) alpha = 1;
    if (!(alpha > 0)) return;
    const c = r[5];
    const s = r[6];
    const hw = w * r[2] * 0.5;
    const hh = h * r[3] * 0.5;
    const ahw = hw < 0 ? -hw : hw;
    const ahh = hh < 0 ? -hh : hh;
    const ac = c < 0 ? -c : c;
    const as = s < 0 ? -s : s;
    const ex = ac * ahw + as * ahh;
    const ey = as * ahw + ac * ahh;
    // Zero, NaN or infinite sizes, turns and places stamp nothing, as the kernel's.
    if (!(ex > 0 && ey > 0 && ex < INF && ey < INF && x > -INF && x < INF && y > -INF && y < INF)) return;
    const size = this._tileSize;
    const tilesX = this._tilesX;
    let tx0 = Math.floor((x - ex) / size);
    let ty0 = Math.floor((y - ey) / size);
    let tx1 = Math.ceil((x + ex) / size) - 1;
    let ty1 = Math.ceil((y + ey) / size) - 1;
    if (tx0 < 0) tx0 = 0;
    if (ty0 < 0) ty0 = 0;
    if (tx1 > tilesX - 1) tx1 = tilesX - 1;
    if (ty1 > this._tilesY - 1) ty1 = this._tilesY - 1;
    if (tx0 > tx1 || ty0 > ty1) return;
    const res = this._resolution;
    const tilePx = this._tilePx;
    const look = this._frameLook;
    const lookAt = id * LOOK_FLOATS;
    const pages = this.pages;
    const pageList = pages.pages;
    const perPage = this._perPage;
    const tintRgb = (tint & 0xffffff) >>> 0;
    const mode = blendMode === 1 ? 1 : 0;
    const halfX = hw * res;
    const halfY = hh * res;
    let hint = this._hint;
    let drawn = false;
    let dropped = false;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const word = pages.claimTile(tx + ty * tilesX, hint);
        if (word === 0) {
          dropped = true;
          continue;
        }
        const p = word >>> 16;
        hint = p;
        const side = pageList[p].slotsPerSide;
        const slot = (word & 0xffff) - 1;
        const col = slot % side;
        const sx = col * tilePx;
        const sy = ((slot - col) / side) * tilePx;
        const ps = perPage[p];
        if (ps.count === 0) this._touch(p);
        if ((ps.count + 1) * DECAL_STAMP_FLOATS > ps.instances.length) this._grow(ps);
        const f = ps.instances;
        const at = ps.count++ * DECAL_STAMP_FLOATS;
        f[at] = sx + (x - tx * size) * res;
        f[at + 1] = sy + (y - ty * size) * res;
        f[at + 2] = halfX;
        f[at + 3] = halfY;
        f[at + 4] = c;
        f[at + 5] = s;
        f[at + 6] = sx;
        f[at + 7] = sy;
        f[at + 8] = look[lookAt];
        f[at + 9] = look[lookAt + 1];
        f[at + 10] = look[lookAt + 2];
        f[at + 11] = look[lookAt + 3];
        f[at + 12] = look[lookAt + 4];
        f[at + 13] = tintRgb;
        f[at + 14] = alpha;
        f[at + 15] = mode;
        drawn = true;
      }
    }
    this._hint = hint;
    if (drawn) this.stampsDrawn++;
    if (dropped) this.stampsDropped++;
  }

  /** Page p has stamps this frame: listed, and marked for its stamp pass. */
  _touch(p) {
    if (this._touchedCount === this._touched.length) {
      const grown = new Int32Array(this._touched.length * 2);
      grown.set(this._touched);
      this._touched = grown;
    }
    this._touched[this._touchedCount++] = p;
    this.pages.mark(p);
  }

  /** A page's instances doubled (its buffer takes the new array: Pixi makes the GPU buffer again at its size). */
  _grow(ps) {
    const grown = new Float32Array(ps.instances.length * 2);
    grown.set(ps.instances);
    ps.instances = grown;
    ps.buffer.data = grown;
  }

  /** Every page's stamp mesh and its buffers: the scene's end. Safe without create. */
  destroy() {
    if (this.created) this.pages.offPageCreated(this._onPage);
    this.created = false;
    for (let p = 0; p < this._perPage.length; p++) {
      const ps = this._perPage[p];
      if (!ps) continue;
      ps.mesh.destroy();
      ps.shader.destroy();
      ps.geometry.destroy();
      ps.buffer.destroy();
    }
    this._perPage.length = 0;
    this._touchedCount = 0;
    if (this._quad !== null) this._quad.destroy();
    if (this._quadIndex !== null) this._quadIndex.destroy();
    this._quad = null;
    this._quadIndex = null;
    this._program = null;
    this._frameCount = 0;
  }
}
