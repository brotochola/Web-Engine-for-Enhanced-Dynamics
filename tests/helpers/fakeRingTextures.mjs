import { TextureSource } from '../../src/vendor/pixi.min.js';

/** The GPU particles' WebGL textures (gpuRingArray.js RingTextures) without a context: what was made, and what was sent to each. */
export function fakeRingTextures() {
  return {
    sent: [],
    made: [],
    allocated: [],
    make(shape, items, label) {
      const source = new TextureSource({ width: 1, height: 1, label });
      this.made.push(source);
      return source;
    },
    allocate(source) {
      this.allocated.push(source.label.split('-').at(-1));
    },
    send(source, shape, bits, from, n) {
      this.sent.push([source.label.split('-').at(-1), from, n]);
    },
  };
}
