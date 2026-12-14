// E-464b: one command encoder a frame on WebGPU.
//
// Pixi makes a command encoder, finishes it and submits it in every render call; the engine makes about ten render calls
// a frame (Predator crowd 2.5 light3d: 9 of Pixi's submits, 0.31 ms of the Pixi worker's frame in encoders, finishes and
// submits on a GTX 1650). With a frame open (beginFrame .. endFrame), every render call records into one encoder, which
// endFrame finishes and submits once, or after a render call once it holds SUBMIT_AFTER_PASSES passes: the GPU starts
// on the frame's first passes while the worker records the rest. Pixi's encoder system calls back here (buildPixi.mjs,
// patchPixiFrameEncoder).
//
// A queue write lands before the next submit's commands. With one submit, a write to a buffer or texture that an earlier
// render call of the frame used would land before that call's commands, where it used to land after them. So the frame
// keeps, for each buffer and texture its commands use (bind groups, vertex and index buffers, attachments), the render
// call that used it first, and a write, a destroy or a map of one used by an earlier call first submits what the frame
// holds (a flush): between passes the encoder as it is; with a pass open, the pass is ended, submitted and begun again on
// the same target with its contents loaded and its state set again (a split). Pixi writes uniforms when a draw syncs
// them, before the draw's commands, so a split falls before the first draw that reads the new bytes, as the old submit
// boundary did. Another encoder's submit (the statics scatter, Pixi's mipmaps) flushes the frame first too, but not with
// a pass open: work submitted inside a render call is for a resource that call starts to use (counted in `early`).
// Pixi's uniform batch, which every render call rewrote from offset 0, keeps its offsets for the whole frame instead and
// uploads only the bytes a call added, which no command has used: those writes skip the check (writeUnused).
// Pixi writes a uniform group that is not static at every draw that syncs it, its bytes changed or not: a small write to
// a uniform buffer whose bytes repeat the last ones written there is dropped, where it would have split the frame (the
// buffer holds them already; no pass writes a uniform buffer).
//
// The queue's methods are wrapped on the device's own queue; a buffer's or texture's destroy and a buffer's map, which no
// queue sees, on their prototypes (installed once per worker): a destroyed buffer in a submitted command buffer fails the
// whole submit.

import { onSceneReset } from '../../util/sceneReset.js';

/** Pixi's CLEAR.NONE: a pass begun again keeps its attachments' contents. */
const CLEAR_NONE = 0;
const SLOTS = 16;
// GPUBufferUsage's UNIFORM and STORAGE (Node has no WebGPU globals).
const USAGE_UNIFORM = 0x40;
const USAGE_STORAGE = 0x80;
/** The largest write to a uniform buffer whose bytes are kept, to drop a repeat of them. */
const KEPT_BYTES = 256;
/**
 * After a render call, the frame's encoder is submitted once it holds this many passes. With one submit at the frame's
 * end a GPU-bound integrated GPU started the frame late: Predator crowd 2.5 light3d on the Radeon (Vega, Ryzen 7 4800H,
 * Chromium, WebGPU) drew 2.0 % fewer frames, 4 of 4 pairs. Every 4 passes: 2 to 4 submits a frame there.
 */
export const SUBMIT_AFTER_PASSES = 4;

/** True when `bytes[start .. start + length)` equals the first `length` of `kept`. */
function sameBytes(kept, bytes, start, length) {
  for (let i = 0; i < length; i++) if (kept[i] !== bytes[start + i]) return false;
  return true;
}

/**
 * A GPU buffer's or texture's use: the submit window and the render call that first used it in that window. One a
 * resource, kept across submits (N-158: a map cleared at each submit grew its table again from empty, about 830 B a
 * frame of BunnyMark on WebGPU); a stamp of an older window is no use.
 */
class UseStamp {
  constructor() {
    this.window = 0;
    this.call = 0;
  }
}

/** The open frame of this worker, for the prototype wrappers (one Pixi renderer a worker). */
let liveFrame = null;
let prototypesWrapped = false;

