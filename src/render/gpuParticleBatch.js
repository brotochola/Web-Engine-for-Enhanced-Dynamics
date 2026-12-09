// The renderer's side of a GPU particle layer (LAYER_KIND.GPU_PARTICLES): one instanced mesh per writer ring over
// the ring's records, which are uploaded once, when published. The vertex shader evaluates every particle from its
// record and age (src/shaders/gpuParticle.*), so a frame costs the CPU a few uniforms and a range per ring.
//
// Each frame, per ring: upload what was published since the last frame, straight from the ring in the shared memory
// (E-488: the ring has no copy of its own; a copy cost GPU Galaxy's Pixi 16 to 19 ms/s, and the upload is a copy
// already); a range that wraps the ring end goes up as its two pieces. On WebGPU a large range goes through a staging
// buffer mapped ahead (webgpu/ringStaging.js: writeBuffer costs Chrome's thread more than a copy does), anything else
// by Buffer.update (Pixi 8.23 sends each at the call, on both backends, #12316). Only the range's own records reach the
// GPU: the rest of the shared memory may be records a writer has not published yet. Then draw only the live window:
// from the first record of the oldest group that may still be alive to the last published one.
// A window that wraps the ring is two draws. Unborn and dead records inside it cost four vertex invocations each.
//
// WebGL reads the records from a texture instead (`recordTexture`, E-157): seven texels a record, fetched by
// gl_InstanceID from a first instance each mesh holds in a uniform. Seven instanced vec4 attributes cost ANGLE's D3D11
// about 51 ms a frame for a million records, the texture 6 (tests/bench/webglParticleUploadKernel.mjs). A range goes
// up as its own texels (texRecordRangeGl). E-565: those 51 ms were a DYNAMIC buffer streamed at every draw; a STATIC
// one is copied whole each frame it takes records, 21 ms (GTX 1650) and 18 (Radeon iGPU) against the texture's 7 and
// 12 with 3 500 records a frame, so the texture stays, and the fallback's buffer is STATIC.
//
// WebGPU reads them from a read-only storage buffer by instance_index (gpuParticleStorageWgsl, E-570): from seven
// instance attributes the vertex stage of GPU Galaxy's draws was bound by their fetch on the GTX 1650 (zero-size quads,
// the vertex work alone: 2.69 ns a particle, 1.49 from storage, WebGL's texture 1.33). A layer whose rings pass the
// device's storage binding limit keeps the attributes.

import {
  Buffer,
  BufferUsage,
  Container,
  Geometry,
  GlProgram,
  GpuProgram,
  Mesh,
  Shader,
  State,
  UniformGroup,
} from '../vendor/pixi.min.js';
import { ATLAS_VIEW, whiteAtlasSource } from './atlasPages.js';

import { WEBGPU_DEFAULT_STORAGE_BINDING } from './rendererBackend.js';
import { gpuStageF, gpuStageVF, pixiGroupsGpuLayout, pixiGroupsLayout } from './webgpu/pixiMeshWgsl.js';
import { RingStaging, STAGE_BLOCK } from './webgpu/ringStaging.js';
import {
  GPU_GROUP,
  GPU_GROUP_WORDS,
  GPU_RECORD_BYTES,
  GPU_RECORD_FLOATS,
  GPU_RING,
} from '../util/gpuParticleLayout.js';

/** Instance attributes, one vec4 each, in record order (gpuParticleLayout GPU_REC). */
export const GPU_PARTICLE_ATTRIBUTES = Object.freeze(['aMove', 'aHeight', 'aTime', 'aScale', 'aColor', 'aSpin', 'aFrames']);

/** Animation indices per row of the anim-start lookup (uAnimStart): gpuParticle.wgsl reads 64 as a mask and a shift. */
export const GPU_ANIM_LUT_WIDTH = 64;

/**
 * Records a range needs for WebGPU's staging (ringStaging.js); a smaller one goes by Buffer.update. The staging copies
 * the whole blocks of STAGE_BLOCK records a range is on, so a range this long copies at most half as much again.
 */
export const GPU_STAGE_MIN_RECORDS = 4 * STAGE_BLOCK;

const QUAD = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
const QUAD_INDEX = new Uint32Array([0, 1, 2, 0, 2, 3]);

/** Records per row of a ring's record texture (WebGL): 512 records, 3584 texels. */
export const GPU_RECORD_TEX_ROW_SHIFT = 9;
const TEX_ROW = 1 << GPU_RECORD_TEX_ROW_SHIFT;
/** Texels per record in the record texture: the seven vec4 of GPU_PARTICLE_ATTRIBUTES. */
const TEXELS_PER_RECORD = 7;

