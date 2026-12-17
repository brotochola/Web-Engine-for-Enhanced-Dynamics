/**
 * DX-GPUDECALS: the floor's decal tiles, kept on the GPU only (docs/internal/GPU_DECALS_PLAN.md, design 1-3, 9-12).
 *
 * A tile's texels live in a slot of a page: a square RGBA8 render texture of premultiplied texels, tilePx a slot side.
 * Pages are made as tiles first need a slot, each bigger than the last (2 x 2 slots, 4 x 4, 8 x 8 ... up to 2 048 texels
 * a side), then more of the largest: a calm scene keeps its few tiles in one small page, a flood needs a few large ones,
 * and a burst over dozens of tiles is one render pass a page (a pass draws into one layer of an array, so layers would
 * have cost a pass a tile).
 *
 * The page table says where each tile is: `tileWord[tx + ty * tilesX]` = page << 16 | slot + 1 (0: none), mirrored to
 * `pageTableSource`, an R32UI texture the landing stamps read (flush sends the rows that changed). A tile gets its slot
 * the first time something may stamp it (claimTile, claimBox); the slot is kept for good, but for the cap
 * (decalsMaxMegabytes): past it a new tile takes the slot of the tile farthest from the camera that is out of view, not
 * under a live call's box (pinned) and not used this frame, its texels erased first. After each present, a page more is
 * made when fewer slots are free than the most one frame took in the last 240 or so frames (the margin), so a burst
 * rarely makes its page inside the frame.
 *
 * Each frame (pixiWorker.js's order): cull (the view's tiles), the stamp pass and the landings claim and fill their
 * per-page meshes (decalStamps.js, gpuParticleLandings.js) and mark their pages, flush (the table, and the tile draw's
 * instances when a tile in view got its slot this frame), renderStamps (each marked page renders its stampRoot into
 * itself, clear off), poll (readbacks), the passes (each page draws its tiles in view as one instanced mesh), the
 * present, afterPresent (the margin, the frame's counts).
 *
 * Page space: a page's texels from its top-left corner, y down. Pixi samples a render texture so on both backends (its
 * WebGL projection for a render target is flipped, and every WebGPU target is a root), so what a draw puts at (x, y) in
 * page space is read at uv (x, y) / sizePx, and readPixels / copyTextureToBuffer give row 0 = page y 0.
 *
 * Saves read the used slots back without a stall (readTiles: WebGL readPixels into a pixel-pack buffer, a fence polled
 * on its own timer; WebGPU copyTextureToBuffer, mapAsync) and loads upload tiles into slots at once (writeTiles); both
 * work while no frame runs (a paused scene, a hidden tab).
 */

import {
  Buffer, BufferUsage, Container, Geometry, GlProgram, GpuProgram, Mesh, RenderTexture, Shader, State, TextureSource, UniformGroup,
} from '../../vendor/pixi.min.js';
import { PIXI_GROUPS_WGSL } from '../shaderChunks.js';
import { cameraViewBox } from '../viewBox.js';
import { gpuProgramFromWgsl } from '../webgpu/pixiMeshWgsl.js';
import { pinGpuTexture } from '../webgpu/pinGpuTexture.js';

/** A page's side at most, texels: WebGL 2's smallest MAX_TEXTURE_SIZE. */
export const DECAL_PAGE_MAX_PX = 2048;
/** Slots a page side at most: slot + 1 fits a word's low 16 bits. */
const SLOTS_SIDE_MAX = 128;
/** Pages at most: page << 16 stays a small integer (a Smi). */
const PAGES_MAX = 16384;
/** The margin: at least this many slots free after a present. */
const MARGIN_MIN = 3;
/**
 * The margin's window: the most tiles one frame took in the last MARGIN_SPAN buckets of MARGIN_BUCKET_FRAMES frames (about
 * four seconds at 60 frames a second), one bucket more for the edge. Counted in frames, not read from a clock: a clock
 * read each frame made a heap number each frame.
 */
const MARGIN_BUCKET_FRAMES = 60;
const MARGIN_SPAN = 4;
const MARGIN_BUCKETS = MARGIN_SPAN + 1;
/** A tile draw's instance: the tile's corner (world px) and its slot. */
const TILE_FLOATS = 3;
/** An erase's instance: the slot's corner (page texels). */
const ERASE_FLOATS = 2;
const BYTES_PER_MB = 1 << 20;
const INT_MAX = 0x7fffffff;
// WebGPU's flags (Node has no WebGPU globals).
const GPU_TEXTURE_COPY_DST = 0x02;
const GPU_TEXTURE_BINDING = 0x04;
const GPU_BUFFER_MAP_READ = 0x0001;
const GPU_BUFFER_COPY_DST = 0x0008;
const GPU_MAP_READ = 0x0001;
/** A readback's fence is looked at this often while it waits (its own timer: a save pauses the frames). */
const READ_POLL_MS = 4;

/** The erase quad over a slot (blend 'erase': ZERO, ONE_MINUS_SRC_ALPHA, so alpha 1 leaves 0). */
const ERASE_VERT_GLSL = `in vec2 aPosition;
in vec2 aSlot;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uPage;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  vec3 clip = mvp * vec3(aSlot + aPosition * uPage.z, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
}`;
const ERASE_FRAG_GLSL = `#version 300 es
precision highp float;
out vec4 finalColor;
void main() {
  finalColor = vec4(0.0, 0.0, 0.0, 1.0);
}`;
const ERASE_WGSL = `${PIXI_GROUPS_WGSL}
struct DecalEraseUniforms {
  uPage: vec4<f32>,
}
@group(2) @binding(0) var<uniform> uniforms: DecalEraseUniforms;
struct EraseOut {
  @builtin(position) position: vec4<f32>,
}
@vertex
fn mainVert(@location(0) aPosition: vec2<f32>, @location(1) aSlot: vec2<f32>) -> EraseOut {
  var out: EraseOut;
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(aSlot + aPosition * uniforms.uPage.z, 1.0);
  out.position = vec4<f32>(clip.xy, 0.0, 1.0);
  return out;
}
@fragment
fn mainFrag() -> @location(0) vec4<f32> {
  return vec4<f32>(0.0, 0.0, 0.0, 1.0);
}`;

/** The largest power of two n with n tiles of `tilePx` in a page side, at most SLOTS_SIDE_MAX. */
export function decalPageMaxSide(tilePx) {
  let side = 1;
  while (side * 2 * tilePx <= DECAL_PAGE_MAX_PX && side * 2 <= SLOTS_SIDE_MAX) side *= 2;
  return side;
}

/** A page's render texture, `sizePx` texels a side (premultiplied RGBA8); one texel: buildPipelinesAhead's. */
function pageTexture(sizePx, label) {
  return RenderTexture.create({
    width: sizePx,
    height: sizePx,
    format: 'rgba8unorm',
    alphaMode: 'premultiplied-alpha',
    scaleMode: 'linear',
    addressMode: 'clamp-to-edge',
    autoGenerateMipmaps: false,
    label,
  });
}