// N-666: the scene ends, and its renderer's open frame (its device and queue) goes with it. Not prototypesWrapped: the
// wrappers stay on the prototypes, a realm's.
onSceneReset(() => {
  liveFrame = null;
});

function wrapPrototypes() {
  if (prototypesWrapped || typeof GPUBuffer === 'undefined' || typeof GPUTexture === 'undefined') return;
  prototypesWrapped = true;
  const BP = GPUBuffer.prototype;
  const TP = GPUTexture.prototype;
  const bufferDestroy = BP.destroy;
  const bufferMap = BP.mapAsync;
  const textureDestroy = TP.destroy;
  BP.destroy = function destroy() {
    if (liveFrame !== null && liveFrame.active) liveFrame.touch(this);
    return bufferDestroy.call(this);
  };
  BP.mapAsync = function mapAsync() {
    if (liveFrame !== null && liveFrame.active) liveFrame.touch(this);
    return bufferMap.apply(this, arguments);
  };
  TP.destroy = function destroy() {
    if (liveFrame !== null && liveFrame.active) liveFrame.touch(this);
    return textureDestroy.call(this);
  };
}

export class FrameEncoder {
  constructor() {
    this.renderer = null;
    this.device = null;
    this.queue = null;
    /** Between beginFrame and endFrame: render calls record into one encoder. */
    this.active = false;
    /** Render calls begun (never reset: a use's call is compared with the current one). */
    this.call = 0;
    this.inCall = false;
    /** GPU buffer or texture -> its UseStamp: the render call that first used it since the last submit, this window's. */
    this.used = new WeakMap();
    /** Resources this window's stamps hold (none: nothing of the frame's is held unsubmitted). */
    this.usedCount = 0;
    /** Submits so far (a stamp: a bind group's resources are entered once a submit). */
    this.window = 1;
    /** Pixi's GpuBindGroupEntry -> the window it was entered in, and -> its buffers and textures. */
    this.entryWindow = new WeakMap();
    this.entryResources = new WeakMap();
    this.submitList = [null];
    this.stencilReference = 0;
    this.stencilSetInPass = false;
    // A split's copy of the pass's state.
    this.splitVertex = new Array(SLOTS).fill(null);
    this.splitGroups = new Array(SLOTS).fill(null);
    this.splitPrograms = new Array(SLOTS).fill(null);
    /** Uniform buffer -> its last small write ({ offset, size, bytes }); a write's source -> a byte view of it. */
    this.lastWrites = new WeakMap();
    this.sourceBytes = new WeakMap();
    /** Counts since bind: frames ended, submits, flushes, splits, work submitted early (inside a pass), repeats dropped. */
    this.frames = 0;
    this.submits = 0;
    this.flushes = 0;
    this.splits = 0;
    this.early = 0;
    this.repeats = 0;
    /** Passes begun since the last submit; submits made after a render call for them (SUBMIT_AFTER_PASSES). */
    this.passesHeld = 0;
    this.passSubmits = 0;
  }

  /**
   * Attach to a WebGPU renderer (its encoder system's weedFrame) and wrap its device's queue; again when Pixi has a new
   * device (beginFrame checks).
   * @param {object} renderer Pixi's WebGPURenderer
   */
  bind(renderer) {
    const device = renderer?.gpu?.device;
    if (!device || !renderer.encoder) return;
    this.renderer = renderer;
    this.device = device;
    this.queue = device.queue;
    renderer.encoder.weedFrame = this;
    this.active = false;
    this.usedCount = 0;
    this.window++;
    liveFrame = this;
    wrapPrototypes();
    const frame = this;
    const queue = device.queue;
    const QP = Object.getPrototypeOf(queue);
    // Resolved from the prototype at each call, so a recorder that wraps it later still sees every call.
    queue.writeBuffer = function writeBuffer(buffer, bufferOffset, data, dataOffset, size) {
      if (frame.writeRepeats(buffer, bufferOffset, data, dataOffset, size)) return undefined;
      return QP.writeBuffer.apply(this, arguments);
    };
    queue.writeTexture = function writeTexture(destination) {
      if (frame.active) frame.touch(destination.texture);
      return QP.writeTexture.apply(this, arguments);
    };
    queue.copyExternalImageToTexture = function copyExternalImageToTexture(source, destination) {
      if (frame.active) frame.touch(destination.texture);
      return QP.copyExternalImageToTexture.apply(this, arguments);
    };
    queue.submit = function submit(commandBuffers) {
      if (frame.active && commandBuffers !== frame.submitList) frame.otherSubmit();
      return QP.submit.apply(this, arguments);
    };
  }