/**
 * The record texture's size for a ring of `capacity` records (a power of two): rows of 512 records, or one row of
 * all of them for a smaller ring. Its texels are the record array as it is, four uint32 words each.
 * @param {number} capacity
 * @returns {{ width: number, height: number }}
 */
export function gpuRecordTextureSize(capacity) {
  const cap = capacity | 0;
  return { width: TEXELS_PER_RECORD * Math.min(cap, TEX_ROW), height: Math.max(1, cap >> GPU_RECORD_TEX_ROW_SHIFT) };
}

/**
 * Whether every ring of a layer fits a record texture of at most `maxSize` texels a side (the context's
 * MAX_TEXTURE_SIZE; WebGL2 promises only 2048, and a ring of 512 records or more is 3584 wide).
 * @param {{ capacity: number }[]} rings
 * @param {number} maxSize
 */
export function gpuRecordTexturesFit(rings, maxSize) {
  for (const ring of rings) {
    const size = gpuRecordTextureSize(ring.capacity);
    if (!(size.width <= maxSize && size.height <= maxSize)) return false; // no maxSize: no texture
  }
  return true;
}

/**
 * Records [from, from + n) of a ring (inside it: a range that wraps the ring end is two calls) from `bits`, the ring's
 * words in the shared memory, to its record texture, bound on TEXTURE_2D with the unpack state at its defaults: those
 * records' texels and no other (E-488), as a partial first row, the whole rows, then a partial last row. The rest of
 * those rows in the shared memory may be records a writer has not published yet.
 * @param {WebGL2RenderingContext} gl
 * @param {Uint32Array} bits
 * @param {number} from
 * @param {number} n
 */
export function texRecordRangeGl(gl, bits, from, n) {
  const end = from + n;
  let r = from;
  if ((r & (TEX_ROW - 1)) !== 0 || end - r < TEX_ROW) {
    const rowEnd = (r | (TEX_ROW - 1)) + 1;
    const stop = end < rowEnd ? end : rowEnd;
    gl.texSubImage2D(gl.TEXTURE_2D, 0, (r & (TEX_ROW - 1)) * TEXELS_PER_RECORD, r >> GPU_RECORD_TEX_ROW_SHIFT,
      (stop - r) * TEXELS_PER_RECORD, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits, r * GPU_RECORD_FLOATS);
    r = stop;
  }
  const rows = (end - r) >> GPU_RECORD_TEX_ROW_SHIFT;
  if (rows > 0) {
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r >> GPU_RECORD_TEX_ROW_SHIFT, TEX_ROW * TEXELS_PER_RECORD, rows,
      gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits, r * GPU_RECORD_FLOATS);
    r += rows << GPU_RECORD_TEX_ROW_SHIFT;
  }
  if (r < end) {
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r >> GPU_RECORD_TEX_ROW_SHIFT, (end - r) * TEXELS_PER_RECORD, 1,
      gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits, r * GPU_RECORD_FLOATS);
  }
}

/**
 * gpuParticle.vert.glsl reading its record from the record texture: the seven instance attributes become globals
 * the shader fills first, from the texels of record uFirstInstance + gl_InstanceID. Their bits go through
 * uintBitsToFloat, a bitcast, so the fields the shader reads back with floatBitsToUint keep every bit.
 * @param {string} source gpuParticle.vert.glsl
 * @returns {string}
 */
export function gpuParticleTextureVertex(source) {
  let out = source;
  for (const name of GPU_PARTICLE_ATTRIBUTES) {
    const declaration = new RegExp(`^in vec4 ${name};`, 'm');
    if (!declaration.test(out)) throw new Error(`WeedJS: gpuParticle.vert.glsl has no "in vec4 ${name};"`);
    out = out.replace(declaration, `vec4 ${name};`);
  }
  const main = 'void main() {\n';
  const at = out.indexOf(main);
  if (at < 0 || out.indexOf(main, at + 1) >= 0) throw new Error('WeedJS: gpuParticle.vert.glsl needs one "void main() {"');
  const fetches = GPU_PARTICLE_ATTRIBUTES.map(
    (name, k) => `  ${name} = uintBitsToFloat(texelFetch(uRecords, weedTexel + ivec2(${k}, 0), 0));\n`,
  ).join('');
  return (
    out.slice(0, at) +
    'uniform highp usampler2D uRecords; // the ring\'s records, seven texels each (E-157)\n' +
    'uniform int uFirstInstance;\n\n' +
    main +
    '  int weedRecord = uFirstInstance + gl_InstanceID;\n' +
    `  ivec2 weedTexel = ivec2((weedRecord & ${TEX_ROW - 1}) * ${TEXELS_PER_RECORD}, weedRecord >> ${GPU_RECORD_TEX_ROW_SHIFT});\n` +
    fetches +
    out.slice(at + main.length)
  );
}

