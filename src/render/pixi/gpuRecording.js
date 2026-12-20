/**
 * F2: the renderer's GPU recording, moved out of pixiWorker.js as it was: the float data textures' texels (E-259: a
 * texture this source holds is written in place), WebGL's integer record textures (E-157: the keyed statics, the poses,
 * the clip table, the decorations' copy, filled with raw GL), and the keyed batches' sends (E-177, E-187, DX-ONEPATH: the
 * statics' and poses' scatters, a draw on WebGL and a compute pass in the frame's encoder on WebGPU, and the ranges and
 * blocks written on WebGPU's queue). Its input is what the batches and the renderer's other parts hand it; its state the
 * scatters' GL objects and pipelines, the record textures' helper and the float textures held. What it reads of the
 * worker (its renderer, its backend, the frame's encoder) goes through `this.worker`.
 */

import { TextureSource } from '../../vendor/pixi.min.js';
import { POSE_BLOCKS } from '../gpuQueueLayout.js';
import { writeRgba32Float } from '../webgpu/pinGpuTexture.js';
import { createStaticsScatterGl, scatterPosesGl, scatterStaticsGl } from '../webgl/staticsScatterGl.js';
import { createStaticsScatterGpu, scatterPosesGpu, scatterStaticsGpu } from '../webgpu/staticsScatterGpu.js';
import { WEBGPU_DEFAULT_STORAGE_BINDING } from '../rendererBackend.js';

export class PixiGpuRecording {
  /** @param {object} worker the PixiRenderer that owns this (its renderer, its backend and the frame's encoder) */
  constructor(worker) {
    this.worker = worker;
    // WebGL: the record textures' helper (textureOps: the keyed statics, the poses, the clip table, the decorations' copy),
    // made on its first use.
    this._textureOps = null;
    // The statics scatter's GL objects (scatterStaticsGl), made on its first call or at load (makeScatters).
    this._scatterGl = null;
    // E-187: the keyed statics scatter's pipelines and buffers on WebGPU (staticsScatterGpu.js), made on first use.
    this._scatterGpu = null;
    // E-259: each float data source's GL texture once allocated, and its size: later uploads are a texSubImage2D on it.
    this._floatTexHeld = new WeakMap();
  }

  /**
   * E-162, E-187, E-567: a keyed batch's statics helper on WebGPU (its `statics` option): the device's storage binding
   * size, the statics' scatter, the poses' blocks and scatter, a range of a buffer from its data.
   */
  staticsGpu() {
    return {
      maxStorageBytes: this.worker.pixiApp?.renderer?.gpu?.device?.limits?.maxStorageBufferBindingSize ?? WEBGPU_DEFAULT_STORAGE_BINDING,
      scatter: (source, updates, count, width, height, texUpdates, texCount, tintUpdates, tintCount) =>
        this.scatterStaticsGpu(source, updates, count, texUpdates, texCount, tintUpdates, tintCount),
      writeBlocks: (source, data, block, rows) => this.writeBlocksGpu(source, data, block, rows),
      // DX-ONEPATH: a by-row batch's changed pose quads into its pose buffer, and a range of a buffer from its data
      // (a dense rewrite of the statics or the poses).
      scatterPoses: (source, records, count, block) => this.scatterPosesGpu(source, records, count, block),
      writeRange: (source, data, byteOffset, bytes) => this.writeRangeGpu(source, data, byteOffset, bytes),
    };
  }

  /**
   * E-177, E-187: the keyed statics scatter's program (WebGL) or compute pipelines (WebGPU), made at load (the
   * first-use programs) as on its first call.
   */
  makeScatters() {
    const renderer = this.worker.pixiApp.renderer;
    if (this.worker._useWebGpu) {
      if (renderer.gpu?.device) this._scatterGpu = createStaticsScatterGpu(renderer.gpu.device);
    } else if (renderer.gl) {
      this._scatterGl = createStaticsScatterGl(renderer.gl);
    }
  }