  /** The frame's render calls record into one encoder from here on. */
  beginFrame() {
    const renderer = this.renderer;
    if (renderer === null) return;
    if (renderer.gpu?.device !== this.device) this.bind(renderer);
    this.active = true;
  }

  /** Submit what the frame recorded (a frame that threw too: endFrame twice is once). */
  endFrame() {
    if (!this.active) return;
    this.inCall = false;
    this._submit();
    this.active = false;
    this.frames++;
    this.renderer.renderPipes.uniformBatch?.weedReset();
  }

  // Pixi's encoder system calls these (patchPixiFrameEncoder).

  /** A render call starts: true when it records into the frame's encoder (Pixi then makes none). */
  renderStart() {
    if (!this.active) return false;
    // The uniform batch holds twice what one render call may write: past half, it is submitted and starts again.
    const batch = this.renderer.renderPipes.uniformBatch?._batchBuffer;
    if (batch && batch.byteIndex * 2 > batch.data.length * 4) {
      this._submit();
      this.renderer.renderPipes.uniformBatch.weedReset();
    }
    this.call++;
    this.inCall = true;
    return this.renderer.encoder.commandEncoder !== null;
  }

  /** A render call ends: true when Pixi submits nothing (the frame does, here once it holds enough passes, or at its end). */
  postrender() {
    if (!this.active) return false;
    this.inCall = false;
    if (this.passesHeld >= SUBMIT_AFTER_PASSES) {
      this.passSubmits++;
      this._submit();
    }
    return true;
  }

  /** A pass was begun: its attachments are used. */
  passBegun() {
    this.stencilSetInPass = false;
    if (!this.active) return;
    this.passesHeld++;
    const target = this.renderer.renderTarget.renderTarget;
    if (!target) return;
    const textures = this.renderer.texture;
    const colors = target.colorTextures;
    for (let i = 0; i < colors.length; i++) {
      const source = colors[i];
      // The canvas's texture is new each frame and nothing writes it from the queue.
      if (source && !source._gpuContext) this._use(textures.getGpuSource(source));
    }
    const depth = target.depthStencilTexture;
    if (depth) this._use(textures.getGpuSource(depth));
  }

  stencilSet(reference) {
    this.stencilReference = reference;
    this.stencilSetInPass = true;
  }

  /**
   * The frame's command encoder for a pass of the engine's own between render calls (the statics scatter's compute
   * pass), its `resources` (what the pass reads and writes) entered as used; null with no frame open or a render pass
   * open: the caller then makes and submits an encoder of its own, as without a frame.
   * @param {Array<GPUBuffer|GPUTexture|null>} resources
   * @returns {GPUCommandEncoder|null}
   */
  encoderFor(resources) {
    if (!this.active) return null;
    const encoder = this.renderer.encoder;
    if (encoder._passEncoder !== null) return null;
    if (encoder.commandEncoder === null) {
      encoder.commandFinished = new Promise((resolve) => {
        encoder._resolveCommandFinished = resolve;
      });
      encoder.commandEncoder = this.device.createCommandEncoder();
    }
    for (let i = 0; i < resources.length; i++) this._use(resources[i]);
    return encoder.commandEncoder;
  }

  /** @param {object} buffer a Pixi Buffer bound as a vertex or index buffer */
  useBuffer(buffer) {
    if (!this.active) return;
    this._use(this.renderer.buffer.getGPUBuffer(buffer));
  }