/**
 * Whether every ring of a layer fits a storage buffer binding of at most `maxBytes` (the device's
 * maxStorageBufferBindingSize): a ring's records, GPU_RECORD_BYTES each.
 * @param {{ capacity: number }[]} rings
 * @param {number} maxBytes
 */
export function gpuRecordStorageFits(rings, maxBytes) {
  for (const ring of rings) {
    if (!((ring.capacity | 0) * GPU_RECORD_BYTES <= maxBytes)) return false;
  }
  return true;
}

/**
 * E-570: gpuParticle.wgsl reading its record from the ring's storage buffer (group 2, binding 5) by instance_index,
 * which counts from the draw's first instance as the attributes did, instead of seven instance attributes: the time
 * first, the other six after the exit of a particle that is not alive. The fields are the attributes' names with an r
 * (`move` is a reserved word in WGSL).
 * @param {string} source gpuParticle.wgsl
 * @returns {string}
 */
export function gpuParticleStorageWgsl(source) {
  const fail = (what) => {
    throw new Error(`WeedJS: gpuParticle.wgsl has no ${what} (gpuParticleStorageWgsl)`);
  };
  const once = (text, anchor) => {
    const at = text.indexOf(anchor);
    if (at < 0 || text.indexOf(anchor, at + 1) >= 0) fail(`single "${anchor.trim()}"`);
    return at;
  };
  let out = source;
  GPU_PARTICLE_ATTRIBUTES.forEach((name, k) => {
    const param = `  @location(${k + 1}) ${name}: vec4<f32>,\n`;
    const at = once(out, param);
    out = out.slice(0, at) + out.slice(at + param.length);
  });
  const quad = '  @location(0) aQuad: vec2<f32>,\n';
  let at = once(out, quad) + quad.length;
  out = `${out.slice(0, at)}  @builtin(instance_index) weedRecord: u32,\n${out.slice(at)}`;
  const field = (name) => `r${name.slice(1)}`;
  const struct = 'struct VertexOut {\n';
  at = once(out, struct);
  out = `${out.slice(0, at)}struct GpuParticleRecord {\n${GPU_PARTICLE_ATTRIBUTES.map((n) => `  ${field(n)}: vec4<f32>,\n`).join('')}}\n` +
    `@group(2) @binding(5) var<storage, read> uRecords: array<GpuParticleRecord>; // the ring's records (E-570)\n\n${out.slice(at)}`;
  const entry = ') -> VertexOut {\n';
  at = once(out, entry) + entry.length;
  out = `${out.slice(0, at)}  let aTime = uRecords[weedRecord].rTime;\n${out.slice(at)}`;
  const exit = '    out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);\n    return out;\n  }\n';
  at = once(out, exit) + exit.length;
  const rest = GPU_PARTICLE_ATTRIBUTES.filter((n) => n !== 'aTime').map((n) => `  let ${n} = uRecords[weedRecord].${field(n)};\n`).join('');
  return out.slice(0, at) + rest + out.slice(at);
}

/**
 * WebGPU program: the sprite batch's bind groups plus the anim-start lookup at group 2, binding 4, and with `storage`
 * the ring's records at binding 5 (gpuParticleStorageWgsl's source).
 * @param {typeof GpuProgram} GpuProgramClass
 * @param {string} source gpuParticle.wgsl, or with `storage` gpuParticleStorageWgsl of it
 * @param {'mainFrag'|'mainFragAdd'} fragEntry
 * @param {string} name
 * @param {boolean} [storage]
 */
export function gpuParticleGpuProgram(GpuProgramClass, source, fragEntry, name, storage = false) {
  if (!source) throw new Error('WeedJS: GPU particle WGSL was not loaded before GpuProgram creation.');
  const vf = gpuStageVF();
  const f = gpuStageF();
  const lookup = { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false };
  const group2 = { uTexture: 0, uSampler: 1, uTexLut: 2, uniforms: 3, uAnimStart: 4 };
  if (storage) group2.uRecords = 5;
  return GpuProgramClass.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: fragEntry },
    layout: pixiGroupsLayout(group2),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: f, texture: { sampleType: 'float', viewDimension: ATLAS_VIEW, multisampled: false } },
        { binding: 1, visibility: f, sampler: { type: 'filtering' } },
        { binding: 2, visibility: vf, texture: lookup },
        { binding: 3, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 4, visibility: vf, texture: lookup },
        // The vertex stage alone (vf less f).
        ...(storage ? [{ binding: 5, visibility: vf & ~f, buffer: { type: 'read-only-storage' } }] : []),
      ],
    ],
  });
}