/** A page's tile draw's geometry: the quad, an instance a tile from `tileBuffer`. */
function tileGeometry(quad, quadIndex, tileBuffer) {
  const geometry = new Geometry({
    attributes: {
      aPosition: { buffer: quad, format: 'float32x2', stride: 8, offset: 0 },
      aTile: { buffer: tileBuffer, format: 'float32x3', stride: TILE_FLOATS * 4, offset: 0, instance: true },
    },
    indexBuffer: quadIndex,
  });
  geometry.instanceCount = 0;
  return geometry;
}

/** A page's erase draw's geometry: the quad, an instance a slot from `eraseBuffer`. */
function eraseGeometry(quad, quadIndex, eraseBuffer) {
  const geometry = new Geometry({
    attributes: {
      aPosition: { buffer: quad, format: 'float32x2', stride: 8, offset: 0 },
      aSlot: { buffer: eraseBuffer, format: 'float32x2', stride: ERASE_FLOATS * 4, offset: 0, instance: true },
    },
    indexBuffer: quadIndex,
  });
  geometry.instanceCount = 0;
  return geometry;
}

/** One page: its render texture, what renders into it (stampRoot), its tile draw and its erase draw. */
export class DecalPage {
  /**
   * @param {number} index
   * @param {number} slotsPerSide
   * @param {number} tilePx a slot's texels a side
   * @param {object} parts the Pixi objects made for it (DecalPages._makePage)
   */
  constructor(index, slotsPerSide, tilePx, parts) {
    this.index = index;
    this.slotsPerSide = slotsPerSide;
    this.sizePx = slotsPerSide * tilePx;
    this.capacity = slotsPerSide * slotsPerSide;
    /** Slots handed out, from 0 up (a slot recycled at the cap goes straight to its new tile). */
    this.used = 0;
    this.bytes = this.sizePx * this.sizePx * 4;
    /** Its draws' uPage: index, slots a side, a slot's texels a side, the page's texels a side. */
    this.uPage = parts.uPage;
    this.renderTexture = parts.renderTexture;
    /** Rendered into the page, clear off, on each frame it is marked: the erases, the landings, the ring's stamps. */
    this.stampRoot = parts.stampRoot;
    this.marked = false;
    /** Whether its texels were ever written (a render or a load): its first render clears it before. */
    this.cleared = false;
    this.tileInstances = parts.tileInstances;
    this.tileCount = 0;
    this.tileBuffer = parts.tileBuffer;
    this.tileGeometry = parts.tileGeometry;
    this.tileShader = parts.tileShader;
    this.tileMesh = parts.tileMesh;
    this.eraseInstances = parts.eraseInstances;
    this.eraseCount = 0;
    this.eraseBuffer = parts.eraseBuffer;
    this.eraseGeometry = parts.eraseGeometry;
    this.eraseShader = parts.eraseShader;
    this.eraseMesh = parts.eraseMesh;
  }
}

/** A save's read of the used slots: what each page gave back, and the table as it was asked. */
class DecalReadback {
  constructor(words, pageCount) {
    /** The page table when the read was asked: the tiles cut from the pages. */
    this.words = words;
    /** By page: its rows as read (null: not read), how many, a row's bytes in them, and the GPU's buffer or WebGL's. */
    this.pageData = new Array(pageCount).fill(null);
    this.rows = new Int32Array(pageCount);
    this.stride = new Int32Array(pageCount);
    this.buffers = new Array(pageCount).fill(null);
    this.left = 0;
    this.sync = null;
    this.done = false;
    this.resolve = null;
    this.reject = null;
    this.promise = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

/** The pages, the slot allocator and its margin, the page table, the tile draw, the cap and the readbacks. */
export class DecalPages {
  /** @param {object} worker the PixiRenderer (its renderer, shaders, canvas, decal settings and decalTileContainer) */
  constructor(worker) {
    this.worker = worker;
    this.created = false;
    /** @type {DecalPage[]} */
    this.pages = [];
    /** By tile (tx + ty * tilesX): page << 16 | slot + 1, 0 none. */
    this.tileWord = new Uint32Array(0);
    /** The table on the GPU: R32UI, tilesX x tilesY (null before create). */
    this.pageTableSource = null;
    this.tilesX = 0;
    this.tilesY = 0;
    this.totalTiles = 0;
    /** A tile's side, world px; its texels a side; texels a world px. NaN until create: doubles declared as doubles. */
    this.tileSize = NaN;
    this.tilePx = 0;
    this.resolution = NaN;
    /** The cap, bytes of pages (0: none). */
    this.maxBytes = NaN;
    this._maxSide = 1;
    this._firstSide = 1;
    /** Slots and bytes of every page made, slots not handed out. */
    this.slotsMade = 0;
    this.bytesMade = NaN;
    this.freeSlots = 0;
    /** By tile: the live calls' boxes over it (the cap never takes it), and the frame it was last claimed or stamped in. */
    this._pins = new Uint16Array(0);
    this._touchFrame = new Uint32Array(0);
    /** The tiles with a slot, and where each sits in that list (-1: none). */
    this._claimed = new Int32Array(0);
    this._claimedAt = new Int32Array(0);
    this._claimedCount = 0;
    this._listeners = [];
    this._marked = new Int32Array(16);
    this._markedCount = 0;
    /** The view's tile range (x0, y0, x1, y1; -1: no view yet), its box and its centre (world px). */
    this._view = new Int32Array([-1, -1, -1, -1]);
    this._viewBox = new Float64Array(4);
    this._viewCentre = new Float64Array(2);
    /** A tile in view got its slot (or a load wrote one): the tile draw's instances are made again at the flush. */
    this._instancesDirty = false;
    /** The table's GPU texture made, and the rows changed since it was last sent (row0 past row1: none). */
    this._tableMade = false;
    this._dirtyRow0 = INT_MAX;
    this._dirtyRow1 = -1;
    /** WebGL: the unit the table is bound on to send it (the top one: integer textures sit there, N-109). */
    this._tableUnit = 0;
    /** WebGPU: the table's texture (pinned to pageTableSource). */
    this._tableGpuTexture = null;
    this._tileProgram = null;
    this._eraseProgram = null;
    this._quad = null;
    this._quadIndex = null;
    this._renderOpts = { container: null, target: null, clear: false, clearColor: [0, 0, 0, 0], transform: null };
    /** The frame count (from 1: a tile's touch of 0 is never this frame's). */
    this.frame = 1;
    // This frame's counts, moved to the stats by afterPresent.
    this._tilesThisFrame = 0;
    this._pagesStampedThisFrame = 0;
    this._pagesMadeThisFrame = 0;
    this._recycledThisFrame = 0;
    // The margin: by bucket of frames (its number, -1 none), the most tiles one frame took.
    this._bucketId = new Int32Array(MARGIN_BUCKETS).fill(-1);
    this._bucketMost = new Int32Array(MARGIN_BUCKETS);
    // The frame's bucket (frame / MARGIN_BUCKET_FRAMES) and its frame in it, counted by afterPresent, and the buckets'
    // numbers as int32: a division a frame and a Float64Array's reads made heap numbers wherever these once-a-frame
    // calls ran unoptimized (Node 22's tests, E-670).
    this._bucket = 0;
    this._bucketFrame = 1;
    this._capWarned = false;
    // Readbacks waiting (WebGL: their fences, polled by poll() and by a timer of their own while frames are away).
    /** @type {DecalReadback[]} */
    this._reads = [];
    this._readPollPending = false;
    this._readFramebuffer = null;
    // Stats, read by the worker each frame: pages, the last frame's pages stamped and made in it, tiles with a slot,
    // tiles drawn, the last frame's tiles recycled, MB of pages.
    this.pageCount = 0;
    this.pagesStamped = 0;
    this.pagesMadeInFrame = 0;
    this.tileCount = 0;
    this.tilesDrawn = 0;
    this.tilesRecycled = 0;
    this.megabytes = NaN;
  }

  /**
   * The grid (worker.decalsTilesX/Y, decalsTileSize, decalsTilePixelSize, decalsMaxMegabytes) and the programs. No page
   * yet: the first comes with the first claim, or after the first present (the margin).
   */
  create() {
    const w = this.worker;
    const tilePx = w.decalsTilePixelSize | 0;
    if (tilePx > DECAL_PAGE_MAX_PX) {
      throw new Error(
        `WeedJS: a decal tile is ${tilePx} texels wide (particle.decalsTileSize ${w.decalsTileSize} × decalsResolution ` +
          `${w.decalsResolution}), and a decal page holds at most ${DECAL_PAGE_MAX_PX}: lower decalsTileSize or decalsResolution`
      );
    }
    if (tilePx < 1) throw new Error(`WeedJS: a decal tile of ${tilePx} texels (particle.decalsTileSize × decalsResolution)`);
    this.tilesX = w.decalsTilesX | 0;
    this.tilesY = w.decalsTilesY | 0;
    this.totalTiles = this.tilesX * this.tilesY;
    this.tileSize = +w.decalsTileSize;
    this.tilePx = tilePx;
    this.resolution = tilePx / this.tileSize;
    const mb = +w.decalsMaxMegabytes;
    this.maxBytes = mb > 0 ? mb * BYTES_PER_MB : 0;
    this.bytesMade = 0;
    this.megabytes = 0;
    this._maxSide = decalPageMaxSide(tilePx);
    this._firstSide = Math.min(2, this._maxSide);
    const total = this.totalTiles;
    this.tileWord = new Uint32Array(total);
    this._pins = new Uint16Array(total);
    this._touchFrame = new Uint32Array(total);
    this._claimed = new Int32Array(total);
    this._claimedAt = new Int32Array(total).fill(-1);
    this._claimedCount = 0;
    this._view.fill(-1);
    const webgpu = !!w._useWebGpu;
    const shaders = w._engineShaders;
    this._tileProgram = webgpu
      ? { gpuProgram: gpuProgramFromWgsl(GpuProgram, shaders.decalTile, 'decal-tiles') }
      : { glProgram: GlProgram.from({ vertex: shaders.decalTileVert, fragment: shaders.decalTileFrag, name: 'decal-tiles' }) };
    this._eraseProgram = webgpu
      ? { gpuProgram: gpuProgramFromWgsl(GpuProgram, ERASE_WGSL, 'decal-erase') }
      : { glProgram: GlProgram.from({ vertex: ERASE_VERT_GLSL, fragment: ERASE_FRAG_GLSL, name: 'decal-erase' }) };
    this._quad = new Buffer({ data: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), usage: BufferUsage.VERTEX, label: 'weed-decal-quad' });
    this._quadIndex = new Buffer({ data: new Uint16Array([0, 1, 2, 0, 2, 3]), usage: BufferUsage.INDEX, label: 'weed-decal-quad-index' });
    // The table: raw GL or a pinned GPUTexture fill it (Pixi only binds it), as the light tiles' (lightTiles.js).
    const table = new TextureSource({
      width: Math.max(1, this.tilesX),
      height: Math.max(1, this.tilesY),
      format: 'r32uint',
      scaleMode: 'nearest',
      addressMode: 'clamp-to-edge',
      autoGenerateMipmaps: false,
      label: 'weed-decal-page-table',
    });
    table.uploadMethodId = webgpu ? 'external' : 'unknown';
    table.autoGarbageCollect = false;
    this.pageTableSource = table;
    this._tableMade = false;
    const gl = webgpu ? null : w.pixiApp?.renderer?.gl;
    this._tableUnit = gl ? gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) - 1 : 0;
    this.created = true;
  }