  /** @param {object} bindGroup a Pixi BindGroup just bound (its _gpuEntry is the GPU bind group's) */
  useBindGroup(bindGroup) {
    if (!this.active) return;
    const entry = bindGroup._gpuEntry;
    if (!entry || this.entryWindow.get(entry) === this.window) return;
    this.entryWindow.set(entry, this.window);
    let list = this.entryResources.get(entry);
    if (list === undefined) {
      list = this._resourcesOf(bindGroup);
      this.entryResources.set(entry, list);
    }
    for (let i = 0; i < list.length; i++) this._use(list[i]);
  }

  /** A write of bytes no command of the frame has used (Pixi's uniform batch): no check. */
  writeUnused(gpuBuffer, offset, data, dataOffset, size) {
    this.lastWrites.delete(gpuBuffer);
    Object.getPrototypeOf(this.queue).writeBuffer.call(this.queue, gpuBuffer, offset, data, dataOffset, size);
  }

  // The checks.

  /**
   * Before queue.writeBuffer (its arguments): true when the write is dropped, its bytes those the uniform buffer holds
   * there already, where it would submit the frame first; else the check of touch. Every small write to a uniform
   * buffer is kept, in a frame or not, so the bytes compared are the buffer's.
   */
  writeRepeats(buffer, bufferOffset, data, dataOffset, size) {
    const usage = buffer.usage | 0;
    if ((usage & USAGE_UNIFORM) === 0 || (usage & USAGE_STORAGE) !== 0 || !data) {
      if (this.active) this.touch(buffer);
      return false;
    }
    let source = data;
    let start = dataOffset ? +dataOffset : 0;
    let length;
    if (ArrayBuffer.isView(data)) {
      const element = data.BYTES_PER_ELEMENT || 1;
      source = data.buffer;
      start = data.byteOffset + start * element;
      length = size !== undefined ? size * element : data.byteLength - (start - data.byteOffset);
    } else {
      length = size !== undefined ? +size : data.byteLength - start;
    }
    const offset = bufferOffset ? +bufferOffset : 0;
    if (length > KEPT_BYTES) {
      this.lastWrites.delete(buffer);
      if (this.active) this.touch(buffer);
      return false;
    }
    let bytes = this.sourceBytes.get(source);
    if (bytes === undefined) {
      bytes = new Uint8Array(source);
      this.sourceBytes.set(source, bytes);
    }
    let last = this.lastWrites.get(buffer);
    if (this.active && this._hazard(buffer)) {
      if (last !== undefined && last.offset === offset && last.size === length && sameBytes(last.bytes, bytes, start, length)) {
        this.repeats++;
        return true;
      }
      this._resolve();
    }
    if (last === undefined) {
      last = { offset: 0, size: 0, bytes: new Uint8Array(KEPT_BYTES) };
      this.lastWrites.set(buffer, last);
    }
    last.offset = offset;
    last.size = length;
    const kept = last.bytes;
    for (let i = 0; i < length; i++) kept[i] = bytes[start + i];
    return false;
  }

  /** Before a write, a destroy or a map of `resource`: submit first when an earlier render call of the frame used it. */
  touch(resource) {
    if (this._hazard(resource)) this._resolve();
  }

  /** True when a render call before this one (or this one, between calls) used `resource` since the last submit. */
  _hazard(resource) {
    const stamp = this.used.get(resource);
    return stamp !== undefined && stamp.window === this.window && stamp.call < (this.inCall ? this.call : this.call + 1);
  }

  _resolve() {
    if (this.renderer.encoder._passEncoder !== null) this._split();
    else this._flush();
  }

  /** Another encoder is submitted: the frame's commands go first, unless a pass is open (see the header). */
  otherSubmit() {
    if (this.usedCount === 0 || this.renderer.encoder.commandEncoder === null) return;
    if (this.renderer.encoder._passEncoder !== null) {
      this.early++;
      return;
    }
    this._flush();
  }

  _use(resource) {
    if (!resource) return;
    let stamp = this.used.get(resource);
    if (stamp === undefined) {
      stamp = new UseStamp();
      this.used.set(resource, stamp);
    }
    if (stamp.window === this.window) return;
    stamp.window = this.window;
    stamp.call = this.call;
    this.usedCount++;
  }