/**
 * Animation index -> the atlas lookup's texture id, as the emit kernel maps CPU particles (0 = `whiteTexture`).
 * Packed RGBA32F, the id in red, GPU_ANIM_LUT_WIDTH per row.
 * @param {number[]} animationFrameStart
 * @param {number} whiteTexture
 * @returns {{ data: Float32Array, width: number, height: number }}
 */
export function packAnimStartLookup(animationFrameStart, whiteTexture) {
  const n = Math.max(1, animationFrameStart?.length | 0);
  const height = Math.max(1, Math.ceil(n / GPU_ANIM_LUT_WIDTH));
  const data = new Float32Array(GPU_ANIM_LUT_WIDTH * height * 4).fill(-1);
  for (let a = 0; a < n; a++) {
    const id = a === 0 ? whiteTexture : animationFrameStart[a];
    data[a * 4] = Number.isFinite(id) ? id : -1;
  }
  return { data, width: GPU_ANIM_LUT_WIDTH, height };
}

/** One ring's draw state on the renderer. */
class RingDraw {
  /**
   * @param {object} ring
   * @param {Shader} shader the ring's shader; with `records`, only the program and resources the meshes' copy
   * @param {State} state
   * @param {string} label
   * @param {object|null} records WebGL's record texture (GpuParticleLayerBatch's `recordTexture`): `make` and
   *   `uploadRecords`, and `resources`, the ring's shader resources every mesh's shader shares
   * @param {RingStaging|null} staging WebGPU: the layer's staging (ringStaging.js), or null
   * @param {boolean} useWebGpu
   * @param {boolean} storage WebGPU: the shader reads the records from a storage buffer (gpuParticleStorageWgsl)
   */
  constructor(ring, shader, state, label, records, staging, useWebGpu, storage) {
    this.ring = ring;
    this.shader = shader;
    // WebGPU: the records are a storage buffer the shader reads by instance (E-570), or the meshes' instance buffer.
    // WebGL: a texture they read by instance (E-157). Either holds the ring in the shared memory as it is: no copy of
    // its own (E-488).
    this.records = records || null;
    this.storage = this.records === null && !!storage;
    this.staging = this.records === null && staging ? staging : null;
    // The staging copies whole blocks of STAGE_BLOCK records through views made once (a view a frame was garbage).
    this.blocks = [];
    if (this.staging !== null) {
      const blockWords = STAGE_BLOCK * GPU_RECORD_FLOATS;
      for (let k = 0; k < ((ring.capacity / STAGE_BLOCK) | 0); k++) {
        this.blocks.push(ring.recordBits.subarray(k * blockWords, (k + 1) * blockWords));
      }
    }
    this.buffer = null;
    this.recordSource = null;
    if (this.records === null) {
      // E-565: STATIC on WebGL (the instance-attribute fallback; the record texture is the rule there). ANGLE (Direct3D
      // 11) binds only a STATIC buffer directly, and promotes a DYNAMIC one by the vertices its draws read
      // (VertexDataManager::PromoteDynamicAttribs: 4 for these quads), so it streamed every drawn record at every draw.
      // A STATIC ring that took records is copied whole from its staging copy before its first draw, and is still the
      // cheaper of the two: GPU Galaxy at 1 048 576 particles 35 -> 60 fps on the GTX 1650 and 38 -> 60 on the Radeon,
      // Chrome's GPU process 940 -> 590 and 930 -> 140 ms/s; gpuParticlesStressScene's small live windows 117 -> 102 and
      // 106 -> 95 ms/s (its first draw +0.1 ms on the GTX: the ring's copy).
      const usage = this.storage ? BufferUsage.STORAGE : BufferUsage.VERTEX | (useWebGpu ? 0 : BufferUsage.STATIC);
      this.buffer = new Buffer({ data: ring.records, label: `${label}-records`, usage: usage | BufferUsage.COPY_DST });
      // Every mesh of the ring shares its shader, and so the buffer.
      if (this.storage) shader.resources.uRecords = this.buffer;
    } else {
      const size = gpuRecordTextureSize(ring.capacity);
      this.recordSource = this.records.make(ring.recordBits, size.width, size.height, `${label}-records`);
    }
    this.quad = new Buffer({ data: QUAD, usage: BufferUsage.VERTEX });
    this.index = new Buffer({ data: QUAD_INDEX, usage: BufferUsage.INDEX });
    // Two meshes: a live window that wraps the ring end is drawn as two ranges.
    this.meshes = [this._mesh(state), this._mesh(state)];
    this.state = state;
    // Groups drawn one by one among the entities (gpuParticleChunks.js): meshes reused frame to frame.
    this.pool = [];
    this.poolUsed = 0;
    this.uploaded = 0; // records uploaded (absolute count)
    this.oldestLive = 0; // reader-side: the oldest group that may still be alive (absolute)
    this.liveFirst = 0;
    this.liveCount = 0;
  }

