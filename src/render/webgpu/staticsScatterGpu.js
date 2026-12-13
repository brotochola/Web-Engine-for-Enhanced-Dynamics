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
 * The scatter's pipelines and buffers on `device`, the update buffers grown on demand.
 * @param {GPUDevice} device
 */
export function createStaticsScatterGpu(device) {
  const pipeline = (code, label) => device.createComputePipeline({
    label,
    layout: 'auto',
    compute: { module: device.createShaderModule({ code, label }), entryPoint: 'main' },
  });
  const params = (label) => device.createBuffer({ label, size: 16, usage: USAGE.UNIFORM | USAGE.COPY_DST });
  return {
    device,
    rows: pipeline(ROWS_WGSL, 'weed-statics-scatter-rows'),
    tex: pipeline(TEX_WGSL, 'weed-statics-scatter-tex'),
    rowParams: params('weed-statics-scatter-rows-params'),
    texParams: params('weed-statics-scatter-tex-params'),
    rowUpdates: null,
    texUpdates: null,
    // N-521: the tint updates' pipeline, parameters, buffer and bind group.
    tint: pipeline(TINT_WGSL, 'weed-statics-scatter-tint'),
    tintParams: params('weed-statics-scatter-tint-params'),
    tintUpdates: null,
    tintGroup: null,
    // DX-ONEPATH: the pose scatter's pipeline, parameters, records' buffer and bind group (for the pose buffer it was
    // made over), and what its pass reads and writes for a frame's encoder.
    poses: pipeline(POSES_WGSL, 'weed-poses-scatter'),
    poseParams: params('weed-poses-scatter-params'),
    poseRecords: null,
    poseGroup: null,
    groupPoses: null,
    poseUses: [null, null, null],
    // The bind groups, for the statics buffer and update buffers they were made over.
    rowGroup: null,
    texGroup: null,
    groupStatics: null,
    count: new Uint32Array(4),
    submit: [null],
    // E-464b: what the pass reads and writes, for a frame's encoder (scatterStaticsGpu's `frame`).
    uses: [null, null, null, null, null, null, null],
  };
}

