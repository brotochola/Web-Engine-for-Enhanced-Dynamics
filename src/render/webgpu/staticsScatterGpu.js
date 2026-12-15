// E-187: a keyed sprite batch's changed statics into its statics storage buffer on WebGPU. The keyed pack lists them as
// updates (gpuPack.c pack_sprites_keyed_rows: three vec4<u32> of words, then the key, GPU_KEYED_ROW_WORDS u32 each) and its
// texture updates (KEYED_TEX_WORDS: a key's row, then its words 4 and 6, DX-GPUANIM phase 4's animation record or the
// depth term and the texture's float bits); the indexed sprite program reads the buffer as array<vec4<u32>>, three a key
// (spriteIndexed.js spriteIndexedWgsl). WebGL draws the updates into its statics texture (staticsScatterGl.js); here two
// compute dispatches write them, the rows first and then the words 4 and 6 (S1.x and S1.z), in one pass submitted at once, so it lands before the frame's render submit, or
// recorded into the frame's one encoder (E-464b) ahead of the passes that read the statics. A key's
// updates in one frame carry the same statics (a key has one statics row on the GPU), so the dispatch's order among
// them does not matter.
//
// The statics buffer is Pixi's (renderer.buffer.getGPUBuffer); Pixi must never write it again from its CPU copy, which
// a keyed batch leaves at zeros (instancedSpriteBatch.js: no update(), autoGarbageCollect off).
// DX-ONEPATH: a by-row keyed batch's pose buffer (the queue's x, y, rotC and rotS columns and, DX-WORLD3D 1b, the rows'
// lifts as POSE_BLOCKS blocks of floats, spriteIndexed.js spriteRowsWgsl) takes the quads of rows whose poses changed
// (gpuPack.c keyed_pose_diff's records: the quad, then its four words of each block) by a third dispatch
// (scatterPosesGpu): a record's POSE_BLOCKS vec4<u32>, one a block.
// N-521: the tint updates (KEYED_TINT_WORDS: a key's row, then its packed tint word, S1.y) by a third dispatch in the
// statics' pass, after the other two.
// DX-GPUDECO: a scatter writes its updates and parameters into a staging set (buffers and bind groups) no scatter of the
// frame's open submit has used: the frame's next one takes the next set, from the first again after each submit. With
// one set, a frame's second scatter (the decorations' statics, then the entities' pack's; another layer's batch) wrote
// over what the first one's pass reads, which submits the frame first (frameEncoder.js): Buenos Aires on WebGPU drew 3
// submits a frame, 2 without decorations' statics. The sets live as long as the state: as many as a frame's scatters
// between two submits, each the size of the largest it took.

import {
  GPU_KEYED_POSE_RECORD_WORDS, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS, GPU_KEYED_TINT_WORDS,
} from '../gpuPackClient.js';

const WORKGROUP = 64;

const ROWS_WGSL = /* wgsl */ `
struct Params { count: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var<storage, read_write> statics: array<vec4<u32>>;
@group(0) @binding(1) var<storage, read> updates: array<vec4<u32>>;
@group(0) @binding(2) var<uniform> params: Params;
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= params.count) { return; }
  let u = i * ${GPU_KEYED_ROW_WORDS / 4}u;
  let row = updates[u + 3u].x * 3u;
  statics[row] = updates[u];
  statics[row + 1u] = updates[u + 1u];
  statics[row + 2u] = updates[u + 2u];
}
`;

const TEX_WGSL = /* wgsl */ `
struct Params { count: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var<storage, read_write> words: array<u32>;
@group(0) @binding(1) var<storage, read> tex: array<u32>;
@group(0) @binding(2) var<uniform> params: Params;
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= params.count) { return; }
  let at = i * ${GPU_KEYED_TEX_WORDS}u;
  let row = tex[at] * 12u;
  words[row + 4u] = tex[at + 1u];
  words[row + 6u] = tex[at + 2u];
}
`;

const TINT_WGSL = /* wgsl */ `
struct Params { count: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var<storage, read_write> words: array<u32>;
@group(0) @binding(1) var<storage, read> tint: array<u32>;
@group(0) @binding(2) var<uniform> params: Params;
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= params.count) { return; }
  let at = i * ${GPU_KEYED_TINT_WORDS}u;
  words[tint[at] * 12u + 5u] = tint[at + 1u];
}
`;

