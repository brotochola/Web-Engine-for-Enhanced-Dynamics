const { GameObject, Decal, Camera, enums } = WEED;
const { DECAL_STAMPS_BLEND_MODE } = enums;

/** Stamps a tick, in the camera's view and a little ahead of it. */
const STAMPS_PER_TICK = 48;
/** How far ahead of the view's centre the stamps reach, world px (the view at zoom 1 is 1 280 px wide). */
const AHEAD_PX = 900;

/**
 * DX-GPUDECALS step 6: walks the camera along a long world and stamps under it, so the floor's tiles past the cap
 * (`particle.decalsMaxMegabytes`) take the slots of the ones left behind. Seeded, so two runs stamp the same.
 */
export class DecalCapWalkDriver extends GameObject {
  static components = [];

  onSpawned({ seed = 0xca9, worldWidth = 40000, worldHeight = 1200, walkPxS = 900 } = {}) {
    this.x = -10000;
    this.y = -10000;
    this._a = seed >>> 0;
    this._worldW = worldWidth;
    this._worldH = worldHeight;
    /** World px a second the camera walks. */
    this._walkPxS = walkPxS;
    this._startMs = NaN;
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
    const now = performance.now();
    if (!(this._startMs >= 0)) this._startMs = now;
    // Back and forth along the world: the walk's way back lands on tiles recycled long ago.
    const span = this._worldW - 1400;
    const walked = ((now - this._startMs) / 1000) * this._walkPxS;
    const lap = walked % (2 * span);
    const centreX = 700 + (lap < span ? lap : 2 * span - lap);
    const centreY = this._worldH * 0.5;
    Camera.centerOn(centreX, centreY);
    for (let i = 0; i < STAMPS_PER_TICK; i++) {
      const scale = 0.5 + this._rng() * 1.5;
      Decal.stamp({
        texture: 'blood',
        x: centreX - 640 + this._rng() * (1280 + AHEAD_PX),
        y: 40 + this._rng() * (this._worldH - 80),
        scaleX: scale,
        scaleY: scale,
        tint: ((this._rng() * 0xffffff) | 0) >>> 0,
        alpha: 0.5 + this._rng() * 0.5,
        blendMode: i % 4 === 0 ? DECAL_STAMPS_BLEND_MODE.multiply : DECAL_STAMPS_BLEND_MODE.normal,
      });
    }
  }
}