  _mesh(state) {
    const attributes = { aQuad: { buffer: this.quad, format: 'float32x2', stride: 8, offset: 0 } };
    let shader = this.shader;
    // From a storage buffer (E-570) the corner is the only attribute.
    if (this.records === null && !this.storage) {
      const stride = GPU_RECORD_BYTES;
      GPU_PARTICLE_ATTRIBUTES.forEach((name, k) => {
        attributes[name] = { buffer: this.buffer, format: 'float32x4', stride, offset: k * 16, instance: true };
      });
    } else if (this.records !== null) {
      // Each mesh draws from a first record of its own: a uniform group of its own beside the ring's resources.
      shader = new Shader({
        glProgram: this.shader.glProgram,
        resources: {
          ...this.records.resources,
          uRecords: this.recordSource,
          firstInstance: new UniformGroup({ uFirstInstance: { value: 0, type: 'i32' } }),
        },
      });
    }
    const geometry = new Geometry({ attributes, indexBuffer: this.index });
    geometry.instanceCount = 0;
    geometry.weedFirstInstance = 0;
    const mesh = new Mesh({ geometry, shader, state });
    mesh.cullable = false;
    mesh.visible = false;
    return mesh;
  }

  /** Point `mesh` at the ring's slots from `slot` on: its geometry's first instance, or its shader's uniform. */
  _setFirst(mesh, slot) {
    if (this.records === null) {
      mesh.geometry.weedFirstInstance = slot;
      return;
    }
    const group = mesh.shader.resources.firstInstance;
    if (group.uniforms.uFirstInstance !== slot) {
      group.uniforms.uFirstInstance = slot;
      group.update();
    }
  }

  /** Rebind the atlas, its lookup and the anim-start lookup on the ring's shader, and on each mesh's own. */
  setTextures(atlasSource, lutSource, animStartSource) {
    const shaders = [this.shader];
    if (this.records !== null) for (const m of this.meshes.concat(this.pool)) shaders.push(m.shader);
    for (const shader of shaders) {
      const res = shader.resources;
      if (atlasSource) {
        res.uTexture = atlasSource;
        res.uSampler = atlasSource.style;
      }
      if (lutSource) res.uTexLut = lutSource;
      if (animStartSource) res.uAnimStart = animStartSource;
    }
    if (this.records !== null) {
      // Meshes made later copy these.
      const res = this.records.resources;
      if (atlasSource) {
        res.uTexture = atlasSource;
        res.uSampler = atlasSource.style;
      }
      if (lutSource) res.uTexLut = lutSource;
      if (animStartSource) res.uAnimStart = animStartSource;
    }
  }

  /** Upload the records published since the last call, straight from the shared memory. */
  upload(published) {
    const cap = this.ring.capacity;
    let fresh = (published - this.uploaded) >>> 0;
    if (fresh === 0) return;
    if (fresh > cap) fresh = cap; // lapped: only the newest ring's worth is still there
    const start = (published - fresh) >>> 0;
    const from = start & (cap - 1);
    const head = fresh < cap - from ? fresh : cap - from;
    const tail = fresh - head;
    if (this.records !== null) {
      // The texture takes each piece's own texels, sent now, as the buffer's updates are.
      this.records.uploadRecords(this.recordSource, this.ring.recordBits, from, head);
      if (tail > 0) this.records.uploadRecords(this.recordSource, this.ring.recordBits, 0, tail);
    } else {
      this._send(from, head);
      if (tail > 0) this._send(0, tail);
    }
    this.uploaded = published >>> 0;
  }

  /**
   * Records [from, from + n) to the instance buffer: a large range through the layer's staging (copied on the GPU
   * before the frame draws), anything else by Buffer.update. Pixi 8.23 sends each update at the call, on both backends
   * (#12316): across the ring end the head goes up, then the tail, and a frame that draws nothing of this ring loses
   * nothing it published. Before the buffer's first draw there is nothing to send to: that draw uploads the whole
   * array (a staged range makes the GPU buffer, from the whole array, first).
   */
  _send(from, n) {
    if (n >= GPU_STAGE_MIN_RECORDS && this.staging !== null && this.staging.stage(this.blocks, from, n, this.buffer)) return;
    this.buffer.update(n * GPU_RECORD_BYTES, from * GPU_RECORD_BYTES);
  }