  /** The GPU buffers and textures of a Pixi BindGroup's resources (its samplers hold neither). */
  _resourcesOf(bindGroup) {
    const out = [];
    const buffers = this.renderer.buffer;
    const textures = this.renderer.texture;
    const keys = bindGroup._resourceKeys;
    const resources = bindGroup.resources;
    for (let i = 0; i < keys.length; i++) {
      const r = resources[keys[i]];
      if (!r) continue;
      const type = r._resourceType;
      if (type === 'uniformGroup') {
        if (r.buffer) out.push(buffers.getGPUBuffer(r.buffer));
      } else if (type === 'buffer') out.push(buffers.getGPUBuffer(r));
      else if (type === 'bufferResource') out.push(buffers.getGPUBuffer(r.buffer));
      else if (type === 'textureSource') out.push(textures.getGpuSource(r));
      else if (type === 'textureView') out.push(textures.getGpuSource(r.source));
    }
    return out;
  }

  /**
   * Finish and submit the open encoder (none open: nothing); in a render call or for a split, a new one for the rest.
   * @param {boolean} [reopen] a split: the pass is begun again on a new encoder
   */
  _submit(reopen = false) {
    const encoder = this.renderer.encoder;
    if (encoder.commandEncoder !== null) {
      // The batch's bytes of the render call recording now go up first: its earlier draws read them.
      this.renderer.renderPipes.uniformBatch?.weedUpload();
      if (encoder._passEncoder !== null) this.renderer.renderTarget.adaptor.finishRenderPass();
      this.submitList[0] = encoder.commandEncoder.finish();
      Object.getPrototypeOf(this.queue).submit.call(this.queue, this.submitList);
      this.submitList[0] = null;
      encoder._resolveCommandFinished?.();
      encoder.commandEncoder = null;
      this.submits++;
      if (this.inCall || reopen) {
        encoder.commandFinished = new Promise((resolve) => {
          encoder._resolveCommandFinished = resolve;
        });
        encoder.commandEncoder = this.device.createCommandEncoder();
      }
    }
    this.usedCount = 0;
    this.window++;
    this.passesHeld = 0;
  }

  _flush() {
    this.flushes++;
    this._submit();
  }

  /** Submit with a pass open: end it, submit, and begin it again where it was, with the pass's state set again. */
  _split() {
    const renderer = this.renderer;
    const encoder = renderer.encoder;
    const adaptor = renderer.renderTarget.adaptor;
    const open = adaptor._activePass;
    if (!open) {
      // A pass the render target system did not begin cannot be begun again: the write lands early.
      this.early++;
      return;
    }
    const pipeline = encoder._boundPipeline;
    const index = encoder._boundIndexBuffer;
    const vertex = this.splitVertex;
    const groups = this.splitGroups;
    const programs = this.splitPrograms;
    for (let i = 0; i < SLOTS; i++) {
      vertex[i] = encoder._boundVertexBuffer[i];
      const slot = encoder._boundBindGroup[i];
      groups[i] = slot.bindGroup;
      programs[i] = slot.program;
    }
    const stencil = this.stencilSetInPass;
    const reference = this.stencilReference;
    this.splits++;
    this._submit(true);
    adaptor.startRenderPass(open.renderTarget, CLEAR_NONE, undefined, renderer.renderTarget.viewport, open.mipLevel, open.layer);
    if (pipeline) encoder.setPipeline(pipeline);
    for (let i = 0; i < SLOTS; i++) {
      if (vertex[i]) encoder._setVertexBuffer(i, vertex[i]);
      vertex[i] = null;
    }
    if (index) encoder._setIndexBuffer(index);
    for (let i = 0; i < SLOTS; i++) {
      if (groups[i]) encoder.setBindGroup(i, groups[i], programs[i]);
      groups[i] = null;
      programs[i] = null;
    }
    if (stencil) encoder.setStencilReference(reference);
  }
}
