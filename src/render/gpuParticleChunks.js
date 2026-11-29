// Drawing the y-sort painter's proxies (gpuParticleProxies.js): the entities batch in chunks, with GPU particle
// groups and look-layer regions in the gaps, as children of the entities root (so the camera, the entities layer's
// alpha and the lighting above it apply to them as they do to sprites).
//
// A chunk is the entities batch's own buffers drawn from an instance (instanceRangeDraw.js): nothing is copied or
// uploaded again. Proxies with no sprite between them share one gap; past `maxSplits` gaps, the closest gaps merge
// (a group then draws a few sprites early or late). Without proxies the root holds the batch's mesh, as before.

import { Buffer, BufferUsage, Geometry, GlProgram, GpuProgram, Mesh, Shader, State, UniformGroup } from '../vendor/pixi.min.js';
import { gpuStageF, gpuStageVF, pixiGroupsGpuLayout, pixiGroupsLayout } from './webgpu/pixiMeshWgsl.js';
import { RENDERER_DEFAULTS } from '../util/configDefaults.js';
import { PROXY, PROXY_ENTRY_WORDS } from './gpuParticleProxies.js';

/** Default most gaps per frame in the entities batch (renderer.maxPainterSplits). */
export const DEFAULT_MAX_PAINTER_SPLITS = RENDERER_DEFAULTS.maxPainterSplits;

/**
 * A geometry over `base`'s buffers (same attributes, same index buffer), for drawing a range of its instances.
 * @param {Geometry} base
 */
export function rangeGeometryOf(base) {
  const attributes = {};
  for (const name in base.attributes) {
    const a = base.attributes[name];
    attributes[name] = { buffer: a.buffer, format: a.format, stride: a.stride, offset: a.offset, instance: a.instance };
  }
  const geometry = new Geometry({ attributes, indexBuffer: base.indexBuffer, topology: base.topology });
  geometry.instanceCount = 0;
  geometry.weedFirstInstance = 0;
  return geometry;
}

/**
 * Gap of each entry: entries come in key order, so their instance indices do not decrease. Equal indices share a
 * gap; past `maxSplits` distinct gaps, the two closest neighbours merge (the later one takes the earlier's index)
 * until they fit. Writes the gap index each entry draws at into `at`, returns the gap count.
 * @param {Int32Array} ints the entries
 * @param {number} count entries
 * @param {number} maxSplits
 * @param {Int32Array} at out: per entry, its instance index after merging
 * @param {number} instanceCount clamp
 */
export function assignGaps(ints, count, maxSplits, at, instanceCount) {
  let gaps = 0;
  let last = -1;
  for (let e = 0; e < count; e++) {
    let k = ints[e * PROXY_ENTRY_WORDS + PROXY.INDEX];
    if (k > instanceCount) k = instanceCount;
    if (k < 0) k = 0;
    if (k < last) k = last; // never draw before an earlier entry
    at[e] = k;
    if (k !== last) gaps++;
    last = k;
  }
  const max = Math.max(1, maxSplits | 0);
  while (gaps > max) {
    // the closest pair of neighbouring gaps
    let best = -1;
    let bestDiff = Infinity;
    let prev = -1;
    for (let e = 0; e < count; e++) {
      if (e > 0 && at[e] !== at[e - 1]) {
        const diff = at[e] - prev;
        if (diff < bestDiff) {
          bestDiff = diff;
          best = e;
        }
      }
      prev = at[e];
    }
    if (best < 0) break;
    const from = at[best];
    const to = at[best - 1];
    for (let e = best; e < count && at[e] === from; e++) at[e] = to;
    gaps--;
  }
  return gaps;
}

/** WebGPU program of a region quad. */
function regionGpuProgram(source, name) {
  const vf = gpuStageVF();
  const f = gpuStageF();
  return GpuProgram.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: 'mainFrag' },
    layout: pixiGroupsLayout({ uTexture: 0, uSampler: 1, uniforms: 2 }),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: f, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
        { binding: 1, visibility: f, sampler: { type: 'filtering' } },
        { binding: 2, visibility: vf, buffer: { type: 'uniform' } },
      ],
    ],
  });
}

/**
 * Quads for one look layer's regions: world-space rectangles sampling the layer's finished look target where the
 * camera puts them on screen. The camera's world-to-UV map is a uniform of the layer (setView), so a quad's vertices
 * go up only when its rectangle changes.
 */
