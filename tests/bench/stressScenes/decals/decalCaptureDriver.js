import WEED from '/src/index.js';

const { GameObject, Decal, enums } = WEED;
const { DECAL_STAMPS_BLEND_MODE } = enums;

/** Every stamp of the burst. */
const STAMPS = 1536;
/**
 * `?perTick=`: the stamps a tick (default 128, the burst in 12 ticks). A few a tick leave Pixi a small changed part of
 * each tile to upload (E-202b), many a tick the whole tile.
 */
const STAMPS_PER_TICK = (() => {
  const n = Number(new URLSearchParams(globalThis.location?.search || '').get('perTick'));
  return Number.isInteger(n) && n > 0 ? n : 128;
})();
const TICKS = Math.ceil(STAMPS / STAMPS_PER_TICK);
const WORLD_W = 1920;
const WORLD_H = 1080;

/**
 * A fixed, seeded burst of Decal.stamp calls in the first TICKS ticks, then nothing: a still picture of a decal floor
 * (every tile of the world stamped), for byte-for-byte captures (compareCaptures.mjs).
 */
export class DecalCaptureDriver extends GameObject {
  static components = [];

  onSpawned({ seed = 0xdeca1 } = {}) {
    this.x = -10000;
    this.y = -10000;
    this._a = seed >>> 0;
    this._ticks = 0;
    this._sink = 0;
  }

  _rng() {
    let a = this._a;
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    this._a = a;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  tick() {
    if (this._ticks >= TICKS) return;
    this._ticks++;
    let sink = this._sink;
    for (let i = 0, n = Math.min(STAMPS_PER_TICK, STAMPS - (this._ticks - 1) * STAMPS_PER_TICK); i < n; i++) {
      const x = this._rng() * WORLD_W;
      const y = this._rng() * WORLD_H;
      const scale = 0.4 + this._rng() * 1.6;
      const alpha = 0.4 + this._rng() * 0.6;
      const tint = ((this._rng() * 0xffffff) | 0) >>> 0;
      sink += Decal.stamp({
        texture: 'blood',
        x,
        y,
        scaleX: scale,
        scaleY: scale,
        tint,
        alpha,
        blendMode: i % 3 === 0 ? DECAL_STAMPS_BLEND_MODE.multiply : DECAL_STAMPS_BLEND_MODE.normal,
      });
    }
    this._sink = sink;
  }
}