  /**
   * The live window: [first record of the oldest live group, published). Groups the writer wrote before its last
   * epoch move (it moves it only once everything has ended), groups whose first record was written over and groups
   * that ended are skipped.
   * @returns {number} live records (0 = nothing to draw)
   */
  window(published, groups, epochGen, clock) {
    const ring = this.ring;
    const nowRel = clock[0] - ring.epoch[0];
    const gcap = ring.groupCapacity;
    if (((groups - this.oldestLive) >>> 0) > gcap) this.oldestLive = (groups - gcap) >>> 0;
    while (this.oldestLive !== groups) {
      const b = (this.oldestLive & (gcap - 1)) * GPU_GROUP_WORDS;
      const first = ring.groupBits[b + GPU_GROUP.FIRST] >>> 0;
      const stale = (ring.groupBits[b + GPU_GROUP.EPOCH_GEN] >>> 0) !== epochGen;
      const overwritten = ((published - first) >>> 0) > ring.capacity;
      const ended = ring.groups[b + GPU_GROUP.END_F] <= nowRel;
      if (!stale && !overwritten && !ended) break;
      this.oldestLive = (this.oldestLive + 1) >>> 0;
    }
    if (this.oldestLive === groups) {
      this.liveFirst = published;
      this.liveCount = 0;
      return 0;
    }
    const b = (this.oldestLive & (gcap - 1)) * GPU_GROUP_WORDS;
    this.liveFirst = ring.groupBits[b + GPU_GROUP.FIRST] >>> 0;
    this.liveCount = (published - this.liveFirst) >>> 0;
    return this.liveCount;
  }

  /** A mesh of the group pool, pointed at slots [slot, slot + count). */
  groupMesh(slot, count) {
    let mesh = this.pool[this.poolUsed];
    if (!mesh) {
      mesh = this._mesh(this.state);
      mesh.visible = true;
      this.pool.push(mesh);
    }
    this.poolUsed++;
    this._setFirst(mesh, slot);
    mesh.geometry.instanceCount = count;
    return mesh;
  }

  /** Point the meshes at [first, first + count) of the ring (two ranges across the ring end). */
  setRange(first, count) {
    const cap = this.ring.capacity;
    const a = this.meshes[0];
    const b = this.meshes[1];
    if (count <= 0) {
      a.visible = false;
      b.visible = false;
      return;
    }
    const slot = first & (cap - 1);
    const headCount = Math.min(count, cap - slot);
    this._setFirst(a, slot);
    a.geometry.instanceCount = headCount;
    a.visible = true;
    const tail = count - headCount;
    if (tail > 0) {
      this._setFirst(b, 0);
      b.geometry.instanceCount = tail;
      b.visible = true;
    } else {
      b.visible = false;
    }
  }

  destroy() {
    for (const m of this.meshes.concat(this.pool)) {
      m.geometry.destroy();
      if (this.records !== null) m.shader.destroy();
      m.destroy();
    }
    if (this.buffer !== null) this.buffer.destroy();
    if (this.recordSource !== null) this.recordSource.destroy();
    this.quad.destroy();
    this.index.destroy();
  }
}