export class RegionQuads {
  /**
   * @param {object} opts
   * @param {boolean} opts.useWebGpu
   * @param {object} opts.shaders the Pixi worker's engine shaders (gpuRegion / gpuRegionVert, gpuRegionFrag)
   * @param {object} opts.texture the layer's look output (RenderTexture)
   * @param {string} opts.blendMode the layer's blendMode, as its full-screen composite draws
   * @param {string} [opts.label]
   */
  constructor(opts) {
    this.label = opts.label || 'gpu-regions';
    const source = opts.texture.source;
    /** The texture source the quads sample (the layer's look output). */
    this.source = source;
    // u = dot(uvX.xyz, (x, y, 1)), v = dot(uvY.xyz, (x, y, 1)). Static: it syncs once after an update, not at every
    // quad's draw, and the first update makes its buffer before the first draw binds it.
    this.uvX = new Float32Array(4);
    this.uvY = new Float32Array(4);
    this.view = new UniformGroup(
      { uUvX: { value: this.uvX, type: 'vec4<f32>' }, uUvY: { value: this.uvY, type: 'vec4<f32>' } },
      { isStatic: true }
    );
    this.view.update();
    const resources = { uTexture: source, uSampler: source.style, uniforms: this.view };
    if (opts.useWebGpu) {
      this.shader = new Shader({ gpuProgram: regionGpuProgram(opts.shaders.gpuRegion, this.label), resources });
    } else {
      const glProgram = GlProgram.from({ vertex: opts.shaders.gpuRegionVert, fragment: opts.shaders.gpuRegionFrag, name: this.label });
      this.shader = new Shader({ glProgram, resources });
    }
    this.state = new State();
    this.state.blend = true;
    this.state.blendMode = opts.blendMode || 'normal';
    this.state.depthTest = false;
    // DX-DEPTH: no depth either: on WebGPU Pixi writes depth whenever depthMask is on, test or not, and a region drawn
    // between entity chunks would hide the entities drawn after it under pixel depth.
    this.state.depthMask = false;
    this.state.culling = false;
    this.blendMode = this.state.blendMode;
    this.index = new Buffer({ data: new Uint32Array([0, 1, 2, 0, 2, 3]), usage: BufferUsage.INDEX });
    this.pool = [];
    this.used = 0;
    /** The layer's alpha for this frame's quads; the Pixi worker sets it each frame. */
    this.alpha = NaN;
  }

  /** The blend the quads draw with: the one the layer's full-screen composite uses. */
  setBlendMode(blendMode) {
    this.blendMode = blendMode || 'normal';
    this.state.blendMode = this.blendMode;
    for (let i = 0; i < this.pool.length; i++) this.pool[i].mesh.blendMode = this.blendMode;
  }

  /** The layer's look target was recreated (a resize). */
  setTexture(texture) {
    const source = texture.source;
    this.source = source;
    this.shader.resources.uTexture = source;
    this.shader.resources.uSampler = source.style;
  }

  beginFrame() {
    this.used = 0;
  }

  /**
   * The camera this frame, for every quad of the layer: `m` maps world to screen px (a, b, c, d, tx, ty), and the
   * UV is screen px / canvas. The uniforms go up when they changed.
   */
  setView(m, canvasW, canvasH) {
    const x = this.uvX;
    const y = this.uvY;
    const x0 = x[0];
    const x1 = x[1];
    const x2 = x[2];
    const y0 = y[0];
    const y1 = y[1];
    const y2 = y[2];
    x[0] = m.a / canvasW;
    x[1] = m.c / canvasW;
    x[2] = m.tx / canvasW;
    y[0] = m.b / canvasH;
    y[1] = m.d / canvasH;
    y[2] = m.ty / canvasH;
    if (x[0] !== x0 || x[1] !== x1 || x[2] !== x2 || y[0] !== y0 || y[1] !== y1 || y[2] !== y2) this.view.update();
  }