// A record's vec4<u32> (the quad, then a block's words each), and a block's in the pose buffer (block / 4).
const POSES_WGSL = /* wgsl */ `
struct Params { count: u32, quarterBlock: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var<storage, read_write> poses: array<vec4<u32>>;
@group(0) @binding(1) var<storage, read> records: array<vec4<u32>>;
@group(0) @binding(2) var<uniform> params: Params;
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= params.count) { return; }
  let r = i * ${GPU_KEYED_POSE_RECORD_WORDS / 4}u;
  let q = records[r].x;
  let b = params.quarterBlock;
  poses[q] = records[r + 1u];
  poses[b + q] = records[r + 2u];
  poses[2u * b + q] = records[r + 3u];
  poses[3u * b + q] = records[r + 4u];
  poses[4u * b + q] = records[r + 5u];
}
`;

/** WebGPU's usage flags (the global is absent outside a WebGPU-capable realm). */
const USAGE = {
  STORAGE: 0x80,
  UNIFORM: 0x40,
  COPY_DST: 0x08,
};

/**
 * The scatter's pipelines on `device`, and its staging sets, made as a frame first needs them.
 * @param {GPUDevice} device
 */
export function createStaticsScatterGpu(device) {
  const pipeline = (code, label) => device.createComputePipeline({
    label,
    layout: 'auto',
    compute: { module: device.createShaderModule({ code, label }), entryPoint: 'main' },
  });
  return {
    device,
    rows: pipeline(ROWS_WGSL, 'weed-statics-scatter-rows'),
    tex: pipeline(TEX_WGSL, 'weed-statics-scatter-tex'),
    // N-521: the tint updates' pipeline.
    tint: pipeline(TINT_WGSL, 'weed-statics-scatter-tint'),
    // DX-ONEPATH: the pose scatter's pipeline.
    poses: pipeline(POSES_WGSL, 'weed-poses-scatter'),
    /** The statics scatter's staging sets (staticsStaging), and the pose scatter's (posesStaging). */
    staticsSets: [],
    posesSets: [],
    /** The frame window (frameEncoder.js) the sets taken so far belong to, and how many of each were taken in it. */
    window: -1,
    staticsTaken: 0,
    posesTaken: 0,
    count: new Uint32Array(4),
    submit: [null],
  };
}

function params(device, label) {
  return device.createBuffer({ label, size: 16, usage: USAGE.UNIFORM | USAGE.COPY_DST });
}

/** The statics scatter's updates and parameters, and its bind groups for the statics buffer they were made over. */
function staticsStaging(device) {
  return {
    rowParams: params(device, 'weed-statics-scatter-rows-params'),
    texParams: params(device, 'weed-statics-scatter-tex-params'),
    tintParams: params(device, 'weed-statics-scatter-tint-params'),
    rowUpdates: null,
    texUpdates: null,
    tintUpdates: null,
    rowGroup: null,
    texGroup: null,
    tintGroup: null,
    groupStatics: null,
    // E-464b: what the pass reads and writes, for a frame's encoder (scatterStaticsGpu's `frame`).
    uses: [null, null, null, null, null, null, null],
  };
}

/** The pose scatter's records and parameters, and its bind group for the pose buffer it was made over. */
function posesStaging(device) {
  return {
    poseParams: params(device, 'weed-poses-scatter-params'),
    poseRecords: null,
    poseGroup: null,
    groupPoses: null,
    poseUses: [null, null, null],
  };
}

/**
 * The staging set a scatter writes: with a frame open, one no scatter of its open submit has taken (the first again
 * once the frame has submitted since the last); else the first, whose last scatter was submitted when it was made.
 * @param {ReturnType<typeof createStaticsScatterGpu>} state
 * @param {{ active: boolean, window: number }|null} frame
 * @param {boolean} poses
 */
function takeStaging(state, frame, poses) {
  let k = 0;
  if (frame !== null && frame.active) {
    if (state.window !== frame.window) {
      state.window = frame.window;
      state.staticsTaken = 0;
      state.posesTaken = 0;
    }
    k = poses ? state.posesTaken++ : state.staticsTaken++;
  }
  const sets = poses ? state.posesSets : state.staticsSets;
  while (sets.length <= k) sets.push(poses ? posesStaging(state.device) : staticsStaging(state.device));
  return sets[k];
}