function grow(state, current, bytes, label) {
  if (current !== null && current.size >= bytes) return current;
  if (current !== null) current.destroy();
  let size = 256;
  while (size < bytes) size *= 2;
  state.groupStatics = null;
  state.groupPoses = null;
  return state.device.createBuffer({ label, size, usage: USAGE.STORAGE | USAGE.COPY_DST });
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
 * @param {{ encoderFor(resources: GPUBuffer[]): GPUCommandEncoder|null }|null} [frame]
 */
export function scatterPosesGpu(state, poses, records, count, block, frame = null) {
  const n = count > 0 ? count | 0 : 0;
  if (n === 0) return;
  const { device } = state;
  const queue = device.queue;
  state.poseRecords = grow(state, state.poseRecords, n * GPU_KEYED_POSE_RECORD_WORDS * 4, 'weed-poses-records');
  if (state.groupPoses !== poses) {
    state.groupPoses = poses;
    state.poseGroup = device.createBindGroup({
      layout: state.poses.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: poses } },
        { binding: 1, resource: { buffer: state.poseRecords } },
        { binding: 2, resource: { buffer: state.poseParams } },
      ],
    });
  }
  queue.writeBuffer(state.poseRecords, 0, records.buffer, records.byteOffset, n * GPU_KEYED_POSE_RECORD_WORDS * 4);
  const c = state.count;
  c[0] = n;
  c[1] = (block >>> 2) >>> 0;
  c[2] = 0;
  c[3] = 0;
  queue.writeBuffer(state.poseParams, 0, c.buffer, 0, 16);
  let shared = null;
  if (frame !== null) {
    const uses = state.poseUses;
    uses[0] = poses;
    uses[1] = state.poseRecords;
    uses[2] = state.poseParams;
    shared = frame.encoderFor(uses);
  }
  const encoder = shared !== null ? shared : device.createCommandEncoder({ label: 'weed-poses-scatter' });
  const pass = encoder.beginComputePass({ label: 'weed-poses-scatter' });
  pass.setPipeline(state.poses);
  pass.setBindGroup(0, state.poseGroup);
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
 * @param {{ encoderFor(resources: GPUBuffer[]): GPUCommandEncoder|null }|null} [frame]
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
  state.rowUpdates = grow(state, state.rowUpdates, Math.max(n, 1) * GPU_KEYED_ROW_WORDS * 4, 'weed-statics-updates');
  state.texUpdates = grow(state, state.texUpdates, Math.max(nt, 1) * GPU_KEYED_TEX_WORDS * 4, 'weed-statics-tex-updates');
  state.tintUpdates = grow(state, state.tintUpdates, Math.max(nw, 1) * GPU_KEYED_TINT_WORDS * 4, 'weed-statics-tint-updates');
  if (state.groupStatics !== statics) {
    state.groupStatics = statics;
    state.rowGroup = device.createBindGroup({
      layout: state.rows.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: statics } },
        { binding: 1, resource: { buffer: state.rowUpdates } },
        { binding: 2, resource: { buffer: state.rowParams } },
      ],
    });
    state.texGroup = device.createBindGroup({
      layout: state.tex.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: statics } },
        { binding: 1, resource: { buffer: state.texUpdates } },
        { binding: 2, resource: { buffer: state.texParams } },
      ],
    });
    state.tintGroup = device.createBindGroup({
      layout: state.tint.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: statics } },
        { binding: 1, resource: { buffer: state.tintUpdates } },
        { binding: 2, resource: { buffer: state.tintParams } },
      ],
    });
  }
  const c = state.count;
  if (n > 0) {
    queue.writeBuffer(state.rowUpdates, 0, updates.buffer, updates.byteOffset, n * GPU_KEYED_ROW_WORDS * 4);
    c[0] = n;
    queue.writeBuffer(state.rowParams, 0, c.buffer, 0, 16);
  }
  if (nt > 0) {
    queue.writeBuffer(state.texUpdates, 0, texUpdates.buffer, texUpdates.byteOffset, nt * GPU_KEYED_TEX_WORDS * 4);
    c[0] = nt;
    queue.writeBuffer(state.texParams, 0, c.buffer, 0, 16);
  }
  if (nw > 0) {
    queue.writeBuffer(state.tintUpdates, 0, tintUpdates.buffer, tintUpdates.byteOffset, nw * GPU_KEYED_TINT_WORDS * 4);
    c[0] = nw;
    queue.writeBuffer(state.tintParams, 0, c.buffer, 0, 16);
  }
  let shared = null;
  if (frame !== null) {
    const uses = state.uses;
    uses[0] = statics;
    uses[1] = state.rowUpdates;
    uses[2] = state.rowParams;
    uses[3] = state.texUpdates;
    uses[4] = state.texParams;
    uses[5] = state.tintUpdates;
    uses[6] = state.tintParams;
    shared = frame.encoderFor(uses);
  }
  const encoder = shared !== null ? shared : device.createCommandEncoder({ label: 'weed-statics-scatter' });
  const pass = encoder.beginComputePass({ label: 'weed-statics-scatter' });
  if (n > 0) {
    pass.setPipeline(state.rows);
    pass.setBindGroup(0, state.rowGroup);
    pass.dispatchWorkgroups(Math.ceil(n / WORKGROUP));
  }
  if (nt > 0) {
    pass.setPipeline(state.tex);
    pass.setBindGroup(0, state.texGroup);
    pass.dispatchWorkgroups(Math.ceil(nt / WORKGROUP));
  }
  if (nw > 0) {
    pass.setPipeline(state.tint);
    pass.setBindGroup(0, state.tintGroup);
    pass.dispatchWorkgroups(Math.ceil(nw / WORKGROUP));
  }
  pass.end();
  if (shared !== null) return;
  state.submit[0] = encoder.finish();
  queue.submit(state.submit);
  state.submit[0] = null;
}