  /**
   * A quad over the world rect of the entry at `floats[at…]` (PROXY.MIN_X_F … MAX_Y_F), with the layer's `alpha`.
   * The rect is read here, not passed: a double argument to a call TurboFan does not inline is boxed.
   * @param {Float32Array} floats a proxy half's floats
   * @param {number} at the entry's first word
   */
  quad(floats, at) {
    const minX = floats[at + PROXY.MIN_X_F];
    const minY = floats[at + PROXY.MIN_Y_F];
    const maxX = floats[at + PROXY.MAX_X_F];
    const maxY = floats[at + PROXY.MAX_Y_F];
    let q = this.pool[this.used];
    if (q === undefined) {
      const positions = new Buffer({ data: new Float32Array(8), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST });
      const geometry = new Geometry({
        attributes: { aPosition: { buffer: positions, format: 'float32x2', stride: 8, offset: 0 } },
        indexBuffer: this.index,
      });
      const mesh = new Mesh({ geometry, shader: this.shader, state: this.state });
      mesh.cullable = false;
      mesh.blendMode = this.blendMode;
      q = { mesh, positions };
      this.pool.push(q);
    }
    this.used++;
    const p = q.positions.data;
    if (p[0] !== minX || p[1] !== minY || p[2] !== maxX || p[5] !== maxY) {
      p[0] = minX; p[1] = minY; p[2] = maxX; p[3] = minY; p[4] = maxX; p[5] = maxY; p[6] = minX; p[7] = maxY;
      q.positions.update();
    }
    q.mesh.alpha = this.alpha;
    return q.mesh;
  }

  destroy() {
    for (const q of this.pool) {
      q.mesh.geometry.destroy();
      q.mesh.destroy();
      q.positions.destroy();
    }
    this.pool.length = 0;
    this.index.destroy();
  }
}

/** The entities batch in chunks with proxies between them, under the entities root. */
export class EntityChunks {
  /**
   * @param {object} opts
   * @param {object} opts.batch the entities InstancedSpriteBatch
   * @param {object} opts.root its container (the entities root)
   * @param {number} [opts.maxSplits]
   */
  constructor(opts) {
    this.batch = opts.batch;
    this.root = opts.root;
    this.maxSplits = opts.maxSplits | 0 || DEFAULT_MAX_PAINTER_SPLITS;
    // The batch draws from its two ring geometries in turn (one per upload), and with indexed frames (E-162) from two
    // more, so chunk j is a mesh over each base it has drawn from, with that frame's program. They all stay children,
    // in base order: the idle ones have alpha 0, which Pixi's mesh pipe skips when it draws. Hiding them (visible) or
    // putting one in another's place would rebuild the stage's instructions every frame.
    this.bases = [null, null, null, null];
    this.chunks = [[], [], [], []];
    // DX-DEPTH (F5 v2): with pixel depth the batch draws an edge pass after its opaque one (its edgeMesh): chunk j's edge
    // twin, over the chunk's own range geometry with the batch's edge program for that base, drawn right after it.
    this.edges = [[], [], [], []];
    // N-463: with faces and some frame with heights the batch's opaque pass is two programs over the same instances
    // (E-378, E-500): its own keeps the frames with heights, its vertex-depth twin (vdepthMesh, drawn right before it) the
    // others. Chunk j's vertex-depth twin, over the chunk's own range geometry, drawn right before it; idle (alpha 0) on
    // the frames the batch has no such twin.
    this.vdepths = [[], [], [], []];
    // The frame's draw order, [0, count). The array keeps its length (resetting it would free its storage and
    // every frame would grow it again).
    this.children = [];
    this.count = 0;
    this.at = new Int32Array(64);
    this.gaps = 0;
    this.active = false;
  }

  /** Which of the batch's geometries `base` is, in the order they first show up. */
  _baseSlot(base) {
    const bases = this.bases;
    for (let s = 0; s < bases.length; s++) {
      if (bases[s] === base) return s;
      if (bases[s] === null) {
        bases[s] = base;
        return s;
      }
    }
    throw new Error('EntityChunks: the entities batch drew from a fifth geometry');
  }

  _chunk(slot, j) {
    const list = this.chunks[slot];
    let mesh = list[j];
    if (mesh === undefined) {
      const batchMesh = this.batch.mesh;
      mesh = new Mesh({ geometry: rangeGeometryOf(this.bases[slot]), shader: batchMesh.shader, state: batchMesh.state });
      mesh.cullable = false;
      mesh.label = `entities-chunk-${j}-${slot}`;
      list[j] = mesh;
    }
    return mesh;
  }