  /**
   * An rgba32float data texture's texels up (dataTexture.js's rgba32FloatSource), on either backend.
   * @param {string} label the GPUTexture's label on WebGPU
   * @param {number} [columns] see uploadRgba32FloatGl
   * @param {number} [rows] see uploadRgba32FloatGl
   * @returns {boolean} false on WebGPU before it has a device (nothing went up)
   */
  uploadRgba32Float(source, data, width, height, label, columns = width, rows = height) {
    if (this.worker._useWebGpu) {
      const renderer = this.worker.pixiApp?.renderer;
      if (!renderer?.gpu?.device) return false;
      writeRgba32Float(renderer, source, data, width, height, label, columns, rows);
      return true;
    }
    this.uploadRgba32FloatGl(source, data, width, height, columns, rows);
    return true;
  }

  /**
   * @param {number} [columns] E-511: only each row's first `columns` texels changed (the rows of `data` stay `width`
   *   long); a texture this source already holds gets just those
   * @param {number} [rows] OL-4: only the first `rows` rows changed
   */
  uploadRgba32FloatGl(source, data, width, height, columns = width, rows = height) {
    const renderer = this.worker.pixiApp?.renderer;
    const gl = renderer?.gl;
    if (!gl || !source || !data || !renderer?.texture) return;

    // E-259: the texture this source already has, at this size: write its texels in place. source.update() would have
    // Pixi re-specify it (a texImage2D with no data) before ours, and ours re-specified it again: two reallocations a
    // frame, with the sampling parameters set again each time.
    const texSys0 = renderer.texture;
    const held = this._floatTexHeld.get(source);
    if (held !== undefined && held.width === width && held.height === height) {
      const current = typeof texSys0.getGlSource === 'function' ? texSys0.getGlSource(source) : null;
      if (current && current.texture === held.texture) {
        const cols = columns < width ? (columns > 0 ? columns | 0 : 0) : width;
        const high = rows < height ? (rows > 0 ? rows | 0 : 0) : height;
        if (cols === 0 || high === 0) return;
        const prevHeld = gl.getParameter(gl.TEXTURE_BINDING_2D);
        gl.bindTexture(held.target, held.texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        if (gl.UNPACK_FLIP_Y_WEBGL != null) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
        if (gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL != null) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
        if (cols < width) {
          // E-511: the rows' first texels, read from rows `width` long.
          gl.pixelStorei(gl.UNPACK_ROW_LENGTH, width);
          gl.texSubImage2D(held.target, 0, 0, 0, cols, high, gl.RGBA, gl.FLOAT, data);
          gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
        } else {
          gl.texSubImage2D(held.target, 0, 0, 0, width, high, gl.RGBA, gl.FLOAT, data);
        }
        gl.bindTexture(held.target, prevHeld);
        return;
      }
    }

    source.update();

    const texSys = renderer.texture;
    if (typeof texSys.bind === 'function') {
      texSys.bind(source, 0);
    } else if (typeof texSys.bindSource === 'function') {
      texSys.bindSource(source, 0);
    }

    const glSource = typeof texSys.getGlSource === 'function' ? texSys.getGlSource(source) : null;
    const target = glSource?.target || gl.TEXTURE_2D;
    // N-94: the active unit's binding goes back after the upload (texSys.bind leaves the active unit where it was when
    // the source is bound on unit 0 already, and Pixi would draw that unit's texture as the one it last bound there).
    const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
    if (glSource?.texture) {
      gl.bindTexture(target, glSource.texture);
    }

    const internalFormat = gl.RGBA32F != null ? gl.RGBA32F : gl.RGBA;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if (gl.UNPACK_FLIP_Y_WEBGL != null) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    if (gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL != null) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    }

    gl.texImage2D(
      target,
      0,
      internalFormat,
      width,
      height,
      0,
      gl.RGBA,
      gl.FLOAT,
      data
    );
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(target, prev);
    if (glSource?.texture) this._floatTexHeld.set(source, { texture: glSource.texture, target, width, height });
  }

  /**
   * DX-GPUDECO: texels [x0, x0 + texels) of row y of a record texture (`width` texels wide, `rows` high) from `bits`:
   * the decorations' copy sends its parents' rows so (DecorationCopy ops.uploadSpan).
   */
  spanGl(source, bits, width, rows, y, x0, texels) {
    const renderer = this.worker.pixiApp?.renderer;
    const gl = renderer?.gl;
    const texSys = renderer?.texture;
    if (!gl || !texSys || texels <= 0 || y < 0 || y >= rows) return;
    texSys.bind(source, this._textureOps.unit);
    const glSource = texSys.getGlSource(source);
    // N-94: the active unit's binding goes back after the upload (see uploadRgba32FloatGl).
    const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.bindTexture(gl.TEXTURE_2D, glSource.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y, texels, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits, (y * width + x0) * 4);
    gl.bindTexture(gl.TEXTURE_2D, prev);
  }