  /** fn(page) for each page made from now on, and at once for those made already. */
  onPageCreated(fn) {
    this._listeners.push(fn);
    for (let p = 0; p < this.pages.length; p++) fn(this.pages[p]);
  }

  offPageCreated(fn) {
    const at = this._listeners.indexOf(fn);
    if (at >= 0) this._listeners.splice(at, 1);
  }

  // Claims.

  /**
   * Tile `tileIndex`'s word, a slot given it first if it has none (on `hintPage` if it has room, else on the page with
   * the most room, else on a page made now, else at the cap the farthest tile's). 0: none (out of the grid, or dropped
   * at the cap). Marks the tile as used this frame: the cap never takes it before the next.
   */
  claimTile(tileIndex, hintPage) {
    const t = tileIndex | 0;
    if (t < 0 || t >= this.totalTiles) return 0;
    this._touchFrame[t] = this.frame;
    const word = this.tileWord[t];
    if (word !== 0) return word;
    return this._assignSlot(t, hintPage | 0);
  }

  /**
   * Slots for every tile the box reaches (`boxes`' four numbers from `b`: min x, min y, max x, max y, world px; read
   * where they lie, not passed), a call's tiles on one page when they fit: the page that holds the box's other tiles, or
   * `hintPage`, or a page made for it, or the page with the most room. `pin` adds one to each tile's pin count (the cap
   * never takes a pinned tile; releaseBox takes it off). Returns the page the box's new tiles went to (or the page of
   * its tiles when none was new); -1 when the box is off the grid.
   */
  claimBox(boxes, b, hintPage, pin) {
    const size = this.tileSize;
    const minX = boxes[b];
    const minY = boxes[b + 1];
    const maxX = boxes[b + 2];
    const maxY = boxes[b + 3];
    if (!this.created || !(minX <= maxX && minY <= maxY)) return -1;
    const tx0 = Math.max(0, Math.floor(minX / size));
    const ty0 = Math.max(0, Math.floor(minY / size));
    const tx1 = Math.min(this.tilesX - 1, Math.max(Math.floor(minX / size), Math.ceil(maxX / size) - 1));
    const ty1 = Math.min(this.tilesY - 1, Math.max(Math.floor(minY / size), Math.ceil(maxY / size) - 1));
    if (!(tx0 <= tx1 && ty0 <= ty1)) return -1;
    const tilesX = this.tilesX;
    const words = this.tileWord;
    let need = 0;
    let holder = -1;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const word = words[tx + ty * tilesX];
        if (word === 0) need++;
        else if (holder < 0) holder = word >>> 16;
      }
    }
    let target = holder;
    if (need > 0) {
      const pages = this.pages;
      const hint = hintPage | 0;
      if (holder >= 0 && pages[holder].capacity - pages[holder].used >= need) target = holder;
      else if (hint >= 0 && hint < pages.length && pages[hint].capacity - pages[hint].used >= need) target = hint;
      else {
        target = this._roomiestPage();
        // None has room for the whole box: a page made now if it would hold it (each page a pass, a call one page).
        if (target < 0 || pages[target].capacity - pages[target].used < need) {
          const side = this._nextSide();
          if (side * side >= need) target = this._makePage(true);
        }
      }
    }
    const pins = this._pins;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const t = tx + ty * tilesX;
        if (pin && pins[t] < 0xffff) pins[t]++;
        const word = this.claimTile(t, target);
        // The page filled up: the rest go where claimTile puts them, and stay together there.
        if (word !== 0 && target < 0) target = word >>> 16;
      }
    }
    return target;
  }

  /** One pin off every tile of the box (`boxes`' four numbers from `b`, world px), as claimBox put them on. */
  releaseBox(boxes, b) {
    const size = this.tileSize;
    const minX = boxes[b];
    const minY = boxes[b + 1];
    const maxX = boxes[b + 2];
    const maxY = boxes[b + 3];
    if (!this.created || !(minX <= maxX && minY <= maxY)) return;
    const tx0 = Math.max(0, Math.floor(minX / size));
    const ty0 = Math.max(0, Math.floor(minY / size));
    const tx1 = Math.min(this.tilesX - 1, Math.max(Math.floor(minX / size), Math.ceil(maxX / size) - 1));
    const ty1 = Math.min(this.tilesY - 1, Math.max(Math.floor(minY / size), Math.ceil(maxY / size) - 1));
    const pins = this._pins;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const t = tx + ty * this.tilesX;
        if (pins[t] > 0) pins[t]--;
      }
    }
  }

  /** Page p renders its stampRoot this frame (renderStamps). */
  mark(p) {
    const page = this.pages[p | 0];
    if (page === undefined || page.marked) return;
    page.marked = true;
    if (this._markedCount === this._marked.length) {
      const grown = new Int32Array(this._marked.length * 2);
      grown.set(this._marked);
      this._marked = grown;
    }
    this._marked[this._markedCount++] = p | 0;
  }

  /** A slot for tile t, which has none (claimTile). */
  _assignSlot(t, hint) {
    const pages = this.pages;
    let p = hint >= 0 && hint < pages.length && pages[hint].used < pages[hint].capacity ? hint : this._roomiestPage();
    if (p < 0) p = this._makePage(true);
    let word = 0;
    if (p >= 0) {
      const page = pages[p];
      word = (p << 16) | (page.used + 1);
      page.used++;
      this.freeSlots--;
    } else {
      word = this._recycleSlot();
      if (word === 0) {
        this._warnCap();
        return 0;
      }
    }
    this.tileWord[t] = word;
    this._tableChanged(t);
    const at = this._claimedCount++;
    this._claimed[at] = t;
    this._claimedAt[t] = at;
    this.tileCount = this._claimedCount;
    this._tilesThisFrame++;
    if (this._inView(t)) this._instancesDirty = true;
    return word;
  }

  /** The page with the most free slots, -1 when none has one. */
  _roomiestPage() {
    const pages = this.pages;
    let best = -1;
    let most = 0;
    for (let p = 0; p < pages.length; p++) {
      const free = pages[p].capacity - pages[p].used;
      if (free > most) {
        most = free;
        best = p;
      }
    }
    return best;
  }

  /**
   * At the cap: the slot of the tile farthest from the view's centre that is out of view, not pinned and not used this
   * frame, taken from it (its word zeroed, its texels erased before this frame's stamps); 0 when there is none.
   */
  _recycleSlot() {
    const tilesX = this.tilesX;
    const size = this.tileSize;
    const view = this._view;
    const hasView = view[0] >= 0;
    const cx = this._viewCentre[0];
    const cy = this._viewCentre[1];
    const claimed = this._claimed;
    const pins = this._pins;
    const touch = this._touchFrame;
    const frame = this.frame;
    let best = -1;
    let bestD = -1;
    for (let k = 0; k < this._claimedCount; k++) {
      const t = claimed[k];
      if (pins[t] !== 0 || touch[t] === frame) continue;
      const tx = t % tilesX;
      const ty = (t - tx) / tilesX;
      if (hasView && tx >= view[0] && tx <= view[2] && ty >= view[1] && ty <= view[3]) continue;
      const dx = (tx + 0.5) * size - cx;
      const dy = (ty + 0.5) * size - cy;
      const d = dx * dx + dy * dy;
      if (d > bestD) {
        bestD = d;
        best = t;
      }
    }
    if (best < 0) return 0;
    const word = this.tileWord[best];
    this.tileWord[best] = 0;
    this._tableChanged(best);
    this._removeClaimed(best);
    const p = word >>> 16;
    this._erase(p, (word & 0xffff) - 1);
    this.mark(p);
    this._recycledThisFrame++;
    return word;
  }

  _removeClaimed(t) {
    const at = this._claimedAt[t];
    if (at < 0) return;
    const last = --this._claimedCount;
    const moved = this._claimed[last];
    this._claimed[at] = moved;
    this._claimedAt[moved] = at;
    this._claimedAt[t] = -1;
    this.tileCount = this._claimedCount;
  }

  /** An erase quad over slot `slot` of page p, drawn before its other draws this frame. */
  _erase(p, slot) {
    const page = this.pages[p];
    const side = page.slotsPerSide;
    const col = slot % side;
    if ((page.eraseCount + 1) * ERASE_FLOATS > page.eraseInstances.length) {
      const grown = new Float32Array(page.eraseInstances.length * 2);
      grown.set(page.eraseInstances);
      page.eraseInstances = grown;
      page.eraseBuffer.data = grown;
    }
    const at = page.eraseCount++ * ERASE_FLOATS;
    page.eraseInstances[at] = col * this.tilePx;
    page.eraseInstances[at + 1] = ((slot - col) / side) * this.tilePx;
  }

  _warnCap() {
    if (this._capWarned) return;
    this._capWarned = true;
    console.warn(
      `WeedJS: the floor's decals reached particle.decalsMaxMegabytes (${this.maxBytes / BYTES_PER_MB} MB) and every tile is in ` +
        'view or under a live particle call: stamps on new tiles are dropped'
    );
  }

  _tableChanged(t) {
    const row = (t / this.tilesX) | 0;
    if (row < this._dirtyRow0) this._dirtyRow0 = row;
    if (row > this._dirtyRow1) this._dirtyRow1 = row;
  }

  _inView(t) {
    const view = this._view;
    if (view[0] < 0) return false;
    const tx = t % this.tilesX;
    const ty = (t - tx) / this.tilesX;
    return tx >= view[0] && tx <= view[2] && ty >= view[1] && ty <= view[3];
  }

  // Pages.

  /** The next page's slots a side: the growth's, no more than the tiles still without one want, under the cap; 0: none. */
  _nextSide() {
    const count = this.pages.length;
    if (count >= PAGES_MAX) return 0;
    const remaining = this.totalTiles - this.slotsMade;
    if (remaining <= 0) return 0;
    let side = Math.min(this._maxSide, this._firstSide * 2 ** Math.min(count, 8));
    while (side > 1 && (side >> 1) * (side >> 1) >= remaining) side >>= 1;
    if (this.maxBytes > 0) {
      const slotBytes = this.tilePx * this.tilePx * 4;
      while (side >= 1 && this.bytesMade + side * side * slotBytes > this.maxBytes) side >>= 1;
    }
    return side;
  }

  /**
   * A new page (its render texture, its stampRoot with the erase draw, its tile draw in the decal container), told to
   * the listeners. `inFrame`: a claim needed it now (DECAL_PAGES_IN_FRAME). Returns its index, -1 at the cap.
   */
  _makePage(inFrame) {
    const side = this._nextSide();
    if (side < 1) return -1;
    const index = this.pages.length;
    const tilePx = this.tilePx;
    const sizePx = side * tilePx;
    const webgpu = !!this.worker._useWebGpu;
    const renderTexture = pageTexture(sizePx, `weed-decal-page-${index}`);
    renderTexture.source.autoGarbageCollect = false;
    const source = renderTexture.source;
    const uPage = new Float32Array([index, side, tilePx, sizePx]);
    // The tile draw: its tiles in view (at most every slot), an instance each.
    const tileInstances = new Float32Array(side * side * TILE_FLOATS);
    const tileBuffer = new Buffer({ data: tileInstances, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'weed-decal-page-tiles' });
    tileBuffer.autoGarbageCollect = false;
    const tiles = tileGeometry(this._quad, this._quadIndex, tileBuffer);
    const tileUniforms = new UniformGroup({
      uPage: { value: uPage, type: 'vec4<f32>' },
      uTileSize: { value: this.tileSize, type: 'f32' },
    });
    const tileShader = new Shader({
      ...this._tileProgram,
      resources: webgpu ? { uTiles: source, uTilesSampler: source.style, uniforms: tileUniforms } : { uTiles: source, uniforms: tileUniforms },
    });
    const tileMesh = new Mesh({ geometry: tiles, shader: tileShader, label: `weed-decal-page-${index}-tiles` });
    tileMesh.cullable = false;
    tileMesh.visible = false;
    // The erase draw: a quad a slot taken at the cap, first of the page's draws (zIndex: the landings' and the ring's
    // stamps' meshes come after it in whatever order they are added, theirs at 0 and 1).
    const eraseInstances = new Float32Array(ERASE_FLOATS * 4);
    const eraseBuffer = new Buffer({ data: eraseInstances, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'weed-decal-page-erase' });
    eraseBuffer.autoGarbageCollect = false;
    const erases = eraseGeometry(this._quad, this._quadIndex, eraseBuffer);
    const eraseShader = new Shader({
      ...this._eraseProgram,
      resources: { uniforms: new UniformGroup({ uPage: { value: uPage, type: 'vec4<f32>' } }) },
    });
    const eraseMesh = new Mesh({ geometry: erases, shader: eraseShader, label: `weed-decal-page-${index}-erase` });
    eraseMesh.blendMode = 'erase';
    eraseMesh.zIndex = -1;
    eraseMesh.cullable = false;
    eraseMesh.visible = false;
    const stampRoot = new Container({ label: `weed-decal-page-${index}-stamps` });
    stampRoot.sortableChildren = true;
    stampRoot.addChild(eraseMesh);
    const page = new DecalPage(index, side, tilePx, {
      uPage, renderTexture, stampRoot, tileInstances, tileBuffer, tileGeometry: tiles, tileShader, tileMesh,
      eraseInstances, eraseBuffer, eraseGeometry: erases, eraseShader, eraseMesh,
    });
    this.pages.push(page);
    const container = this.worker.decalTileContainer;
    if (container) container.addChild(tileMesh);
    this.slotsMade += page.capacity;
    this.freeSlots += page.capacity;
    this.bytesMade += page.bytes;
    this.pageCount = this.pages.length;
    this.megabytes = this.bytesMade / BYTES_PER_MB;
    if (inFrame) this._pagesMadeThisFrame++;
    for (let i = 0; i < this._listeners.length; i++) this._listeners[i](page);
    return index;
  }

  /**
   * E-660: WebGPU: the pipelines of the tile draw (into `canvas`, blended as `tileBlend`: its container's) and of the
   * erase (into a page), built ahead with the frame's others (pixiWorker _buildPipelinesAhead), not in the frame of the
   * first tile with a slot in view (the first decal) or of the first slot taken at the cap, which waited for their
   * compile. The pages come later: a one-texel page stands in for them, handed to `intoPages` for the other draws into
   * a page (decalStamps.js, gpuParticleLandings.js), and destroyed here with the geometries made for this. After create.
   * @param {(geometry: Geometry, program: GpuProgram, state: State, surface: object) => void} build asks for the pipeline
   *   of a draw into `surface`
   * @param {object} canvas
   * @param {string} tileBlend
   * @param {(page: RenderTexture) => void} intoPages
   */
  buildPipelinesAhead(build, canvas, tileBlend, intoPages) {
    if (!this.created || !this.worker._useWebGpu) return;
    const page = pageTexture(1, 'weed-decal-page-ahead');
    const tileBuffer = new Buffer({ data: new Float32Array(TILE_FLOATS), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'weed-decal-tiles-ahead' });
    const eraseBuffer = new Buffer({ data: new Float32Array(ERASE_FLOATS), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'weed-decal-erase-ahead' });
    const tiles = tileGeometry(this._quad, this._quadIndex, tileBuffer);
    const erases = eraseGeometry(this._quad, this._quadIndex, eraseBuffer);
    try {
      // As _makePage's meshes draw: Pixi's 2D state, the blend their container gives (the erase's own).
      const tileState = State.for2d();
      tileState.blendMode = tileBlend;
      build(tiles, this._tileProgram.gpuProgram, tileState, canvas);
      const eraseState = State.for2d();
      eraseState.blendMode = 'erase';
      build(erases, this._eraseProgram.gpuProgram, eraseState, page);
      intoPages(page);
    } finally {
      tiles.destroy();
      erases.destroy();
      tileBuffer.destroy();
      eraseBuffer.destroy();
      page.destroy(true);
    }
  }

  // The frame.

  /**
   * E-175: the tiles with a slot in the camera's view (with a rotation, its bounding box) are drawn, each page's as one
   * instanced mesh, made again when the range moves or a tile in it got its slot.
   */
  cull(zoom, cameraX, cameraY, rot) {
    if (!this.created) return;
    const tilesX = this.tilesX;
    const tilesY = this.tilesY;
    const size = this.tileSize;
    if (tilesX <= 0 || tilesY <= 0 || !(size > 0)) return;
    const z = zoom || 1;
    const box = this._viewBox;
    cameraViewBox(box, cameraX, cameraY, (this.worker.canvasWidth || 0) / z, (this.worker.canvasHeight || 0) / z, rot);
    this._viewCentre[0] = (box[0] + box[2]) * 0.5;
    this._viewCentre[1] = (box[1] + box[3]) * 0.5;
    const tx0 = Math.max(0, Math.min(tilesX - 1, Math.floor(box[0] / size)));
    const ty0 = Math.max(0, Math.min(tilesY - 1, Math.floor(box[1] / size)));
    const tx1 = Math.max(0, Math.min(tilesX - 1, Math.floor(box[2] / size)));
    const ty1 = Math.max(0, Math.min(tilesY - 1, Math.floor(box[3] / size)));
    const view = this._view;
    if (!this._instancesDirty && view[0] === tx0 && view[1] === ty0 && view[2] === tx1 && view[3] === ty1) return;
    view[0] = tx0;
    view[1] = ty0;
    view[2] = tx1;
    view[3] = ty1;
    this._buildInstances();
  }

  /** Each page's tile draw: its tiles with a slot in the view's range (x, y, slot), its mesh shown if it has any. */
  _buildInstances() {
    this._instancesDirty = false;
    const pages = this.pages;
    const view = this._view;
    const words = this.tileWord;
    const tilesX = this.tilesX;
    const size = this.tileSize;
    for (let p = 0; p < pages.length; p++) pages[p].tileCount = 0;
    let drawn = 0;
    if (view[0] >= 0) {
      for (let ty = view[1]; ty <= view[3]; ty++) {
        for (let tx = view[0]; tx <= view[2]; tx++) {
          const word = words[tx + ty * tilesX];
          if (word === 0) continue;
          const page = pages[word >>> 16];
          const at = page.tileCount++ * TILE_FLOATS;
          const out = page.tileInstances;
          out[at] = tx * size;
          out[at + 1] = ty * size;
          out[at + 2] = (word & 0xffff) - 1;
          drawn++;
        }
      }
    }
    for (let p = 0; p < pages.length; p++) {
      const page = pages[p];
      const count = page.tileCount;
      page.tileGeometry.instanceCount = count;
      page.tileMesh.visible = count > 0;
      if (count > 0) page.tileBuffer.update(count * TILE_FLOATS * 4);
    }
    this.tilesDrawn = drawn;
  }

  /**
   * After this frame's claims: the tile draw's instances when a tile in view got its slot (it is drawn this frame), and
   * the page table's changed rows (all of it the first time).
   */
  flush() {
    if (!this.created) return;
    if (this._instancesDirty && this._view[0] >= 0) this._buildInstances();
    this._sendTable();
  }

  _sendTable() {
    if (this._tableMade && this._dirtyRow1 < 0) return;
    const renderer = this.worker.pixiApp?.renderer;
    if (!renderer || this.tilesX < 1 || this.tilesY < 1) return;
    const allocate = !this._tableMade;
    const row0 = allocate ? 0 : this._dirtyRow0;
    const rows = allocate ? this.tilesY : this._dirtyRow1 - row0 + 1;
    const sent = this.worker._useWebGpu ? this._sendTableGpu(renderer, allocate, row0, rows) : this._sendTableGl(renderer, allocate, row0, rows);
    if (!sent) return;
    this._tableMade = true;
    this._dirtyRow0 = INT_MAX;
    this._dirtyRow1 = -1;
  }

  /** WebGL: the table's rows [row0, row0 + rows) into its R32UI texture, raw GL (Pixi only binds it). */
  _sendTableGl(renderer, allocate, row0, rows) {
    const gl = renderer.gl;
    const texSys = renderer.texture;
    if (!gl || !texSys) return false;
    const source = this.pageTableSource;
    texSys.bind(source, this._tableUnit);
    const glSource = texSys.getGlSource(source);
    // N-94: the active unit's binding goes back after, and the unpack state Pixi keeps a copy of.
    const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    const flipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
    gl.bindTexture(gl.TEXTURE_2D, glSource.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (allocate) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32UI, this.tilesX, this.tilesY, 0, gl.RED_INTEGER, gl.UNSIGNED_INT, this.tileWord, 0);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row0, this.tilesX, rows, gl.RED_INTEGER, gl.UNSIGNED_INT, this.tileWord, row0 * this.tilesX);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
    gl.bindTexture(gl.TEXTURE_2D, prev);
    return true;
  }

  /** WebGPU: the rows into an r32uint GPUTexture pinned to the table's source (made at the first send). */
  _sendTableGpu(renderer, allocate, row0, rows) {
    const device = renderer.gpu?.device;
    if (!device) return false;
    let texture = this._tableGpuTexture;
    if (allocate || texture === null) {
      if (texture !== null) texture.destroy();
      texture = device.createTexture({
        label: 'weed-decal-page-table',
        size: { width: this.tilesX, height: this.tilesY },
        format: 'r32uint',
        usage: GPU_TEXTURE_BINDING | GPU_TEXTURE_COPY_DST,
      });
      this._tableGpuTexture = texture;
      pinGpuTexture(renderer, this.pageTableSource, texture);
      row0 = 0;
      rows = this.tilesY;
    }
    device.queue.writeTexture(
      { texture, origin: { x: 0, y: row0 } },
      this.tileWord,
      { offset: row0 * this.tilesX * 4, bytesPerRow: this.tilesX * 4, rowsPerImage: rows },
      { width: this.tilesX, height: rows }
    );
    return true;
  }

  /**
   * Each marked page renders its stampRoot into itself, clear off (the first render of a page never written clears it):
   * the cap's erases, then the landings, then the ring's stamps. A page the GPU was away for stays marked, its erases
   * kept, for the next frame.
   */
  renderStamps() {
    const n = this._markedCount;
    if (n === 0) return;
    const marked = this._marked;
    const opts = this._renderOpts;
    let k = 0;
    for (; k < n; k++) {
      const page = this.pages[marked[k]];
      const erase = page.eraseCount;
      if (erase > 0) {
        page.eraseBuffer.update(erase * ERASE_FLOATS * 4);
        page.eraseGeometry.instanceCount = erase;
        page.eraseMesh.visible = true;
      }
      opts.container = page.stampRoot;
      opts.target = page.renderTexture;
      // Pixi's render keeps the container's transform in the options: each page's own (identity) is taken again.
      opts.transform = null;
      opts.clear = !page.cleared;
      const drawn = this.worker._submitRender(opts);
      if (erase > 0) page.eraseMesh.visible = false;
      if (!drawn) break;
      page.marked = false;
      page.cleared = true;
      page.eraseCount = 0;
      page.eraseGeometry.instanceCount = 0;
      this._pagesStampedThisFrame++;
    }
    opts.container = null;
    opts.target = null;
    opts.transform = null;
    // The GPU away: the rest wait for the next frame.
    for (let j = k; j < n; j++) marked[j - k] = marked[j];
    this._markedCount = n - k;
  }

  /** After the present: the margin's page, and the frame's counts to the stats. */
  afterPresent() {
    if (!this.created) return;
    this._noteFrameTiles(this._tilesThisFrame);
    if (this.freeSlots < Math.max(MARGIN_MIN, this._recentMostTiles())) this._makePage(false);
    this.pagesStamped = this._pagesStampedThisFrame;
    this.pagesMadeInFrame = this._pagesMadeThisFrame;
    this.tilesRecycled = this._recycledThisFrame;
    this._tilesThisFrame = 0;
    this._pagesStampedThisFrame = 0;
    this._pagesMadeThisFrame = 0;
    this._recycledThisFrame = 0;
    this.frame = (this.frame + 1) >>> 0 || 1;
    if (++this._bucketFrame === MARGIN_BUCKET_FRAMES) {
      this._bucketFrame = 0;
      this._bucket++;
    }
  }

  /** The margin's buckets: this frame's new tiles into its bucket's. */
  _noteFrameTiles(tiles) {
    const bucket = this._bucket;
    const b = bucket % MARGIN_BUCKETS;
    if (this._bucketId[b] !== bucket) {
      this._bucketId[b] = bucket;
      this._bucketMost[b] = 0;
    }
    if (tiles > this._bucketMost[b]) this._bucketMost[b] = tiles;
  }

  /** The most tiles one frame took in the window (this bucket and the MARGIN_SPAN before it). */
  _recentMostTiles() {
    const bucket = this._bucket;
    let most = 0;
    for (let b = 0; b < MARGIN_BUCKETS; b++) {
      if (bucket - this._bucketId[b] <= MARGIN_SPAN && this._bucketMost[b] > most) most = this._bucketMost[b];
    }
    return most;
  }

  /** Once a frame: the readbacks whose GPU work has finished are taken (WebGL; WebGPU's map on their own). */
  poll() {
    if (this._reads.length === 0) return;
    const gl = this.worker._useWebGpu ? null : this.worker.pixiApp?.renderer?.gl;
    if (!gl) return;
    for (let i = this._reads.length - 1; i >= 0; i--) {
      const job = this._reads[i];
      if (job.sync === null || gl.getSyncParameter(job.sync, gl.SYNC_STATUS) !== gl.SIGNALED) continue;
      this._reads.splice(i, 1);
      this._takeGl(gl, job);
    }
  }

  // Saves and loads.

  /**
   * The tiles with stains, read back from the pages without a stall, at any time (frames running or not): tile numbers
   * ascending, and their premultiplied RGBA8 texels (tilePx² × 4 bytes each) back to back in that order. A tile whose
   * every alpha is 0 is left out.
   * @returns {Promise<{ indices: Uint32Array, bytes: Uint8Array }>}
   */
  readTiles() {
    const renderer = this.created ? this.worker.pixiApp?.renderer : null;
    if (!renderer) return Promise.resolve({ indices: new Uint32Array(0), bytes: new Uint8Array(0) });
    const job = new DecalReadback(this.tileWord.slice(), this.pages.length);
    try {
      if (this.worker._useWebGpu) this._readGpu(renderer, job);
      else this._readGl(renderer, job);
    } catch (err) {
      this._dropRead(job);
      job.reject(err);
    }
    return job.promise;
  }

  /** The rows of a page that hold its used slots. */
  _usedRows(page) {
    if (page.used === 0) return 0;
    return Math.ceil(page.used / page.slotsPerSide) * this.tilePx;
  }

  /** WebGL: each page's used rows into a pixel-pack buffer of its own, then a fence (poll and the timer take them). */
  _readGl(renderer, job) {
    const gl = renderer.gl;
    const texSys = renderer.texture;
    if (this._readFramebuffer === null) this._readFramebuffer = gl.createFramebuffer();
    const prevRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    const prevPack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._readFramebuffer);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
    for (let p = 0; p < this.pages.length; p++) {
      const page = this.pages[p];
      const rows = this._usedRows(page);
      if (rows === 0) continue;
      const glTexture = texSys.getGlSource(page.renderTexture.source).texture;
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, glTexture, 0);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, page.sizePx * rows * 4, gl.STREAM_READ);
      gl.readPixels(0, 0, page.sizePx, rows, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      job.buffers[p] = buffer;
      job.rows[p] = rows;
      job.stride[p] = page.sizePx * 4;
      job.left++;
    }
    // The page lets go of the read framebuffer, which keeps no texture between reads.
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPack);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevRead);
    if (job.left === 0) {
      this._finishRead(job);
      return;
    }
    job.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    this._reads.push(job);
    this._pollReadsSoon();
  }

  /** The fences looked at on a timer of their own until every read is taken (no frame may come: a paused save). */
  _pollReadsSoon() {
    if (this._readPollPending) return;
    this._readPollPending = true;
    setTimeout(() => {
      this._readPollPending = false;
      if (!this.created) return;
      this.poll();
      if (this._reads.length > 0) this._pollReadsSoon();
    }, READ_POLL_MS);
  }

  /** WebGL: a finished read's buffers into its pages' bytes, then the tiles cut. */
  _takeGl(gl, job) {
    gl.deleteSync(job.sync);
    job.sync = null;
    const prevPack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    for (let p = 0; p < job.buffers.length; p++) {
      const buffer = job.buffers[p];
      if (buffer === null) continue;
      const data = new Uint8Array(job.stride[p] * job.rows[p]);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
      gl.deleteBuffer(buffer);
      job.buffers[p] = null;
      job.pageData[p] = data;
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPack);
    this._finishRead(job);
  }

  /** WebGPU: each page's used rows copied to a mappable buffer (its own encoder, submitted now), mapped when done. */
  _readGpu(renderer, job) {
    const device = renderer.gpu?.device;
    if (!device) {
      this._finishRead(job);
      return;
    }
    const encoder = device.createCommandEncoder({ label: 'weed-decal-readback' });
    for (let p = 0; p < this.pages.length; p++) {
      const page = this.pages[p];
      const rows = this._usedRows(page);
      if (rows === 0) continue;
      const bytesPerRow = Math.ceil((page.sizePx * 4) / 256) * 256;
      const buffer = device.createBuffer({ label: 'weed-decal-readback', size: bytesPerRow * rows, usage: GPU_BUFFER_MAP_READ | GPU_BUFFER_COPY_DST });
      encoder.copyTextureToBuffer(
        { texture: renderer.texture.getGpuSource(page.renderTexture.source) },
        { buffer, bytesPerRow, rowsPerImage: rows },
        { width: page.sizePx, height: rows }
      );
      job.buffers[p] = buffer;
      job.rows[p] = rows;
      job.stride[p] = bytesPerRow;
      job.left++;
    }
    if (job.left === 0) {
      this._finishRead(job);
      return;
    }
    // Its own submit, frames or not (E-464b: with a frame open, the frame's commands are submitted first).
    device.queue.submit([encoder.finish()]);
    this._reads.push(job);
    for (let p = 0; p < job.buffers.length; p++) {
      const buffer = job.buffers[p];
      if (buffer === null) continue;
      buffer.mapAsync(GPU_MAP_READ).then(
        () => {
          if (job.done) return;
          job.pageData[p] = new Uint8Array(buffer.getMappedRange()).slice(0, job.stride[p] * job.rows[p]);
          buffer.unmap();
          buffer.destroy();
          job.buffers[p] = null;
          if (--job.left === 0) {
            const at = this._reads.indexOf(job);
            if (at >= 0) this._reads.splice(at, 1);
            this._finishRead(job);
          }
        },
        (err) => {
          if (job.done) return;
          this._dropRead(job);
          job.done = true;
          job.reject(err);
        }
      );
    }
  }

  /** The read's tiles cut from its pages' rows: those with an alpha above 0, ascending, then the promise kept. */
  _finishRead(job) {
    if (job.done) return;
    job.done = true;
    const words = job.words;
    const tilePx = this.tilePx;
    const tileBytes = tilePx * tilePx * 4;
    const rowBytes = tilePx * 4;
    let withSlot = 0;
    for (let t = 0; t < words.length; t++) if (words[t] !== 0) withSlot++;
    const indices = new Uint32Array(withSlot);
    const out = new Uint8Array(withSlot * tileBytes);
    let n = 0;
    for (let t = 0; t < words.length; t++) {
      const word = words[t];
      if (word === 0) continue;
      const p = word >>> 16;
      const data = job.pageData[p];
      if (data === null || data === undefined) continue;
      const page = this.pages[p];
      const side = page ? page.slotsPerSide : 1;
      const slot = (word & 0xffff) - 1;
      const col = slot % side;
      const x0 = col * rowBytes;
      const y0 = ((slot - col) / side) * tilePx;
      const stride = job.stride[p];
      if (y0 + tilePx > job.rows[p]) continue;
      let stained = false;
      for (let r = 0; r < tilePx && !stained; r++) {
        const base = (y0 + r) * stride + x0;
        for (let i = base + 3; i < base + rowBytes; i += 4) {
          if (data[i] !== 0) {
            stained = true;
            break;
          }
        }
      }
      if (!stained) continue;
      const to = n * tileBytes;
      for (let r = 0; r < tilePx; r++) {
        const base = (y0 + r) * stride + x0;
        out.set(data.subarray(base, base + rowBytes), to + r * rowBytes);
      }
      indices[n++] = t;
    }
    job.resolve({
      indices: n === withSlot ? indices : indices.slice(0, n),
      bytes: n === withSlot ? out : out.slice(0, n * tileBytes),
    });
  }

  /** A read's GPU objects let go (a failure, or the pages released). */
  _dropRead(job) {
    const at = this._reads.indexOf(job);
    if (at >= 0) this._reads.splice(at, 1);
    const renderer = this.worker.pixiApp?.renderer;
    const gl = this.worker._useWebGpu ? null : renderer?.gl;
    for (let p = 0; p < job.buffers.length; p++) {
      const buffer = job.buffers[p];
      if (buffer === null) continue;
      job.buffers[p] = null;
      if (gl) gl.deleteBuffer(buffer);
      else if (typeof buffer.destroy === 'function') buffer.destroy();
    }
    if (job.sync !== null && gl) gl.deleteSync(job.sync);
    job.sync = null;
  }

  /**
   * A load's tiles (tile numbers, and their premultiplied RGBA8 texels back to back) into slots given them now, pages made
   * as needed, uploaded at once; any time, before the first frame too. The tile draw shows them on the next frame.
   * @param {ArrayLike<number>} indices
   * @param {Uint8Array|ArrayBuffer} bytes
   * @returns {number} the tiles restored (fewer at the cap)
   */
  writeTiles(indices, bytes) {
    if (!this.created) return 0;
    const tilePx = this.tilePx;
    const tileBytes = tilePx * tilePx * 4;
    const data = ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
    const n = Math.min(indices.length, Math.floor(data.byteLength / tileBytes));
    const renderer = this.worker.pixiApp?.renderer;
    let restored = 0;
    let hint = -1;
    for (let k = 0; k < n; k++) {
      const word = this.claimTile(indices[k], hint);
      if (word === 0) continue;
      const p = word >>> 16;
      hint = p;
      const page = this.pages[p];
      const slot = (word & 0xffff) - 1;
      const col = slot % page.slotsPerSide;
      const x = col * tilePx;
      const y = ((slot - col) / page.slotsPerSide) * tilePx;
      const texels = data.subarray(k * tileBytes, (k + 1) * tileBytes);
      if (!renderer || !this._uploadTile(renderer, page, x, y, texels)) continue;
      page.cleared = true;
      restored++;
    }
    this._instancesDirty = true;
    return restored;
  }

  /** One tile's texels into the page at (x, y): texSubImage2D, or writeTexture on WebGPU. */
  _uploadTile(renderer, page, x, y, texels) {
    const tilePx = this.tilePx;
    const source = page.renderTexture.source;
    if (this.worker._useWebGpu) {
      const device = renderer.gpu?.device;
      if (!device) return false;
      device.queue.writeTexture(
        { texture: renderer.texture.getGpuSource(source), origin: { x, y } },
        texels,
        { bytesPerRow: tilePx * 4, rowsPerImage: tilePx },
        { width: tilePx, height: tilePx }
      );
      return true;
    }
    const gl = renderer.gl;
    const texSys = renderer.texture;
    if (!gl || !texSys) return false;
    texSys.bind(source, 0);
    const glSource = texSys.getGlSource(source);
    const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    const flipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
    gl.bindTexture(gl.TEXTURE_2D, glSource.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, tilePx, tilePx, gl.RGBA, gl.UNSIGNED_BYTE, texels);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
    gl.bindTexture(gl.TEXTURE_2D, prev);
    return true;
  }

  // Release.

  /**
   * Every page (its render texture, draws and buffers), the table and its GPU texture, the readbacks waiting (their
   * promises rejected): the scene's end. Safe without create; a create after it starts again from no page.
   */
  destroy() {
    this.created = false;
    this._listeners.length = 0;
    const container = this.worker.decalTileContainer;
    for (let p = 0; p < this.pages.length; p++) {
      const page = this.pages[p];
      if (container) container.removeChild(page.tileMesh);
      page.tileMesh.destroy();
      page.tileShader.destroy();
      page.tileGeometry.destroy();
      page.tileBuffer.destroy();
      page.eraseMesh.destroy();
      page.eraseShader.destroy();
      page.eraseGeometry.destroy();
      page.eraseBuffer.destroy();
      page.stampRoot.removeChildren();
      page.stampRoot.destroy();
      // N-475: the bind groups holding the page let go of it before it goes.
      if (typeof this.worker._releaseTextureBindGroups === 'function') this.worker._releaseTextureBindGroups(page.renderTexture);
      page.renderTexture.destroy(true);
    }
    this.pages.length = 0;
    for (let i = this._reads.length - 1; i >= 0; i--) {
      const job = this._reads[i];
      this._dropRead(job);
      job.done = true;
      job.reject(new Error('WeedJS: the decal pages were released before their readback finished'));
    }
    this._reads.length = 0;
    const gl = this.worker._useWebGpu ? null : this.worker.pixiApp?.renderer?.gl;
    if (this._readFramebuffer !== null && gl) gl.deleteFramebuffer(this._readFramebuffer);
    this._readFramebuffer = null;
    if (this._tableGpuTexture !== null) this._tableGpuTexture.destroy();
    this._tableGpuTexture = null;
    if (this.pageTableSource !== null) this.pageTableSource.destroy();
    this.pageTableSource = null;
    this._tableMade = false;
    if (this._quad !== null) this._quad.destroy();
    if (this._quadIndex !== null) this._quadIndex.destroy();
    this._quad = null;
    this._quadIndex = null;
    this._tileProgram = null;
    this._eraseProgram = null;
    this.tileWord = new Uint32Array(0);
    this._pins = new Uint16Array(0);
    this._touchFrame = new Uint32Array(0);
    this._claimed = new Int32Array(0);
    this._claimedAt = new Int32Array(0);
    this._claimedCount = 0;
    this._markedCount = 0;
    this._view.fill(-1);
    this._dirtyRow0 = INT_MAX;
    this._dirtyRow1 = -1;
    this.slotsMade = 0;
    this.bytesMade = 0;
    this.freeSlots = 0;
    this.pageCount = 0;
    this.tileCount = 0;
    this.tilesDrawn = 0;
    this.megabytes = 0;
  }
}