  /** DX-DEPTH (F5 v2): chunk j's edge twin over base `slot` (made on first use), or null without the batch's edge pass. */
  _edgeChunk(slot, j) {
    const batch = this.batch;
    if (batch.edgeMesh === null || batch.edgeMesh === undefined) return null;
    const list = this.edges[slot];
    let mesh = list[j];
    if (mesh === undefined) {
      const chunk = this.chunks[slot][j];
      const shader = batch.edgeShaderFor(chunk.shader);
      if (shader === null) return null;
      mesh = new Mesh({ geometry: chunk.geometry, shader, state: batch.edgeMesh.state, label: `entities-chunk-edge-${j}-${slot}` });
      mesh.cullable = false;
      list[j] = mesh;
    }
    return mesh;
  }

  /**
   * N-463: chunk j's vertex-depth twin over base `slot` (made on first use, over the chunk's range geometry), or none
   * while the batch's program has no such twin (no faces, or no frame with heights: E-500).
   */
  _vdepthChunk(slot, j) {
    const batch = this.batch;
    const own = batch.vdepthMesh;
    if (own === null || own === undefined) return;
    const list = this.vdepths[slot];
    if (list[j] !== undefined) return;
    const shader = batch.vdepthShaderFor(batch.mesh.shader);
    if (shader === null) return;
    const chunk = this.chunks[slot][j];
    const mesh = new Mesh({ geometry: chunk.geometry, shader, state: own.state, label: `entities-chunk-vdepth-${j}-${slot}` });
    mesh.cullable = false;
    list[j] = mesh;
  }

  /**
   * Chunk j draws instances [first, first + count) with the mesh over the live geometry; its twins over the other
   * bases, those made yet, stay next to it, idle. Writes them at order[n…] in base order, returns the next free index.
   * DX-DEPTH (F5 v2): each one's edge twin right after it, as idle as it. N-463: its vertex-depth twin right before it.
   * The live ones draw with the batch's programs of this frame (setDepthFaces, setHeightFrames and enablePixelDepth make
   * them again; an idle one takes them when its base is live again).
   */
  _pushChunk(order, n, live, j, first, count) {
    const batch = this.batch;
    const m = this._chunk(live, j);
    m.geometry.weedFirstInstance = first;
    m.geometry.instanceCount = count;
    m.alpha = 1;
    const shader = batch.mesh.shader;
    if (m.shader !== shader) m.shader = shader;
    this._edgeChunk(live, j);
    this._vdepthChunk(live, j);
    const chunks = this.chunks;
    const edges = this.edges;
    const vdepths = this.vdepths;
    const edgeShader = edges[live][j] !== undefined ? batch.edgeShaderFor(shader) : null;
    const vdepthShader = vdepths[live][j] !== undefined ? batch.vdepthShaderFor(shader) : null;
    // In index order: a write past the end would leave a hole, and the array would stay holey.
    for (let s = 0; s < chunks.length; s++) {
      const twin = chunks[s][j];
      if (twin === undefined) continue;
      const vdepth = vdepths[s][j];
      if (vdepth !== undefined) {
        if (s === live && vdepthShader !== null) {
          if (vdepth.shader !== vdepthShader) vdepth.shader = vdepthShader;
          vdepth.alpha = 1;
        } else {
          vdepth.alpha = 0;
        }
        order[n++] = vdepth;
      }
      if (s !== live) twin.alpha = 0;
      order[n++] = twin;
      const edge = edges[s][j];
      if (edge !== undefined) {
        if (s === live && edgeShader !== null) {
          if (edge.shader !== edgeShader) edge.shader = edgeShader;
          edge.alpha = 1;
        } else {
          edge.alpha = 0;
        }
        order[n++] = edge;
      }
    }
    return n;
  }

  /**
   * Arrange the entities root for this frame.
   * @param {{ ints: Int32Array }} half the frame's entries
   * @param {number} count entries
   * @param {number} instanceCount instances the batch committed
   * @param {(entryWord: number, out: object[], n: number) => number} drawEntry writes the meshes of one entry at
   *   out[n…] and returns the next free index
   */
  apply(half, count, instanceCount, drawEntry) {
    if (count <= 0) {
      this.clear();
      return;
    }
    if (this.at.length < count) this.at = new Int32Array(count * 2);
    const at = this.at;
    this.gaps = assignGaps(half.ints, count, this.maxSplits, at, instanceCount);
    const order = this.children;
    let n = 0;
    const live = this._baseSlot(this.batch.mesh.geometry);
    let from = 0;
    let chunk = 0;
    const visible = this.batch.mesh.visible && instanceCount > 0;
    for (let e = 0; e < count; e++) {
      const k = at[e];
      if (k > from && visible) n = this._pushChunk(order, n, live, chunk++, from, k - from);
      if (k > from) from = k;
      n = drawEntry(e * PROXY_ENTRY_WORDS, order, n);
    }
    if (from < instanceCount && visible) n = this._pushChunk(order, n, live, chunk++, from, instanceCount - from);
    this.count = n;
    this._show(order, n);
    this.active = true;
  }