export class GpuParticleLayerBatch {
  /**
   * @param {object} opts
   * @param {object} opts.info GpuParticles.layerOf(...) of this layer
   * @param {boolean} opts.useWebGpu
   * @param {object} opts.shaders the Pixi worker's engine shaders
   * @param {object} opts.atlasSource
   * @param {object} opts.lutSource
   * @param {object} opts.animStartSource
   * @param {string} opts.blendMode Pixi blend mode name ('normal', 'add', ...)
   * @param {boolean} [opts.additive] color-only output (an additive layer drawn on the stage)
   * @param {boolean} [opts.pixelSnap]
   * @param {boolean} [opts.sorted] drawn among the entities, a group at a time (gpuParticleChunks.js), not at the
   *   layer's zIndex; a look layer still draws its rings into its density target
   * @param {boolean} [opts.look] the layer has a look shader
   * @param {string} [opts.label]
   * @param {object|null} [opts.recordTexture] WebGL: the rings' records as textures (E-157), made and filled
   *   where the GL context is: `make(bits, width, height, label)` returns a TextureSource holding `bits` (the
   *   ring's Uint32Array in the shared memory, RGBA32UI, already on the GPU); `uploadRecords(source, bits, from, n)`
   *   sends records [from, from + n) of it (texRecordRangeGl); `maxSize`, the context's MAX_TEXTURE_SIZE. Without it,
   *   or when a ring would need a larger texture, WebGL draws from instance attributes, as WebGPU does.
   * @param {object|null} [opts.ringUploads] WebGPU: `{ device, gpuBufferOf }` for the layer's staging (E-488,
   *   webgpu/ringStaging.js), `gpuBufferOf(buffer)` a Pixi Buffer's GPUBuffer (renderer.buffer.getGPUBuffer). Without
   *   it every range goes by Buffer.update.
   */
  constructor(opts) {
    this.info = opts.info;
    this.sorted = !!opts.sorted;
    this.look = !!opts.look;
    this.label = opts.label || `gpu-particles-${opts.info.name}`;
    this.useWebGpu = !!opts.useWebGpu;
    this.pixelSnap = !!opts.pixelSnap;
    /** DX-WORLD3D 1e: the camera's heightScaleY (the layer's, GpuParticles): a heighted particle is drawn z times it higher. */
    this.heightScaleY = opts.info.heightScaleY >= 0 ? +opts.info.heightScaleY : 1;
    this.container = new Container();
    this.container.label = this.label;
    this.state = new State();
    this.state.blend = true;
    this.state.blendMode = opts.blendMode || 'normal';
    this.state.depthTest = false;
    this.state.depthMask = false;
    this.state.culling = false;
    this.rings = [];
    this.liveRecords = 0;
    /** The layer's alpha for this frame's group meshes (groupMeshes); the Pixi worker sets it each frame. */
    this.alpha = NaN;
    const shaders = opts.shaders || {};
    let textured = !this.useWebGpu && !!opts.recordTexture;
    if (textured && !gpuRecordTexturesFit(this.info.rings, opts.recordTexture.maxSize)) {
      textured = false;
      console.warn(
        `WeedJS: GPU particle layer "${this.info.name}" draws from instance attributes: a ring of ` +
          `${Math.max(...this.info.rings.map((r) => r.capacity))} needs a record texture past this GPU's ` +
          `${opts.recordTexture.maxSize} texels (slower on WebGL; lower maxParticles or split the layer).`
      );
    }
    // One staging for the layer's rings, flushed once a frame (update).
    const uploads = this.useWebGpu ? opts.ringUploads : null;
    this.staging = uploads && uploads.device ? new RingStaging(uploads.device, uploads.gpuBufferOf, this.label) : null;
    // E-570: WebGPU reads the records from a storage buffer where every ring fits one.
    const maxStorage = uploads?.device?.limits?.maxStorageBufferBindingSize ?? WEBGPU_DEFAULT_STORAGE_BINDING;
    /** WebGPU: the rings' records are storage buffers the shader reads by instance (gpuParticleStorageWgsl). */
    this.storage = this.useWebGpu && gpuRecordStorageFits(this.info.rings, maxStorage);
    if (this.useWebGpu && !this.storage) {
      console.warn(
        `WeedJS: GPU particle layer "${this.info.name}" draws from instance attributes: a ring of ` +
          `${Math.max(...this.info.rings.map((r) => r.capacity))} records needs a storage buffer past this GPU's ` +
          `${maxStorage} bytes (slower; lower maxParticles or split the layer).`
      );
    }
    for (let r = 0; r < this.info.rings.length; r++) {
      const name = `${this.label}-ring${r}`;
      const resources = this._resources(opts, textured);
      const shader = this._makeShader(shaders, opts, name, resources, textured);
      const records = textured ? { make: opts.recordTexture.make, uploadRecords: opts.recordTexture.uploadRecords, resources } : null;
      const draw = new RingDraw(this.info.rings[r], shader, this.state, name, records, this.staging, this.useWebGpu, this.storage);
      for (const m of draw.meshes) {
        m.blendMode = this.state.blendMode;
        this.container.addChild(m);
      }
      this.rings.push(draw);
    }
  }

  /**
   * A ring's shader resources. With the record texture the ring's uniforms are one group every mesh's shader shares,
   * so the clock set once a frame reaches them all.
   */
  _resources(opts, textured) {
    const uGpuParticles = { value: new Float32Array(4), type: 'vec4<f32>' };
    return {
      uTexture: opts.atlasSource || whiteAtlasSource(),
      uSampler: (opts.atlasSource || whiteAtlasSource()).style,
      uTexLut: opts.lutSource,
      uAnimStart: opts.animStartSource,
      uniforms: textured ? new UniformGroup({ uGpuParticles }) : { uGpuParticles },
    };
  }

