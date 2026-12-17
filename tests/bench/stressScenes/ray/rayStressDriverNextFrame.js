import { RayStressDriver } from './rayStressDriver.js';

const { Box2d, Transform } = WEED;

const PAIR_COUNT = 1024;

/**
 * DX-QUERYHOOK: the box2d-single casts asked with Box2d.castRayClosestNextFrame, each answered the frame after through
 * onPhysicsQuery (rayVsBox2dStressScene `?queries=nextFrame`).
 */
export class RayStressDriverNextFrame extends RayStressDriver {
  _tickBox2dSingle(pairs, cursor) {
    for (let i = 0; i < this._singleCasts; i++) {
      const k = ((cursor + i) % PAIR_COUNT) * 2;
      const a = pairs[k];
      const b = pairs[k + 1];
      const ox = Transform.x[a];
      const oy = Transform.y[a];
      Box2d.castRayClosestNextFrame(this.index, i, ox, oy, Transform.x[b] - ox, Transform.y[b] - oy);
    }
  }

  onPhysicsQuery(requestId, count, hits) {
    if (count > 0 && hits.index[0] !== -1) this._sink++;
  }
}
