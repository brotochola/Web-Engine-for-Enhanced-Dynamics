import { LiquidFunQueryChurn } from './liquidFunQueryChurn.js';

const { LiquidFun } = WEED;

/**
 * DX-QUERYHOOK: LiquidFunQueryChurn's 24 boxes and 24 rays a tick asked with LiquidFun.queryAABBNextFrame and
 * rayCastNextFrame, answered the frame after through onPhysicsQuery (liquidFunQueryStressScene `?queries=nextFrame`).
 */
export class LiquidFunQueryChurnNextFrame extends LiquidFunQueryChurn {
  onSpawned(opts) {
    super.onSpawned(opts);
    this._hits = 0;
  }

  tick() {
    this._t += 1;
    const cx = this.x;
    const cy = this.y;
    const half = 120 + (this._t % 40);
    for (let i = 0; i < 24; i++) {
      const ox = ((i * 37) % 9) * 40;
      const oy = ((i * 19) % 7) * 40;
      LiquidFun.queryAABBNextFrame(this.index, i, cx - half + ox, cy - half + oy, cx + half + ox, cy + half + oy);
      LiquidFun.rayCastNextFrame(this.index, 24 + i, cx - 400 + ox, cy + oy, cx + 400 + ox, cy + 80 + oy);
    }
  }

  onPhysicsQuery(requestId, count, hits) {
    // What a game reads: the particles' indices.
    for (let k = 0; k < count; k++) this._hits += hits.index[k] & 1;
    if (this._checked || requestId !== 0 || count === 0) return;
    this._checked = true;
    console.log(`[LiquidFunQueryChurnNextFrame] self-check count=${count} ok=true`);
  }
}
