// torches.js: by night some of the police carry a torch: cones of light down the road.

import { Cop, CopState } from './cops.js';

const { Camera, GameObject, LightEmitter, LpcAnimComponent, Sun, Transform, rng } = WEED;

const DEG = Math.PI / 180;
export const TORCHES = 44;

export class Torch extends GameObject {
  static components = [LightEmitter];
  static forceProcessOnLogicWorker = 0;

  cop = -1;
  lookIn = 0;

  onSpawned({ number = 0 } = {}) {
    const i = this.index;
    this.cop = -1;
    this.lookIn = number;
    LightEmitter.color[i] = 0xcfe0ff;
    LightEmitter.radius[i] = 230;
    LightEmitter.elevation[i] = 22;
    LightEmitter.castShadows[i] = 0;
    LightEmitter.brightness[i] = 0;
    LightEmitter.setConeAngle(i, 44 * DEG);
    LightEmitter.setConeSoftness(i, 0.6);
    LightEmitter.active[i] = 1;
  }

  tick() {
    const i = this.index;
    const dark = Math.min(1, Sun.nightFactor * 1.6);
    if (dark < 0.03) {
      LightEmitter.brightness[i] = 0;
      return;
    }
    const { cop } = this;
    if (cop >= 0 && CopState.alive[cop] === 1 && Camera.isOnScreen(Transform.x[cop], Transform.y[cop], 160)) {
      const angle = LpcAnimComponent.facing[cop];
      Transform.setPosition(i, Transform.x[cop] + Math.cos(angle) * 6, Transform.y[cop] + Math.sin(angle) * 5);
      LightEmitter.setDirection(i, angle);
      LightEmitter.brightness[i] = 1.7 * dark;
      return;
    }
    // Now and then it looks for another hand.
    LightEmitter.brightness[i] = 0;
    if (--this.lookIn > 0) return;
    this.lookIn = 12;
    this.cop = -1;
    const all = Cop.getAllActive();
    for (let tries = 0; tries < 8 && all.length > 0; tries++) {
      const other = all[Math.floor(rng() * all.length)];
      if (CopState.alive[other] !== 1 || !Camera.isOnScreen(Transform.x[other], Transform.y[other], 140)) continue;
      this.cop = other;
      return;
    }
  }
}
