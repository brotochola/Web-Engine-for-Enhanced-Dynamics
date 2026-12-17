// A GPU particle ring's array on the GPU, its words or its recipes (gpuParticleLayout.js), sent as its items are
// published and read whole by the vertex shader: a storage buffer on WebGPU, an integer texture on WebGL, which the shader
// fetches by the item's number (instance attributes cost ANGLE's D3D11 a copy of every drawn item, E-157).

import { Buffer, BufferUsage, TextureSource } from '../vendor/pixi.min.js';
import { GPU_RECIPE_ROW_SHIFT, GPU_RECIPE_TEXELS, GPU_WORD_ROW_SHIFT } from '../util/gpuParticleLayout.js';

/** How an array lies in a texture: `texels` an item of `channels` words, `1 << rowShift` items a row. */
export const WORDS_SHAPE = Object.freeze({ format: 'r32uint', channels: 1, texels: 1, rowShift: GPU_WORD_ROW_SHIFT });
export const RECIPES_SHAPE = Object.freeze({ format: 'rgba32uint', channels: 4, texels: GPU_RECIPE_TEXELS, rowShift: GPU_RECIPE_ROW_SHIFT });

/** Pixi's WebGL2 renderer as the ring arrays need it: textures bound, allocated and filled past Pixi's own uploads. */
export class RingTextures {
  /** @param {object} renderer Pixi's WebGL renderer */
  constructor(renderer) {
    this._gl = renderer.gl;
    this._textures = renderer.texture;
    // N-109: the last unit, where the shader sync puts integer textures (scripts/pixi-stubs/shaderSyncPolyfill.mjs):
    // Pixi's batcher checks units 0 to 15 and drops a draw that finds one there.
    this._unit = this._gl.getParameter(this._gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) - 1;
  }

  /**
   * A texture for `items` items (a power of two), its storage one texel until `allocate` (E-647: a ring whose thread never
   * emits, such as most logic workers', holds none: about 9.5 MB a ring at 100 000 particles).
   */
  make(shape, items, label) {
    const gl = this._gl;
    const row = Math.min(items, 1 << shape.rowShift);
    const width = row * shape.texels;
    const height = items / row;
    const source = new TextureSource({
      width, height, format: shape.format, scaleMode: 'nearest', addressMode: 'clamp-to-edge', autoGenerateMipmaps: false, label,
    });
    source.uploadMethodId = 'unknown';
    this._bound(source, () => {
      this._storage(shape, 1, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    });
    return source;
  }

  /** `source`'s whole storage (its width and height as made), empty; before its first `send`. */
  allocate(source, shape) {
    this._bound(source, () => this._storage(shape, source.width, source.height));
  }

  /** The bound texture's storage, empty. */
  _storage(shape, width, height) {
    const gl = this._gl;
    const single = shape.channels === 1;
    gl.texImage2D(gl.TEXTURE_2D, 0, single ? gl.R32UI : gl.RGBA32UI, width, height, 0, single ? gl.RED_INTEGER : gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
  }

  /** Items [from, from + n) of `bits` into their texels of `source`, and no other: the rest may be half written. */
  send(source, shape, bits, from, n) {
    // N-158: every frame a ring sends, so no closure over its arguments (`_bound`'s form, for the rare calls).
    const gl = this._gl;
    const before = this._bind(source);
    texRangeGl(gl, shape, bits, from, n);
    gl.bindTexture(gl.TEXTURE_2D, before);
  }

  /** `work` with `source` bound and the unpack state at its defaults; the binding goes back after it (N-94). */
  _bound(source, work) {
    const before = this._bind(source);
    work();
    this._gl.bindTexture(this._gl.TEXTURE_2D, before);
  }

  /** Binds `source` with the unpack state at its defaults; returns the binding to put back. */
  _bind(source) {
    const gl = this._gl;
    this._textures.bind(source, this._unit);
    const before = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.bindTexture(gl.TEXTURE_2D, this._textures.getGlSource(source).texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    return before;
  }
}

/** Items [from, from + n) of `bits` into the bound texture: the rest of a row, the whole rows, the start of the last. */
export function texRangeGl(gl, shape, bits, from, n) {
  const { rowShift, texels, channels } = shape;
  const row = 1 << rowShift;
  const format = channels === 1 ? gl.RED_INTEGER : gl.RGBA_INTEGER;
  const end = from + n;
  for (let at = from; at < end;) {
    const column = at & (row - 1);
    const whole = column === 0 ? (end - at) >> rowShift : 0;
    const items = whole > 0 ? whole << rowShift : Math.min(end - at, row - column);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, column * texels, at >> rowShift, (whole > 0 ? row : items) * texels, whole > 0 ? whole : 1,
      format, gl.UNSIGNED_INT, bits, at * texels * channels);
    at += items;
  }
}

export class GpuRingArray {
  /**
   * @param {Uint32Array} bits the ring's array, as it is in the shared memory or the renderer's own
   * @param {object} shape WORDS_SHAPE or RECIPES_SHAPE
   * @param {string} label
   * @param {RingTextures|null} textures WebGL's; null: WebGPU, a storage buffer
   */
  constructor(bits, shape, label, textures) {
    this._bits = bits;
    this._shape = shape;
    this._textures = textures;
    this._itemWords = shape.texels * shape.channels;
    this._items = bits.length / this._itemWords;
    /** Whether the texture has its storage (E-647: from the ring's first send on); a buffer has it from the start. */
    this.allocated = textures === null;
    /** What the shaders bind. */
    this.source = textures !== null
      ? textures.make(shape, this._items, label)
      : new Buffer({ data: bits, label, usage: BufferUsage.STORAGE | BufferUsage.COPY_DST });
    // A layer that shows nothing for a minute keeps it: what it holds is not sent again.
    this.source.autoGarbageCollect = false;
    // E-660: the buffer is made at its first bind with only the bytes sent so far, [first, end) (none: first past end),
    // not the whole array mapped and copied (scripts/buildPixi.mjs patchPixiSentRange).
    if (textures === null) this.source.weedSent = Uint32Array.of(0xffffffff, 0);
  }

  /** Items from absolute count `first` on, `n` of them, to the GPU: two pieces across the ring's end. */
  send(first, n) {
    if (n === 0) return;
    const from = first & (this._items - 1);
    const head = Math.min(n, this._items - from);
    this._sendPiece(from, head);
    if (n > head) this._sendPiece(0, n - head);
  }

  _sendPiece(from, n) {
    if (this._textures !== null) {
      if (!this.allocated) {
        this._textures.allocate(this.source, this._shape);
        this.allocated = true;
      }
      this._textures.send(this.source, this._shape, this._bits, from, n);
      return;
    }
    const bytes = this._itemWords * 4;
    const first = from * bytes;
    const end = first + n * bytes;
    const sent = this.source.weedSent;
    if (first < sent[0]) sent[0] = first;
    if (end > sent[1]) sent[1] = end;
    this.source.update(n * bytes, first);
  }

  destroy() {
    this.source.destroy();
  }
}