  /**
   * WebGL's GPU particle record textures (E-157): RGBA32UI, seven texels a record, filled with raw GL as the lookups
   * are. Pixi only binds them: their upload method is 'unknown', so it never sends or reallocates them itself.
   */
  textureOps() {
    if (this._textureOps !== null) return this._textureOps;
    const gl = this.worker.pixiApp?.renderer?.gl;
    this._textureOps = {
      maxSize: gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 0,
      // N-109: the unit an upload binds them in, the last one, where the shader sync puts integer textures
      // (scripts/pixi-stubs/shaderSyncPolyfill.mjs): Pixi's batcher checks units 0 to 15 and drops a draw that finds
      // one there.
      unit: gl ? gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) - 1 : 0,
      make: (bits, width, height, label) => {
        const source = TextureSource.from({
          resource: bits,
          width,
          height,
          format: 'rgba32uint',
          scaleMode: 'nearest',
          addressMode: 'clamp-to-edge',
          autoGenerateMipmaps: false,
          label,
        });
        source.uploadMethodId = 'unknown';
        this.rowsGl(source, bits, width, height, 0, -1);
        return source;
      },
      upload: (source, bits, width, height, y0, rows) => this.rowsGl(source, bits, width, height, y0, rows),
      // E-177: a keyed batch's changed statics into its texture.
      // E-189: and its texture updates.
      // N-521: and its tint updates.
      scatter: (source, updates, count, width, height, texUpdates, texCount, tintUpdates, tintCount) =>
        this.scatterStaticsGl(source, updates, count, width, height, texUpdates, texCount, tintUpdates, tintCount),
      // DX-ONEPATH: a by-row keyed batch's changed pose quads into its pose texture (four blocks of `block` floats).
      scatterPoses: (source, records, count, block) => this.scatterPosesGl(source, records, count, block),
    };
    return this._textureOps;
  }

  /** Rows [y0, y0 + rows) of a record texture from `bits`; rows < 0 allocates it with all of `bits`. */
  rowsGl(source, bits, width, height, y0, rows) {
    const renderer = this.worker.pixiApp?.renderer;
    const gl = renderer?.gl;
    const texSys = renderer?.texture;
    if (!gl || !texSys) return;
    texSys.bind(source, this._textureOps.unit);
    const glSource = texSys.getGlSource(source);
    // N-94: the active unit's binding goes back after the upload (see uploadRgba32FloatGl).
    const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.bindTexture(gl.TEXTURE_2D, glSource.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (rows < 0) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, height, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, width, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits, y0 * width * 4);
    }
    gl.bindTexture(gl.TEXTURE_2D, prev);
  }

  /**
   * E-177: `count` updates of a keyed batch's statics (GPU_KEYED_ROW_WORDS u32 each) into its texture, `width` x
   * `height` (staticsScatterGl.js), the scatter's GL objects made on the first call.
   */
  scatterStaticsGl(source, updates, count, width, height, texUpdates = null, texCount = 0, tintUpdates = null, tintCount = 0) {
    const renderer = this.worker.pixiApp?.renderer;
    const gl = renderer?.gl;
    const texSys = renderer?.texture;
    if (!gl || !texSys || (count <= 0 && texCount <= 0 && tintCount <= 0)) return;
    if (this._scatterGl === null || this._scatterGl.gl !== gl) this._scatterGl = createStaticsScatterGl(gl);
    const texture = texSys.getGlSource(source).texture;
    scatterStaticsGl(this._scatterGl, renderer, texture, updates, count, width, height, texUpdates, texCount,
      tintUpdates, tintCount);
  }

  /**
   * DX-ONEPATH: `count` pose records (GPU_KEYED_POSE_RECORD_WORDS u32 each: a quad of queue rows and its four rows' words
   * of each pose block) of a by-row keyed batch into its pose texture, four blocks of `block` floats (spriteIndexed.js
   * POSE_TEX_TEXELS wide), by staticsScatterGl.js scatterPosesGl, its GL objects made with the statics scatter's.
   */
  scatterPosesGl(source, records, count, block) {
    const renderer = this.worker.pixiApp?.renderer;
    const gl = renderer?.gl;
    const texSys = renderer?.texture;
    if (!gl || !texSys || count <= 0) return;
    if (this._scatterGl === null || this._scatterGl.gl !== gl) this._scatterGl = createStaticsScatterGl(gl);
    const texture = texSys.getGlSource(source).texture;
    scatterPosesGl(this._scatterGl, renderer, texture, records, count, block);
  }

  /**
   * DX-ONEPATH: `count` pose records of a by-row keyed batch into its pose buffer on WebGPU (four blocks of `block` floats):
   * staticsScatterGpu.js scatterPosesGpu, a compute pass in the frame's encoder ahead of the passes that read the poses.
   */
  scatterPosesGpu(source, records, count, block) {
    const renderer = this.worker.pixiApp?.renderer;
    const device = renderer?.gpu?.device;
    if (!device || !renderer.buffer || count <= 0) return;
    if (this._scatterGpu === null || this._scatterGpu.device !== device) {
      this._scatterGpu = createStaticsScatterGpu(device);
    }
    scatterPosesGpu(this._scatterGpu, renderer.buffer.getGPUBuffer(source), records, count, block, this.worker._frameEncoder);
  }

  /**
   * DX-ONEPATH: bytes [byteOffset, byteOffset + bytes) of a storage buffer `source` from the same bytes of `data` (its CPU
   * copy), on the device's queue now, ahead of the frame's passes: a keyed batch's dense rewrite of its statics or poses
   * (Pixi's Buffer.update sends one range from the start).
   */
  writeRangeGpu(source, data, byteOffset, bytes) {
    const renderer = this.worker.pixiApp?.renderer;
    const device = renderer?.gpu?.device;
    if (!device || !renderer.buffer || bytes <= 0) return;
    const gpuBuffer = renderer.buffer.getGPUBuffer(source);
    device.queue.writeBuffer(gpuBuffer, byteOffset, data.buffer, data.byteOffset + byteOffset, bytes);
  }

  /**
   * E-187: `count` updates and `texCount` texture updates of a keyed batch's statics into its storage buffer on WebGPU
   * (staticsScatterGpu.js: a compute pass in the frame's encoder, E-464b, ahead of the passes that read them), the
   * pipelines made on the first call.
   */
  scatterStaticsGpu(source, updates, count, texUpdates = null, texCount = 0, tintUpdates = null, tintCount = 0) {
    const renderer = this.worker.pixiApp?.renderer;
    const device = renderer?.gpu?.device;
    if (!device || !renderer.buffer || (count <= 0 && texCount <= 0 && tintCount <= 0)) return;
    if (this._scatterGpu === null || this._scatterGpu.device !== device) {
      this._scatterGpu = createStaticsScatterGpu(device);
    }
    scatterStaticsGpu(
      this._scatterGpu, renderer.buffer.getGPUBuffer(source), updates, count, texUpdates, texCount, this.worker._frameEncoder,
      tintUpdates, tintCount,
    );
  }

  /**
   * E-567: a keyed batch's pose columns drawn by queue row on WebGPU: the first `rows` floats of each of the POSE_BLOCKS blocks of
   * `block` floats in `data` into the same places of its storage buffer `source`, written on the device's queue now, ahead
   * of the frame's passes (Pixi's Buffer.update sends one range).
   */
  writeBlocksGpu(source, data, block, rows) {
    const renderer = this.worker.pixiApp?.renderer;
    const device = renderer?.gpu?.device;
    if (!device || !renderer.buffer || rows <= 0) return;
    const gpuBuffer = renderer.buffer.getGPUBuffer(source);
    const bytes = rows * 4;
    for (let b = 0; b < POSE_BLOCKS; b++) {
      const at = b * block * 4;
      device.queue.writeBuffer(gpuBuffer, at, data.buffer, data.byteOffset + at, bytes);
    }
  }
}