/** `current` when it holds `bytes`, else a new buffer that does (the old one destroyed). */
function grow(device, current, bytes, label) {
  if (current !== null && current.size >= bytes) return current;
  if (current !== null) current.destroy();
  let size = 256;
  while (size < bytes) size *= 2;
  return device.createBuffer({ label, size, usage: USAGE.STORAGE | USAGE.COPY_DST });
}

/**
 * DX-ONEPATH: `count` pose records (gpuPack.c keyed_pose_diff's, GPU_KEYED_POSE_RECORD_WORDS u32 each) into `poses` (a
 * GPUBuffer of POSE_BLOCKS blocks of `block` floats: a by-row keyed batch's pose buffer), submitted now, or recorded into the
 * open frame's encoder (E-464b) where the frame's passes that read the poses follow it. A quad is listed once a frame,
 * so the dispatch's order among the records does not matter.
 * @param {ReturnType<typeof createStaticsScatterGpu>} state
 * @param {GPUBuffer} poses
 * @param {Uint32Array} records
 * @param {number} count
 * @param {number} block
 * @param {{ active: boolean, window: number, encoderFor(resources: GPUBuffer[]): GPUCommandEncoder|null }|null} [frame]
 */
export function scatterPosesGpu(state, poses, records, count, block, frame = null) {
  const n = count > 0 ? count | 0 : 0;
  if (n === 0) return;
  const { device } = state;
  const queue = device.queue;
  const set = takeStaging(state, frame, true);
  const records0 = set.poseRecords;
  set.poseRecords = grow(device, records0, n * GPU_KEYED_POSE_RECORD_WORDS * 4, 'weed-poses-records');
  if (set.groupPoses !== poses || set.poseRecords !== records0) {
    set.groupPoses = poses;
    set.poseGroup = device.createBindGroup({
      layout: state.poses.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: poses } },
        { binding: 1, resource: { buffer: set.poseRecords } },
        { binding: 2, resource: { buffer: set.poseParams } },
      ],
    });
  }
  queue.writeBuffer(set.poseRecords, 0, records.buffer, records.byteOffset, n * GPU_KEYED_POSE_RECORD_WORDS * 4);
  const c = state.count;
  c[0] = n;
  c[1] = (block >>> 2) >>> 0;
  c[2] = 0;
  c[3] = 0;
  queue.writeBuffer(set.poseParams, 0, c.buffer, 0, 16);
  let shared = null;
  if (frame !== null) {
    const uses = set.poseUses;
    uses[0] = poses;
    uses[1] = set.poseRecords;
    uses[2] = set.poseParams;
    shared = frame.encoderFor(uses);
  }
  const encoder = shared !== null ? shared : device.createCommandEncoder({ label: 'weed-poses-scatter' });
  const pass = encoder.beginComputePass({ label: 'weed-poses-scatter' });
  pass.setPipeline(state.poses);
  pass.setBindGroup(0, set.poseGroup);
  pass.dispatchWorkgroups(Math.ceil(n / WORKGROUP));
  pass.end();
  if (shared !== null) return;
  state.submit[0] = encoder.finish();
  queue.submit(state.submit);
  state.submit[0] = null;
}

/**
 * `count` full updates (GPU_KEYED_ROW_WORDS u32 each), `texCount` texture updates (GPU_KEYED_TEX_WORDS u32 each)
 * and N-521's `tintCount` tint updates (GPU_KEYED_TINT_WORDS u32 each) into `statics` (a GPUBuffer of three vec4<u32> a key), submitted now, or recorded into the open frame's encoder
 * (E-464b, frameEncoder.js) where the frame's passes that read the statics follow it.
 * @param {ReturnType<typeof createStaticsScatterGpu>} state
 * @param {GPUBuffer} statics
 * @param {Uint32Array} updates
 * @param {number} count
 * @param {Uint32Array|null} texUpdates
 * @param {number} texCount
 * @param {{ active: boolean, window: number, encoderFor(resources: GPUBuffer[]): GPUCommandEncoder|null }|null} [frame]
 * @param {Uint32Array|null} [tintUpdates]
 * @param {number} [tintCount]
 */