  _makeShader(shaders, opts, name, resources, textured) {
    if (this.useWebGpu) {
      const source = this.storage && shaders.gpuParticle ? gpuParticleStorageWgsl(shaders.gpuParticle) : shaders.gpuParticle;
      const gpuProgram = gpuParticleGpuProgram(GpuProgram, source, opts.additive ? 'mainFragAdd' : 'mainFrag', name, this.storage);
      return new Shader({ gpuProgram, resources });
    }
    const fragment = opts.additive ? shaders.gpuParticleFragAdd : shaders.gpuParticleFrag;
    if (!shaders.gpuParticleVert || !fragment) throw new Error('WeedJS: GPU particle GLSL was not loaded before GlProgram creation.');
    const vertex = textured ? gpuParticleTextureVertex(shaders.gpuParticleVert) : shaders.gpuParticleVert;
    const glProgram = GlProgram.from({ vertex, fragment, name });
    return new Shader({ glProgram, resources });
  }

  /** Rebind the atlas, its lookup and the anim-start lookup (they are rebuilt when spritesheets load). */
  setTextures(atlasSource, lutSource, animStartSource) {
    for (const r of this.rings) r.setTextures(atlasSource, lutSource, animStartSource);
  }

  /**
   * Upload new records and set every ring's live window and clock for this frame.
   * @param {Float64Array} clock clock[0] is Time.simNowMs (Time.readSimNowInto): a typed array, since a double
   *   passed to a call TurboFan does not inline is boxed
   * @returns {number} live records drawn
   */
  update(clock) {
    let live = 0;
    for (let r = 0; r < this.rings.length; r++) {
      const draw = this.rings[r];
      const ring = draw.ring;
      const groups = Atomics.load(ring.header, GPU_RING.GROUPS) >>> 0;
      const published = Atomics.load(ring.header, GPU_RING.PUBLISHED) >>> 0;
      const epochGen = Atomics.load(ring.header, GPU_RING.EPOCH_GEN) >>> 0;
      draw.upload(published);
      const count = draw.window(published, groups, epochGen, clock);
      // Sorted among the entities, a plain layer's groups are drawn one by one (groupMeshes); its rings are not.
      draw.setRange(draw.liveFirst, this.sorted && !this.look ? 0 : count);
      const group = draw.shader.resources.uniforms;
      const u = group.uniforms.uGpuParticles;
      u[0] = clock[0] - ring.epoch[0];
      u[1] = this.pixelSnap ? 1 : 0;
      u[2] = this.heightScaleY;
      if (typeof group.update === 'function') group.update();
      live += count;
    }
    // The staged ranges go to the GPU now, before the frame draws (the Pixi worker updates the layers first).
    if (this.staging !== null) this.staging.flush();
    this.liveRecords = live;
    return live;
  }

  /** Start a frame of group draws (the pools are reused). */
  beginGroups() {
    for (let r = 0; r < this.rings.length; r++) this.rings[r].poolUsed = 0;
  }

  /**
   * Write the meshes that draw group `group` (absolute) of writer ring `r` at out[n…]: one, or two when its slots
   * wrap the ring end. Records the writer has written over are left out. The meshes take `alpha`, the layer's for
   * this frame. Returns the next free index.
   * @param {number} r
   * @param {number} group
   * @param {object[]} out
   * @param {number} n
   * @returns {number}
   */
  groupMeshes(r, group, out, n) {
    const draw = this.rings[r];
    if (draw === undefined) return n;
    const ring = draw.ring;
    const b = (group & (ring.groupCapacity - 1)) * GPU_GROUP_WORDS;
    let first = ring.groupBits[b + GPU_GROUP.FIRST] >>> 0;
    let count = ring.groupBits[b + GPU_GROUP.COUNT] >>> 0;
    const published = draw.uploaded;
    const floor = (published - ring.capacity) >>> 0;
    if (((published - first) >>> 0) > ring.capacity) {
      const lost = (floor - first) >>> 0;
      if (lost >= count) return n;
      first = floor;
      count -= lost;
    }
    // A group grows while its writer's calls join it (E-161): draw only the records this ring has uploaded.
    const uploadedHere = (published - first) >>> 0;
    if (count > uploadedHere) count = uploadedHere;
    if (count === 0) return n;
    const cap = ring.capacity;
    const slot = first & (cap - 1);
    const head = count < cap - slot ? count : cap - slot;
    const blend = this.state.blendMode;
    const a = draw.groupMesh(slot, head);
    a.alpha = this.alpha;
    a.blendMode = blend;
    out[n++] = a;
    if (count > head) {
      const m = draw.groupMesh(0, count - head);
      m.alpha = this.alpha;
      m.blendMode = blend;
      out[n++] = m;
    }
    return n;
  }

  destroy() {
    for (const r of this.rings) r.destroy();
    this.rings.length = 0;
    if (this.staging !== null) this.staging.destroy();
    this.container.destroy({ children: false });
  }
}