  /**
   * Back to the batch's own mesh: the chunks and proxies are hidden, the batch draws itself. N-463: its pixel depth
   * meshes too (the edge pass, the vertex-depth twin), which the batch shows and hides itself (visible) as its programs
   * ask: the chunks only stop and start their rendering. The swaps of _show moved the three: they go back to their draw
   * order, the twin right before the batch's mesh and the edge pass right after it.
   */
  clear() {
    if (!this.active) return;
    const root = this.root;
    const kids = root.children;
    const own = this.batch.mesh;
    const ownEdge = this.batch.edgeMesh || null;
    const ownVdepth = this.batch.vdepthMesh || null;
    // N-299: the batch's stencil mark (markHost) stays drawn, wherever the swaps left it: it marks every instance once and
    // writes no colour, so its place among the draws does not matter.
    const ownMark = this.batch.markHost || null;
    for (let i = 0; i < kids.length; i++) {
      const m = kids[i];
      if (m !== own && m !== ownEdge && m !== ownVdepth && m !== ownMark && m.visible) m.visible = false;
    }
    if (own.parent === root) {
      if (ownVdepth !== null && ownVdepth.parent === root) {
        const at = root.getChildIndex(own);
        const v = root.getChildIndex(ownVdepth);
        if (v !== at - 1) root.setChildIndex(ownVdepth, v < at ? at - 1 : at);
      }
      if (ownEdge !== null && ownEdge.parent === root) {
        const at = root.getChildIndex(own);
        const e = root.getChildIndex(ownEdge);
        if (e !== at + 1) root.setChildIndex(ownEdge, e < at ? at : at + 1);
      }
    }
    own.renderable = true;
    if (ownEdge !== null) ownEdge.renderable = true;
    if (ownVdepth !== null) ownVdepth.renderable = true;
    this.count = 0;
    this.active = false;
  }

  /**
   * The root draws order[0, n) in that order, and nothing else. Every mesh it ever drew stays its child: a first
   * use appends it, swaps put it in place, and the ones not in this frame are hidden. Adding and removing children
   * each frame made garbage (removeChildren's array, Pixi's bookkeeping); a swap writes two slots. The batch's own
   * mesh stays a child too, not rendered while the chunks draw its instances, and so do its pixel depth meshes.
   */
  _show(order, n) {
    const root = this.root;
    const own = this.batch.mesh;
    const ownEdge = this.batch.edgeMesh || null;
    const ownVdepth = this.batch.vdepthMesh || null;
    // N-299: the stencil mark draws on over all the instances (clear's note).
    const ownMark = this.batch.markHost || null;
    if (own.renderable) own.renderable = false;
    if (ownEdge !== null && ownEdge.renderable) ownEdge.renderable = false;
    if (ownVdepth !== null && ownVdepth.renderable) ownVdepth.renderable = false;
    for (let i = 0; i < n; i++) {
      const m = order[i];
      if (m.parent !== root) root.addChild(m);
      if (!m.visible) m.visible = true;
    }
    const kids = root.children;
    for (let i = 0; i < n; i++) {
      if (kids[i] !== order[i]) root.swapChildren(kids[i], order[i]);
    }
    for (let i = n; i < kids.length; i++) {
      const m = kids[i];
      if (m !== own && m !== ownEdge && m !== ownVdepth && m !== ownMark && m.visible) m.visible = false;
    }
  }

  destroy() {
    // The edge and vertex-depth twins first: they share their chunk's geometry.
    for (const list of this.edges) {
      for (const m of list) m.destroy();
      list.length = 0;
    }
    for (const list of this.vdepths) {
      for (const m of list) m.destroy();
      list.length = 0;
    }
    for (const list of this.chunks) {
      for (const m of list) {
        m.geometry.destroy();
        m.destroy();
      }
      list.length = 0;
    }
    this.bases.fill(null);
  }
}