export function scatterStaticsGpu(state, statics, updates, count, texUpdates = null, texCount = 0, frame = null,
  tintUpdates = null, tintCount = 0) {
  const n = count > 0 ? count | 0 : 0;
  const nt = texUpdates !== null && texCount > 0 ? texCount | 0 : 0;
  const nw = tintUpdates !== null && tintCount > 0 ? tintCount | 0 : 0;
  if (n === 0 && nt === 0 && nw === 0) return;
  const { device } = state;
  const queue = device.queue;
  const set = takeStaging(state, frame, false);
  const rows = grow(device, set.rowUpdates, Math.max(n, 1) * GPU_KEYED_ROW_WORDS * 4, 'weed-statics-updates');
  const tex = grow(device, set.texUpdates, Math.max(nt, 1) * GPU_KEYED_TEX_WORDS * 4, 'weed-statics-tex-updates');
  const tint = grow(device, set.tintUpdates, Math.max(nw, 1) * GPU_KEYED_TINT_WORDS * 4, 'weed-statics-tint-updates');
  if (set.groupStatics !== statics || rows !== set.rowUpdates || tex !== set.texUpdates || tint !== set.tintUpdates) {
    set.rowUpdates = rows;
    set.texUpdates = tex;
    set.tintUpdates = tint;
    set.groupStatics = statics;
    set.rowGroup = device.createBindGroup({
      layout: state.rows.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: statics } },
        { binding: 1, resource: { buffer: set.rowUpdates } },
        { binding: 2, resource: { buffer: set.rowParams } },
      ],
    });
    set.texGroup = device.createBindGroup({
      layout: state.tex.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: statics } },
        { binding: 1, resource: { buffer: set.texUpdates } },
        { binding: 2, resource: { buffer: set.texParams } },
      ],
    });
    set.tintGroup = device.createBindGroup({
      layout: state.tint.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: statics } },
        { binding: 1, resource: { buffer: set.tintUpdates } },
        { binding: 2, resource: { buffer: set.tintParams } },
      ],
    });
  }
  const c = state.count;
  if (n > 0) {
    queue.writeBuffer(set.rowUpdates, 0, updates.buffer, updates.byteOffset, n * GPU_KEYED_ROW_WORDS * 4);
    c[0] = n;
    queue.writeBuffer(set.rowParams, 0, c.buffer, 0, 16);
  }
  if (nt > 0) {
    queue.writeBuffer(set.texUpdates, 0, texUpdates.buffer, texUpdates.byteOffset, nt * GPU_KEYED_TEX_WORDS * 4);
    c[0] = nt;
    queue.writeBuffer(set.texParams, 0, c.buffer, 0, 16);
  }
  if (nw > 0) {
    queue.writeBuffer(set.tintUpdates, 0, tintUpdates.buffer, tintUpdates.byteOffset, nw * GPU_KEYED_TINT_WORDS * 4);
    c[0] = nw;
    queue.writeBuffer(set.tintParams, 0, c.buffer, 0, 16);
  }
  let shared = null;
  if (frame !== null) {
    const uses = set.uses;
    uses[0] = statics;
    uses[1] = set.rowUpdates;
    uses[2] = set.rowParams;
    uses[3] = set.texUpdates;
    uses[4] = set.texParams;
    uses[5] = set.tintUpdates;
    uses[6] = set.tintParams;
    shared = frame.encoderFor(uses);
  }
  const encoder = shared !== null ? shared : device.createCommandEncoder({ label: 'weed-statics-scatter' });
  const pass = encoder.beginComputePass({ label: 'weed-statics-scatter' });
  if (n > 0) {
    pass.setPipeline(state.rows);
    pass.setBindGroup(0, set.rowGroup);
    pass.dispatchWorkgroups(Math.ceil(n / WORKGROUP));
  }
  if (nt > 0) {
    pass.setPipeline(state.tex);
    pass.setBindGroup(0, set.texGroup);
    pass.dispatchWorkgroups(Math.ceil(nt / WORKGROUP));
  }
  if (nw > 0) {
    pass.setPipeline(state.tint);
    pass.setBindGroup(0, set.tintGroup);
    pass.dispatchWorkgroups(Math.ceil(nw / WORKGROUP));
  }
  pass.end();
  if (shared !== null) return;
  state.submit[0] = encoder.finish();
  queue.submit(state.submit);
  state.submit[0] = null;
}
